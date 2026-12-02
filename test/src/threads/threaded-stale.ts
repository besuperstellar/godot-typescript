import { inspect, int, Resource, script } from 'godot';

// The threads runner changes this script's source hash in the declarations file: its entry is stale.
export default class ThreadedStale extends script(Resource, { value: inspect(int(0)) }) {
	describe(): string {
		return `stale:${this.value}`;
	}
}
