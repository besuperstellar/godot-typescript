import { AnimationLibrary, AnimationPlayer, Node2D, RenderingServer, script, ShaderMaterial, signal, Sprite2D, Texture2D, Time, Tween, Vector2 } from 'godot';
import BenchBunny, { ANIMATION_KINDS, PLAYER, SHADER, SIGNAL, counts, land } from './bunny.ts';

// BunnyMark's bunnies in TypeScript, for test/bunnymark/harness.gd: a script on every bunny (per-node), or this
// node moving plain Sprite2Ds (manager). test/bunnymark/bunnies_gd.gd is the same in GDScript.

const GRAVITY = 500;
const STEP = 1 / 60;
const WIDTH = 1920;
const HEIGHT = 1080;
const WEAKEST_BOUNCE = 400;

export default class BunnyMarkBunnies extends script(Node2D, { landed: signal(['bunny', Sprite2D]) }) {
	mode = 'per-node';
	count = 0;
	seedState = 12345;
	kinds = 0;
	signalsReceived = 0;
	landingXTotal = 0;
	sprites: Sprite2D[] = [];
	bunnies: BenchBunny[] = [];
	players: (AnimationPlayer | null)[] = [];
	tweens: (Tween | null)[] = [];
	positions = new Float64Array(0);
	velocities = new Float64Array(0);
	kicks = new Float64Array(0);

	// The signal animation's listener: every bounce reaches it with its bunny.
	readonly onLanded = (bunny: Sprite2D): void => {
		this.signalsReceived += 1;
		this.landingXTotal += bunny.position.x;
	};

	random(): number {
		this.seedState = (this.seedState * 16807) % 2147483647;
		return this.seedState / 2147483647;
	}

	setup(mode: string, count: number, texture: Texture2D, library: AnimationLibrary, material: ShaderMaterial, animations: string): void {
		this.mode = mode;
		this.count = count;
		this.kinds = ANIMATION_KINDS[animations] ?? 0;
		this.positions = new Float64Array(count * 2);
		this.velocities = new Float64Array(count * 2);
		this.kicks = new Float64Array(count);
		if (mode === 'manager' && this.kinds & SIGNAL) this.connect('landed', this.onLanded);
		for (let i = 0; i < count; i++) {
			const velocityX = this.random() * 400 - 200;
			const velocityY = this.random() * 200 - 100;
			const x = this.random() * WIDTH;
			const y = this.random() * HEIGHT * 0.5;
			const speed = 0.5 + this.random();
			const offset = this.random();
			const kick = 400 + this.random() * 400;
			this.kicks[i] = kick;
			let sprite: Sprite2D;
			let bunny: BenchBunny | null = null;
			if (mode === 'per-node') {
				bunny = new BenchBunny();
				bunny.x = x;
				bunny.y = y;
				bunny.velocityX = velocityX;
				bunny.velocityY = velocityY;
				bunny.kick = kick;
				bunny.kinds = this.kinds;
				if (this.kinds & SIGNAL) bunny.connect('landed', this.onLanded);
				this.bunnies.push(bunny);
				sprite = bunny;
			} else {
				sprite = new Sprite2D();
				this.positions[i * 2] = x;
				this.positions[i * 2 + 1] = y;
				this.velocities[i * 2] = velocityX;
				this.velocities[i * 2 + 1] = velocityY;
			}
			sprite.texture = texture;
			sprite.position = new Vector2(x, y);
			if (this.kinds & SHADER) sprite.material = material.duplicate() as ShaderMaterial;
			this.add_child(sprite);
			this.sprites.push(sprite);
			let player: AnimationPlayer | null = null;
			if (this.kinds & PLAYER) {
				player = new AnimationPlayer();
				player.add_animation_library('', library);
				sprite.add_child(player);
				player.speed_scale = speed;
				player.play('wobble');
				player.seek(offset, true);
			}
			this.players.push(player);
			this.tweens.push(null);
			if (bunny) bunny.player = player;
		}
	}

	step(): void {
		counts.now += STEP;
		if (this.kinds & SHADER) RenderingServer.global_shader_parameter_set('bunnymark_now', counts.now);
		if (this.mode !== 'manager') return;
		const positions = this.positions;
		const velocities = this.velocities;
		const sprites = this.sprites;
		for (let i = 0; i < this.count; i++) {
			const at = i * 2;
			let velocityX = velocities[at] ?? 0;
			let velocityY = (velocities[at + 1] ?? 0) + GRAVITY * STEP;
			let x = (positions[at] ?? 0) + velocityX * STEP;
			let y = (positions[at + 1] ?? 0) + velocityY * STEP;
			const sprite = sprites[i];
			if (!sprite) continue;
			if (x > WIDTH) {
				velocityX = -Math.abs(velocityX);
				x = WIDTH;
			} else if (x < 0) {
				velocityX = Math.abs(velocityX);
				x = 0;
			}
			if (y > HEIGHT) {
				velocityY = -0.85 * Math.abs(velocityY);
				if (velocityY > -WEAKEST_BOUNCE) velocityY = -(this.kicks[i] ?? 0);
				y = HEIGHT;
				this.tweens[i] = land(sprite, this.tweens[i] ?? null, this.kinds, this.players[i] ?? null, this);
			} else if (y < 0) {
				velocityY = 0;
				y = 0;
			}
			velocities[at] = velocityX;
			velocities[at + 1] = velocityY;
			positions[at] = x;
			positions[at + 1] = y;
			sprite.set_position(new Vector2(x, y));
		}
	}

	checksum(): number {
		let total = 0;
		if (this.mode === 'per-node') {
			for (const bunny of this.bunnies) {
				total += bunny.x;
				total += bunny.y;
			}
			return total;
		}
		for (let i = 0; i < this.count; i++) {
			total += this.positions[i * 2] ?? 0;
			total += this.positions[i * 2 + 1] ?? 0;
		}
		return total;
	}

	counters(): { bounces: number; tweens_created: number; timers_fired: number; signals_received: number } {
		return { bounces: counts.bounces, tweens_created: counts.tweensCreated, timers_fired: counts.timersFired, signals_received: this.signalsReceived };
	}

	bump(x: number): number {
		return x + 1;
	}

	probe(target: Node2D, iterations: number): Record<string, number> {
		let started = Time.get_ticks_usec();
		let read = Vector2.ZERO;
		for (let i = 0; i < iterations; i++) read = target.position;
		const getPosition = Time.get_ticks_usec() - started + read.x * 0;
		started = Time.get_ticks_usec();
		for (let i = 0; i < iterations; i++) target.position = new Vector2(i, 0);
		const setPosition = Time.get_ticks_usec() - started;
		started = Time.get_ticks_usec();
		let children = 0;
		for (let i = 0; i < iterations; i++) children += target.get_child_count();
		const getChildCount = Time.get_ticks_usec() - started + children * 0;
		started = Time.get_ticks_usec();
		for (let i = 0; i < iterations; i++) target.create_tween()?.kill();
		const createTween = Time.get_ticks_usec() - started;
		const scale = 1000 / iterations;
		return {
			get_position: getPosition * scale,
			set_position: setPosition * scale,
			get_child_count: getChildCount * scale,
			create_tween: createTween * scale,
		};
	}
}
