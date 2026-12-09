{
	// A script declares its inspector properties, signals and onready nodes as data: `class X extends script(Base,
	// { speed: inspect(120) }) {}`. declarationOf(X), encoded by $declaration_entry (src/js/declarations.js), gives src/shared/language.cpp what Godot asks about the script, without an
	// instance, and the innermost script() class installs the defaults in every instance before the class's own
	// field initialisers run. The builders read only G's classes and constants, never call the engine.
	const T = VARIANT_TYPE;
	const nativeClassOf = (type) => {
		for (let at = type; typeof at === 'function'; at = Object.getPrototypeOf(at)) if (G.classes[at.name] === at) return at;
		return undefined;
	};
	const describe = (value) => (typeof value === 'function' ? `class ${value.name || '(anonymous)'}` : typeof value === 'string' ? JSON.stringify(value) : String(value));
	const nativeClassName = (type, builder) => {
		const native = nativeClassOf(type);
		if (native === undefined) throw new TypeError(`${builder}() takes a Godot class or a script class, got ${describe(type)}`);
		return native.name;
	};
	const hintNumber = (number) => (Number.isInteger(number) ? number.toFixed(1) : String(number));
	const isNodeClass = (type) => type === G.Node || type.prototype instanceof G.Node;
	const isPlainObject = (value) => typeof value === 'object' && value !== null && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
	const liveObjectError = (builder) => new TypeError(`${builder}(): a default can't be an engine object, which every instance would share: give a resource's path ('res://…'), or make the object in the constructor`);
	const refuseEngineObjects = (value, builder) => {
		if (value instanceof G.GodotObject) throw liveObjectError(builder);
		if (Array.isArray(value)) for (const item of value) refuseEngineObjects(item, builder);
		else if (value instanceof Map)
			for (const [key, item] of value) {
				refuseEngineObjects(key, builder);
				refuseEngineObjects(item, builder);
			}
		else if (isPlainObject(value)) for (const item of Object.values(value)) refuseEngineObjects(item, builder);
	};
	// The Variant type Godot stores a default as: a number is a float, as GDScript's `@export var speed := 2.5`.
	const variantTypeOf = (value, builder) => {
		switch (typeof value) {
			case 'number': return T.TYPE_FLOAT;
			case 'bigint': return T.TYPE_INT;
			case 'string': return T.TYPE_STRING;
			case 'boolean': return T.TYPE_BOOL;
		}
		if (value === null) return T.TYPE_NIL;
		if (value instanceof G.GodotObject) throw liveObjectError(builder);
		const valueType = VALUE_TYPE_OF.get(value?.constructor);
		if (valueType !== undefined) return valueType;
		if (Array.isArray(value)) return T.TYPE_ARRAY;
		if (value instanceof Map || isPlainObject(value)) return T.TYPE_DICTIONARY;
		throw new TypeError(`${builder}() takes a default Godot can store, got ${describe(value)}`);
	};
	// Each instance gets its own copy of an array, object, Map or typed array default. Primitives and value types are
	// shared: values.d.ts declares the value types' fields readonly.
	const copyDefault = (value) => {
		if (typeof value !== 'object' || value === null) return value;
		if (Array.isArray(value)) return value.map(copyDefault);
		if (value instanceof Map) return new Map(Array.from(value, ([key, item]) => [copyDefault(key), copyDefault(item)]));
		if (ArrayBuffer.isView(value)) return value.slice();
		if (isPlainObject(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, copyDefault(item)]));
		return value;
	};
	// What one key of script()'s declarations declares: kind 'property', 'signal', 'onready' or 'group'.
	class Entry {
		constructor(kind, fields) {
			this.kind = kind;
			Object.assign(this, fields);
		}
	}
	// A default with the type and hint it forces: int(3), enumerated(…), array(Class).
	class TypedDefault {
		constructor(type, value, hint = G.PROPERTY_HINT_NONE, hint_string = '') {
			this.type = type;
			this.hint = hint;
			this.hint_string = hint_string;
			this.default = value;
		}
	}
	const propertyEntry = ({ type, value, path, hint = G.PROPERTY_HINT_NONE, hint_string = '', class_name = '', usage = G.PROPERTY_USAGE_DEFAULT }) =>
		new Entry('property', { type, default: value, default_path: path, hint, hint_string, class_name, usage: usage | G.PROPERTY_USAGE_SCRIPT_VARIABLE });
	// An engine or script class is a resource or node picker, null by default. A resource's default is its path,
	// loaded when first needed (TypeScript::default_of), as GDScript's preload is.
	const classSpec = (type, options, builder) => {
		refuseTokens(type, builder);
		const name = nativeClassName(type, builder);
		const node = isNodeClass(type);
		const given = options?.default ?? null;
		if (given instanceof G.GodotObject) throw liveObjectError(builder);
		if (given !== null && node) throw new TypeError(`${builder}(${name}): a node's default is null: the scene sets the node`);
		if (given !== null && (typeof given !== 'string' || !(given.startsWith('res://') || given.startsWith('uid://'))))
			throw new TypeError(`${builder}(${name}): a resource's default is its path, 'res://…' or 'uid://…', got ${describe(given)}`);
		return { type: T.TYPE_OBJECT, value: null, path: given ?? undefined, hint: node ? G.PROPERTY_HINT_NODE_TYPE : G.PROPERTY_HINT_RESOURCE_TYPE, hint_string: name, class_name: name };
	};
	// int, float, string and bool name a type (a signal argument's), so a default of one would be a Dictionary or a class.
	const refuseTokens = (value, builder) => {
		if (TOKENS.has(value)) throw new TypeError(`${builder}() takes a default: \`int(3)\`, \`0.5\`, \`''\`, not the type token`);
	};
	// A class is a picker; a TypedDefault carries its type and hint; any other value is a default of its own type.
	const specOf = (value, builder) => {
		refuseTokens(value, builder);
		if (value instanceof TypedDefault) return { type: value.type, value: value.default, hint: value.hint, hint_string: value.hint_string };
		if (typeof value === 'function') return classSpec(value, undefined, builder);
		refuseEngineObjects(value, builder);
		return { type: variantTypeOf(value, builder), value };
	};
	// A builder of the inspect_ family takes its GDScript annotation's arguments, then an optional { default }.
	const splitOptions = (args) => (args.length > 0 && isPlainObject(args[args.length - 1]) ? [args.slice(0, -1), args[args.length - 1]] : [args, {}]);
	const ZERO = { [T.TYPE_INT]: () => 0, [T.TYPE_FLOAT]: () => 0, [T.TYPE_STRING]: () => '', [T.TYPE_NODE_PATH]: () => '', [T.TYPE_COLOR]: () => new G.Color(), [T.TYPE_DICTIONARY]: () => ({}) };
	// The builder's type and hint, with a { default } of that type, or a TypedDefault whose type wins (inspect_range's
	// { default: int(5) } is an int).
	const hintedEntry = (type, hint, hint_string, options, builder) => {
		if (!Object.hasOwn(options, 'default')) return propertyEntry({ type, value: ZERO[type](), hint, hint_string });
		const given = options.default;
		if (given instanceof TypedDefault) return propertyEntry({ type: given.type, value: given.default, hint, hint_string });
		refuseEngineObjects(given, builder);
		return propertyEntry({ type, value: given, hint, hint_string });
	};
	const hintedBuilder = (type, hint, builder) => (...args) => {
		const [hints, options] = splitOptions(args);
		return hintedEntry(type, hint, hints.join(','), options, builder);
	};

	const TOKENS = new Set();
	const token = (type, value) => {
		value.type = type;
		TOKENS.add(value);
		return Object.freeze(value);
	};
	G.int = token(T.TYPE_INT, function int(value = 0) { return new TypedDefault(T.TYPE_INT, value); });
	G.float = token(T.TYPE_FLOAT, {});
	G.string = token(T.TYPE_STRING, {});
	G.bool = token(T.TYPE_BOOL, {});
	G.enumerated = function enumerated(values, value) {
		const entries = Object.entries(values);
		return new TypedDefault(T.TYPE_INT, value ?? entries[0]?.[1] ?? 0, G.PROPERTY_HINT_ENUM, entries.map(([name, number]) => `${name}:${number}`).join(','));
	};
	G.array = function array(type, ...rest) {
		if (rest.length > 0) throw new TypeError('array() takes only the element class: its default is []');
		const name = nativeClassName(type, 'array');
		const element = isNodeClass(type) ? G.PROPERTY_HINT_NODE_TYPE : G.PROPERTY_HINT_RESOURCE_TYPE;
		return new TypedDefault(T.TYPE_ARRAY, [], G.PROPERTY_HINT_TYPE_STRING, `${T.TYPE_OBJECT}/${element}:${name}`);
	};

	G.inspect = function inspect(value, options) {
		return propertyEntry(typeof value === 'function' ? classSpec(value, options, 'inspect') : specOf(value, 'inspect'));
	};
	// A float, unless its default is int(...), as inspect_range(1, 10, 1, { default: int(5) }) is an int.
	G.inspect_range = function inspect_range(min, max, ...args) {
		const [rest, options] = splitOptions(args);
		const [step = 1, ...hints] = rest;
		return hintedEntry(T.TYPE_FLOAT, G.PROPERTY_HINT_RANGE, [...[min, max, step].map(hintNumber), ...hints].join(','), options, 'inspect_range');
	};
	// Names with a value ('Walk:0', GDScript's Name:N) make an int, whose default is a value; plain names a String of
	// one of them, unless the default is a number.
	const VALUED_NAME = /:-?[0-9]+$/;
	G.inspect_enum = function inspect_enum(...args) {
		const [names, options] = splitOptions(args);
		const valued = names.some((name) => VALUED_NAME.test(name));
		if (!valued && typeof options.default !== 'number') return hintedEntry(T.TYPE_STRING, G.PROPERTY_HINT_ENUM, names.join(','), Object.hasOwn(options, 'default') ? options : { default: names[0] ?? '' }, 'inspect_enum');
		if (Object.hasOwn(options, 'default') && typeof options.default === 'string')
			throw new TypeError(`inspect_enum(): the names have values, so the default is one: { default: 1 }, got ${describe(options.default)}`);
		const first = names[0] ?? '';
		const firstValue = VALUED_NAME.test(first) ? Number(first.slice(first.lastIndexOf(':') + 1)) : 0;
		return hintedEntry(T.TYPE_INT, G.PROPERTY_HINT_ENUM, names.join(','), Object.hasOwn(options, 'default') ? options : { default: firstValue }, 'inspect_enum');
	};
	G.inspect_file = hintedBuilder(T.TYPE_STRING, G.PROPERTY_HINT_FILE, 'inspect_file');
	G.inspect_file_path = hintedBuilder(T.TYPE_STRING, G.PROPERTY_HINT_FILE_PATH, 'inspect_file_path');
	G.inspect_dir = hintedBuilder(T.TYPE_STRING, G.PROPERTY_HINT_DIR, 'inspect_dir');
	G.inspect_global_file = hintedBuilder(T.TYPE_STRING, G.PROPERTY_HINT_GLOBAL_FILE, 'inspect_global_file');
	G.inspect_global_dir = hintedBuilder(T.TYPE_STRING, G.PROPERTY_HINT_GLOBAL_DIR, 'inspect_global_dir');
	G.inspect_multiline = function inspect_multiline(...args) {
		const [hints, options] = splitOptions(args);
		return hintedEntry(isPlainObject(options.default) ? T.TYPE_DICTIONARY : T.TYPE_STRING, G.PROPERTY_HINT_MULTILINE_TEXT, hints.join(','), options, 'inspect_multiline');
	};
	G.inspect_placeholder = hintedBuilder(T.TYPE_STRING, G.PROPERTY_HINT_PLACEHOLDER_TEXT, 'inspect_placeholder');
	G.inspect_exp_easing = hintedBuilder(T.TYPE_FLOAT, G.PROPERTY_HINT_EXP_EASING, 'inspect_exp_easing');
	G.inspect_color_no_alpha = hintedBuilder(T.TYPE_COLOR, G.PROPERTY_HINT_COLOR_NO_ALPHA, 'inspect_color_no_alpha');
	G.inspect_node_path = function inspect_node_path(...args) {
		const [types, options] = splitOptions(args);
		const names = types.map((type) => (typeof type === 'function' ? nativeClassName(type, 'inspect_node_path') : type));
		return hintedEntry(T.TYPE_NODE_PATH, G.PROPERTY_HINT_NODE_PATH_VALID_TYPES, names.join(','), options, 'inspect_node_path');
	};
	G.inspect_flags = hintedBuilder(T.TYPE_INT, G.PROPERTY_HINT_FLAGS, 'inspect_flags');
	G.inspect_flags_2d_render = hintedBuilder(T.TYPE_INT, G.PROPERTY_HINT_LAYERS_2D_RENDER, 'inspect_flags_2d_render');
	G.inspect_flags_2d_physics = hintedBuilder(T.TYPE_INT, G.PROPERTY_HINT_LAYERS_2D_PHYSICS, 'inspect_flags_2d_physics');
	G.inspect_flags_2d_navigation = hintedBuilder(T.TYPE_INT, G.PROPERTY_HINT_LAYERS_2D_NAVIGATION, 'inspect_flags_2d_navigation');
	G.inspect_flags_3d_render = hintedBuilder(T.TYPE_INT, G.PROPERTY_HINT_LAYERS_3D_RENDER, 'inspect_flags_3d_render');
	G.inspect_flags_3d_physics = hintedBuilder(T.TYPE_INT, G.PROPERTY_HINT_LAYERS_3D_PHYSICS, 'inspect_flags_3d_physics');
	G.inspect_flags_3d_navigation = hintedBuilder(T.TYPE_INT, G.PROPERTY_HINT_LAYERS_3D_NAVIGATION, 'inspect_flags_3d_navigation');
	G.inspect_flags_avoidance = hintedBuilder(T.TYPE_INT, G.PROPERTY_HINT_LAYERS_AVOIDANCE, 'inspect_flags_avoidance');
	// Saved in scenes but not shown in the inspector. Its default carries its type, as inspect()'s argument does.
	G.inspect_storage = function inspect_storage(options) {
		return propertyEntry({ ...specOf(options.default, 'inspect_storage'), usage: G.PROPERTY_USAGE_STORAGE });
	};
	G.inspect_custom = function inspect_custom(hint, hint_string, ...args) {
		const [rest, options] = splitOptions(args);
		const [usage = G.PROPERTY_USAGE_DEFAULT] = rest;
		return propertyEntry({ ...specOf(options.default, 'inspect_custom'), hint, hint_string, usage });
	};

	// Each argument is [name, type] or a bare name, untyped (Variant) as in GDScript. GDScript's signal list gives a
	// typed argument no usage flags, and an untyped one NIL with PROPERTY_USAGE_NIL_IS_VARIANT.
	const signalArgument = (argument) => {
		if (typeof argument === 'string') return { name: argument, type: T.TYPE_NIL, class_name: '', usage: G.PROPERTY_USAGE_NIL_IS_VARIANT };
		if (!Array.isArray(argument) || typeof argument[0] !== 'string') throw new TypeError(`signal() takes each argument as a name or [name, type], got ${describe(argument)}`);
		const [name, type] = argument;
		if (TOKENS.has(type)) return { name, type: type.type, class_name: '', usage: G.PROPERTY_USAGE_NONE };
		const valueType = VALUE_TYPE_OF.get(type);
		if (valueType !== undefined) return { name, type: valueType, class_name: '', usage: G.PROPERTY_USAGE_NONE };
		return { name, type: T.TYPE_OBJECT, class_name: nativeClassName(type, 'signal'), usage: G.PROPERTY_USAGE_NONE };
	};
	G.signal = function signal(...args) { return new Entry('signal', { args: args.map(signalArgument) }); };
	// The runtime sets the field to the node at `path` just before the engine calls _ready.
	G.onready = function onready(path, type) {
		if (typeof path !== 'string') throw new TypeError(`onready() takes a node path, got ${describe(path)}`);
		if (type !== undefined) nativeClassName(type, 'onready');
		return new Entry('onready', { path, nodeClass: type });
	};

	// Object spread keeps a repeated key in its first place, so each marker key holds its own number: a second
	// group or subgroup of one name, or a subclass's group('Movement', …), keeps its header with its fields.
	let groupCount = 0;
	const groupEntry = (name, prefix, usage) => new Entry('group', { name, hint_string: prefix, usage });
	const grouped = (builder, usage, args, closes) => {
		const [name, prefix, declarations] = args.length >= 3 ? args : [args[0], '', args[1]];
		if (typeof name !== 'string' || typeof prefix !== 'string' || !isPlainObject(declarations)) throw new TypeError(`${builder}() takes a name, ${closes ? 'an optional prefix, ' : ''}then the declarations it holds`);
		const at = groupCount++;
		const opened = { [`group#${at}: ${name}`]: groupEntry(name, prefix, usage), ...declarations };
		if (closes) opened[`group end#${at}`] = groupEntry('', '', usage);
		return opened;
	};
	G.group = function group(...args) { return grouped('group', G.PROPERTY_USAGE_GROUP, args, true); };
	G.subgroup = function subgroup(...args) { return grouped('subgroup', G.PROPERTY_USAGE_SUBGROUP, args, true); };
	G.category = function category(name, declarations) { return grouped('category', G.PROPERTY_USAGE_CATEGORY, [name, '', declarations], false); };

	const DECLARED = Symbol('godot.script');
	const FLAGS = new Set(['tool', 'icon', 'abstract']);
	// JavaScript lists a key that is an array index before every other key.
	const INDEX_KEY = /^(?:0|[1-9][0-9]*)$/;
	const declaresBelow = (type) => {
		for (let at = type; typeof at === 'function'; at = Object.getPrototypeOf(at)) if (Object.hasOwn(at, DECLARED)) return true;
		return false;
	};
	// A tool script's editor_interface. In a game G.EditorInterface is a stand-in that throws when used, so the editor
	// hint is asked first.
	const editorInterface = () => (G.Engine.is_editor_hint() ? G.EditorInterface : null);
	G.script = function script(Base, declarations, flags = {}) {
		if (nativeClassOf(Base) === undefined) throw new TypeError(`script() extends a Godot class or a script class, got ${describe(Base)}`);
		if (!isPlainObject(declarations)) throw new TypeError(`script(${Base.name}, declarations): the declarations are an object of inspect(), signal(), onready() and the others`);
		for (const [key, entry] of Object.entries(declarations)) {
			if (!(entry instanceof Entry)) throw new TypeError(`'${key}' is not a declaration: use inspect(), signal(), onready() or the others`);
			if (INDEX_KEY.test(key)) throw new TypeError(`'${key}' can't be declared: JavaScript would list a key that is a number before the others, out of order`);
			if (entry.kind === 'onready' && !isNodeClass(Base)) throw new TypeError(`'${key}': onready() finds a node, and ${Base.name} is not a Node`);
		}
		if (!isPlainObject(flags)) throw new TypeError('script() takes its flags as { tool, icon, abstract }');
		for (const key of Object.keys(flags)) if (!FLAGS.has(key)) throw new TypeError(`script() takes the flags tool, icon and abstract, got '${key}'`);
		// Only the innermost script() of a chain installs, the merged declarations of the class being constructed, so
		// every class's field initialisers and constructor see them.
		const Declared = declaresBelow(Base)
			? class extends Base {}
			: class extends Base {
					constructor(...args) {
						super(...args);
						installDeclarations(this, new.target);
					}
				};
		Object.defineProperty(Declared, 'name', { value: `script(${Base.name})` });
		Object.defineProperty(Declared, DECLARED, { value: Object.freeze({ declarations: { ...declarations }, flags: { ...flags } }) });
		if (flags.tool === true) Object.defineProperty(Declared.prototype, 'editor_interface', { get: editorInterface, configurable: true });
		return Declared;
	};

	// Godot's rpc config for one method, as GDScript's @rpc gives it: rpc_mode always, the rest only when given.
	const RPC_MODES = { authority: 'RPC_MODE_AUTHORITY', any_peer: 'RPC_MODE_ANY_PEER' };
	const RPC_SYNC = { call_remote: false, call_local: true };
	const RPC_TRANSFERS = { reliable: 'TRANSFER_MODE_RELIABLE', unreliable: 'TRANSFER_MODE_UNRELIABLE', unreliable_ordered: 'TRANSFER_MODE_UNRELIABLE_ORDERED' };
	const RPC_KEYS = new Set(['mode', 'sync', 'transfer', 'channel']);
	const rpcEntry = (method, config) => {
		const refuse = (what) => new TypeError(`static rpc: ${method}: ${what}`);
		if (!isPlainObject(config)) throw refuse('takes { mode?, sync?, transfer?, channel? }');
		for (const key of Object.keys(config)) if (!RPC_KEYS.has(key)) throw refuse(`takes mode, sync, transfer and channel, got '${key}'`);
		const mode = config.mode ?? 'authority';
		if (!Object.hasOwn(RPC_MODES, mode)) throw refuse(`mode is 'authority' or 'any_peer', got ${describe(mode)}`);
		const entry = { rpc_mode: G.MultiplayerAPI[RPC_MODES[mode]] };
		if (config.sync !== undefined) {
			if (!Object.hasOwn(RPC_SYNC, config.sync)) throw refuse(`sync is 'call_remote' or 'call_local', got ${describe(config.sync)}`);
			entry.call_local = RPC_SYNC[config.sync];
		}
		if (config.transfer !== undefined) {
			if (!Object.hasOwn(RPC_TRANSFERS, config.transfer)) throw refuse(`transfer is 'reliable', 'unreliable' or 'unreliable_ordered', got ${describe(config.transfer)}`);
			entry.transfer_mode = G.MultiplayerPeer[RPC_TRANSFERS[config.transfer]];
		}
		if (config.channel !== undefined) {
			if (!Number.isInteger(config.channel)) throw refuse(`channel is a whole number, got ${describe(config.channel)}`);
			entry.channel = config.channel;
		}
		return entry;
	};
	// A tool button is a Callable property of the inspector that calls the script's method `press`.
	const buttonProperty = (name, button) => {
		if (!isPlainObject(button) || typeof button.text !== 'string' || typeof button.press !== 'string') throw new TypeError(`static buttons: ${name}: takes { text, icon?, press }`);
		return {
			name,
			type: T.TYPE_CALLABLE,
			class_name: '',
			hint: G.PROPERTY_HINT_TOOL_BUTTON,
			hint_string: button.icon ? `${button.text},${button.icon}` : button.text,
			usage: G.PROPERTY_USAGE_EDITOR | G.PROPERTY_USAGE_SCRIPT_VARIABLE,
			press: button.press,
		};
	};
	// A class's declaration (what src/shared/language.cpp reads) and its install list, merged from the engine base down: a
	// name declared again keeps its place and takes the subclass's entry; tool and icon are inherited, abstract is the
	// class's own; static rpc and static buttons merge per method and per button.
	const declare = (type) => {
		const chain = [];
		let native = type;
		for (; typeof native === 'function' && G.classes[native.name] !== native; native = Object.getPrototypeOf(native)) chain.push(native);
		if (typeof native !== 'function') throw new TypeError(`${describe(type)} does not extend a Godot class`);
		chain.reverse();
		const own = Object.hasOwn(type, DECLARED) ? type : Object.getPrototypeOf(type);
		const entries = new Map();
		const rpc = {};
		const buttons = new Map();
		let tool = false;
		let icon = '';
		let abstract = false;
		for (const owner of chain) {
			if (Object.hasOwn(owner, DECLARED)) {
				const { declarations, flags } = owner[DECLARED];
				for (const [key, entry] of Object.entries(declarations)) entries.set(key, entry);
				if (flags.tool !== undefined) tool = Boolean(flags.tool);
				if (flags.icon !== undefined) icon = String(flags.icon);
				if (owner === own) abstract = Boolean(flags.abstract);
				continue;
			}
			if (Object.hasOwn(owner, 'rpc')) for (const [method, config] of Object.entries(owner.rpc)) rpc[method] = rpcEntry(method, config);
			if (Object.hasOwn(owner, 'buttons')) for (const [name, button] of Object.entries(owner.buttons)) buttons.set(name, buttonProperty(name, button));
		}
		const properties = [];
		const signals = [];
		const onready = [];
		const install = { properties: [], signals: [], onready: new Map() };
		for (const [key, entry] of entries) {
			if (entry.kind === 'group') {
				properties.push({ name: entry.name, type: T.TYPE_NIL, class_name: '', hint: G.PROPERTY_HINT_NONE, hint_string: entry.hint_string, usage: entry.usage });
			} else if (entry.kind === 'property') {
				const property = { name: key, type: entry.type, class_name: entry.class_name, hint: entry.hint, hint_string: entry.hint_string, usage: entry.usage, default: entry.default };
				if (entry.default_path !== undefined) property.default_path = entry.default_path;
				properties.push(property);
				install.properties.push({ name: key, default: entry.default, loaded: entry.default_path !== undefined });
			} else if (entry.kind === 'signal') {
				signals.push({ name: key, args: entry.args });
				install.signals.push(key);
			} else {
				onready.push(key);
				install.onready.set(key, entry);
			}
		}
		for (const button of buttons.values()) properties.push(button);
		return { declaration: { base: native.name, tool, icon, abstract, properties, signals, onready, rpc }, install };
	};
	const declaredByClass = new WeakMap();
	const declared = (type) => {
		let found = declaredByClass.get(type);
		if (found === undefined) {
			found = declare(type);
			declaredByClass.set(type, found);
		}
		return found;
	};
	const declarationOf = (type) => declared(type).declaration;
	// A resource default comes from the script (TypeScript::default_of), which loads it once and holds it.
	const installDeclarations = (object, type) => {
		const { install } = declared(type);
		for (const property of install.properties) {
			const value = property.loaded ? G.$default_resource(type, property.name) : copyDefault(property.default);
			Object.defineProperty(object, property.name, { value, writable: true, enumerable: true, configurable: true });
		}
		for (const name of install.signals) Object.defineProperty(object, name, { value: new Signal(object, name), writable: false, enumerable: true, configurable: false });
		for (const name of install.onready.keys()) Object.defineProperty(object, name, { value: null, writable: true, enumerable: true, configurable: true });
	};
	// get_node checks the node's class, script classes included.
	const resolveOnready = (object, type, name) => {
		const { path, nodeClass } = declared(type).install.onready.get(name);
		return nodeClass === undefined ? object.get_node(path) : object.get_node(path, nodeClass);
	};
	G.$declaration_entry = (type) => declarationEntry(declarationOf(type), type);
	G.$resolve_onready = resolveOnready;
}
