import type { StrokePoint } from '../core/geometry/geometry';
import type { Stroke } from '../core/strokes/StrokeStore';
import { computeCausalSmoothedPoints, computeCausalStrokeWidths } from './render';

const VERTEX_SHADER_SRC = `#version 300 es
in vec2 a_pos;
uniform vec2 u_resolution;
uniform float u_offsetY;
void main() {
  vec2 logical = vec2(a_pos.x, a_pos.y - u_offsetY);
  vec2 zeroToOne = logical / u_resolution;
  vec2 clip = zeroToOne * 2.0 - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
}
`;

const FRAGMENT_SHADER_SRC = `#version 300 es
precision mediump float;
uniform vec4 u_color;
out vec4 outColor;
void main() {
  outColor = vec4(u_color.rgb * u_color.a, u_color.a);
}
`;

export function parseHexRgba(color: string, alpha = 1): [number, number, number, number] {
  const clean = color.trim().replace('#', '');
  let r = 0;
  let g = 0;
  let b = 0;
  if (clean.length === 3) {
    r = parseInt(clean[0] + clean[0], 16) || 0;
    g = parseInt(clean[1] + clean[1], 16) || 0;
    b = parseInt(clean[2] + clean[2], 16) || 0;
  } else if (clean.length >= 6) {
    r = parseInt(clean.slice(0, 2), 16) || 0;
    g = parseInt(clean.slice(2, 4), 16) || 0;
    b = parseInt(clean.slice(4, 6), 16) || 0;
  }
  return [r / 255, g / 255, b / 255, Math.max(0, Math.min(1, alpha))];
}

function pushCapFanStrip(
  out: number[],
  cx: number,
  cy: number,
  radius: number,
  startAngle: number,
  endAngle: number,
  segments = 6,
): void {
  for (let i = 0; i <= segments; i++) {
    const t = i / segments;
    const ang = startAngle + (endAngle - startAngle) * t;
    out.push(cx, cy, cx + Math.cos(ang) * radius, cy + Math.sin(ang) * radius);
  }
}

/**
 * 인과적 스무딩 + 필압 기반 가변 굵기 포인트를 WebGL2 `gl.TRIANGLE_STRIP` 정점 배열(x, y 쌍)로 변환한다.
 * - 자기교차 곡선에서도 보우타이(bowtie) 왜곡이 생기지 않도록 마이터 스케일을 제한하고 양 끝 라운드 캡을 포함한다.
 */
export function buildStrokeTriangleStripMesh(
  stroke: Pick<Stroke, 'points' | 'size' | 'penType' | 'tool'>,
  predictedPoints: ReadonlyArray<StrokePoint> = [],
): Float32Array {
  const allRaw =
    predictedPoints.length > 0 ? [...stroke.points, ...predictedPoints] : stroke.points;
  const n = allRaw.length;
  if (n === 0) return new Float32Array(0);

  const smoothed = computeCausalSmoothedPoints(allRaw, stroke.penType);
  const widths =
    stroke.tool === 'highlighter'
      ? smoothed.map(() => Math.max(2, stroke.size))
      : computeCausalStrokeWidths(stroke, smoothed);

  const out: number[] = [];
  if (n === 1) {
    const r = Math.max(0.4, (widths[0] ?? stroke.size) * 0.5);
    pushCapFanStrip(out, smoothed[0][0], smoothed[0][1], r, 0, Math.PI * 2, 12);
    return new Float32Array(out);
  }

  // 시작점과 첫 다른 점 사이 방향 각도
  const firstDir = Math.atan2(
    smoothed[1][1] - smoothed[0][1],
    smoothed[1][0] - smoothed[0][0],
  );
  const startR = Math.max(0.4, widths[0] * 0.5);
  pushCapFanStrip(out, smoothed[0][0], smoothed[0][1], startR, firstDir + Math.PI * 0.5, firstDir + Math.PI * 1.5, 5);

  for (let i = 0; i < n; i++) {
    const [x, y] = smoothed[i];
    const halfW = Math.max(0.4, (widths[i] ?? stroke.size) * 0.5);

    let dx = 0;
    let dy = 0;
    if (i === 0) {
      dx = smoothed[1][0] - x;
      dy = smoothed[1][1] - y;
    } else if (i === n - 1) {
      dx = x - smoothed[i - 1][0];
      dy = y - smoothed[i - 1][1];
    } else {
      const dx1 = x - smoothed[i - 1][0];
      const dy1 = y - smoothed[i - 1][1];
      const dx2 = smoothed[i + 1][0] - x;
      const dy2 = smoothed[i + 1][1] - y;
      const l1 = Math.hypot(dx1, dy1) || 1;
      const l2 = Math.hypot(dx2, dy2) || 1;
      dx = dx1 / l1 + dx2 / l2;
      dy = dy1 / l1 + dy2 / l2;
      if (Math.hypot(dx, dy) < 1e-4) {
        dx = dx2;
        dy = dy2;
      }
    }

    const len = Math.hypot(dx, dy) || 1;
    const nx = -dy / len;
    const ny = dx / len;
    out.push(x + nx * halfW, y + ny * halfW, x - nx * halfW, y - ny * halfW);
  }

  const lastDir = Math.atan2(
    smoothed[n - 1][1] - smoothed[n - 2][1],
    smoothed[n - 1][0] - smoothed[n - 2][0],
  );
  const endR = Math.max(0.4, widths[n - 1] * 0.5);
  pushCapFanStrip(
    out,
    smoothed[n - 1][0],
    smoothed[n - 1][1],
    endR,
    lastDir - Math.PI * 0.5,
    lastDir + Math.PI * 0.5,
    5,
  );

  return new Float32Array(out);
}

function compileShader(
  gl: WebGL2RenderingContext,
  type: number,
  source: string,
): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

export class WebGL2InkRenderer {
  private readonly gl: WebGL2RenderingContext;
  private program: WebGLProgram | null = null;
  private vbo: WebGLBuffer | null = null;
  private aPosLoc = -1;
  private uResolutionLoc: WebGLUniformLocation | null = null;
  private uOffsetYLoc: WebGLUniformLocation | null = null;
  private uColorLoc: WebGLUniformLocation | null = null;
  private logicalW = 1;
  private logicalH = 1;
  private disposed = false;

  private constructor(gl: WebGL2RenderingContext) {
    this.gl = gl;
  }

  static create(gl: WebGL2RenderingContext): WebGL2InkRenderer | null {
    const renderer = new WebGL2InkRenderer(gl);
    if (!renderer.init()) {
      renderer.dispose();
      return null;
    }
    return renderer;
  }

  private init(): boolean {
    const gl = this.gl;
    const vs = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER_SRC);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER_SRC);
    if (!vs || !fs) {
      if (vs) gl.deleteShader(vs);
      if (fs) gl.deleteShader(fs);
      return false;
    }

    const program = gl.createProgram();
    if (!program) {
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      return false;
    }
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);

    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      gl.deleteProgram(program);
      return false;
    }

    this.program = program;
    this.vbo = gl.createBuffer();
    this.aPosLoc = gl.getAttribLocation(program, 'a_pos');
    this.uResolutionLoc = gl.getUniformLocation(program, 'u_resolution');
    this.uOffsetYLoc = gl.getUniformLocation(program, 'u_offsetY');
    this.uColorLoc = gl.getUniformLocation(program, 'u_color');

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.clearColor(0, 0, 0, 0);
    return this.vbo !== null && this.aPosLoc >= 0;
  }

  isContextLost(): boolean {
    return this.disposed || this.gl.isContextLost();
  }

  resize(pixelW: number, pixelH: number, logicalW: number, logicalH: number): void {
    if (this.isContextLost()) return;
    this.logicalW = Math.max(1, logicalW);
    this.logicalH = Math.max(1, logicalH);
    this.gl.viewport(0, 0, Math.max(1, pixelW), Math.max(1, pixelH));
  }

  clear(): void {
    if (this.isContextLost()) return;
    this.gl.clear(this.gl.COLOR_BUFFER_BIT);
  }

  renderStroke(
    stroke: Pick<Stroke, 'points' | 'size' | 'penType' | 'tool' | 'color'>,
    offsetY: number,
    predictedPoints: ReadonlyArray<StrokePoint> = [],
  ): void {
    if (this.isContextLost() || !this.program || !this.vbo) return;
    const vertices = buildStrokeTriangleStripMesh(stroke, predictedPoints);
    const vertexCount = Math.floor(vertices.length / 2);
    if (vertexCount < 3) return;

    const gl = this.gl;
    gl.useProgram(this.program);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(this.aPosLoc);
    gl.vertexAttribPointer(this.aPosLoc, 2, gl.FLOAT, false, 0, 0);

    const isHighlighter = stroke.tool === 'highlighter';
    const [r, g, b, a] = parseHexRgba(stroke.color, isHighlighter ? 0.35 : 1.0);
    if (isHighlighter) {
      gl.blendFunc(gl.DST_COLOR, gl.ONE_MINUS_SRC_ALPHA);
    } else {
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    }

    if (this.uResolutionLoc) gl.uniform2f(this.uResolutionLoc, this.logicalW, this.logicalH);
    if (this.uOffsetYLoc) gl.uniform1f(this.uOffsetYLoc, offsetY);
    if (this.uColorLoc) gl.uniform4f(this.uColorLoc, r, g, b, a);

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, vertexCount);
  }

  renderPolyline(
    points: ReadonlyArray<{ x: number; y: number }>,
    offsetY: number,
    color: string,
    alpha = 0.85,
    closed = false,
  ): void {
    if (this.isContextLost() || !this.program || !this.vbo || points.length < 2) return;
    const verts = new Float32Array(points.length * 2);
    for (let i = 0; i < points.length; i++) {
      verts[i * 2] = points[i].x;
      verts[i * 2 + 1] = points[i].y;
    }
    const gl = this.gl;
    gl.useProgram(this.program);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, verts, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(this.aPosLoc);
    gl.vertexAttribPointer(this.aPosLoc, 2, gl.FLOAT, false, 0, 0);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    const [r, g, b, a] = parseHexRgba(color, alpha);
    if (this.uResolutionLoc) gl.uniform2f(this.uResolutionLoc, this.logicalW, this.logicalH);
    if (this.uOffsetYLoc) gl.uniform1f(this.uOffsetYLoc, offsetY);
    if (this.uColorLoc) gl.uniform4f(this.uColorLoc, r, g, b, a);
    gl.drawArrays(closed ? gl.LINE_LOOP : gl.LINE_STRIP, 0, points.length);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const gl = this.gl;
    if (this.vbo) gl.deleteBuffer(this.vbo);
    if (this.program) gl.deleteProgram(this.program);
    this.vbo = null;
    this.program = null;
  }
}
