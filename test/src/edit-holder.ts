import { AABB, Basis, Color, edit, inspect, Node2D, Plane, Quaternion, Rect2, Rect2i, script, Transform2D, Transform3D, Vector2, Vector2i, Vector3, Vector3i, Vector4, Vector4i } from 'godot';

// The script the suite's edit() checks change: a field per value type with with(), kept in the script so the engine's
// 32-bit floats stay out of the comparisons, a declared property, an accessor that counts its reads and writes, and an
// accessor with no setter.
export default class EditHolder extends script(Node2D, { declared: inspect(new Vector2(1, 2)) }) {
	vector2 = new Vector2(1.5, -2);
	vector2i = new Vector2i(3, -3);
	vector3 = new Vector3(1.5, -2, 0.5);
	vector3i = new Vector3i(3, -3, 4);
	vector4 = new Vector4(1.5, -2, 0.5, 2.25);
	vector4i = new Vector4i(3, -3, 4, -5);
	color = Color.from_rgba8(230, 102, 25, 204);
	quaternion = Quaternion.from_euler(new Vector3(0.2, 0.9, -0.4));
	rect2 = new Rect2(1.5, -2, 4, 3);
	rect2i = new Rect2i(1, 2, 5, 3);
	plane = new Plane(0.6, 0, 0.8, 2);
	aabb = new AABB(1, -2, 3, 4, 5, 6);
	transform2d = new Transform2D(1.5, 0.3, -0.4, 2, 5, -3);
	basis = Basis.from_euler(new Vector3(0.3, -0.7, 1.1)).scaled(new Vector3(1.5, 0.8, 2));
	transform3d = new Transform3D(Basis.from_euler(new Vector3(0.3, -0.7, 1.1)), new Vector3(4, -1, 2));
	maybe: Vector2 | null = null;
	speed = 2;
	reads = 0;
	writes = 0;
	countedValue: Vector2 | Vector3 = new Vector2(1, 2);

	get counted(): Vector2 | Vector3 {
		this.reads += 1;
		return this.countedValue;
	}

	set counted(value: Vector2 | Vector3) {
		this.writes += 1;
		this.countedValue = value;
	}

	get fixed(): Vector2 {
		return new Vector2(1, 1);
	}

	// The allocation check's edits: a block that uses a parameter, and one that reads `this` too, each beside the same
	// change by hand. Each changes an engine property, so the new value leaves JavaScript and only an allocating edit
	// leaves bytes behind.
	moveByParameter(dx: number): void {
		edit(this).position((p) => {
			p.x += dx;
			p.y -= dx;
		});
	}

	moveByParameterByHand(dx: number): void {
		const p = this.position;
		this.position = new Vector2(p.x + dx, p.y - dx);
	}

	moveBySpeed(dx: number): void {
		edit(this).position((p) => {
			p.x += this.speed * dx;
			p.y -= this.speed * dx;
		});
	}

	moveBySpeedByHand(dx: number): void {
		const p = this.position;
		this.position = new Vector2(p.x + this.speed * dx, p.y - this.speed * dx);
	}
}
