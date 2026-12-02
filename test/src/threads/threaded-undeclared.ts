import { inspect, int, Resource, script } from 'godot';

// The threads runner removes this script's entry from the declarations file: loaded off the main thread, it is blind.
export default class ThreadedUndeclared extends script(Resource, { value: inspect(int(0)) }) {
	describe(): string {
		return `undeclared:${this.value}`;
	}
}
