import { Node, script, type ToolButtons } from 'godot';

// A tool button pressing an arrow-function field, which Godot can't call: reported, and the script gets no button.
export default class ArrowButton extends script(Node, {}, { tool: true }) {
	static buttons = { go: { text: 'Go', press: 'go' } } satisfies ToolButtons<ArrowButton>;

	go = (): void => {};
}
