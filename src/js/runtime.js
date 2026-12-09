// The godot module's TypeScript export: the static methods of the class the language registers (src/shared/language.cpp).
G.TypeScript = Object.freeze({
	runtime_statistics(drain = true) { return G.ClassDB.class_call_static('TypeScript', 'runtime_statistics', drain); },
	collect_garbage() { return G.ClassDB.class_call_static('TypeScript', 'collect_garbage'); },
	thread_statistics() { return G.ClassDB.class_call_static('TypeScript', 'thread_statistics'); },
	is_waiting_for_set_up(object) { return G.ClassDB.class_call_static('TypeScript', 'is_waiting_for_set_up', object); },
});

// What the godot module holds for a singleton this run can't have: an editor singleton in a game, or one this build of
// Godot leaves out. A string key throws why, so the first use names the cause. A symbol key acts on an empty object,
// so === and the console don't throw; the console names a stand-in from STAND_IN_MESSAGES.
const STAND_IN_MESSAGES = new WeakMap();
G.$singleton_stand_in = (name, editorOnly) => {
	const message = editorOnly ? `${name} exists only in the editor` : `${name} isn't in this build of Godot`;
	const refuse = () => {
		throw new TypeError(message);
	};
	const standIn = new Proxy(Object.create(null), {
		get: (target, key) => (typeof key === 'symbol' ? Reflect.get(target, key) : refuse()),
		set: (target, key, value) => (typeof key === 'symbol' ? Reflect.set(target, key, value) : refuse()),
		has: (target, key) => (typeof key === 'symbol' ? Reflect.has(target, key) : refuse()),
	});
	STAND_IN_MESSAGES.set(standIn, message);
	return standIn;
};
