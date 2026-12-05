// @vitest-environment jsdom
import { createRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { DualInkCanvas } from '../src/components/canvas/DualInkCanvas';
import { getCachedPath2D, getSvgPathFromStroke, hasCachedPath2D } from '../src/lib/ink/pathCache';
import type { CommittedStroke } from '../src/lib/ink/types';
import { InkCanvas } from '../src/canvas/InkCanvas';
import { CompositeHistoryManager } from '../src/core/history/CompositeHistoryManager';
import { StrokeStore } from '../src/core/strokes/StrokeStore';
import { useSettings } from '../src/store/settingsStore';
import { useSessions } from '../src/store/sessionStore';
import type { NoteSession } from '../src/session/NoteSession';

function makePointerEvent(
  type: string,
  opts: {
    pointerType?: string;
    pointerId?: number;
    clientX: number;
    clientY: number;
    pressure?: number;
  },
): PointerEvent {
  const ev = new Event(type, { bubbles: true, cancelable: true }) as PointerEvent;
  const pt = opts.pointerType ?? 'pen';
  const pid = opts.pointerId ?? 9;
  Object.defineProperties(ev, {
    pointerType: { value: pt },
    pointerId: { value: pid },
    clientX: { value: opts.clientX },
    clientY: { value: opts.clientY },
    button: { value: 0 },
    buttons: { value: type === 'pointerup' ? 0 : 1 },
    pressure: { value: opts.pressure ?? 0.65 },
    getCoalescedEvents: {
      value: () => [
        {
          clientX: opts.clientX,
          clientY: opts.clientY,
          pressure: opts.pressure ?? 0.65,
          pointerType: pt,
          pointerId: pid,
          timeStamp: 100,
        },
      ],
    },
    getPredictedEvents: { value: () => [] },
  });
  return ev;
}

function makeStroke(id = 's-cache-1'): CommittedStroke {
  return {
    id,
    points: [
      { x: 10, y: 10, pressure: 0.5, timestamp: 1 },
      { x: 30, y: 20, pressure: 0.7, timestamp: 2 },
      { x: 60, y: 35, pressure: 0.8, timestamp: 3 },
      { x: 90, y: 40, pressure: 0.6, timestamp: 4 },
    ],
    style: { tool: 'pencil', color: '#111827', size: 4 },
    createdAt: 1,
  };
}

describe('REQ_gesture_lock_path_cache: Excalidraw 방식 포인터 잠금 및 WeakMap+Path2D 캐싱', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('1. getCachedPath2D는 동일 CommittedStroke 참조에 대해 WeakMap에서 Path2D 인스턴스를 재사용한다', () => {
    const constructed: string[] = [];
    class FakePath2D {
      readonly d: string;
      constructor(d = '') {
        this.d = d;
        constructed.push(d);
      }
    }
    vi.stubGlobal('Path2D', FakePath2D);

    const stroke = makeStroke('cache-hit');
    expect(hasCachedPath2D(stroke)).toBe(false);

    const first = getCachedPath2D(stroke);
    const second = getCachedPath2D(stroke);
    const third = getCachedPath2D(stroke);

    expect(first).not.toBeNull();
    expect(first).toBeInstanceOf(FakePath2D);
    expect(second).toBe(first);
    expect(third).toBe(first);
    expect(hasCachedPath2D(stroke)).toBe(true);
    expect(constructed).toHaveLength(1);
    expect(constructed[0].startsWith('M ')).toBe(true);
    expect(constructed[0].endsWith(' Z')).toBe(true);

    // 서로 다른 Stroke 객체 참조는 별도 캐시 엔트리를 가진다
    const otherStroke = makeStroke('cache-other');
    const otherPath = getCachedPath2D(otherStroke);
    expect(otherPath).not.toBe(first);
    expect(constructed).toHaveLength(2);
  });

  it('2. Path2D 미지원 환경(jsdom)에서도 예외 없이 null을 반환하고 getSvgPathFromStroke가 닫힌 SVG 경로를 만든다', () => {
    vi.stubGlobal('Path2D', undefined);
    const stroke = makeStroke('no-path2d');
    expect(getCachedPath2D(stroke)).toBeNull();
    const svg = getSvgPathFromStroke([
      [0, 0],
      [10, 5],
      [20, 15],
    ]);
    expect(svg.startsWith('M ')).toBe(true);
    expect(svg).toContain(' Q ');
    expect(svg.endsWith(' Z')).toBe(true);
  });

  it('3. DualInkCanvas는 activePointerId 잠금 동안 2번째 포인터·touch·wheel을 차단하고 pointerup 시 releasePointerCapture 및 잠금 해제를 수행한다', () => {
    const onCommitStroke = vi.fn();
    const onDrawingLockChange = vi.fn();

    render(
      <DualInkCanvas
        width={600}
        height={400}
        zoom={1}
        strokes={[]}
        style={{ tool: 'pencil', color: '#000000', size: 3 }}
        penOnly={true}
        onCommitStroke={onCommitStroke}
        onDrawingLockChange={onDrawingLockChange}
      />,
    );

    const activeCanvas = screen.getByTestId('dual-active-canvas') as HTMLCanvasElement;
    let capturedId: number | null = null;
    const setCap = vi.fn((id: number) => {
      capturedId = id;
    });
    const hasCap = vi.fn((id: number) => capturedId === id);
    const relCap = vi.fn((id: number) => {
      if (capturedId === id) capturedId = null;
    });
    activeCanvas.setPointerCapture = setCap;
    activeCanvas.hasPointerCapture = hasCap;
    activeCanvas.releasePointerCapture = relCap;

    // S-Pen pointerId 11 시작 -> 잠금 획득
    act(() => {
      activeCanvas.dispatchEvent(makePointerEvent('pointerdown', { pointerType: 'pen', pointerId: 11, clientX: 20, clientY: 20 }));
    });
    expect(setCap).toHaveBeenCalledWith(11);
    expect(onDrawingLockChange).toHaveBeenLastCalledWith(true);

    // 잠긴 상태에서 2번째 포인터(touch 및 다른 pen pointerId 22) 유입 차단
    act(() => {
      activeCanvas.dispatchEvent(makePointerEvent('pointerdown', { pointerType: 'touch', pointerId: 21, clientX: 120, clientY: 120 }));
      activeCanvas.dispatchEvent(makePointerEvent('pointerdown', { pointerType: 'pen', pointerId: 22, clientX: 140, clientY: 140 }));
      activeCanvas.dispatchEvent(makePointerEvent('pointermove', { pointerType: 'pen', pointerId: 22, clientX: 200, clientY: 200 }));
    });

    // 잠긴 상태에서 wheel 이벤트 차단(preventDefault + stopPropagation)
    const wheelEv = new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, deltaY: -100 });
    const stopPropSpy = vi.spyOn(wheelEv, 'stopPropagation');
    act(() => {
      activeCanvas.dispatchEvent(wheelEv);
    });
    expect(wheelEv.defaultPrevented).toBe(true);
    expect(stopPropSpy).toHaveBeenCalledTimes(1);

    // 잠긴 pointerId 11 이동 후 종료 -> releasePointerCapture + 잠금 해제 + 1회 커밋
    act(() => {
      activeCanvas.dispatchEvent(makePointerEvent('pointermove', { pointerType: 'pen', pointerId: 11, clientX: 60, clientY: 60 }));
      activeCanvas.dispatchEvent(makePointerEvent('pointerup', { pointerType: 'pen', pointerId: 11, clientX: 60, clientY: 60 }));
    });

    expect(relCap).toHaveBeenCalledWith(11);
    expect(onDrawingLockChange).toHaveBeenLastCalledWith(false);
    expect(onCommitStroke).toHaveBeenCalledTimes(1);
    expect(onCommitStroke.mock.calls[0][0].points).toHaveLength(2);

    // 잠금 해제 후에는 wheel 이벤트가 차단되지 않는다
    const wheelAfter = new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, deltaY: -100 });
    act(() => {
      activeCanvas.dispatchEvent(wheelAfter);
    });
    expect(wheelAfter.defaultPrevented).toBe(false);
  });

  it('4. DualInkCanvas lostpointercapture 발생 시 잠금과 커밋 상태가 고착되지 않고 안전하게 해제된다', () => {
    const onDrawingLockChange = vi.fn();
    render(
      <DualInkCanvas
        width={400}
        height={300}
        strokes={[]}
        style={{ tool: 'pencil', color: '#000000', size: 3 }}
        onDrawingLockChange={onDrawingLockChange}
      />,
    );
    const activeCanvas = screen.getByTestId('dual-active-canvas') as HTMLCanvasElement;
    activeCanvas.setPointerCapture = vi.fn();
    activeCanvas.hasPointerCapture = vi.fn(() => false);
    activeCanvas.releasePointerCapture = vi.fn();

    act(() => {
      activeCanvas.dispatchEvent(makePointerEvent('pointerdown', { pointerType: 'pen', pointerId: 33, clientX: 15, clientY: 15 }));
    });
    expect(onDrawingLockChange).toHaveBeenLastCalledWith(true);

    act(() => {
      activeCanvas.dispatchEvent(makePointerEvent('lostpointercapture', { pointerType: 'pen', pointerId: 33, clientX: 15, clientY: 15 }));
    });
    expect(onDrawingLockChange).toHaveBeenLastCalledWith(false);
  });

  it('5. InkCanvas 필기 잠금 중 보조 포인터·wheel 줌을 차단하고 lostpointercapture 시 is-inking과 잠금을 해제한다', () => {
    useSettings.setState({ tool: 'pencil', penSize: 4, autoStraighten: false, mouseDraw: false });
    const history = new CompositeHistoryManager();
    const strokes = new StrokeStore(history, []);
    const noteId = 'note-lock-test';
    useSessions.getState().patch(noteId, { loaded: true, readOnly: false, lassoIds: [], moveMode: false });

    const viewport = document.createElement('div');
    const pageEl = document.createElement('div');
    pageEl.className = 'page-canvas-surface';
    viewport.appendChild(pageEl);
    document.body.appendChild(viewport);
    const rect = { x: 0, y: 0, left: 0, top: 0, right: 800, bottom: 1000, width: 800, height: 1000, toJSON: () => ({}) };
    vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue(rect);
    vi.spyOn(pageEl, 'getBoundingClientRect').mockReturnValue(rect);

    const session = {
      id: noteId,
      history,
      strokes,
      ui: { zoom: 1, readOnly: false, lassoIds: [], moveMode: false },
      pageEl,
      patch: vi.fn(),
    } as unknown as NoteSession;

    const viewportRef = createRef<HTMLDivElement>();
    (viewportRef as { current: HTMLDivElement | null }).current = viewport;

    const onLockChange = vi.fn();
    render(<InkCanvas session={session} viewportRef={viewportRef} active={true} onDrawingLockChange={onLockChange} />, {
      container: pageEl,
    });

    // S-Pen pointerId 71 시작 (실제 용지 .page-canvas-surface 위 터치)
    act(() => {
      pageEl.dispatchEvent(makePointerEvent('pointerdown', { pointerType: 'pen', pointerId: 71, clientX: 40, clientY: 40 }));
    });
    expect(viewport.classList.contains('is-inking')).toBe(true);
    expect(onLockChange).toHaveBeenLastCalledWith(true);

    // 잠금 중 다른 pointerId(pen 72) 중복 진입 및 wheel 줌 차단
    const secondaryDown = makePointerEvent('pointerdown', { pointerType: 'pen', pointerId: 72, clientX: 80, clientY: 80 });
    const wheelDuringInk = new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, deltaY: -120 });
    act(() => {
      pageEl.dispatchEvent(secondaryDown);
      viewport.dispatchEvent(wheelDuringInk);
    });
    expect(secondaryDown.defaultPrevented).toBe(true);
    expect(wheelDuringInk.defaultPrevented).toBe(true);

    // lostpointercapture 발생 시 안전 커밋 및 잠금 해제
    act(() => {
      viewport.dispatchEvent(makePointerEvent('lostpointercapture', { pointerType: 'pen', pointerId: 71, clientX: 60, clientY: 60 }));
    });
    expect(viewport.classList.contains('is-inking')).toBe(false);
    expect(viewport.style.touchAction).toBe('');
    expect(onLockChange).toHaveBeenLastCalledWith(false);
  });
});
