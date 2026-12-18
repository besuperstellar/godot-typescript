// ResourceLoader.get_dependencies of this script lists the scripts it imports statically: relative, by res:// path,
// through typescript/imports, re-exported, and into a cycle, then the worker module it names with import.meta.resolve.
// It leaves out godot, the type-only import and import(). The export check's "Selected scene" pack holds its scene,
// this script and those modules, less by-path.ts, which the preset's exclude filter names.
import ImportedStatically from '#test/imported-statically';
import { Node } from 'godot';
import { byPath } from 'res://src/dependencies/by-path.ts';
import { cycleA } from './cycle-a.ts';
import { helped } from './helper.ts';
import type { TypedOnly } from './typed-only.ts';
export { reexported } from './reexported.ts';

export default class ListsItsImports extends Node {
	readonly typed: TypedOnly = { helped, cycleA, byPath };
	readonly worker = import.meta.resolve('./started.worker.ts');

	importedStatically(): typeof ImportedStatically {
		return ImportedStatically;
	}

	importedLater(): Promise<unknown> {
		return import('./imported-dynamically.ts');
	}
}
