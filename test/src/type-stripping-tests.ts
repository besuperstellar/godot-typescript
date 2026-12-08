import { DirAccess, FileAccess, ResourceLoader, Script } from 'godot';
import Bunny from './bunny.ts';
import { check, inExport, onTarget, onWeb, skip, withLoggedErrors } from './check.ts';
import { thrown } from './positions.ts';

const WRITTEN = 'user://type-stripping';

// Loads a script written to user:// and asks whether it can instantiate, which compiles it; returns the errors logged.
function loadWritten(name: string, lines: readonly string[], cause: string): [boolean, string[]] {
	DirAccess.make_dir_recursive_absolute(WRITTEN);
	const path = `${WRITTEN}/${name}`;
	const file = FileAccess.open(path, FileAccess.WRITE);
	file?.store_string(lines.join('\n'));
	file?.close();
	return withLoggedErrors(cause, () => {
		const script = ResourceLoader.load(path, '', ResourceLoader.CACHE_MODE_IGNORE);
		return script instanceof Script && script.can_instantiate();
	});
}

export async function typeStrippingTests(): Promise<void> {
	// A variable: tsc cannot resolve a res:// literal.
	const bunnyPath = 'res://src/bunny.ts';
	const bunny = await import(bunnyPath);
	check('import() of a res:// .ts gives the statically imported module', bunny.default === Bunny);

	let stack = '';
	try {
		thrown(1, ['two']);
	} catch (error) {
		stack = error instanceof Error ? String(error.stack) : String(error);
	}
	onTarget('a stack names the .ts line and column the error was thrown at', {
		native: () => check('a stack names the .ts line and column the error was thrown at', stack.includes('res://src/positions.ts:3:102'), stack),
		// Engines point at different parts of the thrown expression: V8 and SpiderMonkey at its `new` (column 102),
		// JavaScriptCore at its `(` (111). Any column from the `throw` (96) to the line's end (161) still shows the
		// types before it were blanked: they are 48 columns, so a stripper that removed them would put it left of 96.
		web: () => {
			const [, line, column] = /\/scripts\/src\/positions\.ts:(\d+):(\d+)/.exec(stack) ?? [];
			check('a stack names the .ts line and column the error was thrown at, by its page URL', line === '3' && Number(column) >= 96 && Number(column) <= 161, stack);
		},
	});

	const [refusedInstantiates, refusedErrors] = loadWritten('refused-enum.ts', ['const before = 1;', 'enum Refused { A }', 'export default before;', ''], 'a .ts using enum, which strip-only refuses');
	check('a refused .ts cannot instantiate', !refusedInstantiates);
	if (onWeb()) {
		skip('an export has no type stripper to strip a .ts it did not export', 'on the web: the page runs only the modules its export holds');
	} else if (inExport()) {
		check('an export has no type stripper to strip a .ts it did not export', refusedErrors.some((error) => error.startsWith(`TypeScript: ${WRITTEN}/refused-enum.ts: no type stripper: `) && error.includes('amaro.wasm is missing')), refusedErrors.join(' | '));
	} else {
		check('a refused .ts names its file, line and column', refusedErrors.some((error) => error.startsWith(`TypeScript: ${WRITTEN}/refused-enum.ts:2:1: `) && error.includes('enum')), refusedErrors.join(' | '));
	}

	check('a .d.ts is no resource', !ResourceLoader.exists('res://src/type-only.d.ts'));

	if (inExport()) {
		skip('a V8 syntax error names its file, line and column', 'an export has no type stripper for a .ts it did not export');
	} else {
		const [syntaxInstantiates, syntaxErrors] = loadWritten('syntax-error.ts', ['// A decorator: amaro passes it through, and V8 cannot parse it.', 'const inspect = (value: unknown): unknown => value;', '@inspect class Decorated {}', 'export default Decorated;', ''], 'a .ts with syntax V8 refuses');
		check('a .ts V8 cannot parse cannot instantiate', !syntaxInstantiates);
		check('a V8 syntax error names its file, line and column', syntaxErrors.some((error) => error.startsWith(`TypeScript: ${WRITTEN}/syntax-error.ts:3:1: SyntaxError: `)), syntaxErrors.join(' | '));
	}
}
