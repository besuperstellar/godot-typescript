// A module of the pack, which imports the same main module thing.ts does. The export check's "Pack excluding a
// module" preset excludes it, and fails, since the main build doesn't have it either.
import { token } from 'res://src/packs/shared.ts';

export const sibling = { token };
