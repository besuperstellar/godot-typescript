// A worker's module that imports nothing: it echoes each message.
self.onmessage = (event: MessageEvent) => {
	postMessage({ echoed: event.data });
};

export {};
