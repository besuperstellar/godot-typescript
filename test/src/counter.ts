import { RefCounted } from 'godot';

export default class Counter extends RefCounted {
	count = 0;

	bump(): number {
		this.count += 1;
		return this.count;
	}
}
