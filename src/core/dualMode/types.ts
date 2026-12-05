import type { Stroke } from '../strokes/StrokeStore';

export type NoteMode = 'drawing' | 'text';

export interface InkBoxElement {
  id: string;
  pageId: string;
  x: number;
  y: number;
  width: number;
  height: number;
  strokes: Stroke[];
  zIndex: number;
  createdAt: number;
  updatedAt: number;
}

export const DEFAULT_INKBOX_WIDTH = 640;
export const DEFAULT_INKBOX_HEIGHT = 360;
export const MIN_INKBOX_WIDTH = 240;
export const MIN_INKBOX_HEIGHT = 140;

export function newInkBoxId(): string {
  return `inkbox-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}
