import { Node } from 'godot';

export default class Guarded extends Node {
	#health = 10;
	setterCalls = 0;

	get health(): number {
		return this.#health;
	}

	set health(value: number) {
		this.setterCalls += 1;
		this.#health = Math.max(0, value);
	}

	get doubled(): number {
		return this.#health * 2;
	}
}
