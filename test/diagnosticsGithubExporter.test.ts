// @vitest-environment jsdom
import { createElement } from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, act } from '@testing-library/react';
import {
  createDiagLogger,
  DEDUP_WINDOW_MS,
  diagLogger,
  MAX_DIAG_LOGS,
  maskSensitiveData,
} from '../src/lib/diagnostics/diagLogger';
import {
  DIAGNOSTICS_FEEDBACK_API,
  exportDiagLogsToGitHub,
  TARGET_DIAG_REPOSITORY,
} from '../src/lib/diagnostics/githubExporter';
import feedbackHandler, { type VercelLikeResponse } from '../api/feedback';
import { DiagnosticsSettingsSection } from '../src/components/settings/DiagnosticsSettingsSection';
import {
  FILE_TREE_STALL_MS,
  PAGE_LIST_STALL_MS,
  PEN_FRAME_STALL_MS,
  THUMBNAIL_PDF_RENDER_STALL_MS,
  measureNextPaint,
  reportPerfStall,
} from '../src/lib/diagnostics/perfMonitor';
import {
  THUMBNAIL_STROKE_YIELD_BATCH,
  ThumbnailPipeline,
} from '../src/core/page/thumbnailPipeline';
import type { Stroke } from '../src/core/strokes/StrokeStore';

describe('EduInk Studio 진단 로거 & BYOK GitHub Issues 모듈', () => {
  beforeEach(() => {
    cleanup();
    localStorage.clear();
    diagLogger.clear();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    cleanup();
    localStorage.clear();
    diagLogger.clear();
    vi.unstubAllGlobals();
  });

  it('1. 링 버퍼 최대 300건 상한을 유지하고 초과 시 오래된 로그부터 제거한다', () => {
    const logger = createDiagLogger('test_diag_logs_ring');
    const baseTime = 1_700_000_000_000;

    for (let i = 0; i < MAX_DIAG_LOGS + 50; i += 1) {
      logger.warn('pdf', `Unique failure event #${i}`, undefined, baseTime + i * (DEDUP_WINDOW_MS + 10));
    }

    const entries = logger.getEntries();
    expect(entries).toHaveLength(MAX_DIAG_LOGS);
    expect(entries[0].message).toContain('Unique failure event #50');
    expect(entries[entries.length - 1].message).toContain(`Unique failure event #${MAX_DIAG_LOGS + 49}`);
  });

  it('2. 동일 오류가 60초 이내 발생하면 count를 병합하고, 60초 이후 또는 전송 완료 후에는 신규 로그로 기록한다', () => {
    const logger = createDiagLogger('test_diag_logs_dedup');
    const t0 = 1_700_000_000_000;

    const first = logger.captureError('pdf', new Error('PDF render timeout page 12'), undefined, t0);
    const second = logger.captureError('pdf', new Error('PDF render timeout page 14'), undefined, t0 + 30_000);

    expect(logger.getEntries()).toHaveLength(1);
    expect(second.id).toBe(first.id);
    expect(second.count).toBe(2);
    expect(second.lastSeenAt).toBe(t0 + 30_000);

    // 60초 초과 후 재발생 시 새 엔트리
    const third = logger.captureError('pdf', new Error('PDF render timeout page 15'), undefined, t0 + DEDUP_WINDOW_MS + 31_000);
    expect(logger.getEntries()).toHaveLength(2);
    expect(third.id).not.toBe(first.id);
    expect(third.count).toBe(1);

    // syncedToRemote === true 표시 후 즉시 재발생해도 기존 엔트리에 병합하지 않음
    logger.markSynced([third.id]);
    const fourth = logger.captureError('pdf', new Error('PDF render timeout page 16'), undefined, t0 + DEDUP_WINDOW_MS + 32_000);
    expect(logger.getEntries()).toHaveLength(3);
    expect(fourth.id).not.toBe(third.id);
    expect(fourth.syncedToRemote).toBe(false);
  });

  it('3. PAT, Google OAuth/Gemini 키, 파일명/경로, 필기 좌표 배열, 노트 본문 컨텍스트를 철저히 마스킹한다', () => {
    const logger = createDiagLogger('test_diag_logs_mask');
    const rawMsg = [
      'Failed uploading C:\\Users\\alice\\Documents\\기밀강의안.pdf',
      'with github_pat_11ABCDEF1234567890_secret and ghp_SuperSecretToken999',
      'and ya29.a0AfH6SM_drive_oauth_secret and AIzaSyDummyGeminiKey12345',
      'strokes={"points":[[12.5,34.2,0.5],[15.1,38.9,0.7]]}',
      'noteHandout=/Users/alice/vault/시험요약.md',
    ].join(' ');

    const entry = logger.captureError(
      'sync',
      new Error(rawMsg),
      {
        content: '사용자의 실제 노트 본문 텍스트',
        markdown: '# 민감한 본문',
        fileName: 'secret-doc.pdf',
        strokes: [[10, 20, 0.5]],
        pat: 'github_pat_secret_context',
        accessToken: 'ya29.secret',
        pageCount: 42,
        status: 500,
      },
      1_700_000_000_000,
    );

    expect(entry.message).not.toContain('github_pat_');
    expect(entry.message).not.toContain('ghp_SuperSecretToken999');
    expect(entry.message).not.toContain('ya29.a0AfH6SM');
    expect(entry.message).not.toContain('AIzaSyDummyGeminiKey12345');
    expect(entry.message).not.toContain('기밀강의안.pdf');
    expect(entry.message).not.toContain('시험요약.md');
    expect(entry.message).not.toContain('12.5,34.2');
    expect(entry.message).toContain('[REDACTED_TOKEN]');
    expect(entry.message).toContain('[REDACTED_PATH]');
    expect(entry.message).toContain('[REDACTED_COORDS]');

    expect(entry.context).toEqual({ pageCount: 42, status: 500 });
    expect(maskSensitiveData('Bearer ghp_abc123')).toBe('Bearer [REDACTED_TOKEN]');
  });

  it('4. api/feedback 핸들러가 kind=diagnostics 요청 시 GITHUB_FEEDBACK_TOKEN으로 boxak30134/build_note_app_project에 Issue를 생성한다', async () => {
    const prevToken = process.env.GITHUB_FEEDBACK_TOKEN;
    process.env.GITHUB_FEEDBACK_TOKEN = 'ghp_server_pat_test';
    try {
      const ghFetch = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            number: 105,
            html_url: 'https://github.com/boxak30134/build_note_app_project/issues/105',
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } },
        ),
      );
      vi.stubGlobal('fetch', ghFetch);

      const state: { statusCode: number; body: unknown } = { statusCode: 200, body: null };
      const res: VercelLikeResponse = {
        status(code) {
          state.statusCode = code;
          return res;
        },
        json(data) {
          state.body = data;
        },
      };

      await feedbackHandler(
        {
          method: 'POST',
          body: {
            kind: 'diagnostics',
            title: '[Diag] PDF stall (1건)',
            body: '## EduInk Studio 자동 진단 리포트\n- **수집 항목**: 1건',
            labels: ['bug', 'diagnostics', 'injected-bad-label'],
          },
        },
        res,
      );

      expect(state.statusCode).toBe(201);
      expect(state.body).toEqual({
        ok: true,
        issueNumber: 105,
        issueUrl: 'https://github.com/boxak30134/build_note_app_project/issues/105',
      });
      expect(ghFetch).toHaveBeenCalledTimes(1);
      const [ghUrl, ghInit] = ghFetch.mock.calls[0] as [string, RequestInit];
      expect(ghUrl).toBe('https://api.github.com/repos/boxak30134/build_note_app_project/issues');
      const ghHeaders = ghInit.headers as Record<string, string>;
      expect(ghHeaders.Authorization).toBe('Bearer ghp_server_pat_test');
      const ghPayload = JSON.parse(String(ghInit.body)) as { labels: string[] };
      expect(ghPayload.labels).toEqual(['diagnostics', 'bug']);
    } finally {
      if (prevToken === undefined) delete process.env.GITHUB_FEEDBACK_TOKEN;
      else process.env.GITHUB_FEEDBACK_TOKEN = prevToken;
    }
  });

  it('5. exportDiagLogsToGitHub가 /api/feedback으로 전송하고 성공 시에만 syncedToRemote를 true로 갱신한다', async () => {
    const logger = createDiagLogger('test_diag_logs_export');
    const e1 = logger.captureError('runtime', new Error('Sync failure E_NET'), { status: 503 }, 1_700_000_000_000);

    // 1차 시도: 서버 오류(500) -> syncedToRemote는 false 유지
    const failFetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 500,
      headers: { get: () => 'application/json' },
      json: async () => ({ error: '서버 오류' }),
    });
    const failRes = await exportDiagLogsToGitHub({ logger, fetchImpl: failFetch as unknown as typeof fetch });
    expect(failRes.ok).toBe(false);
    expect(logger.getPendingEntries()).toHaveLength(1);
    expect(logger.getEntries()[0].syncedToRemote).toBe(false);

    // 2차 시도: 성공(201) -> /api/feedback 페이로드 검증 및 syncedToRemote = true 전환
    const okFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 201,
      headers: { get: () => 'application/json' },
      json: async () => ({
        ok: true,
        issueNumber: 77,
        issueUrl: 'https://github.com/boxak30134/build_note_app_project/issues/77',
      }),
    });
    const okRes = await exportDiagLogsToGitHub({ logger, fetchImpl: okFetch as unknown as typeof fetch });
    expect(okRes).toEqual({
      ok: true,
      exportedCount: 1,
      issueNumber: 77,
      issueUrl: 'https://github.com/boxak30134/build_note_app_project/issues/77',
    });

    expect(okFetch).toHaveBeenCalledTimes(1);
    const [url, init] = okFetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(DIAGNOSTICS_FEEDBACK_API);
    expect(init.method).toBe('POST');

    const parsedBody = JSON.parse(String(init.body)) as {
      kind: string;
      title: string;
      body: string;
      labels: string[];
    };
    expect(parsedBody.kind).toBe('diagnostics');
    expect(parsedBody.title).toContain('[Diag]');
    expect(parsedBody.body).toContain('Sync failure E_NET');
    expect(parsedBody.labels).toEqual(['bug', 'diagnostics']);

    expect(logger.getEntries().find((x) => x.id === e1.id)?.syncedToRemote).toBe(true);
    expect(logger.getPendingEntries()).toHaveLength(0);

    // 3차 시도: 이미 syncedToRemote === true이므로 재전송 대상에서 제외되어 fetch 호출 없음
    const replayRes = await exportDiagLogsToGitHub({ logger, fetchImpl: okFetch as unknown as typeof fetch });
    expect(replayRes.ok).toBe(false);
    expect(replayRes.exportedCount).toBe(0);
    expect(okFetch).toHaveBeenCalledTimes(1);
  });

  it('6. isSubmitting 잠금으로 전송 중 중복 호출을 차단한다', async () => {
    const logger = createDiagLogger('test_diag_logs_lock');
    logger.captureError('render', new Error('Concurrent lock test'), undefined, 1_700_000_000_000);

    let resolveFetch!: (val: unknown) => void;
    const pendingPromise = new Promise((resolve) => {
      resolveFetch = resolve;
    });
    const slowFetch = vi.fn().mockReturnValue(pendingPromise);

    const p1 = exportDiagLogsToGitHub({ logger, fetchImpl: slowFetch as unknown as typeof fetch });
    const p2 = exportDiagLogsToGitHub({ logger, fetchImpl: slowFetch as unknown as typeof fetch });

    const r2 = await p2;
    expect(r2.ok).toBe(false);
    expect(r2.error).toContain('전송 중');
    expect(slowFetch).toHaveBeenCalledTimes(1);

    resolveFetch({
      ok: true,
      status: 201,
      headers: { get: () => 'application/json' },
      json: async () => ({
        ok: true,
        issueNumber: 88,
        issueUrl: 'https://github.com/boxak30134/build_note_app_project/issues/88',
      }),
    });

    const r1 = await p1;
    expect(r1.ok).toBe(true);
    expect(r1.issueNumber).toBe(88);
  });

  it('7. DiagnosticsSettingsSection UI는 PAT/저장소 입력 없이 1클릭으로 개발자 저장소에 Issue를 전송하고 대기 건수를 0으로 갱신한다', async () => {
    diagLogger.captureError('app', new Error('UI export test failure'));

    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 201,
      headers: { get: () => 'application/json' },
      json: async () => ({
        ok: true,
        issueNumber: 91,
        issueUrl: 'https://github.com/boxak30134/build_note_app_project/issues/91',
      }),
    });
    vi.stubGlobal('fetch', mockFetch);

    render(createElement(DiagnosticsSettingsSection));

    expect(screen.queryByTestId('diag-github-owner-input')).toBeNull();
    expect(screen.queryByTestId('diag-github-repo-input')).toBeNull();
    expect(screen.queryByTestId('diag-github-pat-input')).toBeNull();
    expect(screen.getByTestId('diagnostics-settings-section').textContent).toContain(TARGET_DIAG_REPOSITORY);
    expect(screen.getByTestId('diag-log-counts').textContent).toContain('대기 1 / 1');

    await act(async () => {
      fireEvent.click(screen.getByTestId('diag-export-btn'));
    });

    await waitFor(() => {
      expect(screen.getByTestId('diag-log-counts').textContent).toContain('대기 0 / 1');
    });
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(mockFetch.mock.calls[0][0]).toBe('/api/feedback');
    expect(screen.getByText(/Issue #91 열기/)).toBeTruthy();
  });

  it('8. 펜 드로잉·파일 구조·페이지 리스트 지연이 임계값 미만이면 무시하고, 초과 시 warn 로그 및 60초 중복 병합을 수행한다', () => {
    const logger = createDiagLogger('test_diag_perf_stall');

    // 임계값 미만 -> 기록 안 함
    const skipped = reportPerfStall('canvas', 'pen_frame_stall', 24, PEN_FRAME_STALL_MS, { pointCount: 18 }, logger);
    expect(skipped).toBeNull();
    expect(logger.getEntries()).toHaveLength(0);

    // 임계값 초과 -> warn 기록 및 60초 이내 동일 지연 병합
    const e1 = reportPerfStall('canvas', 'pen_frame_stall', 92, PEN_FRAME_STALL_MS, { pointCount: 45, pointerType: 'pen' }, logger);
    const e2 = reportPerfStall('canvas', 'pen_frame_stall', 110, PEN_FRAME_STALL_MS, { pointCount: 52, pointerType: 'pen' }, logger);
    expect(e1).not.toBeNull();
    expect(e2).not.toBeNull();
    expect(logger.getEntries()).toHaveLength(1);
    expect(logger.getEntries()[0].level).toBe('warn');
    expect(logger.getEntries()[0].category).toBe('canvas');
    expect(logger.getEntries()[0].count).toBe(2);
    expect(logger.getEntries()[0].context).toEqual({
      operation: 'pen_frame_stall',
      durationMs: 92,
      thresholdMs: PEN_FRAME_STALL_MS,
      pointCount: 45,
      pointerType: 'pen',
    });

    // 파일 구조 / 페이지 리스트 지연도 각각 별도 엔트리로 기록
    reportPerfStall('ui', 'file_tree_render_stall', 145, FILE_TREE_STALL_MS, { noteCount: 120, folderCount: 15, hasQuery: false }, logger);
    reportPerfStall('ui', 'page_list_scroll_stall', 160, PAGE_LIST_STALL_MS, { totalPages: 200 }, logger);
    expect(logger.getEntries()).toHaveLength(3);
  });

  it('9. measureNextPaint가 rAF 완료 시점의 지연 시간을 측정해 파일 구조·페이지 리스트 지연을 비차단으로 기록한다', () => {
    const logger = createDiagLogger('test_diag_raf_stall');
    let nowVal = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => nowVal);

    let rafCb: FrameRequestCallback | null = null;
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafCb = cb;
      return 1;
    });
    vi.stubGlobal('cancelAnimationFrame', vi.fn());

    measureNextPaint('ui', 'page_list_render_stall', PAGE_LIST_STALL_MS, { totalPages: 250 }, 1000, logger);
    expect(logger.getEntries()).toHaveLength(0);

    // 다음 페인트까지 180ms 소요 시뮬레이션
    nowVal = 1180;
    rafCb?.(1180);

    expect(logger.getEntries()).toHaveLength(1);
    expect(logger.getEntries()[0].message).toContain('page_list_render_stall took 180ms');
    expect(logger.getEntries()[0].context).toEqual({
      operation: 'page_list_render_stall',
      durationMs: 180,
      thresholdMs: PAGE_LIST_STALL_MS,
      totalPages: 250,
    });
  });

  it('10. PDF 썸네일 임계값(800ms) 및 다중 획(80획 단위) 양보·필기 중 일시정지/재개가 정상 동작한다', async () => {
    const logger = createDiagLogger('test_diag_pdf_thresh');

    // PDF 페이지 455ms는 THUMBNAIL_PDF_RENDER_STALL_MS(800ms) 미만이므로 정상 미기록
    expect(
      reportPerfStall('pdf', 'thumbnail_render_stall', 455, THUMBNAIL_PDF_RENDER_STALL_MS, { pageNumber: 1, hasPdf: true }, logger),
    ).toBeNull();
    // 850ms는 초과이므로 기록
    expect(
      reportPerfStall('pdf', 'thumbnail_render_stall', 850, THUMBNAIL_PDF_RENDER_STALL_MS, { pageNumber: 13, hasPdf: true }, logger),
    ).not.toBeNull();

    // ThumbnailPipeline 170획(80획 배치 2회 양보) 렌더 도중 paused 전환 시 조기 중단·재큐잉 검증
    const pipeline = new ThumbnailPipeline();
    const strokes: Stroke[] = Array.from({ length: THUMBNAIL_STROKE_YIELD_BATCH * 2 + 10 }, (_, idx) => ({
      id: `s-${idx}`,
      tool: 'pencil',
      color: '#000000',
      size: 2,
      points: [
        [10, 10 + idx, 0.5],
        [30, 12 + idx, 0.5],
      ],
    }));

    const mockCtx = {
      save: vi.fn(),
      restore: vi.fn(),
      scale: vi.fn(),
      setTransform: vi.fn(),
      clearRect: vi.fn(),
      fillRect: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      quadraticCurveTo: vi.fn(),
      arc: vi.fn(),
      closePath: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
      drawImage: vi.fn(),
      fillStyle: '#ffffff',
      strokeStyle: '#000000',
      lineWidth: 1,
      globalAlpha: 1,
    } as unknown as CanvasRenderingContext2D;

    const origCreate = document.createElement.bind(document);
    let drawCount = 0;
    vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
      if (tag === 'canvas') {
        const c = origCreate('canvas') as HTMLCanvasElement;
        c.getContext = (() => mockCtx) as unknown as typeof c.getContext;
        c.toBlob = ((cb: BlobCallback) => cb(new Blob(['webp'], { type: 'image/webp' }))) as unknown as typeof c.toBlob;
        return c;
      }
      return origCreate(tag);
    }) as typeof document.createElement);
    vi.stubGlobal('URL', {
      createObjectURL: () => 'blob:mock-thumb-url',
      revokeObjectURL: vi.fn(),
    });

    // 첫 번째 양보 타이밍에 S-Pen 필기 시작(setPaused(true)) 시뮬레이션
    mockCtx.fill = vi.fn(() => {
      drawCount += 1;
      if (drawCount === THUMBNAIL_STROKE_YIELD_BATCH) {
        pipeline.setPaused(true);
      }
    });

    pipeline.enqueueVisiblePages([
      {
        noteId: 'note-heavy',
        pageNumber: 1,
        getStrokesForPage: () => strokes,
      },
    ]);

    // 첫 배치 후 pause로 중단되어 아직 캐시가 완료되지 않고 큐에 재적재되어야 함
    await new Promise((r) => setTimeout(r, 30));
    expect(pipeline.getCachedUrl('note-heavy', 1)).toBeUndefined();
    expect(pipeline.getQueueLength()).toBe(1);

    // 필기 종료 후 재개(setPaused(false))하면 나머지 썸네일 렌더링 완료
    pipeline.setPaused(false);
    await waitFor(() => {
      expect(pipeline.getCachedUrl('note-heavy', 1)).toBe('blob:mock-thumb-url');
    });
  });
});
