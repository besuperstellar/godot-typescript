// The page engine's JavaScript half (the web build; src/page/*.cpp is the C++ half). Installed as
// globalThis.typescriptPage, which the side module's EM_JS functions call, and imported by the export's loader
// (typescript/loader.js) and by the `godot` module (typescript/godot.js, generated), whose layer runs over
// pageNatives(). Every crossing carries numbers; strings, Variants and handle lists sit in two areas of wasm memory
// both sides read in place (src/page/areas.h). Each function the side module calls catches every exception and
// returns a status, so no JavaScript exception unwinds through wasm frames that hold C++ objects; the only throw
// across them is throwError, from an export, before any C++ object with a destructor exists.

// Variant.Type values, and the page's own tags for what crosses without a Variant.Type of its own.
const NIL = 0, BOOL = 1, INT = 2, FLOAT = 3, STRING = 4, RID = 23, OBJECT = 24, CALLABLE = 25, DICTIONARY = 27, ARRAY = 28;
const PACKED_BYTE = 29, PACKED_INT32 = 30, PACKED_INT64 = 31, PACKED_FLOAT32 = 32, PACKED_FLOAT64 = 33;
const PACKED_STRING = 34, PACKED_VECTOR2 = 35, PACKED_VECTOR3 = 36, PACKED_COLOR = 37, PACKED_VECTOR4 = 38;
const EXACT_INT = 102; // an int past 2^53: [102, low 32 bits, high 32 bits]
const HELD_CALLABLE = 125; // a Godot Callable the page holds as a function: [125, id]
const TYPED_ARRAYS = [[Uint8Array, PACKED_BYTE], [Int32Array, PACKED_INT32], [BigInt64Array, PACKED_INT64], [Float32Array, PACKED_FLOAT32], [Float64Array, PACKED_FLOAT64]];
const TYPED_ARRAY_OF = { [PACKED_BYTE]: Uint8Array, [PACKED_INT32]: Int32Array, [PACKED_INT64]: BigInt64Array, [PACKED_FLOAT32]: Float32Array, [PACKED_FLOAT64]: Float64Array };
// The side module's exports, in the order of src/page/exports.cpp's table.
const EXPORTS = ['intern', 'construct', 'methodBind', 'callBind', 'callUtility', 'valueMethod', 'valueStatic', 'defaultResource', 'singleton', 'rewrap', 'freeObject', 'loadScript', 'callHeld', 'growValues', 'growBytes', 'setUpReachable', 'addPackModules'];
const THROWN = ['', 'the Godot object behind this value has been freed', 'an argument is a Godot object of the wrong class', 'an argument must be a Godot object or null'];
// How many times evaluate_ahead and add_pack_modules import a module, a frame apart, while its import rejects (see
// importUntilEvaluated). A module that threw counts as failed whether its import rejects or resolves, since it never
// registered itself.
const IMPORT_ATTEMPTS = 5;
// The areas' table (src/page/areas.h AREA_*), int32s: the values area and its capacity in doubles, the byte area and
// its capacity in bytes, then side results.
const AREA_VALUES = 0, AREA_VALUE_CAPACITY = 1, AREA_BYTES = 2, AREA_BYTE_CAPACITY = 3, AREA_SIDE = 4;

const HELD = Symbol('godot callable');
const CLASS_INDEX = Symbol('godot class');

let installed = false;
let X = null; // the exports, by name
let memory = null; // () => the wasm memory's current ArrayBuffer
let areas = 0; // the table's address
let F64 = null, I32 = null, U32 = null, U8 = null;
let valuesAt = 0, valueCapacity = 0, bytesAt = 0, byteCapacity = 0;
let natives = null; // pageNatives' result, once the godot module made it
let manifest = { modules: [], expected_to_fail: [], start: [] };
const registry = new Map(); // res:// path -> { namespace } or { error }

// Views of wasm memory, made again when it grows (a view of the old buffer then has length 0).
function views() {
	const buffer = memory();
	if (U8 === null || U8.buffer !== buffer) {
		F64 = new Float64Array(buffer);
		I32 = new Int32Array(buffer);
		U32 = new Uint32Array(buffer);
		U8 = new Uint8Array(buffer);
	}
	const table = areas >> 2;
	valuesAt = I32[table + AREA_VALUES] >> 3;
	valueCapacity = I32[table + AREA_VALUE_CAPACITY];
	bytesAt = I32[table + AREA_BYTES];
	byteCapacity = I32[table + AREA_BYTE_CAPACITY];
}

function side(at) {
	return I32[(areas >> 2) + AREA_SIDE + at];
}

// ---------------------------------------------------------------------------------------------------------------
// Strings, as UTF-32 both ways (Godot's own layout).

let cursor = 0; // the next double of the values area being written
let byteCursor = 0; // the next free byte of the byte area

function begin() {
	views();
	cursor = 0;
	byteCursor = 0;
}

function needValues(count) {
	if (cursor + count <= valueCapacity) return;
	X.growValues(cursor + count + 1024);
	views();
}

// Room for `count` code points at the byte cursor, 4-aligned; their U32 index.
function reserveText(count) {
	byteCursor = (byteCursor + 3) & ~3;
	if (byteCursor + count * 4 > byteCapacity) {
		X.growBytes(byteCursor + count * 4 + 65536);
		views();
	}
	const at = (bytesAt + byteCursor) >> 2;
	return at;
}

function writeText(text) {
	const at = reserveText(text.length);
	let written = 0;
	for (let index = 0; index < text.length; index++) {
		const code = text.codePointAt(index);
		U32[at + written++] = code;
		if (code > 0xffff) index++;
	}
	const offset = byteCursor;
	byteCursor += written * 4;
	return [offset, written];
}

function readText(offset, count) {
	const at = (bytesAt + offset) >> 2;
	let text = '';
	for (let index = 0; index < count; index += 8192) text += String.fromCodePoint(...U32.subarray(at + index, at + Math.min(count, index + 8192)));
	return text;
}

// A string for the side module, alone in the byte area: its length in code points.
function argumentText(text) {
	begin();
	return writeText(String(text))[1];
}

// The text the side module left at the start of the byte area.
function resultText(count) {
	views();
	return readText(0, count);
}

const nameIds = new Map();
const names = [];
function nameId(name) {
	let id = nameIds.get(name);
	if (id === undefined) {
		id = X.intern(argumentText(name));
		nameIds.set(name, id);
		names[id] = name;
	}
	return id;
}

// ---------------------------------------------------------------------------------------------------------------
// Engine objects as handles. One wrapper per engine object: weakRefs[h] holds every wrapper weakly, strongRefs[h]
// the ones that must live (a RefCounted someone else also holds, a scripted object). A collected wrapper's handle is
// queued, and the side module takes the queue inside a Godot frame (takeCollected), so the engine never frees an
// object from a browser task.

const weakRefs = [];
const strongRefs = [];
const collected = [];
const wrappers = new FinalizationRegistry((handle) => collected.push(handle));
let prototypes = []; // class index -> its prototype
const singletonOfClass = new Map(); // a singleton's class index -> the godot module's object for it
const singletonHandled = new WeakSet(); // singletons whose $h is known
let pendingOwner = 0; // instantiate: the handle the class being constructed attaches to
let constructing = null; // construct: the object JavaScript is constructing, which a set_script attaches to

// The key of every object's slot for its editable (src/js/edit.js), given to the layer as G.$editable. Each object has
// the slot from the start, as natively (src/v8/runtime.cpp, Runtime::build_classes).
const EDITABLE = Symbol('editable');
const giveEditableSlot = (object) => Object.defineProperty(object, EDITABLE, { value: undefined, writable: true, configurable: true, enumerable: false });

// $h can't be written or redefined (a class field named $h throws), so a script can't point a wrapper at another
// object; only a singleton's $h, a getter until first read, is redefined, once.
function register(object, handle, strong) {
	Object.defineProperty(object, '$h', { value: handle, writable: false, configurable: false, enumerable: false });
	if (!Object.hasOwn(object, EDITABLE)) giveEditableSlot(object);
	weakRefs[handle] = new WeakRef(object);
	if (strong) strongRefs[handle] = object;
	else strongRefs[handle] = undefined;
	wrappers.register(object, handle);
	return object;
}

function wrapperOf(handle, classIndex, strong) {
	if (handle === 0) return null;
	if (handle > 0) {
		const object = strongRefs[handle] ?? weakRefs[handle]?.deref();
		if (object !== undefined) return object;
		// Collected, its handle not yet taken: a new wrapper, holding a reference of its own.
		classIndex = X.rewrap(handle);
		if (classIndex < 0) return null;
		views();
		strong = side(0) !== 0;
		return register(Object.create(prototypes[classIndex]), handle, strong);
	}
	// A singleton's first handing to JavaScript: the godot module's object for it.
	const singleton = singletonOfClass.get(classIndex);
	if (singleton !== undefined && !singletonHandled.has(singleton)) {
		singletonHandled.add(singleton);
		return register(singleton, -handle, true);
	}
	return register(Object.create(prototypes[classIndex]), -handle, strong !== 0);
}

function handleOf(value) {
	const handle = value?.$h;
	if (typeof handle !== 'number') throw new TypeError(THROWN[3]);
	return handle;
}

// ---------------------------------------------------------------------------------------------------------------
// JavaScript functions held by the engine as Callables, by id; Godot Callables held by the page as functions.

const functions = [null];
const functionIds = new Map();
const functionUses = [];
const freeFunctionIds = [];
function functionId(fn) {
	let id = functionIds.get(fn);
	if (id === undefined) {
		id = freeFunctionIds.pop() ?? functions.length;
		functions[id] = fn;
		functionIds.set(fn, id);
		functionUses[id] = 0;
	}
	functionUses[id] += 1;
	return id;
}

const heldReleased = [];
const heldCallables = new FinalizationRegistry((id) => heldReleased.push(id));
// The side module holds the Callable under a new id at each crossing, and takes an id back only once its function was
// collected: each id has one function.
function heldFunction(id) {
	const fn = (...values) => {
		begin();
		for (const value of values) encode(value);
		X.callHeld(id, values.length);
		return decodeResult();
	};
	fn[HELD] = id;
	heldCallables.register(fn, id);
	return fn;
}

// ---------------------------------------------------------------------------------------------------------------
// Variants in the values area: [tag, payload…] doubles.

let structs = null; // Variant type -> { name, fields }, from the godot module
let valueTypes = null; // prototype -> Variant type

function put(...numbers) {
	needValues(numbers.length);
	for (const number of numbers) F64[valuesAt + cursor++] = number;
}

function putText(tag, text) {
	const [offset, count] = writeText(text);
	put(tag, offset, count);
}

function putExactInteger(value) {
	const wide = BigInt.asIntN(64, BigInt(value));
	put(EXACT_INT, Number(wide & 0xffffffffn), Number(wide >> 32n));
}

function putNumber(value) {
	if (Number.isInteger(value) && Math.abs(value) < 9007199254740992) put(INT, value);
	else put(FLOAT, value);
}

function encode(value) {
	switch (typeof value) {
		case 'number': return putNumber(value);
		case 'boolean': return put(BOOL, value ? 1 : 0);
		case 'string': return putText(STRING, value);
		case 'bigint': return putExactInteger(value);
		case 'function': return value[HELD] !== undefined ? put(HELD_CALLABLE, value[HELD]) : put(CALLABLE, functionId(value));
		case 'undefined': return put(NIL);
	}
	if (value === null) return put(NIL);
	if (typeof value.$h === 'number') return put(OBJECT, value.$h);
	if (Array.isArray(value)) {
		put(ARRAY, value.length);
		for (const item of value) encode(item);
		return;
	}
	if (ArrayBuffer.isView(value)) {
		for (const [Type, tag] of TYPED_ARRAYS) if (value instanceof Type) return putPacked(tag, value);
	}
	if (value instanceof Map) {
		put(DICTIONARY, value.size);
		for (const [key, item] of value) {
			encode(key);
			encode(item);
		}
		return;
	}
	const type = valueTypes.get(Object.getPrototypeOf(value));
	if (type === RID) return put(RID, value.id);
	if (type !== undefined) {
		const fields = structs[type].fields;
		needValues(fields.length + 1);
		F64[valuesAt + cursor++] = type;
		for (const field of fields) F64[valuesAt + cursor++] = value[field];
		return;
	}
	const keys = Object.keys(value);
	put(DICTIONARY, keys.length);
	for (const key of keys) {
		putText(STRING, key);
		encode(value[key]);
	}
}

// A numeric packed array's bytes in the byte area: [tag, offset, count].
function putPacked(tag, typed) {
	const Type = TYPED_ARRAY_OF[tag];
	byteCursor = (byteCursor + 7) & ~7;
	const size = typed.length * Type.BYTES_PER_ELEMENT;
	if (byteCursor + size > byteCapacity) {
		X.growBytes(byteCursor + size + 65536);
		views();
	}
	const source = typed instanceof Type ? typed : Type.from(typed, (item) => (tag === PACKED_INT64 ? BigInt(item) : item));
	U8.set(new Uint8Array(source.buffer, source.byteOffset, size), bytesAt + byteCursor);
	put(tag, byteCursor, typed.length);
	byteCursor += size;
}

// An argument as its codec (generator/emit-godot-module.ts codecCode) has it cross. `flat` holds the call's
// arguments with each struct's fields flattened; returns the next index.
function encodeArgument(code, flat, at) {
	const value = flat[at];
	switch (code[0]) {
		case 'b': put(BOOL, value ? 1 : 0); return at + 1;
		case 'i':
			if (typeof value === 'bigint') putExactInteger(value);
			else put(INT, Math.trunc(Number(value ?? 0)) || 0);
			return at + 1;
		case 'I': putExactInteger(value ?? 0); return at + 1;
		case 'f': put(FLOAT, Number(value ?? 0)); return at + 1;
		case 's':
		case 'n':
		case 'p': putText(STRING, value === undefined || value === null ? '' : String(value)); return at + 1;
		case 'o':
			if (value === null || value === undefined) {
				put(NIL);
			} else {
				const handle = handleOf(value);
				if (code.length > 1 && !(value instanceof natives.classOf(Number(code.slice(1))))) throw new TypeError(THROWN[2]);
				put(OBJECT, handle);
			}
			return at + 1;
		case 'c':
			if (typeof value !== 'function') put(NIL);
			else encode(value);
			return at + 1;
		case 'r': put(RID, typeof value === 'number' ? value : Number(value?.id ?? 0)); return at + 1;
		case 'S': {
			const type = Number(code.slice(1));
			const count = structs[type].fields.length;
			needValues(count + 1);
			F64[valuesAt + cursor++] = type;
			for (let field = 0; field < count; field++) F64[valuesAt + cursor++] = Number(flat[at + field] ?? 0);
			return at + count;
		}
		case 'P': {
			const tag = Number(code.slice(1));
			if (tag === PACKED_INT64 && value !== null && value !== undefined && !(value instanceof BigInt64Array) && !Array.isArray(value)) {
				throw new TypeError('a PackedInt64Array argument takes a BigInt64Array or an array of integers');
			}
			if (TYPED_ARRAY_OF[tag] !== undefined) {
				putPacked(tag, value ?? []);
			} else {
				const items = value ?? [];
				put(tag, items.length);
				for (const item of items) encode(item);
			}
			return at + 1;
		}
		default:
			encode(value);
			return at + 1;
	}
}

let reading = 0;

function take() {
	return F64[valuesAt + reading++];
}

function decode() {
	const tag = take();
	switch (tag) {
		case NIL: return null;
		case BOOL: return take() !== 0;
		case INT:
		case FLOAT: return take();
		case EXACT_INT: {
			const low = BigInt(take() >>> 0);
			const high = BigInt(take());
			const wide = BigInt.asIntN(64, (high << 32n) | low);
			return wide > 9007199254740991n || wide < -9007199254740991n ? wide : Number(wide);
		}
		case STRING: {
			const offset = take();
			return readText(offset, take());
		}
		case RID: return new natives.G.RID(take());
		case OBJECT: {
			const handle = take();
			const classIndex = take();
			return wrapperOf(handle, classIndex, take());
		}
		case CALLABLE: return functions[take()] ?? null;
		case HELD_CALLABLE: return heldFunction(take());
		case DICTIONARY: {
			const count = take();
			const entries = [];
			let stringKeys = true;
			for (let at = 0; at < count; at++) {
				const key = decode();
				if (typeof key !== 'string') stringKeys = false;
				entries.push([key, decode()]);
			}
			if (!stringKeys) return new Map(entries);
			const object = {};
			for (const [key, item] of entries) object[key] = item;
			return object;
		}
		case ARRAY:
		case PACKED_STRING:
		case PACKED_VECTOR2:
		case PACKED_VECTOR3:
		case PACKED_COLOR:
		case PACKED_VECTOR4: {
			const count = take();
			const items = new Array(count);
			for (let at = 0; at < count; at++) items[at] = decode();
			return items;
		}
		case PACKED_BYTE:
		case PACKED_INT32:
		case PACKED_INT64:
		case PACKED_FLOAT32:
		case PACKED_FLOAT64: {
			const offset = take();
			const count = take();
			const Type = TYPED_ARRAY_OF[tag];
			return new Type(U8.slice(bytesAt + offset, bytesAt + offset + count * Type.BYTES_PER_ELEMENT).buffer);
		}
	}
	const struct = structs[tag];
	if (struct === undefined) throw new TypeError(`typescript: no Variant tag ${tag} on the page`);
	const fields = new Array(struct.fields.length);
	for (let at = 0; at < fields.length; at++) fields[at] = take();
	return new natives.G[struct.name](...fields);
}

// Every value the side module left in the values area, from its start. Decoding can call back into the side
// module (a collected wrapper's rewrap), which reuses the area: so each value is decoded whole first.
function decodeAll(count) {
	views();
	reading = 0;
	const values = new Array(count);
	for (let at = 0; at < count; at++) values[at] = decode();
	return values;
}

function decodeResult() {
	views();
	reading = 0;
	return decode();
}

// A call's result as its codec has it: a struct's fields go to the layer's S, an exact integer is a bigint.
function decodeAs(code) {
	if (code === '') return undefined;
	views();
	reading = 0;
	if (code[0] === 'S') {
		const type = take();
		const scratch = natives.scratch;
		const count = structs[type]?.fields.length ?? 0;
		for (let at = 0; at < count; at++) scratch[at] = take();
		return undefined;
	}
	const value = decode();
	if (code === 'I') return BigInt(value ?? 0);
	if (code === 'b') return value === true;
	return value;
}

// What godot.gen.js's factories call (generator/emit-godot-module.ts typedFactory): each method's typed `$name`
// function converts its arguments with these and calls its call shape's typed export (generated page/exports.gen.cpp),
// H.T[shape]. A string goes to the byte area (its offset returned, its length left in H.l), a Variant, container,
// Callable or packed array to the values area in argument order; names are interned before either is written.
const typedHelpers = {
	T: [],
	l: 0,
	// The receiver's handle (0 for a static method); the method's bind looked up on its first call. Every method's call
	// starts here, typed or not (methodFunction).
	h(self, state) {
		if (state.bind === 0) {
			state.bind = X.methodBind(state.classIndex, nameId(state.name), state.hash);
			if (state.bind === 0) throw new TypeError(`${natives.classOf(state.classIndex).name}.${state.name} is not in this build of Godot`);
		}
		if (state.isStatic) return 0;
		if (!(self instanceof natives.classOf(state.classIndex))) {
			const className = natives.classOf(state.classIndex).name;
			throw new TypeError(`Illegal invocation: ${className}.${state.name} was called on ${self?.constructor?.name ?? String(self)}, which is not a ${className}`);
		}
		return handleOf(self);
	},
	begin,
	i: (value) => (typeof value === 'bigint' ? Number(value) : Math.trunc(Number(value ?? 0)) || 0),
	I: (value) => BigInt.asIntN(64, BigInt(value ?? 0)),
	r: (value) => (typeof value === 'number' ? value : Number(value?.id ?? 0)),
	n: (value) => nameId(String(value ?? '')),
	t(value) {
		const [offset, count] = writeText(value === undefined || value === null ? '' : String(value));
		typedHelpers.l = count;
		return offset;
	},
	o(value, classIndex) {
		if (value === null || value === undefined) return 0;
		const handle = handleOf(value);
		if (classIndex >= 0 && !(value instanceof natives.classOf(classIndex))) throw new TypeError(THROWN[2]);
		return handle;
	},
	v(code, value) {
		encodeArgument(code, [value], 0);
	},
	w(handle) {
		if (handle >= 0) return wrapperOf(handle, 0, 0);
		views();
		return wrapperOf(handle, side(0), side(1));
	},
	d: (code) => decodeAs(code),
};

// ---------------------------------------------------------------------------------------------------------------
// Errors, as the engine reports them natively: the script's res:// path, with the .ts line and column.

// The page's folders as a stack names them: the scripts (each <scripts URL><path> is res://<path>) and the runtime.
const SCRIPTS_URL = new URL('./scripts/', document.baseURI).href;
const RUNTIME_URL = new URL('./typescript/', document.baseURI).href;

function scriptPaths(text) {
	return String(text).replaceAll(SCRIPTS_URL, 'res://');
}

function errorText(error) {
	return scriptPaths(error instanceof Error ? (error.stack?.includes(error.message) ? error.stack : `${error.name}: ${error.message}\n${error.stack ?? ''}`) : String(error));
}

function report(error, where) {
	natives.G.push_error(`JavaScript error in ${where}: ${errorText(error)}`);
}

const rejections = [];
// A script's rejection is reported through the engine, as natively; the browser reports the page's others (Godot's
// own, and any before the engine runs).
globalThis.addEventListener?.('unhandledrejection', (event) => {
	const stack = String(event.reason?.stack ?? '');
	if (!installed || !(stack.includes(SCRIPTS_URL) || stack.includes(RUNTIME_URL))) return;
	rejections.push(event.reason);
	event.preventDefault();
});

// ---------------------------------------------------------------------------------------------------------------
// Script classes, by ClassRef: a module's default export, its declared methods, and its accessors.

const scriptClasses = [];
const freeScriptClasses = [];
const classRefOf = new Map(); // constructor -> ClassRef

function nativeIndexOf(prototype) {
	for (let current = prototype; current !== null; current = Object.getPrototypeOf(current)) {
		if (Object.hasOwn(current, CLASS_INDEX)) return current[CLASS_INDEX];
	}
	return -1;
}

function accessorsOf(prototype) {
	const getters = new Set();
	const setters = new Set();
	for (let current = prototype; current !== null && !Object.hasOwn(current, CLASS_INDEX); current = Object.getPrototypeOf(current)) {
		for (const key of Object.getOwnPropertyNames(current)) {
			const descriptor = Object.getOwnPropertyDescriptor(current, key);
			if (typeof descriptor.value === 'function' || getters.has(key) || setters.has(key)) continue;
			if (typeof descriptor.get === 'function') getters.add(key);
			if (typeof descriptor.set === 'function') setters.add(key);
		}
	}
	return { getters, setters };
}

function scriptClassFor(constructor) {
	let ref = classRefOf.get(constructor);
	if (ref !== undefined) return ref;
	// A script class constructed with `new` before Godot loaded its script: load it as Godot would.
	for (const [path, entry] of registry) {
		if (entry.namespace?.default !== constructor) continue;
		ref = X.loadScript(argumentText(path));
		if (ref >= 0) return ref;
	}
	throw new TypeError('a class extending a Godot class must be loaded as a script resource');
}

function objectOf(handle) {
	return strongRefs[handle] ?? weakRefs[handle]?.deref();
}

// ---------------------------------------------------------------------------------------------------------------
// Modules: when an import has evaluated one.

// Imports a module until it has evaluated, and returns the namespace it registered. load() imports it, evaluated()
// gives the namespace the module registered or undefined, and nextFrame() waits a frame. A rejected import is tried
// again on the next frame, up to attempts, since Chrome aborts a request begun in the engine's first frames. A resolved
// one counts only if the module registered itself: Safari resolves a second import of a module whose evaluation threw,
// with an empty namespace, even one begun before the first settles. Its error is then the last rejection's, not the
// first's, which in Chrome can be the aborted fetch. test/web/check_import_until_evaluated.mjs checks each sequence.
export async function importUntilEvaluated(load, evaluated, nextFrame, attempts) {
	let rejection = null; // { error } of the last import that rejected: a rejection's reason can be undefined
	for (let attempt = 1; ; attempt++) {
		try {
			await load();
		} catch (error) {
			rejection = { error };
			if (attempt >= attempts) throw error;
			await nextFrame();
			continue;
		}
		const namespace = evaluated();
		if (namespace !== undefined) return namespace;
		if (rejection !== null) throw rejection.error;
		throw new Error('the import resolved, but the module never registered itself, so it did not finish evaluating');
	}
}

// ---------------------------------------------------------------------------------------------------------------
// Browser Worker backend for src/js/workers.js. Browser Workers ignore the page's import map, so web exports run
// relative-import copies from workers/ (or <pack>.workers/ for packs) ending with an import of typescript/worker.js.

const WORKER_REPORT = '$typescriptWorkerReport'; // must match REPORT in src/page/js/worker.js
const exportFolder = new URL('../', import.meta.url).href;
const scriptsFolder = `${exportFolder}scripts/`;
const workersFolder = `${exportFolder}workers/`;
const browserWorkers = new Map();
let nextWorkerId = 1;
const packWorkerFolders = []; // { pack, scripts, workers }: mounted pack folder URLs; workers is null when omitted
const packWorkerUrls = new Map(); // pack worker res:// path -> resolved workers/ URL

function addPackWorkers(pack, scripts, workers, paths) {
	packWorkerFolders.push({ pack, scripts: scripts.href, workers: workers?.href ?? null });
	if (workers !== null) for (const path of paths) packWorkerUrls.set(path, new URL(path.slice('res://'.length), workers).href);
}

// Maps a worker's res:// path or scripts/ stub URL (from import.meta.resolve) to its runnable URL in workers/ or
// <pack>.workers/.
function workerUrl(url) {
	const refuse = (why) => {
		throw new TypeError(`new Worker('${url}'): ${why}`);
	};
	let resolved = url;
	if (url.startsWith('res://')) {
		const packed = packWorkerUrls.get(url);
		if (packed !== undefined) return packed;
		// The main build's import map maps each worker module's res:// path to its stub in scripts/.
		resolved = import.meta.resolve(url);
	}
	if (!/\.worker\.ts$/i.test(new URL(resolved, exportFolder).pathname)) refuse("a worker runs a .worker.ts module, named by its res:// path: new Worker(import.meta.resolve('./name.worker.ts'))");
	if (resolved.startsWith(scriptsFolder)) return workersFolder + resolved.slice(scriptsFolder.length);
	for (const pack of packWorkerFolders) {
		if (!resolved.startsWith(pack.scripts)) continue;
		if (pack.workers === null) refuse(`the URL of the ${pack.pack}.workers/ folder isn't known: give add_pack_modules({ scripts_url, workers_url })`);
		return pack.workers + resolved.slice(pack.scripts.length);
	}
	refuse("no export this page mounted holds it");
}

function resPaths(text) {
	let replaced = String(text).replaceAll(workersFolder, 'res://');
	for (const pack of packWorkerFolders) if (pack.workers !== null) replaced = replaced.replaceAll(pack.workers, 'res://');
	return replaced;
}

// Firefox fires Worker 'error' on stack overflow without running error listeners inside the worker, so the hook never
// posts a stack report. Hold browser ErrorEvents for 1 s awaiting a matching hook report before delivering without a
// stack; a hook report delayed past 1 s by a long worker task delivers the error a second time.
const WORKER_REPORT_WAIT_MS = 1000;

function workerErrorKey(init) {
	return JSON.stringify([init.message, init.filename, init.lineno, init.colno]);
}

function countUp(counts, key) {
	counts.set(key, (counts.get(key) ?? 0) + 1);
}

function countDown(counts, key) {
	const count = counts.get(key) ?? 0;
	if (count <= 1) counts.delete(key);
	else counts.set(key, count - 1);
	return count > 0;
}

function deliverWorkerError(id, path, init) {
	const event = { message: resPaths(init.message ?? ''), filename: resPaths(init.filename ?? ''), lineno: init.lineno ?? 0, colno: init.colno ?? 0, stack: resPaths(init.stack ?? '') };
	if (natives.G.$worker_error(id, event)) return;
	console.error(`TypeScript: the worker of ${path}: ${event.message}${event.stack === '' ? '' : `\n${event.stack}`}`);
}

function startWorker(url) {
	const path = String(url);
	const worker = new globalThis.Worker(workerUrl(path), { type: 'module' });
	const id = nextWorkerId++;
	let hooked = false;
	// Keyed by workerErrorKey: hook reports and browser ErrorEvents can arrive in either order.
	const reportsUnmatched = new Map();
	const eventsWaiting = new Map();
	browserWorkers.set(id, worker);
	worker.addEventListener('message', (event) => {
		const report = event.data !== null && typeof event.data === 'object' && Object.hasOwn(event.data, WORKER_REPORT) ? event.data[WORKER_REPORT] : undefined;
		if (report === 'ready') hooked = true;
		else if (report !== undefined) {
			deliverWorkerError(id, path, report);
			const key = workerErrorKey(report);
			if (countDown(eventsWaiting, key)) return;
			// Unhandled rejections fire no browser ErrorEvent on Worker, so expire unmatched hook reports.
			countUp(reportsUnmatched, key);
			setTimeout(() => countDown(reportsUnmatched, key), WORKER_REPORT_WAIT_MS);
		} else natives.G.$worker_message(id, event.data);
	});
	// Browsers fire ErrorEvent for uncaught exceptions (also reported with a stack by worker.js once hooked) and a plain
	// Event when module loading fails. Defer by one task because worker.js's 'ready' message can arrive after 'error'.
	worker.addEventListener('error', (event) => {
		event.preventDefault();
		setTimeout(() => {
			const message = event instanceof ErrorEvent ? event.message : `${path}, or a module it imports, did not load`;
			const init = { message, filename: event.filename ?? '', lineno: event.lineno ?? 0, colno: event.colno ?? 0, stack: '' };
			if (!hooked || !(event instanceof ErrorEvent)) return deliverWorkerError(id, path, init);
			const key = workerErrorKey(init);
			if (countDown(reportsUnmatched, key)) return;
			countUp(eventsWaiting, key);
			setTimeout(() => {
				if (countDown(eventsWaiting, key)) deliverWorkerError(id, path, init);
			}, WORKER_REPORT_WAIT_MS);
		}, 0);
	});
	return id;
}

// ---------------------------------------------------------------------------------------------------------------
// What the layer is called with (generator/layer-natives.ts): the engine classes, singletons, utilities and the
// layer's natives, over the side module's generic exports.

export function pageNatives(tables) {
	if (natives !== null) return natives;
	structs = [];
	for (const [type, name, fields] of tables.structs) structs[type] = { name, fields };
	const signatures = tables.signatures;
	const G = {};
	const classes = {};
	const constructors = [];
	prototypes = [];
	const engineClass = (index) => {
		if (constructors[index] !== undefined) return constructors[index];
		const [name, parent, refCounted, instantiable] = tables.classes[index];
		let constructor;
		if (parent < 0) {
			constructor = class {
				constructor() {
					constructEngineObject(this, new.target);
				}
			};
		} else {
			const Base = engineClass(parent);
			constructor = class extends Base {};
		}
		Object.defineProperty(constructor, 'name', { value: name });
		constructor.prototype[CLASS_INDEX] = index;
		constructors[index] = constructor;
		prototypes[index] = constructor.prototype;
		classes[name] = constructor;
		return constructor;
	};
	tables.classes.forEach((_row, index) => engineClass(index));

	function constructEngineObject(self, newTarget) {
		if (!installed) throw new TypeError('Godot classes are constructed once the engine has started');
		const index = nativeIndexOf(newTarget.prototype);
		if (pendingOwner !== 0) {
			const handle = pendingOwner;
			pendingOwner = 0;
			register(self, handle, true);
			return;
		}
		const [name, , , instantiable] = tables.classes[index];
		if (!instantiable) throw new TypeError(`${name} cannot be instantiated`);
		const script = newTarget === constructors[index] ? -1 : scriptClassFor(newTarget);
		const outer = constructing;
		constructing = self;
		try {
			const handle = X.construct(index, script);
			if (handle === 0) throw new TypeError(`${name} could not be constructed`);
		} finally {
			constructing = outer;
		}
	}

	const singletonNames = new Set(tables.singletons.map(([name]) => name));
	for (const [name, constructor] of Object.entries(classes)) if (!singletonNames.has(name)) G[name] = constructor;
	G.GodotObject = classes.Object;
	G.classes = classes;
	const singletons = [];
	// The page runs only exported games, which have no editor singletons: the layer's stand-in takes each one's place.
	const editorSingletonNames = [];
	for (const [name, classIndex] of tables.singletons) {
		const [, , , , , editorOnly] = tables.classes[classIndex];
		if (editorOnly === 1) {
			editorSingletonNames.push(name);
			continue;
		}
		const singleton = Object.create(prototypes[classIndex]);
		Object.defineProperty(singleton, '$h', {
			configurable: true,
			enumerable: false,
			get() {
				const handle = X.singleton(nameId(name));
				singletonHandled.add(singleton);
				if (handle < 0) register(singleton, -handle, true);
				else Object.defineProperty(singleton, '$h', { value: handle, writable: false, configurable: false, enumerable: false });
				return singleton.$h;
			},
		});
		giveEditableSlot(singleton);
		G[name] = singleton;
		if (!singletonOfClass.has(classIndex)) singletonOfClass.set(classIndex, singleton);
		singletons.push([singleton, classIndex]);
	}

	const methodFunction = (classIndex, name, hash, signature, flags) => {
		const [returned, codes] = signatures[signature];
		const isStatic = (flags & 1) !== 0, vararg = (flags & 2) !== 0, owns = (flags & 4) !== 0 ? 1 : 0;
		const state = { bind: 0, owns, classIndex, name, hash, isStatic };
		const factory = vararg ? null : tables.factories[signature];
		if (factory && (flags & 8) !== 0) {
			// ResourceLoader.load and load_threaded_get: natively the walk that sets up a background load's
			// placeholders follows the call (src/v8/runtime.cpp); on the page it finds none, as nothing loads off the
			// main thread, and runs all the same.
			const call = factory(state, typedHelpers);
			return function (...values) {
				const result = call.apply(this, values);
				if (result !== null && typeof result?.$h === 'number') X.setUpReachable(result.$h);
				return result;
			};
		}
		if (factory) return factory(state, typedHelpers);
		return function (...flat) {
			const receiver = typedHelpers.h(this, state);
			begin();
			let at = 0;
			for (const code of codes) at = encodeArgument(code, flat, at);
			let count = codes.length;
			if (vararg) for (; at < flat.length; at++, count++) encode(flat[at]);
			X.callBind(state.bind, receiver, count, owns);
			return decodeAs(returned);
		};
	};
	const installers = {};
	const scratch = new Float64Array(16);
	for (const [name, position, signature, flags] of tables.utilities) {
		const [returned, codes] = signatures[signature];
		const vararg = (flags & 2) !== 0;
		G[`$${name}`] = (...flat) => {
			begin();
			let at = 0;
			for (const code of codes) at = encodeArgument(code, flat, at);
			let count = codes.length;
			if (vararg) for (; at < flat.length; at++, count++) encode(flat[at]);
			X.callUtility(position, count);
			return decodeAs(returned);
		};
	}
	// Each name is interned before the values are encoded: interning a new name uses the byte area.
	G.$value_method = (value, method, ...values) => {
		const id = nameId(method);
		begin();
		encode(value);
		for (const item of values) encode(item);
		X.valueMethod(id, values.length);
		return decodeResult();
	};
	G.$value_static = (type, method, ...values) => {
		const id = nameId(method);
		begin();
		for (const item of values) encode(item);
		X.valueStatic(type, id, values.length);
		return decodeResult();
	};
	G.$default_resource = (type, name) => {
		const ref = classRefOf.get(type);
		if (ref === undefined) return null;
		X.defaultResource(ref, nameId(name));
		return decodeResult();
	};
	G.$module_manifest = () => ({ modules: manifest.modules, expected_to_fail: manifest.expected_to_fail });
	// Merges the mounted pack as natively (src/v8/runtime.cpp add_pack_modules), and adds its modules to the manifest,
	// which natively the merge does, so a later evaluate_ahead covers them. Returns { modules, workers }.
	G.$add_pack_modules = (pack) => {
		X.addPackModules(argumentText(pack));
		const merged = decodeResult();
		manifest = { ...manifest, modules: [...new Set([...manifest.modules, ...merged.modules])].sort() };
		return merged;
	};
	G.$worker_start = startWorker;
	G.$worker_post = (id, message, transfer) => {
		const worker = browserWorkers.get(id);
		if (worker === undefined) return;
		if (transfer === undefined) worker.postMessage(message);
		else worker.postMessage(message, transfer);
	};
	G.$worker_terminate = (id) => {
		browserWorkers.get(id)?.terminate();
		browserWorkers.delete(id);
	};
	G.$editable = EDITABLE;

	natives = {
		G,
		scratch,
		installers,
		classOf: (index) => constructors[index],
		// The layer has run: every class gets its engine methods and the layer's installer, as natively the godot
		// module's evaluation installs each one; then the value types are known for encode, and each singleton
		// carries its class's static members, as natively.
		afterLayer() {
			tables.classes.forEach(([name, , , , methods], index) => {
				const prototype = prototypes[index];
				const constructor = constructors[index];
				for (const [method, hash, signature, flags] of methods) {
					const target = (flags & 1) !== 0 ? constructor : prototype;
					Object.defineProperty(target, `$${method}`, { value: methodFunction(index, method, hash, signature, flags), writable: true, configurable: true });
				}
				const installer = installers[name];
				if (typeof installer === 'function') installer(prototype, constructor);
			});
			Object.defineProperty(classes.Object.prototype, 'free', {
				value: function free() {
					X.freeObject(handleOf(this));
				},
				writable: true,
				configurable: true,
			});
			// Each module registers itself as its evaluation ends (the line the export appends to it). One that threw
			// never does: evaluate_ahead's and add_pack_modules' failures join the registry, so loading its script names
			// the error.
			const evaluateModules = G.$evaluate_modules;
			// Chrome aborts a request begun in the engine's first frames (every one: a module's, a fetch, an XHR, Godot's
			// own audio worklets), so a game's evaluate_ahead before its first scene would find its modules failed to
			// fetch. A rejected import is tried again on the next frames. The module has evaluated only once it has
			// registered, whatever the import gave: Safari resolves a second import of a module that threw.
			const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve));
			G.$import_module = (path, specifier) =>
				importUntilEvaluated(() => import(specifier), () => registry.get(path)?.namespace, nextFrame, IMPORT_ATTEMPTS);
			// A mounted pack's modules are files under scripts_url, the <pack>.scripts/ folder its web export wrote, which
			// the main build's import map doesn't name. Each is imported by its URL there, whichever call asks, since the
			// pack's relative imports of it resolve to that URL too, and a module imported by two URLs evaluates twice.
			const packModuleUrls = new Map(); // res:// path -> URL
			G.$evaluate_modules = async (paths, specifier_of) => {
				const result = await evaluateModules(paths, (path) => packModuleUrls.get(path) ?? specifier_of(path));
				for (const path of Object.keys(result.failed)) if (!registry.has(path)) registry.set(path, { error: new Error(result.failed[path]) });
				return result;
			};
			G.add_pack_modules = async (pack, options) => {
				const scriptsUrl = options?.scripts_url;
				if (typeof scriptsUrl !== 'string' || scriptsUrl === '') {
					throw new Error(`add_pack_modules(${pack}): on the web it needs { scripts_url }, the URL of the ${pack}.scripts/ folder the pack's web export wrote`);
				}
				// Relative to the page, not to this file.
				const folder = new URL(scriptsUrl.endsWith('/') ? scriptsUrl : `${scriptsUrl}/`, document.baseURI);
				const workersUrl = options?.workers_url;
				const workers =
					typeof workersUrl === 'string' && workersUrl !== ''
						? new URL(workersUrl.endsWith('/') ? workersUrl : `${workersUrl}/`, document.baseURI)
						: folder.pathname.endsWith(`/${pack}.scripts/`)
							? new URL(`../${pack}.workers/`, folder)
							: null;
				const merged = G.$add_pack_modules(pack);
				for (const path of merged.modules) packModuleUrls.set(path, new URL(path.slice('res://'.length), folder).href);
				addPackWorkers(pack, folder, workers, merged.workers);
				return G.$evaluate_modules(merged.modules, (path) => path);
			};
			valueTypes = new Map();
			for (const [type, name] of tables.structs) valueTypes.set(G[name].prototype, type);
			valueTypes.set(G.RID.prototype, RID);
			for (const name of editorSingletonNames) G[name] = G.$singleton_stand_in(name, true);
			for (const [singleton, classIndex] of singletons) {
				for (let index = classIndex; index >= 0 && tables.classes[index][0] !== 'Object'; index = tables.classes[index][1]) {
					for (const key of Object.keys(constructors[index])) {
						if (!Object.hasOwn(singleton, key)) Object.defineProperty(singleton, key, { value: constructors[index][key], enumerable: true });
					}
				}
			}
			natives.generatorHash = tables.generatorHash;
		},
	};
	return natives;
}

// ---------------------------------------------------------------------------------------------------------------
// globalThis.typescriptPage: what the side module's EM_JS functions call (src/page/script_engine_page.cpp), and what
// the loader hands the export's manifest and modules to.

function guarded(fallback, run) {
	try {
		return run();
	} catch (error) {
		console.error(`typescript: ${errorText(error)}`);
		return fallback;
	}
}

const page = {
	// The loader's: the export's module manifest, and the error a start module's import threw. registerModule is each
	// module's own, from the line the export appends to it.
	setManifest(value) {
		manifest = value;
	},
	registerModule(path, namespace) {
		registry.set(path, { namespace });
	},
	registerFailure(path, error) {
		registry.set(path, { error });
	},

	// The side module's, at the scene level: its exports, by function-table entry, and the areas' table. 1: godot.js is
	// from another generator run than the side module.
	// A name the side module interned itself (an engine call's property name): its text is in the byte area.
	learnName(id, length) {
		const name = resultText(length);
		names[id] = name;
		nameIds.set(name, id);
	},

	install(exported, typed, memoryOf, areaTable, generatorHash) {
		X = {};
		EXPORTS.forEach((name, index) => (X[name] = exported[index]));
		typedHelpers.T = typed;
		memory = memoryOf;
		areas = areaTable;
		views();
		if (natives === null || parseInt(natives.generatorHash.slice(0, 8), 16) !== generatorHash) return 1;
		installed = true;
		console.log(`[typescript] the page engine is installed, ${Math.round(performance.now())} ms after the page began loading`);
		return 0;
	},

	// path (in the byte area) -> ClassRef, its base class index in side(0); -1 with the error in the byte area.
	loadClass(pathLength) {
		return guarded(-1, () => {
			const path = resultText(pathLength);
			// The error in the byte area, its length in side(0); side(1) 1 when the engine reports it now (natively a
			// module that is not a class is reported only when an instance is made).
			const fail = (message, reported = true) => {
				const length = argumentText(message);
				I32[(areas >> 2) + AREA_SIDE] = length;
				I32[(areas >> 2) + AREA_SIDE + 1] = reported ? 1 : 0;
				return -1;
			};
			let entry = registry.get(path);
			if (entry === undefined) {
				return fail(`${path} was not evaluated ahead. On the web a script's module must be evaluated ahead: list its folder in typescript/modules/evaluate_at_start, or call evaluate_ahead before loading it.`);
			}
			if (entry.error !== undefined) return fail(`${path}: ${errorText(entry.error)}`);
			const constructor = entry.namespace.default;
			if (typeof constructor !== 'function') return fail(`${path}: the script must export a class extending a Godot class as its default export`, false);
			if (typeof constructor.prototype !== 'object' || constructor.prototype === null) return fail(`${path}: the exported class has no prototype object`, false);
			const base = nativeIndexOf(constructor.prototype);
			if (base < 0) return fail(`${path}: the exported class does not extend a Godot class`);
			// A ref per load: two script resources of one path (a cache-ignoring load) each release their own.
			const ref = freeScriptClasses.pop() ?? scriptClasses.length;
			classRefOf.set(constructor, ref);
			scriptClasses[ref] = { path, constructor, methods: [], ...accessorsOf(constructor.prototype) };
			views();
			I32[(areas >> 2) + AREA_SIDE] = base;
			return ref;
		});
	},

	releaseClass(ref) {
		const entry = scriptClasses[ref];
		if (entry === undefined) return;
		if (classRefOf.get(entry.constructor) === ref) classRefOf.delete(entry.constructor);
		scriptClasses[ref] = undefined;
		freeScriptClasses.push(ref);
	},

	// $declaration_entry's JSON into the byte area: its length; -1 when it threw (reported).
	declarationEntry(ref) {
		return guarded(-1, () => {
			const entry = scriptClasses[ref];
			try {
				return argumentText(JSON.stringify(natives.G.$declaration_entry(entry.constructor)));
			} catch (error) {
				report(error, `${entry.path} (declarations)`);
				return -1;
			}
		});
	},

	// The declared methods' names in the values area: -1, or the index of the first that is not a function.
	setMethods(ref, count) {
		return guarded(0, () => {
			const entry = scriptClasses[ref];
			const methods = decodeAll(count);
			entry.methods = [];
			entry.methodNames = methods;
			for (let at = 0; at < methods.length; at++) {
				const method = entry.constructor.prototype[methods[at]];
				if (typeof method !== 'function') return at;
				entry.methods.push(method);
			}
			return -1;
		});
	},

	// 1: constructed; 0: it threw after its engine base registered the wrapper; -1: before. Either failure is
	// reported.
	instantiate(ref, handle) {
		const entry = scriptClasses[ref];
		pendingOwner = handle;
		try {
			new entry.constructor();
			return 1;
		} catch (error) {
			report(error, `${entry.path} (constructing)`);
			return pendingOwner === 0 ? 0 : -1;
		} finally {
			pendingOwner = 0;
		}
	},

	// construct's: the object being constructed becomes the handle's wrapper.
	adoptConstructing(handle, strong) {
		register(constructing, handle, strong !== 0);
	},

	// The handlers given values decode them before anything else: the side module took a reference for each new
	// wrapper it wrote, and counted a use of each function, which only decoding gives back.

	// 0: the method returned undefined; 1: its result is in the values area; -1: no object; -2: it threw (reported).
	call(handle, ref, method, count) {
		return guarded(-2, () => {
			const values = decodeAll(count);
			const object = objectOf(handle);
			if (object === undefined) return -1;
			const entry = scriptClasses[ref];
			let result;
			try {
				result = entry.methods[method].apply(object, values);
			} catch (error) {
				report(error, `${entry.path}:${entry.methodNames[method]}`);
				return -2;
			}
			if (result === undefined) return 0;
			begin();
			encode(result);
			return 1;
		});
	},

	// 1: the value is in the values area; 0: no such own property or accessor.
	get(handle, ref, nameIndex, declared) {
		return guarded(0, () => {
			const object = objectOf(handle);
			if (object === undefined) return 0;
			const name = names[nameIndex];
			if (!declared && !Object.hasOwn(object, name) && !scriptClasses[ref].getters.has(name)) return 0;
			const value = object[name];
			if (!declared && typeof value === 'function') return 0;
			begin();
			encode(value);
			return 1;
		});
	},

	// 1: an undeclared name is the script's, an own property or a setter. Asked before set, so a value the script
	// does not take never crosses (as natively, where nothing is converted for it).
	settable(handle, ref, nameIndex) {
		return guarded(0, () => {
			const object = objectOf(handle);
			if (object === undefined) return 0;
			const name = names[nameIndex];
			return Object.hasOwn(object, name) || scriptClasses[ref].setters.has(name) ? 1 : 0;
		});
	},

	// The value is in the values area. 1: set; 0: no object.
	set(handle, nameIndex) {
		return guarded(0, () => {
			const [value] = decodeAll(1);
			const object = objectOf(handle);
			if (object === undefined) return 0;
			object[names[nameIndex]] = value;
			return 1;
		});
	},

	resolveOnready(handle, ref, nameIndex) {
		return guarded(0, () => {
			const object = objectOf(handle);
			if (object === undefined) return 0;
			const entry = scriptClasses[ref];
			const name = names[nameIndex];
			try {
				object[name] = natives.G.$resolve_onready(object, entry.constructor, name);
				return 1;
			} catch (error) {
				report(error, `${entry.path}: onready ${name}`);
				return 0;
			}
		});
	},

	// A JavaScript function held as a Callable: its arguments in the values area; 1 with its result there, 0 for
	// none.
	invoke(id, count) {
		return guarded(0, () => {
			const values = decodeAll(count);
			const fn = functions[id];
			if (fn === undefined || fn === null) return 0;
			let result;
			try {
				result = fn(...values);
			} catch (error) {
				report(error, 'a function called through a Callable');
				return 0;
			}
			if (result === undefined) return 0;
			begin();
			encode(result);
			return 1;
		});
	},

	releaseFunction(id) {
		if (functionUses[id] === undefined) return;
		functionUses[id] -= 1;
		if (functionUses[id] > 0) return;
		functionIds.delete(functions[id]);
		functions[id] = null;
		functionUses[id] = undefined;
		freeFunctionIds.push(id);
	},

	setWrapperStrength(handle, strong) {
		if (!strong) {
			strongRefs[handle] = undefined;
			return;
		}
		const object = weakRefs[handle]?.deref();
		if (object !== undefined) strongRefs[handle] = object;
	},

	// The handles of collected wrappers, then the ids of collected held Callables, as int32s in the byte area: the
	// first count; the second in side(0).
	takeCollected() {
		views();
		const count = collected.length + heldReleased.length;
		if (count * 4 > byteCapacity) {
			X.growBytes(count * 4 + 1024);
			views();
		}
		const at = bytesAt >> 2;
		collected.forEach((handle, index) => (I32[at + index] = handle));
		heldReleased.forEach((id, index) => (I32[at + collected.length + index] = id));
		const handles = collected.length;
		I32[(areas >> 2) + AREA_SIDE] = heldReleased.length;
		collected.length = 0;
		heldReleased.length = 0;
		return handles;
	},

	// The frame's end: the promise rejections nobody handled, reported as natively.
	reportRejections() {
		const pending = rejections.splice(0);
		for (const reason of pending) natives.G.push_error(`TypeScript: unhandled promise rejection: ${errorText(reason)}`);
	},

	// The engine's statistics in the values area: [function callables, heap used, total, limit], -1 where unknown.
	engineStatistics(functionCallables) {
		const heap = globalThis.performance?.memory;
		begin();
		put(functionCallables, heap?.usedJSHeapSize ?? -1, heap?.totalJSHeapSize ?? -1, heap?.jsHeapSizeLimit ?? -1);
	},

	collectGarbage() {
		if (typeof globalThis.gc !== 'function') return 0;
		globalThis.gc();
		return 1;
	},

	// Thrown from inside an export, before any C++ object with a destructor exists on the wasm frames it unwinds.
	throwError(kind, detailLength) {
		const detail = detailLength > 0 ? resultText(detailLength) : '';
		throw new TypeError(detail !== '' ? detail : THROWN[kind] ?? 'the call failed');
	},
};

globalThis.typescriptPage = page;
