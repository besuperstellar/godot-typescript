import { Label, Node, onready, script } from 'godot';

// Onready fields are set just before _ready runs.
export default class ReadyFields extends script(Node, { child: onready('Child'), label: onready('Child/Label', Label) }) {
	seenInReady: unknown[] = [];

	override _ready(): void {
		this.seenInReady = [this.child.name, this.label instanceof Label];
	}
}
