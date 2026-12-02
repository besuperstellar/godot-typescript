import { inspect, Node, script, Texture2D } from 'godot';

// A resource default whose path doesn't exist.
export default class MissingDefault extends script(Node, { icon: inspect(Texture2D, { default: 'res://defaults/missing.tres' }) }) {}
