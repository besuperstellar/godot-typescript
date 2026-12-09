import { Node2D, script } from 'godot';

export class SpawnPoint extends script(Node2D, {}, { tool: true, icon: 'res://icon.svg' }) {
	override _ready(): void {
		this.editor_interface?.get_selection()?.add_node(this);
		const editor = this.editor_interface;
		if (editor !== null) editor.get_selection()?.clear();
		// @ts-expect-error: the guard forgotten, so a game would read null
		this.editor_interface.get_editor_scale();
	}
}

export class SpawnPointChild extends script(SpawnPoint, {}) {
	override _ready(): void {
		this.editor_interface?.edit_node(this);
	}
}

export class Enemy extends script(Node2D, {}) {
	override _ready(): void {
		// @ts-expect-error: only a tool script has editor_interface
		void this.editor_interface;
	}
}

export class Untooled extends script(Node2D, {}, { tool: false }) {
	override _ready(): void {
		// @ts-expect-error: tool: false has none either
		void this.editor_interface;
	}
}
