import { useState, useSyncExternalStore } from 'react';
import { Bug, CheckCircle2, Loader2, Send } from 'lucide-react';
import { diagLogger, MAX_DIAG_LOGS } from '../../lib/diagnostics/diagLogger';
import {
  exportDiagLogsToGitHub,
  getIsDiagSubmitting,
  subscribeDiagSubmitting,
  TARGET_DIAG_REPOSITORY,
} from '../../lib/diagnostics/githubExporter';
import { toast } from '../../store/uiStore';

const subscribeEntries = (cb: () => void) => diagLogger.subscribe(cb);
const getEntriesSnapshot = () => diagLogger.getEntries();

export function DiagnosticsSettingsSection() {
  const entries = useSyncExternalStore(subscribeEntries, getEntriesSnapshot, getEntriesSnapshot);
  const submitting = useSyncExternalStore(
    subscribeDiagSubmitting,
    getIsDiagSubmitting,
    getIsDiagSubmitting,
  );

  const [lastResult, setLastResult] = useState<{ issueNumber?: number; issueUrl?: string; error?: string } | null>(null);

  const pendingCount = entries.filter((e) => !e.syncedToRemote).length;

  const handleExport = async () => {
    if (submitting) return;
    const res = await exportDiagLogsToGitHub();
    if (res.ok) {
      setLastResult({ issueNumber: res.issueNumber, issueUrl: res.issueUrl });
      toast.success(
        res.issueNumber
          ? `진단 리포트 ${res.exportedCount}건을 Issue #${res.issueNumber}에 등록했습니다.`
          : `진단 리포트 ${res.exportedCount}건을 GitHub Issue로 등록했습니다.`,
      );
    } else {
      setLastResult({ error: res.error });
      if (res.error) toast.error(res.error);
    }
  };

  const recentEntries = entries.slice(-3).reverse();

  return (
    <section data-testid="diagnostics-settings-section" className="rounded-xl border border-slate-200 bg-slate-50/70 p-2.5">
      <div className="mb-1.5 flex items-center justify-between">
        <h4 className="flex items-center gap-1.5 font-semibold text-slate-700">
          <Bug size={13} className="text-indigo-600" />
          <span>진단 로깅 &amp; 오류 제보</span>
        </h4>
        <span data-testid="diag-log-counts" className="rounded bg-white px-1.5 py-0.5 text-[10px] font-medium text-slate-500">
          대기 {pendingCount} / {entries.length} (최대 {MAX_DIAG_LOGS})
        </span>
      </div>

      <p className="mb-2 text-[10px] leading-relaxed text-slate-500">
        오류·필기·목록 지연 로그가 자동 기록되며, 좌표·본문·파일명·인증 토큰은 마스킹되어{' '}
        <span className="font-medium text-slate-700">{TARGET_DIAG_REPOSITORY}</span>로 바로 전송됩니다.
      </p>

      {recentEntries.length > 0 && (
        <ul className="mb-2 space-y-1 rounded border border-slate-200/80 bg-white p-1.5 text-[10px]">
          {recentEntries.map((item) => (
            <li key={item.id} className="flex items-center justify-between gap-1 text-slate-600">
              <span className="truncate">
                <span className={item.level === 'error' ? 'font-semibold text-red-600' : 'font-semibold text-amber-600'}>
                  [{item.level}]
                </span>{' '}
                {item.message}
              </span>
              <span className="shrink-0 text-[9px] text-slate-400">
                ×{item.count} {item.syncedToRemote ? '✓' : ''}
              </span>
            </li>
          ))}
        </ul>
      )}

      {lastResult?.issueUrl && (
        <div className="mb-2 flex items-center gap-1 rounded bg-emerald-50 px-2 py-1 text-[10px] text-emerald-700">
          <CheckCircle2 size={12} />
          <a href={lastResult.issueUrl} target="_blank" rel="noreferrer" className="underline">
            Issue #{lastResult.issueNumber ?? ''} 열기
          </a>
        </div>
      )}

      {lastResult?.error && (
        <div data-testid="diag-export-error" className="mb-2 rounded bg-red-50 px-2 py-1 text-[10px] text-red-600">
          {lastResult.error}
        </div>
      )}

      <div className="flex items-center gap-1.5">
        <button
          type="button"
          data-testid="diag-export-btn"
          disabled={submitting || pendingCount === 0}
          onClick={() => void handleExport()}
          className="btn-primary flex-1 justify-center py-1 text-[11px] disabled:opacity-50"
        >
          {submitting ? <Loader2 size={12} className="animate-spin" /> : <Send size={12} />}
          {submitting ? '전송 중...' : `개발자에게 진단 리포트 전송 (${pendingCount})`}
        </button>
        <button
          type="button"
          data-testid="diag-clear-logs-btn"
          disabled={entries.length === 0 || submitting}
          onClick={() => {
            diagLogger.clear();
            setLastResult(null);
          }}
          className="rounded border border-slate-200 bg-white px-2 py-1 text-[11px] text-slate-600 hover:bg-slate-100 disabled:opacity-40"
        >
          비우기
        </button>
      </div>
    </section>
  );
}
