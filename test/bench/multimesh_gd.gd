extends Node2D

const COUNT := 10000
const FRAMES := 30

func run(_n: int) -> Dictionary:
	var mesh := MultiMesh.new()
	mesh.transform_format = MultiMesh.TRANSFORM_2D
	mesh.instance_count = COUNT
	var result := {}
	var started := Time.get_ticks_usec()
	for frame in FRAMES:
		for i in COUNT:
			mesh.set_instance_transform_2d(i, Transform2D(0.0, Vector2(i, frame)))
	result.per_instance_calls = (Time.get_ticks_usec() - started) / FRAMES
	var buffer := PackedFloat32Array()
	buffer.resize(COUNT * 8)
	started = Time.get_ticks_usec()
	for frame in FRAMES:
		for i in COUNT:
			var at := i * 8
			buffer[at] = 1.0
			buffer[at + 1] = 0.0
			buffer[at + 3] = float(i)
			buffer[at + 4] = 0.0
			buffer[at + 5] = 1.0
			buffer[at + 7] = float(frame)
		mesh.buffer = buffer
	result.one_bulk_write = (Time.get_ticks_usec() - started) / FRAMES
	return result
