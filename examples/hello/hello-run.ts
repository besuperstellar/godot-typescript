import {
	DisplayServer,
	Engine,
	evaluate_ahead,
	Input,
	InputEventKey,
	Key,
	Marshalls,
	Node,
	onready,
	PackedScene,
	print,
	RenderingServer,
	ResourceLoader,
	script,
	SubViewport,
	to_signal,
} from 'godot';
// Types only: the game's modules are evaluated by evaluate_ahead below, as a game's shell evaluates its modules.
import type Hello from './game/hello.ts';

const GAME_FOLDER = 'res://game/';
const GAME_SCENE = 'res://game/hello.tscn';
const FRAME_BUDGET = 120;
const PLAN = [
	['right', Key.KEY_RIGHT],
	['right', Key.KEY_RIGHT],
	['right', Key.KEY_RIGHT],
	['down', Key.KEY_DOWN],
	['down', Key.KEY_DOWN],
] as const;

class Stuck extends Error {}

// The hello game played with scripted keys on any target, started by main.ts when asked (`-- --scripted`, or
// `?scripted` on the web). It prints what it observes as "[hello] " lines, which the
// runner compares with expected-events.txt, and a "[hello-shot] <name> <base64 PNG>" line per screenshot when it
// renders, whose pixels the runner checks; it ends with "[hello] end". Every wait for the game has a frame budget, so
// a stuck step prints which one.
export default class HelloRun extends script(Node, {
	viewport: onready('Screen/Viewport', SubViewport),
}) {
	override async _ready(): Promise<void> {
		// A fixed frame rate gives the frame budget the same meaning everywhere: a headless editor otherwise runs
		// hundreds of frames a second, more than a step's 0.1 s takes within the budget.
		Engine.max_fps = 60;
		try {
			await this.play();
		} catch (error) {
			// A stuck step or a broken run still ends with the end line, so a runner never waits out its time limit.
			print(error instanceof Stuck ? `[hello] stuck: ${error.message}` : `[hello] failed: ${error instanceof Error ? error.stack : String(error)}`);
		}
		print('[hello] end');
		this.get_tree().quit();
	}

	private async play(): Promise<void> {
		const renders = DisplayServer.get_name() !== 'headless';
		const { evaluated, failed } = await evaluate_ahead([GAME_FOLDER]);
		const names = evaluated.map((path) => path.slice(path.lastIndexOf('/') + 1)).sort();
		print(`[hello] modules evaluated: ${names.join(', ')}`);
		print(`[hello] modules failed: ${Object.keys(failed).sort().join(', ') || 'none'}`);

		const scene = ResourceLoader.load(GAME_SCENE);
		if (!(scene instanceof PackedScene)) throw new Error(`no scene at ${GAME_SCENE}`);
		const hello = scene.instantiate() as Hello;
		this.viewport.add_child(hello);
		await this.within(to_signal(this.get_tree().process_frame), 'first frame of the game');
		const player = hello.player;
		const startGoal = hello.goal.color;
		if (renders) await this.shot('start');

		const won = to_signal(hello.won);
		const movedArguments: unknown[] = [];
		for (const [name, key] of PLAN) {
			print(`[hello] key ${name}`);
			movedArguments.push(...(await this.pressUntil(key, to_signal(player.moved), `moved after key ${name}`)));
			this.send(key, false);
			await this.within(to_signal(this.get_tree().process_frame), `frame after releasing key ${name}`);
		}
		const [moves] = await this.within(won, 'won');
		if (renders) await this.shot('won');

		print(`[hello] the player made ${player.moves} moves and rests at ${player.column},${player.row}; the goal is at ${hello.goal_column},${hello.goal_row}`);
		print(`[hello] the scene's step_seconds reached the declared field: ${player.step_seconds}`);
		print(`[hello] moved delivered ${movedArguments.length} arguments of types ${[...new Set(movedArguments.map((value) => typeof value))].join(', ')}`);
		print(`[hello] won delivered ${typeof moves} ${String(moves)}`);
		print(`[hello] the goal changed colour when reached: ${!startGoal.is_equal_approx(hello.goal.color)}`);
	}

	// A key's press or release, through Input as a device's would come, applied to Input's state at once: flushed,
	// so it doesn't wait for a display server's accumulated input.
	private send(key: Key, pressed: boolean): void {
		const event = new InputEventKey();
		event.keycode = key;
		event.physical_keycode = key;
		event.pressed = pressed;
		Input.parse_input_event(event);
		Input.flush_buffered_events();
	}

	// Presses `key` and keeps it pressed until `promise` settles (or `within` gives up), pressing it again on a frame
	// that finds it released: a window that gains or loses focus releases every pressed key
	// (Input.release_pressed_events), which an export's window does as it opens, between a press and the frame the
	// player reads it. A key pressed again while a step runs is ignored, as the player ignores keys then.
	private async pressUntil<T>(key: Key, promise: Promise<T>, what: string): Promise<T> {
		let settled = false;
		const pressing = (async (): Promise<void> => {
			while (!settled) {
				if (!Input.is_key_pressed(key)) this.send(key, true);
				await to_signal(this.get_tree().process_frame);
			}
		})();
		try {
			return await this.within(promise, what);
		} finally {
			settled = true;
			await pressing;
		}
	}

	// `promise`, or a Stuck naming `what` when it hasn't settled within FRAME_BUDGET frames.
	private async within<T>(promise: Promise<T>, what: string): Promise<T> {
		let settled = false;
		const frames = (async (): Promise<never> => {
			for (let frame = 0; frame < FRAME_BUDGET && !settled; frame++) await to_signal(this.get_tree().process_frame);
			throw new Stuck(`no ${what} in ${FRAME_BUDGET} frames`);
		})();
		frames.catch(() => {});
		try {
			return await Promise.race([promise, frames]);
		} finally {
			settled = true;
		}
	}

	// Prints the viewport as "[hello-shot] <name> <base64 PNG>" once a frame has drawn it.
	private async shot(name: string): Promise<void> {
		await this.within(to_signal(RenderingServer.frame_post_draw), `drawn frame for the ${name} screenshot`);
		const image = this.viewport.get_texture()?.get_image();
		if (!image) throw new Error(`no image of the viewport for the ${name} screenshot`);
		print(`[hello-shot] ${name} ${Marshalls.raw_to_base64(image.save_png_to_buffer())}`);
	}
}
