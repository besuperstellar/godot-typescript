import { Button, CenterContainer, Control, Label, VBoxContainer } from 'godot';

function stepsTaken(clicks: number): number {
	let steps = 0;
	for (let click = 1; click <= clicks; click += 1) {
		steps += click;
	}
	return steps;
}

async function settled(value: number): Promise<number> {
	await Promise.resolve();
	return value;
}

export default class DebuggerDemo extends Control {
	clicks = 0;
	label = new Label();

	override _ready(): void {
		const center = new CenterContainer();
		center.set_anchors_and_offsets_preset(Control.PRESET_FULL_RECT);
		const column = new VBoxContainer();
		this.label.text = 'Click the button';
		this.label.add_theme_font_size_override('font_size', 48);
		const button = new Button();
		button.text = 'Count';
		button.add_theme_font_size_override('font_size', 48);
		button.connect('pressed', () => void this.count());
		column.add_child(this.label);
		column.add_child(button);
		center.add_child(column);
		this.add_child(center);
		console.log('demo ready: set a breakpoint in count() and click the button');
	}

	async count(): Promise<void> {
		this.clicks += 1;
		const steps = stepsTaken(this.clicks);
		const shown = await settled(steps);
		this.label.text = `${this.clicks} clicks, ${shown} steps`;
		console.log(`clicked ${this.clicks} times`);
	}
}
