import { inspect, Node, Resource, script } from 'godot';
import ThreadedData from './threaded-data.ts';

// A node whose inspected `data` holds a resource the background load set up.
export default class ThreadedHolder extends script(Node, { data: inspect(Resource) }) {
	data_was_script_object = false;

	override _ready(): void {
		this.data_was_script_object = this.data instanceof ThreadedData;
	}
}
