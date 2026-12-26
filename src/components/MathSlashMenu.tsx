import { useEffect } from 'react';
import { useFloating, autoUpdate, offset, flip, shift, FloatingPortal } from '@floating-ui/react';
import katex from 'katex';
import { useMathSlash } from '../editor/extensions/mathSlash';

function KatexMiniPreview({ latex }: { latex: string }) {
  let html = '';
  try {
    html = katex.renderToString(latex || '\\square', {
      displayMode: false,
      throwOnError: false,
    });
  } catch {
    html = latex;
  }
  return (
    <span
      className="inline-flex max-w-[140px] items-center overflow-hidden rounded bg-slate-50 px-1.5 py-0.5 text-[11px] text-slate-800"
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

/**
 * `/` 슬래시 커맨드 입력 시 커서 아래에 표시되는 한글/영어 수식 스니펫 자동완성 팝오버.
 * - [커맨드 이름 | KaTeX 렌더링 미리보기 | 짧은 설명] 표시
 * - 태블릿 터치 시에도 포커스를 잃지 않고 즉시 삽입 (`onPointerDown` `preventDefault`)
 */
export function MathSlashMenu() {
  const { open, items, index, rect, select, query } = useMathSlash();
  const { refs, floatingStyles, update } = useFloating({
    placement: 'bottom-start',
    middleware: [offset(6), flip(), shift({ padding: 8 })],
    whileElementsMounted: autoUpdate,
  });

  useEffect(() => {
    if (rect) {
      refs.setPositionReference({ getBoundingClientRect: () => rect });
      update();
    }
  }, [rect, refs, update]);

  if (!open || !rect || items.length === 0) return null;

  return (
    <FloatingPortal>
      <div
        ref={refs.setFloating}
        style={floatingStyles}
        data-overlay
        data-testid="math-slash-menu"
        className="z-50 w-[min(460px,calc(100vw-1rem))] overflow-hidden rounded-xl border border-indigo-200 bg-white shadow-2xl"
      >
        <div className="flex items-center justify-between border-b bg-indigo-50/60 px-3 py-1.5 text-[11px] text-indigo-700">
          <span className="font-semibold">
            수식 스니펫 {query ? `— /${query}` : '(한글/영어 검색)'}
          </span>
          <span className="text-[10px] text-slate-500">↑↓ 이동 · Enter/Tab 삽입 · Esc 닫기</span>
        </div>

        <ul className="max-h-64 overflow-y-auto py-1">
          {items.map((item, i) => (
            <li key={item.id}>
              <button
                type="button"
                data-testid={`math-slash-item-${item.id}`}
                className={`flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-xs transition ${
                  i === index ? 'bg-indigo-50 text-indigo-900' : 'hover:bg-slate-50'
                }`}
                onPointerDown={(e) => {
                  e.preventDefault();
                  select?.(item);
                }}
                onMouseDown={(e) => {
                  e.preventDefault();
                }}
                onMouseEnter={() => useMathSlash.setState({ index: i })}
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span className="shrink-0 font-mono text-xs font-bold text-indigo-700">
                    {item.command}
                  </span>
                  {item.aliases[0] && (
                    <span className="shrink-0 rounded bg-slate-100 px-1 py-0.5 font-mono text-[10px] text-slate-500">
                      {item.aliases[0]}
                    </span>
                  )}
                  <KatexMiniPreview latex={item.previewLatex} />
                </div>
                <span className="truncate text-[11px] text-slate-500">{item.description}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </FloatingPortal>
  );
}
