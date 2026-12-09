import { EditorInterface, EditorPlugin, script } from 'godot';
import AndroidExport from './android-export.ts';

export default class Tools extends script(EditorPlugin, {}, { tool: true }) {
	override _enter_tree(): void {
		const scale: number = EditorInterface.get_editor_scale();
		EditorInterface.get_selection()?.clear();
		this.add_export_plugin(new AndroidExport());
		const slot: EditorPlugin.CustomControlContainer = EditorPlugin.CustomControlContainer.CONTAINER_TOOLBAR;
		const same: number = EditorPlugin.CONTAINER_TOOLBAR;
		void scale;
		void slot;
		void same;
	}
}
