extends CanvasLayer
## BunnyMark's heads-up display: frames per second, process_ms (as harness.gd measures it), the language, the mode,
## the animations and the bunny count, redrawn every 100 ms. One GDScript for every language, so each pays the same.
## --hud=0 removes it, to measure what it costs.

const INTERVAL_USEC := 100000

var label := Label.new()
var process_started := 0
var process_total := 0
var process_samples := 0
var shown_at := 0


func _ready() -> void:
	if "--hud=0" in OS.get_cmdline_user_args():
		queue_free()
		return
	label.position = Vector2(16, 16)
	label.add_theme_font_size_override("font_size", 28)
	add_child(label)
	get_tree().process_frame.connect(_on_process_frame)
	RenderingServer.frame_pre_draw.connect(_on_frame_pre_draw)


func _on_process_frame() -> void:
	process_started = Time.get_ticks_usec()


func _on_frame_pre_draw() -> void:
	if process_started > 0:
		process_total += Time.get_ticks_usec() - process_started
		process_samples += 1


func _process(_delta: float) -> void:
	var now := Time.get_ticks_usec()
	if now - shown_at < INTERVAL_USEC or process_samples == 0:
		return
	shown_at = now
	var harness := get_parent()
	label.text = "%d fps   process %.2f ms\n%s   %s   animations %s   %d bunnies" % [Engine.get_frames_per_second(),
		process_total / 1000.0 / process_samples, harness.language, harness.mode, harness.animations, harness.count]
	process_total = 0
	process_samples = 0
