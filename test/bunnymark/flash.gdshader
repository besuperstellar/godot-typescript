// BunnyMark's shader animation: a bunny flashes pink on landing and fades back over FADE_S. Each bunny has its
// own material, whose landed_at the bunnies set, and bunnymark_now (project.godot) is the clock they set it on.
shader_type canvas_item;

const float FADE_S = 0.2;
const vec3 FLASH = vec3(1.0, 0.45, 0.6);

global uniform float bunnymark_now;
uniform float landed_at = -1000.0;

void fragment() {
	vec4 texel = texture(TEXTURE, UV) * COLOR;
	float flash = clamp(1.0 - (bunnymark_now - landed_at) / FADE_S, 0.0, 1.0);
	COLOR = vec4(mix(texel.rgb, FLASH, flash * 0.8), texel.a);
}
