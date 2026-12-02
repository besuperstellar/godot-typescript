import { GDScript, type Logger, OS, print, printerr } from 'godot';

// True in every export template and never in the editor binary: the checks that differ in an exported run read this.
// A function, since a module the web page imports before the engine starts may not call the engine as it evaluates.
export function inExport(): boolean {
	return OS.has_feature('template');
}

// True in the web build (the browser's own engine runs the scripts), false natively (V8).
export function onWeb(): boolean {
	return OS.has_feature('web');
}

type Check = () => void | Promise<void>;

// Runs the check written for this target. A web entry of { skip } prints "[typescript-test] skipped: <name>: on the
// web: <reason>" instead: only for what the web does not have at all.
export function onTarget(name: string, checks: { native: Check; web: Check | { skip: string } }): void | Promise<void> {
	if (!onWeb()) return checks.native();
	const web = checks.web;
	if (typeof web === 'function') return web();
	skip(name, `on the web: ${web.skip}`);
}

let passed = 0;
const failures: string[] = [];

export function check(name: string, condition: boolean, detail = ''): void {
	if (condition) {
		passed += 1;
		return;
	}
	failures.push(detail ? `${name}: ${detail}` : name);
	printerr(`FAIL ${name}${detail ? ` (${detail})` : ''}`);
}

export function equal(name: string, actual: unknown, expected: unknown): void {
	const same = JSON.stringify(actual) === JSON.stringify(expected);
	check(name, same, same ? '' : `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

export function near(name: string, actual: number, expected: number, tolerance = 1e-5): void {
	check(name, Math.abs(actual - expected) <= tolerance, `expected ${expected}, got ${actual}`);
}

export function throws(name: string, action: () => unknown, pattern: RegExp): void {
	try {
		action();
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		check(name, pattern.test(message), `threw "${message}"`);
		return;
	}
	check(name, false, 'did not throw');
}

export const NO_FORCED_COLLECTION = "this engine can't force a garbage collection";

// A check this engine can't run: printed, and counted neither as passed nor as failed.
export function skip(name: string, reason: string): void {
	print(`[typescript-test] skipped: ${name}: ${reason}`);
}

export function announceExpectedError(cause: string): void {
	printerr(`[expected error] ${cause}: the ERROR that follows is intended`);
}

export function summary(): { passed: number; failures: readonly string[] } {
	print(`${passed} passed, ${failures.length} failed`);
	print(`[typescript-test] end passed=${passed} failed=${failures.length}`);
	return { passed, failures };
}

// What `action` returns and the errors the engine logs while it runs, announced first as expected.
export function withLoggedErrors<T>(cause: string, action: () => T): [T, string[]] {
	announceExpectedError(cause);
	return withLog(action);
}

// What `action` returns and the errors and warnings the engine logs while it runs.
export function withLog<T>(action: () => T): [T, string[]] {
	const log = captureLog();
	try {
		return [action(), log.lines];
	} finally {
		log.stop();
	}
}

// Every error and warning the engine logs from now until stop(), across awaits: `lines` reads what was logged so far.
export function captureLog(): { readonly lines: string[]; stop(): void } {
	const logger = new GDScript();
	logger.source_code = [
		'extends Logger',
		'var errors: PackedStringArray',
		'func _log_error(_function, _file, _line, code, rationale, _editor_notify, _error_type, _backtraces):',
		'\terrors.append(code + rationale)',
	].join('\n');
	logger.reload();
	const log = logger.new() as Logger;
	OS.add_logger(log);
	let stopped = false;
	return {
		get lines(): string[] {
			return Array.from(log.get('errors') as string[]);
		},
		stop(): void {
			if (stopped) return;
			stopped = true;
			OS.remove_logger(log);
		},
	};
}
