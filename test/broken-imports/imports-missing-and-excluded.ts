// ResourceLoader.get_dependencies of this script lists missing.ts, which doesn't exist, and leaves out the file
// typescript/modules/exclude leaves out. Neither import links, so typescript/modules/expected_to_fail lists this
// script, and it is outside typescript/modules/evaluate_at_start: evaluating it logs Godot's errors for the missing
// file. The export check's "Missing import" pack holds its scene, this script and helper.ts, and warns that missing.ts
// doesn't exist.
import { Node } from 'godot';
import { helped } from '../src/dependencies/helper.ts';
// @ts-expect-error: the file doesn't exist.
import './missing.ts';
import '../src/excluded/__fixtures__/throws.ts';

export default class ImportsMissingAndExcluded extends Node {
	readonly helped = helped;
}
