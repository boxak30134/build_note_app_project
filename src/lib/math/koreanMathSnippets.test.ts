// @vitest-environment jsdom
import { describe, expect, it, beforeEach } from 'vitest';
import {
  BUILTIN_MATH_SNIPPETS,
  CUSTOM_MATH_SNIPPETS_KEY,
  loadMathSnippets,
  saveCustomMathSnippets,
  searchMathSnippets,
} from './koreanMathSnippets';

describe('koreanMathSnippets (한글/영어 수식 스니펫 사전 및 커스텀 병합)', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('1. 명세된 22종 필수 기본 스니펫이 모두 포함되어 있다', () => {
    const commands = BUILTIN_MATH_SNIPPETS.map((s) => s.command);
    const required = [
      '/분수',
      '/루트',
      '/n제곱근',
      '/위첨자',
      '/아래첨자',
      '/극한',
      '/적분',
      '/시그마',
      '/곱',
      '/편미분',
      '/합동',
      '/gcd',
      '/모든',
      '/존재',
      '/포함',
      '/부분집합',
      '/임플라이',
      '/동치',
      '/행렬2',
      '/케이스',
      '/절댓값',
      '/중괄호',
    ];
    for (const cmd of required) {
      expect(commands).toContain(cmd);
    }
    expect(BUILTIN_MATH_SNIPPETS.length).toBeGreaterThanOrEqual(22);
  });

  it('2. 한글 별칭과 영어 별칭 모두 정확히 검색된다', () => {
    expect(searchMathSnippets('적분')[0]?.id).toBe('int');
    expect(searchMathSnippets('int')[0]?.id).toBe('int');
    expect(searchMathSnippets('frac')[0]?.id).toBe('frac');
    expect(searchMathSnippets('분수')[0]?.id).toBe('frac');
    expect(searchMathSnippets('최대공약수')[0]?.id).toBe('gcd');
    expect(searchMathSnippets('mod')[0]?.id).toBe('mod');
  });

  it('3. localStorage 커스텀 스니펫이 기본 사전과 병합된다', () => {
    saveCustomMathSnippets([
      {
        id: 'custom-vec',
        command: '/벡터',
        aliases: ['/vec'],
        keywords: ['벡터', 'vector'],
        template: '\\vec{$1}$0',
        category: '기본 연산',
        description: '커스텀 벡터 표기',
        previewLatex: '\\vec{v}',
      },
    ]);

    expect(localStorage.getItem(CUSTOM_MATH_SNIPPETS_KEY)).toContain('/벡터');
    const merged = loadMathSnippets();
    expect(searchMathSnippets('벡터', merged)[0]?.template).toBe('\\vec{$1}$0');
    expect(searchMathSnippets('적분', merged)[0]?.id).toBe('int');
  });
});
