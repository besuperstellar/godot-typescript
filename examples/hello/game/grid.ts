import { Color, Vector2 } from 'godot';

// The grid the hello game is played on, and its colours: plain numbers, so the module touches nothing of the engine as
// it evaluates. 16 × 9 cells of 20 pixels fill the driver's 320 × 180 viewport.
export const CELL_PIXELS = 20;
export const COLUMNS = 16;
export const ROWS = 9;

// 8-bit sRGB colours far apart, so a renderer's rounding never brings one near another.
export const BACKGROUND = [24, 28, 48] as const;
export const PLAYER = [255, 214, 0] as const;
export const GOAL = [40, 120, 255] as const;
export const GOAL_REACHED = [40, 200, 80] as const;

export function color8(rgb: readonly [number, number, number]): Color {
	return Color.from_rgba8(rgb[0], rgb[1], rgb[2]);
}

// The cell's top-left corner, on whole pixels.
export function cellOrigin(column: number, row: number): Vector2 {
	return new Vector2(column * CELL_PIXELS, row * CELL_PIXELS);
}

// "2,4": the event log's spelling of a cell, the same on every target.
export function cellName(column: number, row: number): string {
	return `${column},${row}`;
}
