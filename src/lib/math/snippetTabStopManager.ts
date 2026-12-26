// src/lib/math/snippetTabStopManager.ts
// 수식 스니펫의 $1, $2, ..., $0 탭 스톱(Tab Stop) 위치를 상태 스택으로 추적하고
// Tab / Shift+Tab 이동 및 ProseMirror 트랜잭션 매핑을 관리하는 엔진.

import type { Mapping } from '@tiptap/pm/transform';

export interface ParsedStopOffset {
  /** 플레이스홀더 번호 (1, 2, ..., 0) */
  index: number;
  /** 치환된 문자열 내에서의 0-based 문자 오프셋 */
  offset: number;
}

export interface ParsedSnippet {
  text: string;
  stops: ParsedStopOffset[];
}

export interface TabStopRange {
  index: number;
  from: number;
  to: number;
}

export interface SnippetSession {
  id: string;
  /** 정렬된 탭 스톱 목록 ($1, $2, ..., $0) */
  stops: TabStopRange[];
  /** 현재 활성 탭 스톱 인덱스 (stops 배열 내 인덱스) */
  activeIndex: number;
  /** 이 스니펫을 감싸는 수식 블록 범위 (외부 자동 래핑 시 '$...$' 전체 범위) */
  wrapFrom: number;
  wrapTo: number;
  /** 이 세션이 삽입할 때 바깥쪽에 '$ ... $'를 새로 감쌌는지 여부 */
  wrappedWithDollars: boolean;
}

let sessionSeq = 0;

/**
 * 스니펫 템플릿에서 `$1`, `$2`, ..., `$0` 플레이스홀더를 빈 문자열로 치환하고
 * 정렬된 탭 스톱 오프셋 목록(`1, 2, ..., 0`)을 추출한다.
 */
export function parseSnippetTemplate(template: string): ParsedSnippet {
  const placeholderRe = /\$(\d+)/g;
  const rawStops: ParsedStopOffset[] = [];
  let text = '';
  let lastIdx = 0;
  let match: RegExpExecArray | null;

  while ((match = placeholderRe.exec(template)) !== null) {
    text += template.slice(lastIdx, match.index);
    const stopIndex = Number(match[1]);
    rawStops.push({ index: stopIndex, offset: text.length });
    lastIdx = match.index + match[0].length;
  }
  text += template.slice(lastIdx);

  // $1, $2, ... 오름차순 후 마지막에 $0 배치
  const nonZero = rawStops.filter((s) => s.index > 0).sort((a, b) => a.index - b.index);
  const zero = rawStops.filter((s) => s.index === 0);
  const stops = [...nonZero, ...zero];

  if (stops.length === 0) {
    stops.push({ index: 0, offset: text.length });
  }

  return { text, stops };
}

/**
 * 중첩 스니펫까지 지원하는 상태 스택 기반 Tab Stop 관리자.
 */
export class SnippetTabStopManager {
  private stack: SnippetSession[] = [];

  public isActive(): boolean {
    return this.stack.length > 0;
  }

  public getActiveSession(): SnippetSession | null {
    return this.stack.length > 0 ? this.stack[this.stack.length - 1] : null;
  }

  public getStack(): readonly SnippetSession[] {
    return this.stack;
  }

  public getCurrentStop(): TabStopRange | null {
    const s = this.getActiveSession();
    if (!s) return null;
    return s.stops[s.activeIndex] ?? null;
  }

  /**
   * 새 스니펫 세션을 스택에 push하고 초기 커서 위치($1 또는 $0)를 반환한다.
   */
  public pushSession(params: {
    basePos: number;
    parsed: ParsedSnippet;
    wrapFrom: number;
    wrapTo: number;
    wrappedWithDollars: boolean;
  }): { session: SnippetSession; initialCursorPos: number } {
    sessionSeq += 1;
    const stops: TabStopRange[] = params.parsed.stops.map((s) => ({
      index: s.index,
      from: params.basePos + s.offset,
      to: params.basePos + s.offset,
    }));

    const session: SnippetSession = {
      id: `snippet-${sessionSeq}`,
      stops,
      activeIndex: 0,
      wrapFrom: params.wrapFrom,
      wrapTo: params.wrapTo,
      wrappedWithDollars: params.wrappedWithDollars,
    };

    this.stack.push(session);
    const first = stops[0];
    return { session, initialCursorPos: first ? first.from : params.wrapTo };
  }

  /**
   * ProseMirror 트랜잭션(mapping)에 맞춰 스택 내 모든 스톱과 래핑 범위를 갱신한다.
   * - 활성 스톱(activeIndex) 이전 스톱은 왼쪽 바이어스(-1)로 유지
   * - 활성 스톱 자체는 from(-1) ~ to(1)로 확장해 0폭 플레이스홀더 내부 입력을 포착
   * - 활성 스톱 이후 스톱($0 등 인접 스톱 포함)은 오른쪽 바이어스(1)로 밀어낸다
   */
  public applyMapping(mapping: Mapping): void {
    for (const session of this.stack) {
      session.wrapFrom = mapping.map(session.wrapFrom, -1);
      session.wrapTo = mapping.map(session.wrapTo, 1);

      session.stops = session.stops.map((stop, idx) => {
        if (idx < session.activeIndex) {
          return {
            ...stop,
            from: mapping.map(stop.from, -1),
            to: mapping.map(stop.to, -1),
          };
        }
        if (idx === session.activeIndex) {
          const nextFrom = mapping.map(stop.from, -1);
          const nextTo = Math.max(nextFrom, mapping.map(stop.to, 1));
          return { ...stop, from: nextFrom, to: nextTo };
        }
        return {
          ...stop,
          from: mapping.map(stop.from, 1),
          to: mapping.map(stop.to, 1),
        };
      });
    }
  }

  /**
   * Tab 키: 다음 탭 스톱($2 → $3 → ... → $0)으로 이동한다.
   * $0에 도달하거나 마지막 스톱을 넘기면 해당 세션을 pop하고 종료 결과(finished: true)를 반환한다.
   */
  public nextStop(): {
    moved: boolean;
    finished: boolean;
    targetPos: number | null;
    targetRange: TabStopRange | null;
    finishedSession: SnippetSession | null;
  } {
    const session = this.getActiveSession();
    if (!session) {
      return { moved: false, finished: false, targetPos: null, targetRange: null, finishedSession: null };
    }

    const nextIdx = session.activeIndex + 1;
    if (nextIdx >= session.stops.length) {
      const popped = this.stack.pop() ?? null;
      const lastStop = popped?.stops[popped.stops.length - 1] ?? null;
      return {
        moved: true,
        finished: true,
        targetPos: lastStop ? lastStop.to : popped?.wrapTo ?? null,
        targetRange: lastStop,
        finishedSession: popped,
      };
    }

    session.activeIndex = nextIdx;
    const stop = session.stops[nextIdx];

    // $0 스톱에 도달하면 즉시 세션 종료 ($0이 최종 탈출 위치)
    if (stop.index === 0) {
      const popped = this.stack.pop() ?? null;
      return {
        moved: true,
        finished: true,
        targetPos: stop.to,
        targetRange: stop,
        finishedSession: popped,
      };
    }

    return {
      moved: true,
      finished: false,
      targetPos: stop.from,
      targetRange: stop,
      finishedSession: null,
    };
  }

  /**
   * Shift + Tab 키: 이전 탭 스톱으로 이동한다.
   */
  public prevStop(): {
    moved: boolean;
    targetPos: number | null;
    targetRange: TabStopRange | null;
  } {
    const session = this.getActiveSession();
    if (!session || session.activeIndex <= 0) {
      return { moved: false, targetPos: null, targetRange: null };
    }
    session.activeIndex -= 1;
    const stop = session.stops[session.activeIndex];
    return {
      moved: true,
      targetPos: stop.from,
      targetRange: stop,
    };
  }

  /**
   * Esc 또는 외부 클릭 시 모든 스니펫 세션을 종료하고 루트(또는 최상위) 세션을 반환한다.
   */
  public exitAll(): SnippetSession[] {
    const cleared = [...this.stack];
    this.stack = [];
    return cleared;
  }

  public popSession(): SnippetSession | null {
    return this.stack.pop() ?? null;
  }
}
