import { useEffect, useMemo, useRef, useState } from 'react';
import { FloatingPortal } from '@floating-ui/react';
import katex from 'katex';
import { X, Check, Loader2, Sigma } from 'lucide-react';
import type { AABB } from '../core/geometry/geometry';
import type { NoteSession } from '../session/NoteSession';
import { lassoDelete } from '../features/lasso';
import { toast } from '../store/uiStore';
import { getPageOffset } from './TextObjectLayer';
import {
  ensureLatexDelimiters,
  rasterizeStrokesToImage,
  type CommittedStroke,
  type MathRecognizerAdapter,
  type ModelLoadProgress,
} from '../lib/math/offlineMathRecognizer';
import { getActiveMathRecognizer } from '../lib/math/myscriptRecognizer';

interface Props {
  session: NoteSession;
  selBox: AABB;
  strokeIds: string[];
  onClose: () => void;
  adapter?: MathRecognizerAdapter;
}

function stripDelimiters(raw: string): { latex: string; displayMode: boolean } {
  const t = raw.trim();
  if (t.startsWith('$$') && t.endsWith('$$') && t.length >= 4) {
    return { latex: t.slice(2, -2).trim(), displayMode: true };
  }
  if (t.startsWith('$') && t.endsWith('$') && t.length >= 2) {
    return { latex: t.slice(1, -1).trim(), displayMode: false };
  }
  return { latex: t, displayMode: false };
}

function resolveTargetPageCoords(session: NoteSession, selBox: AABB): { pageId: string; x: number; y: number } {
  const pages = session.ui.pages ?? [];
  const fallbackPageId = pages[0]?.id ?? 'page-1';

  if (session.pageEl && pages.length > 0) {
    let matchedPageId = fallbackPageId;
    let bestOffset = { x: 0, y: 0 };
    let found = false;

    for (let i = 0; i < pages.length; i++) {
      const off = getPageOffset(session.pageEl, i, pages[i].id);
      if (!off) continue;
      if (!found || off.y <= selBox.minY + 12) {
        matchedPageId = pages[i].id;
        bestOffset = off;
        found = true;
      }
    }

    if (found) {
      return {
        pageId: matchedPageId,
        x: Math.max(0, Math.round(selBox.minX - bestOffset.x)),
        y: Math.max(0, Math.round(selBox.minY - bestOffset.y)),
      };
    }
  }

  return {
    pageId: fallbackPageId,
    x: Math.max(0, Math.round(selBox.minX)),
    y: Math.max(0, Math.round(selBox.minY)),
  };
}

/**
 * 올가미 선택 수식 → LaTeX 변환 미리보기 및 편집 모달.
 * - 좌측: LaTeX 원문 편집창, 우측: 실시간 KaTeX 미리보기
 * - [원본 잉크 교체] 체크 시 기존 손글씨 스트로크를 삭제하고 해당 위치에 KaTeX 텍스트 상자를 생성한다.
 */
export function LassoMathModal({
  session,
  selBox,
  strokeIds,
  onClose,
  adapter,
}: Props) {
  const activeAdapter = useMemo(() => adapter ?? getActiveMathRecognizer(), [adapter]);
  const [previewImgUrl, setPreviewImgUrl] = useState<string>('');
  const [latexInput, setLatexInput] = useState<string>('');
  const [confidence, setConfidence] = useState<number>(0);
  const [loading, setLoading] = useState<boolean>(true);
  const [loadProgress, setLoadProgress] = useState<ModelLoadProgress>(
    activeAdapter.getProgress?.() ?? { status: 'idle', progress: 0, message: '준비 중...' },
  );
  const [replaceInk, setReplaceInk] = useState<boolean>(true);
  const katexPreviewRef = useRef<HTMLDivElement>(null);

  const selectedStrokes: CommittedStroke[] = useMemo(
    () => session.strokes.getMany(strokeIds),
    [session, strokeIds],
  );

  useEffect(() => {
    const unsub = activeAdapter.subscribeProgress?.((state) => {
      setLoadProgress(state);
    });
    return () => {
      unsub?.();
    };
  }, [activeAdapter]);

  useEffect(() => {
    let alive = true;
    setLoading(true);

    const run = async () => {
      if (selectedStrokes.length === 0) {
        if (alive) setLoading(false);
        return;
      }

      try {
        const raster = await rasterizeStrokesToImage(selectedStrokes, 24);
        if (alive && raster.dataUrl) {
          setPreviewImgUrl(raster.dataUrl);
        }
      } catch {
        // jsdom 환경 등에서 래스터화 생략 가능
      }

      try {
        const res = await activeAdapter.recognizeFromStrokes(selectedStrokes);
        if (!alive) return;
        setLatexInput(res.latex || '$ \\square $');
        setConfidence(res.confidence);
      } catch (err) {
        if (!alive) return;
        setLatexInput('$ \\square $');
        toast.error(`수식 인식 오류: ${(err as Error).message}`);
      } finally {
        if (alive) setLoading(false);
      }
    };

    void run();
    return () => {
      alive = false;
    };
  }, [activeAdapter, selectedStrokes]);

  const parsed = useMemo(() => stripDelimiters(latexInput), [latexInput]);

  useEffect(() => {
    const el = katexPreviewRef.current;
    if (!el) return;
    try {
      katex.render(parsed.latex || '\\square', el, {
        displayMode: parsed.displayMode,
        throwOnError: false,
      });
    } catch {
      el.textContent = parsed.latex;
    }
  }, [parsed.latex, parsed.displayMode]);

  const toggleDisplayMode = (displayMode: boolean) => {
    setLatexInput(ensureLatexDelimiters(parsed.latex || '\\square', displayMode));
  };

  const handleInsert = () => {
    const finalLatex = ensureLatexDelimiters(parsed.latex, parsed.displayMode);
    if (!finalLatex) {
      toast.info('삽입할 LaTeX 수식을 입력하세요.');
      return;
    }

    const coords = resolveTargetPageCoords(session, selBox);
    session.addTextObject(
      {
        pageId: coords.pageId,
        x: coords.x,
        y: coords.y,
        text: finalLatex,
        fontSize: 16,
        color: '#1e293b',
      },
      true,
    );

    if (replaceInk) {
      // 선택된 스트로크가 현재 세션에 남아 있으면 일괄 삭제
      if (session.ui.lassoIds.length === 0 && strokeIds.length > 0) {
        session.strokes.removeStrokes(strokeIds);
      } else {
        lassoDelete(session);
      }
    } else {
      session.patch({ lassoIds: [], moveMode: false });
    }

    toast.success('오프라인 수식을 텍스트 상자로 삽입했습니다.');
    onClose();
  };

  return (
    <FloatingPortal>
      <div
        data-overlay
        data-testid="lasso-math-modal"
        className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/30 p-4 backdrop-blur-[1px]"
        onPointerDown={(e) => e.stopPropagation()}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="w-full max-w-2xl rounded-2xl border border-indigo-200 bg-white p-4 shadow-2xl">
          {/* 헤더 */}
          <div className="mb-3 flex items-center justify-between border-b border-slate-100 pb-2">
            <div className="flex items-center gap-2 text-sm font-bold text-indigo-700">
              <Sigma size={16} />
              <span>수식 → LaTeX 변환 ({activeAdapter.name === 'myscript-iink-cloud' ? 'MyScript iink' : '오프라인 · 무서버'})</span>
              {confidence > 0 && (
                <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-[10px] font-medium text-indigo-600">
                  신뢰도 {Math.round(confidence * 100)}%
                </span>
              )}
            </div>
            <button
              type="button"
              data-testid="lasso-math-close-btn"
              onClick={onClose}
              className="rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              title="닫기"
            >
              <X size={16} />
            </button>
          </div>

          {/* 선택 스트로크 미리보기 + 로딩 진행률 */}
          <div className="mb-3 flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50/70 p-2.5">
            <div className="flex items-center gap-3">
              {previewImgUrl ? (
                <img
                  data-testid="lasso-math-stroke-preview"
                  src={previewImgUrl}
                  alt="선택된 수식 잉크 미리보기"
                  className="max-h-16 max-w-[180px] rounded border border-slate-200 bg-white object-contain p-1"
                />
              ) : (
                <div className="flex h-12 w-28 items-center justify-center rounded border border-dashed border-slate-300 bg-white text-[11px] text-slate-400">
                  잉크 미리보기
                </div>
              )}
              <div className="text-xs text-slate-600">
                <div className="font-medium text-slate-700">
                  {loading ? '오프라인 인식 중...' : loadProgress.message}
                </div>
                {loading && (
                  <div className="mt-1 flex items-center gap-1.5 text-[11px] text-indigo-600">
                    <Loader2 size={12} className="animate-spin" />
                    <span>{loadProgress.progress}%</span>
                  </div>
                )}
              </div>
            </div>

            <div className="flex items-center gap-1">
              <button
                type="button"
                data-testid="lasso-math-inline-btn"
                onClick={() => toggleDisplayMode(false)}
                className={`rounded-md px-2 py-1 text-xs font-medium ${
                  !parsed.displayMode ? 'bg-indigo-600 text-white' : 'bg-white text-slate-600 border border-slate-200'
                }`}
              >
                $ ... $
              </button>
              <button
                type="button"
                data-testid="lasso-math-block-btn"
                onClick={() => toggleDisplayMode(true)}
                className={`rounded-md px-2 py-1 text-xs font-medium ${
                  parsed.displayMode ? 'bg-indigo-600 text-white' : 'bg-white text-slate-600 border border-slate-200'
                }`}
              >
                $$ ... $$
              </button>
            </div>
          </div>

          {/* 나란히 배치: [LaTeX 원문 편집창] + [실시간 KaTeX 미리보기] */}
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-600">LaTeX 원문 편집</label>
              <textarea
                data-testid="lasso-math-latex-input"
                rows={4}
                value={latexInput}
                onChange={(e) => setLatexInput(e.target.value)}
                placeholder="$ \frac{a}{b} $"
                className="w-full resize-none rounded-xl border border-slate-300 bg-white p-2.5 font-mono text-xs text-slate-800 outline-none focus:border-indigo-400"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-600">실시간 KaTeX 미리보기</label>
              <div
                ref={katexPreviewRef}
                data-testid="lasso-math-katex-preview"
                className="flex h-[104px] items-center justify-center overflow-auto rounded-xl border border-slate-200 bg-slate-50 p-3 text-slate-900"
              />
            </div>
          </div>

          {/* 하단 액션: 원본 잉크 교체 체크박스 + 취소 / 삽입 */}
          <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3">
            <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-700 select-none">
              <input
                type="checkbox"
                data-testid="lasso-math-replace-ink"
                checked={replaceInk}
                onChange={(e) => setReplaceInk(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
              />
              <span>원본 잉크 교체 (선택한 손글씨 삭제)</span>
            </label>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
              >
                취소
              </button>
              <button
                type="button"
                data-testid="lasso-math-insert-btn"
                disabled={loading}
                onClick={handleInsert}
                className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white shadow-xs transition hover:bg-indigo-700 disabled:opacity-50"
              >
                <Check size={14} />
                <span>삽입</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </FloatingPortal>
  );
}
