// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useEffect, useState } from 'react';
import { LeftSidebar } from '../src/components/LeftSidebar';
import { emptyNote, toNoteMeta, type FolderRecord, type NoteRecord } from '../src/storage/db';
import { drafts } from '../src/storage/drafts';
import { OfflineDocumentLinker, offlineLinker } from '../src/services/offlineDocumentLinker';
import { NoteSession } from '../src/session/NoteSession';
import { useTabs } from '../src/store/tabsStore';

let currentFolders: FolderRecord[] = [];
let currentNotes: NoteRecord[] = [];
let listeners: Array<() => void> = [];

function notify() {
  listeners.forEach((l) => l());
}

const openTabMock = vi.fn();

vi.mock('../src/search/searchClient', () => ({
  indexNote: vi.fn(),
  unindexNote: vi.fn(),
  updateIndexedNoteTitle: vi.fn(),
  searchRelated: vi.fn().mockResolvedValue([]),
}));

vi.mock('../src/store/uiStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/store/uiStore')>();
  return {
    ...actual,
    promptDialog: vi.fn().mockResolvedValue('하위 새 폴더'),
    confirmDialog: vi.fn().mockResolvedValue('ok'),
  };
});

vi.mock('dexie-react-hooks', () => ({
  useLiveQuery: (querier: () => unknown) => {
    const [val, setVal] = useState<unknown>(() => {
      const qStr = querier.toString();
      if (qStr.includes('folders')) return currentFolders;
      if (qStr.includes('notes')) return currentNotes;
      return [];
    });

    useEffect(() => {
      const update = () => {
        const qStr = querier.toString();
        if (qStr.includes('folders')) setVal([...currentFolders]);
        else if (qStr.includes('notes')) setVal([...currentNotes]);
      };
      listeners.push(update);
      return () => {
        listeners = listeners.filter((l) => l !== update);
      };
    }, []);

    return val;
  },
}));

vi.mock('../src/storage/db', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/storage/db')>();
  return {
    ...actual,
    addNoteWithMeta: vi.fn(async (n: NoteRecord) => {
      currentNotes.push(n);
      notify();
    }),
    putNoteWithMeta: vi.fn(async (n: NoteRecord) => {
      const idx = currentNotes.findIndex((x) => x.id === n.id);
      if (idx >= 0) currentNotes[idx] = n;
      else currentNotes.push(n);
      notify();
    }),
    updateNoteWithMeta: vi.fn(async (id: string, patch: Partial<NoteRecord>) => {
      currentNotes = currentNotes.map((n) => (n.id === id ? { ...n, ...patch } : n));
      notify();
    }),
    db: {
      folders: {
        toArray: vi.fn(async () => currentFolders),
        add: vi.fn(async (f: FolderRecord) => {
          currentFolders.push(f);
          notify();
        }),
        update: vi.fn(async (id: string, patch: Partial<FolderRecord>) => {
          currentFolders = currentFolders.map((f) => (f.id === id ? { ...f, ...patch } : f));
          notify();
        }),
      },
      notes: {
        toArray: vi.fn(async () => currentNotes),
        get: vi.fn(async (id: string) => currentNotes.find((n) => n.id === id)),
        add: vi.fn(async (n: NoteRecord) => {
          currentNotes.push(n);
          notify();
        }),
        put: vi.fn(async (n: NoteRecord) => {
          const idx = currentNotes.findIndex((x) => x.id === n.id);
          if (idx >= 0) currentNotes[idx] = n;
          else currentNotes.push(n);
          notify();
        }),
        update: vi.fn(async (id: string, patch: Partial<NoteRecord>) => {
          currentNotes = currentNotes.map((n) => (n.id === id ? { ...n, ...patch } : n));
          notify();
        }),
      },
      pageStrokes: {
        bulkPut: vi.fn().mockResolvedValue(undefined),
        bulkDelete: vi.fn().mockResolvedValue(undefined),
      },
    },
  };
});

describe('REQ_folder_menu_and_note_perf: 폴더 우클릭 생성 메뉴 및 노트 생성·제목변경·저장 성능', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    offlineLinker.clear();
    currentFolders = [{ id: 'f1', name: '강의 자료', parentId: null, createdAt: 1 }];
    currentNotes = [emptyNote({ id: 'n1', title: '루트 노트', folderId: null })];
    useTabs.setState({ openTab: openTabMock, activeTabId: 'n1', openDocTabs: ['n1'] });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('1. 폴더 우클릭 메뉴에서 새 노트 및 새 하위 폴더를 생성하고 자동 펼침·열기를 수행한다', async () => {
    render(<LeftSidebar />);

    // 노트 우클릭 시에는 폴더 생성 메뉴 항목이 노출되지 않음
    fireEvent.contextMenu(screen.getByTestId('note-row-n1'));
    expect(screen.queryByTestId('ctx-new-note-btn')).toBeNull();
    expect(screen.queryByTestId('ctx-new-folder-btn')).toBeNull();

    // 폴더 우클릭 시 새 노트 만들기 / 새 폴더 만들기 메뉴 노출
    fireEvent.contextMenu(screen.getByTestId('folder-row-f1'));
    const newNoteBtn = screen.getByTestId('ctx-new-note-btn');
    const newFolderBtn = screen.getByTestId('ctx-new-folder-btn');
    expect(newNoteBtn).toBeTruthy();
    expect(newFolderBtn).toBeTruthy();

    // 새 노트 만들기 클릭 -> f1 폴더에 생성 + 폴더 자동 펼침 + 탭 열기
    fireEvent.click(newNoteBtn);
    await waitFor(() => {
      const createdNote = currentNotes.find((n) => n.folderId === 'f1');
      expect(createdNote).toBeTruthy();
      expect(openTabMock).toHaveBeenCalledWith(createdNote!.id);
    });

    // 다시 폴더 우클릭 -> 새 폴더 만들기 클릭 -> f1 하위에 서브폴더 생성
    fireEvent.contextMenu(screen.getByTestId('folder-row-f1'));
    fireEvent.click(screen.getByTestId('ctx-new-folder-btn'));
    await waitFor(() => {
      const subFolder = currentFolders.find((f) => f.parentId === 'f1' && f.name === '하위 새 폴더');
      expect(subFolder).toBeTruthy();
    });
  });

  it('2. NoteSession 생성 및 save() 시 동기 TF-IDF 유사도 재계산/중복 인덱싱을 차단하고 비동기 지연한다', async () => {
    vi.useFakeTimers();
    const recSpy = vi.spyOn(offlineLinker, 'recommendSimilarDocuments').mockReturnValue([]);
    const upsertSpy = vi.spyOn(offlineLinker, 'upsertDocument');

    const note = emptyNote({ id: 'perf-session-1', title: '성능 테스트 노트' });
    currentNotes.push(note);
    const session = new NoteSession(note);
    try {
      // 생성 직후에는 동기 recommendSimilarDocuments 호출 0회
      expect(recSpy).not.toHaveBeenCalled();

      // save() 실행 중에도 동기 유사도/인덱싱 블로킹 없음
      const saved = await session.save();
      expect(saved).toBe(true);
      expect(session.ui.dirty).toBe(false);
      expect(recSpy).not.toHaveBeenCalled();
      expect(upsertSpy).not.toHaveBeenCalled();

      // 비동기 턴 이후 중복 없이 관련 노트 추천 1회만 수행
      await vi.advanceTimersByTimeAsync(10);
      expect(recSpy).toHaveBeenCalledTimes(1);
    } finally {
      session.destroy();
    }
  });

  it('3. 제목 변경 시 전체 본문 재토크나이징 없이 updateTitle만 수행하고, noteMeta는 무거운 필드를 제외하며, 빈 draft.clear는 localStorage I/O를 생략한다', () => {
    const linker = new OfflineDocumentLinker();
    const longBody = '선형대수학 벡터공간 내적 고유값 '.repeat(300);
    linker.upsertDocument({ id: 'doc-1', title: '초기 제목', content: longBody, updatedAt: 1 });
    linker.upsertDocument({ id: 'doc-2', title: '다른 문서', content: '선형대수학 고유값 행렬', updatedAt: 1 });

    const tokSpy = vi.spyOn(linker, 'tokenize');
    linker.updateTitle('doc-1', '변경된 제목');
    // 본문(longBody)을 인자로 tokenize가 다시 호출되지 않아야 함 (제목 문자열만 토크나이즈)
    expect(tokSpy.mock.calls.every(([arg]) => arg.length < 30)).toBe(true);
    const recs = linker.recommendBySelection('변경된 제목', 'doc-2', 5);
    expect(recs[0]?.docId).toBe('doc-1');

    // toNoteMeta 경량 프로젝션 검증
    const full = emptyNote({
      id: 'meta-check',
      title: '메타 검증',
      strokes: [{ id: 's1', tool: 'pencil', color: '#000', size: 2, points: [[0, 0, 0.5]] }],
      markdown: 'heavy markdown',
      plainText: 'heavy text',
    });
    const meta = toNoteMeta(full);
    expect(meta).toMatchObject({ id: 'meta-check', title: '메타 검증', hasFileHandle: false });
    expect('strokes' in meta).toBe(false);
    expect('content' in meta).toBe(false);
    expect('markdown' in meta).toBe(false);

    // 존재하지 않는 draft 키 clear 시 localStorage.setItem 미호출
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem');
    drafts.clear('never-edited-tab');
    expect(setItemSpy).not.toHaveBeenCalled();
  });
});
