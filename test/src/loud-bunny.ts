import { float, script, signal } from 'godot';
import Bunny from './bunny.ts';

export default class LoudBunny extends script(Bunny, { landed: signal(['distance', float]) }) {}
