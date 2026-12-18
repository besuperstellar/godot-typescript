// Main-thread Worker wrapper over native worker isolates (src/v8/worker_runtime.h) and browser Workers
// (src/page/js/page.js). Both backends provide G.$worker_start(url) -> id, G.$worker_post(id, message, transfer), and
// G.$worker_terminate(id), and invoke G.$worker_message(id, data) and G.$worker_error(id, init) -> prevented (at frame
// end natively, or from browser worker events on the web). Native builds also invoke G.$worker_closed(id) after self.close().
{
	// Retains live Worker instances by id so unreferenced Workers still receive events until terminated or closed.
	const workers = new Map();
	class WorkerMessageEvent {
		constructor(target, data) {
			this.type = 'message';
			this.target = target;
			this.currentTarget = target;
			this.data = data;
		}
	}
	class WorkerErrorEvent {
		#prevented = false;
		constructor(target, init) {
			this.type = 'error';
			this.target = target;
			this.currentTarget = target;
			this.message = String(init.message ?? '');
			this.filename = String(init.filename ?? '');
			this.lineno = Number(init.lineno ?? 0);
			this.colno = Number(init.colno ?? 0);
			this.stack = String(init.stack ?? '');
		}
		get defaultPrevented() {
			return this.#prevented;
		}
		// Marks the error handled so the host skips default error logging.
		preventDefault() {
			this.#prevented = true;
		}
	}
	class Worker {
		#id;
		#listeners = new Map([
			['message', []],
			['error', []],
		]);
		onmessage = null;
		onerror = null;
		constructor(url) {
			this.#id = G.$worker_start(String(url));
			workers.set(this.#id, this);
		}
		postMessage(message, transfer = undefined) {
			G.$worker_post(this.#id, message, transfer);
		}
		terminate() {
			if (workers.delete(this.#id)) G.$worker_terminate(this.#id);
		}
		addEventListener(type, listener) {
			const listeners = this.#listeners.get(String(type));
			if (listeners !== undefined && listener !== null && listener !== undefined && !listeners.includes(listener)) listeners.push(listener);
		}
		removeEventListener(type, listener) {
			const listeners = this.#listeners.get(String(type)) ?? [];
			const at = listeners.indexOf(listener);
			if (at >= 0) listeners.splice(at, 1);
		}
		// Runs every listener even if an earlier one throws, then rethrows the first error.
		#dispatch(handler, type, event) {
			let thrown = null;
			for (const listener of [handler, ...this.#listeners.get(type)]) {
				try {
					if (typeof listener === 'function') listener.call(this, event);
					else if (typeof listener?.handleEvent === 'function') listener.handleEvent(event);
				} catch (error) {
					thrown ??= { error };
				}
			}
			if (thrown !== null) throw thrown.error;
		}
		static {
			G.$worker_message = (id, data) => {
				const worker = workers.get(id);
				worker?.#dispatch(worker.onmessage, 'message', new WorkerMessageEvent(worker, data));
			};
			G.$worker_error = (id, init) => {
				const worker = workers.get(id);
				if (worker === undefined) return false;
				const event = new WorkerErrorEvent(worker, init);
				worker.#dispatch(worker.onerror, 'error', event);
				return event.defaultPrevented;
			};
			G.$worker_closed = (id) => void workers.delete(id);
		}
	}
	G.Worker = Worker;
	G.WorkerMessageEvent = WorkerMessageEvent;
	G.WorkerErrorEvent = WorkerErrorEvent;
}
