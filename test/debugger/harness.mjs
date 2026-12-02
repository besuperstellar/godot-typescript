import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const project = fileURLToPath(new URL('..', import.meta.url));
export const repositoryRoot = fileURLToPath(new URL('../..', import.meta.url));
export const godotCommand = process.env.GODOT ?? 'godot';

const startedProcesses = new Set();
const stopEveryProcess = () => {
	for (const child of startedProcesses) child.kill('SIGKILL');
};
process.on('exit', stopEveryProcess);
for (const signal of ['SIGINT', 'SIGTERM']) {
	process.on(signal, () => {
		stopEveryProcess();
		process.exit(1);
	});
}

export const delay = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

export function startProcess(command, commandArguments, { name = command, quiet = process.env.V8_DEBUGGER_TEST_TRACE !== '1' } = {}) {
	const child = spawn(command, commandArguments, { stdio: ['ignore', 'pipe', 'pipe'] });
	startedProcesses.add(child);
	let output = '';
	const outputWaiters = [];
	const takeOutput = (chunk) => {
		output += chunk;
		if (!quiet) process.stdout.write(`     [${name}] ${chunk}`);
		for (const waiter of [...outputWaiters]) {
			const match = output.match(waiter.pattern);
			if (!match) continue;
			outputWaiters.splice(outputWaiters.indexOf(waiter), 1);
			waiter.resolve(match);
		}
	};
	child.stdout.setEncoding('utf8').on('data', takeOutput);
	child.stderr.setEncoding('utf8').on('data', takeOutput);
	const exited = new Promise((resolve) => {
		child.on('exit', (code, signal) => {
			startedProcesses.delete(child);
			for (const waiter of outputWaiters.splice(0)) waiter.reject(new Error(`${name} exited (${code ?? signal}) before printing ${waiter.pattern}\n${output}`));
			resolve({ code, signal });
		});
	});
	const isRunning = () => child.exitCode === null && child.signalCode === null;
	return {
		child,
		exited,
		isRunning,
		output: () => output,
		waitForOutput: (pattern, timeoutMilliseconds = 20000) => {
			const match = output.match(pattern);
			if (match) return Promise.resolve(match);
			if (!isRunning()) return Promise.reject(new Error(`${name} is not running and never printed ${pattern}\n${output}`));
			return new Promise((resolve, reject) => {
				const timer = setTimeout(() => {
					outputWaiters.splice(outputWaiters.indexOf(waiter), 1);
					reject(new Error(`${name} printed no ${pattern} within ${timeoutMilliseconds} ms\n${output}`));
				}, timeoutMilliseconds);
				const waiter = {
					pattern,
					resolve: (match) => (clearTimeout(timer), resolve(match)),
					reject: (error) => (clearTimeout(timer), reject(error)),
				};
				outputWaiters.push(waiter);
			});
		},
		stop: async () => {
			if (isRunning()) child.kill('SIGTERM');
			const stopped = await Promise.race([exited, delay(5000).then(() => null)]);
			if (stopped === null) {
				child.kill('SIGKILL');
				await exited;
			}
		},
	};
}

export function startGodot({ scene, userArguments = [], engineArguments = [] }) {
	const commandArguments = ['--headless', '--path', project, ...engineArguments, scene];
	if (userArguments.length > 0) commandArguments.push('--', ...userArguments);
	const godot = startProcess(godotCommand, commandArguments, { name: 'godot' });
	return {
		...godot,
		listeningEndpoint: async () => {
			const [, host, port] = await godot.waitForOutput(/Debugger listening on ws:\/\/(\[[^\]]+\]|[^:/]+):(\d+)\//);
			return { host, port: Number(port), httpBase: `http://${host}:${port}` };
		},
	};
}

export function listeningPortsOfProcess(processId) {
	try {
		const listing = execFileSync('lsof', ['-a', '-p', String(processId), '-iTCP', '-sTCP:LISTEN', '-Fn'], { encoding: 'utf8' });
		return listing.split('\n').filter((line) => line.startsWith('n')).map((line) => line.slice(1));
	} catch (error) {
		if (error.status === 1) return [];
		throw error;
	}
}

export function createCheckRecorder() {
	let passed = 0;
	let failed = 0;
	const check = (name, isPassing, detail = '') => {
		if (isPassing) passed += 1;
		else failed += 1;
		console.log(`${isPassing ? 'ok  ' : 'FAIL'} ${name}${detail ? `: ${detail}` : ''}`);
		return isPassing;
	};
	return { check, counts: () => ({ passed, failed }) };
}

export function createMessageSession({ write, encodeRequest, replyIdOf, failureOf, resultOf, eventOf, reverseRequestOf = () => null, onReverseRequest = () => {}, name }) {
	let nextId = 1;
	const pending = new Map();
	const queuedEvents = [];
	const eventWaiters = [];
	return {
		request(requestName, parameters = {}) {
			return new Promise((resolve, reject) => {
				const id = nextId++;
				pending.set(id, { requestName, resolve, reject });
				write(encodeRequest(id, requestName, parameters));
			});
		},
		receive(message) {
			const replyId = replyIdOf(message);
			if (replyId !== undefined && pending.has(replyId)) {
				const request = pending.get(replyId);
				pending.delete(replyId);
				const failure = failureOf(message);
				if (failure === undefined) request.resolve(resultOf(message));
				else request.reject(new Error(`${name} ${request.requestName}: ${failure}`));
				return;
			}
			const reverseRequest = reverseRequestOf(message);
			if (reverseRequest) {
				onReverseRequest(reverseRequest);
				return;
			}
			const event = eventOf(message);
			if (!event) return;
			const waiter = eventWaiters.find((candidate) => candidate.eventName === event.name && candidate.matches(event.body));
			if (waiter) {
				eventWaiters.splice(eventWaiters.indexOf(waiter), 1);
				waiter.resolve(event.body);
				return;
			}
			queuedEvents.push(event);
		},
		nextEvent(eventName, matches = () => true, timeoutMilliseconds = 10000) {
			const queued = queuedEvents.findIndex((event) => event.name === eventName && matches(event.body));
			if (queued >= 0) return Promise.resolve(queuedEvents.splice(queued, 1)[0].body);
			return new Promise((resolve, reject) => {
				const waiter = {
					eventName,
					matches,
					resolve: (body) => (clearTimeout(timer), resolve(body)),
				};
				const timer = setTimeout(() => {
					eventWaiters.splice(eventWaiters.indexOf(waiter), 1);
					reject(new Error(`${name}: no ${eventName} within ${timeoutMilliseconds} ms`));
				}, timeoutMilliseconds);
				eventWaiters.push(waiter);
			});
		},
		takeQueuedEvents(eventName) {
			const taken = [];
			for (let at = queuedEvents.length - 1; at >= 0; at -= 1) {
				if (queuedEvents[at].name !== eventName) continue;
				taken.unshift(queuedEvents[at].body);
				queuedEvents.splice(at, 1);
			}
			return taken;
		},
	};
}
