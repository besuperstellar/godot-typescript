// End-to-end Worker tests (test/src/workers/) covering native worker isolates and browser Workers.
import { DirAccess, FileAccess, GodotObject, RefCounted, type SceneTree, Time, TypeScript, Worker, type WorkerErrorEvent } from 'godot';
import { announceExpectedError, captureLog, check, equal, inExport, onTarget, onWeb, skip } from './check.ts';
import { callCount, doubled } from './workers/shared-helper.ts';

const PROBE = 'res://src/workers/probe.worker.ts';
const SINGLE = 'res://src/workers/single.worker.ts';
const SECONDS = 20;

function nextFrame(tree: SceneTree): Promise<void> {
	return new Promise((resolve) => {
		tree.connect('process_frame', () => resolve(), GodotObject.CONNECT_ONE_SHOT);
	});
}

async function within(tree: SceneTree, condition: () => boolean, seconds = SECONDS): Promise<boolean> {
	const deadline = Time.get_ticks_msec() + seconds * 1000;
	while (!condition()) {
		if (Time.get_ticks_msec() > deadline) return false;
		await nextFrame(tree);
	}
	return true;
}

async function pause(tree: SceneTree, seconds: number): Promise<void> {
	await within(tree, () => false, seconds);
}

async function frames(tree: SceneTree, count: number): Promise<void> {
	for (let frame = 0; frame < count; frame++) await nextFrame(tree);
}

function thrown(action: () => unknown): { name: string; message: string } | null {
	try {
		action();
	} catch (error) {
		return error instanceof Error ? { name: error.name, message: error.message } : { name: typeof error, message: String(error) };
	}
	return null;
}

type Reply = { readonly kind: string; readonly value: unknown; readonly received?: number };

function isReply(data: unknown): data is Reply {
	return typeof data === 'object' && data !== null && 'kind' in data && typeof data.kind === 'string';
}

// Collects a Worker's messages and errors, calling preventDefault() on errors unless `logged` is true.
class Inbox {
	readonly worker: Worker;
	readonly messages: unknown[] = [];
	readonly errors: WorkerErrorEvent[] = [];

	constructor(url: string, logged = false) {
		this.worker = new Worker(url);
		this.worker.onmessage = (event) => {
			this.messages.push(event.data);
		};
		this.worker.addEventListener('error', (event) => {
			if (!logged) event.preventDefault();
			this.errors.push(event);
		});
	}

	// Posts `{ kind, value }` and waits for the first matching reply.
	async ask(tree: SceneTree, kind: string, value: unknown = undefined, transfer: ArrayBuffer[] = []): Promise<Reply | undefined> {
		const from = this.messages.length;
		this.worker.postMessage({ kind, value }, transfer);
		const reply = () => this.messages.slice(from).filter(isReply).find((message) => message.kind === kind);
		await within(tree, () => reply() !== undefined);
		return reply();
	}
}

function statistics(): { active: number; started: number; terminated: number; errors: number; pending_events: number } | undefined {
	return TypeScript.runtime_statistics(false).workers;
}

export async function workerTests(tree: SceneTree): Promise<void> {
	resolvedSpecifiers();
	await importsOfAWorkerModule();
	refusedUrls();
	await singleFileWorker(tree);
	const probe = new Inbox(PROBE);
	await multiFileWorker(tree, probe);
	await copiedMessages(tree, probe);
	await transferredBuffers(tree, probe);
	await refusedTransfers(tree, probe);
	await workerGlobals(tree, probe);
	await dynamicImportInAWorker(tree, probe);
	probe.worker.terminate();
	await thrownErrors(tree);
	await rejections(tree);
	await errorsTheWorkerHandles(tree);
	await unhandledErrorsAreLogged(tree);
	await closedWorker(tree);
	await terminatedWhileSpinning(tree);
	await unboundedRecursion(tree);
	await idleWorkerRunsV8Tasks(tree);
	await modulesImportingGodotAreRefused();
	await parallelWorkers(tree);
}

function resolvedSpecifiers(): void {
	onTarget('import.meta.resolve gives a worker module\'s res:// path', {
		native: () => {
			equal('import.meta.resolve gives a worker module\'s res:// path', import.meta.resolve('./workers/probe.worker.ts'), PROBE);
			equal('of a res:// specifier', import.meta.resolve(PROBE), PROBE);
			equal('of a typescript/imports name', import.meta.resolve('#test/echo-worker'), SINGLE);
			equal('of a relative specifier naming a file that isn\'t there, as a browser resolves it', import.meta.resolve('./workers/missing.ts'), 'res://src/workers/missing.ts');
		},
		web: () => {
			const scripts = (path: string) => `/scripts/${path.slice('res://'.length)}`;
			check('import.meta.resolve gives a worker module\'s URL in scripts/', import.meta.resolve('./workers/probe.worker.ts').endsWith(scripts(PROBE)), import.meta.resolve('./workers/probe.worker.ts'));
			check('of a res:// specifier, through the import map', import.meta.resolve(PROBE).endsWith(scripts(PROBE)), import.meta.resolve(PROBE));
			check('of a typescript/imports name', import.meta.resolve('#test/echo-worker').endsWith(scripts(SINGLE)), import.meta.resolve('#test/echo-worker'));
		},
	});
	check('import.meta.resolve of a bare name typescript/imports doesn\'t map throws a TypeError', thrown(() => import.meta.resolve('not-mapped'))?.name === 'TypeError');
}

async function importsOfAWorkerModule(): Promise<void> {
	let refused = '';
	// Dynamic variable specifier keeps tsc from type-checking single.worker.ts under godot.d.ts.
	const specifier = './workers/single.worker.ts';
	try {
		await import(specifier);
	} catch (error) {
		refused = error instanceof Error ? error.message : String(error);
	}
	check('importing a worker module fails, naming new Worker(import.meta.resolve(…))',
		refused.includes(`${SINGLE} is a worker's module`) && refused.includes('new Worker(import.meta.resolve("./single.worker.ts"))'), refused);
}

function refusedUrls(): void {
	const script = thrown(() => new Worker('res://src/worker-tests.ts'));
	check('a Worker of a script, not a worker module, throws a TypeError', script?.name === 'TypeError' && script.message.includes('.worker.ts'), JSON.stringify(script));
	onTarget('a Worker of a worker module that isn\'t there throws a TypeError', {
		native: () => {
			const missing = thrown(() => new Worker('res://src/workers/missing.worker.ts'));
			check('a Worker of a worker module that isn\'t there throws a TypeError', missing?.name === 'TypeError' && missing.message.includes("res://src/workers/missing.worker.ts doesn't exist"), JSON.stringify(missing));
		},
		web: { skip: 'the browser fetches a worker\'s module after new Worker() returns, and reports a missing one with an error event' },
	});
}

async function singleFileWorker(tree: SceneTree): Promise<void> {
	const before = statistics();
	const inbox = new Inbox(SINGLE);
	// Messages posted before the worker finishes loading must queue until its module installs onmessage.
	inbox.worker.postMessage('first');
	inbox.worker.postMessage('second');
	await within(tree, () => inbox.messages.length >= 2);
	equal('a worker importing nothing gets the messages sent before its module ran, in order', inbox.messages, [{ echoed: 'first' }, { echoed: 'second' }]);
	onTarget('runtime_statistics counts a started worker', {
		native: () => {
			const now = statistics();
			check('runtime_statistics counts a started worker', before !== undefined && now !== undefined && now.started === before.started + 1 && now.active === before.active + 1, `${JSON.stringify(before)} then ${JSON.stringify(now)}`);
		},
		web: { skip: 'the browser reports no worker statistics' },
	});
	inbox.worker.terminate();
	onTarget('runtime_statistics counts a terminated worker', {
		native: () => {
			const now = statistics();
			check('runtime_statistics counts a terminated worker', before !== undefined && now !== undefined && now.terminated === before.terminated + 1 && now.active === before.active, `${JSON.stringify(before)} then ${JSON.stringify(now)}`);
		},
		web: { skip: 'the browser reports no worker statistics' },
	});
	inbox.worker.postMessage('after terminate()');
	await frames(tree, 3);
	equal('a terminated worker gets no message', inbox.messages.length, 2);
}

async function multiFileWorker(tree: SceneTree, probe: Inbox): Promise<void> {
	const before = callCount();
	equal('the main thread\'s copy of a module a worker also imports', doubled(1), 2);
	const helpers = await probe.ask(tree, 'helpers');
	equal('a worker runs modules it imports by res:// path, by typescript/imports name and relatively, its own copies', helpers?.value, { quadrupled: 20, doubled: 8, calls: 3 });
	equal('the main thread\'s copy kept its own count', callCount(), before + 1);
	const resolved = await probe.ask(tree, 'resolve');
	onTarget('a worker\'s import.meta names its module', {
		native: () => equal('a worker\'s import.meta names its module', resolved?.value, { url: PROBE, relative: SINGLE, bare: 'res://src/workers/worker-helper.ts' }),
		web: () => {
			const value = resolved?.value as { url: string; relative: string; bare?: string } | undefined;
			check('a worker\'s import.meta names its module\'s file in workers/', value?.url.endsWith('/workers/src/workers/probe.worker.ts') === true && value.relative.endsWith('/workers/src/workers/single.worker.ts'), JSON.stringify(value));
		},
	});
	const echoed = await probe.ask(tree, 'console');
	equal('a worker\'s console logs', echoed?.value, true);
}

async function copiedMessages(tree: SceneTree, probe: Inbox): Promise<void> {
	const sent = { text: 'é ✓', number: 1.5, big: 2n ** 70n, list: [1, [2, 3]], map: new Map([['a', 1]]), set: new Set([1, 2]), bytes: new Uint8Array([1, 2, 3]), nothing: null };
	const reply = await probe.ask(tree, 'echo', sent);
	const value = reply?.value as typeof sent | undefined;
	check('a message is structured-cloned there and back', value !== undefined && value !== sent && value.text === sent.text && value.big === sent.big &&
		JSON.stringify(value.list) === '[1,[2,3]]' && value.map instanceof Map && value.map.get('a') === 1 && value.set instanceof Set && value.set.has(2) &&
		value.bytes instanceof Uint8Array && value.bytes.join() === '1,2,3' && value.nothing === null, JSON.stringify(value, (_, item: unknown) => (typeof item === 'bigint' ? `${item}n` : item)));
	check('and the sender\'s copy is its own', sent.bytes.join() === '1,2,3' && sent.map.size === 1);
}

async function transferredBuffers(tree: SceneTree, probe: Inbox): Promise<void> {
	const size = 4 * 1024 * 1024;
	const buffer = new ArrayBuffer(size);
	const bytes = new Uint8Array(buffer);
	for (let at = 0; at < size; at++) bytes[at] = at & 255;
	const reply = await probe.ask(tree, 'transfer', buffer, [buffer]);
	equal('a transferred 4 MiB ArrayBuffer is left empty for its sender', buffer.byteLength, 0);
	const back = reply?.value;
	let unchanged = 0;
	if (back instanceof ArrayBuffer) {
		const returned = new Uint8Array(back);
		for (let at = 0; at < size; at++) if (returned[at] !== ((at + 1) & 255)) unchanged += 1;
	}
	check('the worker gets all 4 MiB, changes them, and transfers them back with { transfer }', reply?.received === size && back instanceof ArrayBuffer && back.byteLength === size && unchanged === 0,
		`received ${reply?.received}, back ${back instanceof ArrayBuffer ? back.byteLength : String(back)}, ${unchanged} bytes unchanged`);
	await within(tree, () => probe.messages.filter(isReply).some((message) => message.kind === 'transferred'));
	equal('the worker\'s copy is left empty in turn', probe.messages.filter(isReply).find((message) => message.kind === 'transferred')?.value, 0);
}

async function refusedTransfers(tree: SceneTree, probe: Inbox): Promise<void> {
	const buffer = new ArrayBuffer(8);
	const duplicate = thrown(() => probe.worker.postMessage(null, [buffer, buffer]));
	check('a transfer list naming an ArrayBuffer twice throws a DataCloneError, and detaches nothing', duplicate?.name === 'DataCloneError' && buffer.byteLength === 8, JSON.stringify(duplicate));
	const detached = new ArrayBuffer(8);
	probe.worker.postMessage({ kind: 'detaching' }, [detached]);
	const again = thrown(() => probe.worker.postMessage(null, { transfer: [detached] }));
	check('a transfer list naming a detached ArrayBuffer throws a DataCloneError', again?.name === 'DataCloneError', JSON.stringify(again));
	const unclonable = thrown(() => probe.worker.postMessage({ run() {} }));
	check('a message holding a function throws a DataCloneError', unclonable?.name === 'DataCloneError', JSON.stringify(unclonable));
	onTarget('a transfer list naming a SharedArrayBuffer throws a DataCloneError', {
		native: () => {
			const kept = new ArrayBuffer(8);
			const shared = thrown(() => probe.worker.postMessage(null, [kept, new SharedArrayBuffer(8) as unknown as ArrayBuffer]));
			check('a transfer list naming a SharedArrayBuffer throws a DataCloneError, and detaches nothing', shared?.name === 'DataCloneError' && kept.byteLength === 8, JSON.stringify(shared));
			const object = new RefCounted();
			const godotObject = thrown(() => probe.worker.postMessage({ object }));
			check('a message holding a Godot object throws a DataCloneError', godotObject?.name === 'DataCloneError', JSON.stringify(godotObject));
		},
		web: { skip: 'a page without cross-origin isolation has no SharedArrayBuffer, and a Godot object is a plain JavaScript object' },
	});
	const checks = await probe.ask(tree, 'transfer-checks');
	equal('a worker\'s postMessage refuses the same', checks?.value, { 'a duplicate': 'DataCloneError', 'a detached ArrayBuffer': 'DataCloneError', 'nothing was detached': 8, 'a function': 'DataCloneError' });
}

async function workerGlobals(tree: SceneTree, probe: Inbox): Promise<void> {
	equal('a worker\'s atob and btoa are WHATWG\'s', (await probe.ask(tree, 'base64'))?.value, {
		btoa: true,
		atob: true,
		'every Latin-1 character': true,
		'btoa of a character past Latin-1': 'InvalidCharacterError',
		'atob of what is not base64': 'InvalidCharacterError',
		'atob of a length that is 1 past 4': 'InvalidCharacterError',
	});
	equal('a worker\'s Blob holds bytes', (await probe.ask(tree, 'blobs'))?.value, {
		'is a Blob': true,
		size: 8,
		type: 'text/plain',
		text: 'héllo!?',
		bytes: [104, 195, 169, 108, 108, 111, 33, 63],
		'arrayBuffer length': 8,
		'slice text': 'éllo',
		'slice type': '',
		'type outside ASCII is dropped': '',
	});
	equal('a worker\'s TextEncoder and TextDecoder are UTF-8\'s', (await probe.ask(tree, 'texts'))?.value, {
		encoding: true,
		encode: '104,195,169',
		decode: 'hé',
		'decode keeps the BOM with ignoreBOM': 2,
		'decode of an ArrayBuffer': 'ok',
		'invalid bytes become U+FFFD': 'a\ufffdb',
		'fatal throws on invalid bytes': 'TypeError',
		'a stream decodes a character split between chunks': '€',
		encodeInto: '2,3',
		// A browser's decodes latin1 (as windows-1252).
		'a label other than utf-8\'s': onWeb() ? 'none' : 'RangeError',
	});
	equal('a worker\'s timers, queueMicrotask and performance', (await probe.ask(tree, 'timers'))?.value, {
		order: 'microtask | timeout 0 with arguments | interval 3 ticks | timeout 40',
		'performance.now advances with the timers': true,
		'performance.timeOrigin is a time': true,
	});
}

async function dynamicImportInAWorker(tree: SceneTree, probe: Inbox): Promise<void> {
	const reply = await probe.ask(tree, 'dynamic-import');
	onTarget('import() in a worker is refused, naming static imports', {
		native: () => check('import() in a worker is refused, naming static imports', String(reply?.value).includes("a worker's modules import statically"), String(reply?.value)),
		web: { skip: 'the browser\'s worker has import(), and the export\'s workers/ holds the modules its worker modules import statically' },
	});
}

function errorText(event: WorkerErrorEvent | undefined): string {
	return event === undefined ? 'no error' : JSON.stringify({ message: event.message, filename: event.filename, lineno: event.lineno, colno: event.colno, stack: event.stack });
}

async function thrownErrors(tree: SceneTree): Promise<void> {
	const path = 'res://src/workers/throws.worker.ts';
	const before = statistics();
	const inbox = new Inbox(path);
	await within(tree, () => inbox.errors.length > 0);
	const error = inbox.errors[0];
	check('a worker\'s uncaught error reaches its Worker\'s error listener, with its message', error?.message.includes('thrown at the top level, on purpose') === true, errorText(error));
	check('naming its module\'s res:// path and line', error?.filename === path && error.lineno === 4 && error.colno > 0, errorText(error));
	check('with a stack naming the line in the .ts', error?.stack.includes(`${path}:4:`) === true, errorText(error));
	// page.js buffers browser Worker ErrorEvents for 1 s while waiting to deduplicate against worker.js stack reports.
	await pause(tree, 1.5);
	equal('and reaches it once', inbox.errors.length, 1);
	onTarget('runtime_statistics counts a worker\'s errors', {
		native: () => {
			const now = statistics();
			check('runtime_statistics counts a worker\'s errors', before !== undefined && now !== undefined && now.errors === before.errors + 1, `${JSON.stringify(before)} then ${JSON.stringify(now)}`);
		},
		web: { skip: 'the browser reports no worker statistics' },
	});
	inbox.worker.terminate();
}

async function rejections(tree: SceneTree): Promise<void> {
	const path = 'res://src/workers/rejects.worker.ts';
	const inbox = new Inbox(path);
	await within(tree, () => inbox.errors.length > 0);
	await frames(tree, 10);
	const error = inbox.errors[0];
	check('a worker\'s unhandled rejection reaches its Worker as an error', inbox.errors.length === 1 && error?.message.includes('Uncaught (in promise)') === true && error.message.includes('rejected on purpose, unhandled'),
		inbox.errors.map(errorText).join(' | '));
	check('with a stack naming the line in the .ts', error?.stack.includes(`${path}:4:`) === true, errorText(error));
	inbox.worker.terminate();
}

async function errorsTheWorkerHandles(tree: SceneTree): Promise<void> {
	const inbox = new Inbox('res://src/workers/handles-errors.worker.ts');
	await within(tree, () => inbox.messages.length > 0);
	equal('a worker\'s onerror returning true, and an error listener\'s preventDefault, each handle the error', inbox.messages, [{ handled: 2 }]);
	equal('and its Worker gets neither', inbox.errors.length, 0);
	inbox.worker.terminate();
}

async function unhandledErrorsAreLogged(tree: SceneTree): Promise<void> {
	const name = 'an error its Worker doesn\'t prevent is pushed as an engine error, naming the worker\'s module';
	if (onWeb()) return skip(name, 'on the web: the page logs it to the browser\'s console');
	announceExpectedError('a worker\'s error its Worker doesn\'t prevent');
	const log = captureLog();
	try {
		const inbox = new Inbox('res://src/workers/throws.worker.ts', true);
		await within(tree, () => inbox.errors.length > 0);
		await frames(tree, 2);
		inbox.worker.terminate();
		check(name, log.lines.some((line) => line.includes('the worker of res://src/workers/throws.worker.ts') && line.includes('thrown at the top level, on purpose')), log.lines.join(' | '));
	} finally {
		log.stop();
	}
}

async function closedWorker(tree: SceneTree): Promise<void> {
	const before = statistics();
	const inbox = new Inbox('res://src/workers/closes.worker.ts');
	inbox.worker.postMessage('close');
	await within(tree, () => inbox.messages.length > 0);
	await frames(tree, 20);
	equal('a worker that calls close() ends: the timer it set first never fires', inbox.messages, ['closing']);
	await onTarget('runtime_statistics counts a worker that closed itself', {
		native: async () => {
			await within(tree, () => statistics()?.active === before?.active);
			const now = statistics();
			check('runtime_statistics counts a worker that closed itself', before !== undefined && now !== undefined && now.active === before.active && now.terminated === before.terminated + 1, `${JSON.stringify(before)} then ${JSON.stringify(now)}`);
		},
		web: { skip: 'the browser reports no worker statistics' },
	});
}

async function terminatedWhileSpinning(tree: SceneTree): Promise<void> {
	const before = statistics();
	const inbox = new Inbox('res://src/workers/spins.worker.ts');
	await within(tree, () => inbox.messages.length > 0);
	const started = Time.get_ticks_usec();
	inbox.worker.terminate();
	const milliseconds = (Time.get_ticks_usec() - started) / 1000;
	check('terminate() stops a worker inside a loop that never returns, within a second', inbox.messages[0] === 'spinning' && milliseconds < 1000, `${milliseconds} ms`);
	onTarget('runtime_statistics counts a worker terminated in its loop', {
		native: () => {
			const now = statistics();
			check('runtime_statistics counts a worker terminated in its loop', before !== undefined && now !== undefined && now.active === before.active && now.terminated === before.terminated + 1, `${JSON.stringify(before)} then ${JSON.stringify(now)}`);
		},
		web: { skip: 'the browser reports no worker statistics' },
	});
}

async function unboundedRecursion(tree: SceneTree): Promise<void> {
	const inbox = new Inbox('res://src/workers/recurses.worker.ts');
	await within(tree, () => inbox.errors.length > 0);
	const error = inbox.errors[0];
	// Firefox reports stack overflow as InternalError("too much recursion") instead of RangeError.
	const overflowed = error?.message.includes('RangeError') === true || (onWeb() && error?.message.includes('too much recursion') === true);
	check('a worker recursing without end reaches its Worker\'s error listener with a RangeError', overflowed, errorText(error));
	inbox.worker.terminate();
	const after = new Inbox(SINGLE);
	after.worker.postMessage('after');
	await within(tree, () => after.messages.length > 0);
	equal('and a worker started after it runs', after.messages, [{ echoed: 'after' }]);
	after.worker.terminate();
}

async function idleWorkerRunsV8Tasks(tree: SceneTree): Promise<void> {
	const inbox = new Inbox('res://src/workers/idle.worker.ts');
	await onTarget('a timed Atomics.waitAsync in an idle worker resolves "timed-out"', {
		native: async () => equal('a timed Atomics.waitAsync in an idle worker resolves "timed-out"', (await inbox.ask(tree, 'wait-async'))?.value, 'timed-out'),
		web: { skip: 'a page without cross-origin isolation has no SharedArrayBuffer' },
	});
	equal('WebAssembly.compile in an idle worker resolves', (await inbox.ask(tree, 'compile'))?.value, 'object');
	await onTarget('runtime_statistics counts the events workers sent that the main thread hasn\'t delivered', {
		native: async () => {
			const from = inbox.messages.length;
			inbox.worker.postMessage({ kind: 'burst', value: 100 });
			// Busy-wait on this frame so outbox events accumulate before Runtime::frame drains them.
			const deadline = Time.get_ticks_msec() + SECONDS * 1000;
			while ((statistics()?.pending_events ?? 0) < 100 && Time.get_ticks_msec() < deadline) {}
			const piled = statistics()?.pending_events;
			await within(tree, () => inbox.messages.length >= from + 100);
			const delivered = statistics()?.pending_events;
			check('runtime_statistics counts the events workers sent that the main thread hasn\'t delivered, and none once they are', piled !== undefined && piled >= 100 && delivered === 0,
				`${piled} while the main thread was busy, then ${delivered}`);
		},
		web: { skip: 'the browser reports no worker statistics' },
	});
	inbox.worker.terminate();
}

// Write invalid worker fixtures to disk only during the test so project exports do not fail on them.
async function modulesImportingGodotAreRefused(): Promise<void> {
	const name = 'a Worker whose modules import godot is refused, naming the imports that reach it';
	if (onWeb()) return skip(name, 'on the web: the export refuses such a worker module');
	if (inExport()) return skip(name, 'an export\'s res:// is read-only');
	const folder = 'res://src/workers/';
	const files: Record<string, string> = {
		'written-imports-godot.worker.ts': "import { helper } from './written-imports-godot.ts';\n\npostMessage(helper);\n",
		'written-imports-godot.ts': "import { Node } from 'godot';\n\nexport const helper = String(Node);\n",
		'written-imports-a-worker.worker.ts': "import './single.worker.ts';\n",
	};
	try {
		for (const [file, text] of Object.entries(files)) {
			const written = FileAccess.open(folder + file, FileAccess.WRITE);
			written?.store_string(text);
			written?.close();
		}
		const godot = thrown(() => new Worker(`${folder}written-imports-godot.worker.ts`));
		check(name, godot?.name === 'TypeError' && godot.message.includes(`${folder}written-imports-godot.worker.ts imports ${folder}written-imports-godot.ts, which imports 'godot'`), JSON.stringify(godot));
		const nested = thrown(() => new Worker(`${folder}written-imports-a-worker.worker.ts`));
		check('so is a Worker whose module imports a worker module', nested?.name === 'TypeError' && nested.message.includes(`${folder}written-imports-a-worker.worker.ts imports ${SINGLE}: a worker's modules can't import a worker's module`), JSON.stringify(nested));
	} finally {
		for (const file of Object.keys(files)) DirAccess.remove_absolute(folder + file);
	}
}

async function parallelWorkers(tree: SceneTree): Promise<void> {
	const run = async (count: number, iterations: number): Promise<number> => {
		const inboxes = Array.from({ length: count }, () => new Inbox('res://src/workers/counts.worker.ts'));
		// Warm every worker isolate before starting the timer.
		for (const inbox of inboxes) inbox.worker.postMessage(0);
		await within(tree, () => inboxes.every((inbox) => inbox.messages.length === 1));
		const started = Time.get_ticks_usec();
		for (const inbox of inboxes) inbox.worker.postMessage(iterations);
		await within(tree, () => inboxes.every((inbox) => inbox.messages.length === 2), 120);
		const elapsed = Time.get_ticks_usec() - started;
		for (const inbox of inboxes) inbox.worker.terminate();
		return elapsed;
	};
	let iterations = 2_000_000;
	// Scale iteration count to ~300 ms on a single worker for this machine.
	const calibration = await run(1, iterations);
	iterations = Math.max(iterations, Math.round((iterations * 300_000) / Math.max(calibration, 1)));
	const one = await run(1, iterations);
	const four = await run(4, iterations);
	const speedup = (4 * one) / four;
	check('four workers run in parallel: four times one worker\'s work takes under 2/3 of four times its time', speedup > 1.5, `one ${Math.round(one / 1000)} ms, four ${Math.round(four / 1000)} ms, speedup ${speedup.toFixed(2)}`);
}
