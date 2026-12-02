import { inspect, int, Node, type GodotObject, script, signal } from 'godot';

// The seam checks' script class (seam-tests.ts): a declared property, a signal with an object argument, and a method
// the engine calls.
export default class SeamShape extends script(Node, { sides: inspect(int(3)), touched: signal(['by', Node]) }) {
	heard: GodotObject[] = [];

	hear(by: GodotObject): void {
		this.heard.push(by);
	}

	twice(value: number): number {
		return value * 2;
	}
}
