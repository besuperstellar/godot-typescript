import { float, inspect, Node, type Rpcs, script, signal } from 'godot';

// Godot asks about this script with no instance of it: the suite checks that constructions stays 0.
export let constructions = 0;

export default class Unconstructed extends script(Node, { power: inspect(3.5), fired: signal(['strength', float]) }, { tool: true }) {
	static rpc = { fire: { mode: 'any_peer' } } satisfies Rpcs<Unconstructed>;

	constructor() {
		super();
		constructions += 1;
	}

	fire(): void {}
}
