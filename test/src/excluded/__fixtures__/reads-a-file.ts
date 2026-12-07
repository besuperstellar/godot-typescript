// typescript/modules/exclude leaves this file out ("**/__fixtures__/"), as test/tsconfig.json's exclude does:
// evaluated in Godot, its import of node:fs would throw.
import { readFileSync } from 'node:fs';

export const text = readFileSync(new URL('fixture.txt', import.meta.url), 'utf8');
