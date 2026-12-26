// src/lib/math/myscriptRecognizer.ts
// LLM/생성형 AI API 호출 없이 MyScript iink Cloud Batch REST API(HMAC-SHA512)로
// S-Pen 스트로크 좌표와 순서를 직접 분석해 LaTeX($...$ / $$...$$)로 변환한다.
// 키가 비어 있거나 오프라인일 때는 기존 오프라인 어댑터로 안전하게 폴백한다.

import {
  ensureLatexDelimiters,
  OnnxTransformersMathAdapter,
  type CommittedStroke,
  type MathRecognitionResult,
  type MathRecognizerAdapter,
  type ModelLoadProgress,
} from './offlineMathRecognizer';
import { serializeStrokesToMyScriptBatch } from './myscriptSerializer';

export const MYSCRIPT_BATCH_ENDPOINT = 'https://cloud.myscript.com/api/v4.0/iink/batch';
export const MATH_ENGINE_STORAGE_KEY = 'eduink-math-recognizer-config';

export type MathEngineType = 'myscript' | 'offline';

export interface MathEngineConfig {
  engine: MathEngineType;
  appKey: string;
  hmacKey: string;
}

export function readMyScriptEnvKeys(envOverride?: Record<string, string | undefined>): {
  appKey: string;
  hmacKey: string;
} {
  if (envOverride) {
    return {
      appKey: (envOverride.NEXT_PUBLIC_MYSCRIPT_APP_KEY || envOverride.VITE_MYSCRIPT_APP_KEY || '').trim(),
      hmacKey: (envOverride.NEXT_PUBLIC_MYSCRIPT_HMAC_KEY || envOverride.VITE_MYSCRIPT_HMAC_KEY || '').trim(),
    };
  }
  const viteEnv = (import.meta as unknown as { env?: Record<string, string | undefined> }).env;
  const procEnv = (globalThis as unknown as { process?: { env?: Record<string, string | undefined> } }).process?.env;
  return {
    appKey: (
      viteEnv?.NEXT_PUBLIC_MYSCRIPT_APP_KEY ||
      viteEnv?.VITE_MYSCRIPT_APP_KEY ||
      procEnv?.NEXT_PUBLIC_MYSCRIPT_APP_KEY ||
      procEnv?.VITE_MYSCRIPT_APP_KEY ||
      ''
    ).trim(),
    hmacKey: (
      viteEnv?.NEXT_PUBLIC_MYSCRIPT_HMAC_KEY ||
      viteEnv?.VITE_MYSCRIPT_HMAC_KEY ||
      procEnv?.NEXT_PUBLIC_MYSCRIPT_HMAC_KEY ||
      procEnv?.VITE_MYSCRIPT_HMAC_KEY ||
      ''
    ).trim(),
  };
}

/**
 * 브라우저 localStorage에서 BYOK 수식 인식 엔진 설정을 로드한다.
 */
export function loadMathEngineConfig(): MathEngineConfig {
  const envKeys = readMyScriptEnvKeys();
  const defaultEngine: MathEngineType = envKeys.appKey && envKeys.hmacKey ? 'myscript' : 'offline';

  try {
    if (typeof localStorage === 'undefined') {
      return { engine: defaultEngine, appKey: envKeys.appKey, hmacKey: envKeys.hmacKey };
    }
    const raw = localStorage.getItem(MATH_ENGINE_STORAGE_KEY);
    if (!raw) {
      return { engine: defaultEngine, appKey: envKeys.appKey, hmacKey: envKeys.hmacKey };
    }
    const parsed = JSON.parse(raw) as Partial<MathEngineConfig>;
    const engine: MathEngineType = parsed.engine === 'myscript' ? 'myscript' : 'offline';
    return {
      engine,
      appKey: typeof parsed.appKey === 'string' ? parsed.appKey.trim() : envKeys.appKey,
      hmacKey: typeof parsed.hmacKey === 'string' ? parsed.hmacKey.trim() : envKeys.hmacKey,
    };
  } catch {
    return { engine: defaultEngine, appKey: envKeys.appKey, hmacKey: envKeys.hmacKey };
  }
}

/**
 * 브라우저 localStorage에만 BYOK 수식 인식 엔진 설정을 저장한다.
 */
export function saveMathEngineConfig(config: MathEngineConfig): void {
  if (typeof localStorage === 'undefined') return;
  const sanitized: MathEngineConfig = {
    engine: config.engine === 'myscript' ? 'myscript' : 'offline',
    appKey: config.appKey.trim(),
    hmacKey: config.hmacKey.trim(),
  };
  localStorage.setItem(MATH_ENGINE_STORAGE_KEY, JSON.stringify(sanitized));
}

/**
 * Web Crypto API (`crypto.subtle`)를 사용해 외부 라이브러리 없이 MyScript HMAC-SHA512 서명을 생성한다.
 * - Secret Key: `applicationKey + hmacKey`
 * - Message: Raw JSON Request Body
 */
export async function computeMyScriptHmacSha512(
  applicationKey: string,
  hmacKey: string,
  rawBody: string,
): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('Web Crypto API(crypto.subtle)를 사용할 수 없는 환경입니다.');
  }

  const encoder = new TextEncoder();
  const keyBytes = encoder.encode(`${applicationKey}${hmacKey}`);
  const msgBytes = encoder.encode(rawBody);

  const cryptoKey = await subtle.importKey(
    'raw',
    keyBytes,
    { name: 'HMAC', hash: 'SHA-512' },
    false,
    ['sign'],
  );

  const signatureBuffer = await subtle.sign('HMAC', cryptoKey, msgBytes);
  const hashArray = Array.from(new Uint8Array(signatureBuffer));
  return hashArray.map((b) => b.toString(16).padStart(2, '0')).join('');
}

function extractLatexFromResponseText(rawText: string, contentType: string | null): string {
  const trimmed = rawText.trim();
  if (!trimmed) return '';

  if (contentType?.includes('application/json') || trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as {
        exports?: Record<string, string>;
        label?: string;
      };
      const exported = parsed.exports?.['application/x-latex'] ?? parsed.label ?? '';
      return exported.trim();
    } catch {
      return trimmed;
    }
  }

  return trimmed;
}

/** 테스트 연결 및 샘플 검증용 "1 + 1" 스트로크 */
export function createSampleMathStrokes(): CommittedStroke[] {
  return [
    {
      id: 'sample-1-left',
      tool: 'pencil',
      color: '#000000',
      size: 3,
      points: [
        [20, 10, 0.5],
        [20, 70, 0.5],
      ],
    },
    {
      id: 'sample-plus-v',
      tool: 'pencil',
      color: '#000000',
      size: 3,
      points: [
        [60, 20, 0.5],
        [60, 60, 0.5],
      ],
    },
    {
      id: 'sample-plus-h',
      tool: 'pencil',
      color: '#000000',
      size: 3,
      points: [
        [40, 40, 0.5],
        [80, 40, 0.5],
      ],
    },
    {
      id: 'sample-1-right',
      tool: 'pencil',
      color: '#000000',
      size: 3,
      points: [
        [100, 10, 0.5],
        [100, 70, 0.5],
      ],
    },
  ];
}

export interface MyScriptAdapterOptions {
  appKey: string;
  hmacKey: string;
  endpoint?: string;
  fallbackAdapter?: MathRecognizerAdapter;
  allowFallback?: boolean;
  fetchFn?: typeof fetch;
}

/**
 * MyScript iink Cloud Batch REST API 기반 고정밀 스트로크 수식 인식 어댑터.
 * - 키가 비어 있거나 오프라인/네트워크 오류 시(allowFallback=true) 기존 오프라인 어댑터로 안전 폴백한다.
 */
export class MyScriptCloudMathAdapter implements MathRecognizerAdapter {
  public readonly name = 'myscript-iink-cloud';
  private readonly appKey: string;
  private readonly hmacKey: string;
  private readonly endpoint: string;
  private readonly fallbackAdapter: MathRecognizerAdapter;
  private readonly allowFallback: boolean;
  private readonly fetchFn: typeof fetch;
  private progressState: ModelLoadProgress = {
    status: 'idle',
    progress: 0,
    message: 'MyScript iink 스트로크 엔진 대기 중',
  };
  private listeners = new Set<(state: ModelLoadProgress) => void>();

  constructor(opts: MyScriptAdapterOptions) {
    this.appKey = opts.appKey.trim();
    this.hmacKey = opts.hmacKey.trim();
    this.endpoint = opts.endpoint ?? MYSCRIPT_BATCH_ENDPOINT;
    this.fallbackAdapter = opts.fallbackAdapter ?? new OnnxTransformersMathAdapter();
    this.allowFallback = opts.allowFallback ?? true;
    this.fetchFn = opts.fetchFn ?? globalThis.fetch.bind(globalThis);
  }

  public getProgress(): ModelLoadProgress {
    return this.progressState;
  }

  public subscribeProgress(listener: (state: ModelLoadProgress) => void): () => void {
    this.listeners.add(listener);
    listener(this.progressState);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emitProgress(next: ModelLoadProgress) {
    this.progressState = next;
    for (const listener of this.listeners) {
      listener(next);
    }
  }

  private async fallbackToOffline(
    strokes: CommittedStroke[],
    reason: string,
  ): Promise<MathRecognitionResult> {
    if (!this.allowFallback) {
      throw new Error(reason);
    }
    this.emitProgress({
      status: 'fallback',
      progress: 100,
      message: `${reason} → 오프라인 어댑터로 폴백`,
    });
    return this.fallbackAdapter.recognizeFromStrokes(strokes);
  }

  public async recognizeFromStrokes(strokes: CommittedStroke[]): Promise<MathRecognitionResult> {
    if (strokes.length === 0) {
      return { latex: '', confidence: 0 };
    }

    if (!this.appKey || !this.hmacKey) {
      return this.fallbackToOffline(strokes, 'MyScript 키 미설정');
    }

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return this.fallbackToOffline(strokes, '오프라인 상태');
    }

    this.emitProgress({
      status: 'loading',
      progress: 35,
      message: 'MyScript iink Cloud 수식 인식 중...',
    });

    try {
      const payload = serializeStrokesToMyScriptBatch(strokes);
      const rawBody = JSON.stringify(payload);
      const hmac = await computeMyScriptHmacSha512(this.appKey, this.hmacKey, rawBody);

      const response = await this.fetchFn(this.endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/x-latex',
          applicationKey: this.appKey,
          hmac,
        },
        body: rawBody,
      });

      if (!response.ok) {
        const errText = await response.text().catch(() => '');
        return await this.fallbackToOffline(
          strokes,
          `MyScript API 오류 (${response.status}${errText ? `: ${errText.slice(0, 120)}` : ''})`,
        );
      }

      const rawText = await response.text();
      const rawLatex = extractLatexFromResponseText(rawText, response.headers.get('content-type'));
      if (!rawLatex) {
        return await this.fallbackToOffline(strokes, 'MyScript 빈 응답');
      }

      this.emitProgress({
        status: 'ready',
        progress: 100,
        message: 'MyScript iink 수식 변환 완료',
      });

      const isBlock = rawLatex.includes('\\frac') || rawLatex.includes('\\int') || rawLatex.includes('\\sum');
      return {
        latex: ensureLatexDelimiters(rawLatex, isBlock),
        confidence: 0.96,
      };
    } catch (err) {
      if (!this.allowFallback) {
        throw err instanceof Error ? err : new Error(String(err));
      }
      return this.fallbackToOffline(strokes, `네트워크 오류 (${(err as Error).message})`);
    }
  }

  public async recognizeFromImage(imageBlob: Blob): Promise<MathRecognitionResult> {
    return this.fallbackAdapter.recognizeFromImage(imageBlob);
  }
}

/**
 * BYOK 설정(localStorage) 또는 환경변수에 따라 활성 수식 인식 어댑터를 반환한다.
 */
export function getActiveMathRecognizer(): MathRecognizerAdapter {
  const cfg = loadMathEngineConfig();
  if (cfg.engine === 'myscript' && cfg.appKey && cfg.hmacKey) {
    return new MyScriptCloudMathAdapter({
      appKey: cfg.appKey,
      hmacKey: cfg.hmacKey,
      fallbackAdapter: new OnnxTransformersMathAdapter(),
      allowFallback: true,
    });
  }
  return new OnnxTransformersMathAdapter();
}

/**
 * MyScript 연결 테스트: 샘플 획(1 + 1)을 전송해 실제 LaTeX 반환 여부를 검증한다.
 */
export async function testMyScriptConnection(
  appKey: string,
  hmacKey: string,
  fetchFn?: typeof fetch,
): Promise<MathRecognitionResult> {
  const adapter = new MyScriptCloudMathAdapter({
    appKey,
    hmacKey,
    allowFallback: false,
    fetchFn,
  });
  return adapter.recognizeFromStrokes(createSampleMathStrokes());
}
