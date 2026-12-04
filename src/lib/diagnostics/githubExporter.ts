import { diagLogger, maskSensitiveData, type DiagLogger } from './diagLogger';
import type { DiagLogEntry, ExportDiagResult, GitHubDiagConfig } from './types';

export const GITHUB_DIAG_CONFIG_KEY = 'eduink_github_diag_config';

const GITHUB_IDENTIFIER_RE = /^[A-Za-z0-9._-]+$/;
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

export function isValidGitHubIdentifier(value: string): boolean {
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= 100 && GITHUB_IDENTIFIER_RE.test(trimmed);
}

export function loadGitHubDiagConfig(): GitHubDiagConfig | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(GITHUB_DIAG_CONFIG_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<GitHubDiagConfig> | null;
    if (!parsed || typeof parsed !== 'object') return null;
    return {
      owner: typeof parsed.owner === 'string' ? parsed.owner.trim() : '',
      repo: typeof parsed.repo === 'string' ? parsed.repo.trim() : '',
      pat: typeof parsed.pat === 'string' ? parsed.pat.trim() : '',
    };
  } catch {
    return null;
  }
}

export function saveGitHubDiagConfig(config: GitHubDiagConfig): GitHubDiagConfig {
  const normalized: GitHubDiagConfig = {
    owner: config.owner.trim(),
    repo: config.repo.trim(),
    pat: config.pat.trim(),
  };
  if (typeof localStorage !== 'undefined') {
    localStorage.setItem(GITHUB_DIAG_CONFIG_KEY, JSON.stringify(normalized));
  }
  return normalized;
}

export function clearGitHubDiagConfig(): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(GITHUB_DIAG_CONFIG_KEY);
    }
  } catch {
    // 무시
  }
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

function formatGitHubError(status: number, apiMsg?: string): string {
  const safeMsg = apiMsg ? maskSensitiveData(apiMsg) : '';
  if (status === 401) {
    return 'GitHub 인증에 실패했습니다(401). Fine-grained PAT가 유효한지 확인하세요.';
  }
  if (status === 403) {
    return 'GitHub 권한이 부족하거나 요청 한도를 초과했습니다(403). PAT의 Issues (Read and write) 권한을 확인하세요.';
  }
  if (status === 404) {
    return '대상 GitHub 저장소(owner/repo)를 찾을 수 없거나 접근 권한이 없습니다(404).';
  }
  return safeMsg
    ? `GitHub Issue 등록 실패 (HTTP ${status}): ${safeMsg}`
    : `GitHub Issue 등록에 실패했습니다 (HTTP ${status}).`;
}

export interface ExportDiagOptions {
  config?: GitHubDiagConfig | null;
  logger?: DiagLogger;
  fetchImpl?: typeof fetch;
}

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

  const config = options?.config ?? loadGitHubDiagConfig();
  const owner = config?.owner?.trim() ?? '';
  const repo = config?.repo?.trim() ?? '';
  const pat = config?.pat?.trim() ?? '';

  if (!owner || !repo || !pat) {
    return {
      ok: false,
      exportedCount: 0,
      error: 'GitHub Owner, Repository, Fine-grained PAT를 모두 설정해 주세요.',
    };
  }

  if (!isValidGitHubIdentifier(owner) || !isValidGitHubIdentifier(repo)) {
    return {
      ok: false,
      exportedCount: 0,
      error: '유효하지 않은 GitHub Owner 또는 Repository 형식입니다.',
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
    const endpoint = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues`;
    const payload = buildDiagIssuePayload(pending);

    const res = await fetchFn(endpoint, {
      method: 'POST',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${pat}`,
        'X-GitHub-Api-Version': '2022-11-28',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });

    const bodyData = (await res.json().catch(() => ({}))) as {
      number?: number;
      html_url?: string;
      message?: string;
    };

    if (!res.ok) {
      return {
        ok: false,
        exportedCount: 0,
        error: formatGitHubError(res.status, bodyData?.message),
      };
    }

    // API 호출 성공 시에만 해당 로그들의 syncedToRemote를 true로 업데이트
    logger.markSynced(pending.map((entry) => entry.id));

    return {
      ok: true,
      exportedCount: pending.length,
      issueNumber: typeof bodyData.number === 'number' ? bodyData.number : undefined,
      issueUrl: typeof bodyData.html_url === 'string' ? bodyData.html_url : undefined,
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
