extends Node2D
## BunnyMark's harness: it measures every language the same way, and each language supplies only the bunnies
## (BUNNIES_BY_LANGUAGE), a Node2D with setup, step, checksum, counters, bump and probe.

const LONG_FRAME_USEC := 16667
const VERY_LONG_FRAME_USEC := 33333
const CHECKSUM_FRAME := 600
const BUNNIES_BY_LANGUAGE := {
	"gdscript": "res://bunnymark/bunnies_gd.gd",
	"typescript": "res://src/bunnymark/bunnies.ts",
}
const ANIMATIONS: Array[String] = ["all", "none", "tween", "player", "timer", "signal", "shader"]

var language := "gdscript"
var mode := "per-node"
var count := 10000
var duration_s := 300.0
var warmup_s := 5.0
var animations := "all"
var probe_iterations := 2000
var screenshot_frame := -1
var out_directory := ""

var bunnies: Node2D
var probe_target: Sprite2D
var viewport_rid: RID
var started_usec := 0
var last_tick_usec := 0
var frame := 0
var measuring := false
var exclude_next_frame := false
var finished := false
var checksum := 0.0
var bounces_at_checksum := 0
var frame_at_second := 0
var counters_at_second := {}
var released_at_second := 0
var release_usec_at_second := 0

# The scene tree's process step (every _process, the timers, the Tweens and the tree's own work), from
# process_frame to frame_pre_draw: it leaves out the render submit, which on a device waits for the display.
var process_started_usec := 0
var last_process_usec := 0

var frame_intervals := PackedInt64Array()
var step_usec_total := 0
var process_usec_total := 0
var render_cpu_total := 0.0
var render_gpu_total := 0.0
var frame_ends := PackedInt64Array()
var excluded_frames := 0

var second_index := 0
var second_started_usec := 0
var second_intervals := PackedInt64Array()
var second_step_usec := 0
var second_process_usec := 0
var second_render_cpu := 0.0
var second_render_gpu := 0.0
var second_frames := 0
var seconds: Array = []
var collections: Array = []


func _ready() -> void:
	_read_arguments()
	if not animations in ANIMATIONS:
		push_error("bunnymark: --animations=%s is none of %s" % [animations, ANIMATIONS])
		get_tree().quit(1)
		return
	DisplayServer.window_set_vsync_mode(DisplayServer.VSYNC_DISABLED)
	Engine.max_fps = 0
	viewport_rid = get_viewport().get_viewport_rid()
	RenderingServer.viewport_set_measure_render_time(viewport_rid, true)
	get_tree().process_frame.connect(_on_process_frame)
	RenderingServer.frame_pre_draw.connect(_on_frame_pre_draw)
	probe_target = Sprite2D.new()
	probe_target.visible = false
	add_child(probe_target)
	bunnies = _bunnies_node()
	add_child(bunnies)
	process_priority = -1000
	bunnies.setup(mode, count, load("res://bunnymark/bunny.png"), _animation_library(), _flash_material(), animations)
	started_usec = Time.get_ticks_usec()
	last_tick_usec = started_usec


func _read_arguments() -> void:
	for argument in OS.get_cmdline_user_args():
		var parts := argument.trim_prefix("--").split("=")
		if parts.size() != 2:
			continue
		match parts[0]:
			"language": language = parts[1]
			"mode": mode = parts[1]
			"count": count = int(parts[1])
			"duration": duration_s = float(parts[1])
			"warmup": warmup_s = float(parts[1])
			"animations": animations = parts[1]
			"probe": probe_iterations = int(parts[1])
			"screenshot": screenshot_frame = int(parts[1])
			"out": out_directory = parts[1]


func _bunnies_node() -> Node2D:
	var node := Node2D.new()
	node.set_script(load(BUNNIES_BY_LANGUAGE[language]))
	return node


func _animation_library() -> AnimationLibrary:
	var wobble := Animation.new()
	wobble.length = 1.0
	wobble.loop_mode = Animation.LOOP_LINEAR
	var rotation_track := wobble.add_track(Animation.TYPE_VALUE)
	wobble.track_set_path(rotation_track, NodePath(".:rotation"))
	wobble.track_set_interpolation_type(rotation_track, Animation.INTERPOLATION_CUBIC)
	wobble.track_insert_key(rotation_track, 0.0, -0.15)
	wobble.track_insert_key(rotation_track, 0.5, 0.15)
	wobble.track_insert_key(rotation_track, 1.0, -0.15)
	var land := Animation.new()
	land.length = 0.2
	var skew_track := land.add_track(Animation.TYPE_VALUE)
	land.track_set_path(skew_track, NodePath(".:skew"))
	land.track_insert_key(skew_track, 0.0, 0.0)
	land.track_insert_key(skew_track, 0.1, 0.3)
	land.track_insert_key(skew_track, 0.2, 0.0)
	var library := AnimationLibrary.new()
	library.add_animation("wobble", wobble)
	library.add_animation("land", land)
	return library


## The shader animation's material, which the bunnies copy for each bunny.
func _flash_material() -> ShaderMaterial:
	var material := ShaderMaterial.new()
	material.shader = load("res://bunnymark/flash.gdshader")
	return material


func _on_process_frame() -> void:
	process_started_usec = Time.get_ticks_usec()


func _on_frame_pre_draw() -> void:
	if process_started_usec > 0:
		last_process_usec = Time.get_ticks_usec() - process_started_usec


func _process(_delta: float) -> void:
	if finished:
		return
	var now := Time.get_ticks_usec()
	var interval := now - last_tick_usec
	last_tick_usec = now
	if frame == CHECKSUM_FRAME:
		checksum = bunnies.checksum()
		bounces_at_checksum = bunnies.counters().bounces
	var elapsed_s := (now - started_usec) / 1000000.0
	if not measuring and elapsed_s >= warmup_s:
		_start_measuring(now)
	elif measuring:
		_record_frame(now, interval, last_process_usec)
	# After _record_frame: the screenshot's cost falls in the next frame's interval, which is the one to exclude.
	if frame == screenshot_frame:
		_save_screenshot()
	var step_started := Time.get_ticks_usec()
	bunnies.step()
	var step_usec := Time.get_ticks_usec() - step_started
	if measuring:
		step_usec_total += step_usec
		second_step_usec += step_usec
		if now - second_started_usec >= 1000000:
			_finish_second(now)
		if elapsed_s >= warmup_s + duration_s:
			_finish()
	frame += 1


func _start_measuring(now: int) -> void:
	measuring = true
	second_started_usec = now
	counters_at_second = bunnies.counters()
	frame_at_second = frame
	if language == "typescript":
		var statistics: Dictionary = ClassDB.class_call_static("TypeScript", "runtime_statistics", true)
		released_at_second = statistics.release.released
		release_usec_at_second = statistics.release.release_usec


func _record_frame(now: int, interval: int, process_usec: int) -> void:
	if exclude_next_frame:
		exclude_next_frame = false
		excluded_frames += 1
		return
	frame_intervals.append(interval)
	second_intervals.append(interval)
	second_frames += 1
	frame_ends.append(now)
	var render_cpu := RenderingServer.viewport_get_measured_render_time_cpu(viewport_rid)
	var render_gpu := RenderingServer.viewport_get_measured_render_time_gpu(viewport_rid)
	process_usec_total += process_usec
	second_process_usec += process_usec
	render_cpu_total += render_cpu
	render_gpu_total += render_gpu
	second_render_cpu += render_cpu
	second_render_gpu += render_gpu


func _finish_second(now: int) -> void:
	var span_s := (now - second_started_usec) / 1000000.0
	var counters: Dictionary = bunnies.counters()
	# Every frame since the last second, the excluded one too: the runtime releases objects in each of them.
	var frames_since_second := maxi(frame - frame_at_second, 1)
	var record := {
		"second": second_index,
		"frames": second_frames,
		"fps": second_frames / span_s,
		"frame_ms": _percentiles(second_intervals),
		"step_ms": second_step_usec / 1000.0 / maxi(second_frames, 1),
		"process_ms": second_process_usec / 1000.0 / maxi(second_frames, 1),
		"render_cpu_ms": second_render_cpu / maxi(second_frames, 1),
		"render_gpu_ms": second_render_gpu / maxi(second_frames, 1),
		"draw_calls": Performance.get_monitor(Performance.RENDER_TOTAL_DRAW_CALLS_IN_FRAME),
		"objects": Performance.get_monitor(Performance.OBJECT_COUNT),
		"memory_static": Performance.get_monitor(Performance.MEMORY_STATIC),
		"bounces_per_frame": float(counters.bounces - counters_at_second.bounces) / frames_since_second,
	}
	for key in counters:
		record[key] = counters[key] - counters_at_second[key]
	counters_at_second = counters
	frame_at_second = frame
	if language == "typescript":
		var statistics: Dictionary = ClassDB.class_call_static("TypeScript", "runtime_statistics", true)
		var release: Dictionary = statistics.release
		var events: Array = statistics.collections.events
		var collected_usec := 0
		for event in events:
			collections.append(event)
			collected_usec += event[2]
		record["gc_count"] = events.size()
		record["gc_ms"] = collected_usec / 1000.0
		record["heap_used"] = statistics.heap.used
		record["heap_total"] = statistics.heap.total
		record["released"] = release.released - released_at_second
		record["release_ms"] = (release.release_usec - release_usec_at_second) / 1000.0 / frames_since_second
		record["release_queue"] = release.queue
		record["release_queue_max"] = release.queue_max
		released_at_second = release.released
		release_usec_at_second = release.release_usec
	record["probe"] = _probe()
	seconds.append(record)
	second_index += 1
	second_started_usec = Time.get_ticks_usec()
	second_intervals = PackedInt64Array()
	second_step_usec = 0
	second_process_usec = 0
	second_render_cpu = 0.0
	second_render_gpu = 0.0
	second_frames = 0
	exclude_next_frame = true


func _probe() -> Dictionary:
	var outbound: Dictionary = bunnies.probe(probe_target, probe_iterations)
	var x := 0
	var started := Time.get_ticks_usec()
	for i in probe_iterations:
		x = bunnies.bump(x)
	outbound["inbound_call"] = (Time.get_ticks_usec() - started) * 1000.0 / probe_iterations
	return outbound


func _percentiles(values: PackedInt64Array) -> Dictionary:
	if values.is_empty():
		return {"mean": 0.0, "p50": 0.0, "p95": 0.0, "p99": 0.0, "max": 0.0}
	var sorted := values.duplicate()
	sorted.sort()
	var total := 0
	for value in sorted:
		total += value
	var last := sorted.size() - 1
	return {
		"mean": total / 1000.0 / sorted.size(),
		"p50": sorted[last * 50 / 100] / 1000.0,
		"p95": sorted[last * 95 / 100] / 1000.0,
		"p99": sorted[last * 99 / 100] / 1000.0,
		"max": sorted[last] / 1000.0,
	}


func _save_screenshot() -> void:
	if measuring:
		exclude_next_frame = true
	if out_directory.is_empty():
		return
	DirAccess.make_dir_recursive_absolute(out_directory)
	get_viewport().get_texture().get_image().save_png("%s/%s-%s.png" % [out_directory, language, mode])


func _finish() -> void:
	finished = true
	get_tree().process_frame.disconnect(_on_process_frame)
	RenderingServer.frame_pre_draw.disconnect(_on_frame_pre_draw)
	var frames := frame_intervals.size()
	var frame_ms := _percentiles(frame_intervals)
	var over_long := 0
	var over_very_long := 0
	for interval in frame_intervals:
		if interval > LONG_FRAME_USEC:
			over_long += 1
		if interval > VERY_LONG_FRAME_USEC:
			over_very_long += 1
	var summary := {
		"frames": frames,
		"excluded_frames": excluded_frames,
		"fps": 1000.0 / maxf(frame_ms.mean, 0.001),
		"frame_ms": frame_ms,
		"frames_over_16_7_ms": over_long,
		"frames_over_33_3_ms": over_very_long,
		"step_ms": step_usec_total / 1000.0 / maxi(frames, 1),
		"process_ms": process_usec_total / 1000.0 / maxi(frames, 1),
		"render_cpu_ms": render_cpu_total / maxi(frames, 1),
		"render_gpu_ms": render_gpu_total / maxi(frames, 1),
	}
	var report := {
		"language": language,
		"mode": mode,
		"count": count,
		"animations": animations,
		"duration_s": duration_s,
		"warmup_s": warmup_s,
		"probe_iterations": probe_iterations,
		"renderer": RenderingServer.get_current_rendering_method(),
		"driver": RenderingServer.get_current_rendering_driver_name(),
		"video_adapter": RenderingServer.get_video_adapter_name(),
		"window": DisplayServer.window_get_size(),
		"checksum_frame": CHECKSUM_FRAME,
		"checksum": checksum,
		"bounces_at_checksum": bounces_at_checksum,
		"summary": summary,
		"seconds": seconds,
		"frame_end_usec": frame_ends,
		"frame_interval_usec": frame_intervals,
		"collections": collections,
	}
	if not out_directory.is_empty():
		DirAccess.make_dir_recursive_absolute(out_directory)
		var file := FileAccess.open("%s/%s-%s.json" % [out_directory, language, mode], FileAccess.WRITE)
		file.store_string(JSON.stringify(report, "", false, true))
		file.close()
	print("BUNNYMARK language=%s mode=%s animations=%s count=%d fps=%.1f frame_ms=%.3f p50=%.3f p99=%.3f max=%.3f over_16_7=%d step_ms=%.3f process_ms=%.3f gc=%d checksum=%.6f bounces=%d" % [language, mode, animations, count, summary.fps, frame_ms.mean, frame_ms.p50, frame_ms.p99, frame_ms.max, over_long, summary.step_ms, summary.process_ms, collections.size(), checksum, bounces_at_checksum])
	print("[typescript-test] end bunnymark")
	get_tree().quit()
