// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { useEffect, useState } from 'react';
import { LeftSidebar } from '../src/components/LeftSidebar';
import { emptyNote, type FolderRecord, type NoteRecord } from '../src/storage/db';

let currentFolders: FolderRecord[] = [];
let currentNotes: NoteRecord[] = [];

vi.mock('../src/search/searchClient', () => ({
  indexNote: vi.fn(),
  unindexNote: vi.fn(),
}));

vi.mock('dexie-react-hooks', () => ({
  useLiveQuery: (querier: () => unknown) => {
    const [val, setVal] = useState<unknown>(() => {
      const qStr = querier.toString();
      if (qStr.includes('folders')) return currentFolders;
      if (qStr.includes('notes')) return currentNotes;
      return [];
    });
    useEffect(() => {
      const qStr = querier.toString();
      if (qStr.includes('folders')) setVal([...currentFolders]);
      else if (qStr.includes('notes')) setVal([...currentNotes]);
    }, []);
    return val;
  },
}));

describe('REQ_left_sidebar_default_collapsed: 파일 구조 기본 폴더 닫힘 및 루트 초기화', () => {
  beforeEach(() => {
    cleanup();
    currentFolders = [
      { id: 'f_grad', name: '대학원', parentId: null, createdAt: 1000 },
      { id: 'f_math', name: '선형대수', parentId: 'f_grad', createdAt: 1100 },
      { id: 'f_etc', name: '기타', parentId: null, createdAt: 1200 },
    ];
    currentNotes = [
      emptyNote({ id: 'n_root', title: '루트 노트', folderId: null }),
      emptyNote({ id: 'n_grad', title: '대학원 안내', folderId: 'f_grad' }),
      emptyNote({ id: 'n_math', title: '1주차 필기', folderId: 'f_math' }),
    ];
  });

  afterEach(() => {
    cleanup();
  });

  it('1. 파일 구조를 처음 열면 루트 폴더/노트만 표시되고 모든 폴더는 기본적으로 닫혀 있다', () => {
    render(<LeftSidebar />);

    // 루트 항목만 표시
    expect(screen.getByTestId('folder-row-f_grad')).toBeDefined();
    expect(screen.getByTestId('folder-row-f_etc')).toBeDefined();
    expect(screen.getByTestId('note-row-n_root')).toBeDefined();

    // 하위 폴더 및 하위 노트는 닫혀 있어 DOM에 렌더링되지 않음
    expect(screen.queryByTestId('folder-row-f_math')).toBeNull();
    expect(screen.queryByTestId('note-row-n_grad')).toBeNull();
    expect(screen.queryByTestId('note-row-n_math')).toBeNull();
  });

  it('2. 폴더 클릭 시 해당 단계만 열리고, 페이지 탭 전환 후 파일 구조를 다시 열면 루트 닫힘·스크롤 최상단으로 초기화된다', () => {
    render(<LeftSidebar />);

    // 1단계 폴더 '대학원' 클릭 -> 1단계 하위만 열림 ('선형대수' 자체는 여전히 닫힘)
    fireEvent.click(screen.getByTestId('folder-row-f_grad'));
    expect(screen.getByTestId('folder-row-f_math')).toBeDefined();
    expect(screen.getByTestId('note-row-n_grad')).toBeDefined();
    expect(screen.queryByTestId('note-row-n_math')).toBeNull();

    // 스크롤 이동 시뮬레이션
    const scroller = screen.getByTestId('file-tree-scroll-container');
    scroller.scrollTop = 180;

    // '페이지' 탭 갔다가 다시 '파일 구조' 탭 클릭
    fireEvent.click(screen.getByTestId('sidebar-toggle-pages'));
    expect(screen.queryByTestId('file-tree-scroll-container')).toBeNull();

    fireEvent.click(screen.getByTestId('sidebar-toggle-files'));

    // 모든 폴더가 다시 닫힌 상태 + 루트 스크롤(0)으로 초기화
    const reopenedScroller = screen.getByTestId('file-tree-scroll-container');
    expect(reopenedScroller.scrollTop).toBe(0);
    expect(screen.queryByTestId('folder-row-f_math')).toBeNull();
    expect(screen.queryByTestId('note-row-n_grad')).toBeNull();
    expect(screen.queryByTestId('note-row-n_math')).toBeNull();
    expect(screen.getByTestId('folder-row-f_grad')).toBeDefined();
    expect(screen.getByTestId('note-row-n_root')).toBeDefined();
  });
});
