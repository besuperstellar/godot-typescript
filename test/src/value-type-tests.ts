import { Basis, Color, edit, type Editable, GDScript, Plane, Quaternion, Rect2, Rect2i, RefCounted, Transform2D, Transform3D, Vector2, Vector2i, Vector3, Vector3i, type Variant } from 'godot';
import { check } from './check.ts';
import EditHolder from './edit-holder.ts';

interface Case {
	readonly name: string;
	readonly gdscript: string;
	readonly inputs: readonly Variant[];
	readonly typescript: () => Variant;
	// GDScript statements run before the return, one per line: a case assigns fields to its parameter here.
	readonly statements?: readonly string[];
}

export function sameValue(actual: Variant, expected: Variant): boolean {
	if (typeof actual === 'number' && typeof expected === 'number') return Math.abs(actual - expected) <= 1e-4 * Math.max(1, Math.abs(expected));
	if (actual === null || expected === null || typeof actual !== 'object' || typeof expected !== 'object') return actual === expected;
	if (Object.getPrototypeOf(actual) !== Object.getPrototypeOf(expected)) return false;
	const actualFields = actual as unknown as Record<string, Variant>;
	const expectedFields = expected as unknown as Record<string, Variant>;
	return Object.keys(expectedFields).every((key) => sameValue(actualFields[key] ?? null, expectedFields[key] ?? null));
}

function shown(value: Variant): string {
	return typeof value === 'object' && value !== null ? `${value.constructor.name}${JSON.stringify(value)}` : String(value);
}

const v = new Vector3(1.5, -2, 0.5);
const w = new Vector3(-0.3, 0.8, 2);
const axis = new Vector3(1, 2, 2).normalized();
const euler = new Vector3(0.3, -0.7, 1.1);
const rotation = Basis.from_euler(euler);
const skewed = rotation.scaled(new Vector3(1.5, 0.8, 2));
const other = Basis.from_euler(new Vector3(-0.5, 0.2, 0.4)).scaled_local(new Vector3(1, 3, 0.5));
const placed = new Transform3D(skewed, new Vector3(4, -1, 2));
const rigid = new Transform3D(rotation, new Vector3(-2, 0.5, 3));
const q = Quaternion.from_euler(new Vector3(0.2, 0.9, -0.4));
const q2 = new Quaternion(axis, 1.3);
const floor = new Plane(new Vector3(0, 1, 0), 2);
const area = new Rect2i(1, 2, 5, 3);
const across = new Rect2i(3, 1, 6, 6);
const tint = new Color(0.9, 0.4, 0.1, 0.8);
const placedRect = new Rect2(1.5, -2, 4, 3);
const sheared = new Transform2D(1.5, 0.3, -0.4, 2, 5, -3);

// A field of a fresh EditHolder set to value, then edited: what `change` leaves in it.
function edited<K extends 'vector2' | 'vector2i' | 'color' | 'rect2' | 'rect2i' | 'transform2d' | 'transform3d'>(field: K, value: EditHolder[K], change: (editable: Editable<EditHolder>) => void): Variant {
	const holder = new EditHolder();
	holder[field] = value;
	change(edit(holder));
	const result = holder[field];
	holder.free();
	return result;
}

const CASES: readonly Case[] = [
	{ name: 'Vector3.direction_to', gdscript: 'a.direction_to(b)', inputs: [v, w], typescript: () => v.direction_to(w) },
	{ name: 'Vector3.move_toward', gdscript: 'a.move_toward(b, 0.5)', inputs: [v, w], typescript: () => v.move_toward(w, 0.5) },
	{ name: 'Vector3.rotated', gdscript: 'a.rotated(b, 0.7)', inputs: [v, axis], typescript: () => v.rotated(axis, 0.7) },
	{ name: 'Vector3.slide', gdscript: 'a.slide(b)', inputs: [v, axis], typescript: () => v.slide(axis) },
	{ name: 'Vector3.bounce', gdscript: 'a.bounce(b)', inputs: [v, axis], typescript: () => v.bounce(axis) },
	{ name: 'Vector3.reflect', gdscript: 'a.reflect(b)', inputs: [v, axis], typescript: () => v.reflect(axis) },
	{ name: 'Vector3.angle_to', gdscript: 'a.angle_to(b)', inputs: [v, w], typescript: () => v.angle_to(w) },
	{ name: 'Vector3.signed_angle_to', gdscript: 'a.signed_angle_to(b, c)', inputs: [v, w, axis], typescript: () => v.signed_angle_to(w, axis) },
	{ name: 'Vector3.slerp', gdscript: 'a.slerp(b, 0.3)', inputs: [v, w], typescript: () => v.slerp(w, 0.3) },
	{ name: 'Vector3.limit_length', gdscript: 'a.limit_length(1.2)', inputs: [v], typescript: () => v.limit_length(1.2) },
	{ name: 'Vector3.project', gdscript: 'a.project(b)', inputs: [v, w], typescript: () => v.project(w) },
	{ name: 'Vector3.snapped', gdscript: 'a.snapped(b)', inputs: [v, new Vector3(0.4, 0.75, 1)], typescript: () => v.snapped(new Vector3(0.4, 0.75, 1)) },
	{ name: 'Vector3.posmod', gdscript: 'a.posmod(0.7)', inputs: [v], typescript: () => v.posmod(0.7) },
	{ name: 'Vector3.round rounds halves away from zero', gdscript: 'a.round()', inputs: [new Vector3(-2.5, 2.5, -0.4)], typescript: () => new Vector3(-2.5, 2.5, -0.4).round() },
	{ name: 'Vector3.outer', gdscript: 'a.outer(b)', inputs: [v, w], typescript: () => v.outer(w) },
	{ name: 'Vector3.max_axis_index', gdscript: 'a.max_axis_index()', inputs: [w], typescript: () => w.max_axis_index() },
	{ name: 'Vector3.octahedron_encode through the engine', gdscript: 'a.octahedron_encode()', inputs: [axis], typescript: () => axis.octahedron_encode() },
	{ name: 'Vector3.octahedron_decode through the engine', gdscript: 'Vector3.octahedron_decode(a)', inputs: [new Vector2(0.3, 0.6)], typescript: () => Vector3.octahedron_decode(new Vector2(0.3, 0.6)) },
	{ name: 'Basis * Vector3', gdscript: 'a * b', inputs: [skewed, v], typescript: () => skewed.multiply(v) },
	{ name: 'Basis * Basis', gdscript: 'a * b', inputs: [skewed, other], typescript: () => skewed.multiply(other) },
	{ name: 'Basis.inverse', gdscript: 'a.inverse()', inputs: [skewed], typescript: () => skewed.inverse() },
	{ name: 'Basis.transposed', gdscript: 'a.transposed()', inputs: [skewed], typescript: () => skewed.transposed() },
	{ name: 'Basis.orthonormalized', gdscript: 'a.orthonormalized()', inputs: [other], typescript: () => other.orthonormalized() },
	{ name: 'Basis.determinant', gdscript: 'a.determinant()', inputs: [other], typescript: () => other.determinant() },
	{ name: 'Basis.get_scale', gdscript: 'a.get_scale()', inputs: [skewed], typescript: () => skewed.get_scale() },
	{ name: 'Basis.get_euler', gdscript: 'a.get_euler()', inputs: [rotation], typescript: () => rotation.get_euler() },
	{ name: 'Basis.get_euler with another order through the engine', gdscript: 'a.get_euler(EULER_ORDER_XYZ)', inputs: [rotation], typescript: () => rotation.get_euler(0) },
	{ name: 'Basis.get_rotation_quaternion', gdscript: 'a.get_rotation_quaternion()', inputs: [skewed], typescript: () => skewed.get_rotation_quaternion() },
	{ name: 'Basis.rotated', gdscript: 'a.rotated(b, -0.4)', inputs: [skewed, axis], typescript: () => skewed.rotated(axis, -0.4) },
	{ name: 'Basis.scaled', gdscript: 'a.scaled(b)', inputs: [rotation, w], typescript: () => rotation.scaled(w) },
	{ name: 'Basis.scaled_local', gdscript: 'a.scaled_local(b)', inputs: [rotation, w], typescript: () => rotation.scaled_local(w) },
	{ name: 'Basis.from_euler', gdscript: 'Basis.from_euler(a)', inputs: [euler], typescript: () => Basis.from_euler(euler) },
	{ name: 'Basis.from_euler in XYZ order', gdscript: 'Basis.from_euler(a, EULER_ORDER_XYZ)', inputs: [euler], typescript: () => Basis.from_euler(euler, 0) },
	{ name: 'Basis.looking_at', gdscript: 'Basis.looking_at(a)', inputs: [w], typescript: () => Basis.looking_at(w) },
	{ name: 'Basis(Quaternion)', gdscript: 'Basis(a)', inputs: [q], typescript: () => new Basis(q) },
	{ name: 'Basis(axis, angle)', gdscript: 'Basis(a, 0.9)', inputs: [axis], typescript: () => new Basis(axis, 0.9) },
	{ name: 'Basis.slerp through the engine', gdscript: 'a.slerp(b, 0.25)', inputs: [rotation, Basis.from_euler(new Vector3(-0.5, 0.2, 0.4))], typescript: () => rotation.slerp(Basis.from_euler(new Vector3(-0.5, 0.2, 0.4)), 0.25) },
	{ name: 'Transform3D * Vector3', gdscript: 'a * b', inputs: [placed, v], typescript: () => placed.multiply(v) },
	{ name: 'Transform3D * Transform3D', gdscript: 'a * b', inputs: [placed, rigid], typescript: () => placed.multiply(rigid) },
	{ name: 'Transform3D.affine_inverse', gdscript: 'a.affine_inverse()', inputs: [placed], typescript: () => placed.affine_inverse() },
	{ name: 'Transform3D.inverse', gdscript: 'a.inverse()', inputs: [rigid], typescript: () => rigid.inverse() },
	{ name: 'Transform3D.rotated', gdscript: 'a.rotated(b, 0.6)', inputs: [placed, axis], typescript: () => placed.rotated(axis, 0.6) },
	{ name: 'Transform3D.rotated_local', gdscript: 'a.rotated_local(b, 0.6)', inputs: [placed, axis], typescript: () => placed.rotated_local(axis, 0.6) },
	{ name: 'Transform3D.scaled', gdscript: 'a.scaled(b)', inputs: [placed, w], typescript: () => placed.scaled(w) },
	{ name: 'Transform3D.translated_local', gdscript: 'a.translated_local(b)', inputs: [placed, w], typescript: () => placed.translated_local(w) },
	{ name: 'Transform3D.looking_at', gdscript: 'a.looking_at(b)', inputs: [rigid, w], typescript: () => rigid.looking_at(w) },
	{ name: 'Transform3D.interpolate_with', gdscript: 'a.interpolate_with(b, 0.35)', inputs: [placed, rigid], typescript: () => placed.interpolate_with(rigid, 0.35) },
	{ name: 'Transform3D(basis, origin)', gdscript: 'Transform3D(a, b)', inputs: [skewed, v], typescript: () => new Transform3D(skewed, v) },
	{ name: 'Quaternion * Vector3', gdscript: 'a * b', inputs: [q, v], typescript: () => q.multiply(v) },
	{ name: 'Quaternion * Quaternion', gdscript: 'a * b', inputs: [q, q2], typescript: () => q.multiply(q2) },
	{ name: 'Quaternion.slerp', gdscript: 'a.slerp(b, 0.4)', inputs: [q, q2], typescript: () => q.slerp(q2, 0.4) },
	{ name: 'Quaternion.inverse', gdscript: 'a.inverse()', inputs: [q], typescript: () => q.inverse() },
	{ name: 'Quaternion.get_euler', gdscript: 'a.get_euler()', inputs: [q], typescript: () => q.get_euler() },
	{ name: 'Quaternion.from_euler', gdscript: 'Quaternion.from_euler(a)', inputs: [euler], typescript: () => Quaternion.from_euler(euler) },
	{ name: 'Quaternion.get_axis', gdscript: 'a.get_axis()', inputs: [q2], typescript: () => q2.get_axis() },
	{ name: 'Quaternion.get_angle', gdscript: 'a.get_angle()', inputs: [q2], typescript: () => q2.get_angle() },
	{ name: 'Quaternion.angle_to', gdscript: 'a.angle_to(b)', inputs: [q, q2], typescript: () => q.angle_to(q2) },
	{ name: 'Quaternion(arc_from, arc_to)', gdscript: 'Quaternion(a, b)', inputs: [v, w], typescript: () => new Quaternion(v, w) },
	{ name: 'Quaternion(Basis)', gdscript: 'Quaternion(a)', inputs: [rotation], typescript: () => new Quaternion(rotation) },
	{ name: 'Plane.intersects_ray', gdscript: 'a.intersects_ray(b, c)', inputs: [floor, new Vector3(1, 5, 2), new Vector3(0.2, -1, 0.1)], typescript: () => floor.intersects_ray(new Vector3(1, 5, 2), new Vector3(0.2, -1, 0.1)) },
	{ name: 'Plane.intersects_ray away from the plane', gdscript: 'a.intersects_ray(b, c)', inputs: [floor, new Vector3(1, 5, 2), new Vector3(0, 1, 0)], typescript: () => floor.intersects_ray(new Vector3(1, 5, 2), new Vector3(0, 1, 0)) },
	{ name: 'Plane.intersects_segment', gdscript: 'a.intersects_segment(b, c)', inputs: [floor, new Vector3(1, 5, 2), new Vector3(0, -1, 3)], typescript: () => floor.intersects_segment(new Vector3(1, 5, 2), new Vector3(0, -1, 3)) },
	{ name: 'Plane.distance_to', gdscript: 'a.distance_to(b)', inputs: [floor, v], typescript: () => floor.distance_to(v) },
	{ name: 'Plane.project', gdscript: 'a.project(b)', inputs: [floor, v], typescript: () => floor.project(v) },
	{ name: 'Plane(point1, point2, point3)', gdscript: 'Plane(a, b, c)', inputs: [v, w, axis], typescript: () => new Plane(v, w, axis) },
	{ name: 'Rect2i.has_point', gdscript: 'a.has_point(b)', inputs: [area, new Vector2i(5, 4)], typescript: () => area.has_point(new Vector2i(5, 4)) },
	{ name: 'Rect2i.end', gdscript: 'a.end', inputs: [area], typescript: () => area.end },
	{ name: 'Rect2i.get_center', gdscript: 'a.get_center()', inputs: [area], typescript: () => area.get_center() },
	{ name: 'Rect2i.intersection', gdscript: 'a.intersection(b)', inputs: [area, across], typescript: () => area.intersection(across) },
	{ name: 'Rect2i.merge', gdscript: 'a.merge(b)', inputs: [area, across], typescript: () => area.merge(across) },
	{ name: 'Rect2i.expand', gdscript: 'a.expand(b)', inputs: [area, new Vector2i(-2, 9)], typescript: () => area.expand(new Vector2i(-2, 9)) },
	{ name: 'Rect2i.grow_side', gdscript: 'a.grow_side(SIDE_RIGHT, 3)', inputs: [area], typescript: () => area.grow_side(2, 3) },
	{ name: 'Rect2.intersects with borders', gdscript: 'a.intersects(b, true)', inputs: [new Rect2(0, 0, 2, 2), new Rect2(2, 0, 1, 1)], typescript: () => new Rect2(0, 0, 2, 2).intersects(new Rect2(2, 0, 1, 1), true) },
	{ name: 'Vector2i / int', gdscript: 'a / 2', inputs: [new Vector2i(7, -7)], typescript: () => new Vector2i(7, -7).divide(2) },
	{ name: 'Vector2i.snappedi', gdscript: 'a.snappedi(4)', inputs: [new Vector2i(7, -6)], typescript: () => new Vector2i(7, -6).snappedi(4) },
	{ name: 'Vector3i.clampi', gdscript: 'a.clampi(-1, 2)', inputs: [new Vector3i(5, -4, 1)], typescript: () => new Vector3i(5, -4, 1).clampi(-1, 2) },
	{ name: 'Vector2.snapped', gdscript: 'a.snapped(b)', inputs: [new Vector2(3.3, -1.6), new Vector2(0.5, 0.25)], typescript: () => new Vector2(3.3, -1.6).snapped(new Vector2(0.5, 0.25)) },
	{ name: 'Vector2.slerp through the engine', gdscript: 'a.slerp(b, 0.5)', inputs: [new Vector2(2, 0), new Vector2(0, 1)], typescript: () => new Vector2(2, 0).slerp(new Vector2(0, 1), 0.5) },
	{ name: 'Color named constant', gdscript: 'Color.GOLD', inputs: [], typescript: () => Color.GOLD },
	{ name: 'Color(code)', gdscript: 'Color("tomato")', inputs: [], typescript: () => new Color('tomato') },
	{ name: 'Color(code, alpha)', gdscript: 'Color("#ff8800", 0.5)', inputs: [], typescript: () => new Color('#ff8800', 0.5) },
	{ name: 'Color.from_string', gdscript: 'Color.from_string("not a colour", Color.TEAL)', inputs: [], typescript: () => Color.from_string('not a colour', Color.TEAL) },
	{ name: 'Color.html', gdscript: 'Color.html("#80ff0040")', inputs: [], typescript: () => Color.html('#80ff0040') },
	{ name: 'Color.to_html', gdscript: 'a.to_html()', inputs: [tint], typescript: () => tint.to_html() },
	{ name: 'Color.h', gdscript: 'a.h', inputs: [tint], typescript: () => tint.h },
	{ name: 'Color.s', gdscript: 'a.s', inputs: [tint], typescript: () => tint.s },
	{ name: 'Color.r8', gdscript: 'a.r8', inputs: [tint], typescript: () => tint.r8 },
	{ name: 'Color.with({ h })', statements: ['a.h = 0.55'], gdscript: 'a', inputs: [tint], typescript: () => tint.with({ h: 0.55 }) },
	{ name: 'Color.with({ s })', statements: ['a.s = 0.2'], gdscript: 'a', inputs: [tint], typescript: () => tint.with({ s: 0.2 }) },
	{ name: 'Color.with({ v })', statements: ['a.v = 0.3'], gdscript: 'a', inputs: [tint], typescript: () => tint.with({ v: 0.3 }) },
	{ name: 'Color.with({ r8 }) truncates a fraction', statements: ['a.r8 = 127.6'], gdscript: 'a', inputs: [tint], typescript: () => tint.with({ r8: 127.6 }) },
	{ name: 'Color.with({ a8 }) clamps', statements: ['a.a8 = 300'], gdscript: 'a', inputs: [tint], typescript: () => tint.with({ a8: 300 }) },
	{ name: 'Rect2.with({ end })', statements: ['a.end = b'], gdscript: 'a', inputs: [placedRect, new Vector2(10, 0.5)], typescript: () => placedRect.with({ end: new Vector2(10, 0.5) }) },
	{ name: 'Rect2i.with({ end })', statements: ['a.end = b'], gdscript: 'a', inputs: [area, new Vector2i(9, -1)], typescript: () => area.with({ end: new Vector2i(9, -1) }) },
	{ name: 'Rect2.with({ position, end }) sets position first', statements: ['a.position = b', 'a.end = c'], gdscript: 'a', inputs: [placedRect, new Vector2(-1, 0), new Vector2(6, 7)], typescript: () => placedRect.with({ position: new Vector2(-1, 0), end: new Vector2(6, 7) }) },
	{ name: 'Rect2.with({ end, position }) sets end first', statements: ['a.end = c', 'a.position = b'], gdscript: 'a', inputs: [placedRect, new Vector2(-1, 0), new Vector2(6, 7)], typescript: () => placedRect.with({ end: new Vector2(6, 7), position: new Vector2(-1, 0) }) },
	{ name: 'Transform2D.with({ x })', statements: ['a.x = b'], gdscript: 'a', inputs: [sheared, new Vector2(7, -8)], typescript: () => sheared.with({ x: new Vector2(7, -8) }) },
	{ name: 'Basis.with({ y })', statements: ['a.y = b'], gdscript: 'a', inputs: [skewed, w], typescript: () => skewed.with({ y: w }) },
	{ name: 'Vector2i.with({ x }) truncates', statements: ['a.x = 1.5'], gdscript: 'a', inputs: [new Vector2i(3, 4)], typescript: () => new Vector2i(3, 4).with({ x: 1.5 }) },
	{ name: 'edit() of two fields of a Vector2', statements: ['a.x += 1.5', 'a.y -= 2'], gdscript: 'a', inputs: [new Vector2(1.25, -3)], typescript: () => edited('vector2', new Vector2(1.25, -3), (e) => e.vector2((v) => { v.x += 1.5; v.y -= 2; })) },
	{ name: "edit() of a Color's h then a", statements: ['a.h = 0.3', 'a.a = 0.5'], gdscript: 'a', inputs: [tint], typescript: () => edited('color', tint, (e) => e.color((c) => { c.h = 0.3; c.a = 0.5; })) },
	{ name: "edit() of a Color's r8 with a fraction", statements: ['a.r8 = 127.6'], gdscript: 'a', inputs: [tint], typescript: () => edited('color', tint, (e) => e.color((c) => { c.r8 = 127.6; })) },
	{ name: "edit() of a Rect2's position then end", statements: ['a.position = b', 'a.end = c'], gdscript: 'a', inputs: [placedRect, new Vector2(-1, 0), new Vector2(6, 7)], typescript: () => edited('rect2', placedRect, (e) => e.rect2((r) => { r.position = new Vector2(-1, 0); r.end = new Vector2(6, 7); })) },
	{ name: "edit() of a Rect2's end then position", statements: ['a.end = c', 'a.position = b'], gdscript: 'a', inputs: [placedRect, new Vector2(-1, 0), new Vector2(6, 7)], typescript: () => edited('rect2', placedRect, (e) => e.rect2((r) => { r.end = new Vector2(6, 7); r.position = new Vector2(-1, 0); })) },
	{ name: "edit() of a Transform2D's origin.x", statements: ['a.origin.x = 7'], gdscript: 'a', inputs: [sheared], typescript: () => edited('transform2d', sheared, (e) => e.transform2d((t) => { t.origin.x = 7; })) },
	{ name: "edit() of a Transform3D's basis.x.y", statements: ['a.basis.x.y = 2'], gdscript: 'a', inputs: [placed], typescript: () => edited('transform3d', placed, (e) => e.transform3d((t) => { t.basis.x.y = 2; })) },
	{ name: "edit() of a Vector2i's x += 0.5 twice", statements: ['a.x += 0.5', 'a.x += 0.5'], gdscript: 'a', inputs: [new Vector2i(3, 4)], typescript: () => edited('vector2i', new Vector2i(3, 4), (e) => e.vector2i((v) => { v.x += 0.5; v.x += 0.5; })) },
	{ name: "edit() of a negative Vector2i's x += 0.5 twice", statements: ['a.x += 0.5', 'a.x += 0.5'], gdscript: 'a', inputs: [new Vector2i(-3, 4)], typescript: () => edited('vector2i', new Vector2i(-3, 4), (e) => e.vector2i((v) => { v.x += 0.5; v.x += 0.5; })) },
	{ name: "edit() of a Rect2i's width += 0.5 twice", statements: ['a.size.x += 0.5', 'a.size.x += 0.5'], gdscript: 'a', inputs: [area], typescript: () => edited('rect2i', area, (e) => e.rect2i((r) => { r.width += 0.5; r.width += 0.5; })) },
];

export function valueTypeMethodTests(): void {
	const script = new GDScript();
	script.source_code = ['extends RefCounted', ...CASES.map((entry, at) => `func case_${at}(a = null, b = null, c = null):\n${(entry.statements ?? []).map((statement) => `\t${statement}\n`).join('')}\treturn ${entry.gdscript}`)].join('\n');
	script.reload();
	const runner = script.new();
	if (!(runner instanceof RefCounted)) {
		check('the GDScript reference for value type methods compiles', false);
		return;
	}
	CASES.forEach((entry, at) => {
		const expected = runner.call(`case_${at}`, ...entry.inputs);
		const actual = entry.typescript();
		check(`${entry.name} agrees with GDScript`, sameValue(actual, expected), `TypeScript ${shown(actual)}, GDScript ${shown(expected)}`);
	});
}
