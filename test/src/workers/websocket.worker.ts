// Worker fixture for websocket-suite.ts: executes named WebSocket test cases against test/websocket/wss-server.ts.
type Request = { readonly kind: string; readonly url: string; readonly binaryType?: BinaryType; readonly closeAfter?: number };
type Data = string | ArrayBuffer | Blob;

const LARGE_BYTES = 4 * 1024 * 1024;

// wss-server.ts's patternBytes.
function patternBytes(length: number): Uint8Array<ArrayBuffer> {
	const bytes = new Uint8Array(length);
	for (let index = 0; index < length; index++) bytes[index] = (Math.imul(index, 131) + 19) & 255;
	return bytes;
}

function fnv1a(bytes: Uint8Array): number {
	let hash = 0x811c9dc5;
	for (const byte of bytes) hash = Math.imul(hash ^ byte, 0x01000193) >>> 0;
	return hash;
}

// A binary message's data as its type, its length and how many of its bytes differ from patternBytes.
async function binaryReport(data: Data | undefined): Promise<string> {
	if (data === undefined || typeof data === 'string') return `not binary: ${String(data).slice(0, 80)}`;
	const kind = data instanceof Blob ? 'Blob' : 'ArrayBuffer';
	const bytes = new Uint8Array(data instanceof Blob ? await data.arrayBuffer() : data);
	const expected = patternBytes(bytes.length);
	let different = 0;
	for (let index = 0; index < bytes.length; index++) if (bytes[index] !== expected[index]) different++;
	return `${kind} of ${bytes.length} bytes, ${different} different`;
}

function parsedText(data: Data | undefined): unknown {
	return typeof data === 'string' ? JSON.parse(data) : `not text: ${String(data)}`;
}

// A socket and the events it dispatched, in order: 'open', 'error', 'close <code>'; its messages, and promises of each.
class Connection {
	readonly socket: WebSocket;
	readonly events: string[] = [];
	readonly opened: Promise<boolean>;
	readonly closed: Promise<CloseEvent>;
	#messages: Data[] = [];
	#read = 0;
	#waiting: (() => void)[] = [];

	constructor(url: string, protocols?: string | string[], binaryType?: BinaryType) {
		this.socket = new WebSocket(url, protocols);
		if (binaryType !== undefined) this.socket.binaryType = binaryType;
		this.closed = new Promise((resolve) => {
			this.socket.onclose = (event) => {
				this.events.push(`close ${event.code}`);
				resolve(event);
				this.#wake();
			};
		});
		this.opened = Promise.race([
			new Promise<boolean>((resolve) => {
				this.socket.addEventListener('open', () => resolve(true));
			}),
			this.closed.then(() => false),
		]);
		this.socket.onopen = () => this.events.push('open');
		this.socket.onerror = () => this.events.push('error');
		this.socket.addEventListener('message', (event) => {
			this.#messages.push(event.data);
			this.#wake();
		});
	}

	get received(): number {
		return this.#messages.length;
	}

	// The next message not yet read, or undefined once the socket closed without one.
	async message(): Promise<Data | undefined> {
		while (this.#read === this.#messages.length && this.socket.readyState !== WebSocket.CLOSED) {
			await new Promise<void>((resolve) => this.#waiting.push(resolve));
		}
		return this.#messages[this.#read++];
	}

	#wake(): void {
		for (const resolve of this.#waiting.splice(0)) resolve();
	}
}

function errorName(run: () => unknown): string {
	try {
		run();
	} catch (error) {
		return error instanceof Error ? error.name : typeof error;
	}
	return 'none';
}

// The class's shape, and what it refuses, with no server.
async function api(url: string): Promise<Record<string, unknown>> {
	const connection = new Connection(url);
	const socket = connection.socket;
	const before = {
		constants: [WebSocket.CONNECTING, WebSocket.OPEN, WebSocket.CLOSING, WebSocket.CLOSED, socket.CONNECTING, socket.CLOSED].join(),
		'a URL that is not ws: or wss:': errorName(() => new WebSocket('http://localhost/')),
		'a URL with a fragment': errorName(() => new WebSocket(`${url}#part`)),
		'a protocol that is not a token': errorName(() => new WebSocket(url, 'two words')),
		'a protocol named twice': errorName(() => new WebSocket(url, ['chat', 'chat'])),
		'send while connecting': errorName(() => socket.send('early')),
		'close with 1001': errorName(() => socket.close(1001)),
		'close with a reason over 123 bytes': errorName(() => socket.close(1000, 'é'.repeat(62))),
		readyState: socket.readyState,
		url: socket.url === url,
		extensions: socket.extensions,
		bufferedAmount: socket.bufferedAmount,
		binaryType: socket.binaryType,
	};
	socket.binaryType = 'arraybuffer';
	// @ts-expect-error: a value outside the enumeration, which WebIDL ignores.
	socket.binaryType = 'text';
	const binaryType = socket.binaryType;
	// close() while connecting fails the connection.
	socket.close();
	const closing = socket.readyState;
	const close = await connection.closed;
	return { ...before, 'binaryType after a value outside it': binaryType, 'readyState after close()': closing, 'close while connecting': [connection.events, close.wasClean, socket.readyState] };
}

// Text, 256 KiB and 4 MiB both ways, and a clean close.
async function exchange(url: string, binaryType: BinaryType): Promise<Record<string, unknown>> {
	const connection = new Connection(url, ['bearer_token123', 'chat'], binaryType);
	const states = [connection.socket.readyState];
	const opened = await connection.opened;
	states.push(connection.socket.readyState);
	if (!opened) return { opened, events: connection.events };
	const socket = connection.socket;
	socket.send('hello');
	const echo = parsedText(await connection.message());
	socket.send('SEND_256K');
	const small = await binaryReport(await connection.message());
	socket.send('SEND_4MIB');
	const large = await binaryReport(await connection.message());
	const sent = patternBytes(LARGE_BYTES);
	// A Blob with "blob", an ArrayBufferView and then an ArrayBuffer with "arraybuffer".
	if (binaryType === 'blob') socket.send(new Blob([sent.subarray(0, 100), sent.subarray(100)]));
	else socket.send(sent);
	const receipt = parsedText(await connection.message());
	socket.send(sent.buffer.slice(0, 3));
	const shortReceipt = parsedText(await connection.message());
	socket.close(1000, 'done');
	states.push(socket.readyState);
	const close = await connection.closed;
	states.push(socket.readyState);
	return {
		protocol: socket.protocol,
		echo,
		'256 KiB': small,
		'4 MiB': large,
		'4 MiB sent': JSON.stringify(receipt) === JSON.stringify({ bytes: LARGE_BYTES, fnv1a: fnv1a(sent) }) ? 'received whole' : receipt,
		'3 bytes sent': shortReceipt,
		close: [close.code, close.reason, close.wasClean],
		events: connection.events,
		states,
	};
}

// The server closes with 3001.
async function serverClose(url: string): Promise<Record<string, unknown>> {
	const connection = new Connection(url);
	await connection.opened;
	connection.socket.send('CLOSE_3001');
	const close = await connection.closed;
	return { close: [close.code, close.reason, close.wasClean], events: connection.events };
}

// The client closes, and the server answers and ends the connection in one write, so TLS close_notify follows the
// close frame.
async function closeAtOnce(url: string): Promise<Record<string, unknown>> {
	const connection = new Connection(url);
	await connection.opened;
	connection.socket.close(3002, 'leaving');
	const close = await connection.closed;
	return { close: [close.code, close.reason, close.wasClean], events: connection.events };
}

// A server the worker doesn't trust: its certificate isn't TYPESCRIPT_WORKER_TEST_CA_PEM.
async function untrusted(url: string): Promise<Record<string, unknown>> {
	const connection = new Connection(url);
	const close = await connection.closed;
	return { close: [close.code, close.wasClean], events: connection.events };
}

// Each event the socket dispatches, in order, until its close, as wss-server.test.ts records Node's: a binary message
// as its length and whether its bytes are patternBytes. After `closeAfter` messages, the worker closes the socket.
async function eventsUntilClosed(url: string, closeAfter?: number): Promise<string[]> {
	const socket = new WebSocket(url);
	socket.binaryType = 'arraybuffer';
	const events: string[] = [];
	let messages = 0;
	socket.addEventListener('open', () => events.push('open'));
	socket.addEventListener('error', () => events.push('error'));
	socket.addEventListener('message', (event) => {
		const data = event.data;
		if (typeof data === 'string') events.push(`text ${data}`);
		else if (data instanceof ArrayBuffer) {
			const bytes = new Uint8Array(data);
			const expected = patternBytes(bytes.length);
			events.push(`binary ${bytes.length} ${bytes.every((byte, index) => byte === expected[index])}`);
		} else events.push('a Blob, though binaryType is arraybuffer');
		messages += 1;
		if (messages === closeAfter) socket.close(1000, 'done');
	});
	const close = await new Promise<CloseEvent>((resolve) => socket.addEventListener('close', resolve));
	events.push(`close ${close.code} '${close.reason}' ${close.wasClean ? 'clean' : 'unclean'}`);
	return events;
}

let held: Connection | undefined;

async function answer(request: Request): Promise<unknown> {
	switch (request.kind) {
		case 'api':
			return api(request.url);
		case 'exchange':
			return exchange(request.url, request.binaryType ?? 'blob');
		case 'server-close':
			return serverClose(request.url);
		case 'close-at-once':
			return closeAtOnce(request.url);
		case 'untrusted':
			return untrusted(request.url);
		case 'events':
			return eventsUntilClosed(request.url, request.closeAfter);
		// Opens a socket and keeps it: 'stream' answers at its first 4 MiB message and goes on reading.
		case 'open':
		case 'stream': {
			held = new Connection(request.url, undefined, 'arraybuffer');
			const opened = await held.opened;
			if (request.kind === 'stream') await held.message();
			return request.kind === 'stream' ? { opened, streaming: held.received > 0 } : { opened, received: held.received };
		}
		// Opens a socket and doesn't wait: the server never answers /slow-handshake.
		case 'connect':
			held = new Connection(request.url);
			return held.socket.readyState;
		case 'close': {
			held?.socket.close();
			const close = await held?.closed;
			return { close: [close?.code, close?.wasClean], events: held?.events };
		}
		// Opens a socket and ends the worker with it open.
		case 'close-worker': {
			held = new Connection(request.url);
			await held.opened;
			close();
			return held.socket.readyState;
		}
		default:
			return `no case ${request.kind}`;
	}
}

self.onmessage = (event: MessageEvent<Request>) => {
	const request = event.data;
	void answer(request).then(
		(value) => postMessage({ kind: request.kind, value }),
		(error: unknown) => postMessage({ kind: request.kind, value: `threw ${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}` }),
	);
};

export {};
