export type DiagLogLevel = 'error' | 'warn' | 'info';

export type DiagCategory = 'render' | 'runtime' | 'pdf' | 'sync' | 'storage' | 'ai' | 'canvas' | 'ui' | 'app';

export type DiagPrimitive = string | number | boolean;

export interface DiagLogEntry {
  id: string;
  fingerprint: string;
  level: DiagLogLevel;
  category: DiagCategory;
  message: string;
  stack?: string;
  context?: Record<string, DiagPrimitive>;
  count: number;
  firstSeenAt: number;
  lastSeenAt: number;
  syncedToRemote: boolean;
}

export interface GitHubDiagConfig {
  owner: string;
  repo: string;
  pat: string;
}

export interface ExportDiagResult {
  ok: boolean;
  exportedCount: number;
  issueNumber?: number;
  issueUrl?: string;
  error?: string;
}
