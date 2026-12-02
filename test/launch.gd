extends Node
## The test project's main scene in every export (run/main_scene.template: `template` is every export template's
## feature tag, never the editor's, so test/run.sh still starts in the suite). Android's export templates refuse a
## scene on the command line and a page has no command line, so every export chooses its scene one way: after `--`
## as --scene=res://… (a desktop export's command line; on Android, test/android/run_on_android.py writes it into the
## APK), or on the web as the page URL's ?scene=res://… (test/web/run.sh). With none it starts the suite.

const DEFAULT_SCENE := "res://suite.tscn"


func _ready() -> void:
	var scene := DEFAULT_SCENE
	for argument in OS.get_cmdline_user_args():
		if argument.begins_with("--scene="):
			scene = argument.trim_prefix("--scene=")
	if OS.has_feature("web"):
		var from_page: Variant = JavaScriptBridge.eval("new URLSearchParams(location.search).get('scene') ?? ''", true)
		if from_page is String and not from_page.is_empty():
			scene = from_page
	get_tree().change_scene_to_file.call_deferred(scene)
