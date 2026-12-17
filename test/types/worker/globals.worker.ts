// A worker's module type-checked against godot-worker.d.ts alone: every global a worker has, used as a game's worker
// uses it. test/types/check.mjs checks that the same program refuses an import of 'godot'.
const scope: typeof globalThis = self;
self.onmessage = (event: MessageEvent<{ readonly text: string }>) => {
	const bytes: Uint8Array = new TextEncoder().encode(event.data.text);
	const buffer: ArrayBuffer = bytes.slice().buffer;
	postMessage({ length: bytes.length }, [buffer]);
	postMessage(null, { transfer: [] });
	// @ts-expect-error: a number isn't transferable
	postMessage(null, [1]);
	// @ts-expect-error: nor is a string
	postMessage(null, { transfer: ['buffer'] });
};
self.onerror = (message, filename, lineno, colno, error) => {
	console.error(message, filename, lineno, colno, error);
	return true;
};
addEventListener('error', (event: WorkerErrorEvent) => {
	console.warn(event.message, event.filename, event.lineno, event.colno, event.error);
	event.preventDefault();
});
addEventListener('message', { handleEvent: (event: MessageEvent) => console.info(event.data) });
const timeout: number = setTimeout((label: string) => console.log(label), 10, 'later');
clearTimeout(timeout);
const interval: number = setInterval(() => clearInterval(interval), 10);
queueMicrotask(() => console.debug(performance.now() - performance.timeOrigin));
const encoded: string = btoa(atob('aGVsbG8='));
const blob = new Blob([encoded, new Uint8Array([1]), new ArrayBuffer(2)], { type: 'text/plain' });
void blob.slice(0, 1, 'text/plain').text().then((text: string) => console.log(text, blob.size, blob.type));
void blob.arrayBuffer().then((contents: ArrayBuffer) => console.log(contents.byteLength));
void blob.bytes().then((contents: Uint8Array) => console.log(contents.length));
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false });
const { read, written }: { read: number; written: number } = new TextEncoder().encodeInto('a', new Uint8Array(1));
console.log(decoder.decode(new Uint8Array([104]), { stream: true }), decoder.encoding, decoder.fatal, decoder.ignoreBOM, read, written);
const resolved: string = import.meta.resolve('./other.worker.ts');
console.log(import.meta.url, resolved, scope === globalThis);
close();
