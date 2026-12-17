// Worker fixture for native-bridge-suite.ts: maps regions created by native_bridge_peer and exercises streaming,
// notifications, lifecycle, and capacity limits.
type Request = { readonly kind: string; readonly name: string; readonly label: string };

// The stream region's header (native_bridge_peer.cpp): int32 frame counters, then the rings' shape.
const MICROPHONE_WRITTEN = 0;
const MICROPHONE_READ = 16;
const SPEAKER_WRITTEN = 32;
const SPEAKER_READ = 48;
const RING_FRAMES_AT = 64;
const FRAME_SAMPLES_AT = 65;
const MICROPHONE_AT = 66;
const SPEAKER_AT = 67;
const CHURN_ROUNDS = 200;
const BULK_BYTES = 64 * 1024;
// The mappings a region can have at once (src/v8/shared_region_ids.h), and one more, which openSharedMemory refuses.
const MAPPING_ATTEMPTS = 17;

function openRegion(name: string): SharedMemoryRegion {
	const open = self.openSharedMemory;
	if (open === undefined) throw new Error('self.openSharedMemory is undefined in a native worker');
	return open(name);
}

function errorText(run: () => unknown): string {
	try {
		run();
	} catch (error) {
		return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
	}
	return 'none';
}

type Streamed = { region: SharedMemoryRegion | undefined; wakes: number; frames: number };
let streamed: Streamed = { region: undefined, wakes: 0, frames: 0 };

// Moves each microphone frame to the speaker ring as sample * 0.5 + 0.25 at each notification, and notifies back.
function stream(name: string): Record<string, unknown> {
	const region = openRegion(name);
	const header = new Int32Array(region.buffer, 0, 128);
	const ringFrames = header[RING_FRAMES_AT] ?? 0;
	const frameSamples = header[FRAME_SAMPLES_AT] ?? 0;
	const microphone = new Float32Array(region.buffer, (header[MICROPHONE_AT] ?? 0) * 4, ringFrames * frameSamples);
	const speaker = new Float32Array(region.buffer, (header[SPEAKER_AT] ?? 0) * 4, ringFrames * frameSamples);
	streamed = { region, wakes: 0, frames: 0 };
	region.onnotify = () => {
		streamed.wakes += 1;
		const written = Atomics.load(header, MICROPHONE_WRITTEN);
		let moved = false;
		while (streamed.frames < written && streamed.frames - Atomics.load(header, SPEAKER_READ) < ringFrames) {
			const from = (streamed.frames % ringFrames) * frameSamples;
			for (let at = 0; at < frameSamples; at++) speaker[from + at] = (microphone[from + at] ?? 0) * 0.5 + 0.25;
			streamed.frames += 1;
			Atomics.store(header, MICROPHONE_READ, streamed.frames);
			Atomics.store(header, SPEAKER_WRITTEN, streamed.frames);
			moved = true;
		}
		if (moved) region.notify();
	};
	return {
		shared: region.buffer instanceof SharedArrayBuffer,
		bytes: region.buffer.byteLength,
		ringFrames,
		frameSamples,
		tag: Object.prototype.toString.call(region),
	};
}

// Writes and reads back the region's floats and notifies the extension, every millisecond, until the extension has
// closed the region and 50 more turns have run.
type Scribbling = { region: SharedMemoryRegion; turns: number; mismatches: number; closedAt: number | undefined; done: (() => void) | undefined };
let scribbling: Scribbling | undefined;

function scribble(name: string): Record<string, unknown> {
	const region = openRegion(name);
	const marker = new Int32Array(region.buffer, 0, 16)[1];
	const floats = new Float32Array(region.buffer, 64);
	const state: Scribbling = { region, turns: 0, mismatches: 0, closedAt: undefined, done: undefined };
	scribbling = state;
	const interval = setInterval(() => {
		state.turns += 1;
		for (let at = 0; at < floats.length; at += 97) floats[at] = state.turns + at;
		for (let at = 0; at < floats.length; at += 97) if (floats[at] !== state.turns + at) state.mismatches += 1;
		for (let call = 0; call < 3; call++) region.notify();
		if (state.closedAt !== undefined && state.turns >= state.closedAt + 50) {
			clearInterval(interval);
			state.done?.();
		}
	}, 1);
	return { marker, floats: floats.length };
}

async function afterClose(name: string): Promise<Record<string, unknown>> {
	const state = scribbling;
	if (state === undefined) return { scribbling: false };
	state.closedAt = state.turns;
	await new Promise<void>((resolve) => {
		state.done = resolve;
	});
	const marker = new Int32Array(state.region.buffer, 0, 16)[1];
	const reopened = errorText(() => openRegion(name));
	state.region.close();
	return { turnsAfterClose: state.turns - (state.closedAt ?? 0), mismatches: state.mismatches, marker, reopened };
}

function storm(name: string): Promise<number> {
	const region = openRegion(name);
	let wakes = 0;
	return new Promise((resolve) => {
		region.onnotify = () => {
			wakes += 1;
			if (wakes === 50) resolve(wakes);
		};
	});
}

// Mappings the suite names by label, each with its onnotify calls since it was mapped or settled, and the resolver of
// the promise a next-notify request waits on.
type Labelled = { readonly region: SharedMemoryRegion; wakes: number; next: (() => void) | undefined };
const labelled = new Map<string, Labelled>();
let bulkReceived = 0;

function mapLabelled(name: string, label: string): Labelled {
	const entry: Labelled = { region: openRegion(name), wakes: 0, next: undefined };
	entry.region.onnotify = () => {
		entry.wakes += 1;
		const next = entry.next;
		entry.next = undefined;
		next?.();
	};
	labelled.set(label, entry);
	return entry;
}

function labelledAt(label: string): Labelled {
	const entry = labelled.get(label);
	if (entry === undefined) throw new Error(`no mapping is labelled ${label}`);
	return entry;
}

// Maps the region, waits for an onnotify and closes it, CHURN_ROUNDS times, sending the main thread a 64 KB message
// each round, then keeps a mapping as `label`.
async function churn(name: string, label: string): Promise<Record<string, unknown>> {
	for (let round = 0; round < CHURN_ROUNDS; round++) {
		const region = openRegion(name);
		await new Promise<void>((resolve) => {
			region.onnotify = () => resolve();
		});
		region.close();
		postMessage({ kind: 'bulk', value: new Uint8Array(BULK_BYTES) });
	}
	mapLabelled(name, label);
	return { rounds: CHURN_ROUNDS, receivedBulk: bulkReceived > 0 };
}

function nextNotify(label: string): Promise<boolean> {
	const entry = labelledAt(label);
	return new Promise((resolve) => {
		entry.next = () => resolve(true);
	});
}

// Waits 20 ms, so a notification set before the request is delivered, then counts the mapping's wakes from 0.
async function settle(label: string): Promise<null> {
	await new Promise<void>((resolve) => setTimeout(() => resolve(), 20));
	labelledAt(label).wakes = 0;
	return null;
}

// Waits on the region's first int32 with Atomics.waitAsync and no timeout, and posts 'waited' with the result once it
// resolves: nothing else wakes this worker meanwhile.
function waitOnRegion(name: string, label: string): Record<string, unknown> {
	const waiting = Atomics.waitAsync(new Int32Array(mapLabelled(name, label).region.buffer, 0, 1), 0, 0);
	if (waiting.async) void waiting.value.then((value) => postMessage({ kind: 'waited', value }));
	return { async: waiting.async };
}

function storeAndNotify(name: string, label: string): number {
	const counter = new Int32Array(mapLabelled(name, label).region.buffer, 0, 1);
	Atomics.store(counter, 0, 1);
	return Atomics.notify(counter, 0);
}

function mapAll(name: string): Record<string, unknown> {
	const regions: SharedMemoryRegion[] = [];
	let refused = 'none';
	while (refused === 'none' && regions.length < MAPPING_ATTEMPTS) refused = errorText(() => regions.push(openRegion(name)));
	for (const region of regions) region.close();
	return { mapped: regions.length, refused };
}

async function answer(request: Request): Promise<unknown> {
	switch (request.kind) {
		case 'open-missing': {
			const open = self.openSharedMemory;
			return { type: typeof open, missing: errorText(() => openRegion(request.name)), 'no name': errorText(() => Reflect.apply(Function.prototype.call, open, [self])) };
		}
		case 'stream':
			return stream(request.name);
		case 'stream-done': {
			const counts = { wakes: streamed.wakes, frames: streamed.frames };
			// A second close() does nothing.
			streamed.region?.close();
			streamed.region?.close();
			return counts;
		}
		case 'scribble':
			return scribble(request.name);
		case 'closed':
			return afterClose(request.name);
		case 'storm':
			return storm(request.name);
		case 'churn':
			return churn(request.name, request.label);
		case 'map':
			mapLabelled(request.name, request.label);
			return true;
		case 'next-notify':
			return nextNotify(request.label);
		case 'settle':
			return settle(request.label);
		case 'wakes':
			return labelledAt(request.label).wakes;
		case 'close':
			labelledAt(request.label).region.close();
			return labelled.delete(request.label);
		case 'wait':
			return waitOnRegion(request.name, request.label);
		case 'store-notify':
			return storeAndNotify(request.name, request.label);
		case 'map-all':
			return mapAll(request.name);
		default:
			return `no case ${request.kind}`;
	}
}

// One request at a time: the suite waits for each answer. A 'bulk' message gets none.
self.onmessage = (event: MessageEvent<Request>) => {
	const request = event.data;
	if (request.kind === 'bulk') {
		bulkReceived += 1;
		return;
	}
	void answer(request).then(
		(value) => postMessage({ kind: request.kind, value }),
		(error: unknown) => postMessage({ kind: request.kind, value: `threw ${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}` }),
	);
};

export {};
