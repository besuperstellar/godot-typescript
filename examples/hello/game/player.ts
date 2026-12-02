import { ColorRect, Input, inspect, int, Node2D, onready, script, signal, to_signal } from 'godot';
import { cellOrigin, color8, COLUMNS, PLAYER, ROWS } from './grid.ts';

// Each arrow key's action and the step it takes.
const STEPS = [
	['ui_right', 1, 0],
	['ui_left', -1, 0],
	['ui_down', 0, 1],
	['ui_up', 0, -1],
] as const;

// The yellow square: one cell per arrow key, gliding there with a Tween, then `moved` once it rests on the new cell.
export default class Player extends script(Node2D, {
	start_column: inspect(int(1)),
	start_row: inspect(int(4)),
	step_seconds: inspect(0.15),
	moved: signal(['column', int], ['row', int]),
	body: onready('Body', ColorRect),
}) {
	column = 0;
	row = 0;
	moves = 0;
	private stepping = false;
	private readonly held = new Set<string>();

	override _ready(): void {
		this.column = this.start_column;
		this.row = this.start_row;
		this.position = cellOrigin(this.column, this.row);
		this.body.color = color8(PLAYER);
	}

	// A step starts on an edge the player sees itself: the action pressed now and not at its previous _process. Never
	// Input.is_action_just_pressed, whose frame stamp depends on how the display server buffers events. Keys are ignored
	// while a step runs.
	override _process(_delta: number): void {
		for (const [action, columns, rows] of STEPS) {
			const pressed = Input.is_action_pressed(action);
			const pressedNow = pressed && !this.held.has(action);
			if (pressed) this.held.add(action);
			else this.held.delete(action);
			if (pressedNow && !this.stepping) void this.step(columns, rows);
		}
	}

	async step(columns: number, rows: number): Promise<void> {
		const column = Math.min(Math.max(this.column + columns, 0), COLUMNS - 1);
		const row = Math.min(Math.max(this.row + rows, 0), ROWS - 1);
		this.stepping = true;
		const tween = this.create_tween();
		tween.tween_property(this, 'position', cellOrigin(column, row), this.step_seconds);
		await to_signal(tween.finished);
		this.column = column;
		this.row = row;
		this.moves += 1;
		this.stepping = false;
		this.moved.emit(column, row);
	}
}
