import { EditorPlugin, script } from 'godot';
import TsPluginExport from './export-plugin.ts';

export default class TsPlugin extends script(EditorPlugin, {}, { tool: true }) {
	exportPlugin: TsPluginExport | null = null;

	override _enter_tree(): void {
		this.exportPlugin = new TsPluginExport();
		this.add_export_plugin(this.exportPlugin);
		console.log('[ts-plugin] the plugin entered the tree');
	}

	override _exit_tree(): void {
		if (this.exportPlugin !== null) this.remove_export_plugin(this.exportPlugin);
		this.exportPlugin = null;
	}
}
