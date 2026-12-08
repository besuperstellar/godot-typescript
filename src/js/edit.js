// edit(object).property(block): reads the property once, runs the block on a draft (a mutable copy of its value's
// fields) and assigns the property once if a field changed. docs/design.md, "Values", says why it takes this shape:
// V8 inlines the method, the block and the draft only while each piece below stays as it is.
{
	const EDITABLE = G.$editable;
	const OBJECT = Symbol('object');
	const EDITABLE_CLASS = Symbol('editable class');
	const EDITABLE_VALUE_CLASSES = new Set(Object.values(V).filter((C) => typeof C.prototype.with === 'function'));

	// A draft holds the value's stored fields, in its constructor's order: the compiled method itself compares them
	// with the value it read and makes the new value. Asking the draft through methods of its own whether it changed,
	// and for its value, put four edits in one function past V8's inlining budget.
	//
	// A type whose constructor changes a number it's given (today the integer types) stores each written number as
	// the constructor stores it in that position, so x += 0.5 twice on 3 stays 3, as in GDScript; the rule stays in the
	// constructor. A derived field (a Color's h, a Rect2's end) goes through with(): reading it builds the value, and
	// writing it copies with()'s stored fields back, in the order the block writes them. A derived field holding a
	// value (a Transform2D's origin) reads as a view, whose fields write through to their parent at once.
	const changesNumbers = (C, stored) => new C(0.5)[stored[0]] !== 0.5;
	const derivedFields = (C) => readableFields(C).filter((field) => !storedFields(C).includes(field));
	const derivedAccessors = (derived) => derived.map((field) => `	get ${field}() { return readField(this, ${JSON.stringify(field)}); }
	set ${field}(written) { this.$assign(${JSON.stringify(field)}, written); }`).join('\n');
	const draftSource = (className, stored, derived, changes) => {
		const held = (field) => changes ? `stored_${field}` : field;
		const alone = (at) => stored.map((_, other) => other === at ? 'written' : '0').join(', ');
		const integerAccessors = changes ? stored.map((field, at) => `	get ${field}() { return this.stored_${field}; }
	set ${field}(written) { this.stored_${field} = new ${className}(${alone(at)}).${field}; }`).join('\n') : '';
		return `"use strict";
return class ${className}Draft {
	constructor(from) {
${stored.map((field) => `\t\tthis.${held(field)} = from.${field};`).join('\n')}
	}
	$current() { return new ${className}(${stored.map((field) => `this.${held(field)}`).join(', ')}); }
	$assign(field, written) {
		const changed = this.$current().with({ [field]: written });
${stored.map((field) => `\t\tthis.${held(field)} = changed.${field};`).join('\n')}
	}
${integerAccessors}
${derivedAccessors(derived)}
};`;
	};
	// A view of the value a parent's field holds: every write assigns the parent's field a changed copy.
	const viewSource = (className, readable) => `"use strict";
return class ${className}View {
	constructor(parent, field) { this.$parent = parent; this.$field = field; }
	$current() { return this.$parent.$current()[this.$field]; }
	$assign(field, written) { this.$parent.$assign(this.$field, this.$current().with({ [field]: written })); }
${derivedAccessors(readable)}
};`;
	const draftClasses = new Map();
	const viewClasses = new Map();
	// Compiled with each field's name in the code: a prototype assembled with computed keys ran three times slower.
	const compiled = (classes, C, kind, source) => {
		let made = classes.get(C);
		if (made === undefined) classes.set(C, made = new Function(C.name, 'readField', `${source()}\n//# sourceURL=godot-typescript/edit/${C.name}${kind}.js`)(C, readField));
		return made;
	};
	const draftClassOf = (C) => compiled(draftClasses, C, 'Draft', () => draftSource(C.name, storedFields(C), derivedFields(C), changesNumbers(C, storedFields(C))));
	const viewClassOf = (C) => compiled(viewClasses, C, 'View', () => viewSource(C.name, readableFields(C)));
	const readField = (owner, field) => {
		const read = owner.$current()[field];
		return EDITABLE_VALUE_CLASSES.has(read?.constructor) ? new (viewClassOf(read.constructor))(owner, field) : read;
	};

	const throwReturnedObject = () => {
		throw new TypeError('edit(): the block returned a value or a promise; change the fields of its parameter instead');
	};

	// The method for one property of one editable class and one value class, and assignEdited, the same sequence for
	// a value already read. The method holds the whole sequence and the check itself: each call out is one more
	// function for V8 to inline, and a function with several edits runs out of its inlining allowance. The type test
	// is ?.constructor: with instanceof, typeof or Object.getPrototypeOf, V8 kept the block as an object and every
	// edit allocated.
	const pairSource = (name, className, stored) => {
		const property = /^[A-Za-z_$][\w$]*$/.test(name) ? `.${name}` : `[${JSON.stringify(name)}]`;
		const sequence = `const draft = new ${className}Draft(value);
		const returned = block(draft);
		if (typeof returned === "object" && returned !== null) throwReturnedObject();
		if (${stored.map((field) => `draft.${field} !== value.${field}`).join(' || ')}) object${property} = new ${className}(${stored.map((field) => `draft.${field}`).join(', ')});`;
		return `"use strict";
return [{
	${JSON.stringify(name)}(block) {
		const object = this[OBJECT];
		const value = object${property};
		if (value?.constructor === ${className}) {
		${sequence}
		} else installMethodAndRun(this, ${JSON.stringify(name)}, value, block);
	},
}[${JSON.stringify(name)}], function assignEdited(object, value, block) {
		${sequence}
}];`;
	};

	const described = (value) => {
		if (value === null || value === undefined) return String(value);
		const name = typeof value === 'object' ? value.constructor?.name ?? 'object' : typeof value;
		return `${/^[aeiou]/i.test(name) ? 'an' : 'a'} ${name}`;
	};

	// Why edit() can't assign the property, or undefined if it can: checked before the block runs, since each engine
	// words its own error for the assignment. The search starts at the object, which holds a script's fields itself.
	const unassignable = (object, name) => {
		for (let owner = object; owner !== null; owner = Object.getPrototypeOf(owner)) {
			const descriptor = Object.getOwnPropertyDescriptor(owner, name);
			if (descriptor === undefined) continue;
			if (descriptor.writable === false) return 'is read-only';
			if (Object.hasOwn(descriptor, 'set') && descriptor.set === undefined) return 'has no setter';
			return undefined;
		}
		return undefined;
	};

	// Runs when a property has no method yet, or its value is of another class than its method was compiled for: the
	// pair for this value class is compiled once, its method installed in place of any other for the name. A property
	// edit() can't assign gets no method, so each edit of it comes back here and is refused again.
	const installMethodAndRun = (editable, name, value, block) => {
		const object = editable[OBJECT];
		const C = value?.constructor;
		if (!EDITABLE_VALUE_CLASSES.has(C)) throw new TypeError(`edit(): ${object.constructor.name}.${name} holds ${described(value)}, not a value with fields`);
		const Editable = editable.constructor;
		let byValueClass = Editable.pairs.get(name);
		if (byValueClass === undefined) Editable.pairs.set(name, byValueClass = new Map());
		let pair = byValueClass.get(C);
		if (pair === undefined) {
			const refusal = unassignable(object, name);
			if (refusal !== undefined) throw new TypeError(`edit(): ${object.constructor.name}.${name} ${refusal}, so edit() can't write it back`);
			const source = `${pairSource(name, C.name, storedFields(C))}\n//# sourceURL=godot-typescript/edit/${Editable.objectClassName}.${name}.js`;
			pair = new Function('OBJECT', C.name, `${C.name}Draft`, 'throwReturnedObject', 'installMethodAndRun', source)(OBJECT, C, draftClassOf(C), throwReturnedObject, installMethodAndRun);
			byValueClass.set(C, pair);
		}
		Object.defineProperty(Editable.prototype, name, { value: pair[0], writable: true, configurable: true });
		pair[1](object, value, block);
	};

	// The end of every editable's prototype chain: a name its class has no method for yet leads to installMethodAndRun,
	// which installs one, so later calls never come here.
	const NO_METHOD_YET = new Proxy(Object.create(null), {
		get(_target, name, editable) {
			if (typeof name === 'symbol') return undefined;
			return (block) => installMethodAndRun(editable, name, editable[OBJECT][name], block);
		},
	});

	// One editable class per concrete class, kept on the class's own prototype, so a script class gets its own and
	// each compiled method sees one class's objects.
	const editableClassOf = (prototype) => {
		if (Object.hasOwn(prototype, EDITABLE_CLASS)) return prototype[EDITABLE_CLASS];
		const Editable = class Editable {
			static pairs = new Map();
			static objectClassName = prototype.constructor.name;
			constructor(object) { this[OBJECT] = object; }
		};
		Object.setPrototypeOf(Editable.prototype, NO_METHOD_YET);
		Object.defineProperty(prototype, EDITABLE_CLASS, { value: Editable });
		return Editable;
	};

	const firstEditable = (object) => object[EDITABLE] = new (editableClassOf(Object.getPrototypeOf(object)))(object);
	// Kept per object in the slot every object has from the start (src/v8/runtime.cpp, src/page/js/page.js): a saved
	// editable keeps editing its own object. The first edit's work is in firstEditable, so edit() stays small enough
	// for V8 to inline outside its budget for a function's inlining.
	G.edit = function edit(object) {
		return object[EDITABLE] ?? firstEditable(object);
	};
}
