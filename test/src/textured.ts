import { inspect, Node2D, script, Texture2D } from 'godot';

// A resource default given by its path, and a resource property with none.
export default class Textured extends script(Node2D, { icon: inspect(Texture2D, { default: 'res://defaults/gem.tres' }), plain: inspect(Texture2D) }) {}
