import { useEffect, useMemo, useRef, useState } from 'react';
import katex from 'katex';
import { X, CornerDownLeft, Sigma } from 'lucide-react';
import type { NoteSession } from '../session/NoteSession';
import { useUi, toast } from '../store/uiStore';
import { useSettings } from '../store/settingsStore';
import {
  MATH_SYMBOL_PALETTE,
  convertInputToLatex,
  formatMarkdownMath,
  type MathMode,
} from '../core/math/mathConverter';

interface Props {
  session: NoteSession;
}

/**
 * 상시 열림형 오프라인 수식 입력 창.
 * - 생성형 AI API 없이 한글/영어/기호 입력을 KaTeX(LaTeX) 마크다운 수식($...$ / $$...$$)으로 변환·삽입한다.
 * - 삽입 후에도 창이 열려 있어 연속 수식 입력이 가능하다.
 */
export function MathInputPanel({ session }: Props) {
  const mathPanel = useUi((s) => s.mathPanel);
  const closeMathPanel = useUi((s) => s.closeMathPanel);
  const openMathPanel = useUi((s) => s.openMathPanel);

  const [rawInput, setRawInput] = useState('');
  const [mode, setMode] = useState<MathMode>('inline');
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const previewRef = useRef<HTMLDivElement>(null);

  // 패널이 열리거나 외부(수식 더블클릭)에서 initialLatex가 전달될 때 동기화
  useEffect(() => {
    if (!mathPanel.open) return;
    setMode(mathPanel.mode);
    if (mathPanel.initialLatex) {
      setRawInput(mathPanel.initialLatex);
    }
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [mathPanel.open, mathPanel.initialLatex, mathPanel.mode, mathPanel.editPos]);

  const convertedLatex = useMemo(() => convertInputToLatex(rawInput), [rawInput]);
  const markdownText = useMemo(() => formatMarkdownMath(convertedLatex, mode), [convertedLatex, mode]);

  useEffect(() => {
    const el = previewRef.current;
    if (!el || !mathPanel.open) return;
    try {
      katex.render(convertedLatex || '\\square', el, {
        throwOnError: false,
        displayMode: mode === 'block',
      });
    } catch {
      el.textContent = convertedLatex;
    }
  }, [convertedLatex, mode, mathPanel.open]);

  if (!mathPanel.open) return null;

  const insertPreset = (snippet: string) => {
    const el = inputRef.current;
    if (!el) {
      setRawInput((prev) => prev + snippet);
      return;
    }
    const start = el.selectionStart ?? rawInput.length;
    const end = el.selectionEnd ?? rawInput.length;
    const next = rawInput.slice(0, start) + snippet + rawInput.slice(end);
    setRawInput(next);
    const bracePos = snippet.indexOf('{}');
    const cursorPos = bracePos !== -1 ? start + bracePos + 1 : start + snippet.length;
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(cursorPos, cursorPos);
    });
  };

  const handleInsert = () => {
    const latex = convertedLatex.trim();
    if (!latex) {
      toast.info('입력할 수식을 작성하세요.');
      return;
    }
    const ed = session.editor;
    if (!ed || ed.isDestroyed) return;
    if (session.ui.readOnly) {
      toast.info('읽기 전용 모드에서는 수식을 입력할 수 없습니다.');
      return;
    }

    if (useSettings.getState().tool !== 'none') {
      useSettings.getState().setTool('none');
    }

    if (mathPanel.editPos !== null) {
      const targetNode = ed.state.doc.nodeAt(mathPanel.editPos);
      if (targetNode && (targetNode.type.name === 'inlineMath' || targetNode.type.name === 'blockMath')) {
        ed.view.dispatch(ed.state.tr.setNodeAttribute(mathPanel.editPos, 'latex', latex));
        setRawInput('');
        openMathPanel({ mode, initialLatex: '', editPos: null });
        return;
      }
    }

    const nodeType = mode === 'block' ? 'blockMath' : 'inlineMath';
    if (nodeType === 'inlineMath') {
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

    setRawInput('');
    requestAnimationFrame(() => inputRef.current?.focus());
  };

  return (
    <div
      data-testid="math-input-panel"
      className="fixed bottom-12 right-4 z-40 w-[min(420px,calc(100vw-2rem))] rounded-2xl border border-indigo-200 bg-white/95 p-3 shadow-2xl backdrop-blur-md"
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-bold text-indigo-700">
          <Sigma size={15} />
          <span>수식 입력 창 (KaTeX 마크다운)</span>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            data-testid="math-mode-inline"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setMode('inline')}
            className={`rounded-md px-2 py-0.5 text-[11px] font-medium transition ${
              mode === 'inline' ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
            }`}
          >
            인라인 $...$
          </button>
          <button
            type="button"
            data-testid="math-mode-block"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setMode('block')}
            className={`rounded-md px-2 py-0.5 text-[11px] font-medium transition ${
              mode === 'block' ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
            }`}
          >
            블록 $$...$$
          </button>
          <button
            type="button"
            data-testid="math-panel-close"
            onMouseDown={(e) => e.preventDefault()}
            onClick={closeMathPanel}
            className="ml-1 rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
            title="수식 입력 창 닫기"
          >
            <X size={14} />
          </button>
        </div>
      </div>

      {/* 자주 쓰는 수식 기호 팔레트 */}
      <div className="mb-2 flex flex-wrap gap-1">
        {MATH_SYMBOL_PALETTE.map((item) => (
          <button
            key={item.label}
            type="button"
            title={item.title}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => insertPreset(item.insert)}
            className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[11px] font-medium text-slate-700 hover:border-indigo-300 hover:bg-indigo-50"
          >
            {item.label}
          </button>
        ))}
      </div>

      {/* 수식 입력창 */}
      <textarea
        ref={inputRef}
        data-testid="math-panel-input"
        rows={2}
        value={rawInput}
        onChange={(e) => setRawInput(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey || (!e.shiftKey && mode === 'inline'))) {
            e.preventDefault();
            handleInsert();
          }
        }}
        placeholder="한글/영어/수식 입력 (예: 2분의 1, x의 제곱 + 루트(x), alpha -> beta, 속도 = 거리 / 시간)"
        className="w-full resize-none rounded-lg border border-slate-300 bg-slate-50/70 px-2.5 py-1.5 text-sm text-slate-800 outline-none focus:border-indigo-400 focus:bg-white"
      />

      {/* 실시간 KaTeX 미리보기 & 마크다운 코드 */}
      <div className="mt-2 rounded-lg border border-slate-200 bg-slate-50 p-2">
        <div className="mb-1 flex items-center justify-between text-[10px] text-slate-400">
          <span>KaTeX 미리보기</span>
          <code data-testid="math-panel-markdown" className="max-w-[240px] truncate font-mono text-indigo-600">
            {markdownText || (mode === 'block' ? '$$...$$' : '$...$')}
          </code>
        </div>
        <div
          ref={previewRef}
          data-testid="math-panel-preview"
          className="flex min-h-[34px] items-center justify-center overflow-x-auto text-slate-900"
        />
      </div>

      <div className="mt-2 flex items-center justify-between gap-2">
        <span className="text-[10px] text-slate-400">
          {mathPanel.editPos !== null ? '기존 수식 수정 중' : 'Enter로 바로 입력 (창 유지)'}
        </span>
        <button
          type="button"
          data-testid="math-panel-insert-btn"
          onPointerDown={(e) => e.preventDefault()}
          onClick={handleInsert}
          className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white shadow-xs transition hover:bg-indigo-700 active:scale-95"
        >
          <CornerDownLeft size={13} />
          <span>{mathPanel.editPos !== null ? '수식 수정' : '마크다운 수식 입력'}</span>
        </button>
      </div>
    </div>
  );
}
