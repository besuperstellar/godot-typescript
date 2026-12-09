// The export check's "Pack missing import" preset exports this scene, and fails: no pack carries a file that doesn't
// exist. Its import doesn't link, so typescript/modules/expected_to_fail lists it.
import { Node } from 'godot';
// @ts-expect-error: the file doesn't exist.
import './missing.ts';

export default class ImportsMissing extends Node {}
