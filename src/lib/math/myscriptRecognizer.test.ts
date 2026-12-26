// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { CommittedStroke } from './offlineMathRecognizer';
import { serializeStrokesToMyScriptBatch } from './myscriptSerializer';
import {
  computeMyScriptHmacSha512,
  getActiveMathRecognizer,
  MATH_ENGINE_STORAGE_KEY,
  MYSCRIPT_BATCH_ENDPOINT,
  MyScriptCloudMathAdapter,
  saveMathEngineConfig,
} from './myscriptRecognizer';

function makeStroke(id: string, pts: Array<[number, number]>): CommittedStroke {
  return {
    id,
    tool: 'pencil',
    color: '#000000',
    size: 3,
    points: pts.map(([x, y]) => [x, y, 0.5]),
  };
}

describe('MyScript iink REST 모듈 (비생성형 고정밀 스트로크 인식)', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('1. 생성형 AI API 호출 코드가 직렬화기 및 어댑터에 전혀 포함되지 않는다', () => {
    const sSrc = readFileSync(resolve(__dirname, 'myscriptSerializer.ts'), 'utf8');
    const rSrc = readFileSync(resolve(__dirname, 'myscriptRecognizer.ts'), 'utf8');
    expect(sSrc + rSrc).not.toMatch(/@google\/genai|@ai-sdk|openai|anthropic|generativelanguage/i);
  });

  it('2. serializeStrokesToMyScriptBatch는 Aspect Ratio를 유지하며 좌상단 정규화 및 +16ms 가상 타임스탬프를 부여한다', () => {
    // 폭 100, 높이 200 (1:2 비율) 스트로크
    const strokes: CommittedStroke[] = [
      makeStroke('s1', [[100, 200], [200, 200], [200, 400]]),
      makeStroke('s2', [[120, 250], [180, 250]]),
    ];

    const payload = serializeStrokesToMyScriptBatch(strokes);
    expect(payload.contentType).toBe('Math');
    expect(payload.conversionState).toBe('DIGITAL_EDIT');
    expect(payload.export.jiix.strokes).toBe(true);
    expect(payload.strokeGroups[0].strokes.length).toBe(2);

    const s1 = payload.strokeGroups[0].strokes[0];
    const s2 = payload.strokeGroups[0].strokes[1];

    // 가상 타임스탬프 +16ms 간격 및 획 순서 보존
    expect(s1.t).toEqual([0, 16, 32]);
    expect(s2.t[0]).toBeGreaterThan(s1.t[s1.t.length - 1]);
    expect(s2.t[1] - s2.t[0]).toBe(16);

    // 좌상단 (0,0) 근처(8,8) 시작 및 가로:세로 비율(1:2) 유지 확인
    const xs = [...s1.x, ...s2.x];
    const ys = [...s1.y, ...s2.y];
    const minX = Math.min(...xs);
    const minY = Math.min(...ys);
    const width = Math.max(...xs) - minX;
    const height = Math.max(...ys) - minY;

    expect(minX).toBeLessThanOrEqual(12);
    expect(minY).toBeLessThanOrEqual(12);
    expect(width / height).toBeCloseTo(0.5, 1);
  });

  it('3. Web Crypto API HMAC-SHA512 서명이 Node crypto 표준 HMAC-SHA512(applicationKey + hmacKey)와 정확히 일치한다', async () => {
    const appKey = 'my-app-key-1234';
    const hmacKey = 'my-hmac-secret-5678';
    const body = JSON.stringify({ contentType: 'Math', test: 42 });

    const webHex = await computeMyScriptHmacSha512(appKey, hmacKey, body);
    const nodeHex = createHmac('sha512', `${appKey}${hmacKey}`).update(body).digest('hex');

    expect(webHex).toBe(nodeHex);
    expect(webHex).toHaveLength(128);
  });

  it('4. MyScriptCloudMathAdapter는 Cloud Batch REST API에 HMAC 헤더와 Accept: application/x-latex로 요청해 LaTeX를 반환한다', async () => {
    const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      expect(String(url)).toBe(MYSCRIPT_BATCH_ENDPOINT);
      expect(init?.method).toBe('POST');
      const headers = init?.headers as Record<string, string>;
      expect(headers.Accept).toBe('application/x-latex');
      expect(headers.applicationKey).toBe('app-1');
      expect(headers.hmac).toHaveLength(128);
      return new Response('\\frac{1}{2}', {
        status: 200,
        headers: { 'Content-Type': 'application/x-latex' },
      });
    }) as unknown as typeof fetch;

    const adapter = new MyScriptCloudMathAdapter({
      appKey: 'app-1',
      hmacKey: 'hmac-1',
      fetchFn: fetchMock,
    });

    const res = await adapter.recognizeFromStrokes([makeStroke('s1', [[10, 20], [50, 20]])]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(res.latex).toBe('$$ \\frac{1}{2} $$');
    expect(res.confidence).toBeGreaterThan(0.9);
  });

  it('5. 키 누락 또는 네트워크/API 실패 시 오프라인 어댑터로 안전하게 폴백한다', async () => {
    const failingFetch = vi.fn(async () => new Response('Unauthorized', { status: 401 })) as unknown as typeof fetch;
    const adapter = new MyScriptCloudMathAdapter({
      appKey: 'app-1',
      hmacKey: 'hmac-1',
      fetchFn: failingFetch,
      allowFallback: true,
    });

    const res = await adapter.recognizeFromStrokes([makeStroke('s1', [[20, 10], [20, 70]])]);
    expect(res.latex).toBe('$ 1 $');

    // localStorage에 MyScript 엔진 + 키 저장 시 getActiveMathRecognizer가 MyScriptCloudMathAdapter 반환
    saveMathEngineConfig({ engine: 'myscript', appKey: 'app-k', hmacKey: 'hmac-k' });
    expect(localStorage.getItem(MATH_ENGINE_STORAGE_KEY)).toContain('app-k');
    expect(getActiveMathRecognizer()).toBeInstanceOf(MyScriptCloudMathAdapter);
  });
});
