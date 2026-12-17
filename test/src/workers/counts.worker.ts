// A worker that computes for as many iterations as it is sent, and posts its result: the parallel check's work.
self.onmessage = (event: MessageEvent) => {
	const iterations = event.data as number;
	let sum = 0;
	for (let at = 0; at < iterations; at++) sum = (sum + Math.sqrt(at)) % 1000;
	postMessage(sum);
};

export {};
