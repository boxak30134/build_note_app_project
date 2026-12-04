// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, cleanup, act, fireEvent } from '@testing-library/react';
import {
  PageThumbnailList,
  THUMBNAIL_ROW_HEIGHT,
  computeThumbnailScrollTopForPage,
} from '../src/components/PageThumbnailList';
import { StrokeStore } from '../src/core/strokes/StrokeStore';
import { createPage } from '../src/core/page/pageTypes';
import { useSessions } from '../src/store/sessionStore';
import type { NoteSession } from '../src/session/NoteSession';

describe('왼쪽 사이드바 페이지 탭 진입 시 현재 열람 페이지 자동 스크롤', () => {
  beforeEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('1. computeThumbnailScrollTopForPage가 200페이지 중 1페이지·50페이지·마지막 페이지 목표 scrollTop을 정확히 계산한다', () => {
    // 1페이지 -> 0
    expect(computeThumbnailScrollTopForPage(0, 200, 600)).toBe(0);

    // 50페이지(index 49, row 24) -> itemTop = 24 * 172 = 4128, centered = 4128 - (600-172)/2 = 3914
    const top50 = computeThumbnailScrollTopForPage(49, 200, 600);
    expect(top50).toBe(24 * THUMBNAIL_ROW_HEIGHT - Math.floor((600 - THUMBNAIL_ROW_HEIGHT) / 2));

    // 마지막 페이지(index 199, row 99) -> maxScrollTop(100*172 - 600 = 16600) 클램핑
    expect(computeThumbnailScrollTopForPage(199, 200, 600)).toBe(100 * THUMBNAIL_ROW_HEIGHT - 600);
  });

  it('2. 50페이지를 보고 있는 상태에서 PageThumbnailList가 마운트되면 즉시 50페이지 위치로 자동 스크롤하고 50페이지 카드를 활성화한다', () => {
    const noteId = 'note-auto-scroll-50';
    const pages = Array.from({ length: 200 }, () => createPage());
    const fakeContent = {
      type: 'doc',
      content: Array.from({ length: 200 }, (_, i) => ({
        type: 'inkTemplate',
        attrs: { src: `p${i + 1}.png`, width: 595, height: 842, page: i + 1 },
      })),
    };

    useSessions.getState().patch(noteId, {
      id: noteId,
      loaded: true,
      pages,
      currentPageIndex: 49, // 50페이지
    });

    const mockSession = {
      id: noteId,
      record: { id: noteId, title: '200p 노트', content: fakeContent },
      get ui() {
        return useSessions.getState().sessions[noteId];
      },
      strokes: new StrokeStore(),
    } as unknown as NoteSession;

    render(<PageThumbnailList session={mockSession} />);

    const scroller = screen.getByTestId('thumbnail-scroll-container');
    expect(scroller.scrollTop).toBe(24 * THUMBNAIL_ROW_HEIGHT);

    const thumb50 = screen.getByTestId('page-thumbnail-50');
    expect(thumb50.getAttribute('data-active')).toBe('true');

    // 본문에서 150페이지(index 149, row 74)로 이동하면 사이드바도 자동으로 따라감
    act(() => {
      useSessions.getState().patch(noteId, { currentPageIndex: 149 });
    });

    expect(scroller.scrollTop).toBe(74 * THUMBNAIL_ROW_HEIGHT);
    const thumb150 = screen.getByTestId('page-thumbnail-150');
    expect(thumb150.getAttribute('data-active')).toBe('true');
  });

  it('3. 사용자가 수동으로 위아래 스크롤한 뒤에는 1500ms 경과·페이지 수 변경에도 현재 페이지로 강제 복귀하지 않고 overflowAnchor=none을 유지한다', () => {
    const noteId = 'note-manual-scroll-stay';
    const pages = Array.from({ length: 100 }, () => createPage());
    const fakeContent = {
      type: 'doc',
      content: Array.from({ length: 100 }, (_, i) => ({
        type: 'inkTemplate',
        attrs: { src: `p${i + 1}.png`, width: 595, height: 842, page: i + 1 },
      })),
    };

    useSessions.getState().patch(noteId, {
      id: noteId,
      loaded: true,
      pages,
      currentPageIndex: 49, // 50페이지
    });

    const mockSession = {
      id: noteId,
      record: { id: noteId, title: '100p 노트', content: fakeContent },
      get ui() {
        return useSessions.getState().sessions[noteId];
      },
      strokes: new StrokeStore(),
    } as unknown as NoteSession;

    render(<PageThumbnailList session={mockSession} />);

    const scroller = screen.getByTestId('thumbnail-scroll-container');
    expect(scroller.style.overflowAnchor).toBe('none');
    expect(scroller.scrollTop).toBe(24 * THUMBNAIL_ROW_HEIGHT);

    // 마운트 직후(150ms 이내) 사용자가 다른 페이지를 보려고 수동 스크롤
    act(() => {
      scroller.scrollTop = 300;
      fireEvent.scroll(scroller);
    });
    expect(scroller.scrollTop).toBe(300);

    // 1500ms 이후 페이지 목록이 갱신되더라도(currentIdx 동일) 수동 스크롤 위치 유지
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 5000);
    act(() => {
      useSessions.getState().patch(noteId, {
        pages: [...pages, createPage()],
      });
    });
    nowSpy.mockRestore();

    expect(scroller.scrollTop).toBe(300);
  });
});
