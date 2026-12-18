// Exercises worker-side error suppression via `self.onerror` returning true and `error` listener `preventDefault()`.
let handled = 0;
self.onerror = () => {
	handled += 1;
	return true;
};
setTimeout(() => {
	throw new Error('prevented by onerror');
}, 0);
setTimeout(() => {
	self.onerror = null;
	self.addEventListener('error', (event) => {
		handled += 1;
		event.preventDefault();
	});
	setTimeout(() => {
		throw new Error('prevented by a listener');
	}, 0);
	setTimeout(() => postMessage({ handled }), 20);
}, 10);

export {};
