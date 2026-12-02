import {
	array,
	Button,
	float,
	inspect,
	inspect_color_no_alpha,
	inspect_custom,
	inspect_dir,
	inspect_enum,
	inspect_exp_easing,
	inspect_file,
	inspect_file_path,
	inspect_flags,
	inspect_flags_2d_navigation,
	inspect_flags_2d_physics,
	inspect_flags_2d_render,
	inspect_flags_3d_navigation,
	inspect_flags_3d_physics,
	inspect_flags_3d_render,
	inspect_flags_avoidance,
	inspect_global_dir,
	inspect_global_file,
	inspect_multiline,
	inspect_node_path,
	inspect_placeholder,
	inspect_range,
	inspect_storage,
	int,
	Marker2D,
	Node2D,
	Node3D,
	PROPERTY_HINT_PASSWORD,
	PROPERTY_USAGE_DEFAULT,
	PROPERTY_USAGE_SECRET,
	type Rpcs,
	script,
	signal,
	string,
	Texture2D,
	type ToolButtons,
} from 'godot';
import Bunny from './bunny.ts';

// One declaration per builder: the suite compares each with GDScript's annotation of the same name (GDSCRIPT_DECLARED).
export default class Declared extends script(
	Node2D,
	{
		speed: inspect(200),
		count: inspect(int(3)),
		icon: inspect(Texture2D),
		target: inspect(Node3D),
		waypoints: inspect(array(Marker2D)),
		textures: inspect(array(Texture2D)),
		label: inspect('x'),
		awake: inspect(true),
		buddy: inspect(Bunny),
		mode: inspect_enum('a', 'b', { default: 'a' }),
		gait: inspect_enum('Walk:0', 'Run:1'),
		mood: inspect_enum('calm', 'cross'),
		level: inspect_range(1, 10, 1, { default: int(5) }),
		volume: inspect_range(0, 10, 1, { default: 5 }),
		ratio: inspect_range(0, 1, 0.05, { default: 0.5 }),
		reach: inspect_range(0, 100, 1, 'or_greater', 'suffix:px'),
		path: inspect_file('*.json'),
		picture: inspect_file_path('*.png', '*.jpg'),
		folder: inspect_dir(),
		log_file: inspect_global_file('*.txt'),
		cache: inspect_global_dir(),
		notes: inspect_multiline(),
		full_name: inspect_placeholder('Name, then surname'),
		falloff: inspect_exp_easing('attenuation'),
		tint: inspect_color_no_alpha(),
		trigger: inspect_node_path(Button, 'TouchScreenButton'),
		elements: inspect_flags('Fire', 'Water', 'Earth'),
		render_2d: inspect_flags_2d_render(),
		physics_2d: inspect_flags_2d_physics(),
		navigation_2d: inspect_flags_2d_navigation(),
		render_3d: inspect_flags_3d_render(),
		physics_3d: inspect_flags_3d_physics(),
		navigation_3d: inspect_flags_3d_navigation(),
		avoidance: inspect_flags_avoidance(),
		saved: inspect_storage({ default: int(4) }),
		secret: inspect_custom(PROPERTY_HINT_PASSWORD, '', PROPERTY_USAGE_DEFAULT | PROPERTY_USAGE_SECRET, { default: '' }),
		hit: signal(['damage', float], ['source', string], 'note'),
	},
	{ tool: true },
) {
	static rpc = { ping: {}, move: { mode: 'any_peer', sync: 'call_local', transfer: 'unreliable', channel: 2 } } satisfies Rpcs<Declared>;
	static buttons = { shout: { text: 'Shout', icon: 'Play', press: 'say' } } satisfies ToolButtons<Declared>;
	plain = 1;
	shouts = 0;

	ping(): void {}

	move(): void {}

	say(): void {
		this.shouts += 1;
	}
}
