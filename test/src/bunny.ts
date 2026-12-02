import { float, inspect, Node2D, script, signal, Vector2 } from 'godot';

export default class Bunny extends script(Node2D, { speed: inspect(2.5), label: inspect('bunny'), hopped: signal(['height', float]) }) {
	frames = 0;
	readyCalls = 0;

	override _ready(): void {
		this.readyCalls += 1;
	}

	override _process(): void {
		this.frames += 1;
	}

	hop(height: number): number {
		this.position = this.position.add(new Vector2(0, -height));
		this.emit_signal('hopped', height);
		return height * this.speed;
	}

	explode(): void {
		throw new Error('bunny exploded');
	}
}
