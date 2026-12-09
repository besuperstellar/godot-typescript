// @ts-expect-error: a game file can't import an editor class as a value
import { EditorPlugin } from 'godot';

// @ts-expect-error: nor use one
export const made = EditorPlugin;
