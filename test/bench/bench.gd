extends Node

const N := 200000
const COUNT := 10000
const FRAMES := 30
const PACKED_RUNS := 2000
const ITERATION_SCALE := {"pure_loop_x10": 10.0, "packed_int64_round_trip": float(PACKED_RUNS) / N}


func _ready() -> void:
	# The engine behind the scripts: V8 natively, the browser's own on the web (test/web/run.sh --bench).
	var label := "TypeScript (browser)" if OS.has_feature("web") else "TypeScript (V8)"
	# `-- edit` runs only the edit() timings; `-- mixed=none` or `-- mixed=edits` only the check that edit() costs other
	# code nothing, each in a process of its own.
	var arguments := OS.get_cmdline_user_args()
	var mixed := ""
	for argument in arguments:
		if argument.begins_with("mixed="):
			mixed = argument.trim_prefix("mixed=")
	if mixed != "" or "edit" in arguments:
		var bench := Node.new()
		bench.set_script(load("res://src/bench/operations.ts"))
		add_child(bench)
		if mixed != "":
			var times: Dictionary = bench.mixedObjects(mixed == "edits")
			print("%s  by hand, %s: update_four %.1f ns, property_get_vector2 %.1f ns" % [label, "the timed objects edited once" if mixed == "edits" else "nothing edited", times.update_four, times.property_get_vector2])
		else:
			_report_edits(label, bench)
		print("[typescript-test] end bench")
		get_tree().quit()
		return
	var node := Node2D.new()
	add_child(node)
	var gd := Node2D.new()
	gd.set_script(load("res://bench/operations_gd.gd"))
	add_child(gd)
	gd.run(1000)
	_report("GDScript", _with_named_calls(_with_packed_round_trip(gd.run(N), gd), gd.namedCalls(N)), _engine_calls_script(gd), _engine_dispatches_process(gd))
	var bulk_gd := Node2D.new()
	bulk_gd.set_script(load("res://bench/multimesh_gd.gd"))
	add_child(bulk_gd)
	_report_frame("GDScript", bulk_gd.run(0))
	var js := Node.new()
	var first_use_started := Time.get_ticks_usec()
	js.set_script(load("res://src/bench/operations.ts"))
	print("%s  first use (starting the engine, the godot module, one script): %.1f ms" % [label, (Time.get_ticks_usec() - first_use_started) / 1000.0])
	var bunny := Node2D.new()
	var second_script_started := Time.get_ticks_usec()
	bunny.set_script(load("res://src/bunny.ts"))
	print("%s  each script after that: %.2f ms" % [label, (Time.get_ticks_usec() - second_script_started) / 1000.0])
	bunny.free()
	add_child(js)
	for warm in 3:
		js.run(node, 20000)
	js.packedInt64RoundTrip(PACKED_RUNS / 10)
	js.namedCalls(node, 20000)
	_report(label, _with_named_calls(_with_packed_round_trip(js.run(node, N), js), js.namedCalls(node, N)), _engine_calls_script(js), _engine_dispatches_process(js))
	var mesh := MultiMesh.new()
	js.multimesh(mesh, COUNT, 3)
	_report_frame(label, js.multimesh(mesh, COUNT, FRAMES))
	_report_edits(label, js)
	# A web build has no threads, so nothing is made off the main thread there.
	if not OS.has_feature("web"):
		_report_placeholder_lock()
	print("[typescript-test] end bench")
	get_tree().quit()


func _report_edits(label: String, target: Node) -> void:
	print("%s  edit() against the same change by hand, in alternating rounds:" % label)
	var pairs: Dictionary = target.editPairs()
	for key in pairs:
		var times: Array = pairs[key]
		print("  %s by hand %.1f ns, edit() %.1f ns, difference %+.2f ns" % [key.rpad(24), times[0], times[1], times[2]])
	var compiles: Dictionary = target.editCompiles()
	for key in compiles:
		print("  %s first edit, with its compile: %d µs" % [key.rpad(24), compiles[key]])


func _with_packed_round_trip(timings: Dictionary, target: Node) -> Dictionary:
	timings.packed_int64_round_trip = target.packedInt64RoundTrip(PACKED_RUNS)
	return timings


func _with_named_calls(timings: Dictionary, named: Dictionary) -> Dictionary:
	timings.merge(named)
	return timings


func _engine_calls_script(target: Node) -> int:
	var started := Time.get_ticks_usec()
	var x := 0
	for i in N:
		x = target.bump(x)
	return Time.get_ticks_usec() - started


func _engine_dispatches_process(target: Node) -> int:
	var started := Time.get_ticks_usec()
	for i in N:
		target.notification(NOTIFICATION_PROCESS)
	return Time.get_ticks_usec() - started


func _report(label: String, timings: Dictionary, engine_calls_script: int, engine_dispatches_process: int) -> void:
	print(label)
	for key in timings:
		if key == "never":
			continue
		var per: float = float(timings[key]) / (N * float(ITERATION_SCALE.get(key, 1.0))) * 1000.0
		print("  %s %.1f ns" % [key.rpad(32), per])
	print("  %s %.1f ns" % ["engine_calls_script".rpad(32), float(engine_calls_script) / N * 1000.0])
	print("  %s %.1f ns" % ["engine_dispatches_process".rpad(32), float(engine_dispatches_process) / N * 1000.0])


func _report_frame(label: String, timings: Dictionary) -> void:
	print("%s  10k instances: per-instance calls %.2f ms/frame, one bulk write %.3f ms/frame" % [label, timings.per_instance_calls / 1000.0, timings.one_bulk_write / 1000.0])


func _made_on_worker(script: Script) -> Resource:
	var made := Resource.new()
	made.set_script(script)
	return made


# get, set and call from GDScript on a script object made on the main thread, and on one made on a worker (a
# placeholder) and then set up: the second reads one atomic more on each (the lock's fast path).
func _report_placeholder_lock() -> void:
	var script: Script = load("res://src/threads/threaded-data.ts")
	var on_main := Resource.new()
	on_main.set_script(script)
	var thread := Thread.new()
	thread.start(_made_on_worker.bind(script))
	var former: Resource = thread.wait_to_finish()
	former.call("describe")
	for pair in [["made on the main thread", on_main], ["made on a worker, set up", former]]:
		var target: Resource = pair[1]
		var started := Time.get_ticks_usec()
		var x = 0
		for i in N:
			x = target.get("value")
		var got := Time.get_ticks_usec() - started
		started = Time.get_ticks_usec()
		for i in N:
			target.set("value", i)
		var set_usec := Time.get_ticks_usec() - started
		started = Time.get_ticks_usec()
		for i in N:
			target.call("describe")
		var called := Time.get_ticks_usec() - started
		print("TypeScript (V8)  script object %s: get %.1f ns, set %.1f ns, call %.1f ns" % [pair[0], got * 1000.0 / N, set_usec * 1000.0 / N, called * 1000.0 / N])
