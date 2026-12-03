import { CharacterBody2D, Control, edit, type GodotObject, MultiMesh, Node, Node2D, Node3D, OggPacketSequence, ShaderMaterial, Sprite2D, Time, Transform2D, Vector2, Vector2i } from 'godot';

type Change = (dx: number, dy: number) => void;

// The edit() operations, each beside the same change by hand: dx is 1 or -1 and dy 0.5 or -0.5, so every call writes.
function updateVector2(node: Node2D, dx: number, dy: number): void {
	node.position = node.position.add(new Vector2(dx, dy));
}
function editVector2(node: Node2D, dx: number, dy: number): void {
	edit(node).position((p) => {
		p.x += dx;
		p.y += dy;
	});
}
function updateFour(node: Node2D, sprite: Sprite2D, dx: number, dy: number): void {
	node.position = node.position.add(new Vector2(dx, dy));
	node.scale = node.scale.add(new Vector2(dy, dx));
	sprite.position = sprite.position.add(new Vector2(dy, dx));
	sprite.modulate = sprite.modulate.with({ a: 0.5 + dy });
}
function editFour(node: Node2D, sprite: Sprite2D, dx: number, dy: number): void {
	edit(node).position((p) => {
		p.x += dx;
		p.y += dy;
	});
	edit(node).scale((s) => {
		s.x += dy;
		s.y += dx;
	});
	edit(sprite).position((p) => {
		p.x += dy;
		p.y += dx;
	});
	edit(sprite).modulate((m) => {
		m.a = 0.5 + dy;
	});
}
// frame_coords stays inside the sprite's 8 by 8 sheet: x steps out and back.
function updateVector2i(sprite: Sprite2D, dx: number): void {
	const c = sprite.frame_coords;
	sprite.frame_coords = new Vector2i(c.x + dx, c.y - dx);
}
function editVector2i(sprite: Sprite2D, dx: number): void {
	edit(sprite).frame_coords((c) => {
		c.x += dx;
		c.y -= dx;
	});
}
function updateDerived(node: Node2D, dy: number): void {
	node.modulate = node.modulate.with({ h: 0.5 + dy * 0.2 });
}
function editDerived(node: Node2D, dy: number): void {
	edit(node).modulate((m) => {
		m.h = 0.5 + dy * 0.2;
	});
}
function updateNested(node: Node2D, dx: number): void {
	const t = node.transform;
	node.transform = t.with({ ox: t.ox + dx });
}
function editNested(node: Node2D, dx: number): void {
	edit(node).transform((t) => {
		t.origin.x += dx;
	});
}
function updateInsideUpdate(body: CharacterBody2D, dx: number): void {
	const p = body.position;
	const v = body.velocity;
	const velocity = new Vector2(v.x, v.y + dx);
	body.velocity = velocity;
	body.position = new Vector2(p.x + velocity.x * 0.01, p.y + velocity.y * 0.01);
}
function editInsideEdit(body: CharacterBody2D, dx: number): void {
	edit(body).position((p) => {
		edit(body).velocity((v) => {
			v.y += dx;
			p.x += v.x * 0.01;
			p.y += v.y * 0.01;
		});
	});
}

// What a game's other edits leave behind: edit() run on other classes and properties before any timing.
function editOthers(): GodotObject[] {
	const others = [new Node2D(), new Sprite2D(), new Control(), new Node3D(), new CharacterBody2D()] as const;
	for (let at = 0; at < 20_000; at++) {
		edit(others[0]).scale((s) => void (s.x += 1));
		edit(others[0]).modulate((m) => void (m.a = 0.5));
		edit(others[1]).offset((o) => void (o.y += 1));
		edit(others[1]).position((p) => void (p.y += 1));
		edit(others[2]).size((s) => void (s.x += 1));
		edit(others[3]).position((p) => void (p.z += 1));
		edit(others[4]).velocity((v) => void (v.x += 1));
	}
	return [...others];
}

export default class OperationsBench extends Node {
	processed = 0;

	bump(x: number): number {
		return x + 1;
	}

	override _process(_delta: number): void {
		this.processed++;
	}

	run(node: Node2D, n: number): Record<string, number> {
		const now = (): number => Time.get_ticks_usec();
		const result: Record<string, number> = {};
		let started = now();
		for (let i = 0; i < n; i++) Time.get_ticks_usec();
		result.static_call_no_args = now() - started;
		started = now();
		for (let i = 0; i < n; i++) node.get_child_count();
		result.instance_call_returns_int = now() - started;
		started = now();
		for (let i = 0; i < n; i++) node.set_rotation(i * 0.001);
		result.instance_call_float_arg = now() - started;
		started = now();
		for (let i = 0; i < n; i++) node.rotation = i * 0.001;
		result.property_set_float = now() - started;
		started = now();
		for (let i = 0; i < n; i++) node.set_position(new Vector2(i, 0));
		result.instance_call_vector2_arg = now() - started;
		started = now();
		for (let i = 0; i < n; i++) node.position = new Vector2(i, 0);
		result.property_set_vector2 = now() - started;
		started = now();
		let sum = 0;
		for (let i = 0; i < n; i++) sum += node.get_position().x;
		result.instance_call_returns_vector2 = now() - started;
		started = now();
		for (let i = 0; i < n; i++) sum += node.position.x;
		result.property_get_vector2 = now() - started;
		started = now();
		let v = new Vector2(0, 0);
		const step = new Vector2(1, 2);
		for (let i = 0; i < n; i++) v = v.add(step.multiply(0.5));
		result.vector_math = now() - started;
		started = now();
		let total = 0;
		for (let i = 0; i < n * 10; i++) total += i * 0.5;
		result.pure_loop_x10 = now() - started;
		if (sum < 0 || v.x < 0 || total < 0) result.never = 1;
		return result;
	}

	namedCalls(node: Node2D, n: number): Record<string, number> {
		const now = (): number => Time.get_ticks_usec();
		const result: Record<string, number> = {};
		const material = new ShaderMaterial();
		if (!node.has_user_signal('landed')) node.add_user_signal('landed');
		let found = 0;
		let started = now();
		for (let i = 0; i < n; i++) material.set_shader_parameter('landed_at', i);
		result.name_set_shader_parameter = now() - started;
		started = now();
		for (let i = 0; i < n; i++) node.emit_signal('landed', node);
		result.name_emit_signal = now() - started;
		started = now();
		for (let i = 0; i < n; i++) node.call('get_child_count');
		result.name_call = now() - started;
		started = now();
		for (let i = 0; i < n; i++) if (node.has_method('get_child_count')) found++;
		result.name_has_method = now() - started;
		started = now();
		for (let i = 0; i < n; i++) node.set('rotation', i * 0.001);
		result.name_set = now() - started;
		started = now();
		for (let i = 0; i < n; i++) if (node.get('rotation') !== null) found++;
		result.name_get = now() - started;
		started = now();
		for (let i = 0; i < n; i++) if (node.get_node_or_null('.') !== null) found++;
		result.name_get_node = now() - started;
		if (found < 0) result.never = 1;
		return result;
	}

	packedInt64RoundTrip(n: number): number {
		const sequence = new OggPacketSequence();
		const positions = new BigInt64Array(1024);
		for (let i = 0; i < positions.length; i++) positions[i] = BigInt(i);
		let kept = 0;
		const started = Time.get_ticks_usec();
		for (let i = 0; i < n; i++) {
			sequence.set_packet_granule_positions(positions);
			kept += sequence.get_packet_granule_positions().length;
		}
		return kept < 0 ? -1 : Time.get_ticks_usec() - started;
	}

	speed = 2;
	cell = new Vector2i(3, 3);

	moveBySpeed(node: Node2D, dx: number): void {
		edit(node).position((p) => {
			p.x += this.speed * dx;
		});
	}

	moveBySpeedByHand(node: Node2D, dx: number): void {
		const p = node.position;
		node.position = new Vector2(p.x + this.speed * dx, p.y);
	}

	moveCell(dx: number): void {
		edit(this).cell((c) => {
			c.x += dx;
			c.y -= dx;
		});
	}

	moveCellByHand(dx: number): void {
		const c = this.cell;
		this.cell = new Vector2i(c.x + dx, c.y - dx);
	}

	// Each edit against the same change by hand, timed in alternating rounds in one process: identical code timed in
	// separate runs disagreed by up to 2 ns, and in rounds swapped each time by 0.3 ns. Each value is [by hand, edit(),
	// the median of the rounds' differences], in ns a call.
	editPairs(): Record<string, number[]> {
		const others = editOthers();
		const node = new Node2D();
		const sprite = new Sprite2D();
		sprite.hframes = 8;
		sprite.vframes = 8;
		sprite.frame_coords = new Vector2i(3, 3);
		const body = new CharacterBody2D();
		const pairs: Record<string, [Change, Change]> = {
			edit_vector2: [(dx, dy) => updateVector2(node, dx, dy), (dx, dy) => editVector2(node, dx, dy)],
			edit_vector2i: [(dx) => updateVector2i(sprite, dx), (dx) => editVector2i(sprite, dx)],
			edit_vector2i_field: [(dx) => this.moveCellByHand(dx), (dx) => this.moveCell(dx)],
			edit_reading_this: [(dx) => this.moveBySpeedByHand(node, dx), (dx) => this.moveBySpeed(node, dx)],
			edit_four: [(dx, dy) => updateFour(node, sprite, dx, dy), (dx, dy) => editFour(node, sprite, dx, dy)],
			edit_derived: [(_dx, dy) => updateDerived(node, dy), (_dx, dy) => editDerived(node, dy)],
			edit_nested: [(dx) => updateNested(node, dx), (dx) => editNested(node, dx)],
			edit_inside_edit: [(dx) => updateInsideUpdate(body, dx), (dx) => editInsideEdit(body, dx)],
		};
		const result: Record<string, number[]> = {};
		for (const [name, [byHand, edited]] of Object.entries(pairs)) result[name] = timedPair(byHand, edited);
		for (const each of [node, sprite, body, ...others]) each.free();
		return result;
	}

	// Microseconds for the first edit of a property no editable class has a method for yet: the compile of its method,
	// and a read, a block and an assignment that take well under one.
	editCompiles(): Record<string, number> {
		const node = new Node2D();
		const result: Record<string, number> = {};
		const timed = (name: string, first: () => void): void => {
			const started = Time.get_ticks_usec();
			first();
			result[name] = Time.get_ticks_usec() - started;
		};
		timed('global_position', () => edit(node).global_position((p) => void (p.x += 1)));
		timed('self_modulate', () => edit(node).self_modulate((m) => void (m.a = 0.5)));
		timed('global_transform', () => edit(node).global_transform((t) => void (t.ox += 1)));
		timed('global_scale', () => edit(node).global_scale((s) => void (s.y += 1)));
		node.free();
		return result;
	}

	// Four changes by hand to a Node2D and a Sprite2D, and a read of position, in a process that never edits (edits
	// false) or in one where the two timed objects were edited once and two others of their classes, never edited, go
	// through the same properties. An object given a property at its first edit would differ in shape from the others,
	// and the layer's accessors, shared by both, would slow down; with every object made with the slot, the two agree.
	mixedObjects(edits: boolean): Record<string, number> {
		const node = new Node2D();
		const sprite = new Sprite2D();
		const freshNode = new Node2D();
		const freshSprite = new Sprite2D();
		if (edits) {
			edit(node).position((p) => void (p.x += 1));
			edit(sprite).position((p) => void (p.x += 1));
		}
		for (let at = 0; at < 20_000; at++) {
			freshNode.position = freshNode.position.add(new Vector2(at & 1 ? 1 : -1, 0));
			freshNode.scale = freshNode.scale.add(new Vector2(0, 0));
			freshSprite.position = freshSprite.position.add(new Vector2(at & 1 ? 1 : -1, 0));
			freshSprite.modulate = freshSprite.modulate.with({ a: 0.5 });
		}
		let sum = 0;
		const result = {
			update_four: timedAlone((dx, dy) => {
				node.position = node.position.add(new Vector2(dx, dy));
				node.scale = node.scale.add(new Vector2(dy, dx));
				sprite.position = sprite.position.add(new Vector2(dy, dx));
				sprite.modulate = sprite.modulate.with({ a: 0.5 + dy });
			}),
			property_get_vector2: timedAlone((dx) => {
				sum += node.position.x + dx;
			}),
		};
		for (const each of [node, sprite, freshNode, freshSprite]) each.free();
		return sum < 0 && sum > 0 ? {} : result;
	}

	multimesh(mesh: MultiMesh, count: number, frames: number): Record<string, number> {
		mesh.instance_count = 0;
		mesh.transform_format = MultiMesh.TRANSFORM_2D;
		mesh.instance_count = count;
		const result: Record<string, number> = {};
		let started = Time.get_ticks_usec();
		for (let frame = 0; frame < frames; frame++) for (let i = 0; i < count; i++) mesh.set_instance_transform_2d(i, Transform2D.from_rotation(0, new Vector2(i, frame)));
		result.per_instance_calls = (Time.get_ticks_usec() - started) / frames;
		const buffer = new Float32Array(count * 8);
		started = Time.get_ticks_usec();
		for (let frame = 0; frame < frames; frame++) {
			for (let i = 0; i < count; i++) {
				const at = i * 8;
				buffer[at] = 1;
				buffer[at + 1] = 0;
				buffer[at + 3] = i;
				buffer[at + 4] = 0;
				buffer[at + 5] = 1;
				buffer[at + 7] = frame;
			}
			mesh.set_buffer(buffer);
		}
		result.one_bulk_write = (Time.get_ticks_usec() - started) / frames;
		return result;
	}
}

function timedRound(run: Change): number {
	const started = Time.get_ticks_usec();
	for (let at = 0; at < 100_000; at++) run(at & 1 ? 1 : -1, at & 2 ? 0.5 : -0.5);
	return ((Time.get_ticks_usec() - started) * 1000) / 100_000;
}

function median(values: readonly number[]): number {
	return [...values].sort((a, b) => a - b)[values.length >> 1] ?? 0;
}

function timedPair(byHand: Change, edited: Change): number[] {
	for (let at = 0; at < 10; at++) {
		timedRound(byHand);
		timedRound(edited);
	}
	const byHandTimes: number[] = [];
	const editedTimes: number[] = [];
	for (let round = 0; round < 40; round++) {
		if (round % 2 === 0) {
			byHandTimes.push(timedRound(byHand));
			editedTimes.push(timedRound(edited));
		} else {
			editedTimes.push(timedRound(edited));
			byHandTimes.push(timedRound(byHand));
		}
	}
	return [median(byHandTimes), median(editedTimes), median(editedTimes.map((time, at) => time - (byHandTimes[at] ?? 0)))];
}

function timedAlone(run: Change): number {
	for (let at = 0; at < 10; at++) timedRound(run);
	return median(Array.from({ length: 40 }, () => timedRound(run)));
}
