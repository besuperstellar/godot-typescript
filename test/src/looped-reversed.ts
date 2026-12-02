import { inspect, Resource, script } from 'godot';

// As looped.ts, for loading the default (test/defaults/looped-reversed-default.tres) before the resource that leaves
// it out (looped-reversed.tres): a script of its own, so its default is not yet held when the suite loads it.
export default class LoopedReversed extends script(Resource, { next: inspect(Resource, { default: 'res://defaults/looped-reversed-default.tres' }) }) {}
