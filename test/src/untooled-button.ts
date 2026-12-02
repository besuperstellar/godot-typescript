import { Node, script, type ToolButtons } from 'godot';

// A tool button in a script without { tool: true }: reported with GDScript's message, and the script gets no button.
export default class UntooledButton extends script(Node, {}) {
	static buttons = { shout: { text: 'Shout', press: 'shout' } } satisfies ToolButtons<UntooledButton>;

	shout(): void {}
}
