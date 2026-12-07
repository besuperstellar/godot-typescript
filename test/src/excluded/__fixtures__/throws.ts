// typescript/modules/exclude leaves this file out ("**/__fixtures__/"). broken-imports/imports-missing-and-excluded.ts
// imports it, so it has to type-check.
throw new Error('res://src/excluded/__fixtures__/throws.ts was evaluated, though typescript/modules/exclude leaves it out');

export {};
