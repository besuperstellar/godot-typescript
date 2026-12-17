// Exercises V8 foreground tasks (Atomics.waitAsync timeout and WebAssembly.compile) while the worker loop is asleep.
declare const WebAssembly: { compile(bytes: Uint8Array): Promise<object> };

// The smallest WebAssembly module: its magic number and version.
const EMPTY_MODULE = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);

self.onmessage = async (event: MessageEvent<{ readonly kind: string; readonly value: unknown }>) => {
	const { kind, value } = event.data;
	switch (kind) {
		case 'wait-async': {
			const waited = Atomics.waitAsync(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
			postMessage({ kind, value: waited.async ? await waited.value : waited.value });
			break;
		}
		case 'compile':
			postMessage({ kind, value: typeof (await WebAssembly.compile(EMPTY_MODULE)) });
			break;
		case 'burst':
			for (let at = 0; at < Number(value); at++) postMessage({ kind, value: at });
			break;
	}
};

export {};
