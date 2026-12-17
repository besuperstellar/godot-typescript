// Web exports append an import of this hook to the end of each worker entry module (preserving source line numbers),
// and ES module linking evaluates it before the worker body runs. Browsers omit stack traces on main-thread Worker
// ErrorEvents and fire no main-thread event for worker unhandled rejections, so this hook posts both with stacks to
// src/page/js/page.js under REPORT. Posting 'ready' tells page.js to deduplicate browser ErrorEvents against REPORT
// messages.
const REPORT = '$typescriptWorkerReport';
const text = (value) => {
	try {
		return String(value);
	} catch {
		return Object.prototype.toString.call(value);
	}
};
const stackOf = (value) => (typeof value?.stack === 'string' ? value.stack : text(value));
// Defer with setTimeout rather than queueMicrotask: microtasks run between event listeners, before user listeners can
// call preventDefault().
const report = (event, init) =>
	setTimeout(() => {
		if (!event.defaultPrevented) self.postMessage({ [REPORT]: init });
	}, 0);
self.addEventListener('error', (event) => {
	report(event, { message: event.message, filename: event.filename, lineno: event.lineno, colno: event.colno, stack: stackOf(event.error ?? event.message) });
});
self.addEventListener('unhandledrejection', (event) => {
	report(event, { message: `Uncaught (in promise) ${text(event.reason)}`, filename: '', lineno: 0, colno: 0, stack: stackOf(event.reason) });
});
self.postMessage({ [REPORT]: 'ready' });
