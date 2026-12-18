import { Node } from 'godot';
import { check, summary } from '../check.ts';
import { workerTests } from '../worker-tests.ts';

// The suite's worker tests alone: test/threads/run_tsan.sh runs this scene under ThreadSanitizer.
export default class WorkerSuite extends Node {
	override _ready(): void {
		void this.run();
	}

	async run(): Promise<void> {
		const tree = this.get_tree();
		try {
			await workerTests(tree);
		} catch (error) {
			check('the worker tests ran without an uncaught exception', false, error instanceof Error ? `${error.message}\n${error.stack}` : String(error));
		}
		const result = summary();
		tree.quit(result.failures.length === 0 ? 0 : 1);
	}
}
