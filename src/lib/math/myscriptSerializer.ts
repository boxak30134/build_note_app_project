// src/lib/math/myscriptSerializer.ts
// EduInk Studio의 CommittedStroke[] 데이터를 MyScript iink Cloud Batch REST API의 strokeGroups JSON 규격으로 변환한다.

import type { CommittedStroke } from './offlineMathRecognizer';
import { computeStrokesBoundingBox } from './offlineMathRecognizer';

export interface MyScriptStroke {
  x: number[];
  y: number[];
  t: number[];
}

export interface MyScriptBatchPayload {
  xDPI: number;
  yDPI: number;
  contentType: 'Math';
  conversionState: 'DIGITAL_EDIT';
  export: {
    jiix: {
      strokes: boolean;
      text?: {
        chars: boolean;
        words: boolean;
      };
    };
  };
  strokeGroups: Array<{
    strokes: MyScriptStroke[];
  }>;
}

const VIRTUAL_STEP_MS = 16;
const VIRTUAL_PEN_LIFT_MS = 32;
const TARGET_CANONICAL_SPAN = 240;
const NORMALIZED_ORIGIN_OFFSET = 8;

/**
 * CommittedStroke[]를 MyScript `strokeGroups` JSON 규격으로 변환한다.
 * - Bounding Box 기준 좌상단을 (0, 0) 근처(8, 8)로 정규화하되 가로·세로 비율(Aspect Ratio)을 유지한다.
 * - 타임스탬프가 없는 획은 순차적으로 +16ms 간격의 가상 타임스탬프를 부여해 획 순서를 보존한다.
 */
export function serializeStrokesToMyScriptBatch(
  strokes: CommittedStroke[],
): MyScriptBatchPayload {
  const validStrokes = strokes.filter((s) => Array.isArray(s.points) && s.points.length > 0);
  const bbox = computeStrokesBoundingBox(validStrokes);

  const rawW = bbox ? Math.max(0, bbox.maxX - bbox.minX) : 0;
  const rawH = bbox ? Math.max(0, bbox.maxY - bbox.minY) : 0;
  const maxDim = Math.max(rawW, rawH);

  // 가로·세로 비율(Aspect Ratio) 보존을 위해 X/Y에 동일한 단일 스케일 적용
  const scale = maxDim > 0 ? TARGET_CANONICAL_SPAN / maxDim : 1;
  const originX = bbox ? bbox.minX : 0;
  const originY = bbox ? bbox.minY : 0;

  let currentTimeMs = 0;
  const myscriptStrokes: MyScriptStroke[] = validStrokes.map((stroke, strokeIdx) => {
    if (strokeIdx > 0) {
      currentTimeMs += VIRTUAL_PEN_LIFT_MS;
    }
    const maybeTimed = stroke as CommittedStroke & { timestamps?: number[] };
    const hasTimestamps =
      Array.isArray(maybeTimed.timestamps) &&
      maybeTimed.timestamps.length === stroke.points.length;

    const xs: number[] = [];
    const ys: number[] = [];
    const ts: number[] = [];

    for (let i = 0; i < stroke.points.length; i++) {
      const [px, py] = stroke.points[i];
      const nx = Number(((px - originX) * scale + NORMALIZED_ORIGIN_OFFSET).toFixed(2));
      const ny = Number(((py - originY) * scale + NORMALIZED_ORIGIN_OFFSET).toFixed(2));
      xs.push(nx);
      ys.push(ny);

      if (hasTimestamps && maybeTimed.timestamps) {
        const rawT = maybeTimed.timestamps[i];
        const tVal = Number.isFinite(rawT) ? Math.max(currentTimeMs, Math.round(rawT)) : currentTimeMs;
        ts.push(tVal);
        currentTimeMs = tVal + VIRTUAL_STEP_MS;
      } else {
        ts.push(currentTimeMs);
        currentTimeMs += VIRTUAL_STEP_MS;
      }
    }

    return { x: xs, y: ys, t: ts };
  });

  return {
    xDPI: 96,
    yDPI: 96,
    contentType: 'Math',
    conversionState: 'DIGITAL_EDIT',
    export: {
      jiix: {
        strokes: true,
        text: { chars: true, words: true },
      },
    },
    strokeGroups: [
      {
        strokes: myscriptStrokes,
      },
    ],
  };
}
