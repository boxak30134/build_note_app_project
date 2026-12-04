import { useState, useSyncExternalStore } from 'react';
import { Bug, CheckCircle2, Eye, EyeOff, KeyRound, Loader2, Send, Trash2 } from 'lucide-react';
import { diagLogger, MAX_DIAG_LOGS } from '../../lib/diagnostics/diagLogger';
import {
  clearGitHubDiagConfig,
  exportDiagLogsToGitHub,
  getIsDiagSubmitting,
  isValidGitHubIdentifier,
  loadGitHubDiagConfig,
  saveGitHubDiagConfig,
  subscribeDiagSubmitting,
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

  const initialConfig = loadGitHubDiagConfig();
  const [owner, setOwner] = useState(initialConfig?.owner ?? '');
  const [repo, setRepo] = useState(initialConfig?.repo ?? '');
  const [pat, setPat] = useState(initialConfig?.pat ?? '');
  const [showPat, setShowPat] = useState(false);
  const [lastResult, setLastResult] = useState<{ issueNumber?: number; issueUrl?: string; error?: string } | null>(null);

  const pendingCount = entries.filter((e) => !e.syncedToRemote).length;
  const hasConfig =
    isValidGitHubIdentifier(owner) && isValidGitHubIdentifier(repo) && pat.trim().length > 0;

  const handleSaveConfig = () => {
    if (!isValidGitHubIdentifier(owner) || !isValidGitHubIdentifier(repo)) {
      toast.error('유효한 GitHub Owner와 Repository 이름을 입력해 주세요.');
      return;
    }
    if (!pat.trim()) {
      toast.error('Fine-grained PAT를 입력해 주세요.');
      return;
    }
    saveGitHubDiagConfig({ owner, repo, pat });
    toast.success('GitHub 진단 설정을 로컬 브라우저에 저장했습니다.');
  };

  const handleClearConfig = () => {
    clearGitHubDiagConfig();
    setOwner('');
    setRepo('');
    setPat('');
    toast.info('저장된 GitHub 진단 설정을 삭제했습니다.');
  };

  const handleExport = async () => {
    if (submitting) return;
    if (hasConfig) {
      saveGitHubDiagConfig({ owner, repo, pat });
    }
    const res = await exportDiagLogsToGitHub({
      config: { owner, repo, pat },
    });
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
      <div className="mb-2 flex items-center justify-between">
        <h4 className="flex items-center gap-1.5 font-semibold text-slate-700">
          <Bug size={13} className="text-indigo-600" />
          <span>진단 로깅 &amp; GitHub Issue (BYOK)</span>
        </h4>
        <span data-testid="diag-log-counts" className="rounded bg-white px-1.5 py-0.5 text-[10px] font-medium text-slate-500">
          대기 {pendingCount} / {entries.length} (최대 {MAX_DIAG_LOGS})
        </span>
      </div>

      <p className="mb-2 text-[10px] leading-relaxed text-slate-500">
        좌표·노트 본문·파일명·인증 토큰은 자동 마스킹되며, 설정(PAT)은 이 기기(localStorage)에만 저장됩니다.
      </p>

      <div className="space-y-1.5">
        <div className="grid grid-cols-2 gap-1.5">
          <input
            data-testid="diag-github-owner-input"
            type="text"
            placeholder="Owner (예: boxak30134)"
            value={owner}
            onChange={(e) => setOwner(e.target.value)}
            className="w-full rounded border border-slate-200 bg-white px-2 py-1 text-[11px] outline-none focus:border-indigo-400"
          />
          <input
            data-testid="diag-github-repo-input"
            type="text"
            placeholder="Repo (예: my-repo)"
            value={repo}
            onChange={(e) => setRepo(e.target.value)}
            className="w-full rounded border border-slate-200 bg-white px-2 py-1 text-[11px] outline-none focus:border-indigo-400"
          />
        </div>

        <div className="flex items-center gap-1">
          <div className="relative flex-1">
            <input
              data-testid="diag-github-pat-input"
              type={showPat ? 'text' : 'password'}
              placeholder="GitHub Fine-grained PAT (Issues write)"
              value={pat}
              onChange={(e) => setPat(e.target.value)}
              className="w-full rounded border border-slate-200 bg-white py-1 pl-2 pr-7 text-[11px] outline-none focus:border-indigo-400"
            />
            <button
              type="button"
              onClick={() => setShowPat((v) => !v)}
              className="absolute right-1.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
              aria-label={showPat ? 'PAT 숨기기' : 'PAT 표시'}
            >
              {showPat ? <EyeOff size={12} /> : <Eye size={12} />}
            </button>
          </div>
          <button
            type="button"
            data-testid="diag-save-config-btn"
            onClick={handleSaveConfig}
            className="rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
            title="로컬 브라우저에 저장"
          >
            <KeyRound size={12} />
          </button>
          <button
            type="button"
            data-testid="diag-clear-config-btn"
            onClick={handleClearConfig}
            className="rounded border border-slate-200 bg-white px-2 py-1 text-[11px] text-slate-500 hover:text-red-500"
            title="저장된 GitHub 설정 삭제"
          >
            <Trash2 size={12} />
          </button>
        </div>
      </div>

      {recentEntries.length > 0 && (
        <ul className="mt-2 space-y-1 rounded border border-slate-200/80 bg-white p-1.5 text-[10px]">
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
        <div className="mt-2 flex items-center gap-1 rounded bg-emerald-50 px-2 py-1 text-[10px] text-emerald-700">
          <CheckCircle2 size={12} />
          <a href={lastResult.issueUrl} target="_blank" rel="noreferrer" className="underline">
            Issue #{lastResult.issueNumber ?? ''} 열기
          </a>
        </div>
      )}

      {lastResult?.error && (
        <div data-testid="diag-export-error" className="mt-2 rounded bg-red-50 px-2 py-1 text-[10px] text-red-600">
          {lastResult.error}
        </div>
      )}

      <div className="mt-2 flex items-center gap-1.5">
        <button
          type="button"
          data-testid="diag-export-btn"
          disabled={submitting || pendingCount === 0 || !hasConfig}
          onClick={() => void handleExport()}
          className="btn-primary flex-1 justify-center py-1 text-[11px] disabled:opacity-50"
        >
          {submitting ? <Loader2 size={12} className="animate-spin" /> : <Send size={12} />}
          {submitting ? '전송 중...' : `Issue로 전송 (${pendingCount})`}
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
