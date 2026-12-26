import { describe, expect, it } from 'vitest';
import {
  composeHangulFromJamo,
  recognizeHandwriting,
  type Stroke,
} from './handwritingRecognizer';

function scaleStroke(pts: Array<[number, number]>, ox: number, oy: number, w = 60, h = 60): Stroke {
  return pts.map(([x, y]) => ({
    x: ox + (x / 100) * w,
    y: oy + (y / 100) * h,
  }));
}

describe('handwritingRecognizer (비-AI 오프라인 펜글씨 인식기)', () => {
  it('1. 수식 모드: 숫자 + 연산자 + 숫자 펜글씨를 KaTeX 수식으로 인식한다', () => {
    const strokes: Stroke[] = [
      // '1'
      scaleStroke([[50, 10], [50, 90]], 10, 20, 40, 60),
      // '+'
      scaleStroke([[50, 15], [50, 85]], 70, 20, 40, 60),
      scaleStroke([[15, 50], [85, 50]], 70, 20, 40, 60),
      // '2'
      scaleStroke([[20, 25], [40, 10], [70, 15], [80, 35], [50, 65], [20, 90], [85, 90]], 130, 20, 40, 60),
    ];

    const res = recognizeHandwriting(strokes, 'math');
    expect(res.latex).toBe('1+2');
  });

  it('2. 수식 모드 2D 레이아웃: 가로 분수선 위·아래 획을 \\frac{분자}{분모}로 구조화한다', () => {
    const strokes: Stroke[] = [
      // 분자 '1' (위쪽)
      scaleStroke([[50, 10], [50, 90]], 70, 5, 30, 35),
      // 분수 가로선 '-' (중앙)
      scaleStroke([[10, 50], [90, 50]], 40, 45, 90, 10),
      // 분모 '2' (아래쪽)
      scaleStroke([[20, 25], [40, 10], [70, 15], [80, 35], [50, 65], [20, 90], [85, 90]], 65, 65, 40, 40),
    ];

    const res = recognizeHandwriting(strokes, 'math');
    expect(res.latex).toBe('\\frac{1}{2}');
  });

  it('3. 영어 모드: 알파벳 펜글씨를 인식한다', () => {
    const strokes: Stroke[] = [
      // 'a'
      scaleStroke([[72, 32], [44, 26], [22, 48], [30, 76], [62, 76], [74, 42], [76, 80]], 10, 20, 50, 60),
      // 'b'
      scaleStroke([[26, 10], [26, 86]], 80, 20, 50, 60),
      scaleStroke([[26, 54], [56, 42], [78, 60], [64, 84], [26, 84]], 80, 20, 50, 60),
    ];

    const res = recognizeHandwriting(strokes, 'english');
    expect(res.text).toBe('ab');
  });

  it('4. 한글 모드: 자모 펜글씨를 인식하고 초성·중성·종성 오토마타로 음절을 조합한다', () => {
    expect(composeHangulFromJamo(['ㅎ', 'ㅏ', 'ㄴ', 'ㄱ', 'ㅡ', 'ㄹ'])).toBe('한글');

    const strokes: Stroke[] = [
      // 'ㄱ'
      scaleStroke([[20, 22], [80, 22], [78, 82]], 10, 20, 50, 60),
      // 'ㅏ'
      scaleStroke([[40, 14], [40, 86]], 75, 20, 40, 60),
      scaleStroke([[40, 50], [78, 50]], 75, 20, 40, 60),
    ];

    const res = recognizeHandwriting(strokes, 'korean');
    expect(res.text).toBe('가');
  });
});
