// A module of the main build that the test project's pack (res://pack/) imports by its res:// path. The export check
// edits it: a pack export then fails, and doesn't when only its comments and whitespace change.
import { base } from './shared-base.ts';

export const token = { base };
