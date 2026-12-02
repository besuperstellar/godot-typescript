import { Node } from 'godot';

// Outside typescript/modules/evaluate_at_start (res://src/): evaluated at start only as a static import of
// module-tests.ts, through the bare name project.godot's typescript/imports maps to it. Its script loads with no warning
// on every target.
export default class ImportedStatically extends Node {}
