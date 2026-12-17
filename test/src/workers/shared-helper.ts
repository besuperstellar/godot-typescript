// Imported by both main-thread worker-tests.ts and probe.worker.ts to verify per-isolate module state.
let calls = 0;

export function doubled(value: number): number {
	calls += 1;
	return value * 2;
}

export function callCount(): number {
	return calls;
}
