@tool
extends EditorPlugin
# The TypeScript language in Godot's editor: how the file system types .ts, .d.ts, .worker.ts, .js, tsconfig.json and
# a .ts typescript/modules/exclude leaves out, what the attach-script dialog creates and refuses, that a changed
# typescript/imports or exclude takes effect without a restart, that a move in the FileSystem dock rewrites imports,
# that saving a script keeps its text, and that an include leaving out an enabled plugin's .ts is warned about. Does
# nothing unless the editor was started with the user argument --editor-check (test/run.sh); then it runs once the
# first scan has ended, prints "[editor-check] ok|FAIL <name>" lines and an end line, opens LATE_USER_SCENE, and quits,
# with status 0 only when nothing failed. The late user's "[ts-plugin]" lines, printed as the editor quits, are
# checked by test/export/run-logs-command.ts check-ts-plugin.

const FOLDER := "res://addons/editor_check"
const IMPORTS_MAPPED_NAME := [FOLDER + "/imports-mapped-name.ts", FOLDER + "/imports-unmapped-name.ts"]
const CREATED := [FOLDER + "/created-node.ts", FOLDER + "/derived-node.ts", FOLDER + "/derived-from-gdscript.ts"] + IMPORTS_MAPPED_NAME
const CREATED_NODE := "import { Node } from 'godot';\n\nexport default class CreatedNode extends Node {\n\toverride _ready(): void {}\n\n\toverride _process(delta: number): void {}\n}\n"
const DERIVED_NODE_START := "import CheckBase from 'res://addons/editor_check/check-base.ts';\n\nexport default class DerivedNode extends CheckBase {"
const DERIVED_FROM_GDSCRIPT_START := "import { Node2D } from 'godot';\n\nexport default class DerivedFromGdscript extends Node2D {"
const D_TS_MESSAGE := "A .d.ts file declares types; a script needs another name."
const WORKER_MESSAGE := "A .worker.ts file is a worker's module, started with new Worker(); a script needs another name."
const WORKER_MODULE := "res://src/workers/probe.worker.ts"
const STRAY_JAVASCRIPT := "res://src/stray/not-a-script.js"
const IMPORTS_SETTING := "typescript/imports"
const MAPPED_NAME := "#editor-check/check-base"
const EXCLUDE_SETTING := "typescript/modules/exclude"
# Left out by the test project's typescript/modules/exclude ("**/*.test.ts").
const EXCLUDED := "res://src/excluded/node-only.test.ts"
const EXCLUDED_MESSAGE := "is not a script: typescript/modules/exclude leaves it out (\"**/*.test.ts\")"
const EXCLUDED_WHILE_CHECKING := FOLDER + "/excluded-while-checking.ts"
const INCLUDE_SETTING := "typescript/modules/include"
const TS_PLUGIN_FOLDER := "res://addons/ts_plugin/"
const LATE_USER_SCENE := TS_PLUGIN_FOLDER + "exit-late-user.tscn"
# A move's modules, written for the check and removed after it. MOVES maps each moved file's old path to its new one,
# MOVE_MODULES holds each module's text before the move, and MOVED_TEXTS what the move makes of those it rewrites.
const MOVED_FOLDER := FOLDER + "/moved"
const MOVE_TARGET := FOLDER + "/move-target.ts"
const MOVE_BY_PATH := FOLDER + "/move-by-path.ts"
const MOVE_NAMED := FOLDER + "/move-named.ts"
const MOVES := {
	MOVE_TARGET: MOVED_FOLDER + "/move-target.ts",
	MOVE_BY_PATH: FOLDER + "/move-by-path-renamed.ts",
	MOVE_NAMED: MOVED_FOLDER + "/move-named.ts",
}
const MOVE_NAME := "#editor-check/move-named"
const MOVE_IMPORTER := FOLDER + "/move-importer.ts"
const MOVE_IMPORTER_TEXT := "import { Node } from 'godot';\nimport { moved } from './move-target.ts';\nimport type { Moved } from \"./move-target.ts\";\n" + \
		"import { byPath } from 'res://addons/editor_check/move-by-path.ts';\nimport { named } from '#editor-check/move-named';\n\n" + \
		"export default class MoveImporter extends Node {\n\treadonly total: Moved = moved + byPath + named;\n}\n"
const MOVE_MODULES := {
	MOVE_TARGET: "import { sibling } from './move-sibling.ts';\n\nexport type Moved = number;\nexport const moved: Moved = sibling;\n",
	MOVE_BY_PATH: "export const byPath = 2;\n",
	MOVE_NAMED: "export const named = 3;\n",
	FOLDER + "/move-sibling.ts": "export const sibling = 1;\n",
	# Left out by the test project's typescript/modules/exclude ("**/*.test.ts").
	FOLDER + "/move-importer.test.ts": "import { moved } from './move-target.ts';\n",
	FOLDER + "/move-types.d.ts": "import type { Moved } from './move-target.ts';\n\nexport type Again = Moved;\n",
	# Godot's cache lists this one with no dependencies: the check writes its imports later.
	MOVE_IMPORTER: "export {};\n",
}
const MOVED_TEXTS := {
	MOVE_IMPORTER: "import { Node } from 'godot';\nimport { moved } from './moved/move-target.ts';\nimport type { Moved } from \"./moved/move-target.ts\";\n" + \
		"import { byPath } from 'res://addons/editor_check/move-by-path-renamed.ts';\nimport { named } from '#editor-check/move-named';\n\n" + \
		"export default class MoveImporter extends Node {\n\treadonly total: Moved = moved + byPath + named;\n}\n",
	MOVED_FOLDER + "/move-target.ts": "import { sibling } from '../move-sibling.ts';\n\nexport type Moved = number;\nexport const moved: Moved = sibling;\n",
	FOLDER + "/move-importer.test.ts": "import { moved } from './moved/move-target.ts';\n",
	FOLDER + "/move-types.d.ts": "import type { Moved } from './moved/move-target.ts';\n\nexport type Again = Moved;\n",
}
# FileSystem dock moves (_check_dock_move) in a temporary folder: moving a folder deeper, moving a worker module
# together with its import.meta.resolve caller, and moving a module alongside a file it imports.
# DOCK_MOVE_MODULES holds each module's text before the moves, DOCK_MOVED_TEXTS each module's text after them.
const DOCK_MOVE_FOLDER := FOLDER + "/dock-move"
const DOCK_MOVE_MODULES := {
	DOCK_MOVE_FOLDER + "/shared.ts": "export const shared = 1;\n",
	DOCK_MOVE_FOLDER + "/a/sub/leaf.ts": "export const leaf = 1;\n",
	DOCK_MOVE_FOLDER + "/a/sub/m.ts": "import { shared } from '../../shared.ts';\nimport { leaf } from './leaf.ts';\n\nexport const m = shared + leaf;\n",
	DOCK_MOVE_FOLDER + "/a/sub/n.ts": "import { m } from './m.ts';\n\nexport const n = m;\n",
	DOCK_MOVE_FOLDER + "/a/sub/w.worker.ts": "import { shared } from '../../shared.ts';\n\npostMessage(shared);\n",
	DOCK_MOVE_FOLDER + "/user.ts": "import { n } from './a/sub/n.ts';\n\nexport const user = n;\nexport const worker = import.meta.resolve('./a/sub/w.worker.ts');\n",
	DOCK_MOVE_FOLDER + "/p/imp.ts": "import { a } from '../w/n.ts';\nimport { b } from '../q/w/n.ts';\n\nexport const imp = a + b;\n",
	DOCK_MOVE_FOLDER + "/w/n.ts": "export const a = 1;\n",
	DOCK_MOVE_FOLDER + "/q/w/n.ts": "export const b = 2;\n",
}
const DOCK_MOVE_TARGETS := [DOCK_MOVE_FOLDER + "/deeper/x", DOCK_MOVE_FOLDER + "/q/r"]
const DOCK_MOVED_TEXTS := {
	DOCK_MOVE_FOLDER + "/shared.ts": "export const shared = 1;\n",
	DOCK_MOVE_FOLDER + "/deeper/x/sub/leaf.ts": "export const leaf = 1;\n",
	DOCK_MOVE_FOLDER + "/deeper/x/sub/m.ts": "import { shared } from '../../../shared.ts';\nimport { leaf } from './leaf.ts';\n\nexport const m = shared + leaf;\n",
	DOCK_MOVE_FOLDER + "/deeper/x/sub/n.ts": "import { m } from './m.ts';\n\nexport const n = m;\n",
	DOCK_MOVE_FOLDER + "/deeper/x/sub/w.worker.ts": "import { shared } from '../../../shared.ts';\n\npostMessage(shared);\n",
	DOCK_MOVE_FOLDER + "/user.ts": "import { n } from './deeper/x/sub/n.ts';\n\nexport const user = n;\nexport const worker = import.meta.resolve('./deeper/x/sub/w.worker.ts');\n",
	DOCK_MOVE_FOLDER + "/q/r/imp.ts": "import { a } from './n.ts';\nimport { b } from '../w/n.ts';\n\nexport const imp = a + b;\n",
	DOCK_MOVE_FOLDER + "/q/r/n.ts": "export const a = 1;\n",
	DOCK_MOVE_FOLDER + "/q/w/n.ts": "export const b = 2;\n",
}
const FILE_MENU_MOVE := 9 # FileSystemDock::FileMenu, editor/docks/filesystem_dock.h
# The dialog writes these editor-wide settings; they are put back afterwards.
const KEPT_SETTINGS := ["_script_setup_use_script_templates", "_script_setup_templates_dictionary"]
# A check that never ends (sources_changed not sent, a dialog that never opens) fails instead of hanging the run.
const TIMEOUT_S := 120.0

var passed := 0
var failed := 0
var kept_settings := {}
var kept_imports = null
var kept_exclude = null
# The test project sets no include: null, which set_setting takes as erasing the setting.
var kept_include = null
var include_narrowed := false
var kept_project_file = null


# The errors and warnings the engine logs while it is added.
class Log extends Logger:
	var lines := PackedStringArray()

	func _log_error(_function, _file, _line, code, rationale, _editor_notify, _error_type, _backtraces):
		lines.append(code + rationale)


func _enter_tree() -> void:
	if "--editor-check" not in OS.get_cmdline_user_args():
		return
	EditorInterface.get_resource_filesystem().sources_changed.connect(_run, CONNECT_ONE_SHOT)
	get_tree().create_timer(TIMEOUT_S).timeout.connect(_time_out)


func _time_out() -> void:
	_restore_settings()
	_restore_imports()
	_restore_exclude()
	_restore_include()
	_remove_created()
	_remove_moved()
	_remove_folder(DOCK_MOVE_FOLDER)
	print("[editor-check] FAIL the check did not end within %d s" % TIMEOUT_S)
	print("[editor-check] end passed=%d failed=%d" % [passed, failed + 1])
	get_tree().quit(1)


func _check(name: String, condition: bool, detail: String = "") -> void:
	if condition:
		passed += 1
		print("[editor-check] ok ", name)
	else:
		failed += 1
		print("[editor-check] FAIL ", name, (" (" + detail + ")") if detail else "")


func _remove_created() -> void:
	for path in CREATED:
		for file in [path, path + ".uid"]:
			if FileAccess.file_exists(file):
				DirAccess.remove_absolute(file)


func _run(_exist: bool) -> void:
	_remove_created()
	_check_file_system()
	await _check_imports_followed()
	await _check_exclude_followed()
	await _check_move()
	await _check_dock_move()
	var settings := EditorInterface.get_editor_settings()
	for setting in KEPT_SETTINGS:
		var value = settings.get_setting(setting)
		# A copy: the dialog changes the settings' Dictionary in place.
		kept_settings[setting] = value.duplicate(true) if value is Dictionary else value
	await _check_dialog()
	_restore_settings()
	_remove_created()
	_check_saving()
	await _check_plugin_left_out()
	await _open_late_user()
	print("[editor-check] end passed=%d failed=%d" % [passed, failed])
	get_tree().quit(0 if failed == 0 else 1)


func _restore_settings() -> void:
	if kept_settings.is_empty():
		return
	var settings := EditorInterface.get_editor_settings()
	for setting in KEPT_SETTINGS:
		settings.set_setting(setting, kept_settings[setting])
	# The dialog's OK saved them; the editor does not save its settings again when it quits.
	ResourceSaver.save(settings)
	kept_settings = {}


func _check_file_system() -> void:
	var file_system := EditorInterface.get_resource_filesystem()
	_check("a .ts is a TypeScript script", file_system.get_file_type("res://src/bunny.ts") == "TypeScript", file_system.get_file_type("res://src/bunny.ts"))
	_check("a .ts has a .uid", FileAccess.file_exists("res://src/bunny.ts.uid"))
	_check("a .d.ts has no type", file_system.get_file_type("res://src/type-only.d.ts") == "", file_system.get_file_type("res://src/type-only.d.ts"))
	_check("a .d.ts has no .uid", not FileAccess.file_exists("res://src/type-only.d.ts.uid"))
	print("[expected error] loading a .d.ts: the ERROR that follows is intended")
	_check("a .d.ts does not load", not ResourceLoader.exists("res://src/type-only.d.ts") and load("res://src/type-only.d.ts") == null)
	_check("tsconfig.json is JSON", file_system.get_file_type("res://tsconfig.json") == "JSON", file_system.get_file_type("res://tsconfig.json"))
	_check("a .js is not a script", file_system.get_file_type(STRAY_JAVASCRIPT) == "", file_system.get_file_type(STRAY_JAVASCRIPT))
	_check("a .js has no .uid", not FileAccess.file_exists(STRAY_JAVASCRIPT + ".uid"))
	_check("a .worker.ts has no type", file_system.get_file_type(WORKER_MODULE) == "", file_system.get_file_type(WORKER_MODULE))
	_check("a .worker.ts has no .uid", not FileAccess.file_exists(WORKER_MODULE + ".uid"))
	_check("a .worker.ts does not load as a script", not ResourceLoader.exists(WORKER_MODULE))
	_check("a .ts typescript/modules/exclude leaves out has no type", file_system.get_file_type(EXCLUDED) == "", file_system.get_file_type(EXCLUDED))
	_check("it has no .uid", not FileAccess.file_exists(EXCLUDED + ".uid"))
	_check("it does not load", not ResourceLoader.exists(EXCLUDED))


func _restore_imports() -> void:
	if kept_imports != null:
		ProjectSettings.set_setting(IMPORTS_SETTING, kept_imports)
		kept_imports = null


# Whether a module importing MAPPED_NAME, written at `path`, compiles. Its class extends CheckBase, a Node: a script
# whose compile failed has no base type, and in the editor can_instantiate is false for every script not marked tool.
func _compiles_importing_mapped_name(path: String) -> bool:
	var file := FileAccess.open(path, FileAccess.WRITE)
	file.store_string("import CheckBase from '%s';\n\nexport default class ImportsMappedName extends CheckBase {}\n" % MAPPED_NAME)
	file.close()
	var script: Script = load(path)
	return script != null and script.get_instance_base_type() == &"Node"


# settings_changed comes a frame after set_setting; the editor then reads typescript/imports again.
func _check_imports_followed() -> void:
	kept_imports = ProjectSettings.get_setting(IMPORTS_SETTING, {})
	var imports: Dictionary = kept_imports.duplicate()
	imports[MAPPED_NAME] = FOLDER + "/check-base.ts"
	ProjectSettings.set_setting(IMPORTS_SETTING, imports)
	await _frames(2)
	_check("a name added to typescript/imports resolves without a restart", _compiles_importing_mapped_name(IMPORTS_MAPPED_NAME[0]))
	var kept = kept_imports
	_restore_imports()
	await _frames(2)
	print("[expected error] importing a name no longer in typescript/imports: the ERROR that follows is intended")
	_check("a name removed from typescript/imports no longer resolves", not _compiles_importing_mapped_name(IMPORTS_MAPPED_NAME[1]))
	_check("typescript/imports is restored", ProjectSettings.get_setting(IMPORTS_SETTING) == kept, str(ProjectSettings.get_setting(IMPORTS_SETTING)))
	_remove_created()


func _restore_exclude() -> void:
	if kept_exclude != null:
		ProjectSettings.set_setting(EXCLUDE_SETTING, kept_exclude)
		kept_exclude = null


# The editor reads typescript/modules/exclude again on settings_changed, and updates the type Godot's file system
# keeps for each .ts whose kind changed.
func _check_exclude_followed() -> void:
	var file_system := EditorInterface.get_resource_filesystem()
	_check("a script to exclude is a script", file_system.get_file_type(EXCLUDED_WHILE_CHECKING) == "TypeScript" and FileAccess.file_exists(EXCLUDED_WHILE_CHECKING + ".uid"))
	kept_exclude = ProjectSettings.get_setting(EXCLUDE_SETTING, PackedStringArray())
	var kept = kept_exclude
	var log := Log.new()
	OS.add_logger(log)
	ProjectSettings.set_setting(EXCLUDE_SETTING, kept_exclude + PackedStringArray([EXCLUDED_WHILE_CHECKING]))
	await _frames(2)
	OS.remove_logger(log)
	_check("a script typescript/modules/exclude now names has no type, without a restart", file_system.get_file_type(EXCLUDED_WHILE_CHECKING) == "", file_system.get_file_type(EXCLUDED_WHILE_CHECKING))
	_check("and does not load", not ResourceLoader.exists(EXCLUDED_WHILE_CHECKING))
	var warnings := Array(log.lines).filter(func(line: String) -> bool: return ".uid file" in line)
	_check("its .uid is reported once, never deleted", warnings.size() == 1 and (EXCLUDED_WHILE_CHECKING + ".uid") in warnings[0] and FileAccess.file_exists(EXCLUDED_WHILE_CHECKING + ".uid"), str(log.lines))
	_restore_exclude()
	await _frames(2)
	_check("removed from typescript/modules/exclude, it is a script again", file_system.get_file_type(EXCLUDED_WHILE_CHECKING) == "TypeScript" and ResourceLoader.exists(EXCLUDED_WHILE_CHECKING), file_system.get_file_type(EXCLUDED_WHILE_CHECKING))
	_check("typescript/modules/exclude is restored", ProjectSettings.get_setting(EXCLUDE_SETTING) == kept, str(ProjectSettings.get_setting(EXCLUDE_SETTING)))


func _restore_include() -> void:
	if include_narrowed:
		ProjectSettings.set_setting(INCLUDE_SETTING, kept_include)
		include_narrowed = false


# An include naming every folder but TS_PLUGIN_FOLDER, so only the plugin's .ts change kind.
func _include_without_ts_plugin() -> PackedStringArray:
	var include := PackedStringArray(["res://*.ts"])
	for folder in DirAccess.get_directories_at("res://"):
		if folder != "addons":
			include.append("res://%s/" % folder)
	for folder in DirAccess.get_directories_at("res://addons"):
		if "res://addons/%s/" % folder != TS_PLUGIN_FOLDER:
			include.append("res://addons/%s/" % folder)
	return include


# The pass after an include change warns about each enabled plugin whose .ts the include leaves out, which Godot
# can't load at the editor's next start.
func _check_plugin_left_out() -> void:
	kept_include = ProjectSettings.get_setting(INCLUDE_SETTING)
	var kept = kept_include
	var log := Log.new()
	OS.add_logger(log)
	include_narrowed = true
	ProjectSettings.set_setting(INCLUDE_SETTING, _include_without_ts_plugin())
	await _frames(2)
	OS.remove_logger(log)
	var warnings := Array(log.lines).filter(func(line: String) -> bool: return "editor plugin" in line)
	var expected := "%splugin.ts: typescript/modules/include leaves it out; add \"%s\" to it." % [TS_PLUGIN_FOLDER, TS_PLUGIN_FOLDER]
	_check("an include that leaves out an enabled plugin's .ts warns once, naming it and the folder to add", warnings.size() == 1 and expected in warnings[0], str(log.lines))
	_restore_include()
	await _frames(2)
	_check("typescript/modules/include is restored, and the plugin's .ts is a script again",
		ProjectSettings.get_setting(INCLUDE_SETTING) == kept and
		EditorInterface.get_resource_filesystem().get_file_type(TS_PLUGIN_FOLDER + "plugin.ts") == "TypeScript", str(ProjectSettings.get_setting(INCLUDE_SETTING)))


# The editor quits with LATE_USER_SCENE open, so its tool script runs while the editor tears down.
func _open_late_user() -> void:
	EditorInterface.open_scene_from_path(LATE_USER_SCENE)
	await _frames(2)
	var root := EditorInterface.get_edited_scene_root()
	_check("the late user's scene is open", root != null and root.scene_file_path == LATE_USER_SCENE, str(root))


func _move_paths() -> Array:
	return MOVE_MODULES.keys() + MOVES.values()


func _remove_moved() -> void:
	for path in _move_paths():
		for file in [path, path + ".uid"]:
			if FileAccess.file_exists(file):
				DirAccess.remove_absolute(file)
	if DirAccess.dir_exists_absolute(MOVED_FOLDER):
		DirAccess.remove_absolute(MOVED_FOLDER)
	# update_file of a file that is gone takes it out of Godot's file system.
	for path in _move_paths():
		EditorInterface.get_resource_filesystem().update_file(path)
	_restore_imports()
	# The move saved project.godot with the name's new value, in Godot's own layout.
	_restore_project_file()


func _restore_project_file() -> void:
	if kept_project_file != null:
		var file := FileAccess.open("res://project.godot", FileAccess.WRITE)
		file.store_buffer(kept_project_file)
		file.close()
		kept_project_file = null


func _write(path: String, text: String) -> void:
	var file := FileAccess.open(path, FileAccess.WRITE)
	file.store_string(text)
	file.close()


# What a move in the FileSystem dock does: renames each file, emits files_moved for it, and leaves the rest to the
# editor plugin, which reads every .ts, whatever Godot's cache lists.
func _check_move() -> void:
	var file_system := EditorInterface.get_resource_filesystem()
	var dock := EditorInterface.get_file_system_dock()
	kept_project_file = FileAccess.get_file_as_bytes("res://project.godot")
	var project_file: PackedByteArray = kept_project_file
	kept_imports = ProjectSettings.get_setting(IMPORTS_SETTING, {})
	var kept = kept_imports
	var imports: Dictionary = kept_imports.duplicate()
	imports[MOVE_NAME] = MOVE_NAMED
	ProjectSettings.set_setting(IMPORTS_SETTING, imports)
	for path in MOVE_MODULES:
		_write(path, MOVE_MODULES[path])
		file_system.update_file(path)
	_write(MOVE_IMPORTER, MOVE_IMPORTER_TEXT)
	await _frames(2)
	DirAccess.make_dir_absolute(MOVED_FOLDER)
	for from in MOVES:
		DirAccess.rename_absolute(from, MOVES[from])
		dock.files_moved.emit(from, MOVES[from])
	await _frames(2)
	var texts := {}
	for path in MOVED_TEXTS:
		texts[path] = FileAccess.get_file_as_string(path)
	_check("a move rewrites an importer Godot's cache doesn't list, keeping each specifier's form and quote, and a typescript/imports name",
		texts[MOVE_IMPORTER] == MOVED_TEXTS[MOVE_IMPORTER], texts[MOVE_IMPORTER].c_escape())
	var target: String = MOVES[MOVE_TARGET]
	_check("and the moved module's own relative import", texts[target] == MOVED_TEXTS[target], texts[target].c_escape())
	_check("and a .ts typescript/modules/exclude leaves out, and a .d.ts", texts[FOLDER + "/move-importer.test.ts"] == MOVED_TEXTS[FOLDER + "/move-importer.test.ts"] and
		texts[FOLDER + "/move-types.d.ts"] == MOVED_TEXTS[FOLDER + "/move-types.d.ts"], str(texts))
	var moved_name = ProjectSettings.get_setting(IMPORTS_SETTING, {}).get(MOVE_NAME)
	_check("the typescript/imports value naming a moved file names its new path, and is saved", moved_name == MOVES[MOVE_NAMED] and
		("\"%s\": \"%s\"" % [MOVE_NAME, MOVES[MOVE_NAMED]]) in FileAccess.get_file_as_string("res://project.godot"), str(moved_name))
	var script: Script = load(MOVE_IMPORTER)
	_check("the importer compiles after the move", script != null and script.get_instance_base_type() == &"Node")
	dock.files_moved.emit(FOLDER + "/not-a-module.txt", FOLDER + "/still-not-a-module.txt")
	await _frames(2)
	var unchanged := true
	for path in MOVED_TEXTS:
		unchanged = unchanged and FileAccess.get_file_as_string(path) == texts[path]
	_check("a second plan changes nothing", unchanged and ProjectSettings.get_setting(IMPORTS_SETTING, {}).get(MOVE_NAME) == moved_name)
	_remove_moved()
	var left := _move_paths().filter(func(path: String) -> bool: return FileAccess.file_exists(path))
	_check("the move's modules are removed, and typescript/imports and project.godot are restored",
		left.is_empty() and ProjectSettings.get_setting(IMPORTS_SETTING) == kept and FileAccess.get_file_as_bytes("res://project.godot") == project_file, str(left))


# What _check_move's simulation leaves out: the dock's own move, which also calls _rename_dependencies on each file
# Godot's cache says imports a moved one. A windowed editor makes those calls after the plugin has planned the move,
# the headless one before; either way they must change nothing (docs/design.md, "The language").
func _check_dock_move() -> void:
	var file_system := EditorInterface.get_resource_filesystem()
	# The dock saves project.godot after each move, in Godot's own layout.
	kept_project_file = FileAccess.get_file_as_bytes("res://project.godot")
	var project_file: PackedByteArray = kept_project_file
	for path in DOCK_MOVE_MODULES:
		DirAccess.make_dir_recursive_absolute(path.get_base_dir())
		_write(path, DOCK_MOVE_MODULES[path])
	for folder in DOCK_MOVE_TARGETS:
		DirAccess.make_dir_recursive_absolute(folder)
	# The dock lists what Godot's file system holds, and new folders reach it only by a scan.
	file_system.scan_sources()
	while file_system.is_scanning() or file_system.get_file_type(DOCK_MOVE_FOLDER + "/q/w/n.ts") != "TypeScript":
		await _frames(1)
	await _dock_move([DOCK_MOVE_FOLDER + "/a/sub/"], DOCK_MOVE_TARGETS[0])
	await _dock_move([DOCK_MOVE_FOLDER + "/p/imp.ts", DOCK_MOVE_FOLDER + "/w/n.ts"], DOCK_MOVE_TARGETS[1])
	var wrong := {}
	for path in DOCK_MOVED_TEXTS:
		var text := FileAccess.get_file_as_string(path)
		if text != DOCK_MOVED_TEXTS[path]:
			wrong[path] = text
	var folder_wrong := wrong.keys().filter(func(path: String) -> bool: return not path.begins_with(DOCK_MOVE_FOLDER + "/q/"))
	_check("the dock's own move of a folder into a deeper one rewrites each import once", folder_wrong.is_empty(),
		str(folder_wrong.map(func(path: String) -> String: return path + ": " + wrong[path].c_escape())))
	var pair_wrong := wrong.keys().filter(func(path: String) -> bool: return path.begins_with(DOCK_MOVE_FOLDER + "/q/"))
	_check("and its move of a module with a file it imports keeps each import naming its file", pair_wrong.is_empty(),
		str(pair_wrong.map(func(path: String) -> String: return path + ": " + wrong[path].c_escape())))
	_remove_folder(DOCK_MOVE_FOLDER)
	_restore_project_file()
	# A scan of the sources can't change into the removed folders; a whole scan reads the tree again.
	while file_system.get_filesystem_path(DOCK_MOVE_FOLDER) != null:
		if not file_system.is_scanning():
			file_system.scan()
		await _frames(1)
	_check("the dock moves' folder is removed, and project.godot is restored", not DirAccess.dir_exists_absolute(DOCK_MOVE_FOLDER) and
		FileAccess.get_file_as_bytes("res://project.godot") == project_file)


# The dock's own move of `paths` (a folder's ends in /) into `folder`: its tree menu's Move/Duplicate To..., then the
# dialog's Move. Returns once the dock's rescan after the move has ended, by when the plugin has planned the move.
func _dock_move(paths: Array, folder: String) -> void:
	var dock := EditorInterface.get_file_system_dock()
	dock.navigate_to_path(paths[0])
	await _frames(1)
	var tree: Tree = dock.find_children("*", "Tree", true, false).filter(func(found: Tree) -> bool:
		return found.get_selected() != null and str(found.get_selected().get_metadata(0)) == paths[0])[0]
	for path in paths.slice(1):
		_tree_item(tree.get_root(), path).select(0)
	# FileSystemDock::FileSystemDock adds its file list's menu, then its tree's.
	var tree_menu: PopupMenu = dock.get_children().filter(func(child: Node) -> bool: return child is PopupMenu)[1]
	var move_dialog: Node = dock.get_children().filter(func(child: Node) -> bool: return child.get_class() == "EditorDirDialog")[0]
	tree_menu.id_pressed.emit(FILE_MENU_MOVE)
	move_dialog.hide()
	move_dialog.emit_signal("move_pressed", folder)
	await EditorInterface.get_resource_filesystem().sources_changed
	await _frames(2)


func _tree_item(item: TreeItem, path: String) -> TreeItem:
	if str(item.get_metadata(0)) == path:
		return item
	for child in item.get_children():
		var found := _tree_item(child, path)
		if found != null:
			return found
	return null


func _remove_folder(folder: String) -> void:
	if not DirAccess.dir_exists_absolute(folder):
		return
	for child in DirAccess.get_directories_at(folder):
		_remove_folder(folder.path_join(child))
	for file in DirAccess.get_files_at(folder):
		DirAccess.remove_absolute(folder.path_join(file))
	DirAccess.remove_absolute(folder)


func _frames(count: int) -> void:
	for at in count:
		await get_tree().process_frame


func _texts(dialog: Node, type: String) -> Array:
	return dialog.find_children("*", type, true, false)


func _option_with(dialog: Node, text: String) -> OptionButton:
	for option: OptionButton in _texts(dialog, "OptionButton"):
		for at in option.item_count:
			if option.get_item_text(at) == text:
				return option
	return null


func _template_menu(dialog: Node) -> OptionButton:
	for check_box: CheckBox in _texts(dialog, "CheckBox"):
		for sibling in check_box.get_parent().get_children():
			if sibling is OptionButton:
				return sibling
	return null


func _use_templates(dialog: Node) -> CheckBox:
	var menu := _template_menu(dialog)
	for sibling in menu.get_parent().get_children():
		if sibling is CheckBox:
			return sibling
	return null


func _file_path(dialog: Node) -> LineEdit:
	for line_edit: LineEdit in _texts(dialog, "LineEdit"):
		if line_edit.text.begins_with(FOLDER):
			return line_edit
	return null


func _shows(dialog: Node, text: String) -> bool:
	for label: Label in _texts(dialog, "Label"):
		if label.visible and text in label.text:
			return true
	return false


func _set_path(dialog: Node, path: String) -> void:
	var file_path := _file_path(dialog)
	file_path.text = path
	file_path.text_changed.emit(path)
	await _frames(3)


func _create(dialog: ScriptCreateDialog) -> void:
	var ok := dialog.get_ok_button()
	if ok.disabled:
		return
	ok.pressed.emit()
	await _frames(3)


func _check_dialog() -> void:
	EditorInterface.get_editor_settings().set_project_metadata("script_setup", "last_selected_language", "TypeScript")
	var dialog := ScriptCreateDialog.new()
	EditorInterface.get_base_control().add_child(dialog)
	dialog.config("Node", FOLDER + "/new-node.js")
	dialog.popup_centered()
	var use_templates := _use_templates(dialog)
	if not use_templates.button_pressed:
		use_templates.button_pressed = true
		use_templates.pressed.emit()
	await _frames(3)
	var file_path := _file_path(dialog)
	_check("the dialog turns a .js path into .ts", file_path != null and file_path.text == FOLDER + "/new-node.ts", file_path.text if file_path else "no path")

	var menu := _template_menu(dialog)
	var listed := []
	for at in menu.item_count:
		listed.append(menu.get_item_text(at))
	_check("the dialog offers Node: Default and Object: Empty", "Node: Default" in listed and "Object: Empty" in listed, str(listed))

	await _set_path(dialog, FOLDER + "/types.d.ts")
	_check("a .d.ts name disables OK", dialog.get_ok_button().disabled)
	_check("a .d.ts name shows why", _shows(dialog, D_TS_MESSAGE))

	await _set_path(dialog, FOLDER + "/new-node.worker.ts")
	_check("a .worker.ts name disables OK", dialog.get_ok_button().disabled)
	_check("a .worker.ts name shows why", _shows(dialog, WORKER_MESSAGE))

	var excluded_name := FOLDER + "/new-node.test.ts"
	await _set_path(dialog, excluded_name)
	_check("a name typescript/modules/exclude leaves out disables OK", dialog.get_ok_button().disabled)
	_check("and shows why, naming the pattern", _shows(dialog, excluded_name + " " + EXCLUDED_MESSAGE))

	await _set_path(dialog, CREATED[0])
	for at in menu.item_count:
		if menu.get_item_text(at) == "Node: Default":
			menu.select(at)
			menu.item_selected.emit(at)
	await _frames(3)
	await _create(dialog)
	var created := FileAccess.get_file_as_string(CREATED[0])
	_check("OK writes the Node: Default template, its class named for the file", created == CREATED_NODE, created.c_escape())

	add_custom_type("CheckBase", "Node", load(FOLDER + "/check-base.ts"), null)
	dialog.config("CheckBase", CREATED[1])
	dialog.popup_centered()
	await _frames(3)
	await _create(dialog)
	var derived := FileAccess.get_file_as_string(CREATED[1])
	_check("a script base is imported from its file", derived.begins_with(DERIVED_NODE_START), derived.c_escape())
	remove_custom_type("CheckBase")

	add_custom_type("GdscriptCheckBase", "Node2D", load(FOLDER + "/gdscript-check-base.gd"), null)
	dialog.config("GdscriptCheckBase", CREATED[2])
	dialog.popup_centered()
	await _frames(3)
	await _create(dialog)
	var from_gdscript := FileAccess.get_file_as_string(CREATED[2])
	_check("a GDScript base gives way to its native class", from_gdscript.begins_with(DERIVED_FROM_GDSCRIPT_START), from_gdscript.c_escape())
	remove_custom_type("GdscriptCheckBase")
	dialog.queue_free()


func _check_saving() -> void:
	var path := "res://src/bunny.ts"
	var before := FileAccess.get_file_as_bytes(path)
	var error := ResourceSaver.save(load(path))
	_check("saving a .ts keeps its bytes", error == OK and FileAccess.get_file_as_bytes(path) == before, error_string(error))
