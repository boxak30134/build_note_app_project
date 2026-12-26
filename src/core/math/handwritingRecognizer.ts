// src/core/math/handwritingRecognizer.ts
// 생성형 AI API 없이 100% 오프라인 기하학($P 포인트 클라우드 + 2D 수식 배치 파서 + 한글 자모 오토마타)으로
// 펜글씨 스트로크를 KaTeX 수식, 영어 마크다운, 한글 마크다운 텍스트로 변환한다.

import { convertInputToLatex } from './mathConverter';

export interface Point {
  x: number;
  y: number;
}

export type Stroke = Point[];
export type RecognitionMode = 'math' | 'english' | 'korean';

export interface RecognitionResult {
  /** 인식된 원시 텍스트 (영어/한글/수식 식) */
  text: string;
  /** 수식 모드일 때 KaTeX LaTeX 문자열 */
  latex: string;
  /** 첫/마지막 또는 주요 문자의 상위 후보 목록 */
  candidates: string[];
}

interface BBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  w: number;
  h: number;
  cx: number;
  cy: number;
}

interface NormPoint {
  x: number;
  y: number;
  strokeId: number;
}

interface Template {
  label: string;
  points: NormPoint[];
}

const NUM_POINTS = 32;

function computeBBox(strokes: Stroke[]): BBox {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const s of strokes) {
    for (const p of s) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
  }
  if (!Number.isFinite(minX)) {
    return { minX: 0, minY: 0, maxX: 0, maxY: 0, w: 0, h: 0, cx: 0, cy: 0 };
  }
  const w = maxX - minX;
  const h = maxY - minY;
  return { minX, minY, maxX, maxY, w, h, cx: (minX + maxX) / 2, cy: (minY + maxY) / 2 };
}

function dist(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function pathLength(strokes: Stroke[]): number {
  let d = 0;
  for (const s of strokes) {
    for (let i = 1; i < s.length; i++) {
      d += dist(s[i - 1], s[i]);
    }
  }
  return d;
}

function resample(strokes: Stroke[], n = NUM_POINTS): NormPoint[] {
  const totalLen = pathLength(strokes);
  const result: NormPoint[] = [];

  if (totalLen < 1e-6) {
    const first = strokes[0]?.[0] ?? { x: 0, y: 0 };
    for (let i = 0; i < n; i++) {
      result.push({ x: first.x, y: first.y, strokeId: 0 });
    }
    return result;
  }

  const interval = totalLen / Math.max(1, n - 1);
  let D = 0;

  for (let sIdx = 0; sIdx < strokes.length; sIdx++) {
    const s = strokes[sIdx];
    if (s.length === 0) continue;
    result.push({ x: s[0].x, y: s[0].y, strokeId: sIdx });
    let prev = s[0];
    for (let i = 1; i < s.length; i++) {
      const curr = s[i];
      let d = dist(prev, curr);
      while (D + d >= interval && result.length < n) {
        const t = (interval - D) / Math.max(1e-6, d);
        const nx = prev.x + t * (curr.x - prev.x);
        const ny = prev.y + t * (curr.y - prev.y);
        const np = { x: nx, y: ny, strokeId: sIdx };
        result.push(np);
        prev = np;
        d = dist(prev, curr);
        D = 0;
      }
      D += d;
      prev = curr;
    }
  }

  while (result.length < n) {
    const last = result[result.length - 1] ?? { x: 0, y: 0, strokeId: 0 };
    result.push({ ...last });
  }
  return result.slice(0, n);
}

function normalize(points: NormPoint[]): NormPoint[] {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  const scale = Math.max(maxX - minX, maxY - minY, 1e-6);
  let cx = 0;
  let cy = 0;
  const scaled = points.map((p) => {
    const sx = (p.x - minX) / scale;
    const sy = (p.y - minY) / scale;
    cx += sx;
    cy += sy;
    return { x: sx, y: sy, strokeId: p.strokeId };
  });
  cx /= scaled.length;
  cy /= scaled.length;
  return scaled.map((p) => ({ x: p.x - cx, y: p.y - cy, strokeId: p.strokeId }));
}

function buildTemplate(label: string, rawStrokes: Array<Array<[number, number]>>): Template {
  const strokes: Stroke[] = rawStrokes.map((s) => s.map(([x, y]) => ({ x, y })));
  return { label, points: normalize(resample(strokes)) };
}

function cloudDistance(pts1: NormPoint[], pts2: NormPoint[], startIdx: number): number {
  const n = pts1.length;
  const matched = new Uint8Array(n);
  let sum = 0;
  let i = startIdx;
  do {
    let minD = Infinity;
    let index = -1;
    for (let j = 0; j < n; j++) {
      if (!matched[j]) {
        const d = Math.hypot(pts1[i].x - pts2[j].x, pts1[i].y - pts2[j].y);
        if (d < minD) {
          minD = d;
          index = j;
        }
      }
    }
    if (index !== -1) matched[index] = 1;
    const weight = 1 - ((i - startIdx + n) % n) / n;
    sum += weight * minD;
    i = (i + 1) % n;
  } while (i !== startIdx);
  return sum;
}

function greedyCloudMatch(pts1: NormPoint[], pts2: NormPoint[]): number {
  const n = pts1.length;
  const step = Math.max(1, Math.floor(Math.pow(n, 0.5)));
  let minD = Infinity;
  for (let i = 0; i < n; i += step) {
    const d1 = cloudDistance(pts1, pts2, i);
    const d2 = cloudDistance(pts2, pts1, i);
    minD = Math.min(minD, d1, d2);
  }
  return minD;
}

// ---------- 템플릿 정의 (숫자, 수식 기호, 영문, 한글 자모) ----------

const DIGIT_TEMPLATES: Template[] = [
  buildTemplate('0', [[[50, 10], [20, 30], [15, 60], [30, 90], [60, 95], [85, 70], [85, 35], [65, 12], [50, 10]]]),
  buildTemplate('1', [[[50, 10], [50, 90]]]),
  buildTemplate('1', [[[35, 25], [50, 10], [50, 90]]]),
  buildTemplate('2', [[[20, 25], [40, 10], [70, 15], [80, 35], [50, 65], [20, 90], [85, 90]]]),
  buildTemplate('3', [[[25, 15], [65, 12], [78, 30], [45, 50], [78, 68], [65, 90], [25, 85]]]),
  buildTemplate('4', [[[65, 10], [20, 65], [85, 65]], [[65, 10], [65, 90]]]),
  buildTemplate('4', [[[25, 15], [25, 55], [80, 55]], [[68, 15], [68, 90]]]),
  buildTemplate('5', [[[80, 12], [30, 12], [28, 48], [65, 48], [82, 68], [68, 90], [25, 86]]]),
  buildTemplate('6', [[[70, 12], [35, 30], [22, 65], [38, 90], [70, 88], [78, 65], [55, 52], [25, 62]]]),
  buildTemplate('7', [[[20, 12], [82, 12], [42, 90]]]),
  buildTemplate('8', [[[50, 12], [25, 26], [40, 48], [75, 68], [62, 90], [32, 88], [26, 66], [62, 48], [76, 26], [50, 12]]]),
  buildTemplate('9', [[[75, 32], [55, 12], [26, 25], [30, 48], [65, 52], [76, 32], [70, 90]]]),
];

const MATH_SYMBOL_TEMPLATES: Template[] = [
  buildTemplate('+', [[[50, 15], [50, 85]], [[15, 50], [85, 50]]]),
  buildTemplate('-', [[[15, 50], [85, 50]]]),
  buildTemplate('=', [[[15, 38], [85, 38]], [[15, 64], [85, 64]]]),
  buildTemplate('(', [[[68, 10], [38, 32], [32, 50], [38, 68], [68, 90]]]),
  buildTemplate(')', [[[32, 10], [62, 32], [68, 50], [62, 68], [32, 90]]]),
  buildTemplate('/', [[[78, 12], [22, 88]]]),
  buildTemplate('×', [[[20, 20], [80, 80]], [[80, 20], [20, 80]]]),
  buildTemplate('√', [[[12, 56], [26, 54], [38, 88], [56, 14], [92, 14]]]),
  buildTemplate('<', [[[78, 18], [22, 50], [78, 82]]]),
  buildTemplate('>', [[[22, 18], [78, 50], [22, 82]]]),
  buildTemplate('π', [[[18, 28], [84, 28]], [[38, 28], [34, 86]], [[66, 28], [68, 86]]]),
  buildTemplate('α', [[[82, 24], [52, 74], [25, 82], [18, 54], [38, 28], [66, 60], [84, 82]]]),
  buildTemplate('θ', [[[50, 12], [24, 38], [26, 76], [52, 90], [76, 68], [74, 28], [50, 12]], [[24, 50], [76, 50]]]),
  buildTemplate('x', [[[22, 22], [78, 78]], [[78, 22], [22, 78]]]),
  buildTemplate('y', [[[22, 20], [50, 56]], [[80, 20], [35, 92]]]),
  buildTemplate('a', [[[72, 32], [44, 26], [22, 48], [30, 76], [62, 76], [74, 42], [76, 80]]]),
  buildTemplate('b', [[[26, 10], [26, 86]], [[26, 54], [56, 42], [78, 60], [64, 84], [26, 84]]]),
  buildTemplate('c', [[[74, 26], [42, 20], [22, 48], [28, 76], [64, 82], [78, 74]]]),
  buildTemplate('n', [[[26, 30], [26, 84]], [[26, 44], [50, 28], [74, 44], [74, 84]]]),
];

const ENGLISH_TEMPLATES: Template[] = [
  ...DIGIT_TEMPLATES,
  buildTemplate('a', [[[72, 32], [44, 26], [22, 48], [30, 76], [62, 76], [74, 42], [76, 80]]]),
  buildTemplate('b', [[[26, 10], [26, 86]], [[26, 54], [56, 42], [78, 60], [64, 84], [26, 84]]]),
  buildTemplate('c', [[[74, 26], [42, 20], [22, 48], [28, 76], [64, 82], [78, 74]]]),
  buildTemplate('d', [[[72, 10], [72, 86]], [[72, 48], [40, 42], [22, 62], [38, 84], [72, 82]]]),
  buildTemplate('e', [[[24, 54], [76, 50], [68, 28], [38, 26], [22, 52], [34, 80], [72, 80]]]),
  buildTemplate('f', [[[70, 16], [46, 12], [42, 88]], [[24, 46], [68, 46]]]),
  buildTemplate('g', [[[72, 34], [40, 26], [24, 48], [42, 70], [72, 58], [72, 88], [42, 94], [24, 86]]]),
  buildTemplate('h', [[[26, 10], [26, 88]], [[26, 48], [52, 34], [74, 50], [74, 88]]]),
  buildTemplate('i', [[[50, 36], [50, 86]], [[50, 16], [50, 20]]]),
  buildTemplate('k', [[[28, 12], [28, 88]], [[72, 32], [28, 58], [74, 86]]]),
  buildTemplate('l', [[[48, 12], [48, 88]]]),
  buildTemplate('m', [[[16, 36], [16, 86]], [[16, 48], [34, 34], [50, 50], [50, 86]], [[50, 48], [68, 34], [84, 50], [84, 86]]]),
  buildTemplate('n', [[[26, 30], [26, 84]], [[26, 44], [50, 28], [74, 44], [74, 84]]]),
  buildTemplate('o', [[[50, 22], [24, 42], [24, 70], [50, 84], [76, 68], [76, 40], [50, 22]]]),
  buildTemplate('p', [[[28, 30], [28, 94]], [[28, 38], [60, 30], [78, 50], [60, 70], [28, 66]]]),
  buildTemplate('r', [[[30, 32], [30, 84]], [[30, 48], [54, 30], [76, 38]]]),
  buildTemplate('s', [[[72, 28], [40, 22], [28, 40], [68, 58], [68, 78], [32, 84]]]),
  buildTemplate('t', [[[48, 14], [48, 84], [68, 84]], [[26, 38], [72, 38]]]),
  buildTemplate('u', [[[26, 32], [28, 76], [52, 84], [74, 68], [74, 32], [74, 86]]]),
  buildTemplate('v', [[[24, 30], [50, 84], [76, 30]]]),
  buildTemplate('w', [[[16, 30], [34, 82], [50, 46], [66, 82], [84, 30]]]),
  buildTemplate('x', [[[22, 26], [78, 82]], [[78, 26], [22, 82]]]),
  buildTemplate('y', [[[24, 28], [50, 62]], [[76, 28], [36, 92]]]),
  buildTemplate('z', [[[24, 28], [76, 28], [24, 82], [76, 82]]]),
  buildTemplate('A', [[[50, 12], [20, 88]], [[50, 12], [80, 88]], [[30, 58], [70, 58]]]),
  buildTemplate('H', [[[24, 14], [24, 86]], [[76, 14], [76, 86]], [[24, 50], [76, 50]]]),
  buildTemplate('#', [[[34, 14], [28, 86]], [[68, 14], [62, 86]], [[14, 38], [86, 38]], [[12, 64], [84, 64]]]),
  buildTemplate('-', [[[18, 50], [82, 50]]]),
];

const KOREAN_JAMO_TEMPLATES: Template[] = [
  // 자음
  buildTemplate('ㄱ', [[[20, 22], [80, 22], [78, 82]]]),
  buildTemplate('ㄴ', [[[22, 20], [22, 80], [82, 80]]]),
  buildTemplate('ㄷ', [[[24, 20], [78, 20]], [[24, 20], [24, 80], [80, 80]]]),
  buildTemplate('ㄹ', [[[22, 18], [78, 18], [78, 48], [22, 48], [22, 82], [80, 82]]]),
  buildTemplate('ㅁ', [[[22, 22], [22, 80]], [[22, 22], [78, 22], [78, 80]], [[22, 80], [78, 80]]]),
  buildTemplate('ㅂ', [[[24, 18], [24, 82]], [[76, 18], [76, 82]], [[24, 50], [76, 50]], [[24, 82], [76, 82]]]),
  buildTemplate('ㅅ', [[[52, 18], [20, 82]], [[48, 46], [82, 82]]]),
  buildTemplate('ㅇ', [[[50, 18], [20, 38], [20, 66], [50, 84], [80, 66], [80, 38], [50, 18]]]),
  buildTemplate('ㅈ', [[[20, 24], [80, 24], [22, 82]], [[50, 48], [82, 82]]]),
  buildTemplate('ㅊ', [[[42, 12], [58, 18]], [[20, 30], [80, 30], [22, 84]], [[50, 52], [82, 84]]]),
  buildTemplate('ㅋ', [[[20, 20], [80, 20], [78, 82]], [[22, 50], [78, 50]]]),
  buildTemplate('ㅌ', [[[24, 20], [78, 20]], [[24, 48], [76, 48]], [[24, 20], [24, 80], [80, 80]]]),
  buildTemplate('ㅍ', [[[20, 22], [80, 22]], [[36, 22], [36, 78]], [[64, 22], [64, 78]], [[20, 78], [80, 78]]]),
  buildTemplate('ㅎ', [[[42, 12], [58, 16]], [[18, 28], [82, 28]], [[50, 44], [26, 60], [32, 82], [68, 82], [74, 60], [50, 44]]]),
  // 모음
  buildTemplate('ㅏ', [[[40, 14], [40, 86]], [[40, 50], [78, 50]]]),
  buildTemplate('ㅓ', [[[22, 50], [60, 50]], [[60, 14], [60, 86]]]),
  buildTemplate('ㅗ', [[[50, 24], [50, 64]], [[16, 64], [84, 64]]]),
  buildTemplate('ㅜ', [[[16, 36], [84, 36]], [[50, 36], [50, 76]]]),
  buildTemplate('ㅡ', [[[16, 50], [84, 50]]]),
  buildTemplate('ㅣ', [[[50, 14], [50, 86]]]),
  buildTemplate('ㅑ', [[[36, 14], [36, 86]], [[36, 38], [74, 38]], [[36, 62], [74, 62]]]),
  buildTemplate('ㅕ', [[[24, 38], [62, 38]], [[24, 62], [62, 62]], [[62, 14], [62, 86]]]),
  buildTemplate('ㅛ', [[[36, 26], [36, 66]], [[64, 26], [64, 66]], [[16, 66], [84, 66]]]),
  buildTemplate('ㅠ', [[[16, 34], [84, 34]], [[36, 34], [36, 74]], [[64, 34], [64, 74]]]),
];

function getTemplates(mode: RecognitionMode): Template[] {
  if (mode === 'math') return [...DIGIT_TEMPLATES, ...MATH_SYMBOL_TEMPLATES];
  if (mode === 'english') return ENGLISH_TEMPLATES;
  return KOREAN_JAMO_TEMPLATES;
}

export function recognizeCluster(strokes: Stroke[], mode: RecognitionMode, topK = 3): { best: string; candidates: string[] } {
  const pts = normalize(resample(strokes));
  const templates = getTemplates(mode);

  const bestByLabel = new Map<string, number>();
  for (const tpl of templates) {
    const d = greedyCloudMatch(pts, tpl.points);
    const prev = bestByLabel.get(tpl.label);
    if (prev === undefined || d < prev) {
      bestByLabel.set(tpl.label, d);
    }
  }

  const sorted = Array.from(bestByLabel.entries())
    .sort((a, b) => a[1] - b[1])
    .slice(0, topK)
    .map(([label]) => label);

  return { best: sorted[0] ?? '', candidates: sorted };
}

interface Cluster {
  strokes: Stroke[];
  bbox: BBox;
}

function clusterStrokes(strokes: Stroke[], mode: RecognitionMode): Cluster[] {
  if (strokes.length === 0) return [];
  const items = strokes.map((s) => ({ stroke: s, bbox: computeBBox([s]) }));
  const heights = items.map((i) => i.bbox.h).filter((h) => h > 2);
  const medianH = heights.length > 0 ? heights.sort((a, b) => a - b)[Math.floor(heights.length / 2)] : 40;
  const maxGap = mode === 'korean' ? medianH * 0.25 : medianH * 0.32;

  const clusters: Cluster[] = [];
  for (const item of items) {
    let target: Cluster | null = null;
    for (const c of clusters) {
      const horizOverlap = Math.min(c.bbox.maxX, item.bbox.maxX) - Math.max(c.bbox.minX, item.bbox.minX);
      const vertOverlap = Math.min(c.bbox.maxY, item.bbox.maxY) - Math.max(c.bbox.minY, item.bbox.minY);
      const minW = Math.max(1, Math.min(c.bbox.w, item.bbox.w));
      const minH = Math.max(1, Math.min(c.bbox.h, item.bbox.h));

      const boxesIntersect = horizOverlap >= 0 && vertOverlap >= 0;

      // 수식 모드에서 분수 가로선(-처럼 넓고 납작한 획)은 교차하지 않는 위/아래 획과 합치지 않는다
      if (mode === 'math' && !boxesIntersect) {
        const isItemBar = item.bbox.w > Math.max(18, item.bbox.h * 2.8);
        const isClusterBar = c.bbox.w > Math.max(18, c.bbox.h * 2.8);
        if (isItemBar || isClusterBar) {
          // 단, '=' 기호처럼 비슷한 길이의 수평선 2개가 수직으로 가까우면 합친다
          const bothBars = isItemBar && isClusterBar && Math.abs(c.bbox.w - item.bbox.w) < Math.max(c.bbox.w, item.bbox.w) * 0.5 && Math.abs(c.bbox.cy - item.bbox.cy) < medianH * 0.65;
          if (!bothBars) continue;
        }
      }
      if (
        boxesIntersect ||
        (horizOverlap > -maxGap && vertOverlap > -maxGap && (horizOverlap > minW * 0.15 || vertOverlap > minH * 0.2))
      ) {
        target = c;
        break;
      }
    }
    if (target) {
      target.strokes.push(item.stroke);
      target.bbox = computeBBox(target.strokes);
    } else {
      clusters.push({ strokes: [item.stroke], bbox: item.bbox });
    }
  }

  return clusters.sort((a, b) => a.bbox.minX - b.bbox.minX);
}

// ---------- 한글 자모 조합 오토마타 ----------

const CHO_LIST = ['ㄱ', 'ㄲ', 'ㄴ', 'ㄷ', 'ㄸ', 'ㄹ', 'ㅁ', 'ㅂ', 'ㅃ', 'ㅅ', 'ㅆ', 'ㅇ', 'ㅈ', 'ㅉ', 'ㅊ', 'ㅋ', 'ㅌ', 'ㅍ', 'ㅎ'];
const JUNG_LIST = ['ㅏ', 'ㅐ', 'ㅑ', 'ㅒ', 'ㅓ', 'ㅔ', 'ㅕ', 'ㅖ', 'ㅗ', 'ㅘ', 'ㅙ', 'ㅚ', 'ㅛ', 'ㅜ', 'ㅝ', 'ㅞ', 'ㅟ', 'ㅠ', 'ㅡ', 'ㅢ', 'ㅣ'];
const JONG_LIST = ['', 'ㄱ', 'ㄲ', 'ㄳ', 'ㄴ', 'ㄵ', 'ㄶ', 'ㄷ', 'ㄹ', 'ㄺ', 'ㄻ', 'ㄼ', 'ㄽ', 'ㄾ', 'ㄿ', 'ㅀ', 'ㅁ', 'ㅂ', 'ㅄ', 'ㅅ', 'ㅆ', 'ㅇ', 'ㅈ', 'ㅊ', 'ㅋ', 'ㅌ', 'ㅍ', 'ㅎ'];

const JUNG_SET = new Set(JUNG_LIST);
const CHO_SET = new Set(CHO_LIST);

export function composeHangulFromJamo(jamos: string[]): string {
  let out = '';
  let i = 0;
  while (i < jamos.length) {
    const ch = jamos[i];
    if (CHO_SET.has(ch) && i + 1 < jamos.length && JUNG_SET.has(jamos[i + 1])) {
      const choIdx = CHO_LIST.indexOf(ch);
      const jungIdx = JUNG_LIST.indexOf(jamos[i + 1]);
      let jongIdx = 0;
      let consumed = 2;

      if (i + 2 < jamos.length && JONG_LIST.includes(jamos[i + 2])) {
        // 다음 글자가 모음이면 현재 자음은 다음 음절의 초성으로 남긴다
        const nextIsVowel = i + 3 < jamos.length && JUNG_SET.has(jamos[i + 3]);
        if (!nextIsVowel) {
          jongIdx = JONG_LIST.indexOf(jamos[i + 2]);
          consumed = 3;
        }
      }
      out += String.fromCharCode(0xac00 + (choIdx * 21 + jungIdx) * 28 + jongIdx);
      i += consumed;
    } else {
      out += ch;
      i += 1;
    }
  }
  return out;
}

// ---------- 2D 수식 레이아웃 파서 ----------

interface MathNode {
  label: string;
  bbox: BBox;
  candidates: string[];
}

function parseMathLayout(nodes: MathNode[]): string {
  if (nodes.length === 0) return '';

  // 1. 분수 가로선('-') 탐지: 위쪽과 아래쪽에 모두 노드가 존재하는 가로선
  for (let i = 0; i < nodes.length; i++) {
    const bar = nodes[i];
    const isHorizontalBar = bar.label === '-' || (bar.bbox.w > Math.max(18, bar.bbox.h * 2.5));
    if (!isHorizontalBar) continue;

    const above: MathNode[] = [];
    const below: MathNode[] = [];
    const restLeft: MathNode[] = [];
    const restRight: MathNode[] = [];

    for (let j = 0; j < nodes.length; j++) {
      if (i === j) continue;
      const n = nodes[j];
      const inBarX = n.bbox.cx >= bar.bbox.minX - 10 && n.bbox.cx <= bar.bbox.maxX + 10;
      if (inBarX && n.bbox.cy < bar.bbox.minY) {
        above.push(n);
      } else if (inBarX && n.bbox.cy > bar.bbox.maxY) {
        below.push(n);
      } else if (n.bbox.cx < bar.bbox.minX) {
        restLeft.push(n);
      } else {
        restRight.push(n);
      }
    }

    if (above.length > 0 && below.length > 0) {
      const leftStr = parseMathLayout(restLeft);
      const numStr = parseMathLayout(above);
      const denStr = parseMathLayout(below);
      const rightStr = parseMathLayout(restRight);
      return `${leftStr}\\frac{${numStr}}{${denStr}}${rightStr}`;
    }
  }

  // 2. 좌→우 순회하면서 루트(√) 및 위첨자(^{...}) 구조 해석
  const sorted = [...nodes].sort((a, b) => a.bbox.minX - b.bbox.minX);
  let out = '';
  let i = 0;
  while (i < sorted.length) {
    const curr = sorted[i];

    // √ 내부에 포함된 우측 노드들 묶기
    if (curr.label === '√') {
      const inner: MathNode[] = [];
      let j = i + 1;
      while (j < sorted.length && sorted[j].bbox.cx <= curr.bbox.maxX + 8 && sorted[j].bbox.cy >= curr.bbox.minY - 6) {
        inner.push(sorted[j]);
        j++;
      }
      if (inner.length > 0) {
        out += `\\sqrt{${parseMathLayout(inner)}}`;
        i = j;
        continue;
      }
    }

    // 위첨자 판별: 이전 노드보다 작고 중심이 위쪽에 치우친 경우
    if (i > 0) {
      const prev = sorted[i - 1];
      const isSup =
        curr.bbox.cy < prev.bbox.minY + prev.bbox.h * 0.35 &&
        curr.bbox.h < prev.bbox.h * 0.78 &&
        curr.label !== '-' &&
        curr.label !== '+' &&
        curr.label !== '=';
      if (isSup) {
        const supNodes: MathNode[] = [curr];
        let j = i + 1;
        while (j < sorted.length && sorted[j].bbox.cy < prev.bbox.minY + prev.bbox.h * 0.38 && sorted[j].bbox.h < prev.bbox.h * 0.8) {
          supNodes.push(sorted[j]);
          j++;
        }
        out += `^{${parseMathLayout(supNodes)}}`;
        i = j;
        continue;
      }
    }

    out += curr.label;
    i += 1;
  }

  return out;
}

/**
 * 펜글씨 스트로크 배열을 지정된 모드(수식/영어/한글)로 인식하여 텍스트 및 KaTeX LaTeX를 반환한다.
 */
export function recognizeHandwriting(strokes: Stroke[], mode: RecognitionMode): RecognitionResult {
  if (strokes.length === 0) {
    return { text: '', latex: '', candidates: [] };
  }

  const clusters = clusterStrokes(strokes, mode);
  if (clusters.length === 0) {
    return { text: '', latex: '', candidates: [] };
  }

  if (mode === 'math') {
    const mathNodes: MathNode[] = clusters.map((c) => {
      const { best, candidates } = recognizeCluster(c.strokes, 'math');
      return { label: best, bbox: c.bbox, candidates };
    });
    const rawLayout = parseMathLayout(mathNodes);
    const latex = convertInputToLatex(rawLayout);
    const lastCandidates = mathNodes[mathNodes.length - 1]?.candidates ?? [];
    return { text: rawLayout, latex, candidates: lastCandidates };
  }

  const avgSize =
    clusters.reduce((acc, c) => acc + Math.max(c.bbox.w, c.bbox.h, 16), 0) / Math.max(1, clusters.length);

  if (mode === 'english') {
    let text = '';
    let lastCandidates: string[] = [];
    for (let i = 0; i < clusters.length; i++) {
      if (i > 0) {
        const gap = clusters[i].bbox.minX - clusters[i - 1].bbox.maxX;
        if (gap > avgSize * 1.4) text += ' ';
      }
      const { best, candidates } = recognizeCluster(clusters[i].strokes, 'english');
      text += best;
      lastCandidates = candidates;
    }
    return { text, latex: '', candidates: lastCandidates };
  }

  // Korean mode: 클러스터별 자모 인식 후 음절 오토마타 조합 (단어 간 공백 분리 지원)
  const wordGroups: string[][] = [[]];
  let lastCandidates: string[] = [];
  for (let i = 0; i < clusters.length; i++) {
    if (i > 0) {
      const gap = clusters[i].bbox.minX - clusters[i - 1].bbox.maxX;
      if (gap > avgSize * 1.5) {
        wordGroups.push([]);
      }
    }
    const { best, candidates } = recognizeCluster(clusters[i].strokes, 'korean');
    wordGroups[wordGroups.length - 1].push(best);
    lastCandidates = candidates;
  }

  const text = wordGroups.map((jamos) => composeHangulFromJamo(jamos)).join(' ').trim();
  return { text, latex: '', candidates: lastCandidates };
}
