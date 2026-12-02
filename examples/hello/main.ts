import { evaluate_ahead, JavaScriptBridge, Node, OS, script } from 'godot';

const GAME_FOLDER = 'res://game/';
const GAME_SCENE = 'res://game/hello.tscn';
const SCRIPTED_PLAY_SCRIPT = 'res://hello-run.ts';
const SCRIPTED_PLAY_SCENE = 'res://hello-run.tscn';

// The scripted play is asked for after `--` on a desktop (`-- --scripted`) and in the page's URL on the web
// (`?scripted`): an export takes no scene on its command line, and a page has no command line. Godot 4.7.2's
// JavaScriptBridge.eval answers a JavaScript boolean as a number, hence Boolean().
function scriptedPlayAsked(): boolean {
	if (OS.get_cmdline_user_args().includes('--scripted')) return true;
	if (!OS.has_feature('web')) return false;
	return Boolean(JavaScriptBridge.eval("new URLSearchParams(location.search).has('scripted')", true));
}

// The project's start scene, where a game's shell would be: it evaluates the modules of the scene it starts, as the
// web needs before Godot loads a scene whose scripts they are, then changes to it. That is the game, or the scripted
// play when asked, which evaluates the game's modules itself.
export default class Main extends script(Node, {}) {
	override async _ready(): Promise<void> {
		const scripted = scriptedPlayAsked();
		await evaluate_ahead([scripted ? SCRIPTED_PLAY_SCRIPT : GAME_FOLDER]);
		this.get_tree().change_scene_to_file(scripted ? SCRIPTED_PLAY_SCENE : GAME_SCENE);
	}
}
