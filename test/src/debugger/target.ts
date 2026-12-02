import { Engine, Node, Time } from 'godot';
import { greetingFor } from './greeting.ts';

function sum(values: number[]): number {
	let total = 0;
	for (const value of values) {
		total += value;
	}
	return total;
}

async function doubledLater(value: number): Promise<number> {
	await Promise.resolve();
	const doubled = value * 2;
	return doubled;
}

export default class DebuggerTarget extends Node {
	frames = 0;
	label = 'cosmo';
	startedAt = 0;

	override _ready(): void {
		Engine.max_fps = 60;
		this.startedAt = Time.get_ticks_msec();
		const greeting = greetingFor(this.label);
		console.log(greeting);
	}

	override _process(delta: number): void {
		this.frames += 1;
		const values: number[] = [this.frames, 2, 3];
		const total = sum(values);
		if (this.frames % 30 === 0) void doubledLater(total);
		if (this.frames % 45 === 0) this.explode(delta);
		if (Time.get_ticks_msec() - this.startedAt > 30000) this.get_tree()?.quit();
	}

	explode(delta: number): void {
		throw new Error(`boom at frame ${this.frames} after ${delta.toFixed(3)} s`);
	}
}
