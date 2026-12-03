/** The fields of T you can read, each optional and writable: what a value type's with() takes. Symbol keys are skipped, so the generated [FIELDS] member isn't one. */
export type FieldChanges<T> = { -readonly [K in keyof T as K extends symbol ? never : T[K] extends (...args: never[]) => unknown ? never : K]?: T[K] };
/** The key of the member the generator adds to each value type with with(): its writable fields, as edit()'s block sees them. Not importable. */
const FIELDS: unique symbol;
export class Vector2 {
	constructor(x?: number, y?: number);
	readonly x: number;
	readonly y: number;
	static readonly ZERO: Vector2;
	static readonly ONE: Vector2;
	static readonly LEFT: Vector2;
	static readonly RIGHT: Vector2;
	static readonly UP: Vector2;
	static readonly DOWN: Vector2;
	static from_angle(angle: number): Vector2;
	add(v: Vector2): Vector2;
	subtract(v: Vector2): Vector2;
	multiply(by: number | Vector2): Vector2;
	divide(by: number | Vector2): Vector2;
	negate(): Vector2;
	length(): number;
	length_squared(): number;
	normalized(): Vector2;
	limit_length(limit?: number): Vector2;
	dot(v: Vector2): number;
	cross(v: Vector2): number;
	distance_to(v: Vector2): number;
	distance_squared_to(v: Vector2): number;
	direction_to(v: Vector2): Vector2;
	angle(): number;
	angle_to(v: Vector2): number;
	angle_to_point(v: Vector2): number;
	rotated(angle: number): Vector2;
	orthogonal(): Vector2;
	lerp(v: Vector2, weight: number): Vector2;
	move_toward(to: Vector2, delta: number): Vector2;
	reflect(normal: Vector2): Vector2;
	bounce(normal: Vector2): Vector2;
	slide(normal: Vector2): Vector2;
	abs(): Vector2;
	floor(): Vector2;
	ceil(): Vector2;
	round(): Vector2;
	sign(): Vector2;
	min(v: Vector2): Vector2;
	max(v: Vector2): Vector2;
	clamp(min: Vector2, max: Vector2): Vector2;
	aspect(): number;
	is_equal_approx(v: Vector2): boolean;
	is_zero_approx(): boolean;
	/** A copy with these fields changed, set in the order written. */
	with(changes: FieldChanges<Vector2>): Vector2;
	equals(v: Vector2): boolean;
}
export class Vector2i {
	constructor(x?: number, y?: number);
	readonly x: number;
	readonly y: number;
	add(v: Vector2i): Vector2i;
	subtract(v: Vector2i): Vector2i;
	multiply(by: number | Vector2i): Vector2i;
	divide(by: number | Vector2i): Vector2i;
	negate(): Vector2i;
	/** A copy with these fields changed, set in the order written. */
	with(changes: FieldChanges<Vector2i>): Vector2i;
	equals(v: Vector2i): boolean;
}
export class Vector3 {
	constructor(x?: number, y?: number, z?: number);
	readonly x: number;
	readonly y: number;
	readonly z: number;
	static readonly ZERO: Vector3;
	static readonly ONE: Vector3;
	static readonly UP: Vector3;
	static readonly DOWN: Vector3;
	static readonly FORWARD: Vector3;
	static readonly BACK: Vector3;
	add(v: Vector3): Vector3;
	subtract(v: Vector3): Vector3;
	multiply(by: number | Vector3): Vector3;
	divide(by: number | Vector3): Vector3;
	negate(): Vector3;
	length(): number;
	length_squared(): number;
	normalized(): Vector3;
	dot(v: Vector3): number;
	cross(v: Vector3): Vector3;
	distance_to(v: Vector3): number;
	lerp(v: Vector3, weight: number): Vector3;
	abs(): Vector3;
	is_equal_approx(v: Vector3): boolean;
	/** A copy with these fields changed, set in the order written. */
	with(changes: FieldChanges<Vector3>): Vector3;
	equals(v: Vector3): boolean;
}
export class Vector3i {
	constructor(x?: number, y?: number, z?: number);
	readonly x: number;
	readonly y: number;
	readonly z: number;
	add(v: Vector3i): Vector3i;
	subtract(v: Vector3i): Vector3i;
	multiply(by: number | Vector3i): Vector3i;
	divide(by: number | Vector3i): Vector3i;
	negate(): Vector3i;
	/** A copy with these fields changed, set in the order written. */
	with(changes: FieldChanges<Vector3i>): Vector3i;
	equals(v: Vector3i): boolean;
}
export class Vector4 {
	constructor(x?: number, y?: number, z?: number, w?: number);
	readonly x: number;
	readonly y: number;
	readonly z: number;
	readonly w: number;
	/** A copy with these fields changed, set in the order written. */
	with(changes: FieldChanges<Vector4>): Vector4;
	equals(v: Vector4): boolean;
}
export class Vector4i {
	constructor(x?: number, y?: number, z?: number, w?: number);
	readonly x: number;
	readonly y: number;
	readonly z: number;
	readonly w: number;
	/** A copy with these fields changed, set in the order written. */
	with(changes: FieldChanges<Vector4i>): Vector4i;
	equals(v: Vector4i): boolean;
}
export class Color {
	constructor(r?: number, g?: number, b?: number, a?: number);
	constructor(code: string, alpha?: number);
	constructor(from: Color, alpha: number);
	readonly r: number;
	readonly g: number;
	readonly b: number;
	readonly a: number;
	readonly r8: number;
	readonly g8: number;
	readonly b8: number;
	readonly a8: number;
	readonly h: number;
	readonly s: number;
	readonly v: number;
	static readonly WHITE: Color;
	static readonly BLACK: Color;
	static readonly RED: Color;
	static readonly GREEN: Color;
	static readonly BLUE: Color;
	static readonly TRANSPARENT: Color;
	static from_hsv(h: number, s: number, v: number, alpha?: number): Color;
	lerp(to: Color, weight: number): Color;
	darkened(amount: number): Color;
	lightened(amount: number): Color;
	inverted(): Color;
	add(c: Color): Color;
	subtract(c: Color): Color;
	multiply(by: number | Color): Color;
	divide(by: number | Color): Color;
	negate(): Color;
	is_equal_approx(to: Color): boolean;
	/** A copy with these fields changed, set in the order written. */
	with(changes: FieldChanges<Color>): Color;
	equals(to: Color): boolean;
}
export class Quaternion {
	constructor(x?: number, y?: number, z?: number, w?: number);
	constructor(axis: Vector3, angle: number);
	constructor(arc_from: Vector3, arc_to: Vector3);
	constructor(from: Basis);
	readonly x: number;
	readonly y: number;
	readonly z: number;
	readonly w: number;
	static readonly IDENTITY: Quaternion;
	static from_axis_angle(axis: Vector3, angle: number): Quaternion;
	static from_arc(arc_from: Vector3, arc_to: Vector3): Quaternion;
	add(q: Quaternion): Quaternion;
	subtract(q: Quaternion): Quaternion;
	negate(): Quaternion;
	multiply(by: Quaternion): Quaternion;
	multiply(by: Vector3): Vector3;
	multiply(by: number): Quaternion;
	xform(v: Vector3): Vector3;
	/** A copy with these fields changed, set in the order written. */
	with(changes: FieldChanges<Quaternion>): Quaternion;
	equals(q: Quaternion): boolean;
}
export class Rect2 {
	constructor(x?: number, y?: number, width?: number, height?: number);
	constructor(position: Vector2, size: Vector2);
	readonly x: number;
	readonly y: number;
	readonly width: number;
	readonly height: number;
	readonly position: Vector2;
	readonly size: Vector2;
	readonly end: Vector2;
	get_center(): Vector2;
	get_area(): number;
	has_point(point: Vector2): boolean;
	intersects(rect: Rect2, include_borders?: boolean): boolean;
	encloses(rect: Rect2): boolean;
	grow(amount: number): Rect2;
	merge(rect: Rect2): Rect2;
	/** A copy with these fields changed, set in the order written. */
	with(changes: FieldChanges<Rect2>): Rect2;
	equals(rect: Rect2): boolean;
}
export class Rect2i {
	constructor(x?: number, y?: number, width?: number, height?: number);
	constructor(position: Vector2i, size: Vector2i);
	readonly x: number;
	readonly y: number;
	readonly width: number;
	readonly height: number;
	readonly position: Vector2i;
	readonly size: Vector2i;
	readonly end: Vector2i;
	/** A copy with these fields changed, set in the order written. */
	with(changes: FieldChanges<Rect2i>): Rect2i;
	equals(rect: Rect2i): boolean;
}
export class Plane {
	constructor(x?: number, y?: number, z?: number, d?: number);
	constructor(normal: Vector3, d?: number);
	constructor(normal: Vector3, point: Vector3);
	constructor(point1: Vector3, point2: Vector3, point3: Vector3);
	readonly x: number;
	readonly y: number;
	readonly z: number;
	readonly d: number;
	readonly normal: Vector3;
	negate(): Plane;
	intersects_ray(from: Vector3, dir: Vector3): Vector3 | null;
	intersects_segment(from: Vector3, to: Vector3): Vector3 | null;
	/** A copy with these fields changed, set in the order written. */
	with(changes: FieldChanges<Plane>): Plane;
	equals(plane: Plane): boolean;
}
export class AABB {
	constructor(x?: number, y?: number, z?: number, width?: number, height?: number, depth?: number);
	readonly x: number;
	readonly y: number;
	readonly z: number;
	readonly width: number;
	readonly height: number;
	readonly depth: number;
	readonly position: Vector3;
	readonly size: Vector3;
	/** A copy with these fields changed, set in the order written. */
	with(changes: FieldChanges<AABB>): AABB;
}
export class Transform2D {
	constructor(xx?: number, xy?: number, yx?: number, yy?: number, ox?: number, oy?: number);
	readonly xx: number;
	readonly xy: number;
	readonly yx: number;
	readonly yy: number;
	readonly ox: number;
	readonly oy: number;
	readonly x: Vector2;
	readonly y: Vector2;
	readonly origin: Vector2;
	static readonly IDENTITY: Transform2D;
	static from_rotation(rotation: number, position?: Vector2, scale?: Vector2): Transform2D;
	get_rotation(): number;
	get_origin(): Vector2;
	get_scale(): Vector2;
	basis_xform(v: Vector2): Vector2;
	xform(v: Vector2): Vector2;
	multiply(t: Transform2D): Transform2D;
	translated(offset: Vector2): Transform2D;
	rotated(angle: number): Transform2D;
	scaled(scale: Vector2): Transform2D;
	affine_inverse(): Transform2D;
	/** A copy with these fields changed, set in the order written. */
	with(changes: FieldChanges<Transform2D>): Transform2D;
	equals(t: Transform2D): boolean;
}
export class Basis {
	constructor(xx?: number, xy?: number, xz?: number, yx?: number, yy?: number, yz?: number, zx?: number, zy?: number, zz?: number);
	constructor(axis: Vector3, angle: number);
	constructor(from: Quaternion);
	constructor(x_axis: Vector3, y_axis: Vector3, z_axis: Vector3);
	readonly xx: number; readonly xy: number; readonly xz: number;
	readonly yx: number; readonly yy: number; readonly yz: number;
	readonly zx: number; readonly zy: number; readonly zz: number;
	readonly x: Vector3;
	readonly y: Vector3;
	readonly z: Vector3;
	static readonly IDENTITY: Basis;
	static from_axis_angle(axis: Vector3, angle: number): Basis;
	static from_quaternion(quaternion: Quaternion): Basis;
	multiply(by: Basis): Basis;
	multiply(by: Vector3): Vector3;
	multiply(by: number): Basis;
	xform(v: Vector3): Vector3;
	xform_inv(v: Vector3): Vector3;
	get_quaternion(): Quaternion;
	/** A copy with these fields changed, set in the order written. */
	with(changes: FieldChanges<Basis>): Basis;
	equals(b: Basis): boolean;
}
export class Transform3D {
	constructor(xx?: number, xy?: number, xz?: number, yx?: number, yy?: number, yz?: number, zx?: number, zy?: number, zz?: number, ox?: number, oy?: number, oz?: number);
	constructor(basis: Basis, origin?: Vector3);
	constructor(x_axis: Vector3, y_axis: Vector3, z_axis: Vector3, origin: Vector3);
	readonly ox: number;
	readonly oy: number;
	readonly oz: number;
	readonly basis: Basis;
	readonly origin: Vector3;
	static readonly IDENTITY: Transform3D;
	static from_basis(basis: Basis, origin: Vector3): Transform3D;
	translated(offset: Vector3): Transform3D;
	multiply(by: Transform3D): Transform3D;
	multiply(by: Vector3): Vector3;
	multiply(by: number): Transform3D;
	xform(v: Vector3): Vector3;
	xform_inv(v: Vector3): Vector3;
	/** A copy with these fields changed, set in the order written. */
	with(changes: FieldChanges<Transform3D>): Transform3D;
	equals(t: Transform3D): boolean;
}
export class Projection {
	constructor(...components: number[]);
}
export class RID {
	constructor(id?: number);
	readonly id: number;
	is_valid(): boolean;
	equals(rid: RID | null): boolean;
}
