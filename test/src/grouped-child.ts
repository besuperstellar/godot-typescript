import { group, inspect, script } from 'godot';
import Grouped from './grouped.ts';

// A subclass calling group('Movement', …) again: its field stays under its own header, after the base's entries.
export default class GroupedChild extends script(Grouped, { ...group('Movement', 'move_', { move_dash: inspect(4.0) }) }) {}
