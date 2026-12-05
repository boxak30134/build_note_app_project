import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { AlertTriangle, RefreshCw, Lock, Plus, Trash2 } from 'lucide-react';
import { openSession, type NoteSession } from '../session/NoteSession';
import { useSessionUI } from '../store/sessionStore';
import { useSettings } from '../store/settingsStore';
import { useTabs } from '../store/tabsStore';
import { toast } from '../store/uiStore';
import { InkCanvas } from '../canvas/InkCanvas';
import { OverlayLayer } from './OverlayLayer';
import { TextObjectLayer } from './TextObjectLayer';
import { SelectionMenu } from './SelectionMenu';
import { MarkdownAccessoryBar } from './MarkdownAccessoryBar';
import { WikiPreview, openWikiTarget } from './WikiPreview';
import {
  clampNoteZoom,
  computeFocalZoomScrollOffsets,
  computePdfPageLayout,
  computePinchZoom,
  createFocalZoomAnchor,
  DEFAULT_NOTE_ZOOM,
  extractInkTemplateDimensions,
  getPageDimensions,
  PAGE_STYLE_LABELS,
  touchDistance,
  touchMidpoint,
  type FocalZoomAnchor,
} from '../core/page/pageTypes';
import { getMeasuredPageLayout, type PageLayout } from '../core/layout/pageLayout';
import {
  getCurrentPageIndex,
  onScrollSample,
  onScrollSettled,
  onUserScrollIntent,
} from '../core/navigation/pageNavigation';
import { resolveFontById } from '../core/font/fontManager';
import {
  globalPalmRejectionState,
  recordGlobalPenDown,
  recordGlobalPenMove,
  recordGlobalPenUp,
  type PalmRejectionState,
} from '../core/android/androidDeployment';
import {
  computeSingleFingerPan,
  fingerTouchesOf,
  isGesturePointerType,
  isPointerInsidePageCanvasSurface,
  isStylusPointerType,
  PAN_INERTIA_DECAY,
  PAN_INERTIA_MIN_VELOCITY,
  updatePanVelocity,
  type Point2D,
} from '../core/input/gestureRouting';
import type { WorkspacePaneId } from '../core/android/nativeStylusBridge';

export const PAGE_WIDTH = 840;

/** 탭 하나의 하이브리드 워크스페이스 (Layer1 에디터 / Layer2 캔버스 / Layer3 오버레이) */
export function NoteWorkspace({
  noteId,
  active,
  paneId = 'primary',
}: {
  noteId: string;
  active: boolean;
  paneId?: WorkspacePaneId;
}) {
  const [session, setSession] = useState<NoteSession | null>(null);

  useEffect(() => {
    let alive = true;
    void openSession(noteId).then((s) => {
      if (!alive) return;
      if (!s) {
        toast.error('노트를 찾을 수 없어 탭을 닫았습니다.');
        useTabs.getState().closeTab(noteId);
        return;
      }
      setSession(s);
    });
    return () => {
      alive = false;
    };
  }, [noteId]);

  if (!session) {
    return <div className={active ? 'flex flex-1 items-center justify-center text-sm text-slate-400' : 'hidden'}>불러오는 중…</div>;
  }
  return <LoadedWorkspace session={session} active={active} paneId={paneId} />;
}

function LoadedWorkspace({
  session,
  active,
  paneId: _paneId,
}: {
  session: NoteSession;
  active: boolean;
  paneId: WorkspacePaneId;
}) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const sizerRef = useRef<HTMLDivElement>(null);
  const pageRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const ui = useSessionUI(session.id);
  const settings = useSettings();
  const {
    docFormat,
    defaultPaperSize,
    defaultPageStyle,
    defaultOrientation,
    selectedFontId,
    customFonts,
    fontSize,
    zoomMode,
  } = settings;
  const zoomRef = useRef(ui.zoom || 1);
  zoomRef.current = ui.zoom || 1;
  const maxY = useSyncExternalStore(session.strokes.subscribe, session.strokes.getQuantizedMaxY);
  const [hoverLink, setHoverLink] = useState<HTMLElement | null>(null);
  const pendingScroll = useTabs((s) => s.pendingScroll[session.id]);
  const restoredSessionRef = useRef<string | null>(null);
  const isRestoringRef = useRef(false);

  const activeFont = resolveFontById(selectedFontId, customFonts);
  const liveContent = session.editor && !session.editor.isDestroyed ? session.editor.getJSON() : session.record.content;
  const isPdfDoc = useMemo(() => {
    try {
      return JSON.stringify(liveContent).includes('inkTemplate');
    } catch {
      return false;
    }
  }, [liveContent, ui.pages.length]);
  const pages =
    ui.pages.length > 0
      ? ui.pages
      : [{ id: 'default-page', size: defaultPaperSize, style: defaultPageStyle, orientation: defaultOrientation }];
  const currentPageIndex = Math.max(0, Math.min(pages.length - 1, ui.currentPageIndex));
  const currentPage = pages[currentPageIndex] ?? pages[0];
  const currentDims = getPageDimensions(currentPage.size, currentPage.orientation);

  // PDF 문서 전용 고정 컨테이너 너비: 현재 활성 페이지의 용지 규격/방향에 의존하지 않고
  // 첫 페이지/대표 규격으로 고정하여 페이지 이동 시 전체 레이아웃 폭 및 높이 출렁임 원천 방지
  const pdfContainerWidth = useMemo(() => {
    if (!isPdfDoc) return currentDims.width;
    const dims = extractInkTemplateDimensions(liveContent, pages);
    if (dims.length > 0 && dims[0].width > 0) {
      return dims[0].width;
    }
    const firstPage = pages[0];
    return firstPage ? getPageDimensions(firstPage.size, firstPage.orientation).width : 840;
  }, [isPdfDoc, liveContent, pages, currentDims.width]);

  const effectiveDocWidth = isPdfDoc ? pdfContainerWidth : currentDims.width;

  const paginatedTotalHeight = pages.reduce((acc, p) => acc + getPageDimensions(p.size, p.orientation).height, 0);
  const pdfLayout = useMemo(
    () =>
      isPdfDoc
        ? computePdfPageLayout(extractInkTemplateDimensions(liveContent, pages), pdfContainerWidth)
        : null,
    [isPdfDoc, liveContent, pages, pdfContainerWidth],
  );

  const [measuredLayout, setMeasuredLayout] = useState<PageLayout>({
    offsets: [],
    heights: [],
    totalHeight: 0,
    count: 0,
  });

  // DOM 실측 기반 페이지 높이 및 오프셋 동기화 (ResizeObserver 16ms 디바운스)
  useEffect(() => {
    const page = pageRef.current;
    if (!page) return;

    let rafId = 0;
    const measure = () => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        if (!pageRef.current) return;
        const layout = getMeasuredPageLayout(pageRef.current, zoomRef.current || 1);
        setMeasuredLayout(layout);
      });
    };

    measure();

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => {
        measure();
      });
      ro.observe(page);
      const childPages = page.querySelectorAll('[data-ink-template], .ink-template, [data-page-index], .page-sheet');
      childPages.forEach((cp) => ro?.observe(cp));
    }

    return () => {
      cancelAnimationFrame(rafId);
      if (ro) ro.disconnect();
    };
  }, [session, pages, isPdfDoc]);

  const measuredTotal = measuredLayout.totalHeight;
  const minHeight = isPdfDoc
    ? Math.max(
        measuredTotal > 0 ? measuredTotal : (pdfLayout?.totalHeight ?? 0),
        pdfLayout?.totalHeight ?? 0,
        maxY > (pdfLayout?.totalHeight ?? 0) ? maxY + 48 : 0,
      )
    : docFormat === 'paginated'
      ? Math.max(
          measuredTotal > 0 ? measuredTotal : paginatedTotalHeight,
          paginatedTotalHeight,
          maxY + 400,
        )
      : Math.max(currentDims.height, 1400, maxY + 600);

  // 에디터 DOM 호스트 부착 (탭 전환 시에도 동일 인스턴스 유지)
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    host.appendChild(session.host);
    session.pageEl = pageRef.current;
    session.scrollEl = viewportRef.current;
    return () => {
      if (session.host.parentElement === host) host.removeChild(session.host);
    };
  }, [session]);

  // 앱 재오픈/탭 전환 시 마지막으로 보던 페이지 및 스크롤 위치 복원 (pendingScroll 위키링크 점프 우선)
  useEffect(() => {
    const viewport = viewportRef.current;
    if (!active || !viewport) return;
    if (restoredSessionRef.current === session.id) return;

    if (useTabs.getState().pendingScroll[session.id]) {
      restoredSessionRef.current = session.id;
      isRestoringRef.current = false;
      return;
    }

    const saved = useTabs.getState().noteViewPositions?.[session.id];
    if (!saved || (saved.scrollTop <= 0 && saved.scrollLeft <= 0 && saved.pageIndex <= 0)) {
      restoredSessionRef.current = session.id;
      isRestoringRef.current = false;
      return;
    }

    isRestoringRef.current = true;
    const z = ui.zoom || DEFAULT_NOTE_ZOOM;
    const clampedPageIdx = Math.max(0, Math.min(pages.length - 1, saved.pageIndex));
    const targetTop =
      saved.scrollTop > 0
        ? saved.scrollTop
        : (measuredLayout.offsets[Math.min(clampedPageIdx, Math.max(0, measuredLayout.offsets.length - 1))] ?? 0) * z;
    const targetLeft = Math.max(0, saved.scrollLeft || 0);

    const applyPosition = () => {
      const vp = viewportRef.current;
      if (!vp) return;
      vp.scrollTop = targetTop;
      vp.scrollLeft = targetLeft;
      session.navState = { ...session.navState, visible: clampedPageIdx };
      if (clampedPageIdx !== session.ui.currentPageIndex) {
        session.setCurrentPageIndex(clampedPageIdx);
      }
    };

    applyPosition();

    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const rafId = requestAnimationFrame(() => {
      applyPosition();
      const vp = viewportRef.current;
      const canReachNow = !vp || vp.scrollHeight <= 0 || vp.scrollHeight >= targetTop + 1;
      if (canReachNow) {
        settled = true;
        restoredSessionRef.current = session.id;
        isRestoringRef.current = false;
      }
    });

    timer = setTimeout(() => {
      if (!settled) {
        applyPosition();
        restoredSessionRef.current = session.id;
        isRestoringRef.current = false;
      }
    }, 180);

    return () => {
      cancelAnimationFrame(rafId);
      if (timer) clearTimeout(timer);
    };
  }, [active, session, measuredTotal, minHeight, pages.length, ui.zoom, measuredLayout]);

  // 위키링크 더블클릭 이동 → 타깃 단락 스크롤
  useEffect(() => {
    if (!active || !pendingScroll) return;
    const t = setTimeout(() => {
      const blockId = useTabs.getState().consumeScroll(session.id);
      if (!blockId) return;
      const el = pageRef.current?.querySelector(`[data-block-id="${CSS.escape(blockId)}"]`) as HTMLElement | null;
      if (el) {
        el.scrollIntoView({ block: 'center', behavior: 'smooth' });
        el.classList.add('flash-block');
        setTimeout(() => el.classList.remove('flash-block'), 1600);
      }
    }, 60);
    return () => clearTimeout(t);
  }, [active, pendingScroll, session]);

  // 위키링크 호버 미리보기 / 더블클릭 이동 (이벤트 위임)
  useEffect(() => {
    const page = pageRef.current;
    if (!page) return;
    let hideTimer: ReturnType<typeof setTimeout> | null = null;
    const over = (e: PointerEvent) => {
      const link = (e.target as HTMLElement).closest('.wiki-link') as HTMLElement | null;
      if (link) {
        if (hideTimer) clearTimeout(hideTimer);
        setHoverLink(link);
      }
    };
    const out = (e: PointerEvent) => {
      const link = (e.target as HTMLElement).closest('.wiki-link');
      if (link) {
        hideTimer = setTimeout(() => setHoverLink(null), 220);
      }
    };
    const dbl = (e: MouseEvent) => {
      const link = (e.target as HTMLElement).closest('.wiki-link') as HTMLElement | null;
      if (!link) return;
      e.preventDefault();
      setHoverLink(null);
      void openWikiTarget(link.dataset.targetDoc ?? '', link.dataset.targetBlock || null);
    };
    const onClickTemplate = (e: MouseEvent) => {
      const tpl = (e.target as HTMLElement).closest('[data-ink-template]') as HTMLElement | null;
      if (!tpl) return;
      const pageNum = Number(tpl.dataset.page);
      if (Number.isFinite(pageNum) && pageNum >= 1) {
        session.setCurrentPageIndex(pageNum - 1);
      }
    };
    page.addEventListener('pointerover', over);
    page.addEventListener('pointerout', out);
    page.addEventListener('dblclick', dbl);
    page.addEventListener('click', onClickTemplate);
    return () => {
      page.removeEventListener('pointerover', over);
      page.removeEventListener('pointerout', out);
      page.removeEventListener('dblclick', dbl);
      page.removeEventListener('click', onClickTemplate);
    };
  }, [session]);

  useEffect(() => {
    if (typeof session.syncEditorEditability === 'function') {
      session.syncEditorEditability(ui.readOnly);
    } else {
      const canEdit = !ui.readOnly && settings.tool === 'none';
      session.editor.setEditable(canEdit);
      if (!canEdit) {
        session.blurEditor?.();
      }
    }
  }, [ui.readOnly, settings.tool, session]);

  // 터치 제스처: 두 손가락 핀치(확대/축소) 터치 무브먼트 및 1손가락 패닝(+관성) 스크롤 (Pull-up 자동 생성 제거됨)
  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;

    interface PinchSession {
      startDistance: number;
      startZoom: number;
      anchor: FocalZoomAnchor;
    }

    let touchPinch: PinchSession | null = null;
    let pointerPinch: PinchSession | null = null;
    let pendingPinchZoom: number | null = null;
    let wheelZoomTimer = 0;
    const activeTouchPointers = new Map<number, { x: number; y: number }>();
    const palmState: PalmRejectionState = { isPenDrawing: false, lastPenTimestamp: 0 };
    // 뷰포트는 touch-action:none 이므로 1손가락 패닝(+관성)을 JS 로 직접 처리한다 (S-Pen 은 절대 진입 불가)
    let panVelocity: Point2D = { x: 0, y: 0 };
    let lastPanTime = 0;
    let inertiaRaf = 0;

    const stopInertia = () => {
      if (inertiaRaf) cancelAnimationFrame(inertiaRaf);
      inertiaRaf = 0;
    };

    const commitPinchZoomIfPending = () => {
      if (pendingPinchZoom !== null) {
        const finalZoom = pendingPinchZoom;
        pendingPinchZoom = null;
        session.setZoom(finalZoom);
        panVelocity = { x: 0, y: 0 };
      }
    };

    const scheduleWheelZoomCommit = () => {
      if (wheelZoomTimer) window.clearTimeout(wheelZoomTimer);
      wheelZoomTimer = window.setTimeout(() => {
        wheelZoomTimer = 0;
        commitPinchZoomIfPending();
      }, 120);
    };

    const startInertia = () => {
      stopInertia();
      if (Math.hypot(panVelocity.x, panVelocity.y) < PAN_INERTIA_MIN_VELOCITY) return;
      let last = performance.now();
      const step = (now: number) => {
        const dt = Math.min(64, now - last);
        last = now;
        viewport.scrollLeft -= panVelocity.x * dt;
        viewport.scrollTop -= panVelocity.y * dt;
        const decay = Math.pow(PAN_INERTIA_DECAY, dt / 16);
        panVelocity = { x: panVelocity.x * decay, y: panVelocity.y * decay };
        inertiaRaf = Math.hypot(panVelocity.x, panVelocity.y) < PAN_INERTIA_MIN_VELOCITY ? 0 : requestAnimationFrame(step);
      };
      inertiaRaf = requestAnimationFrame(step);
    };

    const applyZoomWithFocalOffsets = (
      nextZoom: number,
      offsets: { scrollTop: number; scrollLeft: number },
      isDirectGesture = false,
    ) => {
      const sizer = sizerRef.current;
      const page = pageRef.current;
      if (sizer) {
        sizer.style.width = `${Math.round(effectiveDocWidth * nextZoom)}px`;
        sizer.style.minHeight = `${Math.round(minHeight * nextZoom)}px`;
      }
      if (page) {
        page.style.transform = nextZoom === 1 ? '' : `scale(${nextZoom})`;
        page.style.transformOrigin = 'top left';
      }
      viewport.scrollTop = offsets.scrollTop;
      viewport.scrollLeft = offsets.scrollLeft;
      if (isDirectGesture) {
        pendingPinchZoom = nextZoom;
      } else {
        session.setZoom(nextZoom);
      }
    };

    const buildPinchSession = (p1: { x: number; y: number }, p2: { x: number; y: number }, d: number): PinchSession => {
      const z0 = session.ui.zoom || DEFAULT_NOTE_ZOOM;
      const focal = touchMidpoint(p1, p2);
      const vRect = viewport.getBoundingClientRect();
      const pRect = pageRef.current?.getBoundingClientRect();
      return {
        startDistance: d,
        startZoom: z0,
        anchor: createFocalZoomAnchor(
          focal,
          z0,
          {
            scrollTop: viewport.scrollTop,
            scrollLeft: viewport.scrollLeft,
            rect: vRect,
          },
          pRect,
        ),
      };
    };

    const onTouchStart = (e: TouchEvent) => {
      if (palmState.isPenDrawing || globalPalmRejectionState.isPenDrawing || viewport.classList.contains('is-inking')) {
        touchPinch = null;
        return;
      }
      // S-Pen(stylus) 터치는 핀치/패닝 판정에서 배제 — 펜 + 손바닥이 2-터치 줌으로 오인되지 않도록 한다
      const fingers = fingerTouchesOf(e.touches);
      if (fingers.length >= 2) {
        const t1 = { x: fingers[0].clientX, y: fingers[0].clientY };
        const t2 = { x: fingers[1].clientX, y: fingers[1].clientY };
        const d0 = touchDistance(t1, t2);
        if (d0 > 0) {
          touchPinch = buildPinchSession(t1, t2, d0);
        }
        return;
      }
    };

    const onTouchMove = (e: TouchEvent) => {
      if (palmState.isPenDrawing || globalPalmRejectionState.isPenDrawing || viewport.classList.contains('is-inking')) {
        touchPinch = null;
        if (e.cancelable) e.preventDefault();
        return;
      }
      const fingers = fingerTouchesOf(e.touches);
      if (fingers.length >= 2) {
        const t1 = { x: fingers[0].clientX, y: fingers[0].clientY };
        const t2 = { x: fingers[1].clientX, y: fingers[1].clientY };
        const d = touchDistance(t1, t2);
        if (!touchPinch && d > 0) {
          touchPinch = buildPinchSession(t1, t2, d);
        } else if (touchPinch && d > 0) {
          if (e.cancelable) e.preventDefault();
          const nextZoom = computePinchZoom({
            startDistance: touchPinch.startDistance,
            currentDistance: d,
            startZoom: touchPinch.startZoom,
          });
          const focal = touchMidpoint(t1, t2);
          const vRect = viewport.getBoundingClientRect();
          const offsets = computeFocalZoomScrollOffsets(touchPinch.anchor, nextZoom, focal, vRect);
          applyZoomWithFocalOffsets(nextZoom, offsets, true);
        }
        return;
      }
    };

    const onTouchEnd = (e: TouchEvent) => {
      if (palmState.isPenDrawing || globalPalmRejectionState.isPenDrawing) {
        touchPinch = null;
        commitPinchZoomIfPending();
        return;
      }
      if (touchPinch) {
        if (fingerTouchesOf(e.touches).length < 2) {
          touchPinch = null;
          commitPinchZoomIfPending();
        }
        return;
      }
    };

    const onTouchCancel = () => {
      touchPinch = null;
      commitPinchZoomIfPending();
    };

    const onPointerDown = (e: PointerEvent) => {
      stopInertia();
      if (isStylusPointerType(e.pointerType)) {
        // 노트 용지(.page-canvas-surface) 바깥(회색 여백, 버튼 등)을 펜으로 터치할 때는 팜 리젝션/드로잉을 활성화하지 않고 바이패스
        if (!isPointerInsidePageCanvasSurface(e, pageRef.current, viewport)) {
          return;
        }
        palmState.isPenDrawing = true;
        palmState.lastPenTimestamp = Date.now();
        recordGlobalPenDown(palmState.lastPenTimestamp);
        activeTouchPointers.clear();
        pointerPinch = null;
        return;
      }
      // [가드] S-Pen·마우스는 뷰포트 이동/줌 추적 맵에 절대 등록하지 않으며, 타 패널 펜 필기 중에도 차단한다
      if (!isGesturePointerType(e.pointerType) || palmState.isPenDrawing || globalPalmRejectionState.isPenDrawing) return;
      activeTouchPointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      panVelocity = { x: 0, y: 0 };
      lastPanTime = e.timeStamp || performance.now();
      if (zoomMode && activeTouchPointers.size >= 2) {
        const [p1, p2] = [...activeTouchPointers.values()];
        const d0 = touchDistance(p1, p2);
        if (d0 > 0) {
          pointerPinch = buildPinchSession(p1, p2, d0);
        }
        return;
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      if (isStylusPointerType(e.pointerType)) {
        if (palmState.isPenDrawing) {
          palmState.lastPenTimestamp = Date.now();
          recordGlobalPenMove(palmState.lastPenTimestamp);
        }
        return;
      }
      if (!isGesturePointerType(e.pointerType) || palmState.isPenDrawing || globalPalmRejectionState.isPenDrawing) return;
      const prev = activeTouchPointers.get(e.pointerId);
      if (!prev) return;
      activeTouchPointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (activeTouchPointers.size >= 2) {
        if (!zoomMode) return;
        const [p1, p2] = [...activeTouchPointers.values()];
        const d = touchDistance(p1, p2);
        if (!pointerPinch && d > 0) {
          pointerPinch = buildPinchSession(p1, p2, d);
        } else if (pointerPinch && d > 0) {
          const nextZoom = computePinchZoom({
            startDistance: pointerPinch.startDistance,
            currentDistance: d,
            startZoom: pointerPinch.startZoom,
          });
          const focal = touchMidpoint(p1, p2);
          const vRect = viewport.getBoundingClientRect();
          const offsets = computeFocalZoomScrollOffsets(pointerPinch.anchor, nextZoom, focal, vRect);
          applyZoomWithFocalOffsets(nextZoom, offsets, true);
        }
        return;
      }
      if (pointerPinch) return;
      // 1손가락 패닝: 손가락 이동량만큼 뷰포트 스크롤 이동 + 관성용 속도 추적
      const next = computeSingleFingerPan(prev, { x: e.clientX, y: e.clientY }, {
        scrollTop: viewport.scrollTop,
        scrollLeft: viewport.scrollLeft,
      });
      viewport.scrollLeft = next.scrollLeft;
      viewport.scrollTop = next.scrollTop;
      const now = e.timeStamp || performance.now();
      panVelocity = updatePanVelocity(panVelocity, { x: e.clientX - prev.x, y: e.clientY - prev.y }, now - lastPanTime);
      lastPanTime = now;
    };

    const onPointerUp = (e: PointerEvent) => {
      if (isStylusPointerType(e.pointerType)) {
        palmState.isPenDrawing = false;
        palmState.lastPenTimestamp = 0;
        recordGlobalPenUp(Date.now());
        return;
      }
      if (!isGesturePointerType(e.pointerType)) return;
      if (!activeTouchPointers.delete(e.pointerId)) return;
      if (pointerPinch) {
        if (activeTouchPointers.size < 2) {
          pointerPinch = null;
          commitPinchZoomIfPending();
        }
        return;
      }
      // 손가락을 떼기 직전 100ms 이상 정지했다면 관성 없음
      if (activeTouchPointers.size === 0 && (e.timeStamp || performance.now()) - lastPanTime < 100) startInertia();
    };

    const onPointerCancel = (e: PointerEvent) => {
      if (isStylusPointerType(e.pointerType)) {
        palmState.isPenDrawing = false;
        palmState.lastPenTimestamp = 0;
        recordGlobalPenUp(Date.now());
      }
      activeTouchPointers.delete(e.pointerId);
      if (activeTouchPointers.size < 2) {
        pointerPinch = null;
        commitPinchZoomIfPending();
      }
    };

    const onWheel = (e: WheelEvent) => {
      if (
        palmState.isPenDrawing ||
        globalPalmRejectionState.isPenDrawing ||
        viewport.classList.contains('is-inking')
      ) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      stopInertia();
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      if (!zoomMode) return;
      const currentZoom = pendingPinchZoom ?? (session.ui.zoom || DEFAULT_NOTE_ZOOM);
      const delta = e.deltaY < 0 ? 0.1 : -0.1;
      const nextZoom = clampNoteZoom(currentZoom + delta);
      if (nextZoom === currentZoom) return;

      const vRect = viewport.getBoundingClientRect();
      const pRect = pageRef.current?.getBoundingClientRect();
      const focal = { x: e.clientX, y: e.clientY };
      const anchor = createFocalZoomAnchor(
        focal,
        currentZoom,
        {
          scrollTop: viewport.scrollTop,
          scrollLeft: viewport.scrollLeft,
          rect: vRect,
        },
        pRect,
      );
      const offsets = computeFocalZoomScrollOffsets(anchor, nextZoom, focal, vRect);
      applyZoomWithFocalOffsets(nextZoom, offsets, true);
      scheduleWheelZoomCommit();
    };

    if (zoomMode) {
      viewport.addEventListener('touchstart', onTouchStart, { passive: true });
      viewport.addEventListener('touchmove', onTouchMove, { passive: false });
      viewport.addEventListener('touchend', onTouchEnd);
      viewport.addEventListener('touchcancel', onTouchCancel);
    }
    viewport.addEventListener('pointerdown', onPointerDown);
    viewport.addEventListener('pointermove', onPointerMove);
    viewport.addEventListener('pointerup', onPointerUp);
    viewport.addEventListener('pointercancel', onPointerCancel);
    viewport.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      stopInertia();
      if (wheelZoomTimer) {
        window.clearTimeout(wheelZoomTimer);
        wheelZoomTimer = 0;
      }
      commitPinchZoomIfPending();
      if (zoomMode) {
        viewport.removeEventListener('touchstart', onTouchStart);
        viewport.removeEventListener('touchmove', onTouchMove);
        viewport.removeEventListener('touchend', onTouchEnd);
        viewport.removeEventListener('touchcancel', onTouchCancel);
      }
      viewport.removeEventListener('pointerdown', onPointerDown);
      viewport.removeEventListener('pointermove', onPointerMove);
      viewport.removeEventListener('pointerup', onPointerUp);
      viewport.removeEventListener('pointercancel', onPointerCancel);
      viewport.removeEventListener('wheel', onWheel);
    };
  }, [session, effectiveDocWidth, minHeight, zoomMode]);

  // 뷰포트 스크롤 시 현재 화면에 보이는 페이지를 실시간 감지하여 currentPageIndex 동기화 (내비게이션-스파이 비경합 분리)
  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;

    let scrollRaf = 0;
    let settleTimer: ReturnType<typeof setTimeout> | null = null;

    const sampleScroll = () => {
      cancelAnimationFrame(scrollRaf);
      scrollRaf = requestAnimationFrame(() => {
        const page = pageRef.current;
        if (!viewport || !page) return;

        const zoom = ui.zoom || 1;
        const layout = measuredLayout.count > 0 ? measuredLayout : getMeasuredPageLayout(page, zoom);
        const scrollTop = viewport.scrollTop / zoom;
        const viewportH = viewport.clientHeight / zoom;

        // 순수 상태 기계로 스크롤 샘플 처리
        session.navState = onScrollSample(session.navState, scrollTop, viewportH, layout);

        // 프로그램 스크롤 중이거나 초기 위치 복원 중이 아닐 때만 외부 currentPageIndex를 갱신
        if (!isRestoringRef.current && !session.navState.programmatic) {
          const visibleIdx = session.navState.visible;
          if (visibleIdx !== session.ui.currentPageIndex) {
            session.setCurrentPageIndex(visibleIdx);
          }
        }
      });

      // 150ms 디바운스로 settle 처리 및 마지막 열람 위치 영속 저장
      if (settleTimer) clearTimeout(settleTimer);
      settleTimer = setTimeout(() => {
        const page = pageRef.current;
        if (!viewport || !page || isRestoringRef.current) return;
        const zoom = ui.zoom || 1;
        const layout = measuredLayout.count > 0 ? measuredLayout : getMeasuredPageLayout(page, zoom);
        session.navState = onScrollSettled(
          session.navState,
          viewport.scrollTop / zoom,
          viewport.clientHeight / zoom,
          layout,
        );
        const settledIndex = getCurrentPageIndex(session.navState);
        if (settledIndex !== session.ui.currentPageIndex) {
          session.setCurrentPageIndex(settledIndex);
        }
        useTabs.getState().saveNoteViewPosition(session.id, {
          pageIndex: settledIndex,
          scrollTop: viewport.scrollTop,
          scrollLeft: viewport.scrollLeft,
          zoom,
        });
      }, 150);
    };

    const onScrollEnd = () => {
      if (settleTimer) clearTimeout(settleTimer);
      const page = pageRef.current;
      if (!viewport || !page || isRestoringRef.current) return;
      const zoom = ui.zoom || 1;
      const layout = measuredLayout.count > 0 ? measuredLayout : getMeasuredPageLayout(page, zoom);
      session.navState = onScrollSettled(
        session.navState,
        viewport.scrollTop / zoom,
        viewport.clientHeight / zoom,
        layout,
      );
      const settledIndex = getCurrentPageIndex(session.navState);
      if (settledIndex !== session.ui.currentPageIndex) {
        session.setCurrentPageIndex(settledIndex);
      }
      useTabs.getState().saveNoteViewPosition(session.id, {
        pageIndex: settledIndex,
        scrollTop: viewport.scrollTop,
        scrollLeft: viewport.scrollLeft,
        zoom,
      });
    };

    const flushPositionNow = () => {
      if (!viewport || isRestoringRef.current) return;
      if (restoredSessionRef.current !== session.id) return;
      useTabs.getState().saveNoteViewPosition(session.id, {
        pageIndex: session.ui.currentPageIndex,
        scrollTop: viewport.scrollTop,
        scrollLeft: viewport.scrollLeft,
        zoom: session.ui.zoom || DEFAULT_NOTE_ZOOM,
      });
    };

    // 프로그램 스크롤 중 사용자의 직접적인 조작(휠, 터치) 감지 시 즉시 settle
    const onUserIntent = () => {
      session.navState = onUserScrollIntent(session.navState);
    };

    viewport.addEventListener('scroll', sampleScroll, { passive: true });
    viewport.addEventListener('scrollend', onScrollEnd, { passive: true });
    viewport.addEventListener('wheel', onUserIntent, { passive: true });
    viewport.addEventListener('touchmove', onUserIntent, { passive: true });
    viewport.addEventListener('pointerdown', onUserIntent, { passive: true });
    window.addEventListener('pagehide', flushPositionNow);
    window.addEventListener('beforeunload', flushPositionNow);

    return () => {
      flushPositionNow();
      cancelAnimationFrame(scrollRaf);
      if (settleTimer) clearTimeout(settleTimer);
      viewport.removeEventListener('scroll', sampleScroll);
      viewport.removeEventListener('scrollend', onScrollEnd);
      viewport.removeEventListener('wheel', onUserIntent);
      viewport.removeEventListener('touchmove', onUserIntent);
      viewport.removeEventListener('pointerdown', onUserIntent);
      window.removeEventListener('pagehide', flushPositionNow);
      window.removeEventListener('beforeunload', flushPositionNow);
    };
  }, [session, measuredLayout, ui.zoom]);

  const zoom = ui.zoom || DEFAULT_NOTE_ZOOM;

  // [안정화 조치]: 불안정한 네이티브 오버레이 브릿지 비활성화 (순수 웹 고해상도 2계층 캔버스 단일 엔진 운영)
  useEffect(() => {
    // 네이티브 오버레이 터치 인터셉트 및 독자 렌더링을 비활성화하여
    // 좌표 불일치(상단바 이탈 등) 및 브릿지 레이스 컨디션(획 증발) 원천 차단
  }, []);

  return (
    <div className={active ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}>
      {ui.external === 'modified' && (
        <div className="flex items-center gap-3 border-b border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-900">
          <AlertTriangle size={16} />
          <span className="flex-1">이 파일이 다른 프로그램에서 변경되었습니다. 현재 편집 중인 내용과 다릅니다.</span>
          <button className="btn-ghost" onClick={() => void session.reloadFromDisk()}>
            <RefreshCw size={13} /> 디스크 내용으로 다시 불러오기
          </button>
          <button className="btn-ghost" onClick={() => session.keepMine()}>
            내 편집 내용 유지
          </button>
        </div>
      )}
      {ui.external === 'deleted' && (
        <div className="flex items-center gap-3 border-b border-red-200 bg-red-50 px-4 py-2 text-sm text-red-800">
          <Lock size={16} />
          <span className="flex-1">원본 파일이 외부에서 삭제되었습니다. 문서가 읽기 전용으로 전환되었습니다.</span>
        </div>
      )}
      <div className="relative min-h-0 flex-1">
        <div
          ref={(el) => {
            viewportRef.current = el;
            if (el) session.scrollEl = el;
          }}
          data-testid="note-viewport"
          data-zoom-mode={zoomMode ? 'true' : 'false'}
          className={`note-viewport absolute inset-0 overflow-auto ${zoomMode ? 'is-zoom-mode' : ''}`}
        >
          <div
            ref={sizerRef}
            data-testid="note-zoom-sizer"
            className="mx-auto"
            style={{
              width: Math.round(effectiveDocWidth * zoom),
              minHeight: Math.round(minHeight * zoom),
            }}
          >
            <div
              ref={(el) => {
                pageRef.current = el;
                if (el) session.pageEl = el;
              }}
              data-testid="note-page"
              data-doc-format={docFormat}
              data-paper-size={currentPage.size}
              data-zoom={zoom}
              className={`note-page page-canvas-surface relative ${docFormat === 'continuous' ? `page-style-${currentPage.style}` : 'note-page-paginated'} ${isPdfDoc ? 'note-page-pdf' : ''}`}
              style={{
                width: effectiveDocWidth,
                minHeight,
                fontFamily: activeFont.family,
                fontSize: `${fontSize}px`,
                ['--note-font-size' as string]: `${fontSize}px`,
                transform: zoom === 1 ? undefined : `scale(${zoom})`,
                transformOrigin: 'top left',
              }}
            >
              {/* 페이지 분리형(paginated)일 때 각 페이지 규격 시트 및 구분선 렌더링 (PDF 템플릿 문서는 자체 ink-template 시트를 사용하므로 제외) */}
              {docFormat === 'paginated' && !isPdfDoc && (
                <div className="pointer-events-none absolute inset-0 z-0 flex flex-col">
                  {pages.map((p, idx) => {
                    const d = getPageDimensions(p.size, p.orientation);
                    const isCurrent = idx === currentPageIndex;
                    return (
                      <div
                        key={p.id}
                        data-testid="note-page-sheet"
                        data-page-index={idx}
                        data-page-size={p.size}
                        data-page-style={p.style}
                        data-page-orientation={p.orientation}
                        onClick={() => session.setCurrentPageIndex(idx)}
                        style={{ height: d.height, width: d.width }}
                        className={`page-sheet page-canvas-surface pointer-events-auto relative mx-auto shrink-0 page-style-${p.style} ${
                          isCurrent ? 'ring-1 ring-indigo-300/70' : ''
                        } ${idx < pages.length - 1 ? 'border-b-8 border-slate-200/90' : ''}`}
                      >
                        <div className="pointer-events-none absolute right-3 top-2 flex items-center gap-1.5 rounded bg-slate-100/80 px-2 py-0.5 text-[10px] font-medium text-slate-500">
                          <span>
                            Page {idx + 1} / {pages.length}
                          </span>
                          <span>·</span>
                          <span>{p.size}</span>
                          <span>·</span>
                          <span>{PAGE_STYLE_LABELS[p.style]}</span>
                        </div>
                        <div className="pointer-events-auto absolute bottom-2 right-3 z-20 flex items-center gap-1.5 opacity-80 transition hover:opacity-100">
                          <button
                            type="button"
                            data-testid={`add-page-below-${idx}`}
                            className="flex items-center gap-1 rounded-md border border-indigo-200 bg-white/95 px-2 py-0.5 text-[11px] font-medium text-indigo-600 shadow-sm hover:bg-indigo-50"
                            onClick={(e) => {
                              e.stopPropagation();
                              const created = session.addPageBelow(idx);
                              toast.success(`페이지 ${idx + 1} 아래에 새 페이지(${created.size})를 추가했습니다.`);
                            }}
                            title="이 페이지 바로 밑에 동일 규격·스타일 페이지 추가"
                          >
                            <Plus size={11} /> 아래에 페이지 추가
                          </button>
                          {pages.length > 1 && (
                            <button
                              type="button"
                              data-testid={`delete-page-sheet-${idx}`}
                              className="flex items-center gap-1 rounded-md border border-rose-200 bg-white/95 px-2 py-0.5 text-[11px] font-medium text-rose-600 shadow-sm hover:bg-rose-50"
                              onClick={(e) => {
                                e.stopPropagation();
                                const pageNum = idx + 1;
                                const success = session.deletePage(idx);
                                if (success) {
                                  toast.success(`페이지 ${pageNum}을(를) 삭제했습니다.`);
                                }
                              }}
                              title="이 페이지 삭제"
                            >
                              <Trash2 size={11} /> 삭제
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
              <div
                ref={hostRef}
                className="relative z-10"
                style={{
                  fontFamily: activeFont.family,
                  fontSize: `${fontSize}px`,
                  ['--note-font-size' as string]: `${fontSize}px`,
                }}
              />
              <InkCanvas session={session} viewportRef={viewportRef} active={active} />
              <TextObjectLayer session={session} activeTool={settings.tool} />
              <OverlayLayer session={session} />
            </div>
          </div>
        </div>
      </div>
      {active && <SelectionMenu session={session} />}
      {active && <MarkdownAccessoryBar session={session} />}
      {active && hoverLink && <WikiPreview reference={hoverLink} onHoverChange={(h) => !h && setHoverLink(null)} />}
    </div>
  );
}
