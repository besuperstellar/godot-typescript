import { Node } from 'godot';

// The editor check adds this path to typescript/modules/exclude for two frames: it stops being a script, and its
// .uid is reported as left over.
export default class ExcludedWhileChecking extends Node {}
