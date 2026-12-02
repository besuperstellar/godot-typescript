extends Node2D

var processed := 0

func bump(x: int) -> int:
	return x + 1

func _process(_delta: float) -> void:
	processed += 1

func run(n: int) -> Dictionary:
	var result := {}
	var started := Time.get_ticks_usec()
	for i in n:
		var t := Time.get_ticks_usec()
	result.static_call_no_args = Time.get_ticks_usec() - started
	started = Time.get_ticks_usec()
	for i in n:
		var c := get_child_count()
	result.instance_call_returns_int = Time.get_ticks_usec() - started
	started = Time.get_ticks_usec()
	for i in n:
		set_rotation(i * 0.001)
	result.instance_call_float_arg = Time.get_ticks_usec() - started
	started = Time.get_ticks_usec()
	for i in n:
		rotation = i * 0.001
	result.property_set_float = Time.get_ticks_usec() - started
	started = Time.get_ticks_usec()
	for i in n:
		set_position(Vector2(i, 0.0))
	result.instance_call_vector2_arg = Time.get_ticks_usec() - started
	started = Time.get_ticks_usec()
	for i in n:
		position = Vector2(i, 0.0)
	result.property_set_vector2 = Time.get_ticks_usec() - started
	started = Time.get_ticks_usec()
	var sum := 0.0
	for i in n:
		sum += get_position().x
	result.instance_call_returns_vector2 = Time.get_ticks_usec() - started
	started = Time.get_ticks_usec()
	for i in n:
		sum += position.x
	result.property_get_vector2 = Time.get_ticks_usec() - started
	started = Time.get_ticks_usec()
	var v := Vector2.ZERO
	for i in n:
		v = v + Vector2(1.0, 2.0) * 0.5
	result.vector_math = Time.get_ticks_usec() - started
	started = Time.get_ticks_usec()
	var total := 0.0
	for i in n * 10:
		total += i * 0.5
	result.pure_loop_x10 = Time.get_ticks_usec() - started
	return result

func namedCalls(n: int) -> Dictionary:
	var result := {}
	var material := ShaderMaterial.new()
	if not has_user_signal("landed"):
		add_user_signal("landed")
	var started := Time.get_ticks_usec()
	for i in n:
		material.set_shader_parameter("landed_at", i)
	result.name_set_shader_parameter = Time.get_ticks_usec() - started
	started = Time.get_ticks_usec()
	for i in n:
		emit_signal("landed", self)
	result.name_emit_signal = Time.get_ticks_usec() - started
	started = Time.get_ticks_usec()
	for i in n:
		call("get_child_count")
	result.name_call = Time.get_ticks_usec() - started
	started = Time.get_ticks_usec()
	var found := 0
	for i in n:
		if has_method("get_child_count"):
			found += 1
	result.name_has_method = Time.get_ticks_usec() - started
	started = Time.get_ticks_usec()
	for i in n:
		set("rotation", i * 0.001)
	result.name_set = Time.get_ticks_usec() - started
	started = Time.get_ticks_usec()
	for i in n:
		if get("rotation") != null:
			found += 1
	result.name_get = Time.get_ticks_usec() - started
	started = Time.get_ticks_usec()
	for i in n:
		if get_node_or_null(".") != null:
			found += 1
	result.name_get_node = Time.get_ticks_usec() - started
	return result

func packedInt64RoundTrip(n: int) -> int:
	var sequence := OggPacketSequence.new()
	var positions := PackedInt64Array()
	positions.resize(1024)
	for i in 1024:
		positions[i] = i
	var kept := 0
	var started := Time.get_ticks_usec()
	for i in n:
		sequence.set_packet_granule_positions(positions)
		kept += sequence.get_packet_granule_positions().size()
	return -1 if kept < 0 else Time.get_ticks_usec() - started
