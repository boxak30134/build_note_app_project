import { useEffect, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { motion, AnimatePresence } from 'framer-motion';
import { PanelLeft, PanelRight, Plus, FileText, Image as ImageIcon, Camera, Table, MessageSquare, MessageSquarePlus, Save, Bot, HardDrive, Download, FileDown, RefreshCw, Sigma } from 'lucide-react';
import { Capacitor } from '@capacitor/core';
import { FeedbackModal } from './FeedbackModal';
import { applyAppUpdate, checkForAppUpdate, usePwaUpdateStore } from '../core/pwa/pwaUpdater';
import { useSettings } from '../store/settingsStore';
import { useTabs } from '../store/tabsStore';
import { useSessionUI } from '../store/sessionStore';
import { useUi, toast } from '../store/uiStore';
import { db, updateNoteWithMeta } from '../storage/db';
import { getSession } from '../session/NoteSession';
import { offlineLinker } from '../services/offlineDocumentLinker';
import { validateFileName } from '../core/files/validation';
import { MD_ACCEPT_ATTR, pickFiles } from '../storage/localFiles';

export async function captureFromCamera() {
  const s = getSession(useTabs.getState().activeTabId);
  if (!s) return toast.info('먼저 노트를 여세요.');
  if (Capacitor.isNativePlatform()) {
    try {
      const { Camera: Cam, CameraResultType } = await import('@capacitor/camera');
      const photo = await Cam.getPhoto({ resultType: CameraResultType.Base64, quality: 85 });
      const bytes = Uint8Array.from(atob(photo.base64String ?? ''), (c) => c.charCodeAt(0));
      await s.insertImageFiles([new File([bytes], `camera.${photo.format || 'jpg'}`, { type: `image/${photo.format || 'jpeg'}` })]);
    } catch (e) {
      toast.error(`카메라 오류: ${(e as Error).message}`);
    }
    return;
  }
  useUi.setState({ cameraOpen: true });
}

/** 헤더: [☰ Left] [노트 제목 실시간 입력] [저장] [+ 첨부] [🤖 Right] */
export function Header() {
  const { toggleLeft, toggleRight, leftOpen, rightOpen } = useSettings();
  const activeId = useTabs((s) => s.activeTabId);
  const note = useLiveQuery(async () => {
    if (!activeId) return undefined;
    if (db.noteMeta && typeof db.noteMeta.get === 'function') {
      const meta = await db.noteMeta.get(activeId);
      if (meta) return meta;
    }
    return db.notes.get(activeId);
  }, [activeId]);
  const ui = useSessionUI(activeId);
  const [title, setTitle] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const { version, commit, builtAt, updateAvailable, remoteInfo, checking } = usePwaUpdateStore();
  const editingRef = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const handleCheckUpdate = async () => {
    const res = await checkForAppUpdate({ silent: false });
    if (res.offline) {
      toast.info('오프라인 상태에서는 업데이트를 확인할 수 없습니다.');
    } else if (res.updateAvailable) {
      toast.success('새 버전이 감지되었습니다. [업데이트] 버튼을 눌러 새로고침하세요.');
    } else {
      toast.info(`현재 최신 버전(v${version})을 사용 중입니다.`);
    }
  };

  useEffect(() => {
    if (!editingRef.current) setTitle(note?.title ?? '');
  }, [note?.title, activeId]);

  const onTitle = (v: string) => {
    setTitle(v);
    const err = validateFileName(v);
    setError(err);
    if (timer.current) clearTimeout(timer.current);
    if (err || !activeId) return;
    const id = activeId;
    // 디바운스 300ms → 탭 타이틀·스토리지 문서 제목 동기화
    timer.current = setTimeout(() => {
      void updateNoteWithMeta(id, { title: v }, db);
      const s = getSession(id);
      if (s) {
        s.record.title = v;
        s.isManualTitle = v !== '제목 없는 노트' && v.trim() !== '';
      }
      offlineLinker.updateTitle(id, v);
    }, 300);
  };

  const save = async () => {
    const s = getSession(activeId);
    if (s && (await s.save())) toast.success('저장했습니다.');
  };

  return (
    <header className="flex h-12 shrink-0 items-center gap-2 border-b border-slate-200 bg-white px-2">
      <button className={`icon-btn ${leftOpen ? 'text-indigo-600' : ''}`} onClick={toggleLeft} title="왼쪽 사이드바 열기/닫기">
        <PanelLeft size={18} />
      </button>
      <div className="mr-1 flex shrink-0 select-none items-center gap-1.5">
        <span className="hidden items-center gap-1 text-sm font-bold text-indigo-600 md:flex">✒️ EduInk</span>
        <span
          data-testid="app-version-badge"
          className="hidden rounded-full bg-indigo-50 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-indigo-600 md:inline-flex"
          title={`EduInk Studio v${version} (${commit}${builtAt ? ` · ${builtAt}` : ''})`}
        >
          v{version}
        </span>
        {updateAvailable ? (
          <button
            type="button"
            data-testid="apply-update-btn"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => void applyAppUpdate()}
            className="inline-flex items-center gap-1 rounded-full bg-emerald-600 px-2 py-0.5 text-[10px] font-semibold text-white shadow-xs transition hover:bg-emerald-700 active:scale-95"
            title={
              remoteInfo
                ? `새 버전(v${remoteInfo.version} · ${remoteInfo.commit})이 배포되었습니다. 클릭하여 새로고침`
                : '새 버전이 준비되었습니다. 클릭하여 새로고침'
            }
          >
            <RefreshCw size={11} />
            <span>업데이트</span>
          </button>
        ) : (
          <button
            type="button"
            data-testid="check-update-btn"
            disabled={checking}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => void handleCheckUpdate()}
            className="hidden h-6 w-6 items-center justify-center rounded-md text-slate-400 transition hover:bg-slate-100 hover:text-indigo-600 disabled:opacity-50 md:inline-flex"
            title="최신 배포 업데이트 확인"
          >
            <RefreshCw size={12} className={checking ? 'animate-spin text-indigo-600' : ''} />
          </button>
        )}
      </div>
      <div className="relative mx-auto flex min-w-0 max-w-xl flex-1 items-center gap-2">
        <input
          type="text"
          inputMode="text"
          lang="ko"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          className={`w-full rounded-lg border px-3 py-1.5 text-center text-sm font-medium outline-none transition ${error ? 'border-red-400 bg-red-50' : 'border-transparent hover:border-slate-200 focus:border-indigo-300'}`}
          value={title}
          disabled={!activeId}
          placeholder={activeId ? '노트 제목' : '열린 노트가 없습니다'}
          onFocus={() => (editingRef.current = true)}
          onBlur={() => {
            editingRef.current = false;
            if (error) {
              setTitle(note?.title ?? '');
              setError(null);
            }
          }}
          onChange={(e) => onTitle(e.target.value)}
          title={error ?? ''}
        />
        {error && <span className="absolute -bottom-5 left-0 right-0 truncate text-center text-[10px] text-red-500">{error}</span>}
        {note && ('hasFileHandle' in note ? note.hasFileHandle : Boolean(note.fileHandle)) && (
          <span className="flex shrink-0 items-center gap-1 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-500" title="로컬 파일과 연결됨 (원본 인코딩/줄바꿈 보존)">
            <HardDrive size={10} /> {note.encoding.toUpperCase()} · {note.eol.toUpperCase()}
          </span>
        )}
      </div>
      <button className={`btn-ghost ${ui.dirty ? 'text-indigo-600' : 'text-slate-400'}`} onClick={() => void save()} disabled={!activeId} title="저장 (Ctrl+S)">
        <Save size={15} /> {ui.dirty ? '저장' : '저장됨'}
      </button>
      <ExportMenu activeId={activeId} />
      <AttachMenu />
      <button
        type="button"
        data-testid="header-feedback-btn"
        className="btn-ghost text-slate-600"
        onClick={() => setFeedbackOpen(true)}
        onMouseDown={(e) => e.preventDefault()}
        title="버그 제보 및 피드백 보내기"
      >
        <MessageSquarePlus size={15} /> 피드백
      </button>
      <button className={`icon-btn ${rightOpen ? 'text-indigo-600' : ''}`} onClick={toggleRight} title="AI 사이드바 열기/닫기">
        <Bot size={18} />
        <PanelRight size={14} className="-ml-1" />
      </button>
      <FeedbackModal open={feedbackOpen} onClose={() => setFeedbackOpen(false)} />
    </header>
  );
}

function AttachMenu() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener('pointerdown', close);
    return () => window.removeEventListener('pointerdown', close);
  }, [open]);

  const withSession = (fn: (s: NonNullable<ReturnType<typeof getSession>>) => void | Promise<void>) => async () => {
    setOpen(false);
    const s = getSession(useTabs.getState().activeTabId);
    if (!s) return toast.info('먼저 노트를 여세요.');
    await fn(s);
  };

  const items = [
    {
      icon: <FileText size={15} />,
      label: 'PDF',
      run: withSession(async (s) => {
        const [f] = await pickFiles('application/pdf,.pdf', false);
        if (f) await s.insertPdf(f);
      }),
    },
    {
      icon: <FileText size={15} />,
      label: 'Markdown (.md)',
      run: withSession(async (s) => {
        const [f] = await pickFiles(MD_ACCEPT_ATTR, false);
        if (f) await s.insertMarkdownFile(f);
      }),
    },
    {
      icon: <ImageIcon size={15} />,
      label: '이미지',
      run: withSession(async (s) => {
        const files = await pickFiles('image/png,image/jpeg,image/gif,image/webp', true);
        if (files.length) await s.insertImageFiles(files);
      }),
    },
    { icon: <Camera size={15} />, label: '카메라', run: withSession(() => captureFromCamera()) },
    { icon: <Table size={15} />, label: '표 (3×3)', run: withSession((s) => s.insertTable()) },
    { icon: <MessageSquare size={15} />, label: '말풍선', run: withSession((s) => void s.createAnnotation()) },
    { icon: <Sigma size={15} />, label: '수식 입력 창', run: withSession(() => useUi.getState().openMathPanel()) },
  ];

  return (
    <div className="relative" ref={ref}>
      <button className="btn-primary" onClick={() => setOpen((o) => !o)} title="첨부" onMouseDown={(e) => e.preventDefault()}>
        <Plus size={16} /> 첨부
      </button>
      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0, y: -6, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -6, scale: 0.96 }}
            transition={{ type: 'spring', stiffness: 500, damping: 32 }}
            className="absolute right-0 top-full z-50 mt-1 w-44 rounded-xl border border-slate-200 bg-white py-1 shadow-xl"
          >
            {items.map((it) => (
              <button key={it.label} className="menu-item" onMouseDown={(e) => e.preventDefault()} onClick={() => void it.run()}>
                {it.icon} {it.label}
              </button>
            ))}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function ExportMenu({ activeId }: { activeId: string | null }) {
  const [open, setOpen] = useState(false);
  const [exportStatus, setExportStatus] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener('pointerdown', close);
    return () => window.removeEventListener('pointerdown', close);
  }, [open]);

  const handleExportMd = async () => {
    setOpen(false);
    const s = getSession(activeId);
    if (!s) return toast.info('먼저 내보낼 노트를 여세요.');
    try {
      const { exportNoteToMarkdown } = await import('../features/export/noteExport');
      const ok = await exportNoteToMarkdown(s);
      if (ok) toast.success('Markdown(.md) 파일로 내보냈습니다.');
    } catch (e) {
      toast.error(`Markdown 내보내기 실패: ${(e as Error).message}`);
    }
  };

  const handleExportPdf = async () => {
    setOpen(false);
    const s = getSession(activeId);
    if (!s) return toast.info('먼저 내보낼 노트를 여세요.');
    setExportStatus('PDF 생성 중...');
    try {
      const { exportNoteToPdf } = await import('../features/export/noteExport');
      const ok = await exportNoteToPdf(s, (p, t) => setExportStatus(`PDF (${p}/${t})`));
      if (ok) toast.success('PDF(.pdf) 파일로 내보냈습니다.');
    } catch (e) {
      toast.error(`PDF 내보내기 실패: ${(e as Error).message}`);
    } finally {
      setExportStatus(null);
    }
  };

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        data-testid="header-export-btn"
        className="btn-ghost text-slate-600 disabled:opacity-40"
        disabled={!activeId || Boolean(exportStatus)}
        onClick={() => setOpen((o) => !o)}
        onMouseDown={(e) => e.preventDefault()}
        title="Markdown 또는 PDF로 내보내기"
      >
        <Download size={15} /> {exportStatus ?? '내보내기'}
      </button>
      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0, y: -6, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -6, scale: 0.96 }}
            transition={{ type: 'spring', stiffness: 500, damping: 32 }}
            className="absolute right-0 top-full z-50 mt-1 w-48 rounded-xl border border-slate-200 bg-white py-1 shadow-xl"
          >
            <button
              type="button"
              data-testid="export-md-btn"
              className="menu-item"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => void handleExportMd()}
            >
              <FileText size={15} /> Markdown (.md)
            </button>
            <button
              type="button"
              data-testid="export-pdf-btn"
              className="menu-item"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => void handleExportPdf()}
            >
              <FileDown size={15} /> PDF (.pdf)
            </button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
