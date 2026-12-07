// @ts-expect-error: a game file can't import an editor singleton
import { EditorInterface } from 'godot';

export const scale = (EditorInterface as { get_editor_scale(): number }).get_editor_scale();
