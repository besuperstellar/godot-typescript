// Pack test scene exported by the "Pack" preset against the Android main build (which excludes res://pack/).
// Exercises every import form to main-build and intra-pack modules plus import.meta.resolve of pack.worker.ts;
// test/web/check_export.py verifies the rewritten web pack output.
import ImportedStatically from '#test/imported-statically';
import { Node } from 'godot';
import { relative } from '../src/packs/relative.ts';
import PackThingData from 'res://pack/thing-data.ts';
import { token } from 'res://src/packs/shared.ts';
import { sibling } from './sibling.ts';

export default class PackThing extends Node {
	readonly reached = { ImportedStatically, relative, token, sibling, PackThingData };
	readonly worker_url = import.meta.resolve('res://pack/pack.worker.ts');
}
