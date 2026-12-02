import { Node2D, script } from 'godot';

// The engine won't attach an abstract script; a subclass can be instantiated.
export default class AbstractShape extends script(Node2D, {}, { abstract: true }) {}
