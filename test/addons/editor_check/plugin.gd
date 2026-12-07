@tool
extends EditorPlugin
# The TypeScript language in Godot's editor: how the file system types .ts, .d.ts, .js, tsconfig.json and a .ts
# typescript/modules/exclude leaves out, what the attach-script dialog creates and refuses, that a changed
# typescript/imports or exclude takes effect without a restart, and that saving a script keeps its text. Does nothing unless the editor was started
# with the user argument --editor-check (test/run.sh); then it runs once the first scan has ended, prints
# "[editor-check] ok|FAIL <name>" lines and an end line, and quits, with status 0 only when nothing failed.

const FOLDER := "res://addons/editor_check"
const IMPORTS_MAPPED_NAME := [FOLDER + "/imports-mapped-name.ts", FOLDER + "/imports-unmapped-name.ts"]
const CREATED := [FOLDER + "/created-node.ts", FOLDER + "/derived-node.ts", FOLDER + "/derived-from-gdscript.ts"] + IMPORTS_MAPPED_NAME
const CREATED_NODE := "import { Node } from 'godot';\n\nexport default class CreatedNode extends Node {\n\toverride _ready(): void {}\n\n\toverride _process(delta: number): void {}\n}\n"
const DERIVED_NODE_START := "import CheckBase from 'res://addons/editor_check/check-base.ts';\n\nexport default class DerivedNode extends CheckBase {"
const DERIVED_FROM_GDSCRIPT_START := "import { Node2D } from 'godot';\n\nexport default class DerivedFromGdscript extends Node2D {"
const D_TS_MESSAGE := "A .d.ts file declares types; a script needs another name."
const STRAY_JAVASCRIPT := "res://src/stray/not-a-script.js"
const IMPORTS_SETTING := "typescript/imports"
const MAPPED_NAME := "#editor-check/check-base"
const EXCLUDE_SETTING := "typescript/modules/exclude"
# Left out by the test project's typescript/modules/exclude ("**/*.test.ts").
const EXCLUDED := "res://src/excluded/node-only.test.ts"
const EXCLUDED_MESSAGE := "is not a script: typescript/modules/exclude leaves it out (\"**/*.test.ts\")"
const EXCLUDED_WHILE_CHECKING := FOLDER + "/excluded-while-checking.ts"
# The dialog writes these editor-wide settings; they are put back afterwards.
const KEPT_SETTINGS := ["_script_setup_use_script_templates", "_script_setup_templates_dictionary"]
# A check that never ends (sources_changed not sent, a dialog that never opens) fails instead of hanging the run.
const TIMEOUT_S := 120.0

var passed := 0
var failed := 0
var kept_settings := {}
var kept_imports = null
var kept_exclude = null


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
	_remove_created()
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
	var settings := EditorInterface.get_editor_settings()
	for setting in KEPT_SETTINGS:
		var value = settings.get_setting(setting)
		# A copy: the dialog changes the settings' Dictionary in place.
		kept_settings[setting] = value.duplicate(true) if value is Dictionary else value
	await _check_dialog()
	_restore_settings()
	_remove_created()
	_check_saving()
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
