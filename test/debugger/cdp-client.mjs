import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { createMessageSession, delay, project, startGodot } from './harness.mjs';

const escapedForRegex = (text) => text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

async function connectToTarget(webSocketDebuggerUrl) {
	const socket = new WebSocket(webSocketDebuggerUrl);
	await new Promise((resolve, reject) => {
		socket.onopen = resolve;
		socket.onerror = reject;
	});
	const scripts = new Map();
	const session = createMessageSession({
		name: 'cdp',
		write: (message) => socket.send(JSON.stringify(message)),
		encodeRequest: (id, method, params) => ({ id, method, params }),
		replyIdOf: (message) => message.id,
		failureOf: (message) => message.error?.message,
		resultOf: (message) => message.result,
		eventOf: (message) => (message.method ? { name: message.method, body: message.params } : null),
	});
	socket.onmessage = (message) => {
		const data = JSON.parse(message.data);
		if (data.method === 'Debugger.scriptParsed') scripts.set(data.params.scriptId, data.params);
		session.receive(data);
	};
	return { session, scripts, close: () => socket.close() };
}

function httpBaseFromWebSocketUrl(webSocketUrl) {
	const url = new URL(webSocketUrl);
	return `http://${url.host}`;
}

export async function runProtocolChecks(check, { endpoint: givenEndpoint = '' } = {}) {
	const godot = givenEndpoint ? null : startGodot({ scene: 'res://debugger/target.tscn', userArguments: ['--inspect-brk=0'] });
	try {
		const endpoint = godot ? await godot.listeningEndpoint() : { httpBase: httpBaseFromWebSocketUrl(givenEndpoint) };
		const targets = await (await fetch(`${endpoint.httpBase}/json/list`)).json();
		const version = await (await fetch(`${endpoint.httpBase}/json/version`)).json();
		const target = targets[0];
		check('/json/list has one node target', targets.length === 1 && target.type === 'node');
		check('target fields js-debug reads', ['id', 'type', 'title', 'url', 'webSocketDebuggerUrl', 'devtoolsFrontendUrl'].every((key) => typeof target[key] === 'string'), target.webSocketDebuggerUrl);
		check('/json/version', typeof version['Protocol-Version'] === 'string', JSON.stringify(version));

		const { session, scripts, close } = await connectToTarget(target.webSocketDebuggerUrl);
		const { request, nextEvent } = session;
		const localProjectUrl = pathToFileURL(project).href;
		const localPathOf = (url) => fileURLToPath(url.replace(target.url, localProjectUrl));
		const frameUrl = (frame) => frame.url || scripts.get(frame.location.scriptId)?.url || `script ${frame.location.scriptId}`;
		const frameDescription = (frame) => `${frame.functionName || '(anonymous)'} ${frameUrl(frame).replace(target.url, '<project>/')}:${frame.location.lineNumber + 1}:${frame.location.columnNumber + 1}`;

		const targetUrl = `${target.url}src/debugger/target.ts`;
		const targetSource = readFileSync(localPathOf(targetUrl), 'utf8').split('\n');
		const processLine = targetSource.findIndex((line) => line.includes('const total = sum(values);')) + 1;
		const asyncLine = targetSource.findIndex((line) => line.includes('const doubled = value * 2;')) + 1;

		await request('Runtime.enable');
		await request('Debugger.enable', { maxScriptsCacheSize: 10000000 });
		await request('Debugger.setAsyncCallStackDepth', { maxDepth: 32 });
		await request('Debugger.setPauseOnExceptions', { state: 'none' });
		await request('Debugger.setBlackboxPatterns', { patterns: ['/node_modules/'] });
		const breakpoint = await request('Debugger.setBreakpointByUrl', { urlRegex: escapedForRegex(targetUrl), lineNumber: processLine - 1, columnNumber: 0, condition: '' });
		check('setBreakpointByUrl on the file url of a res:// script', typeof breakpoint.breakpointId === 'string', `${breakpoint.breakpointId} resolved=${breakpoint.locations.length}`);
		const runStarted = performance.now();
		await request('Runtime.runIfWaitingForDebugger');

		let paused = await nextEvent('Debugger.paused');
		if (paused.reason === 'Break on start') {
			// target.ts imports greeting.ts, so the start's first compile strips two files under the stripper's guard.
			const startFrame = paused.callFrames[0];
			const startUrl = frameUrl(startFrame);
			check('--inspect-brk breaks on start in the first script after the prelude, never in amaro', startUrl.startsWith(`${target.url}src/`) && startUrl.endsWith('.ts') && !startUrl.includes('amaro'), `${frameDescription(startFrame)} after ${(performance.now() - runStarted).toFixed(0)} ms`);
			await request('Debugger.resume');
			paused = await nextEvent('Debugger.paused');
		}
		const topFrame = paused.callFrames[0];
		check('breakpoint hit in _process', topFrame.functionName === '_process' && topFrame.location.lineNumber === processLine - 1 && frameUrl(topFrame) === targetUrl, `${frameDescription(topFrame)} reason=${paused.reason} hit=${paused.hitBreakpoints} after ${(performance.now() - runStarted).toFixed(0)} ms`);
		check('call frames carry scopes', topFrame.scopeChain.map((scope) => scope.type).join(',').startsWith('local'), topFrame.scopeChain.map((scope) => scope.type).join(','));
		console.log(`     stack: ${paused.callFrames.map(frameDescription).join(' <- ')}`);

		const localScope = topFrame.scopeChain.find((scope) => scope.type === 'local');
		const locals = await request('Runtime.getProperties', { objectId: localScope.object.objectId, ownProperties: false, accessorPropertiesOnly: false, generatePreview: true });
		check('getProperties on the local scope', locals.result.some((property) => property.name === 'values'), locals.result.map((property) => `${property.name}=${property.value?.description ?? property.value?.value ?? '?'}`).join(' '));
		const thisProperties = await request('Runtime.getProperties', { objectId: topFrame.this.objectId, ownProperties: true, generatePreview: true });
		check('getProperties on this', thisProperties.result.some((property) => property.name === 'label' && property.value.value === 'cosmo'), thisProperties.result.map((property) => `${property.name}=${property.value?.description ?? property.value?.value}`).join(' '));

		const evaluationStarted = performance.now();
		const evaluated = await request('Debugger.evaluateOnCallFrame', { callFrameId: topFrame.callFrameId, expression: 'values.length * 10 + this.label.length', objectGroup: 'console', includeCommandLineAPI: true, silent: false, returnByValue: false, generatePreview: true });
		check('evaluateOnCallFrame', evaluated.result.value === 35, `${evaluated.result.value} in ${(performance.now() - evaluationStarted).toFixed(1)} ms`);
		const godotCallResult = await request('Debugger.evaluateOnCallFrame', { callFrameId: topFrame.callFrameId, expression: 'this.get_child_count() + ":" + this.name', returnByValue: true });
		check('evaluateOnCallFrame calling Godot', typeof godotCallResult.result.value === 'string', godotCallResult.result.value);

		await request('Debugger.stepInto');
		paused = await nextEvent('Debugger.paused');
		check('stepInto enters sum', paused.callFrames[0].functionName === 'sum', frameDescription(paused.callFrames[0]));
		await request('Debugger.stepOut');
		paused = await nextEvent('Debugger.paused');
		check('stepOut returns to _process', paused.callFrames[0].functionName === '_process', frameDescription(paused.callFrames[0]));
		await request('Debugger.stepOver');
		paused = await nextEvent('Debugger.paused');
		check('stepOver moves to the next line', paused.callFrames[0].functionName === '_process' && paused.callFrames[0].location.lineNumber >= processLine - 1, frameDescription(paused.callFrames[0]));
		const totalNow = await request('Debugger.evaluateOnCallFrame', { callFrameId: paused.callFrames[0].callFrameId, expression: 'total', returnByValue: true });
		check('a local assigned by the stepped line', typeof totalNow.result.value === 'number', `total=${totalNow.result.value}`);

		await request('Debugger.removeBreakpoint', { breakpointId: breakpoint.breakpointId });
		const asyncBreakpoint = await request('Debugger.setBreakpointByUrl', { url: targetUrl, lineNumber: asyncLine - 1 });
		await request('Debugger.resume');
		paused = await nextEvent('Debugger.paused');
		const asyncParents = [];
		for (let stack = paused.asyncStackTrace; stack; stack = stack.parent) asyncParents.push(`${stack.description}: ${stack.callFrames.map((frame) => frame.functionName || '(anonymous)').join(' <- ')}`);
		check('async stack after await', paused.callFrames[0].functionName === 'doubledLater' && asyncParents.length > 0, `${frameDescription(paused.callFrames[0])} | ${asyncParents.join(' | ')}`);
		await request('Debugger.removeBreakpoint', { breakpointId: asyncBreakpoint.breakpointId });

		await request('Debugger.setPauseOnExceptions', { state: 'uncaught' });
		await request('Debugger.resume');
		const uncaught = await nextEvent('Debugger.paused', () => true, 3000).catch(() => null);
		if (uncaught) {
			check('pause on uncaught exceptions', uncaught.reason === 'exception', `${uncaught.reason} ${uncaught.data?.description?.split('\n')[0]} at ${frameDescription(uncaught.callFrames[0])}`);
			await request('Debugger.resume');
		} else {
			check('pause on uncaught exceptions', false, 'no pause in 3 s: the throw into the engine counts as caught');
		}
		await request('Debugger.setPauseOnExceptions', { state: 'all' });
		paused = await nextEvent('Debugger.paused', () => true, 5000);
		check('pause on all exceptions', paused.reason === 'exception', `${paused.data?.description?.split('\n')[0]} at ${frameDescription(paused.callFrames[0])} uncaught=${paused.data?.uncaught}`);
		await request('Debugger.setPauseOnExceptions', { state: 'none' });
		session.takeQueuedEvents('Runtime.exceptionThrown');
		await request('Debugger.resume');

		await delay(2500);
		const thrownHeadlines = session.takeQueuedEvents('Runtime.exceptionThrown').map((thrown) => thrown.exceptionDetails?.exception?.description?.split('\n')[0] ?? '');
		check('engine-caught errors reach the console as Runtime.exceptionThrown', thrownHeadlines.length > 0, thrownHeadlines[0]);
		check('each uncaught error reaches the console once', thrownHeadlines.length > 0 && new Set(thrownHeadlines).size === thrownHeadlines.length, thrownHeadlines.join(' | '));

		const globalEvaluation = await request('Runtime.evaluate', { expression: 'typeof console.log + " " + [1, 2, 3].map((number) => number * number).join()', returnByValue: true, includeCommandLineAPI: true, replMode: true });
		check('Runtime.evaluate while running', globalEvaluation.result.value === 'function 1,4,9', globalEvaluation.result.value);

		const targetScript = [...scripts.values()].find((script) => script.url === targetUrl);
		check('scriptParsed for target.ts carries no source map', targetScript !== undefined && !targetScript.sourceMapURL, `${targetScript?.url?.replace(target.url, '<project>/')} sourceMapURL=${JSON.stringify(targetScript?.sourceMapURL)}`);
		// Stripping blanks each type to spaces, so a .ts line and column are where V8 runs them: here the array, after
		// the local's type.
		const typedLine = targetSource.findIndex((line) => line.includes('const values: number[] = [this.frames, 2, 3];'));
		const typedColumn = targetSource[typedLine].indexOf('[this.frames');
		const typedBreakpoint = await request('Debugger.setBreakpointByUrl', { urlRegex: escapedForRegex(targetUrl), lineNumber: typedLine, columnNumber: typedColumn });
		paused = await nextEvent('Debugger.paused');
		const pausedAt = paused.callFrames[0].location;
		check('a breakpoint set on a .ts line pauses on that line and column', frameUrl(paused.callFrames[0]) === targetUrl && pausedAt.lineNumber === typedLine && pausedAt.columnNumber === typedColumn, `set at target.ts:${typedLine + 1}:${typedColumn + 1}, paused at ${frameDescription(paused.callFrames[0])}`);
		await request('Debugger.removeBreakpoint', { breakpointId: typedBreakpoint.breakpointId });
		await request('Debugger.resume');

		const greeting = await nextEvent('Runtime.consoleAPICalled', (params) => params.args?.[0]?.value === 'hello cosmo', 1000).catch(() => null);
		check('console.log reaches the debugger as Runtime.consoleAPICalled', greeting !== null, greeting ? `${greeting.type} "${greeting.args[0].value}" at ${greeting.stackTrace?.callFrames?.map((frame) => `${frame.functionName || '(anonymous)'} ${frame.url.split('/').pop()}:${frame.lineNumber + 1}`).join(' <- ')}` : '');

		await request('Profiler.enable');
		await request('Profiler.setSamplingInterval', { interval: 100 });
		await request('Profiler.start');
		await request('Runtime.evaluate', { expression: 'function busyWork() { let total = 0; for (let at = 0; at < 3e7; at++) total += Math.sqrt(at); return total; } busyWork()', returnByValue: true });
		const profile = await request('Profiler.stop');
		const profiledFunctions = profile.profile.nodes.map((node) => node.callFrame.functionName).filter(Boolean);
		check('CPU profile', profiledFunctions.includes('busyWork'), `${profile.profile.nodes.length} nodes, ${profile.profile.samples?.length} samples`);

		await request('HeapProfiler.enable');
		const snapshotStarted = performance.now();
		await request('HeapProfiler.takeHeapSnapshot', { reportProgress: false });
		const chunks = session.takeQueuedEvents('HeapProfiler.addHeapSnapshotChunk');
		const snapshotBytes = chunks.reduce((total, chunk) => total + chunk.chunk.length, 0);
		check('heap snapshot', snapshotBytes > 0, `${(snapshotBytes / 1e6).toFixed(1)} MB in ${chunks.length} chunks, ${(performance.now() - snapshotStarted).toFixed(0)} ms`);

		const parsedScriptUrls = [...scripts.values()].filter((script) => script.url).map((script) => script.url.replace(target.url, '<project>/'));
		check('no parsed script is amaro\'s', !parsedScriptUrls.some((url) => url.includes('amaro')), parsedScriptUrls.filter((url) => url.includes('amaro')).join(', '));
		console.log(`     scripts: ${parsedScriptUrls.join(', ')}`);
		close();
	} finally {
		await godot?.stop();
	}
}
