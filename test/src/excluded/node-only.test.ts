// typescript/modules/exclude leaves this file out ("**/*.test.ts"), as test/tsconfig.json's exclude does: evaluated in
// Godot, its import of vitest would throw.
import { expect, test } from 'vitest';

test('never runs in Godot', () => {
	expect(1 + 1).toBe(2);
});
