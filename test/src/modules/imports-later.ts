import { Node } from 'godot';
import { arrived } from './later.ts';

export default class ImportsLater extends Node {
	readonly arrived = arrived;
}
