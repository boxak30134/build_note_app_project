// src/core/math/mathConverter.ts
// 생성형 AI API 없이 100% 오프라인 규칙 기반으로 한글/영어/기호 수식을 KaTeX(LaTeX) 형식으로 변환한다.

export type MathMode = 'inline' | 'block';

export interface MathSymbolPreset {
  label: string;
  insert: string;
  title: string;
}

export const MATH_SYMBOL_PALETTE: MathSymbolPreset[] = [
  { label: 'a/b', insert: '\\frac{}{}', title: '분수 (\\frac)' },
  { label: '√x', insert: '\\sqrt{}', title: '제곱근 (\\sqrt)' },
  { label: 'x²', insert: '^{2}', title: '제곱 (^{2})' },
  { label: 'xₙ', insert: '_{n}', title: '아래첨자 (_{n})' },
  { label: '∫', insert: '\\int_{a}^{b} ', title: '정적분 (\\int)' },
  { label: '∑', insert: '\\sum_{k=1}^{n} ', title: '시그마 합 (\\sum)' },
  { label: 'lim', insert: '\\lim_{x \\to 0} ', title: '극한 (\\lim)' },
  { label: 'α', insert: '\\alpha ', title: '알파 (\\alpha)' },
  { label: 'β', insert: '\\beta ', title: '베타 (\\beta)' },
  { label: 'θ', insert: '\\theta ', title: '세타 (\\theta)' },
  { label: 'π', insert: '\\pi ', title: '파이 (\\pi)' },
  { label: '≤', insert: '\\le ', title: '작거나 같다 (\\le)' },
  { label: '≥', insert: '\\ge ', title: '크거나 같다 (\\ge)' },
  { label: '≠', insert: '\\neq ', title: '같지 않다 (\\neq)' },
  { label: '∞', insert: '\\infty ', title: '무한대 (\\infty)' },
  { label: '→', insert: '\\to ', title: '화살표 (\\to)' },
];

const KOREAN_GREEK_AND_SYMBOLS: Array<[RegExp, string]> = [
  [/무한대/g, '\\infty'],
  [/플러스마이너스/g, '\\pm'],
  [/작거나\s*같다/g, '\\le'],
  [/크거나\s*같다/g, '\\ge'],
  [/같지\s*않다/g, '\\neq'],
  [/공집합/g, '\\emptyset'],
  [/자연로그/g, '\\ln'],
  [/코사인/g, '\\cos'],
  [/탄젠트/g, '\\tan'],
  [/사인/g, '\\sin'],
  [/로그/g, '\\log'],
  [/적분/g, '\\int'],
  [/시그마/g, '\\sum'],
  [/리미트|극한/g, '\\lim'],
  [/곱하기/g, '\\times'],
  [/나누기/g, '\\div'],
  [/화살표/g, '\\to'],
  [/알파/g, '\\alpha'],
  [/베타/g, '\\beta'],
  [/감마/g, '\\gamma'],
  [/델타/g, '\\delta'],
  [/입실론/g, '\\epsilon'],
  [/세타/g, '\\theta'],
  [/람다/g, '\\lambda'],
  [/뮤/g, '\\mu'],
  [/파이/g, '\\pi'],
  [/오메가/g, '\\omega'],
  [/타우/g, '\\tau'],
  [/프시/g, '\\psi'],
  [/크시/g, '\\xi'],
];

const ENGLISH_LATEX_WORDS = new Set([
  'alpha',
  'beta',
  'gamma',
  'delta',
  'epsilon',
  'zeta',
  'eta',
  'theta',
  'iota',
  'kappa',
  'lambda',
  'mu',
  'nu',
  'xi',
  'rho',
  'sigma',
  'tau',
  'phi',
  'chi',
  'psi',
  'omega',
  'Gamma',
  'Delta',
  'Theta',
  'Lambda',
  'Sigma',
  'Omega',
  'pi',
  'infty',
  'sum',
  'prod',
  'int',
  'lim',
  'sin',
  'cos',
  'tan',
  'csc',
  'sec',
  'cot',
  'arcsin',
  'arccos',
  'arctan',
  'sinh',
  'cosh',
  'tanh',
  'log',
  'ln',
  'exp',
  'max',
  'min',
  'sup',
  'inf',
  'forall',
  'exists',
  'emptyset',
  'subset',
  'subseteq',
  'supset',
  'supseteq',
  'cup',
  'cap',
  'cdot',
  'times',
  'div',
  'pm',
  'mp',
  'approx',
  'equiv',
  'neq',
  'leq',
  'geq',
  'partial',
  'nabla',
]);

function stripOuterParens(expr: string): string {
  const trimmed = expr.trim();
  if (trimmed.startsWith('(') && trimmed.endsWith(')')) {
    let depth = 0;
    for (let i = 0; i < trimmed.length; i++) {
      if (trimmed[i] === '(') depth++;
      else if (trimmed[i] === ')') depth--;
      if (depth === 0 && i < trimmed.length - 1) return trimmed;
    }
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

/**
 * 사용자의 수식 입력(한글/영어/기호/LaTeX 혼합)을 KaTeX 호환 LaTeX 문자열로 결정론적 변환한다.
 * - 생성형 AI API를 사용하지 않는다.
 * - 이미 올바른 LaTeX(\frac, \sum, \text{...})인 부분은 이중 변환하지 않는다.
 */
export function convertInputToLatex(raw: string): string {
  let text = raw.trim();
  if (!text) return '';

  // 바깥쪽 $...$ 또는 $$...$$를 사용자가 직접 입력한 경우 내부 본문만 정규화
  if (text.startsWith('$$') && text.endsWith('$$') && text.length >= 4) {
    text = text.slice(2, -2).trim();
  } else if (text.startsWith('$') && text.endsWith('$') && text.length >= 2) {
    text = text.slice(1, -1).trim();
  }

  // 기존 \text{...} 구간 보호
  const preservedTexts: string[] = [];
  text = text.replace(/\\text\{[^}]*\}/g, (m) => {
    const idx = preservedTexts.push(m) - 1;
    return `__PRESERVED_TEXT_${idx}__`;
  });

  // 1. 한글 분수: "2분의 1", "(a+b)분의 (c+d)", "x분의 y"
  text = text.replace(
    /(\([^)]+\)|[^\s/+*=<>(),]+)\s*분의\s*(\([^)]+\)|[^\s/+*=<>(),]+)/g,
    (_, den: string, num: string) => `\\frac{${stripOuterParens(num)}}{${stripOuterParens(den)}}`,
  );

  // 2. 한글 제곱근: "세제곱근 x", "루트 (x+1)", "루트 x", "제곱근 x"
  text = text.replace(/세제곱근\s*\(([^)]+)\)/g, (_, inner: string) => `\\sqrt[3]{${inner.trim()}}`);
  text = text.replace(/세제곱근\s+([^\s,+*/=<>-]+)/g, (_, inner: string) => `\\sqrt[3]{${inner}}`);
  text = text.replace(/(?:제곱근|루트)\s*\(([^)]+)\)/g, (_, inner: string) => `\\sqrt{${inner.trim()}}`);
  text = text.replace(/(?:제곱근|루트)\s+([^\s,+*/=<>-]+)/g, (_, inner: string) => `\\sqrt{${inner}}`);

  // 3. 한글 거듭제곱: "x의 제곱", "x의 세제곱", "x의 n제곱"
  text = text.replace(/([a-zA-Z0-9)\]}]+)\s*의\s*제곱/g, '$1^{2}');
  text = text.replace(/([a-zA-Z0-9)\]}]+)\s*의\s*세제곱/g, '$1^{3}');
  text = text.replace(/([a-zA-Z0-9)\]}]+)\s*의\s*([a-zA-Z0-9]+)\s*제곱/g, '$1^{$2}');

  // 4. 한글 기호/그리스 문자 치환
  for (const [pattern, replacement] of KOREAN_GREEK_AND_SYMBOLS) {
    text = text.replace(pattern, replacement);
  }

  // 5. 영어 함수형 단축 표기: sqrt(...), vec(...), hat(...), bar(...)
  text = text.replace(/(?<!\\)\bsqrt\(([^)]+)\)/g, (_, inner: string) => `\\sqrt{${inner.trim()}}`);
  text = text.replace(/(?<!\\)\bvec\(([^)]+)\)/g, (_, inner: string) => `\\vec{${inner.trim()}}`);
  text = text.replace(/(?<!\\)\bhat\(([^)]+)\)/g, (_, inner: string) => `\\hat{${inner.trim()}}`);
  text = text.replace(/(?<!\\)\bbar\(([^)]+)\)/g, (_, inner: string) => `\\bar{${inner.trim()}}`);

  // 6. 슬래시 분수: a/b, (a+b)/(c+d), 거리/시간 (단, \command 내부나 // 주석 제외)
  text = text.replace(
    /(?<![\\/])(\([^)]+\)|[a-zA-Z0-9\uAC00-\uD7A3\\{}^_]+)\s*\/\s*(\([^)]+\)|[a-zA-Z0-9\uAC00-\uD7A3\\{}^_]+)/g,
    (_, num: string, den: string) => `\\frac{${stripOuterParens(num)}}{${stripOuterParens(den)}}`,
  );

  // 7. ASCII 관계·화살표 연산자
  text = text
    .replace(/<=>/g, '\\Leftrightarrow ')
    .replace(/=>/g, '\\Rightarrow ')
    .replace(/->/g, '\\to ')
    .replace(/<=/g, '\\le ')
    .replace(/>=/g, '\\ge ')
    .replace(/!=/g, '\\neq ')
    .replace(/~=/g, '\\approx ')
    .replace(/\+-/g, '\\pm ');

  // 8. 영어 LaTeX 키워드 (\ 미포함 단어만 변환, sum_{...} 등 뒤첨자 연결 포함)
  text = text.replace(/(?<![\\A-Za-z])infinity(?![A-Za-z])/gi, '\\infty');
  text = text.replace(/(?<![\\A-Za-z])([A-Za-z]+)(?![A-Za-z])/g, (word) => {
    if (ENGLISH_LATEX_WORDS.has(word)) return `\\${word}`;
    return word;
  });

  // 9. 변환 후 남은 한글 구절(예: "속도", "거리", "시간")은 KaTeX 깨짐 방지를 위해 \text{...}로 감싼다
  text = text.replace(/[\uAC00-\uD7A3]+(?:\s+[\uAC00-\uD7A3]+)*/g, (hangul) => `\\text{${hangul.trim()}}`);

  // 10. 보호된 \text{...} 복원 및 중복 공백 정리
  text = text.replace(/__PRESERVED_TEXT_(\d+)__/g, (_, idx: string) => preservedTexts[Number(idx)] ?? '');
  text = text.replace(/\s{2,}/g, ' ').trim();

  return text;
}

/**
 * LaTeX 문자열을 마크다운 수식($...$ 또는 $$...$$) 문자열로 포맷팅한다.
 */
export function formatMarkdownMath(latex: string, mode: MathMode): string {
  const clean = latex.trim();
  if (!clean) return '';
  return mode === 'block' ? `$$\n${clean}\n$$` : `$${clean}$`;
}
