import { inspect, int, type Rpcs, script, signal } from 'godot';
import Declared from './declared.ts';

// A subclass declares speed again, which keeps its place with the new default, and adds a property, a signal and an rpc.
export default class DeclaredChild extends script(Declared, { speed: inspect(50), extra: inspect(int(7)), healed: signal() }) {
	static rpc = { heal: { mode: 'any_peer' } } satisfies Rpcs<DeclaredChild>;

	heal(): void {}
}
