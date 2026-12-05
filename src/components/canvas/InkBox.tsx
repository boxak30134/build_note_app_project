import { useCallback, useEffect, useRef, useState } from 'react';
import { Trash2, GripHorizontal, PenTool } from 'lucide-react';
import type { NoteSession } from '../../session/NoteSession';
import {
  MIN_INKBOX_HEIGHT,
  type InkBoxElement,
} from '../../core/dualMode/types';
import { newStrokeId, type Stroke } from '../../core/strokes/StrokeStore';
import {
  eraserHitsStroke,
  isEraserPointer,
  type Point,
  type StrokePoint,
} from '../../core/geometry/geometry';
import { drawStroke } from '../../canvas/render';
import {
  appendStrokePoint,
  coalescedEventsOf,
  getLowLatencyContext,
  OVERLAY_CONTEXT_OPTIONS,
} from '../../canvas/lowLatency';
import {
  globalPalmRejectionState,
  normalizePenPressure,
  recordGlobalPenDown,
  recordGlobalPenMove,
  recordGlobalPenUp,
} from '../../core/android/androidDeployment';
import { activeColor, useSettings } from '../../store/settingsStore';

export const INKBOX_DPR = 3;

interface InkBoxProps {
  session: NoteSession;
  box: InkBoxElement;
  readOnly?: boolean;
}

/**
 * 텍스트 전용 모드('text') 전용 국소 고해상도(dpr = 3) S-Pen 잠금 드로잉 박스.
 * 박스 내부 캔버스에서만 S-Pen 입력을 포인터 캡처로 잠금 처리하며,
 * 박스 바깥 영역의 브라우저 네이티브 스크롤·타이핑 성능을 저해하지 않는다.
 */
export function InkBox({ session, box, readOnly = false }: InkBoxProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [liveHeight, setLiveHeight] = useState<number>(box.height);
  const liveHeightRef = useRef(box.height);
  const strokesRef = useRef<Stroke[]>(box.strokes);
  const activeGestureRef = useRef<
    | { kind: 'draw'; pointerId: number; stroke: Stroke }
    | { kind: 'erase'; pointerId: number; dirty: boolean }
    | null
  >(null);

  useEffect(() => {
    setLiveHeight(box.height);
    liveHeightRef.current = box.height;
  }, [box.height]);

  const renderCanvas = useCallback(
    (strokes: ReadonlyArray<Stroke>, width = box.width, height = liveHeightRef.current) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const pw = Math.max(1, Math.round(width * INKBOX_DPR));
      const ph = Math.max(1, Math.round(height * INKBOX_DPR));
      if (canvas.width !== pw || canvas.height !== ph) {
        canvas.width = pw;
        canvas.height = ph;
      }
      const ctx = getLowLatencyContext(canvas, OVERLAY_CONTEXT_OPTIONS);
      if (!ctx) return;
      ctx.imageSmoothingEnabled = true;
      if ('imageSmoothingQuality' in ctx) ctx.imageSmoothingQuality = 'high';
      ctx.setTransform(INKBOX_DPR, 0, 0, INKBOX_DPR, 0, 0);
      ctx.clearRect(0, 0, width, height);
      for (const s of strokes) {
        drawStroke(ctx, s, { isComplete: true });
      }
    },
    [box.width],
  );

  useEffect(() => {
    strokesRef.current = box.strokes;
    renderCanvas(box.strokes, box.width, box.height);
  }, [box.strokes, box.width, box.height, renderCanvas]);

  const toLocalPoint = (e: PointerEvent): Point => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    const scaleX = rect.width > 0 ? box.width / rect.width : 1;
    const scaleY = rect.height > 0 ? liveHeightRef.current / rect.height : 1;
    return {
      x: Math.max(0, Math.min(box.width, (e.clientX - rect.left) * scaleX)),
      y: Math.max(0, Math.min(liveHeightRef.current, (e.clientY - rect.top) * scaleY)),
    };
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const isStylus = (e: PointerEvent) =>
      e.pointerType === 'pen' || e.pointerType === 'eraser' || isEraserPointer(e);

    const canDrawInBox = (e: PointerEvent) => {
      if (readOnly) return false;
      const settings = useSettings.getState();
      if (isStylus(e)) return true;
      return e.pointerType === 'mouse' && settings.mouseDraw && e.button === 0;
    };

    const onPointerDown = (e: PointerEvent) => {
      if (e.pointerType === 'touch' && globalPalmRejectionState.isPenDrawing) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (!canDrawInBox(e)) return;
      e.preventDefault();
      e.stopPropagation();
      if (typeof canvas.setPointerCapture === 'function') {
        try {
          canvas.setPointerCapture(e.pointerId);
        } catch {
          /* ignore synthetic event capture errors */
        }
      }
      if (isStylus(e)) {
        recordGlobalPenDown(Date.now());
      }

      const settings = useSettings.getState();
      const hardwareEraser = isEraserPointer(e);
      const local = toLocalPoint(e);

      if (hardwareEraser || settings.tool === 'eraser') {
        activeGestureRef.current = { kind: 'erase', pointerId: e.pointerId, dirty: false };
        const radius = settings.eraserSize;
        const next = strokesRef.current.filter((s) => !eraserHitsStroke(local, radius, s.points, s.size));
        if (next.length !== strokesRef.current.length) {
          strokesRef.current = next;
          activeGestureRef.current.dirty = true;
          renderCanvas(next);
        }
        return;
      }

      const strokeTool = settings.tool === 'highlighter' ? 'highlighter' : 'pencil';
      const stroke: Stroke = {
        id: newStrokeId(),
        tool: strokeTool,
        penType: strokeTool === 'pencil' ? settings.penType : undefined,
        color: activeColor(),
        size: strokeTool === 'highlighter' ? settings.highlighterSize : settings.penSize,
        points: [[local.x, local.y, normalizePenPressure(e.pressure, e.pointerType)]],
      };
      activeGestureRef.current = { kind: 'draw', pointerId: e.pointerId, stroke };
      strokesRef.current = [...strokesRef.current, stroke];
      renderCanvas(strokesRef.current);
    };

    const onPointerMove = (e: PointerEvent) => {
      const g = activeGestureRef.current;
      if (!g || g.pointerId !== e.pointerId) return;
      e.preventDefault();
      e.stopPropagation();
      if (isStylus(e)) {
        recordGlobalPenMove(Date.now());
      }
      const events = coalescedEventsOf(e);
      if (g.kind === 'draw') {
        for (const ce of events) {
          const lp = toLocalPoint(ce);
          appendStrokePoint(g.stroke.points, [
            lp.x,
            lp.y,
            normalizePenPressure(ce.pressure, ce.pointerType),
          ] as StrokePoint);
        }
        renderCanvas(strokesRef.current);
      } else {
        const radius = useSettings.getState().eraserSize;
        const pts = events.map((ce) => toLocalPoint(ce));
        const next = strokesRef.current.filter(
          (s) => !pts.some((pt) => eraserHitsStroke(pt, radius, s.points, s.size)),
        );
        if (next.length !== strokesRef.current.length) {
          strokesRef.current = next;
          g.dirty = true;
          renderCanvas(next);
        }
      }
    };

    const finishGesture = (e: PointerEvent) => {
      const g = activeGestureRef.current;
      if (!g || (g.pointerId !== e.pointerId && !isStylus(e))) return;
      e.preventDefault();
      e.stopPropagation();
      activeGestureRef.current = null;
      if (isStylus(e)) {
        recordGlobalPenUp(Date.now());
      }
      if (typeof canvas.hasPointerCapture === 'function' && canvas.hasPointerCapture(e.pointerId)) {
        try {
          canvas.releasePointerCapture(e.pointerId);
        } catch {
          /* ignore */
        }
      }
      if (g.kind === 'draw' || g.dirty) {
        session.updateInkBox(box.id, { strokes: strokesRef.current }, true);
      }
    };

    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerup', finishGesture);
    canvas.addEventListener('pointercancel', finishGesture);
    return () => {
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', finishGesture);
      canvas.removeEventListener('pointercancel', finishGesture);
    };
  }, [box.id, box.width, readOnly, renderCanvas, session]);

  const onStartResize = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (readOnly) return;
    e.preventDefault();
    e.stopPropagation();
    const startY = e.clientY;
    const startH = liveHeightRef.current;

    const onMove = (me: PointerEvent) => {
      const nextH = Math.max(MIN_INKBOX_HEIGHT, Math.round(startH + (me.clientY - startY)));
      liveHeightRef.current = nextH;
      setLiveHeight(nextH);
      renderCanvas(strokesRef.current, box.width, nextH);
    };
    const onEnd = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onEnd);
      window.removeEventListener('pointercancel', onEnd);
      if (liveHeightRef.current !== box.height) {
        session.updateInkBox(box.id, { height: liveHeightRef.current }, true);
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onEnd);
    window.addEventListener('pointercancel', onEnd);
  };

  return (
    <div
      data-testid={`ink-box-${box.id}`}
      data-ink-box-id={box.id}
      data-overlay="true"
      className="pointer-events-auto relative my-3 rounded-lg border border-indigo-200 bg-white shadow-sm"
      style={{ width: `${box.width}px`, maxWidth: '100%' }}
    >
      <div className="flex items-center justify-between border-b border-slate-100 bg-slate-50/90 px-2.5 py-1 text-[11px] text-slate-600 rounded-t-lg">
        <span className="flex items-center gap-1 font-medium text-indigo-700">
          <PenTool size={12} /> 드로잉 박스 ({box.width}×{liveHeight}, DPR {INKBOX_DPR}x)
        </span>
        {!readOnly && (
          <button
            type="button"
            data-testid={`ink-box-delete-${box.id}`}
            className="flex items-center gap-0.5 rounded px-1.5 py-0.5 text-rose-600 hover:bg-rose-50"
            onClick={(e) => {
              e.stopPropagation();
              session.deleteInkBox(box.id, true);
            }}
            title="드로잉 박스 삭제"
          >
            <Trash2 size={12} /> 삭제
          </button>
        )}
      </div>
      <canvas
        ref={canvasRef}
        data-testid={`ink-box-canvas-${box.id}`}
        className="block w-full bg-white"
        style={{ height: `${liveHeight}px`, touchAction: 'none' }}
      />
      {!readOnly && (
        <button
          type="button"
          data-testid={`ink-box-resize-${box.id}`}
          onPointerDown={onStartResize}
          className="flex h-4 w-full cursor-ns-resize items-center justify-center rounded-b-lg border-t border-slate-100 bg-slate-50 text-slate-400 hover:bg-indigo-50 hover:text-indigo-500"
          title="드래그하여 드로잉 박스 세로 크기 조절"
        >
          <GripHorizontal size={12} />
        </button>
      )}
    </div>
  );
}
