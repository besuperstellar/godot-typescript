import { inspect, Node, script } from 'godot';

// A field initialiser that contradicts the declared default: reported once, by the first instance the engine makes.
export default class ContradictingInitializer extends script(Node, { speed: inspect(120) }) {
	override speed = 5;
}
