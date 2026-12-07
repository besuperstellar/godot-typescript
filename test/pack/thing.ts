// The test project's pack: the export check's "Pack" preset exports this scene against the Android main build, whose
// exclude filter leaves res://pack/ out. Its imports reach the main build each way a module can name one, and modules
// of its own pack, relatively and by res:// path: test/web/check_export.py checks how a web pack export edits each.
import ImportedStatically from '#test/imported-statically';
import { Node } from 'godot';
import { relative } from '../src/packs/relative.ts';
import PackThingData from 'res://pack/thing-data.ts';
import { token } from 'res://src/packs/shared.ts';
import { sibling } from './sibling.ts';

export default class PackThing extends Node {
	readonly reached = { ImportedStatically, relative, token, sibling, PackThingData };
}
