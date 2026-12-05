import type { StrokePoint } from '../../core/geometry/geometry';
import { newStrokeId, type PenType, type Stroke } from '../../core/strokes/StrokeStore';

export interface InkPoint {
  x: number;
  y: number;
  pressure: number;
  timestamp: number;
}

export type InkTool = PenType | 'pen' | 'highlighter';

export interface StrokeStyle {
  tool: InkTool;
  color: string;
  size: number;
  opacity?: number;
}

export interface CommittedStroke {
  id: string;
  points: InkPoint[];
  style: StrokeStyle;
  createdAt: number;
}

export function toStrokePoints(points: readonly InkPoint[]): StrokePoint[] {
  return points.map((p) => [p.x, p.y, p.pressure]);
}

export function fromStrokePoints(points: readonly StrokePoint[], baseTimestamp = 0): InkPoint[] {
  return points.map((p, i) => ({
    x: p[0],
    y: p[1],
    pressure: p[2] ?? 0.5,
    timestamp: baseTimestamp + i,
  }));
}

export function toStoreStroke(committed: CommittedStroke): Stroke {
  const isHighlighter = committed.style.tool === 'highlighter';
  const penType: PenType =
    committed.style.tool === 'highlighter' || committed.style.tool === 'pen'
      ? 'pencil'
      : committed.style.tool;
  return {
    id: committed.id || newStrokeId(),
    tool: isHighlighter ? 'highlighter' : 'pencil',
    penType,
    color: committed.style.color,
    size: committed.style.size,
    points: toStrokePoints(committed.points),
  };
}

export function fromStoreStroke(stroke: Stroke, createdAt = 0): CommittedStroke {
  return {
    id: stroke.id,
    points: fromStrokePoints(stroke.points, createdAt),
    style: {
      tool: stroke.tool === 'highlighter' ? 'highlighter' : stroke.penType ?? 'pencil',
      color: stroke.color,
      size: stroke.size,
      opacity: stroke.tool === 'highlighter' ? 0.35 : 1,
    },
    createdAt,
  };
}
