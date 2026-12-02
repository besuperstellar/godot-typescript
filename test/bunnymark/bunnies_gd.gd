extends Node2D
## BunnyMark's bunnies in GDScript, for harness.gd: a script on every bunny (per-node), or this node moving plain
## Sprite2Ds (manager). src/bunnymark/bunnies.ts is the same in TypeScript.

signal landed(bunny: Sprite2D)

const Bunny := preload("res://bunnymark/bunny_gd.gd")
const GRAVITY := 500.0
const STEP := 1.0 / 60.0
const WIDTH := 1920.0
const HEIGHT := 1080.0
const WEAKEST_BOUNCE := 400.0

var mode := "per-node"
var count := 0
var seed_state := 12345
var kinds := 0
var signals_received := 0
var landing_x_total := 0.0
var sprites: Array[Sprite2D] = []
var players: Array[AnimationPlayer] = []
var tweens: Array[Tween] = []
var positions := PackedFloat64Array()
var velocities := PackedFloat64Array()
var kicks := PackedFloat64Array()


func _random() -> float:
	seed_state = (seed_state * 16807) % 2147483647
	return float(seed_state) / 2147483647.0


func setup(bunny_mode: String, bunny_count: int, texture: Texture2D, library: AnimationLibrary, material: ShaderMaterial, animations: String) -> void:
	mode = bunny_mode
	count = bunny_count
	kinds = Bunny.ANIMATION_KINDS[animations]
	positions.resize(count * 2)
	velocities.resize(count * 2)
	kicks.resize(count)
	tweens.resize(count)
	if mode == "manager" and kinds & Bunny.SIGNAL:
		landed.connect(_on_landed)
	for i in count:
		var velocity_x := _random() * 400.0 - 200.0
		var velocity_y := _random() * 200.0 - 100.0
		var x := _random() * WIDTH
		var y := _random() * HEIGHT * 0.5
		var speed := 0.5 + _random()
		var offset := _random()
		var kick := 400.0 + _random() * 400.0
		kicks[i] = kick
		var sprite := Sprite2D.new()
		if mode == "per-node":
			sprite.set_script(Bunny)
			sprite.x = x
			sprite.y = y
			sprite.velocity_x = velocity_x
			sprite.velocity_y = velocity_y
			sprite.kick = kick
			sprite.kinds = kinds
			if kinds & Bunny.SIGNAL:
				sprite.connect(&"landed", _on_landed)
		else:
			positions[i * 2] = x
			positions[i * 2 + 1] = y
			velocities[i * 2] = velocity_x
			velocities[i * 2 + 1] = velocity_y
		sprite.texture = texture
		sprite.position = Vector2(x, y)
		if kinds & Bunny.SHADER:
			sprite.material = material.duplicate()
		add_child(sprite)
		sprites.append(sprite)
		var player: AnimationPlayer = null
		if kinds & Bunny.PLAYER:
			player = AnimationPlayer.new()
			player.add_animation_library("", library)
			sprite.add_child(player)
			player.speed_scale = speed
			player.play("wobble")
			player.seek(offset, true)
		players.append(player)
		if mode == "per-node":
			sprite.player = player


## The signal animation's listener: every bounce reaches it with its bunny.
func _on_landed(bunny: Sprite2D) -> void:
	signals_received += 1
	landing_x_total += bunny.position.x


func step() -> void:
	Bunny.now += STEP
	if kinds & Bunny.SHADER:
		RenderingServer.global_shader_parameter_set(&"bunnymark_now", Bunny.now)
	if mode != "manager":
		return
	for i in count:
		var at := i * 2
		var velocity_x := velocities[at]
		var velocity_y := velocities[at + 1] + GRAVITY * STEP
		var x := positions[at] + velocity_x * STEP
		var y := positions[at + 1] + velocity_y * STEP
		if x > WIDTH:
			velocity_x = -absf(velocity_x)
			x = WIDTH
		elif x < 0.0:
			velocity_x = absf(velocity_x)
			x = 0.0
		if y > HEIGHT:
			velocity_y = -0.85 * absf(velocity_y)
			if velocity_y > -WEAKEST_BOUNCE:
				velocity_y = -kicks[i]
			y = HEIGHT
			tweens[i] = Bunny.land(sprites[i], tweens[i], kinds, players[i], self)
		elif y < 0.0:
			velocity_y = 0.0
			y = 0.0
		velocities[at] = velocity_x
		velocities[at + 1] = velocity_y
		positions[at] = x
		positions[at + 1] = y
		sprites[i].position = Vector2(x, y)


func checksum() -> float:
	var total := 0.0
	for i in count:
		if mode == "per-node":
			total += sprites[i].x
			total += sprites[i].y
		else:
			total += positions[i * 2]
			total += positions[i * 2 + 1]
	return total


func counters() -> Dictionary:
	return {"bounces": Bunny.bounces, "tweens_created": Bunny.tweens_created, "timers_fired": Bunny.timers_fired, "signals_received": signals_received}


func bump(x: int) -> int:
	return x + 1


func probe(target: Node2D, iterations: int) -> Dictionary:
	var started := Time.get_ticks_usec()
	var read := Vector2.ZERO
	for i in iterations:
		read = target.position
	var get_position := Time.get_ticks_usec() - started
	started = Time.get_ticks_usec()
	for i in iterations:
		target.position = Vector2(i, 0.0)
	var set_position := Time.get_ticks_usec() - started
	started = Time.get_ticks_usec()
	var children := 0
	for i in iterations:
		children += target.get_child_count()
	var get_child_count := Time.get_ticks_usec() - started
	started = Time.get_ticks_usec()
	for i in iterations:
		target.create_tween().kill()
	var create_tween := Time.get_ticks_usec() - started
	var scale := 1000.0 / iterations
	return {
		"get_position": get_position * scale,
		"set_position": set_position * scale,
		"get_child_count": get_child_count * scale,
		"create_tween": create_tween * scale,
	}
