import { describe, expect, it } from 'vitest';
import { parseSnippetTemplate, SnippetTabStopManager } from './snippetTabStopManager';

describe('snippetTabStopManager (플레이스홀더 파싱 및 상태 스택 엔진)', () => {
  it('1. parseSnippetTemplate는 $1..$0 플레이스홀더를 빈 문자열로 치환하고 순서를 정렬한다', () => {
    const parsed = parseSnippetTemplate('\\int_{$1}^{$2} $3 \\, d$4$0');
    expect(parsed.text).toBe('\\int_{}^{}  \\, d');
    expect(parsed.stops.map((s) => s.index)).toEqual([1, 2, 3, 4, 0]);
    expect(parsed.stops[0].offset).toBe('\\int_{'.length);
    expect(parsed.stops[1].offset).toBe('\\int_{}^{'.length);
    expect(parsed.stops[4].offset).toBe(parsed.text.length);
  });

  it('2. nextStop / prevStop 이동 및 $0 도달 시 세션을 종료한다', () => {
    const mgr = new SnippetTabStopManager();
    const parsed = parseSnippetTemplate('\\frac{$1}{$2}$0');
    const { initialCursorPos } = mgr.pushSession({
      basePos: 2,
      parsed,
      wrapFrom: 1,
      wrapTo: 2 + parsed.text.length + 1,
      wrappedWithDollars: true,
    });

    expect(initialCursorPos).toBe(2 + '\\frac{'.length);
    expect(mgr.isActive()).toBe(true);

    // $1 -> $2
    const step2 = mgr.nextStop();
    expect(step2.finished).toBe(false);
    expect(step2.targetRange?.index).toBe(2);

    // Shift+Tab: $2 -> $1
    const back = mgr.prevStop();
    expect(back.moved).toBe(true);
    expect(back.targetRange?.index).toBe(1);

    // $1 -> $2 -> $0 (종료)
    mgr.nextStop();
    const end = mgr.nextStop();
    expect(end.finished).toBe(true);
    expect(end.targetRange?.index).toBe(0);
    expect(mgr.isActive()).toBe(false);
  });

  it('3. 중첩 스니펫 push/pop 스택을 지원한다', () => {
    const mgr = new SnippetTabStopManager();
    const outer = parseSnippetTemplate('\\int_{$1}^{$2}$0');
    const inner = parseSnippetTemplate('\\frac{$1}{$2}$0');

    mgr.pushSession({
      basePos: 2,
      parsed: outer,
      wrapFrom: 1,
      wrapTo: 15,
      wrappedWithDollars: true,
    });
    expect(mgr.getStack().length).toBe(1);

    mgr.pushSession({
      basePos: 8,
      parsed: inner,
      wrapFrom: 1,
      wrapTo: 24,
      wrappedWithDollars: false,
    });
    expect(mgr.getStack().length).toBe(2);

    // inner $1 -> $2 -> $0(pop)
    expect(mgr.nextStop().finished).toBe(false);
    expect(mgr.nextStop().finished).toBe(true);
    expect(mgr.getStack().length).toBe(1);
    expect(mgr.isActive()).toBe(true);
  });
});
