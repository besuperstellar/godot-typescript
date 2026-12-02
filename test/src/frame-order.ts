import { Engine, Node } from 'godot';

// What the nodes of this class did, and when: the suite's frameOrder step reads it.
export const events: string[] = [];

export default class FrameOrder extends Node {
	queuesInProcess = false;
	recording = false;

	override _ready(): void {
		const frame = Engine.get_process_frames();
		void Promise.resolve().then(() => events.push(`${this.name} ready callback ${frame}`));
	}

	override _process(): void {
		if (!this.recording) return;
		const frame = Engine.get_process_frames();
		events.push(`${this.name} process ${frame}`);
		if (this.queuesInProcess) void Promise.resolve().then(() => events.push(`${this.name} callback ${frame}`));
	}
}
