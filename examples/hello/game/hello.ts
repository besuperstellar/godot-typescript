import { ColorRect, inspect, int, Node2D, onready, print, script, signal, Vector2 } from 'godot';
import { BACKGROUND, CELL_PIXELS, cellName, cellOrigin, color8, COLUMNS, GOAL, GOAL_REACHED, ROWS } from './grid.ts';
import Player from './player.ts';

// The hello game's root: the goal cell, the game's log lines, and `won` once the player rests on the goal.
export default class Hello extends script(Node2D, {
	goal_column: inspect(int(4)),
	goal_row: inspect(int(6)),
	won: signal(['moves', int]),
	player: onready('Player', Player),
	goal: onready('Goal', ColorRect),
	background: onready('Background', ColorRect),
}) {
	override _ready(): void {
		this.background.size = new Vector2(COLUMNS * CELL_PIXELS, ROWS * CELL_PIXELS);
		this.background.color = color8(BACKGROUND);
		this.goal.position = cellOrigin(this.goal_column, this.goal_row);
		this.goal.size = new Vector2(CELL_PIXELS, CELL_PIXELS);
		this.goal.color = color8(GOAL);
		this.player.moved.connect((column, row) => this.onMoved(column, row));
		const player = this.player;
		print(`[hello] ready: player at ${cellName(player.column, player.row)}, goal at ${cellName(this.goal_column, this.goal_row)}, a step takes ${player.step_seconds} s`);
	}

	private onMoved(column: number, row: number): void {
		print(`[hello] moved to ${cellName(column, row)}`);
		if (column !== this.goal_column || row !== this.goal_row) return;
		this.goal.color = color8(GOAL_REACHED);
		print(`[hello] won in ${this.player.moves} moves`);
		this.won.emit(this.player.moves);
	}
}
