import { type EditorExportPlatform, EditorExportPlatformAndroid, EditorExportPlugin, script } from 'godot';

let androidPlatform: EditorExportPlatformAndroid | null = null;

// The Android platform _supports_platform was last given: exit-late-user.ts uses it while the editor quits.
export function keptAndroidPlatform(): EditorExportPlatformAndroid | null {
	return androidPlatform;
}

// Godot calls _get_android_libraries and _get_android_dependencies only in a Gradle build, which the test project's
// presets don't make.
export default class TsPluginExport extends script(EditorExportPlugin, {}, { tool: true }) {
	override _get_name(): string {
		console.log('[ts-plugin] _get_name');
		return 'TsPluginCheck';
	}

	override _supports_platform(platform: EditorExportPlatform | null): boolean {
		const android = platform instanceof EditorExportPlatformAndroid;
		console.log(`[ts-plugin] _supports_platform ${platform?.get_os_name()}: instanceof EditorExportPlatformAndroid ${android}`);
		if (platform instanceof EditorExportPlatformAndroid) androidPlatform = platform;
		return android;
	}

	override _get_android_libraries(_platform: EditorExportPlatform | null, debug: boolean): string[] {
		console.log(`[ts-plugin] _get_android_libraries debug ${debug}`);
		return ['ts_plugin/bin/ts_plugin-release.aar'];
	}

	override _get_android_dependencies(_platform: EditorExportPlatform | null, debug: boolean): string[] {
		console.log(`[ts-plugin] _get_android_dependencies debug ${debug}`);
		return ['org.example:ts-plugin:1.0.0'];
	}

	override _export_begin(_features: string[], _is_debug: boolean, _path: string, _flags: number): void {
		const preset = this.get_export_preset();
		console.log(`[ts-plugin] _export_begin preset "${preset?.get_preset_name()}" custom features "${preset?.get_custom_features()}"`);
	}
}
