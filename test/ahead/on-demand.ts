import { Node } from 'godot';

// Outside typescript/modules/evaluate_at_start (res://src/): the suite loads it as a script before evaluate_ahead,
// so it is evaluated when Godot first needs it, which warns once.
export default class OnDemand extends Node {}
