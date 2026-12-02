import { Node2D } from 'godot';

export default class Shadowed extends Node2D {
	constructor() {
		super();
		Object.defineProperty(this, 'skew', { value: 1, writable: true, enumerable: true, configurable: true });
	}
}
