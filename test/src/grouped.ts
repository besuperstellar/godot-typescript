import { category, group, inspect, int, Node, script, subgroup } from 'godot';

// Each group holds exactly the declarations given to it; the same subgroup name under two groups stays in each.
export default class Grouped extends script(
	Node,
	{
		...category('Hero', { health: inspect(10), armour: inspect(1) }),
		...group('Movement', 'move_', { move_speed: inspect(2.5), ...subgroup('Jump', { move_jumps: inspect(int(2)) }) }),
		...group('Combat', 'combat_', { ...subgroup('Jump', { combat_jumps: inspect(int(1)) }) }),
		title: inspect(''),
	},
	{ icon: 'icons/grouped.svg' },
) {}
