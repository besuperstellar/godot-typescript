// A module only probe.worker.ts imports, by the typescript/imports name #test/worker-helper. It imports shared-helper.ts
// relatively, so a worker reaches a module through another.
import { doubled } from './shared-helper.ts';

export function quadrupled(value: number): number {
	return doubled(doubled(value));
}
