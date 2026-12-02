extends Sprite2D
## A bunny with a script of its own (per-node mode), and the landing both modes share (land), in GDScript.
## src/bunnymark/bunny.ts is the same in TypeScript.

signal landed(bunny: Sprite2D)

const GRAVITY := 500.0
const STEP := 1.0 / 60.0
const WIDTH := 1920.0
const HEIGHT := 1080.0
const SQUASH := Vector2(1.25, 0.75)
const FLASH := Color(1.0, 0.7, 0.75)
const WEAKEST_BOUNCE := 400.0
const SETTLE_S := 0.1
const TWEEN := 1
const PLAYER := 2
const TIMER := 4
const SIGNAL := 8
const SHADER := 16
const ANIMATION_KINDS := {"none": 0, "tween": TWEEN, "player": PLAYER, "timer": TIMER, "signal": SIGNAL, "shader": SHADER, "all": TWEEN | PLAYER | TIMER | SIGNAL | SHADER}

static var bounces := 0
static var tweens_created := 0
static var timers_fired := 0
# The shader animation's clock (bunnymark_now), which the bunnies advance by STEP each frame.
static var now := 0.0

var x := 0.0
var y := 0.0
var velocity_x := 0.0
var velocity_y := 0.0
var kick := 0.0
var kinds := 0
var player: AnimationPlayer
var tween: Tween


static func land(bunny: Sprite2D, previous: Tween, landing_kinds: int, animation_player: AnimationPlayer, emitter: Object) -> Tween:
	bounces += 1
	var created: Tween = null
	if landing_kinds & TWEEN:
		if previous != null and previous.is_valid():
			previous.kill()
		created = bunny.create_tween()
		created.tween_property(bunny, "scale", SQUASH, 0.06)
		created.parallel().tween_property(bunny, "modulate", FLASH, 0.06)
		created.tween_property(bunny, "scale", Vector2.ONE, 0.14).set_trans(Tween.TRANS_BACK)
		created.parallel().tween_property(bunny, "modulate", Color.WHITE, 0.14)
		tweens_created += 1
	if animation_player != null:
		animation_player.play("land")
		animation_player.queue("wobble")
	if landing_kinds & TIMER:
		settle(bunny)
	if landing_kinds & SIGNAL:
		emitter.emit_signal(&"landed", bunny)
	if landing_kinds & SHADER:
		(bunny.material as ShaderMaterial).set_shader_parameter(&"landed_at", now)
	return created


## The timer animation: SETTLE_S after landing, the bunny turns round.
static func settle(bunny: Sprite2D) -> void:
	await bunny.get_tree().create_timer(SETTLE_S).timeout
	bunny.flip_h = not bunny.flip_h
	timers_fired += 1


func _process(_delta: float) -> void:
	velocity_y += GRAVITY * STEP
	x += velocity_x * STEP
	y += velocity_y * STEP
	if x > WIDTH:
		velocity_x = -absf(velocity_x)
		x = WIDTH
	elif x < 0.0:
		velocity_x = absf(velocity_x)
		x = 0.0
	if y > HEIGHT:
		velocity_y = -0.85 * absf(velocity_y)
		if velocity_y > -WEAKEST_BOUNCE:
			velocity_y = -kick
		y = HEIGHT
		tween = land(self, tween, kinds, player, self)
	elif y < 0.0:
		velocity_y = 0.0
		y = 0.0
	position = Vector2(x, y)
