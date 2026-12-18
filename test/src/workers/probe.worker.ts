// The worker test/src/worker-tests.ts asks about its globals, its imports and its messages. It imports a module by its
// res:// path, and another by a typescript/imports name, which imports a third relatively.
import { quadrupled } from '#test/worker-helper';
import { callCount, doubled } from 'res://src/workers/shared-helper.ts';

type Results = Record<string, unknown>;

function results(checks: Record<string, () => unknown>): Results {
	const found: Results = {};
	for (const [name, run] of Object.entries(checks)) {
		try {
			found[name] = run();
		} catch (error) {
			found[name] = `threw ${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}`;
		}
	}
	return found;
}

function errorName(run: () => unknown): string {
	try {
		run();
	} catch (error) {
		return error instanceof Error ? error.name : typeof error;
	}
	return 'none';
}

const LATIN1 = Array.from({ length: 256 }, (_, code) => String.fromCharCode(code)).join('');

function base64(): Results {
	return results({
		btoa: () => btoa('hello') === 'aGVsbG8=' && btoa('') === '' && btoa('ab') === 'YWI=',
		atob: () => atob('aGVsbG8=') === 'hello' && atob('YWI') === 'ab' && atob(' aG Vs\nbG8= ') === 'hello',
		'every Latin-1 character': () => atob(btoa(LATIN1)) === LATIN1,
		'btoa of a character past Latin-1': () => errorName(() => btoa('\u20ac')),
		'atob of what is not base64': () => errorName(() => atob('a$b=')),
		'atob of a length that is 1 past 4': () => errorName(() => atob('abcde')),
	});
}

async function blobs(): Promise<Results> {
	const blob = new Blob(['h\u00e9llo', new Uint8Array([33]), new Blob(['?'])], { type: 'Text/Plain' });
	const sliced = blob.slice(1, -2);
	return {
		'is a Blob': blob instanceof Blob,
		size: blob.size,
		type: blob.type,
		text: await blob.text(),
		bytes: Array.from(await blob.bytes()),
		'arrayBuffer length': (await blob.arrayBuffer()).byteLength,
		'slice text': await sliced.text(),
		'slice type': sliced.type,
		'type outside ASCII is dropped': new Blob([], { type: '\u00e9' }).type,
	};
}

function texts(): Results {
	const encoder = new TextEncoder();
	const decoder = new TextDecoder();
	const into = new Uint8Array(4);
	const written = encoder.encodeInto('a\u00e9\u20ac', into);
	const streaming = new TextDecoder('utf-8');
	const euro = encoder.encode('\u20ac');
	return results({
		encoding: () => encoder.encoding === 'utf-8' && decoder.encoding === 'utf-8',
		encode: () => Array.from(encoder.encode('h\u00e9')).join(','),
		decode: () => decoder.decode(new Uint8Array([0xef, 0xbb, 0xbf, 0x68, 0xc3, 0xa9])),
		'decode keeps the BOM with ignoreBOM': () => new TextDecoder('utf8', { ignoreBOM: true }).decode(new Uint8Array([0xef, 0xbb, 0xbf, 0x68])).length,
		'decode of an ArrayBuffer': () => decoder.decode(new Uint8Array([0x6f, 0x6b]).buffer),
		'invalid bytes become U+FFFD': () => decoder.decode(new Uint8Array([0x61, 0xff, 0x62])),
		'fatal throws on invalid bytes': () => errorName(() => new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array([0xc3]))),
		'a stream decodes a character split between chunks': () => streaming.decode(euro.subarray(0, 1), { stream: true }) + streaming.decode(euro.subarray(1)),
		encodeInto: () => `${written.read},${written.written}`,
		"a label other than utf-8's": () => errorName(() => new TextDecoder('latin1')),
	});
}

async function timers(): Promise<Results> {
	const order: string[] = [];
	const started = performance.now();
	await new Promise<void>((resolve) => {
		setTimeout((first: string, second: string) => order.push(`timeout 0 ${first} ${second}`), 0, 'with', 'arguments');
		queueMicrotask(() => order.push('microtask'));
		const cleared = setTimeout(() => order.push('cleared'), 5);
		clearTimeout(cleared);
		clearTimeout(undefined);
		let ticks = 0;
		const interval = setInterval(() => {
			ticks += 1;
			if (ticks > 3) {
				order.push(`extra tick ${ticks}`);
				return;
			}
			if (ticks < 3) return;
			clearInterval(interval);
			order.push('interval 3 ticks');
			// Schedule after tick 3 so VM wake jitter cannot reorder them, and wait 40 ms to confirm clearInterval took effect.
			setTimeout(() => {
				order.push('timeout 40');
				resolve();
			}, 40);
		}, 5);
	});
	const elapsed = performance.now() - started;
	return {
		order: order.join(' | '),
		'performance.now advances with the timers': elapsed >= 40,
		'performance.timeOrigin is a time': performance.timeOrigin > 1_600_000_000_000,
	};
}

function transferChecks(): Results {
	const buffer = new ArrayBuffer(8);
	const detached = new ArrayBuffer(8);
	postMessage({ kind: 'detaching' }, [detached]);
	return {
		'a duplicate': errorName(() => postMessage(null, [buffer, buffer])),
		'a detached ArrayBuffer': errorName(() => postMessage(null, { transfer: [detached] })),
		'nothing was detached': buffer.byteLength,
		'a function': errorName(() => postMessage({ run() {} })),
	};
}

self.onmessage = async (event: MessageEvent) => {
	const { kind, value } = event.data as { kind: string; value: unknown };
	switch (kind) {
		case 'echo':
			postMessage({ kind, value });
			break;
		case 'transfer': {
			const buffer = value as ArrayBuffer;
			const bytes = new Uint8Array(buffer);
			for (let at = 0; at < bytes.length; at++) bytes[at] = (bytes[at]! + 1) & 255;
			postMessage({ kind, value: buffer, received: buffer.byteLength }, { transfer: [buffer] });
			postMessage({ kind: 'transferred', value: buffer.byteLength });
			break;
		}
		case 'transfer-checks':
			postMessage({ kind, value: transferChecks() });
			break;
		case 'helpers':
			postMessage({ kind, value: { quadrupled: quadrupled(5), doubled: doubled(4), calls: callCount() } });
			break;
		case 'resolve': {
			// A browser's worker has no import map, so a bare name resolves to nothing there.
			let bare: string | undefined;
			try {
				bare = import.meta.resolve('#test/worker-helper');
			} catch {
				bare = undefined;
			}
			postMessage({ kind, value: { url: import.meta.url, relative: import.meta.resolve('./single.worker.ts'), bare } });
			break;
		}
		case 'base64':
			postMessage({ kind, value: base64() });
			break;
		case 'blobs':
			postMessage({ kind, value: await blobs() });
			break;
		case 'texts':
			postMessage({ kind, value: texts() });
			break;
		case 'timers':
			postMessage({ kind, value: await timers() });
			break;
		case 'console':
			console.log('[worker] console.log', { from: 'a worker' });
			console.info('[worker] console.info');
			console.debug('[worker] console.debug');
			postMessage({ kind, value: typeof console.warn === 'function' && typeof console.error === 'function' });
			break;
		case 'dynamic-import':
			import('./shared-helper.ts').then(
				() => postMessage({ kind, value: 'imported' }),
				(error: unknown) => postMessage({ kind, value: error instanceof Error ? error.message : String(error) }),
			);
			break;
	}
};
