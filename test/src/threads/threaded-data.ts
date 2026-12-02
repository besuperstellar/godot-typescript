import { inspect, int, OS, Resource, script, signal } from 'godot';

// How often this module evaluated: the runner's first-compile case checks once.
const counted = globalThis as { threadedDataEvaluations?: number };
counted.threadedDataEvaluations = (counted.threadedDataEvaluations ?? 0) + 1;

// A resource a background load makes on its loader thread: the threads runner (test/threads/probe.gd) checks every
// value the scene gives it, and that its constructor ran on the main thread.
export default class ThreadedData extends script(Resource, {
	value: inspect(int(0)),
	label: inspect('unset'),
	items: inspect([]),
	table: inspect({}),
	inner: inspect(Resource),
	poked: signal(['amount', int]),
}) {
	made_on_main = String(OS.get_thread_caller_id()) === String(OS.get_main_thread_id());

	describe(): string {
		return `${this.label}:${this.value}`;
	}

	module_evaluations(): number {
		return counted.threadedDataEvaluations ?? 0;
	}

	poke(amount: number): void {
		this.emit_signal('poked', amount);
	}
}
