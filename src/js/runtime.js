// The godot module's TypeScript export: the static methods of the class the language registers (src/shared/language.cpp).
G.TypeScript = Object.freeze({
	runtime_statistics(drain = true) { return G.ClassDB.class_call_static('TypeScript', 'runtime_statistics', drain); },
	collect_garbage() { return G.ClassDB.class_call_static('TypeScript', 'collect_garbage'); },
	thread_statistics() { return G.ClassDB.class_call_static('TypeScript', 'thread_statistics'); },
	is_waiting_for_set_up(object) { return G.ClassDB.class_call_static('TypeScript', 'is_waiting_for_set_up', object); },
});
