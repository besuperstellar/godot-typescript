import { inspect, Resource, script } from 'godot';

// test/defaults/looped.tres and looped-default.tres are resources of this script, so loading either loads a default
// whose own script asks for the same default.
export default class Looped extends script(Resource, { next: inspect(Resource, { default: 'res://defaults/looped-default.tres' }) }) {}
