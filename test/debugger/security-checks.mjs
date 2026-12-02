import { listeningPortsOfProcess, startGodot } from './harness.mjs';

async function readyGodot(userArguments) {
	const godot = startGodot({ scene: 'res://debugger/target.tscn', userArguments });
	await godot.waitForOutput(/hello cosmo/);
	return godot;
}

export async function runSecurityChecks(check) {
	const refused = await readyGodot(['--inspect=0.0.0.0:0']);
	try {
		check('a non-loopback --inspect is refused', /--inspect=0\.0\.0\.0:0 was refused/.test(refused.output()) && !/Debugger listening/.test(refused.output()), refused.output().match(/ERROR: (.*was refused)/)?.[1]?.slice(0, 90));
		const ports = listeningPortsOfProcess(refused.child.pid);
		check('a refused --inspect listens on no port', ports.length === 0, ports.join(', '));
	} finally {
		await refused.stop();
	}

	const withoutFlag = await readyGodot([]);
	try {
		const ports = listeningPortsOfProcess(withoutFlag.child.pid);
		check('a run without --inspect listens on no port', ports.length === 0 && !/Debugger listening/.test(withoutFlag.output()), ports.join(', '));
	} finally {
		await withoutFlag.stop();
	}

	const loopbackSix = startGodot({ scene: 'res://debugger/target.tscn', userArguments: ['--inspect=[::1]:0'] });
	try {
		const endpoint = await loopbackSix.listeningEndpoint();
		const targets = await (await fetch(`${endpoint.httpBase}/json/list`)).json();
		check('--inspect=[::1]:0 listens on IPv6 loopback', endpoint.host === '[::1]' && targets[0]?.webSocketDebuggerUrl?.startsWith(`ws://[::1]:${endpoint.port}/`), targets[0]?.webSocketDebuggerUrl);
	} finally {
		await loopbackSix.stop();
	}
}
