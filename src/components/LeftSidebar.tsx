import { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  ChevronDown,
  ChevronRight,
  FilePlus,
  FolderPlus,
  Folder,
  FolderOpen,
  FileText,
  Search,
  Trash2,
  RotateCcw,
  HardDrive,
  FileUp,
  FolderInput,
  Pencil,
  Import,
  Loader2,
  FolderTree,
  Layers,
  CheckSquare,
  CloudUpload,
} from 'lucide-react';
import {
  addNoteWithMeta,
  bulkDeleteNotesWithMeta,
  db,
  deleteNoteWithMeta,
  emptyNote,
  ensureNoteMetaPopulated,
  uid,
  updateNoteWithMeta,
  type FolderRecord,
  type NoteMetaRecord,
  type NoteRecord,
} from '../storage/db';
import { useTabs } from '../store/tabsStore';
import { confirmDialog, promptDialog, toast } from '../store/uiStore';
import { validateFileName } from '../core/files/validation';
import { forceCloseTab } from '../features/tabActions';
import {
  openLocalFiles,
  importDirectory,
  importMarkdownFiles,
  fsAccessSupported,
  pickFiles,
  PDF_AND_MD_ACCEPT_ATTR,
} from '../storage/localFiles';
import { markdownToJson } from '../editor/extensions';
import { indexNote, unindexNote } from '../search/searchClient';
import { offlineLinker } from '../services/offlineDocumentLinker';
import { deleteAttachmentsOf } from '../storage/attachmentsCleanup';
import { getSession } from '../session/NoteSession';
import { uploadSelectedNotesToDrive } from '../modules/sync/driveSyncEngine';
import { useSettings } from '../store/settingsStore';
import { PageThumbnailList, extractPageItems } from './PageThumbnailList';
import {
  FILE_TREE_STALL_MS,
  PAGE_LIST_STALL_MS,
  measureNextPaint,
  perfNow,
} from '../lib/diagnostics/perfMonitor';

type Menu = { x: number; y: number; kind: 'note' | 'folder'; id: string } | null;
type SidebarNoteItem = (NoteRecord | NoteMetaRecord) & {
  hasFileHandle?: boolean;
  fileHandle?: NoteRecord['fileHandle'];
  plainText?: string;
  markdown?: string;
};

const koCollator = new Intl.Collator('ko');

export function LeftSidebar() {
  const renderStartMs = perfNow();
  const folders = useLiveQuery(() => db.folders.toArray(), []) ?? [];
  const notes =
    useLiveQuery(async (): Promise<SidebarNoteItem[]> => {
      if (db.noteMeta && typeof db.noteMeta.toArray === 'function') {
        const metas = await db.noteMeta.toArray();
        if (metas.length > 0) return metas as SidebarNoteItem[];
      }
      return (await db.notes.toArray()) as SidebarNoteItem[];
    }, []) ?? [];
  const [query, setQuery] = useState('');
  const [expandedFolders, setExpandedFolders] = useState<Record<string, boolean>>({});
  const treeScrollRef = useRef<HTMLDivElement>(null);
  const [selectedFolder, setSelectedFolder] = useState<string | null>(null);
  const [menu, setMenu] = useState<Menu>(null);
  const [showTrash, setShowTrash] = useState(false);
  const [importing, setImporting] = useState<string | null>(null);
  const [sidebarView, setSidebarView] = useState<'files' | 'pages'>('files');

  // 파일 구조 및 휴지통 복수 선택 상태
  const [isSelectMode, setIsSelectMode] = useState(false);
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
  const [showMoveModal, setShowMoveModal] = useState(false);
  const [targetMoveFolderId, setTargetMoveFolderId] = useState<string | null>(null);
  const [moveModalCollapsed, setMoveModalCollapsed] = useState<Record<string, boolean>>({});
  const [selectedTrashKeys, setSelectedTrashKeys] = useState<Set<string>>(new Set());

  const activeId = useTabs((s) => s.activeTabId);
  const openTab = useTabs((s) => s.openTab);
  const activeSession = getSession(activeId) ?? null;
  const pageItems = useMemo(
    () => (sidebarView === 'pages' ? extractPageItems(activeSession) : []),
    [sidebarView, activeSession, activeSession?.ui.pages, activeSession?.record.content],
  );
  const totalPages = pageItems.length;

  const liveFolders = useMemo(() => folders.filter((f) => !f.deletedAt), [folders]);
  const liveNotes = useMemo(() => notes.filter((n) => !n.deletedAt), [notes]);
  const trashedNotes = useMemo(() => notes.filter((n) => n.deletedAt), [notes]);
  const trashedFolders = useMemo(() => folders.filter((f) => f.deletedAt), [folders]);

  const { childrenByParent, notesByFolder, folderNameById } = useMemo(() => {
    const liveIds = new Set(liveFolders.map((f) => f.id));
    const fMap = new Map<string | null, FolderRecord[]>();
    const nMap = new Map<string | null, SidebarNoteItem[]>();
    const nameMap = new Map<string, string>();

    for (const f of liveFolders) {
      nameMap.set(f.id, f.name);
      const pid = f.parentId && liveIds.has(f.parentId) ? f.parentId : null;
      let list = fMap.get(pid);
      if (!list) {
        list = [];
        fMap.set(pid, list);
      }
      list.push(f);
    }
    for (const list of fMap.values()) {
      list.sort((a, b) => koCollator.compare(a.name, b.name));
    }

    for (const n of liveNotes) {
      const fid = n.folderId && liveIds.has(n.folderId) ? n.folderId : null;
      let list = nMap.get(fid);
      if (!list) {
        list = [];
        nMap.set(fid, list);
      }
      list.push(n);
    }
    for (const list of nMap.values()) {
      list.sort((a, b) => koCollator.compare(a.title, b.title));
    }

    return { childrenByParent: fMap, notesByFolder: nMap, folderNameById: nameMap };
  }, [liveFolders, liveNotes]);

  const q = query.trim().toLowerCase();
  const [bodySearchMatches, setBodySearchMatches] = useState<SidebarNoteItem[] | null>(null);
  useEffect(() => {
    if (!q) {
      setBodySearchMatches(null);
      return;
    }
    let cancelled = false;
    const t = setTimeout(() => {
      void (async () => {
        try {
          if (typeof db.notes?.filter === 'function') {
            const matched = await db.notes
              .filter(
                (n) =>
                  !n.deletedAt &&
                  (n.title.toLowerCase().includes(q) || (n.plainText || n.markdown || '').toLowerCase().includes(q)),
              )
              .toArray();
            if (!cancelled) setBodySearchMatches(matched as SidebarNoteItem[]);
            return;
          }
        } catch {
          // 모킹 DB 환경에서는 아래 liveNotes 필터 폴백
        }
        if (!cancelled) setBodySearchMatches(null);
      })();
    }, 150);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [q, liveNotes]);

  const matches = useMemo(() => {
    if (!q) return [];
    if (bodySearchMatches) return bodySearchMatches;
    return liveNotes.filter(
      (n) => n.title.toLowerCase().includes(q) || (n.plainText || n.markdown || '').toLowerCase().includes(q),
    );
  }, [q, bodySearchMatches, liveNotes]);

  useEffect(() => {
    if (sidebarView !== 'files') return;
    return measureNextPaint(
      'ui',
      'file_tree_render_stall',
      FILE_TREE_STALL_MS,
      { noteCount: liveNotes.length, folderCount: liveFolders.length, hasQuery: q.length > 0 },
      renderStartMs,
    );
  }, [sidebarView, q, liveNotes.length, liveFolders.length]);

  const newNote = async (targetFolderId: string | null = selectedFolder) => {
    const n = emptyNote({ folderId: targetFolderId });
    await addNoteWithMeta(n, db);
    if (targetFolderId) {
      setExpandedFolders((c) => ({ ...c, [targetFolderId]: true }));
      setSelectedFolder(targetFolderId);
    }
    indexNote(n);
    openTab(n.id);
  };

  const newFolder = async (targetParentId: string | null = selectedFolder) => {
    const name = await promptDialog('새 폴더 이름', '새 폴더', validateFileName);
    if (!name) return;
    await db.folders.add({ id: uid('folder'), name, parentId: targetParentId, createdAt: Date.now() });
    if (targetParentId) {
      setExpandedFolders((c) => ({ ...c, [targetParentId]: true }));
      setSelectedFolder(targetParentId);
    }
  };

  const rename = async (kind: 'note' | 'folder', id: string) => {
    const cur = kind === 'note' ? notes.find((n) => n.id === id)?.title : folders.find((f) => f.id === id)?.name;
    const name = await promptDialog('이름 변경', cur ?? '', validateFileName);
    if (!name) return;
    if (kind === 'note') {
      await updateNoteWithMeta(id, { title: name }, db);
      const s = getSession(id);
      if (s) {
        s.record.title = name;
        s.isManualTitle = name !== '제목 없는 노트' && name.trim() !== '';
      }
      offlineLinker.updateTitle(id, name);
    } else {
      await db.folders.update(id, { name });
    }
  };

  /** 안전한 삭제: 영구 삭제가 아닌 휴지통 이동 */
  const trash = async (kind: 'note' | 'folder', id: string) => {
    const now = Date.now();
    if (kind === 'note') {
      await updateNoteWithMeta(id, { deletedAt: now }, db);
      forceCloseTab(id);
      unindexNote(id);
    } else {
      const ids = descendantFolderIds(folders, id);
      await db.folders.where('id').anyOf(ids).modify({ deletedAt: now });
      const affected = notes.filter((n) => n.folderId && ids.includes(n.folderId) && !n.deletedAt);
      for (const n of affected) {
        await updateNoteWithMeta(n.id, { deletedAt: now }, db);
        forceCloseTab(n.id);
        unindexNote(n.id);
      }
    }
    toast.info('휴지통으로 이동했습니다.');
  };

  const restore = async (kind: 'note' | 'folder', id: string) => {
    if (kind === 'note') {
      const n = notes.find((x) => x.id === id);
      const parentAlive = !n?.folderId || liveFolders.some((f) => f.id === n.folderId);
      await updateNoteWithMeta(id, { deletedAt: null, folderId: parentAlive ? n?.folderId ?? null : null }, db);
      const fresh = await db.notes.get(id);
      if (fresh) indexNote(fresh);
    } else {
      const ids = descendantFolderIds(folders, id);
      const f = folders.find((x) => x.id === id);
      const parentAlive = !f?.parentId || liveFolders.some((x) => x.id === f.parentId);
      await db.folders.where('id').anyOf(ids).modify({ deletedAt: null });
      if (!parentAlive) await db.folders.update(id, { parentId: null });
      const restoredNotes = notes.filter((n) => n.folderId && ids.includes(n.folderId));
      for (const n of restoredNotes) {
        await updateNoteWithMeta(n.id, { deletedAt: null }, db);
        const fresh = typeof db.notes.get === 'function' ? await db.notes.get(n.id) : null;
        if (fresh) indexNote(fresh);
        else if ('content' in n) indexNote(n as NoteRecord);
      }
    }
  };

  const purge = async (kind: 'note' | 'folder', id: string) => {
    const ok = await confirmDialog('영구 삭제', '휴지통에서 영구 삭제합니다. 되돌릴 수 없습니다. 계속할까요?', [
      { label: '취소', value: 'cancel' },
      { label: '영구 삭제', value: 'ok', variant: 'danger' },
    ]);
    if (ok !== 'ok') return;
    if (kind === 'note') {
      await deleteNoteWithMeta(id, db);
      void deleteAttachmentsOf(id);
    } else {
      const ids = descendantFolderIds(folders, id);
      const ns = notes.filter((n) => n.folderId && ids.includes(n.folderId));
      await bulkDeleteNotesWithMeta(ns.map((n) => n.id), db);
      ns.forEach((n) => void deleteAttachmentsOf(n.id));
      await db.folders.bulkDelete(ids);
    }
  };

  const moveNote = async (noteId: string, folderId: string | null) => {
    await updateNoteWithMeta(noteId, { folderId }, db);
  };

  const toggleKey = (key: string) => {
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const toggleTrashKey = (key: string) => {
    setSelectedTrashKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const allLiveKeys = useMemo(() => {
    const keys: string[] = [];
    liveFolders.forEach((f) => keys.push(`folder:${f.id}`));
    liveNotes.forEach((n) => keys.push(`note:${n.id}`));
    return keys;
  }, [liveFolders, liveNotes]);

  const selectAllLive = () => {
    if (selectedKeys.size === allLiveKeys.length) {
      setSelectedKeys(new Set());
    } else {
      setSelectedKeys(new Set(allLiveKeys));
    }
  };

  const allTrashKeys = useMemo(() => {
    const keys: string[] = [];
    trashedFolders.forEach((f) => keys.push(`folder:${f.id}`));
    trashedNotes.forEach((n) => keys.push(`note:${n.id}`));
    return keys;
  }, [trashedFolders, trashedNotes]);

  const selectAllTrash = () => {
    if (selectedTrashKeys.size === allTrashKeys.length) {
      setSelectedTrashKeys(new Set());
    } else {
      setSelectedTrashKeys(new Set(allTrashKeys));
    }
  };

  /** 복수 선택된 파일/폴더 일괄 휴지통 이동 */
  const trashSelected = async () => {
    if (selectedKeys.size === 0) return;
    const now = Date.now();
    const folderIdsToTrash: string[] = [];
    const noteIdsToTrash: string[] = [];

    for (const key of selectedKeys) {
      if (key.startsWith('folder:')) folderIdsToTrash.push(key.slice(7));
      else if (key.startsWith('note:')) noteIdsToTrash.push(key.slice(5));
    }

    const allFolderIds: string[] = [];
    for (const fid of folderIdsToTrash) {
      allFolderIds.push(...descendantFolderIds(folders, fid));
    }
    const uniqueFolderIds = Array.from(new Set(allFolderIds));
    if (uniqueFolderIds.length > 0) {
      await db.folders.where('id').anyOf(uniqueFolderIds).modify({ deletedAt: now });
      const affected = notes.filter((n) => n.folderId && uniqueFolderIds.includes(n.folderId) && !n.deletedAt);
      for (const n of affected) {
        await updateNoteWithMeta(n.id, { deletedAt: now }, db);
        forceCloseTab(n.id);
        unindexNote(n.id);
      }
    }

    for (const nid of noteIdsToTrash) {
      await updateNoteWithMeta(nid, { deletedAt: now }, db);
      forceCloseTab(nid);
      unindexNote(nid);
    }

    const count = selectedKeys.size;
    setSelectedKeys(new Set());
    setIsSelectMode(false);
    toast.info(`${count}개 항목을 휴지통으로 이동했습니다.`);
  };

  /** 복수 선택된 파일/폴더 일괄 폴더 이동 */
  const moveSelectedToTarget = async () => {
    const folderIdsToMove: string[] = [];
    const noteIdsToMove: string[] = [];

    for (const key of selectedKeys) {
      if (key.startsWith('folder:')) folderIdsToMove.push(key.slice(7));
      else if (key.startsWith('note:')) noteIdsToMove.push(key.slice(5));
    }

    if (targetMoveFolderId) {
      for (const fid of folderIdsToMove) {
        const descendants = descendantFolderIds(folders, fid);
        if (descendants.includes(targetMoveFolderId)) {
          toast.error('선택한 폴더의 하위 폴더로는 이동할 수 없습니다.');
          return;
        }
      }
    }

    for (const nid of noteIdsToMove) {
      await updateNoteWithMeta(nid, { folderId: targetMoveFolderId }, db);
    }
    for (const fid of folderIdsToMove) {
      await db.folders.update(fid, { parentId: targetMoveFolderId });
    }

    const count = selectedKeys.size;
    setSelectedKeys(new Set());
    setIsSelectMode(false);
    setShowMoveModal(false);
    toast.success(`${count}개 항목을 이동했습니다.`);
  };

  /** 우클릭 대상과 다중 선택 상태를 조합해 업로드할 문서 ID 목록 산출 */
  const resolveMenuUploadNoteIds = (target: { kind: 'note' | 'folder'; id: string }): string[] => {
    const clickedKey = `${target.kind}:${target.id}`;
    const useSelection = selectedKeys.size > 0 && selectedKeys.has(clickedKey);
    if (!useSelection) {
      if (target.kind === 'note') return [target.id];
      const folderScope = new Set(descendantFolderIds(liveFolders, target.id));
      return liveNotes.filter((n) => n.folderId && folderScope.has(n.folderId)).map((n) => n.id);
    }

    const ids = new Set<string>();
    const folderIds: string[] = [];
    for (const key of selectedKeys) {
      if (key.startsWith('note:')) ids.add(key.slice(5));
      else if (key.startsWith('folder:')) folderIds.push(...descendantFolderIds(liveFolders, key.slice(7)));
    }
    if (folderIds.length > 0) {
      const folderScope = new Set(folderIds);
      liveNotes.forEach((n) => {
        if (n.folderId && folderScope.has(n.folderId)) ids.add(n.id);
      });
    }
    return Array.from(ids);
  };

  /** 선택한 문서들을 로컬 폴더 구조와 동일한 경로로 Google Drive 동기화 폴더에 업로드 */
  const handleUploadToDrive = async (target: { kind: 'note' | 'folder'; id: string }) => {
    const cfg = useSettings.getState().driveSyncConfig;
    if (!cfg.enabled || !cfg.targetFolderId) {
      toast.error('Google Drive 동기화 폴더가 연결되지 않았습니다. 우측 설정에서 먼저 연동하세요.');
      return;
    }

    const noteIds = resolveMenuUploadNoteIds(target);
    if (noteIds.length === 0) {
      toast.info('업로드할 문서가 없습니다.');
      return;
    }

    // 열려 있고 수정 중인 세션은 먼저 로컬 DB에 확정 저장
    for (const nid of noteIds) {
      const s = getSession(nid);
      if (s && s.ui.dirty) {
        await s.save();
      }
    }

    const res = await uploadSelectedNotesToDrive(noteIds);
    if (res.status === 'synced') {
      if (selectedKeys.has(`${target.kind}:${target.id}`)) {
        setSelectedKeys(new Set());
        setIsSelectMode(false);
      }
      toast.success(`Google Drive에 ${res.uploadedCount}개 문서를 경로 그대로 업로드했습니다.`);
    } else if (res.status === 'SYNC_FOLDER_MISSING') {
      toast.error('연결된 Google Drive 폴더를 찾을 수 없습니다. 설정에서 폴더를 다시 지정해 주세요.');
    } else {
      toast.error(res.errorMessage ?? 'Google Drive 업로드에 실패했습니다.');
    }
  };

  /** 휴지통 복수 선택 항목 일괄 복원 */
  const restoreSelectedTrash = async () => {
    if (selectedTrashKeys.size === 0) return;
    const folderIdsToRestore: string[] = [];
    const noteIdsToRestore: string[] = [];

    for (const key of selectedTrashKeys) {
      if (key.startsWith('folder:')) folderIdsToRestore.push(key.slice(7));
      else if (key.startsWith('note:')) noteIdsToRestore.push(key.slice(5));
    }

    for (const fid of folderIdsToRestore) {
      const ids = descendantFolderIds(folders, fid);
      const f = folders.find((x) => x.id === fid);
      const parentAlive = !f?.parentId || liveFolders.some((x) => x.id === f.parentId);
      await db.folders.where('id').anyOf(ids).modify({ deletedAt: null });
      if (!parentAlive) await db.folders.update(fid, { parentId: null });
      const restoredNotes = notes.filter((n) => n.folderId && ids.includes(n.folderId));
      for (const n of restoredNotes) {
        await updateNoteWithMeta(n.id, { deletedAt: null }, db);
        const fresh = typeof db.notes.get === 'function' ? await db.notes.get(n.id) : null;
        if (fresh) indexNote(fresh);
        else if ('content' in n) indexNote(n as NoteRecord);
      }
    }

    for (const nid of noteIdsToRestore) {
      const n = notes.find((x) => x.id === nid);
      const parentAlive = !n?.folderId || liveFolders.some((f) => f.id === n.folderId);
      await updateNoteWithMeta(nid, { deletedAt: null, folderId: parentAlive ? n?.folderId ?? null : null }, db);
      const fresh = await db.notes.get(nid);
      if (fresh) indexNote(fresh);
    }

    const count = selectedTrashKeys.size;
    setSelectedTrashKeys(new Set());
    toast.success(`${count}개 항목을 복원했습니다.`);
  };

  /** 휴지통 복수 선택 항목 일괄 영구 삭제 */
  const purgeSelectedTrash = async () => {
    if (selectedTrashKeys.size === 0) return;
    const ok = await confirmDialog('영구 삭제', `선택한 ${selectedTrashKeys.size}개 항목을 영구 삭제합니다. 되돌릴 수 없습니다. 계속할까요?`, [
      { label: '취소', value: 'cancel' },
      { label: '영구 삭제', value: 'ok', variant: 'danger' },
    ]);
    if (ok !== 'ok') return;

    const folderIdsToPurge: string[] = [];
    const noteIdsToPurge: string[] = [];

    for (const key of selectedTrashKeys) {
      if (key.startsWith('folder:')) folderIdsToPurge.push(key.slice(7));
      else if (key.startsWith('note:')) noteIdsToPurge.push(key.slice(5));
    }

    const allFolderIds: string[] = [];
    for (const fid of folderIdsToPurge) {
      allFolderIds.push(...descendantFolderIds(folders, fid));
    }
    const uniqueFolderIds = Array.from(new Set(allFolderIds));
    if (uniqueFolderIds.length > 0) {
      const ns = notes.filter((n) => n.folderId && uniqueFolderIds.includes(n.folderId));
      await bulkDeleteNotesWithMeta(ns.map((n) => n.id), db);
      ns.forEach((n) => void deleteAttachmentsOf(n.id));
      await db.folders.bulkDelete(uniqueFolderIds);
    }

    if (noteIdsToPurge.length > 0) {
      await bulkDeleteNotesWithMeta(noteIdsToPurge, db);
      noteIdsToPurge.forEach((nid) => void deleteAttachmentsOf(nid));
    }

    const count = selectedTrashKeys.size;
    setSelectedTrashKeys(new Set());
    toast.info(`${count}개 항목을 영구 삭제했습니다.`);
  };

  const openFiles = async () => {
    try {
      const created = await openLocalFiles(markdownToJson, selectedFolder);
      if (created.length > 0) void ensureNoteMetaPopulated();
      created.forEach((n) => {
        indexNote(n);
        openTab(n.id);
      });
      if (created.length && !fsAccessSupported) toast.info('이 브라우저에서는 파일 내용을 가져오기만 하며, 원본 파일에 직접 저장되지 않습니다.');
    } catch (e) {
      toast.error(`파일 열기 실패: ${(e as Error).message}`);
    }
  };

  /** PDF 및 Markdown(.md) 문서 가져오기 */
  const importExternal = async () => {
    const files = await pickFiles(PDF_AND_MD_ACCEPT_ATTR, true);
    if (files.length === 0) return;
    const { detectImportKind, importExternalFile } = await import('../features/import/importer');
    const mdFiles: File[] = [];
    for (const f of files) {
      const kind = detectImportKind(f);
      if (kind === 'markdown') {
        mdFiles.push(f);
        continue;
      }
      if (kind !== 'pdf') {
        toast.error(`지원하지 않는 파일 형식입니다: ${f.name}`);
        continue;
      }
      setImporting(`${f.name} — PDF 준비 중...`);
      try {
        const r = await importExternalFile(f, selectedFolder, (msg) => setImporting(`${f.name} — ${msg}`));
        void ensureNoteMetaPopulated();
        indexNote(r.note);
        openTab(r.note.id);
        const detail = `${r.pages}쪽 · 텍스트 블록 ${r.textBlocks}개 · 페이지 템플릿 ${r.handwritingPages}쪽 · 이미지 ${r.media}개`;
        toast.success(`'${r.note.title}' 가져오기 완료\n${detail}`);
      } catch (e) {
        toast.error((e as Error).message || '알 수 없는 오류가 발생했습니다.', `${f.name} 가져오기 실패`);
      }
    }
    if (mdFiles.length > 0) {
      try {
        const created = await importMarkdownFiles(mdFiles, markdownToJson, selectedFolder);
        if (created.length > 0) void ensureNoteMetaPopulated();
        created.forEach((n) => {
          indexNote(n);
          openTab(n.id);
        });
        if (created.length === 1) {
          toast.success(`'${created[0].title}' Markdown 가져오기 완료`);
        } else if (created.length > 1) {
          toast.success(`Markdown 문서 ${created.length}개를 가져왔습니다.`);
        }
      } catch (e) {
        toast.error((e as Error).message || 'Markdown 가져오기 실패');
      }
    }
    setImporting(null);
  };

  const openFolder = async () => {
    try {
      const n = await importDirectory(markdownToJson);
      if (n > 0) {
        toast.success(`문서 ${n}개를 가져왔습니다.`);
        void ensureNoteMetaPopulated();
        const all = await db.notes.filter((x) => !x.deletedAt).toArray();
        all.forEach(indexNote);
      }
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  const renderFolder = (f: FolderRecord, depth: number): React.ReactNode => {
    const key = `folder:${f.id}`;
    const isChecked = selectedKeys.has(key);
    const open = Boolean(expandedFolders[f.id]);
    const childFolders = childrenByParent.get(f.id) ?? [];
    const childNotes = notesByFolder.get(f.id) ?? [];
    return (
      <div key={f.id}>
        <div
          data-testid={`folder-row-${f.id}`}
          className={`tree-row ${isChecked ? 'bg-indigo-100/90 text-indigo-900 font-medium' : selectedFolder === f.id ? 'bg-indigo-50' : ''}`}
          style={{ paddingLeft: 6 + depth * 14 }}
          onClick={(e) => {
            if (isSelectMode || e.ctrlKey || e.metaKey) {
              toggleKey(key);
              return;
            }
            setSelectedFolder(selectedFolder === f.id ? null : f.id);
            setExpandedFolders((c) => ({ ...c, [f.id]: !open }));
          }}
          onContextMenu={(e) => {
            e.preventDefault();
            setMenu({ x: e.clientX, y: e.clientY, kind: 'folder', id: f.id });
          }}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            const id = e.dataTransfer.getData('text/note-id');
            if (id) void moveNote(id, f.id);
          }}
        >
          {isSelectMode && (
            <input
              type="checkbox"
              data-testid={`checkbox-folder-${f.id}`}
              checked={isChecked}
              onChange={() => toggleKey(key)}
              onClick={(e) => e.stopPropagation()}
              className="mr-1 rounded accent-indigo-600"
            />
          )}
          <span
            data-testid={`folder-toggle-${f.id}`}
            className="flex items-center"
            onClick={(e) => {
              if (isSelectMode) {
                e.stopPropagation();
                setExpandedFolders((c) => ({ ...c, [f.id]: !open }));
              }
            }}
          >
            {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          </span>
          {open ? <FolderOpen size={14} className="text-amber-500 shrink-0" /> : <Folder size={14} className="text-amber-500 shrink-0" />}
          <span className="truncate">{f.name}</span>
        </div>
        {open && (
          <>
            {childFolders.map((c) => renderFolder(c, depth + 1))}
            {childNotes.map((n) => renderNote(n, depth + 1))}
          </>
        )}
      </div>
    );
  };

  const renderNote = (n: SidebarNoteItem, depth: number, sub?: string) => {
    const key = `note:${n.id}`;
    const isChecked = selectedKeys.has(key);
    return (
      <div
        key={n.id}
        data-testid={`note-row-${n.id}`}
        draggable={!isSelectMode}
        onDragStart={(e) => e.dataTransfer.setData('text/note-id', n.id)}
        className={`tree-row ${isChecked ? 'bg-indigo-100/90 text-indigo-900 font-medium' : activeId === n.id ? 'bg-indigo-100 text-indigo-800' : ''}`}
        style={{ paddingLeft: 6 + depth * 14 + 14 }}
        onClick={(e) => {
          if (isSelectMode || e.ctrlKey || e.metaKey) {
            toggleKey(key);
            return;
          }
          measureNextPaint('ui', 'file_tree_open_stall', FILE_TREE_STALL_MS, {
            noteCount: liveNotes.length,
          });
          openTab(n.id);
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          setMenu({ x: e.clientX, y: e.clientY, kind: 'note', id: n.id });
        }}
        title={n.title}
      >
        {isSelectMode && (
          <input
            type="checkbox"
            data-testid={`checkbox-note-${n.id}`}
            checked={isChecked}
            onChange={() => toggleKey(key)}
            onClick={(e) => e.stopPropagation()}
            className="mr-1 rounded accent-indigo-600"
          />
        )}
        {n.hasFileHandle || n.fileHandle ? <HardDrive size={13} className="shrink-0 text-slate-500" /> : <FileText size={13} className="shrink-0 text-slate-400" />}
        <span className="min-w-0 flex-1 truncate">
          <span className="block truncate">{n.title}</span>
          {sub && <span className="block truncate text-[10px] text-slate-400">{sub}</span>}
        </span>
      </div>
    );
  };

  const rootFolders = childrenByParent.get(null) ?? [];
  const rootNotes = notesByFolder.get(null) ?? [];

  useEffect(() => {
    if (sidebarView === 'files' && treeScrollRef.current) {
      treeScrollRef.current.scrollTop = 0;
    }
  }, [sidebarView]);

  return (
    <aside className="flex h-full min-w-0 flex-col bg-slate-50" onClick={() => setMenu(null)}>
      {/* 뷰 전환 스위치 토글: [📁 파일 구조] [📑 페이지 목록] */}
      <div className="flex shrink-0 border-b border-slate-200 bg-slate-100/80 p-1">
        <button
          type="button"
          data-testid="sidebar-toggle-files"
          className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg py-1.5 text-xs font-semibold transition ${
            sidebarView === 'files'
              ? 'bg-white text-indigo-700 shadow-xs'
              : 'text-slate-500 hover:text-slate-800'
          }`}
          onClick={() => {
            measureNextPaint('ui', 'file_tree_switch_stall', FILE_TREE_STALL_MS, {
              noteCount: liveNotes.length,
              folderCount: liveFolders.length,
            });
            setExpandedFolders({});
            setSelectedFolder(null);
            if (treeScrollRef.current) {
              treeScrollRef.current.scrollTop = 0;
            }
            setSidebarView('files');
          }}
        >
          <FolderTree size={13} />
          <span>파일 구조</span>
        </button>
        <button
          type="button"
          data-testid="sidebar-toggle-pages"
          className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg py-1.5 text-xs font-semibold transition ${
            sidebarView === 'pages'
              ? 'bg-white text-indigo-700 shadow-xs'
              : 'text-slate-500 hover:text-slate-800'
          }`}
          onClick={() => {
            measureNextPaint('ui', 'page_list_switch_stall', PAGE_LIST_STALL_MS, {
              totalPages,
            });
            setSidebarView('pages');
          }}
        >
          <Layers size={13} />
          <span>페이지 ({totalPages})</span>
        </button>
      </div>

      {sidebarView === 'pages' ? (
        <PageThumbnailList session={activeSession} />
      ) : (
        <>
          <div className="p-2">
            <div className="flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2">
              <Search size={14} className="text-slate-400" />
              <input
                type="text"
                inputMode="search"
                lang="ko"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                className="w-full bg-transparent py-1.5 text-sm outline-none"
                placeholder="파일명·본문 검색"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
            <div className="mt-2 flex gap-1">
              <button className="btn-ghost flex-1 justify-center" onClick={() => void newNote()} title="새 노트">
                <FilePlus size={14} /> 노트
              </button>
              <button className="btn-ghost flex-1 justify-center" onClick={() => void newFolder()} title="새 폴더">
                <FolderPlus size={14} /> 폴더
              </button>
              <button
                data-testid="toggle-select-mode-btn"
                className={`btn-ghost px-2 ${isSelectMode ? 'bg-indigo-100 text-indigo-700 font-semibold' : ''}`}
                onClick={() => {
                  setIsSelectMode((v) => !v);
                  if (isSelectMode) setSelectedKeys(new Set());
                }}
                title={isSelectMode ? '선택 모드 종료' : '다중 선택 모드 (일괄 삭제/이동)'}
              >
                <CheckSquare size={14} />
                <span className="text-[11px] ml-0.5">선택</span>
              </button>
              <button className="btn-ghost" onClick={() => void openFiles()} title="로컬 파일 열기 (UTF-8/CP949 자동 감지)">
                <FileUp size={14} />
              </button>
              <button className="btn-ghost" onClick={() => void openFolder()} title="로컬 폴더 가져오기">
                <FolderInput size={14} />
              </button>
            </div>
            {isSelectMode && (
              <div
                data-testid="selection-action-bar"
                className="mt-2 flex items-center justify-between rounded-lg border border-indigo-200 bg-indigo-50/90 p-1.5 text-xs text-indigo-900 shadow-xs"
              >
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className="font-semibold truncate">{selectedKeys.size}개 선택</span>
                  <button
                    type="button"
                    data-testid="select-all-live-btn"
                    className="text-[11px] text-indigo-700 underline shrink-0 hover:text-indigo-900"
                    onClick={selectAllLive}
                  >
                    {selectedKeys.size === allLiveKeys.length && allLiveKeys.length > 0 ? '전체 해제' : '전체 선택'}
                  </button>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    data-testid="bulk-move-btn"
                    disabled={selectedKeys.size === 0}
                    className="flex items-center gap-1 rounded bg-white px-2 py-1 text-[11px] font-semibold text-indigo-700 shadow-xs hover:bg-indigo-100 disabled:opacity-40"
                    onClick={() => {
                      setTargetMoveFolderId(null);
                      setMoveModalCollapsed({});
                      setShowMoveModal(true);
                    }}
                    title="선택한 항목을 다른 폴더로 일괄 이동"
                  >
                    <FolderInput size={12} /> 이동
                  </button>
                  <button
                    type="button"
                    data-testid="bulk-trash-btn"
                    disabled={selectedKeys.size === 0}
                    className="flex items-center gap-1 rounded bg-red-50 px-2 py-1 text-[11px] font-semibold text-red-600 shadow-xs hover:bg-red-100 disabled:opacity-40"
                    onClick={() => void trashSelected()}
                    title="선택한 항목을 휴지통으로 일괄 이동"
                  >
                    <Trash2 size={12} /> 삭제
                  </button>
                </div>
              </div>
            )}
            <button
              className="btn-ghost mt-1 w-full justify-center border border-dashed border-slate-300"
              data-testid="import-external-btn"
              onClick={() => void importExternal()}
              disabled={!!importing}
              title="PDF 또는 Markdown(.md) 파일을 새 노트로 가져옵니다"
            >
              {importing ? <Loader2 size={14} className="animate-spin" /> : <Import size={14} />} PDF / MD 가져오기
            </button>
            {importing && <div className="mt-1 truncate text-[10px] text-indigo-500" data-testid="import-progress">{importing}</div>}
            {selectedFolder && <div className="mt-1 truncate text-[10px] text-slate-400">새 항목 위치: {folders.find((f) => f.id === selectedFolder)?.name}</div>}
          </div>

          <div
            ref={treeScrollRef}
            data-testid="file-tree-scroll-container"
            className="min-h-0 flex-1 overflow-y-auto px-1 pb-2 text-sm"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              if ((e.target as HTMLElement).closest('.tree-row')) return;
              const id = e.dataTransfer.getData('text/note-id');
              if (id) void moveNote(id, null);
            }}
          >
            {q ? (
              <>
                <div className="px-2 py-1 text-[11px] text-slate-400">검색 결과 {matches.length}개</div>
                {matches.map((n) => renderNote(n, -1, (n.folderId ? folderNameById.get(n.folderId) : undefined) ?? '최상위'))}
              </>
            ) : (
              <>
                {rootFolders.map((f) => renderFolder(f, 0))}
                {rootNotes.map((n) => renderNote(n, -1))}
              </>
            )}
          </div>

          <div className="border-t border-slate-200">
            <button className="flex w-full items-center gap-2 px-3 py-2 text-xs text-slate-500 hover:bg-slate-100" onClick={() => setShowTrash((s) => !s)}>
              <Trash2 size={13} /> 휴지통 ({trashedNotes.length + trashedFolders.length})
              {showTrash ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            </button>
            {showTrash && (
              <div className="max-h-56 overflow-y-auto px-1 pb-2 text-xs">
                {allTrashKeys.length > 0 && (
                  <div
                    data-testid="trash-selection-bar"
                    className="mb-1 flex items-center justify-between border-b border-slate-200 bg-slate-100/90 px-2 py-1.5 rounded"
                  >
                    <div className="flex items-center gap-1.5">
                      <input
                        type="checkbox"
                        data-testid="trash-select-all-checkbox"
                        checked={selectedTrashKeys.size > 0 && selectedTrashKeys.size === allTrashKeys.length}
                        onChange={selectAllTrash}
                        className="rounded accent-indigo-600"
                      />
                      <span className="text-[11px] text-slate-600 font-medium">
                        {selectedTrashKeys.size > 0 ? `${selectedTrashKeys.size}개 선택` : '전체 선택'}
                      </span>
                    </div>
                    {selectedTrashKeys.size > 0 && (
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          data-testid="bulk-restore-trash-btn"
                          className="flex items-center gap-1 rounded bg-indigo-50 px-2 py-1 text-[11px] font-semibold text-indigo-700 hover:bg-indigo-100"
                          onClick={() => void restoreSelectedTrash()}
                          title="선택한 항목 일괄 복원"
                        >
                          <RotateCcw size={11} /> 복원 ({selectedTrashKeys.size})
                        </button>
                        <button
                          type="button"
                          data-testid="bulk-purge-trash-btn"
                          className="flex items-center gap-1 rounded bg-red-50 px-2 py-1 text-[11px] font-semibold text-red-600 hover:bg-red-100"
                          onClick={() => void purgeSelectedTrash()}
                          title="선택한 항목 일괄 영구 삭제"
                        >
                          <Trash2 size={11} /> 영구 삭제 ({selectedTrashKeys.size})
                        </button>
                      </div>
                    )}
                  </div>
                )}
                {[...trashedFolders.map((f) => ({ kind: 'folder' as const, id: f.id, name: `📁 ${f.name}` })), ...trashedNotes.map((n) => ({ kind: 'note' as const, id: n.id, name: n.title }))].map((it) => {
                  const key = `${it.kind}:${it.id}`;
                  const isChecked = selectedTrashKeys.has(key);
                  return (
                    <div
                      key={it.id}
                      data-testid={`trash-item-${it.id}`}
                      className={`flex items-center gap-1.5 rounded px-2 py-1 hover:bg-slate-100 ${isChecked ? 'bg-indigo-50/80 font-medium text-indigo-900' : ''}`}
                    >
                      <input
                        type="checkbox"
                        data-testid={`trash-checkbox-${it.id}`}
                        checked={isChecked}
                        onChange={() => toggleTrashKey(key)}
                        className="rounded accent-indigo-600"
                      />
                      <span className="flex-1 truncate text-slate-600">{it.name}</span>
                      <button className="icon-btn" title="복원" onClick={() => void restore(it.kind, it.id)}>
                        <RotateCcw size={12} />
                      </button>
                      <button className="icon-btn text-red-500" title="영구 삭제" onClick={() => void purge(it.kind, it.id)}>
                        <Trash2 size={12} />
                      </button>
                    </div>
                  );
                })}
                {trashedNotes.length + trashedFolders.length === 0 && <div className="px-2 py-1 text-slate-400">비어 있음</div>}
              </div>
            )}
          </div>
        </>
      )}

      {showMoveModal && (() => {
        const blockedFolderIds = new Set<string>();
        for (const k of selectedKeys) {
          if (k.startsWith('folder:')) {
            for (const descId of descendantFolderIds(folders, k.slice(7))) {
              blockedFolderIds.add(descId);
            }
          }
        }
        const movableFolders = liveFolders.filter((f) => !blockedFolderIds.has(f.id));
        const movableById = new Map(movableFolders.map((f) => [f.id, f]));

        const getMoveFolderPathLabel = (folderId: string | null): string => {
          if (!folderId) return '최상위 (루트)';
          const names: string[] = [];
          const visited = new Set<string>();
          let curId: string | null | undefined = folderId;
          while (curId && !visited.has(curId)) {
            visited.add(curId);
            const found: FolderRecord | undefined =
              movableById.get(curId) ?? liveFolders.find((x) => x.id === curId);
            if (!found) break;
            names.unshift(found.name);
            curId = found.parentId;
          }
          return names.length > 0 ? `최상위 (루트) > ${names.join(' > ')}` : '최상위 (루트)';
        };

        const renderMoveFolderTree = (parentId: string | null, depth: number): React.ReactNode => {
          const children = movableFolders
            .filter((f) =>
              parentId === null
                ? !f.parentId || !movableById.has(f.parentId)
                : f.parentId === parentId,
            )
            .sort((a, b) => a.name.localeCompare(b.name, 'ko'));

          return children.map((f) => {
            const hasChildren = movableFolders.some((c) => c.parentId === f.id);
            const isCollapsed = Boolean(moveModalCollapsed[f.id]);
            const isSelected = targetMoveFolderId === f.id;
            return (
              <div key={f.id}>
                <div
                  data-depth={depth}
                  className={`flex items-center gap-1 rounded pr-2 py-1 transition hover:bg-indigo-50 ${
                    isSelected ? 'bg-indigo-100 font-semibold text-indigo-800' : 'text-slate-700'
                  }`}
                  style={{ paddingLeft: 6 + depth * 16 }}
                >
                  {hasChildren ? (
                    <button
                      type="button"
                      data-testid={`move-folder-toggle-${f.id}`}
                      aria-label={isCollapsed ? `${f.name} 펼치기` : `${f.name} 접기`}
                      className="flex h-4 w-4 shrink-0 items-center justify-center rounded text-slate-400 hover:bg-slate-200/70 hover:text-slate-700"
                      onClick={(e) => {
                        e.stopPropagation();
                        setMoveModalCollapsed((prev) => ({ ...prev, [f.id]: !isCollapsed }));
                      }}
                    >
                      {isCollapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
                    </button>
                  ) : (
                    <span className="inline-block w-4 shrink-0" />
                  )}
                  <button
                    type="button"
                    data-testid={`target-folder-${f.id}`}
                    className="flex min-w-0 flex-1 items-center gap-1.5 py-0.5 text-left"
                    onClick={() => setTargetMoveFolderId(f.id)}
                  >
                    <Folder size={14} className="shrink-0 text-amber-500" />
                    <span className="truncate">{f.name}</span>
                  </button>
                </div>
                {hasChildren && !isCollapsed && (
                  <div className="ml-2.5 border-l border-slate-200/80 pl-0.5">
                    {renderMoveFolderTree(f.id, depth + 1)}
                  </div>
                )}
              </div>
            );
          });
        };

        return (
          <div
            data-testid="bulk-move-modal"
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
            onClick={() => setShowMoveModal(false)}
          >
            <div
              className="w-full max-w-sm rounded-xl bg-white p-4 shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              <h3 className="mb-1 text-sm font-semibold text-slate-800">
                선택한 {selectedKeys.size}개 항목 이동
              </h3>
              <p className="mb-2 text-xs text-slate-500">이동할 대상 폴더를 선택하세요:</p>
              <div
                data-testid="move-target-path-preview"
                className="mb-2 truncate rounded bg-slate-50 px-2 py-1 text-[11px] font-medium text-indigo-700"
                title={getMoveFolderPathLabel(targetMoveFolderId)}
              >
                대상 위치: {getMoveFolderPathLabel(targetMoveFolderId)}
              </div>
              <div className="max-h-64 overflow-y-auto space-y-0.5 rounded border border-slate-200 p-2 text-xs">
                <button
                  type="button"
                  data-testid="target-folder-root"
                  className={`flex w-full items-center gap-1.5 rounded px-2 py-1.5 text-left transition hover:bg-indigo-50 ${
                    targetMoveFolderId === null ? 'bg-indigo-100 font-semibold text-indigo-800' : 'text-slate-700'
                  }`}
                  onClick={() => setTargetMoveFolderId(null)}
                >
                  <Folder size={14} className="shrink-0 text-amber-500" />
                  <span>최상위 (루트)</span>
                </button>
                {renderMoveFolderTree(null, 0)}
              </div>
              <div className="mt-4 flex justify-end gap-2 text-xs">
                <button
                  type="button"
                  className="rounded px-3 py-1.5 text-slate-600 hover:bg-slate-100"
                  onClick={() => setShowMoveModal(false)}
                >
                  취소
                </button>
                <button
                  type="button"
                  data-testid="confirm-bulk-move-btn"
                  className="btn-primary px-3 py-1.5"
                  onClick={() => void moveSelectedToTarget()}
                >
                  이동 실행
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {menu && (() => {
        const uploadCount = resolveMenuUploadNoteIds(menu).length;
        return (
          <div className="fixed z-50 w-52 rounded-xl border bg-white py-1 text-sm shadow-xl" style={{ left: menu.x, top: menu.y }} onClick={(e) => e.stopPropagation()}>
            {menu.kind === 'folder' && (
              <>
                <button
                  type="button"
                  data-testid="ctx-new-note-btn"
                  className="menu-item text-slate-700"
                  onClick={() => {
                    const folderId = menu.id;
                    setMenu(null);
                    void newNote(folderId);
                  }}
                >
                  <FilePlus size={13} /> 새 노트 만들기
                </button>
                <button
                  type="button"
                  data-testid="ctx-new-folder-btn"
                  className="menu-item text-slate-700"
                  onClick={() => {
                    const parentId = menu.id;
                    setMenu(null);
                    void newFolder(parentId);
                  }}
                >
                  <FolderPlus size={13} /> 새 폴더 만들기
                </button>
              </>
            )}
            <button
              type="button"
              data-testid="ctx-upload-drive-btn"
              className="menu-item text-indigo-700"
              onClick={() => {
                const target = menu;
                setMenu(null);
                void handleUploadToDrive(target);
              }}
            >
              <CloudUpload size={13} /> {uploadCount > 1 ? `Google Drive에 업로드 (${uploadCount}개)` : 'Google Drive에 업로드'}
            </button>
            <button className="menu-item" onClick={() => (setMenu(null), void rename(menu.kind, menu.id))}>
              <Pencil size={13} /> 이름 변경
            </button>
            <button className="menu-item text-red-600" onClick={() => (setMenu(null), void trash(menu.kind, menu.id))}>
              <Trash2 size={13} /> 휴지통으로 이동
            </button>
          </div>
        );
      })()}
    </aside>
  );
}

function descendantFolderIds(folders: FolderRecord[], rootId: string): string[] {
  const out = [rootId];
  for (let i = 0; i < out.length; i++) folders.filter((f) => f.parentId === out[i]).forEach((f) => out.push(f.id));
  return out;
}
