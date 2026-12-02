import { type GodotObject, Node, type Resource, ResourceLoader, TypeScript } from 'godot';

// The TypeScript bindings of ResourceLoader for test/threads/probe.gd, which is GDScript: what these return is set
// up by the load bindings' walk.
export default class ThreadedGetter extends Node {
	get_threaded(path: string): Resource | null {
		return ResourceLoader.load_threaded_get(path);
	}

	load_now(path: string, cache_mode: number): Resource | null {
		return ResourceLoader.load(path, '', cache_mode);
	}

	waiting(object: GodotObject): boolean {
		return TypeScript.is_waiting_for_set_up(object);
	}
}
