// Top-level throw fixture; keep `throw` on line 4 for thrownErrors() in test/src/worker-tests.ts.
export const before = 1;

throw new Error('thrown at the top level, on purpose');
