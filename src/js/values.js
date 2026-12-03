const EPSILON = 0.00001;
const approx = (a, b) => a === b || Math.abs(a - b) < Math.max(EPSILON * Math.abs(a), EPSILON);
const lerp = (a, b, t) => a + (b - a) * t;
const round = (v) => v < 0 ? -Math.round(-v) : Math.round(v);
const snapped = (v, step) => step !== 0 ? Math.floor(v / step + 0.5) * step : v;
const fposmod = (v, mod) => { let r = v % mod; if ((r < 0 && mod > 0) || (r > 0 && mod < 0)) r += mod; return r + 0; };
const clampNumber = (v, lo, hi) => v < lo ? lo : v > hi ? hi : v;
const isZeroApprox = (v) => Math.abs(v) < EPSILON;

// The keys of new C() are in the order C's constructor takes them, which holds while every constructor assigns its
// fields in parameter order. copyWith, and edit()'s drafts and compiled methods (src/js/edit.js), pass them back to the
// constructor in that order.
const storedFieldsByClass = new Map();
const storedFields = (C) => {
	let fields = storedFieldsByClass.get(C);
	if (fields === undefined) storedFieldsByClass.set(C, fields = Object.keys(new C()));
	return fields;
};
const readableFields = (C) => [...storedFields(C), ...Object.entries(Object.getOwnPropertyDescriptors(C.prototype)).filter(([, descriptor]) => descriptor.get).map(([name]) => name)];

// A copy of value with changes applied. Keys apply in the order written, as consecutive GDScript assignments would, so
// a derived field's setter (derivedSetters: { [field]: (stored, newValue) => void }) sees the fields set before it. A key
// whose value is undefined is skipped, as in Temporal's with(). The result goes through the constructor: integer types
// truncate there, and an object built any other way can get another hidden class in V8 and slow every field read.
const copyWith = (value, changes, derivedSetters) => {
	const C = value.constructor, fields = storedFields(C);
	let stored;
	for (const key of Object.keys(changes)) {
		const isStored = fields.includes(key);
		if (!isStored && !Object.hasOwn(derivedSetters, key)) throw new TypeError(`${C.name}.with() got '${key}', which isn't one of its fields: ${readableFields(C).join(', ')}`);
		const change = changes[key];
		if (change === undefined) continue;
		if (stored === undefined) {
			stored = {};
			for (const field of fields) stored[field] = value[field];
		}
		if (isStored) stored[key] = change;
		else derivedSetters[key](stored, change);
	}
	return stored === undefined ? value : new C(...fields.map((field) => stored[field]));
};

const NO_DERIVED_FIELDS = {};
const VECTOR_AXES = ['x', 'y', 'z'];
// The setters below do what assigning the derived field does in Godot 4.7.2.
const setFromVector = (...fields) => (stored, vector) => { fields.forEach((field, at) => { stored[field] = vector[VECTOR_AXES[at]]; }); };
// As in Godot, a fraction truncates before the clamp: c.r8 = 127.6 sets r to 127 / 255.
const setChannel8 = (channel) => (stored, value) => { stored[channel] = clampNumber(Math.trunc(value), 0, 255) / 255; };
const setHsv = (component) => (stored, value) => {
	const current = new Color(stored.r, stored.g, stored.b, stored.a), hsv = { h: current.h, s: current.s, v: current.v, [component]: value };
	const changed = Color.from_hsv(hsv.h, hsv.s, hsv.v, stored.a);
	stored.r = changed.r; stored.g = changed.g; stored.b = changed.b;
};
const COLOR_SETTERS = { r8: setChannel8('r'), g8: setChannel8('g'), b8: setChannel8('b'), a8: setChannel8('a'), h: setHsv('h'), s: setHsv('s'), v: setHsv('v') };
const RECT_SETTERS = {
	position: setFromVector('x', 'y'),
	size: setFromVector('width', 'height'),
	end: (stored, end) => { stored.width = end.x - stored.x; stored.height = end.y - stored.y; },
};
const AABB_SETTERS = { position: setFromVector('x', 'y', 'z'), size: setFromVector('width', 'height', 'depth') };
const PLANE_SETTERS = { normal: setFromVector('x', 'y', 'z') };
const TRANSFORM2D_SETTERS = { x: setFromVector('xx', 'xy'), y: setFromVector('yx', 'yy'), origin: setFromVector('ox', 'oy') };
const BASIS_SETTERS = { x: setFromVector('xx', 'yx', 'zx'), y: setFromVector('xy', 'yy', 'zy'), z: setFromVector('xz', 'yz', 'zz') };
const TRANSFORM3D_SETTERS = {
	basis: (stored, basis) => { for (const field of storedFields(Basis)) stored[field] = basis[field]; },
	origin: setFromVector('ox', 'oy', 'oz'),
};

const Vector2 = G.Vector2 = class Vector2 {
	constructor(x = 0, y = 0) { this.x = x; this.y = y; }
	static from_angle(angle) { return new Vector2(Math.cos(angle), Math.sin(angle)); }
	add(v) { return new Vector2(this.x + v.x, this.y + v.y); }
	subtract(v) { return new Vector2(this.x - v.x, this.y - v.y); }
	multiply(by) { return typeof by === 'number' ? new Vector2(this.x * by, this.y * by) : new Vector2(this.x * by.x, this.y * by.y); }
	divide(by) { return typeof by === 'number' ? new Vector2(this.x / by, this.y / by) : new Vector2(this.x / by.x, this.y / by.y); }
	negate() { return new Vector2(-this.x, -this.y); }
	length() { return Math.sqrt(this.x * this.x + this.y * this.y); }
	length_squared() { return this.x * this.x + this.y * this.y; }
	normalized() { const l = this.length(); return l === 0 ? new Vector2(0, 0) : new Vector2(this.x / l, this.y / l); }
	limit_length(limit = 1) { const l = this.length(); return l > limit && l > 0 ? this.multiply(limit / l) : this; }
	dot(v) { return this.x * v.x + this.y * v.y; }
	cross(v) { return this.x * v.y - this.y * v.x; }
	distance_to(v) { return Math.hypot(this.x - v.x, this.y - v.y); }
	distance_squared_to(v) { const dx = this.x - v.x, dy = this.y - v.y; return dx * dx + dy * dy; }
	direction_to(v) { return v.subtract(this).normalized(); }
	angle() { return Math.atan2(this.y, this.x); }
	angle_to(v) { return Math.atan2(this.cross(v), this.dot(v)); }
	angle_to_point(v) { return Math.atan2(v.y - this.y, v.x - this.x); }
	rotated(angle) { const c = Math.cos(angle), s = Math.sin(angle); return new Vector2(this.x * c - this.y * s, this.x * s + this.y * c); }
	orthogonal() { return new Vector2(this.y, -this.x); }
	lerp(v, t) { return new Vector2(lerp(this.x, v.x, t), lerp(this.y, v.y, t)); }
	move_toward(to, delta) { const d = to.subtract(this), l = d.length(); return l <= delta || l < EPSILON ? to : this.add(d.multiply(delta / l)); }
	reflect(n) { return n.multiply(2 * this.dot(n)).subtract(this); }
	bounce(n) { return this.reflect(n).negate(); }
	slide(n) { return this.subtract(n.multiply(this.dot(n))); }
	abs() { return new Vector2(Math.abs(this.x), Math.abs(this.y)); }
	floor() { return new Vector2(Math.floor(this.x), Math.floor(this.y)); }
	ceil() { return new Vector2(Math.ceil(this.x), Math.ceil(this.y)); }
	round() { return new Vector2(round(this.x), round(this.y)); }
	sign() { return new Vector2(Math.sign(this.x), Math.sign(this.y)); }
	min(v) { return new Vector2(Math.min(this.x, v.x), Math.min(this.y, v.y)); }
	max(v) { return new Vector2(Math.max(this.x, v.x), Math.max(this.y, v.y)); }
	clamp(lo, hi) { return this.max(lo).min(hi); }
	clampf(lo, hi) { return new Vector2(clampNumber(this.x, lo, hi), clampNumber(this.y, lo, hi)); }
	minf(v) { return new Vector2(Math.min(this.x, v), Math.min(this.y, v)); }
	maxf(v) { return new Vector2(Math.max(this.x, v), Math.max(this.y, v)); }
	snapped(step) { return new Vector2(snapped(this.x, step.x), snapped(this.y, step.y)); }
	snappedf(step) { return new Vector2(snapped(this.x, step), snapped(this.y, step)); }
	posmod(mod) { return new Vector2(fposmod(this.x, mod), fposmod(this.y, mod)); }
	posmodv(mod) { return new Vector2(fposmod(this.x, mod.x), fposmod(this.y, mod.y)); }
	project(b) { return b.multiply(this.dot(b) / b.length_squared()); }
	max_axis_index() { return this.x < this.y ? 1 : 0; }
	min_axis_index() { return this.x < this.y ? 0 : 1; }
	aspect() { return this.x / this.y; }
	is_normalized() { return Math.abs(this.length_squared() - 1) < 0.001; }
	is_finite() { return Number.isFinite(this.x) && Number.isFinite(this.y); }
	is_equal_approx(v) { return approx(this.x, v.x) && approx(this.y, v.y); }
	is_zero_approx() { return Math.abs(this.x) < EPSILON && Math.abs(this.y) < EPSILON; }
	// Written out, since a game calls it every frame and copyWith takes about 30 times as long as new Vector2(). Vector3's
	// and Color's are written out too. A key this doesn't name goes to copyWith, which applies a derived field or throws.
	with(changes) {
		for (const key in changes) if (key !== 'x' && key !== 'y') return copyWith(this, changes, NO_DERIVED_FIELDS);
		const { x = this.x, y = this.y } = changes;
		return x === this.x && y === this.y ? this : new Vector2(x, y);
	}
	equals(v) { return this.x === v.x && this.y === v.y; }
	toString() { return `(${this.x}, ${this.y})`; }
};
Vector2.ZERO = new Vector2(0, 0);
Vector2.ONE = new Vector2(1, 1);
Vector2.LEFT = new Vector2(-1, 0);
Vector2.RIGHT = new Vector2(1, 0);
Vector2.UP = new Vector2(0, -1);
Vector2.DOWN = new Vector2(0, 1);

const Vector2i = G.Vector2i = class Vector2i {
	constructor(x = 0, y = 0) { this.x = x | 0; this.y = y | 0; }
	add(v) { return new Vector2i(this.x + v.x, this.y + v.y); }
	subtract(v) { return new Vector2i(this.x - v.x, this.y - v.y); }
	multiply(by) { return typeof by === 'number' ? new Vector2i(this.x * by, this.y * by) : new Vector2i(this.x * by.x, this.y * by.y); }
	divide(by) { return typeof by === 'number' ? new Vector2i(this.x / by, this.y / by) : new Vector2i(this.x / by.x, this.y / by.y); }
	negate() { return new Vector2i(-this.x, -this.y); }
	aspect() { return this.x / this.y; }
	max_axis_index() { return this.x < this.y ? 1 : 0; }
	min_axis_index() { return this.x < this.y ? 0 : 1; }
	length() { return Math.sqrt(this.x * this.x + this.y * this.y); }
	length_squared() { return this.x * this.x + this.y * this.y; }
	distance_to(v) { return Math.hypot(this.x - v.x, this.y - v.y); }
	distance_squared_to(v) { const dx = this.x - v.x, dy = this.y - v.y; return dx * dx + dy * dy; }
	sign() { return new Vector2i(Math.sign(this.x), Math.sign(this.y)); }
	abs() { return new Vector2i(Math.abs(this.x), Math.abs(this.y)); }
	clamp(lo, hi) { return new Vector2i(clampNumber(this.x, lo.x, hi.x), clampNumber(this.y, lo.y, hi.y)); }
	clampi(lo, hi) { return new Vector2i(clampNumber(this.x, lo, hi), clampNumber(this.y, lo, hi)); }
	snapped(step) { return new Vector2i(snapped(this.x, step.x), snapped(this.y, step.y)); }
	snappedi(step) { return new Vector2i(snapped(this.x, step), snapped(this.y, step)); }
	min(v) { return new Vector2i(Math.min(this.x, v.x), Math.min(this.y, v.y)); }
	mini(v) { return new Vector2i(Math.min(this.x, v), Math.min(this.y, v)); }
	max(v) { return new Vector2i(Math.max(this.x, v.x), Math.max(this.y, v.y)); }
	maxi(v) { return new Vector2i(Math.max(this.x, v), Math.max(this.y, v)); }
	with(changes) { return copyWith(this, changes, NO_DERIVED_FIELDS); }
	equals(v) { return this.x === v.x && this.y === v.y; }
	toString() { return `(${this.x}, ${this.y})`; }
};

const Vector3 = G.Vector3 = class Vector3 {
	constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
	add(v) { return new Vector3(this.x + v.x, this.y + v.y, this.z + v.z); }
	subtract(v) { return new Vector3(this.x - v.x, this.y - v.y, this.z - v.z); }
	multiply(by) { return typeof by === 'number' ? new Vector3(this.x * by, this.y * by, this.z * by) : new Vector3(this.x * by.x, this.y * by.y, this.z * by.z); }
	divide(by) { return typeof by === 'number' ? new Vector3(this.x / by, this.y / by, this.z / by) : new Vector3(this.x / by.x, this.y / by.y, this.z / by.z); }
	negate() { return new Vector3(-this.x, -this.y, -this.z); }
	length() { return Math.sqrt(this.x * this.x + this.y * this.y + this.z * this.z); }
	length_squared() { return this.x * this.x + this.y * this.y + this.z * this.z; }
	normalized() { const l = this.length(); return l === 0 ? new Vector3() : new Vector3(this.x / l, this.y / l, this.z / l); }
	is_normalized() { return Math.abs(this.length_squared() - 1) < 0.001; }
	limit_length(limit = 1) { const l = this.length(); return l > 0 && limit < l ? this.multiply(limit / l) : this; }
	inverse() { return new Vector3(1 / this.x, 1 / this.y, 1 / this.z); }
	dot(v) { return this.x * v.x + this.y * v.y + this.z * v.z; }
	cross(v) { return new Vector3(this.y * v.z - this.z * v.y, this.z * v.x - this.x * v.z, this.x * v.y - this.y * v.x); }
	outer(v) { return new Basis(this.x * v.x, this.x * v.y, this.x * v.z, this.y * v.x, this.y * v.y, this.y * v.z, this.z * v.x, this.z * v.y, this.z * v.z); }
	distance_to(v) { return Math.hypot(this.x - v.x, this.y - v.y, this.z - v.z); }
	distance_squared_to(v) { const dx = this.x - v.x, dy = this.y - v.y, dz = this.z - v.z; return dx * dx + dy * dy + dz * dz; }
	direction_to(v) { return v.subtract(this).normalized(); }
	angle_to(v) { return Math.atan2(this.cross(v).length(), this.dot(v)); }
	signed_angle_to(v, axis) { const c = this.cross(v), angle = Math.atan2(c.length(), this.dot(v)); return c.dot(axis) < 0 ? -angle : angle; }
	rotated(axis, angle) { return Basis.from_axis_angle(axis, angle).xform(this); }
	lerp(v, t) { return new Vector3(lerp(this.x, v.x, t), lerp(this.y, v.y, t), lerp(this.z, v.z, t)); }
	slerp(v, t) {
		const startSquared = this.length_squared(), endSquared = v.length_squared();
		if (startSquared === 0 || endSquared === 0) return this.lerp(v, t);
		const axis = this.cross(v), axisSquared = axis.length_squared();
		if (axisSquared === 0) return this.lerp(v, t);
		const start = Math.sqrt(startSquared);
		return this.rotated(axis.divide(Math.sqrt(axisSquared)), this.angle_to(v) * t).multiply(lerp(start, Math.sqrt(endSquared), t) / start);
	}
	move_toward(to, delta) { const d = to.subtract(this), l = d.length(); return l <= delta || l < EPSILON ? to : this.add(d.multiply(delta / l)); }
	project(b) { return b.multiply(this.dot(b) / b.length_squared()); }
	slide(n) { return this.subtract(n.multiply(this.dot(n))); }
	bounce(n) { return this.reflect(n).negate(); }
	reflect(n) { return n.multiply(2 * this.dot(n)).subtract(this); }
	abs() { return new Vector3(Math.abs(this.x), Math.abs(this.y), Math.abs(this.z)); }
	floor() { return new Vector3(Math.floor(this.x), Math.floor(this.y), Math.floor(this.z)); }
	ceil() { return new Vector3(Math.ceil(this.x), Math.ceil(this.y), Math.ceil(this.z)); }
	round() { return new Vector3(round(this.x), round(this.y), round(this.z)); }
	sign() { return new Vector3(Math.sign(this.x), Math.sign(this.y), Math.sign(this.z)); }
	posmod(mod) { return new Vector3(fposmod(this.x, mod), fposmod(this.y, mod), fposmod(this.z, mod)); }
	posmodv(mod) { return new Vector3(fposmod(this.x, mod.x), fposmod(this.y, mod.y), fposmod(this.z, mod.z)); }
	snapped(step) { return new Vector3(snapped(this.x, step.x), snapped(this.y, step.y), snapped(this.z, step.z)); }
	snappedf(step) { return new Vector3(snapped(this.x, step), snapped(this.y, step), snapped(this.z, step)); }
	min(v) { return new Vector3(Math.min(this.x, v.x), Math.min(this.y, v.y), Math.min(this.z, v.z)); }
	minf(v) { return new Vector3(Math.min(this.x, v), Math.min(this.y, v), Math.min(this.z, v)); }
	max(v) { return new Vector3(Math.max(this.x, v.x), Math.max(this.y, v.y), Math.max(this.z, v.z)); }
	maxf(v) { return new Vector3(Math.max(this.x, v), Math.max(this.y, v), Math.max(this.z, v)); }
	clamp(lo, hi) { return new Vector3(clampNumber(this.x, lo.x, hi.x), clampNumber(this.y, lo.y, hi.y), clampNumber(this.z, lo.z, hi.z)); }
	clampf(lo, hi) { return new Vector3(clampNumber(this.x, lo, hi), clampNumber(this.y, lo, hi), clampNumber(this.z, lo, hi)); }
	min_axis_index() { return this.x < this.y ? (this.x < this.z ? 0 : 2) : (this.y < this.z ? 1 : 2); }
	max_axis_index() { return this.x < this.y ? (this.y < this.z ? 2 : 1) : (this.x < this.z ? 2 : 0); }
	is_equal_approx(v) { return approx(this.x, v.x) && approx(this.y, v.y) && approx(this.z, v.z); }
	is_zero_approx() { return isZeroApprox(this.x) && isZeroApprox(this.y) && isZeroApprox(this.z); }
	is_finite() { return Number.isFinite(this.x) && Number.isFinite(this.y) && Number.isFinite(this.z); }
	with(changes) {
		for (const key in changes) if (key !== 'x' && key !== 'y' && key !== 'z') return copyWith(this, changes, NO_DERIVED_FIELDS);
		const { x = this.x, y = this.y, z = this.z } = changes;
		return x === this.x && y === this.y && z === this.z ? this : new Vector3(x, y, z);
	}
	equals(v) { return this.x === v.x && this.y === v.y && this.z === v.z; }
	toString() { return `(${this.x}, ${this.y}, ${this.z})`; }
};
Vector3.ZERO = new Vector3(0, 0, 0);
Vector3.ONE = new Vector3(1, 1, 1);
Vector3.UP = new Vector3(0, 1, 0);
Vector3.DOWN = new Vector3(0, -1, 0);
Vector3.FORWARD = new Vector3(0, 0, -1);
Vector3.BACK = new Vector3(0, 0, 1);

const Vector3i = G.Vector3i = class Vector3i {
	constructor(x = 0, y = 0, z = 0) { this.x = x | 0; this.y = y | 0; this.z = z | 0; }
	add(v) { return new Vector3i(this.x + v.x, this.y + v.y, this.z + v.z); }
	subtract(v) { return new Vector3i(this.x - v.x, this.y - v.y, this.z - v.z); }
	multiply(by) { return typeof by === 'number' ? new Vector3i(this.x * by, this.y * by, this.z * by) : new Vector3i(this.x * by.x, this.y * by.y, this.z * by.z); }
	divide(by) { return typeof by === 'number' ? new Vector3i(this.x / by, this.y / by, this.z / by) : new Vector3i(this.x / by.x, this.y / by.y, this.z / by.z); }
	negate() { return new Vector3i(-this.x, -this.y, -this.z); }
	min_axis_index() { return this.x < this.y ? (this.x < this.z ? 0 : 2) : (this.y < this.z ? 1 : 2); }
	max_axis_index() { return this.x < this.y ? (this.y < this.z ? 2 : 1) : (this.x < this.z ? 2 : 0); }
	length() { return Math.sqrt(this.length_squared()); }
	length_squared() { return this.x * this.x + this.y * this.y + this.z * this.z; }
	distance_to(v) { return Math.hypot(this.x - v.x, this.y - v.y, this.z - v.z); }
	distance_squared_to(v) { const dx = this.x - v.x, dy = this.y - v.y, dz = this.z - v.z; return dx * dx + dy * dy + dz * dz; }
	sign() { return new Vector3i(Math.sign(this.x), Math.sign(this.y), Math.sign(this.z)); }
	abs() { return new Vector3i(Math.abs(this.x), Math.abs(this.y), Math.abs(this.z)); }
	clamp(lo, hi) { return new Vector3i(clampNumber(this.x, lo.x, hi.x), clampNumber(this.y, lo.y, hi.y), clampNumber(this.z, lo.z, hi.z)); }
	clampi(lo, hi) { return new Vector3i(clampNumber(this.x, lo, hi), clampNumber(this.y, lo, hi), clampNumber(this.z, lo, hi)); }
	snapped(step) { return new Vector3i(snapped(this.x, step.x), snapped(this.y, step.y), snapped(this.z, step.z)); }
	snappedi(step) { return new Vector3i(snapped(this.x, step), snapped(this.y, step), snapped(this.z, step)); }
	min(v) { return new Vector3i(Math.min(this.x, v.x), Math.min(this.y, v.y), Math.min(this.z, v.z)); }
	mini(v) { return new Vector3i(Math.min(this.x, v), Math.min(this.y, v), Math.min(this.z, v)); }
	max(v) { return new Vector3i(Math.max(this.x, v.x), Math.max(this.y, v.y), Math.max(this.z, v.z)); }
	maxi(v) { return new Vector3i(Math.max(this.x, v), Math.max(this.y, v), Math.max(this.z, v)); }
	with(changes) { return copyWith(this, changes, NO_DERIVED_FIELDS); }
	equals(v) { return this.x === v.x && this.y === v.y && this.z === v.z; }
	toString() { return `(${this.x}, ${this.y}, ${this.z})`; }
};

const Vector4 = G.Vector4 = class Vector4 {
	constructor(x = 0, y = 0, z = 0, w = 0) { this.x = x; this.y = y; this.z = z; this.w = w; }
	with(changes) { return copyWith(this, changes, NO_DERIVED_FIELDS); }
	equals(v) { return this.x === v.x && this.y === v.y && this.z === v.z && this.w === v.w; }
};

const Vector4i = G.Vector4i = class Vector4i {
	constructor(x = 0, y = 0, z = 0, w = 0) { this.x = x | 0; this.y = y | 0; this.z = z | 0; this.w = w | 0; }
	with(changes) { return copyWith(this, changes, NO_DERIVED_FIELDS); }
	equals(v) { return this.x === v.x && this.y === v.y && this.z === v.z && this.w === v.w; }
};

const Color = G.Color = class Color {
	constructor(r = 0, g = 0, b = 0, a = 1) {
		if (typeof r === 'string') { const c = VS(20, 'from_string', r, new Color()); return g === 0 ? c : new Color(c.r, c.g, c.b, g); }
		if (typeof r === 'object') return new Color(r.r, r.g, r.b, g);
		this.r = r; this.g = g; this.b = b; this.a = a;
	}
	get r8() { return clampNumber(round(this.r * 255), 0, 255); }
	get g8() { return clampNumber(round(this.g * 255), 0, 255); }
	get b8() { return clampNumber(round(this.b * 255), 0, 255); }
	get a8() { return clampNumber(round(this.a * 255), 0, 255); }
	get h() {
		const max = Math.max(this.r, this.g, this.b), delta = max - Math.min(this.r, this.g, this.b);
		if (delta === 0) return 0;
		let h = this.r === max ? (this.g - this.b) / delta : this.g === max ? 2 + (this.b - this.r) / delta : 4 + (this.r - this.g) / delta;
		h /= 6;
		return h < 0 ? h + 1 : h;
	}
	get s() { const max = Math.max(this.r, this.g, this.b); return max !== 0 ? (max - Math.min(this.r, this.g, this.b)) / max : 0; }
	get v() { return Math.max(this.r, this.g, this.b); }
	static from_rgba8(r8, g8, b8, a8 = 255) { return new Color(r8 / 255, g8 / 255, b8 / 255, a8 / 255); }
	add(c) { return new Color(this.r + c.r, this.g + c.g, this.b + c.b, this.a + c.a); }
	subtract(c) { return new Color(this.r - c.r, this.g - c.g, this.b - c.b, this.a - c.a); }
	multiply(by) { return typeof by === 'number' ? new Color(this.r * by, this.g * by, this.b * by, this.a * by) : new Color(this.r * by.r, this.g * by.g, this.b * by.b, this.a * by.a); }
	divide(by) { return typeof by === 'number' ? new Color(this.r / by, this.g / by, this.b / by, this.a / by) : new Color(this.r / by.r, this.g / by.g, this.b / by.b, this.a / by.a); }
	negate() { return new Color(1 - this.r, 1 - this.g, 1 - this.b, 1 - this.a); }
	static from_hsv(h, s, v, a = 1) {
		const i = Math.floor(h * 6), f = h * 6 - i, p = v * (1 - s), q = v * (1 - f * s), t = v * (1 - (1 - f) * s);
		const [r, g, b] = [[v, t, p], [q, v, p], [p, v, t], [p, q, v], [t, p, v], [v, p, q]][((i % 6) + 6) % 6];
		return new Color(r, g, b, a);
	}
	lerp(c, t) { return new Color(lerp(this.r, c.r, t), lerp(this.g, c.g, t), lerp(this.b, c.b, t), lerp(this.a, c.a, t)); }
	darkened(amount) { return new Color(this.r * (1 - amount), this.g * (1 - amount), this.b * (1 - amount), this.a); }
	lightened(amount) { return new Color(this.r + (1 - this.r) * amount, this.g + (1 - this.g) * amount, this.b + (1 - this.b) * amount, this.a); }
	inverted() { return new Color(1 - this.r, 1 - this.g, 1 - this.b, this.a); }
	is_equal_approx(c) { return approx(this.r, c.r) && approx(this.g, c.g) && approx(this.b, c.b) && approx(this.a, c.a); }
	with(changes) {
		for (const key in changes) if (key !== 'r' && key !== 'g' && key !== 'b' && key !== 'a') return copyWith(this, changes, COLOR_SETTERS);
		const { r = this.r, g = this.g, b = this.b, a = this.a } = changes;
		return r === this.r && g === this.g && b === this.b && a === this.a ? this : new Color(r, g, b, a);
	}
	equals(c) { return this.r === c.r && this.g === c.g && this.b === c.b && this.a === c.a; }
	toString() { return `(${this.r}, ${this.g}, ${this.b}, ${this.a})`; }
};
Color.WHITE = new Color(1, 1, 1, 1);
Color.BLACK = new Color(0, 0, 0, 1);
Color.RED = new Color(1, 0, 0, 1);
Color.GREEN = new Color(0, 1, 0, 1);
Color.BLUE = new Color(0, 0, 1, 1);
Color.TRANSPARENT = new Color(1, 1, 1, 0);

const Quaternion = G.Quaternion = class Quaternion {
	constructor(x = 0, y = 0, z = 0, w = 1) {
		if (typeof x === 'object') {
			if (x instanceof Basis) return x.get_quaternion();
			if (typeof y === 'number') return Quaternion.from_axis_angle(x, y);
			return Quaternion.from_arc(x, y);
		}
		this.x = x; this.y = y; this.z = z; this.w = w;
	}
	static from_axis_angle(axis, angle) {
		const d = axis.length();
		if (d === 0) return new Quaternion(0, 0, 0, 0);
		const s = Math.sin(angle * 0.5) / d;
		return new Quaternion(axis.x * s, axis.y * s, axis.z * s, Math.cos(angle * 0.5));
	}
	static from_arc(from, to) {
		const n0 = from.normalized(), n1 = to.normalized(), d = n0.dot(n1);
		if (Math.abs(d) > 0.99999975) {
			if (d >= 0) return new Quaternion();
			const axis = n0.cross(Math.abs(n0.x) <= Math.abs(n0.y) && Math.abs(n0.x) <= Math.abs(n0.z) ? Vector3.RIGHT : Vector3.UP).normalized();
			return new Quaternion(axis.x, axis.y, axis.z, 0);
		}
		const c = n0.cross(n1), root = Math.sqrt((1 + d) * 2);
		return new Quaternion(c.x / root, c.y / root, c.z / root, root * 0.5).normalized();
	}
	static from_euler(euler) {
		const c1 = Math.cos(euler.y * 0.5), s1 = Math.sin(euler.y * 0.5), c2 = Math.cos(euler.x * 0.5), s2 = Math.sin(euler.x * 0.5), c3 = Math.cos(euler.z * 0.5), s3 = Math.sin(euler.z * 0.5);
		return new Quaternion(s1 * c2 * s3 + c1 * s2 * c3, s1 * c2 * c3 - c1 * s2 * s3, -s1 * s2 * c3 + c1 * c2 * s3, s1 * s2 * s3 + c1 * c2 * c3);
	}
	add(q) { return new Quaternion(this.x + q.x, this.y + q.y, this.z + q.z, this.w + q.w); }
	subtract(q) { return new Quaternion(this.x - q.x, this.y - q.y, this.z - q.z, this.w - q.w); }
	negate() { return new Quaternion(-this.x, -this.y, -this.z, -this.w); }
	multiply(by) {
		if (typeof by === 'number') return new Quaternion(this.x * by, this.y * by, this.z * by, this.w * by);
		if (by instanceof Vector3) return this.xform(by);
		return new Quaternion(
			this.w * by.x + this.x * by.w + this.y * by.z - this.z * by.y,
			this.w * by.y + this.y * by.w + this.z * by.x - this.x * by.z,
			this.w * by.z + this.z * by.w + this.x * by.y - this.y * by.x,
			this.w * by.w - this.x * by.x - this.y * by.y - this.z * by.z);
	}
	xform(v) {
		const u = new Vector3(this.x, this.y, this.z), uv = u.cross(v);
		return v.add(uv.multiply(this.w).add(u.cross(uv)).multiply(2));
	}
	length() { return Math.sqrt(this.length_squared()); }
	length_squared() { return this.x * this.x + this.y * this.y + this.z * this.z + this.w * this.w; }
	normalized() { const l = this.length(); return new Quaternion(this.x / l, this.y / l, this.z / l, this.w / l); }
	is_normalized() { return Math.abs(this.length_squared() - 1) < 0.001; }
	inverse() { return new Quaternion(-this.x, -this.y, -this.z, this.w); }
	dot(q) { return this.x * q.x + this.y * q.y + this.z * q.z + this.w * q.w; }
	angle_to(q) { const d = this.dot(q); return Math.acos(clampNumber(d * d * 2 - 1, -1, 1)); }
	slerp(to, weight) {
		let cosom = this.dot(to), target = to;
		if (cosom < 0) { cosom = -cosom; target = to.negate(); }
		let scale0 = 1 - weight, scale1 = weight;
		if (1 - cosom > EPSILON) {
			const omega = Math.acos(cosom), sinom = Math.sin(omega);
			scale0 = Math.sin((1 - weight) * omega) / sinom;
			scale1 = Math.sin(weight * omega) / sinom;
		}
		return new Quaternion(scale0 * this.x + scale1 * target.x, scale0 * this.y + scale1 * target.y, scale0 * this.z + scale1 * target.z, scale0 * this.w + scale1 * target.w);
	}
	get_euler(order = 2) { return Basis.from_quaternion(this).get_euler(order); }
	get_axis() { if (Math.abs(this.w) > 1 - EPSILON) return new Vector3(this.x, this.y, this.z); const r = 1 / Math.sqrt(1 - this.w * this.w); return new Vector3(this.x * r, this.y * r, this.z * r); }
	get_angle() { return 2 * Math.acos(this.w); }
	is_equal_approx(q) { return approx(this.x, q.x) && approx(this.y, q.y) && approx(this.z, q.z) && approx(this.w, q.w); }
	is_finite() { return Number.isFinite(this.x) && Number.isFinite(this.y) && Number.isFinite(this.z) && Number.isFinite(this.w); }
	with(changes) { return copyWith(this, changes, NO_DERIVED_FIELDS); }
	equals(q) { return this.x === q.x && this.y === q.y && this.z === q.z && this.w === q.w; }
	toString() { return `(${this.x}, ${this.y}, ${this.z}, ${this.w})`; }
};
Quaternion.IDENTITY = new Quaternion();

const Rect2 = G.Rect2 = class Rect2 {
	constructor(x = 0, y = 0, width = 0, height = 0) {
		if (typeof x === 'object') return new Rect2(x.x, x.y, y.x, y.y);
		this.x = x; this.y = y; this.width = width; this.height = height;
	}
	get position() { return new Vector2(this.x, this.y); }
	get size() { return new Vector2(this.width, this.height); }
	get end() { return new Vector2(this.x + this.width, this.y + this.height); }
	get_center() { return new Vector2(this.x + this.width / 2, this.y + this.height / 2); }
	get_area() { return this.width * this.height; }
	has_point(p) { return p.x >= this.x && p.y >= this.y && p.x < this.x + this.width && p.y < this.y + this.height; }
	has_area() { return this.width > 0 && this.height > 0; }
	intersects(r, include_borders = false) {
		if (include_borders) return this.x <= r.x + r.width && r.x <= this.x + this.width && this.y <= r.y + r.height && r.y <= this.y + this.height;
		return this.x < r.x + r.width && r.x < this.x + this.width && this.y < r.y + r.height && r.y < this.y + this.height;
	}
	intersection(r) {
		if (!this.intersects(r)) return new Rect2();
		const x = Math.max(this.x, r.x), y = Math.max(this.y, r.y);
		return new Rect2(x, y, Math.min(this.x + this.width, r.x + r.width) - x, Math.min(this.y + this.height, r.y + r.height) - y);
	}
	expand(to) { const x = Math.min(this.x, to.x), y = Math.min(this.y, to.y); return new Rect2(x, y, Math.max(this.x + this.width, to.x) - x, Math.max(this.y + this.height, to.y) - y); }
	abs() { return new Rect2(this.x + Math.min(this.width, 0), this.y + Math.min(this.height, 0), Math.abs(this.width), Math.abs(this.height)); }
	encloses(r) { return r.x >= this.x && r.y >= this.y && r.x + r.width <= this.x + this.width && r.y + r.height <= this.y + this.height; }
	grow(by) { return new Rect2(this.x - by, this.y - by, this.width + by * 2, this.height + by * 2); }
	merge(r) { const x = Math.min(this.x, r.x), y = Math.min(this.y, r.y); return new Rect2(x, y, Math.max(this.x + this.width, r.x + r.width) - x, Math.max(this.y + this.height, r.y + r.height) - y); }
	with(changes) { return copyWith(this, changes, RECT_SETTERS); }
	equals(r) { return this.x === r.x && this.y === r.y && this.width === r.width && this.height === r.height; }
};

const Rect2i = G.Rect2i = class Rect2i {
	constructor(x = 0, y = 0, width = 0, height = 0) {
		if (typeof x === 'object') return new Rect2i(x.x, x.y, y.x, y.y);
		this.x = x | 0; this.y = y | 0; this.width = width | 0; this.height = height | 0;
	}
	get position() { return new Vector2i(this.x, this.y); }
	get size() { return new Vector2i(this.width, this.height); }
	get end() { return new Vector2i(this.x + this.width, this.y + this.height); }
	get_center() { return new Vector2i(this.x + ((this.width / 2) | 0), this.y + ((this.height / 2) | 0)); }
	get_area() { return this.width * this.height; }
	has_area() { return this.width > 0 && this.height > 0; }
	has_point(p) { return p.x >= this.x && p.y >= this.y && p.x < this.x + this.width && p.y < this.y + this.height; }
	intersects(r) { return this.x < r.x + r.width && r.x < this.x + this.width && this.y < r.y + r.height && r.y < this.y + this.height; }
	encloses(r) { return r.x >= this.x && r.y >= this.y && r.x + r.width <= this.x + this.width && r.y + r.height <= this.y + this.height; }
	intersection(r) {
		if (!this.intersects(r)) return new Rect2i();
		const x = Math.max(this.x, r.x), y = Math.max(this.y, r.y);
		return new Rect2i(x, y, Math.min(this.x + this.width, r.x + r.width) - x, Math.min(this.y + this.height, r.y + r.height) - y);
	}
	merge(r) { const x = Math.min(this.x, r.x), y = Math.min(this.y, r.y); return new Rect2i(x, y, Math.max(this.x + this.width, r.x + r.width) - x, Math.max(this.y + this.height, r.y + r.height) - y); }
	expand(to) { const x = Math.min(this.x, to.x), y = Math.min(this.y, to.y); return new Rect2i(x, y, Math.max(this.x + this.width, to.x) - x, Math.max(this.y + this.height, to.y) - y); }
	grow(by) { return new Rect2i(this.x - by, this.y - by, this.width + by * 2, this.height + by * 2); }
	grow_individual(left, top, right, bottom) { return new Rect2i(this.x - left, this.y - top, this.width + left + right, this.height + top + bottom); }
	grow_side(side, amount) { return this.grow_individual(side === 0 ? amount : 0, side === 1 ? amount : 0, side === 2 ? amount : 0, side === 3 ? amount : 0); }
	abs() { return new Rect2i(this.x + Math.min(this.width, 0), this.y + Math.min(this.height, 0), Math.abs(this.width), Math.abs(this.height)); }
	with(changes) { return copyWith(this, changes, RECT_SETTERS); }
	equals(r) { return this.x === r.x && this.y === r.y && this.width === r.width && this.height === r.height; }
};

const Plane = G.Plane = class Plane {
	constructor(x = 0, y = 0, z = 0, d = 0) {
		if (typeof x === 'object') {
			if (typeof y === 'object' && typeof z === 'object') { const n = x.subtract(z).cross(x.subtract(y)).normalized(); return new Plane(n.x, n.y, n.z, n.dot(x)); }
			return new Plane(x.x, x.y, x.z, typeof y === 'object' ? x.dot(y) : y);
		}
		this.x = x; this.y = y; this.z = z; this.d = d;
	}
	get normal() { return new Vector3(this.x, this.y, this.z); }
	negate() { return new Plane(-this.x, -this.y, -this.z, -this.d); }
	normalized() { const l = Math.hypot(this.x, this.y, this.z); return l === 0 ? new Plane(0, 0, 0, 0) : new Plane(this.x / l, this.y / l, this.z / l, this.d / l); }
	get_center() { return new Vector3(this.x * this.d, this.y * this.d, this.z * this.d); }
	distance_to(p) { return this.x * p.x + this.y * p.y + this.z * p.z - this.d; }
	is_point_over(p) { return this.x * p.x + this.y * p.y + this.z * p.z > this.d; }
	has_point(p, tolerance = 1e-5) { return Math.abs(this.distance_to(p)) <= tolerance; }
	project(p) { return p.subtract(this.normal.multiply(this.distance_to(p))); }
	intersects_ray(from, dir) {
		const den = this.x * dir.x + this.y * dir.y + this.z * dir.z;
		if (isZeroApprox(den)) return null;
		const distance = this.distance_to(from) / den;
		return distance > EPSILON ? null : from.subtract(dir.multiply(distance));
	}
	intersects_segment(from, to) {
		const segment = from.subtract(to), den = this.x * segment.x + this.y * segment.y + this.z * segment.z;
		if (isZeroApprox(den)) return null;
		const distance = this.distance_to(from) / den;
		return distance < -EPSILON || distance > 1 + EPSILON ? null : from.subtract(segment.multiply(distance));
	}
	is_equal_approx(p) { return approx(this.x, p.x) && approx(this.y, p.y) && approx(this.z, p.z) && approx(this.d, p.d); }
	with(changes) { return copyWith(this, changes, PLANE_SETTERS); }
	equals(p) { return this.x === p.x && this.y === p.y && this.z === p.z && this.d === p.d; }
};

const AABB = G.AABB = class AABB {
	constructor(x = 0, y = 0, z = 0, width = 0, height = 0, depth = 0) { this.x = x; this.y = y; this.z = z; this.width = width; this.height = height; this.depth = depth; }
	get position() { return new Vector3(this.x, this.y, this.z); }
	get size() { return new Vector3(this.width, this.height, this.depth); }
	with(changes) { return copyWith(this, changes, AABB_SETTERS); }
};

const Transform2D = G.Transform2D = class Transform2D {
	constructor(xx = 1, xy = 0, yx = 0, yy = 1, ox = 0, oy = 0) { this.xx = xx; this.xy = xy; this.yx = yx; this.yy = yy; this.ox = ox; this.oy = oy; }
	static from_rotation(rotation, position = Vector2.ZERO, scale = Vector2.ONE) {
		const c = Math.cos(rotation), s = Math.sin(rotation);
		return new Transform2D(c * scale.x, s * scale.x, -s * scale.y, c * scale.y, position.x, position.y);
	}
	get x() { return new Vector2(this.xx, this.xy); }
	get y() { return new Vector2(this.yx, this.yy); }
	get origin() { return new Vector2(this.ox, this.oy); }
	get_rotation() { return Math.atan2(this.xy, this.xx); }
	get_origin() { return this.origin; }
	get_scale() { const det = this.xx * this.yy - this.xy * this.yx; return new Vector2(Math.hypot(this.xx, this.xy), Math.sign(det) * Math.hypot(this.yx, this.yy)); }
	basis_xform(v) { return new Vector2(this.xx * v.x + this.yx * v.y, this.xy * v.x + this.yy * v.y); }
	xform(v) { return new Vector2(this.xx * v.x + this.yx * v.y + this.ox, this.xy * v.x + this.yy * v.y + this.oy); }
	multiply(t) { return new Transform2D(this.xx * t.xx + this.yx * t.xy, this.xy * t.xx + this.yy * t.xy, this.xx * t.yx + this.yx * t.yy, this.xy * t.yx + this.yy * t.yy, this.xx * t.ox + this.yx * t.oy + this.ox, this.xy * t.ox + this.yy * t.oy + this.oy); }
	translated(offset) { return new Transform2D(this.xx, this.xy, this.yx, this.yy, this.ox + offset.x, this.oy + offset.y); }
	rotated(angle) { return Transform2D.from_rotation(angle).multiply(this); }
	scaled(scale) { return new Transform2D(this.xx * scale.x, this.xy * scale.y, this.yx * scale.x, this.yy * scale.y, this.ox * scale.x, this.oy * scale.y); }
	affine_inverse() { const det = this.xx * this.yy - this.xy * this.yx, i = 1 / det; const xx = this.yy * i, xy = -this.xy * i, yx = -this.yx * i, yy = this.xx * i; return new Transform2D(xx, xy, yx, yy, -(xx * this.ox + yx * this.oy), -(xy * this.ox + yy * this.oy)); }
	with(changes) { return copyWith(this, changes, TRANSFORM2D_SETTERS); }
	equals(t) { return this.xx === t.xx && this.xy === t.xy && this.yx === t.yx && this.yy === t.yy && this.ox === t.ox && this.oy === t.oy; }
};
Transform2D.IDENTITY = new Transform2D();

const Basis = G.Basis = class Basis {
	constructor(xx = 1, xy = 0, xz = 0, yx = 0, yy = 1, yz = 0, zx = 0, zy = 0, zz = 1) {
		if (typeof xx === 'object') {
			if (xx instanceof Quaternion) return Basis.from_quaternion(xx);
			if (typeof xy === 'number') return Basis.from_axis_angle(xx, xy);
			return new Basis(xx.x, xy.x, xz.x, xx.y, xy.y, xz.y, xx.z, xy.z, xz.z);
		}
		this.xx = xx; this.xy = xy; this.xz = xz; this.yx = yx; this.yy = yy; this.yz = yz; this.zx = zx; this.zy = zy; this.zz = zz;
	}
	static from_axis_angle(axis, angle) {
		const c = Math.cos(angle), s = Math.sin(angle), t = 1 - c, x = axis.x, y = axis.y, z = axis.z;
		return new Basis(x * x + c * (1 - x * x), x * y * t - z * s, x * z * t + y * s, x * y * t + z * s, y * y + c * (1 - y * y), y * z * t - x * s, x * z * t - y * s, y * z * t + x * s, z * z + c * (1 - z * z));
	}
	static from_quaternion(q) {
		const s = 2 / q.length_squared(), xs = q.x * s, ys = q.y * s, zs = q.z * s, wx = q.w * xs, wy = q.w * ys, wz = q.w * zs;
		const xx = q.x * xs, xy = q.x * ys, xz = q.x * zs, yy = q.y * ys, yz = q.y * zs, zz = q.z * zs;
		return new Basis(1 - (yy + zz), xy - wz, xz + wy, xy + wz, 1 - (xx + zz), yz - wx, xz - wy, yz + wx, 1 - (xx + yy));
	}
	static from_scale(scale) { return new Basis(scale.x, 0, 0, 0, scale.y, 0, 0, 0, scale.z); }
	static from_euler(euler, order = 2) {
		let c = Math.cos(euler.x), s = Math.sin(euler.x);
		const x = new Basis(1, 0, 0, 0, c, -s, 0, s, c);
		c = Math.cos(euler.y); s = Math.sin(euler.y);
		const y = new Basis(c, 0, s, 0, 1, 0, -s, 0, c);
		c = Math.cos(euler.z); s = Math.sin(euler.z);
		const z = new Basis(c, -s, 0, s, c, 0, 0, 0, 1);
		switch (order) {
			case 0: return x.multiply(y.multiply(z));
			case 1: return x.multiply(z).multiply(y);
			case 2: return y.multiply(x).multiply(z);
			case 3: return y.multiply(z).multiply(x);
			case 4: return z.multiply(x).multiply(y);
			case 5: return z.multiply(y).multiply(x);
		}
		return VS(17, 'from_euler', euler, order);
	}
	static looking_at(target, up = Vector3.UP, use_model_front = false) {
		if (target.is_zero_approx() || up.is_zero_approx()) return VS(17, 'looking_at', target, up, use_model_front);
		const z = use_model_front ? target.normalized() : target.normalized().negate(), crossed = up.cross(z);
		if (crossed.is_zero_approx()) return VS(17, 'looking_at', target, up, use_model_front);
		const x = crossed.normalized(), y = z.cross(x);
		return new Basis(x.x, y.x, z.x, x.y, y.y, z.y, x.z, y.z, z.z);
	}
	get x() { return new Vector3(this.xx, this.yx, this.zx); }
	get y() { return new Vector3(this.xy, this.yy, this.zy); }
	get z() { return new Vector3(this.xz, this.yz, this.zz); }
	multiply(by) {
		if (typeof by === 'number') return new Basis(this.xx * by, this.xy * by, this.xz * by, this.yx * by, this.yy * by, this.yz * by, this.zx * by, this.zy * by, this.zz * by);
		if (by instanceof Vector3) return this.xform(by);
		return new Basis(
			this.xx * by.xx + this.xy * by.yx + this.xz * by.zx, this.xx * by.xy + this.xy * by.yy + this.xz * by.zy, this.xx * by.xz + this.xy * by.yz + this.xz * by.zz,
			this.yx * by.xx + this.yy * by.yx + this.yz * by.zx, this.yx * by.xy + this.yy * by.yy + this.yz * by.zy, this.yx * by.xz + this.yy * by.yz + this.yz * by.zz,
			this.zx * by.xx + this.zy * by.yx + this.zz * by.zx, this.zx * by.xy + this.zy * by.yy + this.zz * by.zy, this.zx * by.xz + this.zy * by.yz + this.zz * by.zz);
	}
	xform(v) { return new Vector3(this.xx * v.x + this.xy * v.y + this.xz * v.z, this.yx * v.x + this.yy * v.y + this.yz * v.z, this.zx * v.x + this.zy * v.y + this.zz * v.z); }
	xform_inv(v) { return new Vector3(this.xx * v.x + this.yx * v.y + this.zx * v.z, this.xy * v.x + this.yy * v.y + this.zy * v.z, this.xz * v.x + this.yz * v.y + this.zz * v.z); }
	tdotx(v) { return this.xx * v.x + this.yx * v.y + this.zx * v.z; }
	tdoty(v) { return this.xy * v.x + this.yy * v.y + this.zy * v.z; }
	tdotz(v) { return this.xz * v.x + this.yz * v.y + this.zz * v.z; }
	determinant() { return this.xx * (this.yy * this.zz - this.zy * this.yz) - this.yx * (this.xy * this.zz - this.zy * this.xz) + this.zx * (this.xy * this.yz - this.yy * this.xz); }
	transposed() { return new Basis(this.xx, this.yx, this.zx, this.xy, this.yy, this.zy, this.xz, this.yz, this.zz); }
	inverse() {
		const c0 = this.yy * this.zz - this.yz * this.zy, c1 = this.yz * this.zx - this.yx * this.zz, c2 = this.yx * this.zy - this.yy * this.zx;
		const s = 1 / (this.xx * c0 + this.xy * c1 + this.xz * c2);
		return new Basis(c0 * s, (this.xz * this.zy - this.xy * this.zz) * s, (this.xy * this.yz - this.xz * this.yy) * s,
			c1 * s, (this.xx * this.zz - this.xz * this.zx) * s, (this.xz * this.yx - this.xx * this.yz) * s,
			c2 * s, (this.xy * this.zx - this.xx * this.zy) * s, (this.xx * this.yy - this.xy * this.yx) * s);
	}
	orthonormalized() {
		const x = this.x.normalized(), yRaw = this.y, y = yRaw.subtract(x.multiply(x.dot(yRaw))).normalized(), zRaw = this.z;
		const z = zRaw.subtract(x.multiply(x.dot(zRaw))).subtract(y.multiply(y.dot(zRaw))).normalized();
		return new Basis(x.x, y.x, z.x, x.y, y.y, z.y, x.z, y.z, z.z);
	}
	rotated(axis, angle) { return Basis.from_axis_angle(axis, angle).multiply(this); }
	scaled(scale) { return new Basis(this.xx * scale.x, this.xy * scale.x, this.xz * scale.x, this.yx * scale.y, this.yy * scale.y, this.yz * scale.y, this.zx * scale.z, this.zy * scale.z, this.zz * scale.z); }
	scaled_local(scale) { return new Basis(this.xx * scale.x, this.xy * scale.y, this.xz * scale.z, this.yx * scale.x, this.yy * scale.y, this.yz * scale.z, this.zx * scale.x, this.zy * scale.y, this.zz * scale.z); }
	get_scale() { const sign = Math.sign(this.determinant()); return new Vector3(Math.hypot(this.xx, this.yx, this.zx) * sign, Math.hypot(this.xy, this.yy, this.zy) * sign, Math.hypot(this.xz, this.yz, this.zz) * sign); }
	get_euler(order = 2) {
		if (order !== 2) return VM(this, 'get_euler', order);
		const m12 = this.yz, epsilon = 0.00000025;
		if (m12 >= 1 - epsilon) return new Vector3(-Math.PI * 0.5, -Math.atan2(this.xy, this.xx), 0);
		if (m12 <= -(1 - epsilon)) return new Vector3(Math.PI * 0.5, Math.atan2(this.xy, this.xx), 0);
		if (this.yx === 0 && this.xy === 0 && this.xz === 0 && this.zx === 0 && this.xx === 1) return new Vector3(Math.atan2(-m12, this.yy), 0, 0);
		return new Vector3(Math.asin(-m12), Math.atan2(this.xz, this.zz), Math.atan2(this.yx, this.yy));
	}
	get_quaternion() {
		const trace = this.xx + this.yy + this.zz;
		if (trace > 0) {
			const root = Math.sqrt(trace + 1), s = 0.5 / root;
			return new Quaternion((this.zy - this.yz) * s, (this.xz - this.zx) * s, (this.yx - this.xy) * s, root * 0.5);
		}
		const m = [[this.xx, this.xy, this.xz], [this.yx, this.yy, this.yz], [this.zx, this.zy, this.zz]], q = [0, 0, 0, 0];
		const i = this.xx < this.yy ? (this.yy < this.zz ? 2 : 1) : (this.xx < this.zz ? 2 : 0), j = (i + 1) % 3, k = (i + 2) % 3;
		const root = Math.sqrt(m[i][i] - m[j][j] - m[k][k] + 1), s = 0.5 / root;
		q[i] = root * 0.5;
		q[3] = (m[k][j] - m[j][k]) * s;
		q[j] = (m[j][i] + m[i][j]) * s;
		q[k] = (m[k][i] + m[i][k]) * s;
		return new Quaternion(q[0], q[1], q[2], q[3]);
	}
	get_rotation_quaternion() { const m = this.orthonormalized(); return (m.determinant() < 0 ? m.multiply(-1) : m).get_quaternion(); }
	is_equal_approx(b) { return approx(this.xx, b.xx) && approx(this.xy, b.xy) && approx(this.xz, b.xz) && approx(this.yx, b.yx) && approx(this.yy, b.yy) && approx(this.yz, b.yz) && approx(this.zx, b.zx) && approx(this.zy, b.zy) && approx(this.zz, b.zz); }
	with(changes) { return copyWith(this, changes, BASIS_SETTERS); }
	equals(b) { return this.xx === b.xx && this.xy === b.xy && this.xz === b.xz && this.yx === b.yx && this.yy === b.yy && this.yz === b.yz && this.zx === b.zx && this.zy === b.zy && this.zz === b.zz; }
};
Basis.IDENTITY = new Basis();

const Transform3D = G.Transform3D = class Transform3D {
	constructor(xx = 1, xy = 0, xz = 0, yx = 0, yy = 1, yz = 0, zx = 0, zy = 0, zz = 1, ox = 0, oy = 0, oz = 0) {
		if (typeof xx === 'object') {
			if (xx instanceof Basis) return Transform3D.from_basis(xx, xy ?? Vector3.ZERO);
			return Transform3D.from_basis(new Basis(xx, xy, xz), yx);
		}
		this.xx = xx; this.xy = xy; this.xz = xz; this.yx = yx; this.yy = yy; this.yz = yz; this.zx = zx; this.zy = zy; this.zz = zz; this.ox = ox; this.oy = oy; this.oz = oz;
	}
	static from_basis(b, origin) { return new Transform3D(b.xx, b.xy, b.xz, b.yx, b.yy, b.yz, b.zx, b.zy, b.zz, origin.x, origin.y, origin.z); }
	get basis() { return new Basis(this.xx, this.xy, this.xz, this.yx, this.yy, this.yz, this.zx, this.zy, this.zz); }
	get origin() { return new Vector3(this.ox, this.oy, this.oz); }
	multiply(by) {
		if (by instanceof Vector3) return this.xform(by);
		if (typeof by === 'number') return Transform3D.from_basis(this.basis.multiply(by), this.origin.multiply(by));
		return Transform3D.from_basis(this.basis.multiply(by.basis), this.xform(by.origin));
	}
	xform(v) { return new Vector3(this.xx * v.x + this.xy * v.y + this.xz * v.z + this.ox, this.yx * v.x + this.yy * v.y + this.yz * v.z + this.oy, this.zx * v.x + this.zy * v.y + this.zz * v.z + this.oz); }
	xform_inv(v) { return this.basis.xform_inv(v.subtract(this.origin)); }
	inverse() { const b = this.basis.transposed(); return Transform3D.from_basis(b, b.xform(this.origin.negate())); }
	affine_inverse() { const b = this.basis.inverse(); return Transform3D.from_basis(b, b.xform(this.origin.negate())); }
	orthonormalized() { return Transform3D.from_basis(this.basis.orthonormalized(), this.origin); }
	rotated(axis, angle) { const b = Basis.from_axis_angle(axis, angle); return Transform3D.from_basis(b.multiply(this.basis), b.xform(this.origin)); }
	rotated_local(axis, angle) { return Transform3D.from_basis(this.basis.multiply(Basis.from_axis_angle(axis, angle)), this.origin); }
	scaled(scale) { return Transform3D.from_basis(this.basis.scaled(scale), this.origin.multiply(scale)); }
	scaled_local(scale) { return Transform3D.from_basis(this.basis.scaled_local(scale), this.origin); }
	translated(offset) { return new Transform3D(this.xx, this.xy, this.xz, this.yx, this.yy, this.yz, this.zx, this.zy, this.zz, this.ox + offset.x, this.oy + offset.y, this.oz + offset.z); }
	translated_local(offset) { return Transform3D.from_basis(this.basis, this.origin.add(this.basis.xform(offset))); }
	looking_at(target, up = Vector3.UP, use_model_front = false) { return Transform3D.from_basis(Basis.looking_at(target.subtract(this.origin), up, use_model_front), this.origin); }
	interpolate_with(to, weight) {
		const from = this.basis, end = to.basis, rotation = from.get_rotation_quaternion().slerp(end.get_rotation_quaternion(), weight).normalized();
		return Transform3D.from_basis(Basis.from_quaternion(rotation).scaled_local(from.get_scale().lerp(end.get_scale(), weight)), this.origin.lerp(to.origin, weight));
	}
	is_equal_approx(t) { return this.basis.is_equal_approx(t.basis) && this.origin.is_equal_approx(t.origin); }
	with(changes) { return copyWith(this, changes, TRANSFORM3D_SETTERS); }
	equals(t) { return this.basis.equals(t.basis) && this.ox === t.ox && this.oy === t.oy && this.oz === t.oz; }
};
Transform3D.IDENTITY = new Transform3D();

const Projection = G.Projection = class Projection {
	constructor(c0x = 1, c0y = 0, c0z = 0, c0w = 0, c1x = 0, c1y = 1, c1z = 0, c1w = 0, c2x = 0, c2y = 0, c2z = 1, c2w = 0, c3x = 0, c3y = 0, c3z = 0, c3w = 1) {
		this.c0x = c0x; this.c0y = c0y; this.c0z = c0z; this.c0w = c0w; this.c1x = c1x; this.c1y = c1y; this.c1z = c1z; this.c1w = c1w;
		this.c2x = c2x; this.c2y = c2y; this.c2z = c2z; this.c2w = c2w; this.c3x = c3x; this.c3y = c3y; this.c3z = c3z; this.c3w = c3w;
	}
};

const RID = G.RID = class RID {
	constructor(id = 0) { this.id = id; }
	is_valid() { return this.id !== 0; }
	equals(r) { return r !== null && this.id === r.id; }
};
