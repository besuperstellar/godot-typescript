import { Node } from 'godot';

// Outside typescript/modules/evaluate_at_start (res://src/), and imported by no module: module-tests.ts evaluates it
// with import(), after which its script loads with no warning on every target.
export default class ImportedLater extends Node {}
