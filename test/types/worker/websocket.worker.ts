// Type-checks the worker WebSocket API against godot-worker.d.ts alone.
const socket = new WebSocket('wss://localhost:8443/listen', ['bearer_token']);
const other = new WebSocket('ws://localhost:8080', 'chat');
socket.binaryType = 'arraybuffer';
const states: readonly number[] = [WebSocket.CONNECTING, WebSocket.OPEN, socket.CLOSING, socket.CLOSED];
socket.onopen = (event: Event) => {
	console.log(event.type, socket.protocol, socket.extensions, socket.url, socket.readyState === WebSocket.OPEN, states);
	socket.send('text');
	socket.send(new ArrayBuffer(4));
	socket.send(new Int16Array(2));
	socket.send(new Blob(['bytes']));
};
socket.onmessage = (event: MessageEvent<string | ArrayBuffer | Blob>) => {
	const { data } = event;
	if (typeof data === 'string') console.log(data.length);
	else if (data instanceof ArrayBuffer) console.log(data.byteLength);
	else void data.arrayBuffer().then((contents: ArrayBuffer) => console.log(contents.byteLength, socket.bufferedAmount));
};
socket.onerror = (event: Event) => console.warn(event.type, event.target.url);
socket.onclose = (event: CloseEvent) => console.log(event.code, event.reason, event.wasClean);
const onClose = (event: CloseEvent) => console.log(event.wasClean);
other.addEventListener('close', onClose);
other.removeEventListener('close', onClose);
other.addEventListener('message', { handleEvent: (event: MessageEvent<string | ArrayBuffer | Blob>) => console.log(event.data) });
other.addEventListener('error', (event: Event) => console.log(event.type));
other.close();
socket.close(3001, 'done');

export {};
