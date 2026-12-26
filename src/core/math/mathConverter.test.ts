import { describe, expect, it } from 'vitest';
import { convertInputToLatex, formatMarkdownMath } from './mathConverter';

describe('mathConverter (비-AI 오프라인 한글/영어/수식 → KaTeX LaTeX 변환기)', () => {
  it('1. 한글 수식 표현(분수, 루트, 거듭제곱, 그리스 문자)을 LaTeX로 변환한다', () => {
    expect(convertInputToLatex('2분의 1')).toBe('\\frac{1}{2}');
    expect(convertInputToLatex('(a+b)분의 (c+d)')).toBe('\\frac{c+d}{a+b}');
    expect(convertInputToLatex('x의 제곱 + 루트(x+1)')).toBe('x^{2} + \\sqrt{x+1}');
    expect(convertInputToLatex('알파 + 베타 <= 파이')).toBe('\\alpha + \\beta \\le \\pi');
  });

  it('2. 영어 수식 표현과 ASCII 연산자를 LaTeX로 변환한다', () => {
    expect(convertInputToLatex('sqrt(x^2 + y^2)')).toBe('\\sqrt{x^2 + y^2}');
    expect(convertInputToLatex('a/b -> alpha + infty')).toBe('\\frac{a}{b} \\to \\alpha + \\infty');
    expect(convertInputToLatex('sum_{k=1}^{n} k != 0')).toBe('\\sum_{k=1}^{n} k \\neq 0');
  });

  it('3. 일반 한글 단어가 포함된 식은 \\text{...}로 감싸 KaTeX 마크다운 깨짐을 방지한다', () => {
    expect(convertInputToLatex('속도 = 거리 / 시간')).toBe('\\text{속도} = \\frac{\\text{거리}}{\\text{시간}}');
  });

  it('4. 이미 LaTeX 문법인 입력은 이중 변환하지 않고 보존한다', () => {
    expect(convertInputToLatex('\\frac{a}{b} + \\sum_{i=1}^n x_i')).toBe('\\frac{a}{b} + \\sum_{i=1}^n x_i');
  });

  it('5. 인라인($...$) 및 블록($$...$$) 마크다운 수식 포맷을 생성한다', () => {
    expect(formatMarkdownMath('\\frac{1}{2}', 'inline')).toBe('$\\frac{1}{2}$');
    expect(formatMarkdownMath('\\frac{1}{2}', 'block')).toBe('$$\n\\frac{1}{2}\n$$');
  });
});
