// A worker that closes itself when asked: a timer it set first never fires.
self.onmessage = () => {
	setTimeout(() => postMessage('a timer after close()'), 0);
	postMessage('closing');
	close();
};

export {};
