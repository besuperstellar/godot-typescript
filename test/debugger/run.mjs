import { runProtocolChecks } from './cdp-client.mjs';
import { runEditorAdapterChecks } from './editor-adapter-test.mjs';
import { runEditorDebuggerChecks } from './editor-debugger-client.mjs';
import { createCheckRecorder } from './harness.mjs';
import { runSecurityChecks } from './security-checks.mjs';

const suites = {
	security: runSecurityChecks,
	protocol: runProtocolChecks,
	'editor-debugger': runEditorDebuggerChecks,
	'editor-adapter': runEditorAdapterChecks,
};
const commandArguments = process.argv.slice(2);
const endpointAt = commandArguments.indexOf('--endpoint');
const endpoint = endpointAt >= 0 ? commandArguments[endpointAt + 1] ?? '' : '';
const requested = endpointAt >= 0 ? commandArguments.toSpliced(endpointAt, 2) : commandArguments;
const unknown = requested.filter((name) => !(name in suites));
if (unknown.length > 0) {
	console.error(`unknown suite ${unknown.join(', ')}; the suites are ${Object.keys(suites).join(', ')}`);
	process.exit(2);
}
if (endpointAt >= 0 && (!endpoint.startsWith('ws://') || requested.some((name) => name !== 'protocol'))) {
	console.error('--endpoint <ws://…> runs the protocol suite against an inspector already listening: run.mjs protocol --endpoint <url>');
	process.exit(2);
}
if (endpoint && requested.length === 0) requested.push('protocol');

const { check, counts } = createCheckRecorder();
for (const [name, runSuite] of Object.entries(suites)) {
	if (requested.length > 0 && !requested.includes(name)) continue;
	console.log(`-- ${name}`);
	try {
		await runSuite(check, { endpoint });
	} catch (error) {
		check(`${name} ran to the end`, false, error.stack ?? String(error));
	}
}
const { passed, failed } = counts();
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
