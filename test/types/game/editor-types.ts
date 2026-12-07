import type { EditorExportPlatform, EditorPlugin, EditorSelection } from 'godot';

export function describe(platform: EditorExportPlatform | null): string {
	return platform?.get_os_name() ?? 'none';
}
export const container: EditorPlugin.CustomControlContainer | null = null;
export const selection: EditorSelection | null = null;
