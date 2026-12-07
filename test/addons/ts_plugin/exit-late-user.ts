import { EditorExportPlatformAndroid, EditorInterface, GodotObject, Node, RefCounted, script } from 'godot';
import { keptAndroidPlatform } from './export-plugin.ts';

// A tool script in the scene the editor check opens last: while the editor quits, it uses the Android platform it
// kept, and constructs an object.
export default class ExitLateUser extends script(Node, {}, { tool: true }) {
	platform: EditorExportPlatformAndroid | null = null;

	override _enter_tree(): void {
		this.platform = keptAndroidPlatform();
		console.log(`[ts-plugin] editor_interface is the EditorInterface singleton: ${this.editor_interface === EditorInterface}`);
	}

	override _exit_tree(): void {
		this.useLate('_exit_tree');
	}

	_notification(what: number): void {
		if (what !== GodotObject.NOTIFICATION_PREDELETE) return;
		this.useLate('NOTIFICATION_PREDELETE');
		try {
			const constructed = new RefCounted();
			console.log(`[ts-plugin] late construct ok: reference count ${constructed.get_reference_count()}`);
		} catch (error) {
			console.log(`[ts-plugin] late construct failed: ${String(error)}`);
		}
	}

	useLate(where: string): void {
		const platform = this.platform;
		if (platform === null) {
			console.log(`[ts-plugin] late use failed in ${where}: no Android platform was kept`);
			return;
		}
		try {
			console.log(`[ts-plugin] late use ok in ${where}: ${platform.get_os_name()}`);
		} catch (error) {
			console.log(`[ts-plugin] late use failed in ${where}: ${String(error)}`);
		}
	}
}
