import { inspect, int, Resource, script } from 'godot';

// A second scripted resource class, held by test/threads/nested.tscn's resources.
export default class ThreadedNest extends script(Resource, { depth: inspect(int(0)), child: inspect(Resource) }) {
	describe(): string {
		return `nest:${this.depth}`;
	}
}
