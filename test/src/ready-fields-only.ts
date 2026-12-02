import { Node, Node2D, onready, script } from 'godot';

// Onready fields in a script with no _ready of its own.
export default class ReadyFieldsOnly extends script(Node, { child: onready('Child', Node2D) }) {}
