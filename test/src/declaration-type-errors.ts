import { Color, edit, float, GradientTexture2D, inspect, inspect_enum, inspect_range, Node, Node2D, Rect2, type Rpcs, script, signal, string, Texture2D, type ToolButtons, Vector2, Vector3 } from 'godot';
// @ts-expect-error FIELDS, the key of a value type's fields for edit(), stays inside the godot module
import type { FIELDS } from 'godot';

// tsc must report each line below @ts-expect-error, each in its own builder or script() call so that one failing
// overload can't hide another. The export strips this file too; nothing loads it.
export default class DeclarationTypeErrors extends script(Node2D, {
	speed: inspect(2.5),
	icon: inspect(Texture2D),
	gait: inspect_enum('walk', 'run'),
	valued: inspect_enum('Walk:0', 'Run:1'),
	hit: signal(['damage', float], ['source', string]),
}) {
	misuse(): void {
		// @ts-expect-error a float property read as a string
		const speed: string = this.speed;
		// @ts-expect-error a resource property used without a null check
		this.icon.get_width();
		// @ts-expect-error an enum property assigned a value outside its names
		this.gait = 'fly';
		// @ts-expect-error an int enum assigned a string
		this.valued = 'Walk';
		// @ts-expect-error a signal emitted with a wrong argument type
		this.hit.emit('3', 'spike');
		// @ts-expect-error a signal emitted with a missing argument
		this.hit.emit(3);
		// @ts-expect-error a signal field assigned
		this.hit = this.hit;
		void speed;
	}
}

export class MissingRpcMethod extends script(Node, {}) {
	// @ts-expect-error static rpc naming a method the class doesn't have
	static rpc = { missing: {} } satisfies Rpcs<MissingRpcMethod>;
}

export class MissingButtonMethod extends script(Node, {}, { tool: true }) {
	// @ts-expect-error a button pressing a method the class doesn't have
	static buttons = { go: { text: 'Go', press: 'missing' } } satisfies ToolButtons<MissingButtonMethod>;
}

export function refusedDeclarations(): void {
	// @ts-expect-error a range hint GDScript doesn't have
	inspect_range(0, 1, 0.1, 'or_bigger');
	// @ts-expect-error a value that isn't a declaration
	script(Node, { speed: 120 });
	// @ts-expect-error a resource default that isn't a res:// or uid:// path
	inspect(Texture2D, { default: 'gem.tres' });
	// @ts-expect-error a path default on a node picker
	inspect(Node2D, { default: 'res://x.tscn' });
	// @ts-expect-error an engine object as a default
	inspect(new GradientTexture2D());
	// @ts-expect-error an engine object inside a default
	inspect([new GradientTexture2D()]);
	// @ts-expect-error an engine object as a resource default
	inspect(Texture2D, { default: new GradientTexture2D() });
	// @ts-expect-error a name as the default of names with values, whose property is an int
	inspect_enum('Walk:0', 'Run:1', { default: 'Run:1' });
}

export function refusedValueShortcuts(v: Vector2, rect: Rect2, color: Color): void {
	// @ts-expect-error with() of a field the type doesn't have
	v.with({ a: 0 });
	// @ts-expect-error with() of a field given the wrong type
	v.with({ x: '1' });
	// @ts-expect-error with() of a method
	v.with({ add: 1 });
	// @ts-expect-error with() of a derived field given the wrong type
	rect.with({ end: 3 });
	// @ts-expect-error a Color's with() of a vector's field
	color.with({ x: 1 });
}

export class EditedFields extends script(Node2D, {}) {
	target: Vector2 | null = null;
	either: Vector2 | Vector3 = new Vector2();
	own = new Vector2();

	allowed(): void {
		edit(this).position((p) => {
			p.x += 1;
			p.y += 1;
		});
		edit(this).own((o) => {
			o.x = 2;
		});
		edit(this).target((t) => {
			t.x = 0;
		});
		edit(this).either((e) => {
			e.x = 1;
		});
		edit(this).transform((t) => {
			t.origin.x = 2;
		});
		edit(this).transform((t) => {
			t.origin = this.own;
		});
		edit(this).position((p) => (p.x += 1));
	}

	refused(other: Node2D, later: () => Promise<void>): void {
		// @ts-expect-error edit() of a field without a block
		edit(this).position.x += 1;
		// @ts-expect-error edit() of a misspelt property
		edit(this).positon((p) => void p);
		edit(this).position((p) => {
			// @ts-expect-error edit() of a field the value doesn't have
			p.z = 1;
			// @ts-expect-error edit() of a field given the wrong type
			p.x = '1';
			// @ts-expect-error a value method called on edit()'s block parameter
			p.add(this.own);
			// @ts-expect-error edit()'s block parameter stored where a value goes
			this.own = p;
			// @ts-expect-error edit()'s block parameter passed where a value goes
			other.translate(p);
		});
		edit(this).name((n) => {
			// @ts-expect-error edit()'s block parameter used for a property that holds no value
			void n.length;
		});
		// @ts-expect-error edit() of a value
		edit(this.transform).origin((o) => void (o.x = 1));
		// @ts-expect-error edit()'s result used
		const moved: Vector2 = edit(this).position((p) => void (p.x = 1));
		// @ts-expect-error an edit() block that returns a value
		edit(this).position(() => new Vector2(0, 0));
		// @ts-expect-error an async edit() block
		edit(this).position(async (p) => {
			await later();
			p.x = 1;
		});
		void moved;
	}
}
