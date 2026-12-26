// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  createMathRecognizer,
  ensureLatexDelimiters,
  MyScriptMathAdapter,
  OnnxTransformersMathAdapter,
  rasterizeStrokesToImage,
  type CommittedStroke,
} from './offlineMathRecognizer';

function makeStroke(id: string, pts: Array<[number, number]>, size = 4): CommittedStroke {
  return {
    id,
    tool: 'pencil',
    color: '#ef4444',
    size,
    points: pts.map(([x, y]) => [x, y, 0.5]),
  };
}

describe('offlineMathRecognizer (비생성형 오프라인 수식 인식 어댑터)', () => {
  it('1. 생성형 AI API 호출/임포트 코드가 모듈에 전혀 포함되지 않는다', () => {
    const src = readFileSync(resolve(__dirname, 'offlineMathRecognizer.ts'), 'utf8');
    expect(src).not.toMatch(/@google\/genai|@ai-sdk|openai|anthropic|generativelanguage/i);
  });

  it('2. rasterizeStrokesToImage는 흰 배경 + 검은 잉크 + 24px 패딩으로 고해상도 래스터화한다', async () => {
    const fillRectSpy = vi.fn();
    const origCreateElement = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
      const el = origCreateElement(tag);
      if (tag === 'canvas') {
        Object.assign(el, {
          getContext: () => ({
            save: vi.fn(),
            restore: vi.fn(),
            scale: vi.fn(),
            fillRect: fillRectSpy,
            beginPath: vi.fn(),
            moveTo: vi.fn(),
            lineTo: vi.fn(),
            stroke: vi.fn(),
            fillStyle: '',
            strokeStyle: '',
            lineCap: '',
            lineJoin: '',
            lineWidth: 1,
          }),
          toDataURL: () => 'data:image/png;base64,MOCK',
          toBlob: (cb: (b: Blob) => void) => cb(new Blob(['mock'], { type: 'image/png' })),
        });
      }
      return el;
    });

    const strokes: CommittedStroke[] = [makeStroke('s1', [[10, 20], [50, 60]], 4)];
    const res = await rasterizeStrokesToImage(strokes, 24, 2);

    // bbox: [8..52] x [18..62] -> width = 44 + 48 = 92, height = 44 + 48 = 92, scale 2 -> 184x184
    expect(res.width).toBe(184);
    expect(res.height).toBe(184);
    expect(fillRectSpy).toHaveBeenCalledWith(0, 0, 92, 92);
    expect(res.dataUrl).toBe('data:image/png;base64,MOCK');
    vi.restoreAllMocks();
  });

  it('3. 기본 1순위 어댑터(OnnxTransformersMathAdapter)가 CommittedStroke[]를 $...$/$$...$$ LaTeX로 변환하고 진행률을 보고한다', async () => {
    const adapter = createMathRecognizer({});
    expect(adapter).toBeInstanceOf(OnnxTransformersMathAdapter);

    const progressEvents: number[] = [];
    const unsub = adapter.subscribeProgress?.((s) => progressEvents.push(s.progress));

    const strokes: CommittedStroke[] = [
      // '1'
      makeStroke('s1', [[20, 10], [20, 70]]),
      // '+'
      makeStroke('s2', [[60, 15], [60, 65]]),
      makeStroke('s3', [[40, 40], [80, 40]]),
      // '2'
      makeStroke('s4', [[100, 20], [115, 10], [130, 18], [135, 32], [115, 50], [100, 70], [135, 70]]),
    ];

    const res = await adapter.recognizeFromStrokes(strokes);
    unsub?.();

    expect(res.latex).toBe('$ 1+2 $');
    expect(res.confidence).toBeGreaterThan(0.5);
    expect(progressEvents).toContain(100);
  });

  it('4. NEXT_PUBLIC_MYSCRIPT_APP_KEY 설정 시 2순위 MyScriptMathAdapter로 자동 전환된다', async () => {
    const adapter = createMathRecognizer({ NEXT_PUBLIC_MYSCRIPT_APP_KEY: 'demo-myscript-key' });
    expect(adapter).toBeInstanceOf(MyScriptMathAdapter);
    expect(adapter.name).toBe('myscript-iink-stub');

    const res = await adapter.recognizeFromStrokes([makeStroke('s1', [[20, 10], [20, 70]])]);
    expect(res.latex).toBe('$ 1 $');
  });

  it('5. ensureLatexDelimiters는 인라인/블록 LaTeX 구분자를 보장한다', () => {
    expect(ensureLatexDelimiters('x^2 + 1', false)).toBe('$ x^2 + 1 $');
    expect(ensureLatexDelimiters('\\frac{1}{2}', true)).toBe('$$ \\frac{1}{2} $$');
    expect(ensureLatexDelimiters('$ a+b $', false)).toBe('$ a+b $');
  });
});
