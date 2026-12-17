extends Node
# One case of the threads runner (test/threads/run.sh) in one mode, in this process:
#   godot --headless --path test res://threads/probe.tscn -- --mode=<mode> --case=<case>
# The exported case runs in the export test/export/check.ts makes: godot --main-pack <pack> res://threads/probe.tscn.
# Modes: cold (no JavaScript before the load), warm (the runtime started and the scripts compiled first), with
# -sub for sub-threads; gd (GDScript's own load_threaded_get: set up at first use); sync (a plain load: no
# placeholder). Prints "[threads] ok|FAIL <check>" lines and "[threads] end passed=<n> failed=<n>".

const DATA := "res://src/threads/threaded-data.ts"
const NEST := "res://src/threads/threaded-nest.ts"
const HOLDER := "res://src/threads/threaded-holder.ts"
const GETTER := "res://src/threads/threaded-getter.ts"
const QUIT_CALLBACK := "res://src/threads/quit-callback.ts"
const NESTED := "res://threads/nested.tscn"
const DYNAMIC := "res://threads/dynamic.tscn"
const EXTERNAL := "res://threads/external.tres"
const SUB := "res://threads/sub.tscn"
const LOOPED := "res://defaults/looped.tres"
const LOOPED_DEFAULT := "res://defaults/looped-default.tres"
const MANY := "res://threads/generated/many-%d.tscn"
const NESTED_SCRIPTED := 11
const UNDECLARED_SCRIPT := "res://src/threads/threaded-undeclared.ts"
const UNDECLARED := "res://threads/undeclared.tres"
const STALE_SCRIPT := "res://src/threads/threaded-stale.ts"
const STALE := "res://threads/stale.tres"
const DERIVED := "res://threads/derived.tres"
const DECLARATIONS := "res://.godot/typescript/declarations.json"
const BLIND_WARNING := "Loaded off the main thread, its objects keep every value set on them"
const ON_DEMAND_WARNING := "was evaluated when Godot first needed it"


# Every error and warning the engine logs, from any thread.
class Collector extends Logger:
	var lines: PackedStringArray = []
	var mutex := Mutex.new()

	func _log_error(_function, _file, _line, code, rationale, _editor_notify, _error_type, _backtraces) -> void:
		mutex.lock()
		lines.append(code + rationale)
		mutex.unlock()

	func matching(text: String) -> PackedStringArray:
		mutex.lock()
		var found: PackedStringArray = []
		for line in lines:
			if text in line:
				found.append(line)
		mutex.unlock()
		return found

var mode := "warm"
var case_name := "nested"
var rounds := 2
var count := 200
var passed := 0
var failed := 0
var getter: Node
var sub_threads := false
var collector := Collector.new()
# Holds loaded resources until leftover WorkerThreadPool sub-tasks drain, so ResourceCache never drops a resource while
# a duplicate _run_load_task spins waiting for it (Godot 4.7.2 core/io/resource_loader.cpp:573).
var kept: Array[Resource] = []


func _ready() -> void:
	for argument in OS.get_cmdline_user_args():
		if not argument.begins_with("--") or not "=" in argument:
			continue
		var pair := argument.substr(2).split("=", true, 1)
		match pair[0]:
			"mode": mode = pair[1]
			"case": case_name = pair[1]
			"rounds": rounds = int(pair[1])
			"count": count = int(pair[1])
	sub_threads = mode.ends_with("-sub")
	OS.add_logger(collector)
	if mode.begins_with("warm"):
		warm_up()
	await run_case()
	drain_sub_thread_loads()
	kept.clear()
	var statistics := thread_statistics()
	check("no runtime asked for off the main thread", statistics.runtime_refused_off_main_thread == 0, str(statistics.runtime_refused_off_main_thread))
	check("no script object constructed off the main thread", statistics.constructed_off_main_thread == 0, str(statistics.constructed_off_main_thread))
	print("[threads] statistics ", JSON.stringify(statistics))
	print("[threads] end passed=%d failed=%d" % [passed, failed])
	if case_name == "quit":
		var quitting := Node.new()
		quitting.set_script(load(QUIT_CALLBACK))
		add_child(quitting)
	get_tree().quit(0 if failed == 0 else 1)


func check(name: String, condition: bool, detail := "") -> void:
	if condition:
		passed += 1
		print("[threads] ok %s" % name)
	else:
		failed += 1
		print("[threads] FAIL %s%s" % [name, "" if detail.is_empty() else " (%s)" % detail])


func expect_error(cause: String) -> void:
	printerr("[expected error] %s: the ERROR that follows is intended" % cause)


func thread_statistics() -> Dictionary:
	return ClassDB.class_call_static("TypeScript", "thread_statistics")


func is_waiting(object: Object) -> bool:
	return ClassDB.class_call_static("TypeScript", "is_waiting_for_set_up", object)


func warm_up() -> void:
	for path in [DATA, NEST, HOLDER]:
		var script: Script = load(path)
		script.can_instantiate()
	var warm := Resource.new()
	warm.set_script(load(DATA))
	warm.call("describe")
	make_getter()


func make_getter() -> void:
	if getter != null:
		return
	getter = Node.new()
	getter.set_script(load(GETTER))
	add_child(getter)


func request(path: String, cache_mode := ResourceLoader.CACHE_MODE_REUSE) -> void:
	var error := ResourceLoader.load_threaded_request(path, "", sub_threads, cache_mode)
	check("load_threaded_request %s" % path, error == OK, error_string(error))


func wait_loaded(path: String) -> void:
	while ResourceLoader.load_threaded_get_status(path) == ResourceLoader.THREAD_LOAD_IN_PROGRESS:
		await get_tree().process_frame
	check("%s loaded" % path, ResourceLoader.load_threaded_get_status(path) == ResourceLoader.THREAD_LOAD_LOADED)


# The result through TypeScript's binding (its walk sets the placeholders up), or GDScript's own in gd mode.
func take(path: String) -> Resource:
	var loaded: Resource
	if mode == "gd":
		loaded = ResourceLoader.load_threaded_get(path)
	else:
		make_getter()
		loaded = getter.call("get_threaded", path)
	if loaded != null:
		kept.append(loaded)
	return loaded


# Occupies every low-priority WorkerThreadPool slot at once so leftover ResourceLoader sub-tasks finish before
# statistics are read or Main::cleanup clears thread_load_tasks (Godot 4.7.2 core/io/resource_loader.cpp:845, 1634).
func drain_sub_thread_loads() -> void:
	if not sub_threads:
		return
	var configured := int(ProjectSettings.get_setting("threading/worker_pool/max_threads", -1))
	var pool_threads := configured if configured >= 0 else OS.get_processor_count()
	if pool_threads <= 0:
		return
	var ratio := float(ProjectSettings.get_setting("threading/worker_pool/low_priority_thread_ratio", 0.3))
	var slots := clampi(int(pool_threads * ratio), 1, maxi(1, pool_threads - 1))
	for _round in 2:
		var mutex := Mutex.new()
		var arrived := [0]
		var release := Semaphore.new()
		var tasks: Array[int] = []
		for _at in slots:
			tasks.append(WorkerThreadPool.add_task(func() -> void:
				var last := false
				mutex.lock()
				arrived[0] += 1
				last = arrived[0] == slots
				mutex.unlock()
				if last:
					for _wake in slots - 1:
						release.post()
				else:
					release.wait(), false))
		for task in tasks:
			WorkerThreadPool.wait_for_task_completion(task)


func load_in_background(path: String, cache_mode := ResourceLoader.CACHE_MODE_REUSE) -> Resource:
	if mode == "sync":
		return ResourceLoader.load(path, "", cache_mode)
	request(path, cache_mode)
	await wait_loaded(path)
	return take(path)


func expect_data(resource: Variant, label: String, value: int) -> void:
	check("%s is a resource" % label, resource is Resource, str(resource))
	if not resource is Resource:
		return
	check("%s: value" % label, resource.get("value") == value, str(resource.get("value")))
	check("%s: label" % label, resource.get("label") == label, str(resource.get("label")))
	check("%s: describe()" % label, resource.call("describe") == "%s:%d" % [label, value], str(resource.call("describe")))
	check("%s: constructed on the main thread" % label, resource.get("made_on_main") == true, str(resource.get("made_on_main")))
	check("%s: set up" % label, not is_waiting(resource))


func expect_nest(resource: Variant, depth: int) -> void:
	check("nest %d is a resource" % depth, resource is Resource, str(resource))
	if resource is Resource:
		check("nest %d: describe()" % depth, resource.call("describe") == "nest:%d" % depth, str(resource.call("describe")))


func run_case() -> void:
	match case_name:
		"nested", "quit": await nested_case(ResourceLoader.CACHE_MODE_REUSE)
		# CACHE_MODE_IGNORE_DEEP: Godot 4.7.2 calls _set_path_cache on a scene's sub-resources only in the deep mode.
		"ignore-cache": await nested_case(ResourceLoader.CACHE_MODE_IGNORE_DEEP)
		"dynamic": await dynamic_case()
		"worker": worker_case()
		"joined": joined_case()
		"early": early_case()
		"many": await many_case()
		"default-cycle": await default_cycle_case()
		"stress": await stress_case()
		"undeclared": await undeclared_case()
		"stale": await stale_case("it is for other source (%s changed)" % STALE_SCRIPT)
		"stale-layer": await stale_case("was written by another build of the extension")
		"agreement": agreement_case()
		"first-compile": first_compile_case()
		"bench": await bench_case()
		"exported": await exported_case()
		_: check("a known case", false, case_name)


func nested_case(cache_mode: int) -> void:
	var before := thread_statistics()
	var scene: PackedScene = await load_in_background(NESTED, cache_mode)
	var after := thread_statistics()
	if mode == "sync":
		check("a plain load makes no placeholder", after.placeholders_made == before.placeholders_made, str(after.placeholders_made))
	elif mode == "gd":
		check("GDScript's load_threaded_get sets nothing up", after.set_up_by_load == before.set_up_by_load)
	else:
		check("the load binding set every placeholder up", after.placeholders_waiting == 0 and after.set_up_by_load - before.set_up_by_load >= NESTED_SCRIPTED, "waiting %d, set up %d" % [after.placeholders_waiting, after.set_up_by_load - before.set_up_by_load])
		check("nothing was set up at first use", after.set_up_on_use == before.set_up_on_use, str(after.set_up_on_use - before.set_up_on_use))
	if cache_mode == ResourceLoader.CACHE_MODE_IGNORE_DEEP:
		check("engine virtuals the scripts lack answered quietly off the main thread", after.missing_methods_off_main_thread > before.missing_methods_off_main_thread)
	var root: Node = scene.instantiate()
	add_child(root)
	var outer: Variant = root.get("data")
	expect_data(outer, "outer", 1)
	# A deep cache-ignoring load makes the scripts afresh too: their classes are others than the holder imports.
	if cache_mode != ResourceLoader.CACHE_MODE_IGNORE_DEEP:
		check("holder's _ready saw the script's own object", root.get("data_was_script_object") == true)
	expect_data(outer.get("inner"), "inner", 2)
	var items: Array = outer.get("items")
	expect_data(items[0], "in_array", 3)
	check("a plain value beside it in the array", items.size() == 2 and items[1] == 5, str(items))
	var table: Dictionary = outer.get("table")
	expect_nest(table.get("key"), 1)
	expect_nest(table.get("key").get("child"), 2)
	check("a non-string key in the dictionary", table.get(3) == "three", str(table))
	expect_data(root.get_meta("list")[0], "in_meta_array", 4)
	expect_data(root.get_meta("map")["k"], "in_meta_dict", 5)
	var plain: Resource = root.get_meta("plain")
	check("a plain resource keeps its name", plain.resource_name == "plain")
	expect_data(plain.get_meta("held"), "in_plain_meta", 6)
	var external: Resource = root.get_meta("external")
	expect_data(external, "external", 7)
	expect_nest(external.get("inner"), 8)
	expect_data(root.get_node("Sub").get("data"), "in_sub", 9)
	var heard := []
	var hear := func(amount: int) -> void: heard.append(amount)
	outer.connect("poked", hear)
	outer.call("poke", 5)
	# A GDScript lambda still connected to a cached resource at exit aborts Godot 4.7.2 as it quits.
	outer.disconnect("poked", hear)
	check("a script signal reaches a GDScript connection", heard == [5], str(heard))
	var names: Array = outer.get_property_list().map(func(property: Dictionary) -> String: return property.name)
	check("the property list holds the declared properties", "value" in names and "label" in names and "inner" in names)
	var statistics := thread_statistics()
	if mode == "gd":
		check("GDScript's load: every placeholder set up at first use", statistics.placeholders_waiting == 0 and statistics.set_up_on_use >= NESTED_SCRIPTED, "waiting %d, on use %d" % [statistics.placeholders_waiting, statistics.set_up_on_use])
	root.queue_free()


func dynamic_case() -> void:
	var scene: PackedScene = await load_in_background(DYNAMIC)
	var root: Node = scene.instantiate()
	var walked: Resource = root.get_meta("walked")
	check("a placeholder in metadata is set up by the walk", not is_waiting(walked))
	var animation: Animation = root.get_meta("animation")
	var keyed: Resource = animation.track_get_key_value(0, 0)
	check("a placeholder only in an Animation key waits for its first use", is_waiting(keyed))
	var before := thread_statistics()
	check("its first use sets it up, with its values", keyed.call("describe") == "keyed:12", str(keyed.call("describe")))
	check("counted as set up on use", thread_statistics().set_up_on_use == before.set_up_on_use + 1)
	expect_data(walked, "walked", 11)
	expect_data(keyed, "keyed", 12)
	root.free()


func make_on_worker(script: Script) -> Resource:
	var made := Resource.new()
	made.set_script(script)
	made.set("value", 7)
	made.set("label", "worker")
	return made


# GDScript ends the function at the refused call's error, so the call has a thread of its own.
func call_on_worker(made: Resource) -> void:
	made.call("describe")


func set_on_worker(made: Resource) -> void:
	made.set("value", 9)


func free_on_worker(script: Script) -> void:
	for at in 50:
		var made := Resource.new()
		made.set_script(script)
		made.set("value", at)


func worker_case() -> void:
	var script: Script = load(DATA)
	var before := thread_statistics()
	var thread := Thread.new()
	thread.start(make_on_worker.bind(script))
	var made: Resource = thread.wait_to_finish()
	check("a worker thread's object is a placeholder", is_waiting(made))
	expect_error("describe() called on a worker thread")
	thread = Thread.new()
	thread.start(call_on_worker.bind(made))
	thread.wait_to_finish()
	var after := thread_statistics()
	check("its call from the worker was refused, counted", after.calls_refused_off_main_thread == before.calls_refused_off_main_thread + 1, str(after.calls_refused_off_main_thread - before.calls_refused_off_main_thread))
	check("a read before set-up gives the recorded value", made.get("value") == 7 and is_waiting(made))
	check("a read before set-up gives the declared default", made.get("items") == [] and is_waiting(made), str(made.get("items")))
	check("a call sets it up, with the recorded values", made.call("describe") == "worker:7" and not is_waiting(made))
	thread = Thread.new()
	thread.start(set_on_worker.bind(made))
	thread.wait_to_finish()
	check("a set from a worker after set-up is recorded", thread_statistics().late_sets == after.late_sets + 1)
	check("and applied before the main thread's next read", made.get("value") == 9, str(made.get("value")))
	var waiting_before: int = thread_statistics().placeholders_waiting
	thread = Thread.new()
	thread.start(free_on_worker.bind(script))
	thread.wait_to_finish()
	check("placeholders freed on a worker leave the waiting count", thread_statistics().placeholders_waiting == waiting_before)


func joined_case() -> void:
	request(NESTED)
	make_getter()
	var scene: PackedScene = getter.call("load_now", NESTED, ResourceLoader.CACHE_MODE_REUSE)
	if scene != null:
		kept.append(scene)
	var threaded := ResourceLoader.load_threaded_get(NESTED)
	if threaded != null:
		kept.append(threaded)
	drain_sub_thread_loads()
	var statistics := thread_statistics()
	# The main thread's load may also take the path over before the loader thread starts it, making no placeholder. On
	# a busy machine the race can also make a duplicate placeholder freed before set-up: every placeholder ends set up
	# by the walk or freed, none waits, none is set up at first use.
	check("load of a path loading in the background waits for it and walks it", statistics.placeholders_waiting == 0 and statistics.set_up_on_use == 0 and statistics.set_up_failed == 0 and statistics.set_up_by_load + statistics.freed_before_set_up == statistics.placeholders_made, "made %d, waiting %d, by load %d, freed before set-up %d, on use %d, failed %d" % [statistics.placeholders_made, statistics.placeholders_waiting, statistics.set_up_by_load, statistics.freed_before_set_up, statistics.set_up_on_use, statistics.set_up_failed])
	check("joined: the scene", scene is PackedScene)


func early_case() -> void:
	request(EXTERNAL)
	while ResourceLoader.load_threaded_get_status(EXTERNAL) == ResourceLoader.THREAD_LOAD_IN_PROGRESS:
		OS.delay_msec(2)
	var external: Resource = ResourceLoader.load_threaded_get(EXTERNAL)
	check("read before a frame: the recorded value", external.get("value") == 7 and is_waiting(external))
	check("read before a frame: the declared default", external.get("items") == [] and is_waiting(external), str(external.get("items")))
	check("a call sets it up", external.call("describe") == "external:7" and not is_waiting(external))


func many_case() -> void:
	var scene: PackedScene = await load_in_background(MANY % count)
	var statistics := thread_statistics()
	if mode != "gd" and mode != "sync":
		check("%d placeholders, all set up by the walk" % count, statistics.placeholders_waiting == 0 and statistics.set_up_by_load >= count and statistics.set_up_on_use == 0, "waiting %d, by load %d, on use %d" % [statistics.placeholders_waiting, statistics.set_up_by_load, statistics.set_up_on_use])
	var root: Node = scene.instantiate()
	var items: Array = root.get_meta("items")
	var right := 0
	for at in items.size():
		if items[at].get("value") == at and items[at].get("label") == "m%d" % at and items[at].get("made_on_main") == true:
			right += 1
	check("%d/%d values" % [right, count], right == count)
	root.free()


func default_cycle_case() -> void:
	var looped: Resource = await load_in_background(LOOPED)
	check("the looped resource loaded", looped is Resource)
	var next: Variant = looped.get("next")
	check("its default is the loaded default resource", next is Resource and next.resource_path == LOOPED_DEFAULT, str(next))


func stress_worker(script: Script, made: Array) -> void:
	for at in 200:
		var resource := Resource.new()
		resource.set_script(script)
		resource.set("value", at)
		resource.set("label", "s%d" % at)
		if resource.get("value") != at:
			made.append(at)


func set_many_on_worker(made: Resource) -> void:
	for at in 2000:
		made.set("value", at)


func stress_case() -> void:
	var script: Script = load(DATA)
	var live := Resource.new()
	live.set_script(script)
	for round in rounds:
		var paths := [NESTED, DYNAMIC, EXTERNAL, SUB, LOOPED, MANY % count]
		for path in paths:
			ResourceLoader.load_threaded_request(path, "", sub_threads, ResourceLoader.CACHE_MODE_IGNORE)
		var wrong: Array[Array] = []
		var threads: Array[Thread] = []
		for at in 4:
			wrong.append([])
			var thread := Thread.new()
			thread.start(stress_worker.bind(script, wrong[at]))
			threads.append(thread)
		var calls := 0
		while paths.any(func(path: String) -> bool: return ResourceLoader.load_threaded_get_status(path) == ResourceLoader.THREAD_LOAD_IN_PROGRESS):
			live.set("value", calls)
			if live.get("value") != calls or live.call("describe") != "unset:%d" % calls:
				check("round %d: the main thread's object" % round, false, str(calls))
			calls += 1
			await get_tree().process_frame
		for thread in threads:
			thread.wait_to_finish()
		check("round %d: every value a worker set read back" % round, wrong.all(func(found: Array) -> bool: return found.is_empty()))
		# One object a worker made: set up on the main thread, then set by a worker while the main thread reads it, so
		# the worker's late sets and the main thread's set-up meet on the same placeholder state.
		var thread := Thread.new()
		thread.start(make_on_worker.bind(script))
		var shared: Resource = thread.wait_to_finish()
		shared.call("describe")
		thread = Thread.new()
		thread.start(set_many_on_worker.bind(shared))
		for at in 2000:
			shared.get("value")
		thread.wait_to_finish()
		check("round %d: the last value a worker set on a set-up object" % round, shared.get("value") == 1999, str(shared.get("value")))
		for path in paths:
			check("round %d: %s loaded" % [round, path], take(path) != null)
	var statistics := thread_statistics()
	check("the counters agree", statistics.placeholders_made == statistics.placeholders_waiting + statistics.set_up_by_load + statistics.set_up_on_use + statistics.freed_before_set_up + statistics.set_up_failed, JSON.stringify(statistics))


func call_describe(made: Resource) -> void:
	made.call("describe")


func call_engine_virtual(made: Resource) -> void:
	made.call("_set_path_cache", "res://nowhere.tres")


func make_blind(script: Script) -> Resource:
	var made := Resource.new()
	made.set_script(script)
	made.set("value", 8)
	return made


func undeclared_case() -> void:
	var script: Script = load(UNDECLARED_SCRIPT)
	var before := thread_statistics()
	var thread := Thread.new()
	thread.start(make_blind.bind(script))
	var made: Resource = thread.wait_to_finish()
	expect_error("describe() called on a worker thread, on a script with no declarations entry")
	thread = Thread.new()
	thread.start(call_describe.bind(made))
	thread.wait_to_finish()
	thread = Thread.new()
	thread.start(call_engine_virtual.bind(made))
	thread.wait_to_finish()
	var after := thread_statistics()
	check("blind: a real method called from a worker is refused with an error", after.calls_refused_off_main_thread == before.calls_refused_off_main_thread + 1)
	check("blind: an engine virtual is answered quietly", after.missing_methods_off_main_thread == before.missing_methods_off_main_thread + 1)
	var loaded: Resource = await load_in_background(UNDECLARED)
	check("blind: the value set by the scene is kept", loaded.get("value") == 3, str(loaded.get("value")))
	check("blind: resource_name reaches the object", loaded.resource_name == "kept name", loaded.resource_name)
	check("blind: metadata reaches the object", loaded.get_meta("note", "") == "kept")
	check("blind: its methods run once set up", loaded.call("describe") == "undeclared:3")
	check("blind: the worker's object kept its value", made.call("describe") == "undeclared:8")
	var warnings := collector.matching(BLIND_WARNING)
	check("blind: one warning, naming the reason", warnings.size() == 1 and "has no entry in" in warnings[0] and UNDECLARED_SCRIPT in warnings[0], str(warnings))
	var unknown := collector.matching("'unknown_name' was set while loading off the main thread, but the script has no such property")
	check("blind: a name the script doesn't declare is reported at set-up", unknown.size() == 1, str(unknown))


func stale_case(reason: String) -> void:
	var loaded: Resource = await load_in_background(STALE)
	check("stale: the value set by the scene is kept", loaded.get("value") == 4, str(loaded.get("value")))
	check("stale: its methods run once set up", loaded.call("describe") == "stale:4")
	var warnings := collector.matching(BLIND_WARNING)
	check("stale: one warning, naming the reason", warnings.size() == 1 and reason in warnings[0] and STALE_SCRIPT in warnings[0], str(warnings))


# What Godot asks a script, as text: Objects (resource defaults) by their path, NaN as text.
func answers(script: Script) -> Dictionary:
	var defaults := {}
	for property in script.get_script_property_list():
		var value: Variant = script.get_property_default_value(property.name)
		defaults[property.name] = value.resource_path if value is Resource else var_to_str(value)
	return {
		"properties": var_to_str(script.get_script_property_list()),
		"defaults": var_to_str(defaults),
		"signals": var_to_str(script.get_script_signal_list()),
		"methods": var_to_str(script.get_script_method_list()),
		"rpc": var_to_str(script.get_rpc_config()),
		"tool": script.is_tool(),
		"abstract": script.is_abstract(),
		"base": script.get_instance_base_type(),
	}


func answers_off_main_thread(path: String) -> Dictionary:
	var script: Script = ResourceLoader.load(path, "", ResourceLoader.CACHE_MODE_IGNORE)
	return answers(script) if script != null else {}


# Before anything compiles: each script's answers from the file, asked on a worker, against its answers once
# compiled on the main thread.
func agreement_case() -> void:
	var file: Dictionary = JSON.parse_string(FileAccess.get_file_as_string(DECLARATIONS))
	var paths: Array = file.scripts.keys()
	paths.sort()
	var off_main := {}
	var task := WorkerThreadPool.add_task(func() -> void:
		for path in paths:
			off_main[path] = answers_off_main_thread(path))
	WorkerThreadPool.wait_for_task_completion(task)
	check("agreement: no script answered blind", collector.matching(BLIND_WARNING).is_empty(), str(collector.matching(BLIND_WARNING)))
	for path in paths:
		var script: Script = load(path)
		var on_main := answers(script)
		var differing := []
		for key in on_main:
			if off_main[path].get(key) != on_main[key]:
				differing.append("%s: %s / %s" % [key, off_main[path].get(key), on_main[key]])
		check("agreement: %s" % path, differing.is_empty(), "; ".join(differing))


func first_compile_case() -> void:
	var script: Script = ResourceLoader.load(DATA)
	check("first: the script loads and compiles", script.can_instantiate())
	var made := Resource.new()
	made.set_script(script)
	check("first: evaluate_at_start evaluated the module, once", made.call("module_evaluations") == 1, str(made.call("module_evaluations")))
	check("first: no module was evaluated on demand", collector.matching(ON_DEMAND_WARNING).is_empty(), str(collector.matching(ON_DEMAND_WARNING)))


# For bench.sh: the walk with set-ups, the walk again over the same objects set up already (a placeholder of a
# worker's, which the walk can't reach, keeps the count above zero so the walk runs), and the declarations file's
# read. Microseconds, one line.
func bench_case() -> void:
	var thread := Thread.new()
	thread.start(make_on_worker.bind(load(DATA)))
	var unreachable: Resource = thread.wait_to_finish()
	var path := MANY % count
	var before := thread_statistics()
	var scene: PackedScene = await load_in_background(path)
	var walked := thread_statistics()
	make_getter()
	getter.call("load_now", path, ResourceLoader.CACHE_MODE_REUSE)
	var again := thread_statistics()
	check("bench: every placeholder set up by the walk", walked.set_up_by_load - before.set_up_by_load == count and is_waiting(unreachable))
	print("[threads] bench count=%d walk_usec=%d set_up_usec=%d walk_again_usec=%d walk_again_objects=%d declarations_scripts=%d declarations_read_usec=%d declarations_bytes=%d" % [
		count, walked.walk_usec - before.walk_usec, walked.set_up_usec - before.set_up_usec, again.walk_usec - walked.walk_usec,
		again.walk_objects - walked.walk_objects, again.declarations_scripts, again.declarations_read_usec, again.declarations_bytes])
	scene = null


# Runs in the export test/export/check.ts makes. Every .ts in that export holds the JavaScript the export stripped its
# types to. The shipped declarations file, marked stripped_at_export, answers every script a background load meets,
# including DERIVED's script, which extends another script's class. The fingerprint files
# (res://.godot/typescript/fingerprints/) list each module under typescript/modules/evaluate_at_start's folders, so no
# module the probe loads is evaluated on demand.
func exported_case() -> void:
	await nested_case(ResourceLoader.CACHE_MODE_REUSE)
	var derived: Resource = await load_in_background(DERIVED)
	expect_data(derived, "derived", 13)
	var statistics := thread_statistics()
	check("the declarations file was usable", statistics.declarations_error == "" and statistics.declarations_scripts > 0, "%s (%d scripts)" % [statistics.declarations_error, statistics.declarations_scripts])
	for warning in [BLIND_WARNING, ON_DEMAND_WARNING, "no module manifest"]:
		var found := collector.matching(warning)
		check("no warning: %s" % warning, found.is_empty(), " | ".join(found))
	check("the .ts prelude ran", Engine.get_meta("typescript_prelude_ran", false) == true)
