import { useCallback, useEffect, useRef } from 'react';
import {
  recordGlobalPenDown,
  recordGlobalPenMove,
  recordGlobalPenUp,
} from '../../core/android/androidDeployment';
import {
  collectCoalescedInkPoints,
  collectPredictedInkPoints,
  getDesynchronizedContext,
} from '../../lib/ink/pointerCollector';
import {
  clampInkDpr,
  configureCanvasResolution,
  renderActiveStrokeWithPrediction,
  renderCommittedStroke,
} from '../../lib/ink/strokeRenderer';
import type { CommittedStroke, InkPoint, StrokeStyle } from '../../lib/ink/types';
import { useInkGestureLock } from '../../lib/ink/useInkGestureLock';

export const ZOOM_RERENDER_DEBOUNCE_MS = 150;

export interface DualInkCanvasProps {
  width: number;
  height: number;
  zoom?: number;
  strokes: readonly CommittedStroke[];
  style: StrokeStyle;
  enabled?: boolean;
  penOnly?: boolean;
  onCommitStroke?: (stroke: CommittedStroke) => void;
  onZoomRerender?: (zoom: number) => void;
  onDrawingLockChange?: (isLocked: boolean) => void;
}

/**
 * StaticCanvas(하단 확정) + ActiveCanvas(상단 desynchronized: true) 이중 레이어 S-Pen 캔버스.
 * - pointerdown ~ pointerup 동안 React state 업데이트 0회 (useRef 전용 수집)
 * - ActiveCanvas는 getCoalescedEvents + getPredictedEvents 임시 꼬리를 rAF로 렌더링
 * - 줌 변경 종료 후 150ms 디바운스로 StaticCanvas를 새 배율 기준 벡터 재렌더링
 */
export function DualInkCanvas({
  width,
  height,
  zoom = 1,
  strokes,
  style,
  enabled = true,
  penOnly = true,
  onCommitStroke,
  onZoomRerender,
  onDrawingLockChange,
}: DualInkCanvasProps) {
  const staticRef = useRef<HTMLCanvasElement>(null);
  const activeRef = useRef<HTMLCanvasElement>(null);

  const currentStrokeRef = useRef<InkPoint[]>([]);
  const predictedPointsRef = useRef<InkPoint[]>([]);
  const rafIdRef = useRef<number>(0);
  const {
    tryAcquireLock,
    isLockedPointer,
    releaseLock,
    forceReleaseLock,
    guardWheelDuringLock,
  } = useInkGestureLock({ penOnly, onDrawingLockChange });

  const strokesRef = useRef(strokes);
  strokesRef.current = strokes;
  const styleRef = useRef(style);
  styleRef.current = style;
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const onCommitRef = useRef(onCommitStroke);
  onCommitRef.current = onCommitStroke;

  const renderStatic = useCallback(
    (targetZoom: number) => {
      const staticCanvas = staticRef.current;
      if (!staticCanvas) return;
      const dpr = clampInkDpr(undefined, targetZoom);
      configureCanvasResolution(staticCanvas, width, height, dpr);
      const ctx = staticCanvas.getContext('2d');
      if (!ctx) return;
      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);
      for (const s of strokesRef.current) {
        renderCommittedStroke(ctx, s, dpr);
      }
      ctx.restore();
    },
    [width, height],
  );

  const clearActiveCanvas = useCallback(() => {
    const activeCanvas = activeRef.current;
    if (!activeCanvas) return;
    const ctx = getDesynchronizedContext(activeCanvas);
    if (!ctx) return;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, activeCanvas.width, activeCanvas.height);
    ctx.restore();
  }, []);

  const renderActiveFrame = useCallback(() => {
    rafIdRef.current = 0;
    const activeCanvas = activeRef.current;
    if (!activeCanvas) return;
    const dpr = clampInkDpr(undefined, zoom);
    configureCanvasResolution(activeCanvas, width, height, dpr);
    const ctx = getDesynchronizedContext(activeCanvas);
    if (!ctx) return;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, activeCanvas.width, activeCanvas.height);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    renderActiveStrokeWithPrediction(
      ctx,
      currentStrokeRef.current,
      predictedPointsRef.current,
      styleRef.current,
    );
    ctx.restore();
  }, [width, height, zoom]);

  // 초기 마운트 및 크기/스트로크 변경 시 StaticCanvas 즉시 동기화
  useEffect(() => {
    renderStatic(zoom);
    const activeCanvas = activeRef.current;
    if (activeCanvas) {
      configureCanvasResolution(activeCanvas, width, height, clampInkDpr(undefined, zoom));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [width, height, strokes, renderStatic]);

  // 줌 변경 시 150ms 디바운스 후 StaticCanvas 고해상도 벡터 재렌더링
  const prevZoomRef = useRef(zoom);
  useEffect(() => {
    if (prevZoomRef.current === zoom) return;
    prevZoomRef.current = zoom;
    const timer = setTimeout(() => {
      renderStatic(zoom);
      onZoomRerender?.(zoom);
    }, ZOOM_RERENDER_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [zoom, renderStatic, onZoomRerender]);

  useEffect(() => {
    const activeCanvas = activeRef.current;
    if (!activeCanvas) return;

    let cachedRect: DOMRect | null = null;
    const toLocal = (ev: PointerEvent) => {
      const rect = cachedRect ?? activeCanvas.getBoundingClientRect();
      const scaleX = rect.width > 0 ? width / rect.width : 1;
      const scaleY = rect.height > 0 ? height / rect.height : 1;
      return {
        x: (ev.clientX - rect.left) * scaleX,
        y: (ev.clientY - rect.top) * scaleY,
      };
    };

    const onPointerDown = (e: PointerEvent) => {
      if (!enabledRef.current) return;
      if (!tryAcquireLock(e, activeCanvas)) return;

      e.preventDefault();
      e.stopPropagation();

      if (e.pointerType === 'pen' || e.pointerType === 'eraser') {
        recordGlobalPenDown(Date.now());
      }

      cachedRect = activeCanvas.getBoundingClientRect();
      currentStrokeRef.current = collectCoalescedInkPoints(e, toLocal);
      predictedPointsRef.current = [];
      renderActiveFrame();
    };

    const onPointerMove = (e: PointerEvent) => {
      if (!isLockedPointer(e.pointerId)) return;
      e.preventDefault();
      e.stopPropagation();

      if (e.pointerType === 'pen' || e.pointerType === 'eraser') {
        recordGlobalPenMove(Date.now());
      }

      const nextPoints = collectCoalescedInkPoints(e, toLocal);
      for (const pt of nextPoints) {
        currentStrokeRef.current.push(pt);
      }
      predictedPointsRef.current = collectPredictedInkPoints(e, toLocal);
      // 0-Frame 즉시 반영: rAF 대기 없이 현재 프레임에서 활성 캔버스에 바로 렌더링
      renderActiveFrame();
    };

    const finishStroke = (e: PointerEvent) => {
      if (!releaseLock(e.pointerId, activeCanvas)) return;
      cachedRect = null;
      e.preventDefault();
      e.stopPropagation();
      if (rafIdRef.current) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = 0;
      }

      if (e.pointerType === 'pen' || e.pointerType === 'eraser') {
        recordGlobalPenUp(Date.now());
      }

      const confirmed = currentStrokeRef.current;
      currentStrokeRef.current = [];
      predictedPointsRef.current = [];
      clearActiveCanvas();

      if (confirmed.length > 0) {
        const committed: CommittedStroke = {
          id: `ink-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
          points: confirmed,
          style: { ...styleRef.current },
          createdAt: Date.now(),
        };
        const staticCanvas = staticRef.current;
        const staticCtx = staticCanvas?.getContext('2d');
        if (staticCtx) {
          const dpr = clampInkDpr(undefined, zoom);
          staticCtx.save();
          staticCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
          renderCommittedStroke(staticCtx, committed, dpr);
          staticCtx.restore();
        }
        onCommitRef.current?.(committed);
      }
    };

    const onLostPointerCapture = (e: PointerEvent) => {
      finishStroke(e);
    };

    const onWheel = (e: WheelEvent) => {
      guardWheelDuringLock(e);
    };

    activeCanvas.addEventListener('pointerdown', onPointerDown);
    activeCanvas.addEventListener('pointermove', onPointerMove);
    activeCanvas.addEventListener('pointerup', finishStroke);
    activeCanvas.addEventListener('pointercancel', finishStroke);
    activeCanvas.addEventListener('lostpointercapture', onLostPointerCapture);
    activeCanvas.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      if (rafIdRef.current) cancelAnimationFrame(rafIdRef.current);
      forceReleaseLock(activeCanvas);
      activeCanvas.removeEventListener('pointerdown', onPointerDown);
      activeCanvas.removeEventListener('pointermove', onPointerMove);
      activeCanvas.removeEventListener('pointerup', finishStroke);
      activeCanvas.removeEventListener('pointercancel', finishStroke);
      activeCanvas.removeEventListener('lostpointercapture', onLostPointerCapture);
      activeCanvas.removeEventListener('wheel', onWheel);
    };
  }, [
    width,
    height,
    zoom,
    renderActiveFrame,
    clearActiveCanvas,
    tryAcquireLock,
    isLockedPointer,
    releaseLock,
    forceReleaseLock,
    guardWheelDuringLock,
  ]);

  return (
    <div
      data-testid="dual-ink-canvas"
      className="pointer-events-none relative"
      style={{ width: `${width}px`, height: `${height}px` }}
    >
      <canvas
        ref={staticRef}
        data-testid="dual-static-canvas"
        className="pointer-events-none absolute inset-0"
      />
      <canvas
        ref={activeRef}
        data-testid="dual-active-canvas"
        className={enabled ? 'pointer-events-auto absolute inset-0' : 'pointer-events-none absolute inset-0'}
        style={{ touchAction: 'none', userSelect: 'none' }}
      />
    </div>
  );
}
