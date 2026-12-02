import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { join } from 'node:path';

import { createMessageSession, delay, godotCommand, project, repositoryRoot, startGodot, startProcess } from './harness.mjs';

const jsDebugVersion = '1.140.1';
const jsDebugSha256 = 'c72fab31bcbfdce6ad1f42adfd28eff8d4681dd3b03b5e2e6f9e72e6f9927faf';
const jsDebugUrl = `https://github.com/microsoft/vscode-js-debug/releases/download/v${jsDebugVersion}/js-debug-dap-v${jsDebugVersion}.tar.gz`;
// In TYPESCRIPT_CACHE_DIR, the downloads every checkout shares, which the Makefile exports.
const jsDebugFolder = join(process.env.TYPESCRIPT_CACHE_DIR ?? '', 'js-debug-dap', `v${jsDebugVersion}`);
const targetTypescript = join(project, 'src', 'debugger', 'target.ts');
const isTracing = process.env.V8_DEBUGGER_TEST_TRACE === '1';

async function jsDebugServerPath() {
	if (!process.env.TYPESCRIPT_CACHE_DIR) throw new Error('set TYPESCRIPT_CACHE_DIR (make test-debugger does)');
	const serverPath = join(jsDebugFolder, 'js-debug', 'src', 'dapDebugServer.js');
	if (!existsSync(serverPath)) await downloadJsDebug();
	writeFileSync(join(jsDebugFolder, 'package.json'), JSON.stringify({ type: 'commonjs' }));
	return serverPath;
}

async function downloadJsDebug() {
	console.log(`     downloading ${jsDebugUrl}`);
	const response = await fetch(jsDebugUrl);
	if (!response.ok) throw new Error(`${jsDebugUrl}: ${response.status}`);
	const archive = Buffer.from(await response.arrayBuffer());
	const archiveSha256 = createHash('sha256').update(archive).digest('hex');
	if (archiveSha256 !== jsDebugSha256) throw new Error(`${jsDebugUrl} has SHA-256 ${archiveSha256}, not ${jsDebugSha256}`);
	mkdirSync(jsDebugFolder, { recursive: true });
	const archivePath = join(jsDebugFolder, 'js-debug-dap.tar.gz');
	writeFileSync(archivePath, archive);
	execFileSync('tar', ['xzf', archivePath, '-C', jsDebugFolder]);
}

function committedLaunchFile() {
	const text = readFileSync(join(repositoryRoot, '.vscode', 'launch.json'), 'utf8');
	try {
		return JSON.parse(text);
	} catch (error) {
		throw new Error(`.vscode/launch.json must stay plain JSON (no comments): this test reads it (${error.message})`);
	}
}

function committedConfiguration(name) {
	const launch = committedLaunchFile();
	const configuration = launch.configurations.find((candidate) => candidate.name === name);
	if (!configuration) throw new Error(`.vscode/launch.json has no configuration named "${name}"`);
	const withWorkspaceFolder = (value) => {
		if (typeof value === 'string') return value.replaceAll('${workspaceFolder}', repositoryRoot.replace(/\/$/, ''));
		if (Array.isArray(value)) return value.map(withWorkspaceFolder);
		if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, withWorkspaceFolder(inner)]));
		return value;
	};
	const adapterTypes = { node: 'pwa-node', chrome: 'pwa-chrome' };
	return { ...withWorkspaceFolder(configuration), type: adapterTypes[configuration.type] ?? configuration.type };
}

function connectToAdapter(port, onReverseRequest) {
	const socket = connect(port, '127.0.0.1');
	let buffer = Buffer.alloc(0);
	const write = (message) => {
		if (isTracing) console.log(`     dap ${port} -> ${JSON.stringify(message).slice(0, 300)}`);
		const body = Buffer.from(JSON.stringify(message));
		socket.write(Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`), body]));
	};
	const session = createMessageSession({
		name: 'dap',
		write,
		encodeRequest: (seq, command, parameters) => ({ seq, type: 'request', command, arguments: parameters }),
		replyIdOf: (message) => (message.type === 'response' ? message.request_seq : undefined),
		failureOf: (message) => (message.success ? undefined : (message.message ?? 'failed')),
		resultOf: (message) => message.body ?? {},
		eventOf: (message) => (message.type === 'event' ? { name: message.event, body: message.body ?? {} } : null),
		reverseRequestOf: (message) => (message.type === 'request' ? message : null),
		onReverseRequest: (reverseRequest) => onReverseRequest(reverseRequest, write),
	});
	socket.on('data', (chunk) => {
		buffer = Buffer.concat([buffer, chunk]);
		for (;;) {
			const headerEnd = buffer.indexOf('\r\n\r\n');
			if (headerEnd < 0) return;
			const length = Number(buffer.subarray(0, headerEnd).toString().match(/Content-Length: (\d+)/i)?.[1]);
			if (buffer.length < headerEnd + 4 + length) return;
			const message = JSON.parse(buffer.subarray(headerEnd + 4, headerEnd + 4 + length).toString());
			buffer = buffer.subarray(headerEnd + 4 + length);
			if (isTracing) console.log(`     dap ${port} <- ${JSON.stringify(message).slice(0, 300)}`);
			session.receive(message);
		}
	});
	socket.on('error', () => {});
	const opened = new Promise((resolve, reject) => {
		socket.once('connect', resolve);
		socket.once('error', reject);
	});
	return { ...session, opened, close: () => socket.destroy() };
}

async function debugSession(adapterPort, configuration, breakpointLine, check) {
	const adapterErrors = [];
	const childSessions = [];
	const childStarted = [];
	const startChild = async (reverseRequest, write) => {
		write({ seq: 0, type: 'response', request_seq: reverseRequest.seq, command: reverseRequest.command, success: true });
		if (reverseRequest.command !== 'startDebugging') return;
		const child = connectToAdapter(adapterPort, startChild);
		childSessions.push(child);
		await child.opened;
		await child.request('initialize', { clientID: 'typescript-test', adapterID: 'pwa-node', pathFormat: 'path', linesStartAt1: true, columnsStartAt1: true, supportsStartDebuggingRequest: true });
		const started = child.request(reverseRequest.arguments.request, reverseRequest.arguments.configuration);
		await child.nextEvent('initialized');
		await child.request('setBreakpoints', { source: { path: targetTypescript }, breakpoints: [{ line: breakpointLine }] });
		await child.request('configurationDone');
		await started;
		childStarted.push(child);
	};
	const parent = connectToAdapter(adapterPort, startChild);
	await parent.opened;
	await parent.request('initialize', { clientID: 'typescript-test', adapterID: 'pwa-node', pathFormat: 'path', linesStartAt1: true, columnsStartAt1: true, supportsStartDebuggingRequest: true });
	const started = parent.request(configuration.request, configuration);
	await parent.nextEvent('initialized');
	await parent.request('setBreakpoints', { source: { path: targetTypescript }, breakpoints: [{ line: breakpointLine }] });
	await parent.request('configurationDone');
	await started;

	for (let waited = 0; childStarted.length === 0 && waited < 15000; waited += 100) await delay(100);
	const session = childStarted[0] ?? parent;
	check(`${configuration.name}: js-debug opened a child session for the Godot target`, childStarted.length > 0);
	try {
		const stopped = await session.nextEvent('stopped', () => true, 15000);
		const trace = await session.request('stackTrace', { threadId: stopped.threadId, levels: 20 });
		const topFrame = trace.stackFrames[0];
		check(`${configuration.name}: stops at the breakpoint set in target.ts`, stopped.reason === 'breakpoint' && topFrame.source?.path === targetTypescript && topFrame.line === breakpointLine, `${stopped.reason} at ${topFrame.name} ${topFrame.source?.path?.replace(project, '<test>/')}:${topFrame.line}`);
		const scopes = await session.request('scopes', { frameId: topFrame.id });
		const localScope = scopes.scopes.find((scope) => /local/i.test(scope.name)) ?? scopes.scopes[0];
		const variables = await session.request('variables', { variablesReference: localScope.variablesReference });
		check(`${configuration.name}: the local scope holds values`, variables.variables.some((variable) => variable.name === 'values'), variables.variables.map((variable) => `${variable.name}=${variable.value}`).join(' '));
		const godotCallResult = await session.request('evaluate', { expression: 'this.get_child_count() + ":" + this.name', frameId: topFrame.id, context: 'repl' });
		check(`${configuration.name}: evaluate calls Godot`, godotCallResult.result === "'0:DebuggerTarget'" || godotCallResult.result === '0:DebuggerTarget', godotCallResult.result);
		await session.request('stepIn', { threadId: stopped.threadId });
		const steppedIn = await session.nextEvent('stopped');
		const insideSum = (await session.request('stackTrace', { threadId: steppedIn.threadId, levels: 1 })).stackFrames[0];
		check(`${configuration.name}: stepIn enters sum in target.ts`, /\bsum$/.test(insideSum.name) && insideSum.source?.path === targetTypescript, `${insideSum.name} :${insideSum.line}`);
		await session.request('stepOut', { threadId: steppedIn.threadId });
		const steppedOut = await session.nextEvent('stopped');
		const backInProcess = (await session.request('stackTrace', { threadId: steppedOut.threadId, levels: 1 })).stackFrames[0];
		check(`${configuration.name}: stepOut returns to _process`, /_process$/.test(backInProcess.name), `${backInProcess.name} :${backInProcess.line}`);
		await session.request('setBreakpoints', { source: { path: targetTypescript }, breakpoints: [] });
		await session.request('continue', { threadId: steppedOut.threadId });
	} finally {
		for (const child of childSessions) adapterErrors.push(...child.takeQueuedEvents('output').filter((output) => output.category === 'stderr').map((output) => output.output.trim()));
		adapterErrors.push(...parent.takeQueuedEvents('output').filter((output) => output.category === 'stderr').map((output) => output.output.trim()));
		const disconnectArguments = { terminateDebuggee: configuration.request === 'launch' };
		for (const session of [...childSessions, parent]) {
			await Promise.race([session.request('disconnect', disconnectArguments).catch(() => {}), delay(3000)]);
			session.close();
		}
	}
	check(`${configuration.name}: the adapter reported no errors`, adapterErrors.length === 0, adapterErrors.join(' | '));
}

function godotProcessesOfTestProject() {
	try {
		return execFileSync('pgrep', ['-f', `${godotCommand}.*--path ${project.replace(/\/$/, '')}`], { encoding: 'utf8' }).trim().split('\n').filter(Boolean);
	} catch {
		return [];
	}
}

export async function runEditorAdapterChecks(check) {
	const serverPath = await jsDebugServerPath();
	const adapter = startProcess(process.execPath, [serverPath, '0', '127.0.0.1'], { name: 'js-debug' });
	try {
		const [, adapterPort] = await adapter.waitForOutput(/Debug server listening at 127\.0\.0\.1:(\d+)/);
		const breakpointLine = readFileSync(targetTypescript, 'utf8').split('\n').findIndex((line) => line.includes('const total = sum(values);')) + 1;

		const attach = committedConfiguration('Godot TypeScript: attach');
		const godot = startGodot({ scene: 'res://debugger/target.tscn', userArguments: ['--inspect-brk=0'] });
		try {
			const endpoint = await godot.listeningEndpoint();
			await debugSession(Number(adapterPort), { ...attach, port: endpoint.port }, breakpointLine, check);
		} finally {
			await godot.stop();
		}

		const launch = committedConfiguration('Godot TypeScript: run the test target');
		const before = godotProcessesOfTestProject();
		await debugSession(Number(adapterPort), { ...launch, runtimeExecutable: godotCommand }, breakpointLine, check);
		let leftOver = [];
		for (let waited = 0; waited < 5000; waited += 250) {
			leftOver = godotProcessesOfTestProject().filter((processId) => !before.includes(processId));
			if (leftOver.length === 0) break;
			await delay(250);
		}
		check(`${launch.name}: disconnecting ends the Godot that js-debug launched`, leftOver.length === 0, leftOver.join(', '));
		if (leftOver.length > 0) execFileSync('kill', ['-9', ...leftOver]);
	} finally {
		await adapter.stop();
	}
}
