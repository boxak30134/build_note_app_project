// src/lib/math/koreanMathSnippets.ts
// 생성형 AI 없이 즉시 동작하는 한글/영어 슬래시(/) 수식 스니펫 사전 및 localStorage 커스텀 병합 유틸리티.

export type MathSnippetCategory = '기본 연산' | '미적분/해석' | '대수/정수론/논리' | '구조/괄호';

export interface MathSnippet {
  id: string;
  /** 기본 한글 슬래시 커맨드 (예: '/분수') */
  command: string;
  /** 영어 및 보조 별칭 (예: ['/frac']) */
  aliases: string[];
  /** 검색 키워드 */
  keywords: string[];
  /** $1, $2, ..., $0 플레이스홀더를 포함한 LaTeX 템플릿 */
  template: string;
  category: MathSnippetCategory;
  description: string;
  /** 팝오버 내 KaTeX 미리보기용 샘플 LaTeX */
  previewLatex: string;
  /** 사용자 커스텀 스니펫 여부 */
  isCustom?: boolean;
}

export const CUSTOM_MATH_SNIPPETS_KEY = 'eduink-custom-math-snippets';

export const BUILTIN_MATH_SNIPPETS: MathSnippet[] = [
  // 기본 연산
  {
    id: 'frac',
    command: '/분수',
    aliases: ['/frac'],
    keywords: ['분수', 'fraction', 'frac', '나누기', '몫'],
    template: '\\frac{$1}{$2}$0',
    category: '기본 연산',
    description: '분수 (분자 / 분모)',
    previewLatex: '\\frac{a}{b}',
  },
  {
    id: 'sqrt',
    command: '/루트',
    aliases: ['/sqrt'],
    keywords: ['루트', '제곱근', 'sqrt', 'root'],
    template: '\\sqrt{$1}$0',
    category: '기본 연산',
    description: '제곱근 (√)',
    previewLatex: '\\sqrt{x}',
  },
  {
    id: 'nroot',
    command: '/n제곱근',
    aliases: ['/nroot', '/nthroot'],
    keywords: ['n제곱근', '거듭제곱근', 'nthroot', 'nroot', 'root'],
    template: '\\sqrt[$1]{$2}$0',
    category: '기본 연산',
    description: 'n제곱근 (ⁿ√)',
    previewLatex: '\\sqrt[n]{x}',
  },
  {
    id: 'sup',
    command: '/위첨자',
    aliases: ['/sup', '/pow'],
    keywords: ['위첨자', '지수', '거듭제곱', 'superscript', 'power', 'sup'],
    template: '^{$1}$0',
    category: '기본 연산',
    description: '위첨자 / 거듭제곱',
    previewLatex: 'x^{n}',
  },
  {
    id: 'subidx',
    command: '/아래첨자',
    aliases: ['/subidx', '/_'],
    keywords: ['아래첨자', '인덱스', 'subscript', 'index'],
    template: '_{$1}$0',
    category: '기본 연산',
    description: '아래첨자 / 수열 인덱스',
    previewLatex: 'a_{n}',
  },

  // 미적분/해석
  {
    id: 'lim',
    command: '/극한',
    aliases: ['/lim'],
    keywords: ['극한', '리미트', 'limit', 'lim'],
    template: '\\lim_{$1 \\to $2} $0',
    category: '미적분/해석',
    description: '극한 (lim)',
    previewLatex: '\\lim_{x \\to 0} f(x)',
  },
  {
    id: 'int',
    command: '/적분',
    aliases: ['/int'],
    keywords: ['적분', '정적분', '인테그랄', 'integral', 'int'],
    template: '\\int_{$1}^{$2} $3 \\, d$4$0',
    category: '미적분/해석',
    description: '정적분 (구간·피적분함수·변수)',
    previewLatex: '\\int_{a}^{b} f(x)\\,dx',
  },
  {
    id: 'sum',
    command: '/시그마',
    aliases: ['/sum'],
    keywords: ['시그마', '합', '급수', 'sigma', 'sum'],
    template: '\\sum_{$1}^{$2} $0',
    category: '미적분/해석',
    description: '합 기호 (∑)',
    previewLatex: '\\sum_{k=1}^{n} a_k',
  },
  {
    id: 'prod',
    command: '/곱',
    aliases: ['/prod'],
    keywords: ['곱', '누승', '파이', 'product', 'prod'],
    template: '\\prod_{$1}^{$2} $0',
    category: '미적분/해석',
    description: '곱 기호 (∏)',
    previewLatex: '\\prod_{k=1}^{n} x_k',
  },
  {
    id: 'partial',
    command: '/편미분',
    aliases: ['/partial', '/pd'],
    keywords: ['편미분', '도함수', 'partial', 'derivative'],
    template: '\\frac{\\partial $1}{\\partial $2}$0',
    category: '미적분/해석',
    description: '편미분 분수 표기 (∂)',
    previewLatex: '\\frac{\\partial f}{\\partial x}',
  },

  // 대수/정수론/논리
  {
    id: 'mod',
    command: '/합동',
    aliases: ['/mod'],
    keywords: ['합동', '모듈러', '나머지', 'mod', 'congruent'],
    template: '$1 \\equiv $2 \\pmod{$3}$0',
    category: '대수/정수론/논리',
    description: '합동식 (≡ mod)',
    previewLatex: 'a \\equiv b \\pmod{m}',
  },
  {
    id: 'gcd',
    command: '/gcd',
    aliases: ['/최대공약수'],
    keywords: ['최대공약수', '공약수', 'gcd'],
    template: '\\gcd($1, $2)$0',
    category: '대수/정수론/논리',
    description: '최대공약수 gcd(a, b)',
    previewLatex: '\\gcd(a, b)',
  },
  {
    id: 'forall',
    command: '/모든',
    aliases: ['/forall'],
    keywords: ['모든', '임의의', '전칭', 'forall', 'all'],
    template: '\\forall $1, \\; $0',
    category: '대수/정수론/논리',
    description: '전칭 기호 (∀)',
    previewLatex: '\\forall x \\in \\mathbb{R}',
  },
  {
    id: 'exists',
    command: '/존재',
    aliases: ['/exists'],
    keywords: ['존재', '어떤', '존재기호', 'exists'],
    template: '\\exists $1, \\; $0',
    category: '대수/정수론/논리',
    description: '존재 기호 (∃)',
    previewLatex: '\\exists x > 0',
  },
  {
    id: 'in',
    command: '/포함',
    aliases: ['/in'],
    keywords: ['포함', '원소', '속한다', 'element', 'in'],
    template: '\\in $0',
    category: '대수/정수론/논리',
    description: '원소 포함 기호 (∈)',
    previewLatex: 'x \\in A',
  },
  {
    id: 'subset',
    command: '/부분집합',
    aliases: ['/sub'],
    keywords: ['부분집합', '집합', 'subset', 'sub'],
    template: '\\subset $0',
    category: '대수/정수론/논리',
    description: '부분집합 기호 (⊂)',
    previewLatex: 'A \\subset B',
  },
  {
    id: 'implies',
    command: '/임플라이',
    aliases: ['/to'],
    keywords: ['임플라이', '이면', '함의', '화살표', 'implies', 'to'],
    template: '\\implies $0',
    category: '대수/정수론/논리',
    description: '논리적 함의 (⟹)',
    previewLatex: 'P \\implies Q',
  },
  {
    id: 'iff',
    command: '/동치',
    aliases: ['/iff'],
    keywords: ['동치', '필요충분', 'iff', 'equivalent'],
    template: '\\iff $0',
    category: '대수/정수론/논리',
    description: '필요충분조건 동치 (⟺)',
    previewLatex: 'P \\iff Q',
  },

  // 구조/괄호
  {
    id: 'matrix2',
    command: '/행렬2',
    aliases: ['/matrix2', '/pmatrix'],
    keywords: ['행렬', '2x2', 'matrix', 'pmatrix'],
    template: '\\begin{pmatrix} $1 & $2 \\\\ $3 & $4 \\end{pmatrix}$0',
    category: '구조/괄호',
    description: '2×2 괄호 행렬',
    previewLatex: '\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}',
  },
  {
    id: 'cases',
    command: '/케이스',
    aliases: ['/cases'],
    keywords: ['케이스', '조건', '조각함수', '경우', 'cases'],
    template: '\\begin{cases} $1 & $2 \\\\ $3 & $4 \\end{cases}$0',
    category: '구조/괄호',
    description: '조건 분기 (cases)',
    previewLatex: '\\begin{cases} x & x \\ge 0 \\\\ -x & x < 0 \\end{cases}',
  },
  {
    id: 'abs',
    command: '/절댓값',
    aliases: ['/abs'],
    keywords: ['절댓값', '절대값', '노름', 'abs'],
    template: '\\left| $1 \\right|$0',
    category: '구조/괄호',
    description: '크기 조절 절댓값 (|x|)',
    previewLatex: '\\left| x \\right|',
  },
  {
    id: 'braces',
    command: '/중괄호',
    aliases: ['/braces', '/set'],
    keywords: ['중괄호', '집합괄호', 'braces', 'set'],
    template: '\\left\\{ $1 \\right\\}$0',
    category: '구조/괄호',
    description: '크기 조절 중괄호 ({...})',
    previewLatex: '\\left\\{ x \\mid x > 0 \\right\\}',
  },
];

/**
 * localStorage에 저장된 사용자 커스텀 스니펫을 로드해 기본 사전과 병합한다.
 * 동일 id 또는 command가 있으면 커스텀 스니펫이 우선한다.
 */
export function loadMathSnippets(): MathSnippet[] {
  let custom: MathSnippet[] = [];
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(CUSTOM_MATH_SNIPPETS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as unknown;
        if (Array.isArray(parsed)) {
          custom = parsed
            .filter(
              (item): item is MathSnippet =>
                Boolean(item && typeof item === 'object' && typeof (item as MathSnippet).command === 'string' && typeof (item as MathSnippet).template === 'string'),
            )
            .map((item) => ({
              ...item,
              command: item.command.startsWith('/') ? item.command : `/${item.command}`,
              aliases: Array.isArray(item.aliases) ? item.aliases : [],
              keywords: Array.isArray(item.keywords) ? item.keywords : [],
              category: item.category || '기본 연산',
              description: item.description || item.command,
              previewLatex: item.previewLatex || item.template.replace(/\$\d+/g, 'x'),
              isCustom: true,
            }));
        }
      }
    }
  } catch {
    custom = [];
  }

  if (custom.length === 0) return BUILTIN_MATH_SNIPPETS;

  const merged = new Map<string, MathSnippet>();
  for (const s of BUILTIN_MATH_SNIPPETS) {
    merged.set(s.id, s);
  }
  for (const c of custom) {
    merged.set(c.id, c);
  }
  return Array.from(merged.values());
}

/**
 * 사용자 커스텀 스니펫 배열을 localStorage에 저장한다.
 */
export function saveCustomMathSnippets(snippets: MathSnippet[]): void {
  if (typeof localStorage === 'undefined') return;
  localStorage.setItem(CUSTOM_MATH_SNIPPETS_KEY, JSON.stringify(snippets));
}

/**
 * `/` 뒤 쿼리 문자열로 한글/영어 별칭 및 키워드를 검색해 우선순위 순으로 반환한다.
 */
export function searchMathSnippets(query: string, snippets: MathSnippet[] = loadMathSnippets()): MathSnippet[] {
  const clean = query.replace(/^\/+/, '').trim().toLowerCase();
  if (!clean) return snippets;

  const scored: Array<{ snippet: MathSnippet; rank: number }> = [];

  for (const s of snippets) {
    const cmd = s.command.replace(/^\/+/, '').toLowerCase();
    const aliases = s.aliases.map((a) => a.replace(/^\/+/, '').toLowerCase());
    const keywords = s.keywords.map((k) => k.toLowerCase());

    let rank = Infinity;
    if (cmd === clean || aliases.includes(clean)) {
      rank = 0;
    } else if (cmd.startsWith(clean) || aliases.some((a) => a.startsWith(clean))) {
      rank = 1;
    } else if (keywords.some((k) => k.startsWith(clean))) {
      rank = 2;
    } else if (
      cmd.includes(clean) ||
      aliases.some((a) => a.includes(clean)) ||
      keywords.some((k) => k.includes(clean)) ||
      s.description.toLowerCase().includes(clean)
    ) {
      rank = 3;
    }

    if (Number.isFinite(rank)) {
      scored.push({ snippet: s, rank });
    }
  }

  return scored
    .sort((a, b) => a.rank - b.rank || a.snippet.command.localeCompare(b.snippet.command, 'ko'))
    .map((entry) => entry.snippet);
}
