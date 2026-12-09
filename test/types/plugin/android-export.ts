import { type EditorExportPlatform, EditorExportPlatformAndroid, EditorExportPlugin, script } from 'godot';

export default class AndroidExport extends script(EditorExportPlugin, {}, { tool: true }) {
	override _get_name(): string {
		return 'AndroidExport';
	}

	override _supports_platform(platform: EditorExportPlatform | null): boolean {
		if (!(platform instanceof EditorExportPlatformAndroid)) return false;
		return this.get_export_preset()?.get_custom_features().includes('rknn') ?? false;
	}
}
