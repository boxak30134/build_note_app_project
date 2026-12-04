import type { DiagCategory, DiagLogEntry, DiagLogLevel, DiagPrimitive } from './types';

export const MAX_DIAG_LOGS = 300;
export const DEDUP_WINDOW_MS = 60_000;
export const DIAG_LOGS_STORAGE_KEY = 'eduink_diag_logs';

const MAX_MESSAGE_LEN = 500;
const MAX_STACK_LEN = 1200;
const MAX_CONTEXT_STR_LEN = 120;

const SENSITIVE_KEY_PATTERN =
  /^(content|markdown|plaintext|text|body|note|title|filename|filepath|path|strokes|points|coords|coordinates|token|pat|accesstoken|refreshtoken|apikey|secret|password|auth|authorization|componentstack|selection)$/i;

/**
 * 민감 정보(GitHub PAT, OAuth/Gemini 키, 파일명/경로, 필기 좌표 배열 등)를 마스킹한다.
 */
export function maskSensitiveData(raw: string): string {
  if (!raw) return '';
  let out = raw;

  // 1. 인증 토큰 / PAT / API 키 마스킹
  out = out.replace(/github_pat_[A-Za-z0-9_]+/g, '[REDACTED_TOKEN]');
  out = out.replace(/gh[pousr]_[A-Za-z0-9_]+/g, '[REDACTED_TOKEN]');
  out = out.replace(/ya29\.[A-Za-z0-9\-_]+/g, '[REDACTED_TOKEN]');
  out = out.replace(/AIza[0-9A-Za-z\-_]{10,}/g, '[REDACTED_TOKEN]');
  out = out.replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED_TOKEN]');
  out = out.replace(
    /([?&](?:token|key|access_token|refresh_token|pat|api_key)=)[^&\s#]+/gi,
    '$1[REDACTED_TOKEN]',
  );
  out = out.replace(
    /\b(token|pat|access_token|refresh_token|api_key|apikey|secret|authorization)\s*[:=]\s*(['"]?)[^\s,'"&;}\]]+\2/gi,
    '$1=[REDACTED_TOKEN]',
  );

  // 2. 필기 스트로크 좌표 / 대량 좌표 배열 마스킹
  out = out.replace(/"(points|strokes|coords|coordinates)"\s*:\s*\[[^\]]*\]/gi, '"$1":[REDACTED_COORDS]');
  out = out.replace(
    /\[\s*\[\s*-?\d+(?:\.\d+)?\s*,\s*-?\d+(?:\.\d+)?(?:\s*,\s*-?\d+(?:\.\d+)?)*\s*\](?:\s*,\s*\[\s*-?\d+(?:\.\d+)?\s*,\s*-?\d+(?:\.\d+)?(?:\s*,\s*-?\d+(?:\.\d+)?)*\s*\])+\s*\]/g,
    '[REDACTED_COORDS]',
  );
  out = out.replace(
    /\(\s*-?\d+(?:\.\d+)?\s*,\s*-?\d+(?:\.\d+)?\s*\)(?:\s*,?\s*\(\s*-?\d+(?:\.\d+)?\s*,\s*-?\d+(?:\.\d+)?\s*\)){2,}/g,
    '[REDACTED_COORDS]',
  );

  // 3. 로컬 파일 경로 및 문서 파일명 원문 마스킹 (JS/TS 번들 스택 파일명 제외)
  out = out.replace(/[A-Za-z]:\\[^\s"'`<>|*?]+/g, '[REDACTED_PATH]');
  out = out.replace(
    /(?:file:\/\/\/|\/Users\/|\/home\/|\/storage\/emulated\/\d+\/|\/var\/mobile\/)[^\s"'`<>)]+/g,
    '[REDACTED_PATH]',
  );
  out = out.replace(
    /(?:[A-Za-z0-9가-힣._-]+\/)+[A-Za-z0-9가-힣._-]+\.(?:md|markdown|pdf|sdocx|txt|png|jpe?g|webp)/gi,
    '[REDACTED_FILE]',
  );
  out = out.replace(
    /[A-Za-z0-9가-힣][A-Za-z0-9가-힣._-]*\.(?:md|markdown|pdf|sdocx)/gi,
    '[REDACTED_FILE]',
  );

  return out;
}

function truncate(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  return `${text.slice(0, maxLen)}…`;
}

export function sanitizeDiagContext(
  raw?: Record<string, unknown>,
): Record<string, DiagPrimitive> | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const clean: Record<string, DiagPrimitive> = {};
  let hasAny = false;

  for (const [k, v] of Object.entries(raw)) {
    const normalizedKey = k.trim();
    if (!normalizedKey || SENSITIVE_KEY_PATTERN.test(normalizedKey)) continue;
    if (typeof v === 'number' && Number.isFinite(v)) {
      clean[normalizedKey] = v;
      hasAny = true;
    } else if (typeof v === 'boolean') {
      clean[normalizedKey] = v;
      hasAny = true;
    } else if (typeof v === 'string') {
      clean[normalizedKey] = truncate(maskSensitiveData(v), MAX_CONTEXT_STR_LEN);
      hasAny = true;
    }
  }

  return hasAny ? clean : undefined;
}

function buildFingerprint(
  level: DiagLogLevel,
  category: DiagCategory,
  message: string,
  stack?: string,
): string {
  const normMsg = message.replace(/\d+/g, '#').trim();
  const topFrame =
    stack
      ?.split('\n')
      .map((l) => l.trim())
      .find((l) => l.startsWith('at '))
      ?.replace(/\d+/g, '#') ?? '';
  return `${level}|${category}|${normMsg}|${topFrame}`;
}

function extractErrorDetails(error: unknown): { message: string; stack?: string } {
  if (error instanceof Error) {
    return {
      message: error.message || error.name || 'Unknown Error',
      stack: error.stack,
    };
  }
  if (typeof error === 'string') {
    return { message: error };
  }
  if (error && typeof error === 'object') {
    const rec = error as { message?: unknown; stack?: unknown };
    return {
      message: typeof rec.message === 'string' ? rec.message : 'Unknown error object',
      stack: typeof rec.stack === 'string' ? rec.stack : undefined,
    };
  }
  return { message: String(error) };
}

function safeReadStorage(key: string): DiagLogEntry[] {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is DiagLogEntry =>
          Boolean(item) &&
          typeof item === 'object' &&
          typeof (item as DiagLogEntry).id === 'string' &&
          typeof (item as DiagLogEntry).message === 'string',
      )
      .slice(-MAX_DIAG_LOGS);
  } catch {
    return [];
  }
}

function safeWriteStorage(key: string, entries: DiagLogEntry[]): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(key, JSON.stringify(entries));
  } catch {
    // 스토리지 할당량 초과·시크릿 모드 등에서 앱/드로잉이 멈추지 않도록 무시
  }
}

export interface DiagLogOptions {
  error?: unknown;
  stack?: string;
  context?: Record<string, unknown>;
  now?: number;
}

export interface DiagLogger {
  log: (level: DiagLogLevel, category: DiagCategory, message: string, options?: DiagLogOptions) => DiagLogEntry;
  captureError: (category: DiagCategory, error: unknown, context?: Record<string, unknown>, now?: number) => DiagLogEntry;
  warn: (category: DiagCategory, message: string, context?: Record<string, unknown>, now?: number) => DiagLogEntry;
  info: (category: DiagCategory, message: string, context?: Record<string, unknown>, now?: number) => DiagLogEntry;
  getEntries: () => DiagLogEntry[];
  getPendingEntries: () => DiagLogEntry[];
  markSynced: (ids: string[]) => void;
  clear: () => void;
  flush: () => void;
  subscribe: (listener: () => void) => () => void;
}

export function createDiagLogger(storageKey = DIAG_LOGS_STORAGE_KEY): DiagLogger {
  let entries: DiagLogEntry[] = safeReadStorage(storageKey);
  const listeners = new Set<() => void>();
  let persistScheduled = false;
  let seq = 0;

  const notify = () => {
    for (const fn of listeners) {
      try {
        fn();
      } catch {
        // 리스너 예외가 로거 파이프라인을 중단하지 않도록 격리
      }
    }
  };

  const flush = () => {
    persistScheduled = false;
    safeWriteStorage(storageKey, entries);
  };

  const schedulePersist = () => {
    if (persistScheduled) return;
    persistScheduled = true;
    const run = () => {
      if (!persistScheduled) return;
      flush();
    };
    if (typeof queueMicrotask === 'function') {
      queueMicrotask(run);
    } else {
      setTimeout(run, 0);
    }
  };

  const log = (
    level: DiagLogLevel,
    category: DiagCategory,
    rawMessage: string,
    options?: DiagLogOptions,
  ): DiagLogEntry => {
    const now = options?.now ?? Date.now();
    const errInfo = options?.error !== undefined ? extractErrorDetails(options.error) : null;
    const rawMsg = rawMessage || errInfo?.message || 'Unknown diagnostic event';
    const rawStack = options?.stack ?? errInfo?.stack;

    const cleanMessage = truncate(maskSensitiveData(rawMsg), MAX_MESSAGE_LEN);
    const cleanStack = rawStack ? truncate(maskSensitiveData(rawStack), MAX_STACK_LEN) : undefined;
    const cleanContext = sanitizeDiagContext(options?.context);
    const fingerprint = buildFingerprint(level, category, cleanMessage, cleanStack);

    // 최근 60초 이내 동일 미전송 로그가 있으면 count만 증가시켜 병합 (이미 전송된 로그는 제외)
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      const existing = entries[i];
      if (
        existing.fingerprint === fingerprint &&
        !existing.syncedToRemote &&
        now - existing.lastSeenAt <= DEDUP_WINDOW_MS
      ) {
        const updated: DiagLogEntry = {
          ...existing,
          count: existing.count + 1,
          lastSeenAt: Math.max(existing.lastSeenAt, now),
        };
        entries = [...entries.slice(0, i), updated, ...entries.slice(i + 1)];
        schedulePersist();
        notify();
        return updated;
      }
    }

    seq += 1;
    const created: DiagLogEntry = {
      id: `diag-${now}-${seq}`,
      fingerprint,
      level,
      category,
      message: cleanMessage,
      stack: cleanStack,
      context: cleanContext,
      count: 1,
      firstSeenAt: now,
      lastSeenAt: now,
      syncedToRemote: false,
    };

    const next = [...entries, created];
    entries = next.length > MAX_DIAG_LOGS ? next.slice(next.length - MAX_DIAG_LOGS) : next;
    schedulePersist();
    notify();
    return created;
  };

  const captureError = (
    category: DiagCategory,
    error: unknown,
    context?: Record<string, unknown>,
    now?: number,
  ): DiagLogEntry => {
    const { message, stack } = extractErrorDetails(error);
    return log('error', category, message, { error, stack, context, now });
  };

  const warn = (
    category: DiagCategory,
    message: string,
    context?: Record<string, unknown>,
    now?: number,
  ): DiagLogEntry => log('warn', category, message, { context, now });

  const info = (
    category: DiagCategory,
    message: string,
    context?: Record<string, unknown>,
    now?: number,
  ): DiagLogEntry => log('info', category, message, { context, now });

  const getEntries = (): DiagLogEntry[] => entries;

  const getPendingEntries = (): DiagLogEntry[] => entries.filter((e) => !e.syncedToRemote);

  const markSynced = (ids: string[]): void => {
    if (ids.length === 0) return;
    const idSet = new Set(ids);
    let changed = false;
    entries = entries.map((entry) => {
      if (idSet.has(entry.id) && !entry.syncedToRemote) {
        changed = true;
        return { ...entry, syncedToRemote: true };
      }
      return entry;
    });
    if (changed) {
      schedulePersist();
      notify();
    }
  };

  const clear = (): void => {
    entries = [];
    flush();
    notify();
  };

  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  return {
    log,
    captureError,
    warn,
    info,
    getEntries,
    getPendingEntries,
    markSynced,
    clear,
    flush,
    subscribe,
  };
}

export const diagLogger = createDiagLogger();

let globalHooksInstalled = false;

/**
 * 전역 런타임 오류 및 미처리 Promise 거부를 Non-Blocking 진단 버퍼로 수집한다.
 */
export function installGlobalDiagHooks(logger: DiagLogger = diagLogger): void {
  if (globalHooksInstalled || typeof window === 'undefined') return;
  globalHooksInstalled = true;

  window.addEventListener('error', (event) => {
    const err = event.error ?? event.message ?? 'Unhandled window error';
    logger.captureError('runtime', err, {
      lineno: event.lineno,
      colno: event.colno,
    });
  });

  window.addEventListener('unhandledrejection', (event) => {
    logger.captureError('runtime', event.reason ?? 'Unhandled promise rejection');
  });

  window.addEventListener('pagehide', () => {
    logger.flush();
  });
}
