import { inspect, int, Node, script, signal } from 'godot';

// The declared defaults and signals are installed before the class's own field initialisers run.
export default class FieldInitializers extends script(Node, { count: inspect(int(3)), hit: signal() }) {
	doubled = this.count * 2;
	hitName = this.hit.name;
}
