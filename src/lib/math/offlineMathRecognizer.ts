// src/lib/math/offlineMathRecognizer.ts
// 생성형 AI API(Gemini 등) 및 LLM 서버 호출 없이 100% 기기 내부(Client-side / On-device)에서
// CommittedStroke[] 또는 이미지 Blob을 LaTeX($...$ / $$...$$)로 변환하는 오프라인 수식 인식 어댑터 모듈.

import type { AABB } from '../../core/geometry/geometry';
import { strokeBounds, type Stroke } from '../../core/strokes/StrokeStore';
import { recognizeHandwriting, type Stroke as GeoStroke } from '../../core/math/handwritingRecognizer';

/** EduInk Studio 기존 CommittedStroke 데이터 구조 호환 별칭 */
export type CommittedStroke = Stroke;

export interface MathRecognitionResult {
  latex: string;
  confidence: number;
}

export type ModelLoadStatus = 'idle' | 'loading' | 'ready' | 'fallback' | 'error';

export interface ModelLoadProgress {
  status: ModelLoadStatus;
  /** 0 ~ 100 */
  progress: number;
  message: string;
}

export interface RasterizedStrokeImage {
  blob: Blob;
  dataUrl: string;
  bbox: AABB;
  width: number;
  height: number;
}

export interface MathRecognizerAdapter {
  readonly name: string;
  recognizeFromStrokes(strokes: CommittedStroke[]): Promise<MathRecognitionResult>;
  recognizeFromImage(imageBlob: Blob): Promise<MathRecognitionResult>;
  getProgress?(): ModelLoadProgress;
  subscribeProgress?(listener: (state: ModelLoadProgress) => void): () => void;
}

const DEFAULT_RASTER_PADDING = 24;
const HIGH_RES_SCALE = 2;

/**
 * 선택된 스트로크들의 전체 Bounding Box를 계산한다.
 */
export function computeStrokesBoundingBox(strokes: CommittedStroke[]): AABB | null {
  if (strokes.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const s of strokes) {
    if (!s.points || s.points.length === 0) continue;
    const b = strokeBounds(s);
    if (b.minX < minX) minX = b.minX;
    if (b.minY < minY) minY = b.minY;
    if (b.maxX > maxX) maxX = b.maxX;
    if (b.maxY > maxY) maxY = b.maxY;
  }

  if (!Number.isFinite(minX)) return null;
  return { minX, minY, maxX, maxY };
}

/**
 * LaTeX 문자열을 반드시 `$ ... $` 또는 `$$ ... $$` 형식으로 정규화한다.
 */
export function ensureLatexDelimiters(rawLatex: string, displayMode = false): string {
  const trimmed = rawLatex.trim();
  if (!trimmed) return '';
  if (
    (trimmed.startsWith('$$') && trimmed.endsWith('$$')) ||
    (trimmed.startsWith('$') && trimmed.endsWith('$'))
  ) {
    return trimmed;
  }
  return displayMode ? `$$ ${trimmed} $$` : `$ ${trimmed} $`;
}

/**
 * 선택된 스트로크 영역만 오프스크린 캔버스에 고해상도(흰 배경 + 검은 잉크, 패딩 24px)로 래스터화한다.
 */
export async function rasterizeStrokesToImage(
  strokes: CommittedStroke[],
  padding = DEFAULT_RASTER_PADDING,
  scale = HIGH_RES_SCALE,
): Promise<RasterizedStrokeImage> {
  const bbox = computeStrokesBoundingBox(strokes);
  if (!bbox) {
    throw new Error('래스터화할 스트로크가 없습니다.');
  }

  const logicalW = Math.max(16, Math.ceil(bbox.maxX - bbox.minX + padding * 2));
  const logicalH = Math.max(16, Math.ceil(bbox.maxY - bbox.minY + padding * 2));
  const pixelW = logicalW * scale;
  const pixelH = logicalH * scale;

  const canvas = document.createElement('canvas');
  canvas.width = pixelW;
  canvas.height = pixelH;

  const ctx = canvas.getContext('2d');
  let dataUrl = '';

  if (ctx) {
    ctx.save();
    ctx.scale(scale, scale);

    // 1. 순백색(#FFFFFF) 배경 채움
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, logicalW, logicalH);

    // 2. 검은색(#000000) 고대비 잉크 렌더링
    ctx.strokeStyle = '#000000';
    ctx.fillStyle = '#000000';
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const offsetX = padding - bbox.minX;
    const offsetY = padding - bbox.minY;

    for (const stroke of strokes) {
      if (!stroke.points || stroke.points.length === 0) continue;
      ctx.lineWidth = Math.max(2, stroke.size || 3);
      ctx.beginPath();
      const [x0, y0] = stroke.points[0];
      ctx.moveTo(x0 + offsetX, y0 + offsetY);

      if (stroke.points.length === 1) {
        ctx.lineTo(x0 + offsetX + 0.1, y0 + offsetY + 0.1);
      } else {
        for (let i = 1; i < stroke.points.length; i++) {
          const [px, py] = stroke.points[i];
          ctx.lineTo(px + offsetX, py + offsetY);
        }
      }
      ctx.stroke();
    }
    ctx.restore();

    if (typeof canvas.toDataURL === 'function') {
      dataUrl = canvas.toDataURL('image/png');
    }
  }

  const blob = await new Promise<Blob>((resolve) => {
    if (!ctx || typeof canvas.toBlob !== 'function') {
      resolve(new Blob([], { type: 'image/png' }));
      return;
    }
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(new Blob([], { type: 'image/png' }));
      }
    }, 150);
    canvas.toBlob(
      (b) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(b ?? new Blob([], { type: 'image/png' }));
        }
      },
      'image/png',
    );
  });

  return { blob, dataUrl, bbox, width: pixelW, height: pixelH };
}

type TransformersPipelineFn = (
  image: Blob | string,
  options?: Record<string, unknown>,
) => Promise<Array<{ generated_text?: string }> | { generated_text?: string }>;

/**
 * 1순위 기본 어댑터:
 * - 브라우저 내 `@huggingface/transformers` 또는 `onnxruntime-web` 기반 경량 OCR(Texify/TrOCR)을 Lazy Load 시도
 * - 모델 로딩 진행률 상태 제공
 * - 오프라인 미캐시/패키지 미설치 환경에서는 내장 기하학($P + 2D 레이아웃) 오프라인 인식기로 자동 폴백
 */
export class OnnxTransformersMathAdapter implements MathRecognizerAdapter {
  public readonly name = 'onnx-transformers-offline';
  private progressState: ModelLoadProgress = {
    status: 'idle',
    progress: 0,
    message: '오프라인 수식 인식 엔진 대기 중',
  };
  private listeners = new Set<(state: ModelLoadProgress) => void>();
  private cachedPipeline: TransformersPipelineFn | null = null;
  private modelId: string;

  constructor(modelId = 'Xenova/texify') {
    this.modelId = modelId;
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

  /**
   * `@huggingface/transformers` (및 `onnxruntime-web`) Lazy Load 시도.
   * 번들에 포함되지 않았거나 오프라인 미캐시 시 null 반환 후 기하학 폴백 사용.
   */
  private async ensureOnnxPipeline(): Promise<TransformersPipelineFn | null> {
    if (this.cachedPipeline) return this.cachedPipeline;

    this.emitProgress({
      status: 'loading',
      progress: 10,
      message: `경량 ONNX OCR 모델(${this.modelId}) 확인 중...`,
    });

    try {
      const transformersPkg = '@huggingface/transformers';
      const mod = (await import(/* @vite-ignore */ transformersPkg)) as {
        pipeline?: (
          task: string,
          model: string,
          opts?: { progress_callback?: (info: { progress?: number; status?: string }) => void },
        ) => Promise<TransformersPipelineFn>;
      };

      if (typeof mod?.pipeline === 'function') {
        const pipe = await mod.pipeline('image-to-text', this.modelId, {
          progress_callback: (info) => {
            const pct = typeof info.progress === 'number' ? Math.round(info.progress) : 50;
            this.emitProgress({
              status: 'loading',
              progress: Math.max(10, Math.min(99, pct)),
              message: `ONNX 수식 모델 로딩 중 (${Math.max(10, Math.min(99, pct))}%)...`,
            });
          },
        });
        this.cachedPipeline = pipe;
        this.emitProgress({
          status: 'ready',
          progress: 100,
          message: 'ONNX 오프라인 수식 모델 준비 완료',
        });
        return pipe;
      }
    } catch {
      // @huggingface/transformers 미설치 또는 오프라인 미캐시 시 조용히 내장 엔진으로 폴백
    }

    try {
      const ortPkg = 'onnxruntime-web';
      await import(/* @vite-ignore */ ortPkg);
    } catch {
      // onnxruntime-web 미설치 시 무시
    }

    this.emitProgress({
      status: 'fallback',
      progress: 100,
      message: '내장 기하학(2D 레이아웃) 오프라인 수식 엔진 사용 중',
    });
    return null;
  }

  public async recognizeFromImage(imageBlob: Blob): Promise<MathRecognitionResult> {
    const pipe = await this.ensureOnnxPipeline();
    if (!pipe) {
      throw new Error('ONNX OCR 모델이 캐시되지 않아 이미지 단독 인식을 수행할 수 없습니다. 스트로크 인식을 사용하세요.');
    }

    const url = typeof URL.createObjectURL === 'function' ? URL.createObjectURL(imageBlob) : '';
    try {
      const output = await pipe(url || imageBlob);
      const item = Array.isArray(output) ? output[0] : output;
      const rawLatex = (item?.generated_text ?? '').trim();
      return {
        latex: ensureLatexDelimiters(rawLatex || '\\square'),
        confidence: rawLatex ? 0.9 : 0.2,
      };
    } finally {
      if (url && typeof URL.revokeObjectURL === 'function') {
        URL.revokeObjectURL(url);
      }
    }
  }

  public async recognizeFromStrokes(strokes: CommittedStroke[]): Promise<MathRecognitionResult> {
    if (strokes.length === 0) {
      return { latex: '', confidence: 0 };
    }

    // 1. 선택 스트로크 고해상도 래스터화 (흰 배경 + 검은 잉크 + 24px 패딩)
    const raster = await rasterizeStrokesToImage(strokes, DEFAULT_RASTER_PADDING, HIGH_RES_SCALE);

    // 2. ONNX / Transformers 파이프라인 사용 가능 시 이미지 OCR 실행
    const pipe = await this.ensureOnnxPipeline();
    if (pipe) {
      try {
        const res = await this.recognizeFromImage(raster.blob);
        if (res.latex && res.latex !== '$ \\square $') {
          return res;
        }
      } catch {
        // 추론 실패 시 내장 스트로크 인식기로 안전 폴백
      }
    }

    // 3. 100% 오프라인 내장 기하학($P + 2D 공간 수식 레이아웃) 인식 실행
    const geoStrokes: GeoStroke[] = strokes.map((s) =>
      s.points.map(([x, y]) => ({ x, y })),
    );
    const recognized = recognizeHandwriting(geoStrokes, 'math');
    const rawLatex = (recognized.latex || recognized.text || '').trim();

    if (!rawLatex) {
      return { latex: '$ \\square $', confidence: 0.1 };
    }

    const isDisplayBlock = rawLatex.includes('\\frac') || rawLatex.includes('\\int') || rawLatex.includes('\\sum');
    return {
      latex: ensureLatexDelimiters(rawLatex, isDisplayBlock),
      confidence: 0.82,
    };
  }
}

/**
 * 2순위 플러그인 슬롯:
 * - 환경변수(NEXT_PUBLIC_MYSCRIPT_APP_KEY / VITE_MYSCRIPT_APP_KEY)가 설정된 경우에만 활성화되는
 *   MyScript iink SDK 스트로크 기반 수식 인식 어댑터 스텁.
 */
export class MyScriptMathAdapter implements MathRecognizerAdapter {
  public readonly name = 'myscript-iink-stub';
  private readonly appKey: string;
  private readonly hmacKey: string;

  constructor(appKey: string, hmacKey = '') {
    this.appKey = appKey;
    this.hmacKey = hmacKey;
  }

  public getConfigStatus(): { configured: boolean; hasHmac: boolean } {
    return { configured: Boolean(this.appKey.trim()), hasHmac: Boolean(this.hmacKey.trim()) };
  }

  public async recognizeFromStrokes(strokes: CommittedStroke[]): Promise<MathRecognitionResult> {
    if (!this.appKey.trim()) {
      throw new Error('NEXT_PUBLIC_MYSCRIPT_APP_KEY가 설정되지 않았습니다.');
    }
    if (strokes.length === 0) {
      return { latex: '', confidence: 0 };
    }

    // MyScript iink strokeGroups 페이로드 규격 변환 (추후 iink REST/WebSocket SDK 연결 슬롯)
    const strokeGroups = [
      {
        strokes: strokes.map((s) => ({
          x: s.points.map((p) => p[0]),
          y: s.points.map((p) => p[1]),
        })),
      },
    ];
    void strokeGroups;

    // 스텁: SDK 미연결 상태에서도 오프라인 기하학 폴백으로 유효한 LaTeX($...$) 반환 보장
    const geoStrokes: GeoStroke[] = strokes.map((s) => s.points.map(([x, y]) => ({ x, y })));
    const recognized = recognizeHandwriting(geoStrokes, 'math');
    const rawLatex = (recognized.latex || recognized.text || '\\square').trim();
    return {
      latex: ensureLatexDelimiters(rawLatex),
      confidence: 0.85,
    };
  }

  public async recognizeFromImage(_imageBlob: Blob): Promise<MathRecognitionResult> {
    throw new Error('MyScriptMathAdapter는 스트로크 시퀀스 입력(recognizeFromStrokes) 전용 어댑터입니다.');
  }
}

export function readMyScriptAppKey(envOverride?: Record<string, string | undefined>): string {
  if (envOverride) {
    return (envOverride.NEXT_PUBLIC_MYSCRIPT_APP_KEY || envOverride.VITE_MYSCRIPT_APP_KEY || '').trim();
  }
  const viteEnv = (import.meta as unknown as { env?: Record<string, string | undefined> }).env;
  const procEnv = (globalThis as unknown as { process?: { env?: Record<string, string | undefined> } }).process?.env;
  return (
    viteEnv?.NEXT_PUBLIC_MYSCRIPT_APP_KEY ||
    viteEnv?.VITE_MYSCRIPT_APP_KEY ||
    procEnv?.NEXT_PUBLIC_MYSCRIPT_APP_KEY ||
    procEnv?.VITE_MYSCRIPT_APP_KEY ||
    ''
  ).trim();
}

/**
 * 환경변수(NEXT_PUBLIC_MYSCRIPT_APP_KEY) 유무에 따라 1순위 ONNX/오프라인 어댑터 또는 2순위 MyScript 어댑터를 반환한다.
 */
export function createMathRecognizer(envOverride?: Record<string, string | undefined>): MathRecognizerAdapter {
  const myScriptKey = readMyScriptAppKey(envOverride);
  if (myScriptKey) {
    const hmacKey =
      envOverride?.NEXT_PUBLIC_MYSCRIPT_HMAC_KEY ||
      envOverride?.VITE_MYSCRIPT_HMAC_KEY ||
      '';
    return new MyScriptMathAdapter(myScriptKey, hmacKey);
  }
  return new OnnxTransformersMathAdapter();
}

export const defaultOfflineMathRecognizer = createMathRecognizer();
