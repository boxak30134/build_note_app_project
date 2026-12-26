import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import katex from 'katex';
import { X, CornerDownLeft, PenTool, RotateCcw, Eraser } from 'lucide-react';
import type { NoteSession } from '../session/NoteSession';
import { useUi, toast } from '../store/uiStore';
import { useSettings } from '../store/settingsStore';
import { convertInputToLatex, formatMarkdownMath, type MathMode } from '../core/math/mathConverter';
import {
  recognizeHandwriting,
  type Point,
  type RecognitionMode,
  type Stroke,
} from '../core/math/handwritingRecognizer';

interface Props {
  session: NoteSession;
}

const RECOGNITION_MODES: Array<{ id: RecognitionMode; label: string }> = [
  { id: 'math', label: '수식 (KaTeX)' },
  { id: 'english', label: '영어' },
  { id: 'korean', label: '한글' },
];

/**
 * 펜글씨 전용 수식·영어·한글 마크다운 입력 창.
 * - 생성형 AI API 없이 오프라인 기하학($P + 2D 수식 + 한글 자모 오토마타)으로 펜글씨를 인식한다.
 * - 삽입 후에도 창이 열려 있어 연속 필기 입력이 가능하다.
 */
export function MathInputPanel({ session }: Props) {
  const mathPanel = useUi((s) => s.mathPanel);
  const closeMathPanel = useUi((s) => s.closeMathPanel);
  const openMathPanel = useUi((s) => s.openMathPanel);

  const [recMode, setRecMode] = useState<RecognitionMode>('math');
  const [mathMode, setMathMode] = useState<MathMode>('inline');
  const [strokes, setStrokes] = useState<Stroke[]>([]);
  const [rawInput, setRawInput] = useState('');
  const [candidates, setCandidates] = useState<string[]>([]);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const activeStrokeRef = useRef<Stroke | null>(null);
  const activePointerIdRef = useRef<number | null>(null);
  const previewRef = useRef<HTMLDivElement>(null);

  // 패널이 열리거나 외부(수식 더블클릭)에서 initialLatex가 전달될 때 동기화
  useEffect(() => {
    if (!mathPanel.open) return;
    setMathMode(mathPanel.mode);
    if (mathPanel.initialLatex) {
      setRecMode('math');
      setRawInput(mathPanel.initialLatex);
    }
  }, [mathPanel.open, mathPanel.initialLatex, mathPanel.mode, mathPanel.editPos]);

  const redrawCanvas = useCallback((allStrokes: Stroke[], currentStroke: Stroke | null) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.clearRect(0, 0, canvas.width, canvas.height);

    // 가이드라인 (연한 점선)
    ctx.save();
    ctx.strokeStyle = '#e2e8f0';
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(0, canvas.height / 2);
    ctx.lineTo(canvas.width, canvas.height / 2);
    ctx.stroke();
    ctx.restore();

    const drawStroke = (s: Stroke) => {
      if (s.length === 0) return;
      ctx.save();
      ctx.strokeStyle = '#1e1b4b';
      ctx.lineWidth = 2.6;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(s[0].x, s[0].y);
      if (s.length === 1) {
        ctx.lineTo(s[0].x + 0.1, s[0].y + 0.1);
      } else {
        for (let i = 1; i < s.length; i++) {
          ctx.lineTo(s[i].x, s[i].y);
        }
      }
      ctx.stroke();
      ctx.restore();
    };

    for (const s of allStrokes) drawStroke(s);
    if (currentStroke) drawStroke(currentStroke);
  }, []);

  useEffect(() => {
    if (!mathPanel.open) return;
    redrawCanvas(strokes, activeStrokeRef.current);
  }, [strokes, mathPanel.open, redrawCanvas]);

  const runRecognition = useCallback(
    (nextStrokes: Stroke[], targetMode: RecognitionMode) => {
      if (nextStrokes.length === 0) {
        setRawInput('');
        setCandidates([]);
        return;
      }
      const res = recognizeHandwriting(nextStrokes, targetMode);
      setRawInput(targetMode === 'math' ? res.latex || res.text : res.text);
      setCandidates(res.candidates);
    },
    [],
  );

  const handleModeChange = (nextMode: RecognitionMode) => {
    setRecMode(nextMode);
    if (strokes.length > 0) {
      runRecognition(strokes, nextMode);
    }
  };

  const convertedLatex = useMemo(
    () => (recMode === 'math' ? convertInputToLatex(rawInput) : ''),
    [rawInput, recMode],
  );
  const markdownText = useMemo(() => {
    if (recMode === 'math') return formatMarkdownMath(convertedLatex, mathMode);
    return rawInput.trim();
  }, [convertedLatex, mathMode, rawInput, recMode]);

  useEffect(() => {
    const el = previewRef.current;
    if (!el || !mathPanel.open || recMode !== 'math') return;
    try {
      katex.render(convertedLatex || '\\square', el, {
        throwOnError: false,
        displayMode: mathMode === 'block',
      });
    } catch {
      el.textContent = convertedLatex;
    }
  }, [convertedLatex, mathMode, mathPanel.open, recMode]);

  if (!mathPanel.open) return null;

  const toCanvasPoint = (e: React.PointerEvent<HTMLCanvasElement> | PointerEvent): Point => {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    const scaleX = rect.width > 0 ? canvas.width / rect.width : 1;
    const scaleY = rect.height > 0 ? canvas.height / rect.height : 1;
    return {
      x: (e.clientX - rect.left) * scaleX,
      y: (e.clientY - rect.top) * scaleY,
    };
  };

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    e.stopPropagation();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // jsdom 등 미지원 환경 무시
    }
    activePointerIdRef.current = e.pointerId;
    const pt = toCanvasPoint(e);
    activeStrokeRef.current = [pt];
    redrawCanvas(strokes, activeStrokeRef.current);
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (activePointerIdRef.current !== e.pointerId || !activeStrokeRef.current) return;
    e.preventDefault();
    e.stopPropagation();
    const coalesced = typeof e.nativeEvent.getCoalescedEvents === 'function' ? e.nativeEvent.getCoalescedEvents() : null;
    const events = coalesced && coalesced.length > 0 ? coalesced : [e];
    for (const ev of events) {
      activeStrokeRef.current.push(toCanvasPoint(ev));
    }
    redrawCanvas(strokes, activeStrokeRef.current);
  };

  const finishStroke = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (activePointerIdRef.current !== e.pointerId || !activeStrokeRef.current) return;
    e.preventDefault();
    e.stopPropagation();
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore
    }
    const finished = activeStrokeRef.current;
    activeStrokeRef.current = null;
    activePointerIdRef.current = null;
    const next = [...strokes, finished];
    setStrokes(next);
    runRecognition(next, recMode);
  };

  const handleClear = () => {
    activeStrokeRef.current = null;
    activePointerIdRef.current = null;
    setStrokes([]);
    setRawInput('');
    setCandidates([]);
  };

  const handleUndoStroke = () => {
    if (strokes.length === 0) return;
    const next = strokes.slice(0, -1);
    setStrokes(next);
    runRecognition(next, recMode);
  };

  const handleInsert = () => {
    const ed = session.editor;
    if (!ed || ed.isDestroyed) return;
    if (session.ui.readOnly) {
      toast.info('읽기 전용 모드에서는 입력할 수 없습니다.');
      return;
    }

    if (recMode === 'math') {
      const latex = convertedLatex.trim();
      if (!latex) {
        toast.info('캔버스에 수식을 필기하세요.');
        return;
      }
      if (useSettings.getState().tool !== 'none') {
        useSettings.getState().setTool('none');
      }
      if (mathPanel.editPos !== null) {
        const targetNode = ed.state.doc.nodeAt(mathPanel.editPos);
        if (targetNode && (targetNode.type.name === 'inlineMath' || targetNode.type.name === 'blockMath')) {
          ed.view.dispatch(ed.state.tr.setNodeAttribute(mathPanel.editPos, 'latex', latex));
          handleClear();
          openMathPanel({ mode: mathMode, initialLatex: '', editPos: null });
          return;
        }
      }
      if (mathMode === 'inline') {
        ed.chain()
          .focus()
          .insertContent([
            { type: 'inlineMath', attrs: { latex } },
            { type: 'text', text: ' ' },
          ])
          .run();
      } else {
        ed.chain()
          .focus()
          .insertContent({ type: 'blockMath', attrs: { latex } })
          .run();
      }
      handleClear();
      return;
    }

    // 영어 / 한글 텍스트 마크다운 삽입
    const text = rawInput.trim();
    if (!text) {
      toast.info('캔버스에 글씨를 필기하세요.');
      return;
    }
    if (useSettings.getState().tool !== 'none') {
      useSettings.getState().setTool('none');
    }
    ed.chain().focus().insertContent(`${text} `).run();
    handleClear();
  };

  return (
    <div
      data-testid="math-input-panel"
      className="fixed bottom-12 right-4 z-40 w-[min(440px,calc(100vw-2rem))] rounded-2xl border border-indigo-200 bg-white/95 p-3 shadow-2xl backdrop-blur-md"
    >
      {/* 상단 헤더: 인식 모드(수식 / 영어 / 한글) + 닫기 */}
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1">
          <PenTool size={14} className="mr-0.5 text-indigo-600" />
          {RECOGNITION_MODES.map((m) => (
            <button
              key={m.id}
              type="button"
              data-testid={`handwriting-mode-${m.id}`}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => handleModeChange(m.id)}
              className={`rounded-md px-2 py-0.5 text-[11px] font-semibold transition ${
                recMode === m.id ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              {m.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1">
          {recMode === 'math' && (
            <>
              <button
                type="button"
                data-testid="math-mode-inline"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setMathMode('inline')}
                className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                  mathMode === 'inline' ? 'bg-indigo-100 text-indigo-700' : 'text-slate-500 hover:bg-slate-100'
                }`}
              >
                $...$
              </button>
              <button
                type="button"
                data-testid="math-mode-block"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setMathMode('block')}
                className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                  mathMode === 'block' ? 'bg-indigo-100 text-indigo-700' : 'text-slate-500 hover:bg-slate-100'
                }`}
              >
                $$...$$
              </button>
            </>
          )}
          <button
            type="button"
            data-testid="math-panel-close"
            onMouseDown={(e) => e.preventDefault()}
            onClick={closeMathPanel}
            className="ml-1 rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
            title="필기 입력 창 닫기"
          >
            <X size={14} />
          </button>
        </div>
      </div>

      {/* 펜글씨 필기 캔버스 */}
      <div className="relative overflow-hidden rounded-xl border border-indigo-200/80 bg-slate-50/80">
        <canvas
          ref={canvasRef}
          width={400}
          height={150}
          data-testid="math-handwriting-canvas"
          style={{ touchAction: 'none' }}
          className="block h-[150px] w-full cursor-crosshair select-none"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={finishStroke}
          onPointerCancel={finishStroke}
        />
        {strokes.length === 0 && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-xs text-slate-400">
            여기에 펜으로 {recMode === 'math' ? '수식' : recMode === 'english' ? '영어' : '한글'}을 쓰세요
          </div>
        )}
        <div className="absolute right-1.5 top-1.5 flex items-center gap-1">
          <button
            type="button"
            data-testid="math-canvas-undo"
            onMouseDown={(e) => e.preventDefault()}
            onClick={handleUndoStroke}
            disabled={strokes.length === 0}
            className="rounded bg-white/90 p-1 text-slate-500 shadow-xs hover:text-slate-800 disabled:opacity-40"
            title="직전 획 취소"
          >
            <RotateCcw size={13} />
          </button>
          <button
            type="button"
            data-testid="math-canvas-clear"
            onMouseDown={(e) => e.preventDefault()}
            onClick={handleClear}
            disabled={strokes.length === 0 && !rawInput}
            className="rounded bg-white/90 p-1 text-slate-500 shadow-xs hover:text-red-600 disabled:opacity-40"
            title="모두 지우기"
          >
            <Eraser size={13} />
          </button>
        </div>
      </div>

      {/* 인식 결과 편집 & 후보 칩 */}
      <div className="mt-2 flex items-center gap-1.5">
        <input
          type="text"
          data-testid="math-panel-input"
          value={rawInput}
          onChange={(e) => setRawInput(e.target.value)}
          placeholder={recMode === 'math' ? '인식된 수식 (LaTeX)' : '인식된 텍스트'}
          className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-mono text-xs text-slate-800 outline-none focus:border-indigo-400"
        />
        {candidates.length > 1 && (
          <div className="flex shrink-0 items-center gap-1">
            {candidates.slice(0, 3).map((cand) => (
              <button
                key={cand}
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setRawInput((prev) => (prev.length > 0 ? prev.slice(0, -1) + cand : cand))}
                className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[11px] font-medium text-slate-700 hover:border-indigo-300 hover:bg-indigo-50"
                title="후보 문자로 교체"
              >
                {cand}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* 실시간 KaTeX / 마크다운 미리보기 */}
      <div className="mt-2 rounded-lg border border-slate-200 bg-slate-50 p-2">
        <div className="mb-1 flex items-center justify-between text-[10px] text-slate-400">
          <span>{recMode === 'math' ? 'KaTeX 미리보기' : '마크다운 입력 미리보기'}</span>
          <code data-testid="math-panel-markdown" className="max-w-[240px] truncate font-mono text-indigo-600">
            {markdownText || (recMode === 'math' ? (mathMode === 'block' ? '$$...$$' : '$...$') : '...')}
          </code>
        </div>
        {recMode === 'math' ? (
          <div
            ref={previewRef}
            data-testid="math-panel-preview"
            className="flex min-h-[32px] items-center justify-center overflow-x-auto text-slate-900"
          />
        ) : (
          <div
            data-testid="math-panel-preview"
            className="flex min-h-[28px] items-center justify-start px-1 text-xs text-slate-800"
          >
            {rawInput || <span className="text-slate-400">인식 결과가 여기에 표시됩니다</span>}
          </div>
        )}
      </div>

      <div className="mt-2 flex items-center justify-between gap-2">
        <span className="text-[10px] text-slate-400">
          {mathPanel.editPos !== null ? '기존 수식 수정 중' : '입력 후에도 창이 유지됩니다'}
        </span>
        <button
          type="button"
          data-testid="math-panel-insert-btn"
          onPointerDown={(e) => e.preventDefault()}
          onClick={handleInsert}
          className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white shadow-xs transition hover:bg-indigo-700 active:scale-95"
        >
          <CornerDownLeft size={13} />
          <span>{recMode === 'math' ? '마크다운 수식 입력' : '마크다운 텍스트 입력'}</span>
        </button>
      </div>
    </div>
  );
}
