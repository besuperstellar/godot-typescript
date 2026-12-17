// Unhandled vs same-task-handled rejection fixture; keep Promise.reject on line 4 for rejections() in
// test/src/worker-tests.ts.
function rejected(why: string): Promise<never> {
	return Promise.reject(new Error(why));
}

const handled = rejected('handled in the same task');
void rejected('rejected on purpose, unhandled');
handled.catch(() => undefined);

export {};
