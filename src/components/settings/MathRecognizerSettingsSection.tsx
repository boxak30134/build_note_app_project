import { useState } from 'react';
import { Sigma, Eye, EyeOff, Loader2, CheckCircle2, AlertCircle, PlugZap } from 'lucide-react';
import {
  loadMathEngineConfig,
  saveMathEngineConfig,
  testMyScriptConnection,
  type MathEngineConfig,
  type MathEngineType,
} from '../../lib/math/myscriptRecognizer';

/**
 * 앱 설정 패널 내 [수식 인식 엔진] BYOK 섹션.
 * - Application Key / HMAC Key 는 서버로 별도 보관하지 않고 브라우저 localStorage 에만 저장된다.
 */
export function MathRecognizerSettingsSection() {
  const [config, setConfig] = useState<MathEngineConfig>(() => loadMathEngineConfig());
  const [showHmac, setShowHmac] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testStatus, setTestStatus] = useState<{ kind: 'success' | 'error'; message: string } | null>(null);

  const updateConfig = (patch: Partial<MathEngineConfig>) => {
    const next: MathEngineConfig = { ...config, ...patch };
    setConfig(next);
    saveMathEngineConfig(next);
    setTestStatus(null);
  };

  const handleEngineChange = (engine: MathEngineType) => {
    updateConfig({ engine });
  };

  const handleTestConnection = async () => {
    setTesting(true);
    setTestStatus(null);
    try {
      const res = await testMyScriptConnection(config.appKey, config.hmacKey);
      setTestStatus({
        kind: 'success',
        message: `연결 성공! 반환 LaTeX: ${res.latex}`,
      });
    } catch (err) {
      setTestStatus({
        kind: 'error',
        message: (err as Error).message || 'MyScript 연결 테스트에 실패했습니다.',
      });
    } finally {
      setTesting(false);
    }
  };

  return (
    <section
      data-testid="math-recognizer-settings-section"
      className="rounded-xl border border-slate-200 bg-slate-50/70 p-2.5"
    >
      <div className="mb-2 flex items-center gap-1.5">
        <Sigma size={14} className="text-indigo-600" />
        <h4 className="font-semibold text-slate-700">수식 인식 엔진</h4>
      </div>

      <div className="space-y-1.5">
        <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-slate-200 bg-white px-2 py-1.5">
          <input
            type="radio"
            name="math-engine"
            data-testid="math-engine-myscript"
            checked={config.engine === 'myscript'}
            onChange={() => handleEngineChange('myscript')}
          />
          <div>
            <div className="font-medium text-slate-800">MyScript iink (고정밀 스트로크 인식)</div>
            <div className="text-[10px] text-slate-400">획 좌표·순서 기반 클라우드 배치 REST API</div>
          </div>
        </label>

        <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-slate-200 bg-white px-2 py-1.5">
          <input
            type="radio"
            name="math-engine"
            data-testid="math-engine-offline"
            checked={config.engine === 'offline'}
            onChange={() => handleEngineChange('offline')}
          />
          <div>
            <div className="font-medium text-slate-800">오프라인 경량 OCR</div>
            <div className="text-[10px] text-slate-400">무서버 온디바이스 수식 인식 (오프라인 폴백)</div>
          </div>
        </label>
      </div>

      <div className="mt-2.5 space-y-2 border-t border-slate-200/80 pt-2">
        <div>
          <label className="mb-0.5 block text-[11px] font-medium text-slate-600">
            MyScript Application Key
          </label>
          <input
            type="text"
            data-testid="myscript-app-key-input"
            value={config.appKey}
            onChange={(e) => updateConfig({ appKey: e.target.value })}
            placeholder="Application Key 입력"
            spellCheck={false}
            autoComplete="off"
            className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1 font-mono text-[11px] text-slate-800 outline-none focus:border-indigo-400"
          />
        </div>

        <div>
          <label className="mb-0.5 block text-[11px] font-medium text-slate-600">
            MyScript HMAC Key
          </label>
          <div className="flex items-center gap-1">
            <input
              type={showHmac ? 'text' : 'password'}
              data-testid="myscript-hmac-key-input"
              value={config.hmacKey}
              onChange={(e) => updateConfig({ hmacKey: e.target.value })}
              placeholder="HMAC Key 입력"
              spellCheck={false}
              autoComplete="off"
              className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-2 py-1 font-mono text-[11px] text-slate-800 outline-none focus:border-indigo-400"
            />
            <button
              type="button"
              onClick={() => setShowHmac((s) => !s)}
              className="rounded-lg border border-slate-200 bg-white p-1 text-slate-500 hover:text-slate-700"
              title={showHmac ? '숨기기' : '표시'}
            >
              {showHmac ? <EyeOff size={12} /> : <Eye size={12} />}
            </button>
          </div>
        </div>

        <div className="flex items-center justify-between gap-2">
          <span className="text-[10px] text-slate-400">브라우저 localStorage 에만 저장됨</span>
          <button
            type="button"
            data-testid="myscript-test-btn"
            disabled={testing || !config.appKey.trim() || !config.hmacKey.trim()}
            onClick={() => void handleTestConnection()}
            className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1 text-[11px] font-semibold text-white transition hover:bg-indigo-700 disabled:opacity-50"
          >
            {testing ? <Loader2 size={12} className="animate-spin" /> : <PlugZap size={12} />}
            <span>연결 테스트</span>
          </button>
        </div>

        {testStatus && (
          <div
            data-testid="myscript-test-result"
            className={`flex items-start gap-1.5 rounded-lg border p-2 text-[11px] ${
              testStatus.kind === 'success'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                : 'border-red-200 bg-red-50 text-red-700'
            }`}
          >
            {testStatus.kind === 'success' ? (
              <CheckCircle2 size={13} className="mt-0.5 shrink-0" />
            ) : (
              <AlertCircle size={13} className="mt-0.5 shrink-0" />
            )}
            <span className="break-all">{testStatus.message}</span>
          </div>
        )}
      </div>
    </section>
  );
}
