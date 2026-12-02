import { AnimationPlayer, Color, GodotObject, ShaderMaterial, script, signal, Sprite2D, Tween, Vector2 } from 'godot';

// A bunny with a script of its own (per-node mode), and the landing both modes share (land), in TypeScript.
// test/bunnymark/bunny_gd.gd is the same in GDScript.

const GRAVITY = 500;
const STEP = 1 / 60;
const WIDTH = 1920;
const HEIGHT = 1080;
const SQUASH = new Vector2(1.25, 0.75);
const FLASH = new Color(1, 0.7, 0.75);
const WEAKEST_BOUNCE = 400;
const SETTLE_S = 0.1;
export const TWEEN = 1;
export const PLAYER = 2;
export const TIMER = 4;
export const SIGNAL = 8;
export const SHADER = 16;
export const ANIMATION_KINDS: Record<string, number> = { none: 0, tween: TWEEN, player: PLAYER, timer: TIMER, signal: SIGNAL, shader: SHADER, all: TWEEN | PLAYER | TIMER | SIGNAL | SHADER };

// `now` is the shader animation's clock (bunnymark_now), which the bunnies advance by STEP each frame.
export const counts = { bounces: 0, tweensCreated: 0, timersFired: 0, now: 0 };

export function land(bunny: Sprite2D, previous: Tween | null, kinds: number, player: AnimationPlayer | null, emitter: GodotObject): Tween | null {
	counts.bounces += 1;
	let created: Tween | null = null;
	if (kinds & TWEEN) {
		if (previous?.is_valid()) previous.kill();
		created = bunny.create_tween();
		created?.tween_property(bunny, 'scale', SQUASH, 0.06);
		created?.parallel()?.tween_property(bunny, 'modulate', FLASH, 0.06);
		created?.tween_property(bunny, 'scale', Vector2.ONE, 0.14)?.set_trans(Tween.TRANS_BACK);
		created?.parallel()?.tween_property(bunny, 'modulate', Color.WHITE, 0.14);
		counts.tweensCreated += 1;
	}
	if (player) {
		player.play('land');
		player.queue('wobble');
	}
	if (kinds & TIMER) void settle(bunny);
	if (kinds & SIGNAL) emitter.emit_signal('landed', bunny);
	if (kinds & SHADER) (bunny.material as ShaderMaterial | null)?.set_shader_parameter('landed_at', counts.now);
	return created;
}

// The timer animation: SETTLE_S after landing, the bunny turns round. The connection is one-shot, as GDScript's
// await is: the timer holds the function, whose closure reaches the timer's wrapper, so a connection that stayed
// would keep the timer alive for good.
async function settle(bunny: Sprite2D): Promise<void> {
	const timer = bunny.get_tree()?.create_timer(SETTLE_S);
	if (!timer) return;
	await new Promise<void>((resolve) => {
		timer.connect('timeout', () => resolve(), GodotObject.CONNECT_ONE_SHOT);
	});
	bunny.flip_h = !bunny.flip_h;
	counts.timersFired += 1;
}

export default class BenchBunny extends script(Sprite2D, { landed: signal(['bunny', Sprite2D]) }) {
	x = 0;
	y = 0;
	velocityX = 0;
	velocityY = 0;
	kick = 0;
	kinds = 0;
	player: AnimationPlayer | null = null;
	tween: Tween | null = null;

	override _process(): void {
		this.velocityY += GRAVITY * STEP;
		this.x += this.velocityX * STEP;
		this.y += this.velocityY * STEP;
		if (this.x > WIDTH) {
			this.velocityX = -Math.abs(this.velocityX);
			this.x = WIDTH;
		} else if (this.x < 0) {
			this.velocityX = Math.abs(this.velocityX);
			this.x = 0;
		}
		if (this.y > HEIGHT) {
			this.velocityY = -0.85 * Math.abs(this.velocityY);
			if (this.velocityY > -WEAKEST_BOUNCE) this.velocityY = -this.kick;
			this.y = HEIGHT;
			this.tween = land(this, this.tween, this.kinds, this.player, this);
		} else if (this.y < 0) {
			this.velocityY = 0;
			this.y = 0;
		}
		this.position = new Vector2(this.x, this.y);
	}
}
