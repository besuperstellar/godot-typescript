import { inspect, int, Resource, script, Texture2D } from 'godot';

// test/src/textured.ts on a Resource, which a .tres saves.
export default class TexturedResource extends script(Resource, {
	icon: inspect(Texture2D, { default: 'res://defaults/gem.tres' }),
	plain: inspect(Texture2D),
	count: inspect(int(3)),
}) {}
