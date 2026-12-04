import { diagLogger, maskSensitiveData, type DiagLogger } from './diagLogger';
import type { DiagLogEntry, ExportDiagResult } from './types';

export const DIAGNOSTICS_FEEDBACK_API = '/api/feedback';
export const TARGET_DIAG_REPOSITORY = 'boxak30134/build_note_app_project';

const MAX_ISSUE_BODY_CHARS = 45_000;

let isSubmitting = false;
const submittingListeners = new Set<() => void>();

function notifySubmitting(): void {
  for (const fn of submittingListeners) {
    try {
      fn();
    } catch {
      // 구독자 오류가 전송 잠금 상태를 깨지 않도록 격리
    }
  }
}

export function getIsDiagSubmitting(): boolean {
  return isSubmitting;
}

export function subscribeDiagSubmitting(listener: () => void): () => void {
  submittingListeners.add(listener);
  return () => {
    submittingListeners.delete(listener);
  };
}

function collectSafeEnvSummary(): {
  userAgent: string;
  resolution: string;
  viewport: string;
  pwaStandalone: boolean;
} {
  const userAgent = typeof navigator !== 'undefined' ? maskSensitiveData(navigator.userAgent) : 'unknown';
  const screenW = typeof window !== 'undefined' ? window.screen?.width ?? 0 : 0;
  const screenH = typeof window !== 'undefined' ? window.screen?.height ?? 0 : 0;
  const viewW = typeof window !== 'undefined' ? window.innerWidth ?? 0 : 0;
  const viewH = typeof window !== 'undefined' ? window.innerHeight ?? 0 : 0;
  const mediaStandalone =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(display-mode: standalone)').matches;
  const iosStandalone =
    typeof navigator !== 'undefined' && (navigator as { standalone?: boolean }).standalone === true;

  return {
    userAgent,
    resolution: `${screenW}x${screenH}`,
    viewport: `${viewW}x${viewH}`,
    pwaStandalone: Boolean(mediaStandalone || iosStandalone),
  };
}

function escapeFence(text: string): string {
  return maskSensitiveData(text).replace(/```/g, '` ` `');
}

export function buildDiagIssuePayload(entries: DiagLogEntry[]): {
  title: string;
  body: string;
  labels: string[];
} {
  const errorCount = entries.filter((e) => e.level === 'error').length;
  const totalOccurrences = entries.reduce((sum, e) => sum + e.count, 0);
  const topEntry = entries.find((e) => e.level === 'error') ?? entries[entries.length - 1];
  const rawSummary = topEntry ? maskSensitiveData(topEntry.message).replace(/\s+/g, ' ').trim() : 'Diagnostics Report';
  const shortSummary = rawSummary.length > 72 ? `${rawSummary.slice(0, 72)}…` : rawSummary;
  const title = `[Diag] ${shortSummary} (${entries.length}건 / 누적 ${totalOccurrences}회)`;

  const env = collectSafeEnvSummary();
  const lines: string[] = [
    '## EduInk Studio 자동 진단 리포트',
    '',
    `- **수집 항목**: ${entries.length}건 (오류 ${errorCount}건, 누적 발생 ${totalOccurrences}회)`,
    `- **User-Agent**: \`${env.userAgent}\``,
    `- **화면 / 뷰포트**: \`${env.resolution}\` / \`${env.viewport}\``,
    `- **PWA Standalone**: \`${env.pwaStandalone ? '예' : '아니오'}\``,
    '',
    '### 진단 로그 내역 (최신순)',
    '',
  ];

  const ordered = [...entries].reverse();
  for (const entry of ordered) {
    const firstIso = new Date(entry.firstSeenAt).toISOString();
    const lastIso = new Date(entry.lastSeenAt).toISOString();
    const msg = maskSensitiveData(entry.message).replace(/\r?\n/g, ' ');
    lines.push(
      `#### [${entry.level.toUpperCase()}] (${entry.category}) ×${entry.count} — ${msg}`,
    );
    lines.push(`- **기간**: \`${firstIso}\` ~ \`${lastIso}\``);
    if (entry.context && Object.keys(entry.context).length > 0) {
      lines.push(`- **메타데이터**: \`${maskSensitiveData(JSON.stringify(entry.context))}\``);
    }
    if (entry.stack) {
      lines.push('```text');
      lines.push(escapeFence(entry.stack));
      lines.push('```');
    }
    lines.push('');

    if (lines.join('\n').length > MAX_ISSUE_BODY_CHARS) {
      lines.push('*(GitHub Issue 길이 제한으로 이후 과거 로그가 생략되었습니다.)*');
      break;
    }
  }

  return {
    title,
    body: lines.join('\n').slice(0, MAX_ISSUE_BODY_CHARS),
    labels: errorCount > 0 ? ['bug', 'diagnostics'] : ['diagnostics'],
  };
}

export interface ExportDiagOptions {
  logger?: DiagLogger;
  fetchImpl?: typeof fetch;
}

/**
 * 피드백 보내기(`/api/feedback`)와 동일하게 서버의 GITHUB_FEEDBACK_TOKEN을 통해
 * 개발자 저장소(boxak30134/build_note_app_project)에 마스킹된 진단 Issue를 등록한다.
 */
export async function exportDiagLogsToGitHub(
  options?: ExportDiagOptions,
): Promise<ExportDiagResult> {
  if (isSubmitting) {
    return {
      ok: false,
      exportedCount: 0,
      error: '이미 진단 리포트를 전송 중입니다.',
    };
  }

  const logger = options?.logger ?? diagLogger;
  const pending = logger.getPendingEntries();
  if (pending.length === 0) {
    return {
      ok: false,
      exportedCount: 0,
      error: '전송할 미동기화 진단 로그가 없습니다.',
    };
  }

  const fetchFn = options?.fetchImpl ?? globalThis.fetch;
  if (typeof fetchFn !== 'function') {
    return {
      ok: false,
      exportedCount: 0,
      error: '현재 환경에서 네트워크 요청(fetch)을 사용할 수 없습니다.',
    };
  }

  isSubmitting = true;
  notifySubmitting();

  try {
    const payload = buildDiagIssuePayload(pending);

    const res = await fetchFn(DIAGNOSTICS_FEEDBACK_API, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        kind: 'diagnostics',
        title: payload.title,
        body: payload.body,
        labels: payload.labels,
      }),
    });

    const contentType = res.headers?.get?.('content-type') ?? '';
    const bodyData = contentType.includes('application/json') || typeof res.json === 'function'
      ? ((await res.json().catch(() => ({}))) as {
          error?: string;
          issueNumber?: number | null;
          issueUrl?: string | null;
        })
      : {};

    if (!res.ok) {
      const safeErr = bodyData?.error
        ? maskSensitiveData(bodyData.error)
        : `진단 리포트 전송에 실패했습니다. (HTTP ${res.status})`;
      return {
        ok: false,
        exportedCount: 0,
        error: safeErr,
      };
    }

    // 서버 Issue 등록 성공 시에만 해당 로그들의 syncedToRemote를 true로 업데이트
    logger.markSynced(pending.map((entry) => entry.id));

    return {
      ok: true,
      exportedCount: pending.length,
      issueNumber: typeof bodyData.issueNumber === 'number' ? bodyData.issueNumber : undefined,
      issueUrl: typeof bodyData.issueUrl === 'string' ? bodyData.issueUrl : undefined,
    };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : '네트워크 오류';
    return {
      ok: false,
      exportedCount: 0,
      error: `네트워크 오류로 전송하지 못했습니다: ${maskSensitiveData(rawMsg)}`,
    };
  } finally {
    isSubmitting = false;
    notifySubmitting();
  }
}
