import ImportedStatically from '#test/imported-statically';
import { DirAccess, evaluate_ahead, FileAccess, ProjectSettings, ResourceLoader, Script } from 'godot';
import Bunny from './bunny.ts';
import { check, equal, inExport, onTarget, onWeb, skip, withLog, withLoggedErrors } from './check.ts';

export async function moduleTests(): Promise<void> {
	onTarget('import.meta.url is the script path', {
		native: () => equal('import.meta.url is the script path', import.meta.url, 'res://src/module-tests.ts'),
		web: () => check('import.meta.url is the script\'s page URL', import.meta.url.endsWith('/scripts/src/module-tests.ts'), import.meta.url),
	});
	check('typescript/prelude ran before the suite', (globalThis as { typescriptPreludeRan?: boolean }).typescriptPreludeRan === true);
	const again = await import('./bunny.ts');
	check('a dynamic import gives the same module as a static one', again.default === Bunny);
	const later = await import('./modules/later.ts');
	check('import() loads a module that uses top-level await', later.arrived === true);
	onTarget('a script that uses top-level await is refused, with the reason', {
		native: () => {
			const [lateRefused, lateErrors] = withLoggedErrors('loading a script that uses top-level await', () => {
				const late = ResourceLoader.load('res://src/modules/late-script.ts');
				return late instanceof Script && !late.can_instantiate();
			});
			check('a script that uses top-level await is refused, with the reason', lateRefused);
			check('an evaluation error names the script', lateErrors.some((error) => error.startsWith('TypeScript: res://src/modules/late-script.ts: it, or a module it imports, uses top-level await')), lateErrors.join(' | '));
			const [importsLateRefused, importsLateErrors] = withLoggedErrors('loading a script that imports a module using top-level await', () => {
				const importsLate = ResourceLoader.load('res://src/modules/imports-later.ts');
				return importsLate instanceof Script && !importsLate.can_instantiate();
			});
			check('so is a script that imports a module using it', importsLateRefused);
			check('an evaluation error names the importing script', importsLateErrors.some((error) => error.startsWith('TypeScript: res://src/modules/imports-later.ts: ')), importsLateErrors.join(' | '));
		},
		// The browser evaluates the module, so its class loads once its import() settled (the page imported it at
		// start, from typescript/modules/evaluate_at_start).
		web: () => {
			const late = ResourceLoader.load('res://src/modules/late-script.ts');
			check('a script that uses top-level await loads on the web once its import settled', late instanceof Script && late.can_instantiate());
			const importsLate = ResourceLoader.load('res://src/modules/imports-later.ts');
			check('so does a script that imports a module using it', importsLate instanceof Script && importsLate.can_instantiate());
		},
	});
	let refused = '';
	const unknownName = 'not-a-module';
	try {
		await import(unknownName);
	} catch (error) {
		refused = error instanceof Error ? error.message : String(error);
	}
	onTarget('importing an unknown bare name names the rule', {
		native: () => check('importing an unknown bare name names the rule', refused.includes('import map'), refused),
		web: () => check('importing an unknown bare name fails with the browser\'s message, naming it', refused.includes(unknownName), refused),
	});
	await importsNameTheirTsFile();
	javaScriptIsNoScript();
	await excludedFilesAreNoScripts();
	tsconfigExcludesWhatTheProjectExcludes();
	importsAreDependencies();
	await modulesEvaluatedAhead();
	await leftOutModulesAreNotEvaluatedAhead();
	await modulesEvaluatedOtherwise();
	moduleListOutOfDate();
}

// The message of the import's rejection, or undefined when it resolved, so a rejection with no message still counts.
async function importRejection(specifier: string): Promise<string | undefined> {
	try {
		await import(specifier);
	} catch (error) {
		return error instanceof Error ? error.message : String(error);
	}
	return undefined;
}

// Nothing guesses an extension: an import without one, or naming a .js, is refused.
async function importsNameTheirTsFile(): Promise<void> {
	const extensionless = await importRejection('./bunny');
	const javascript = await importRejection('./stray/not-a-script.js');
	onTarget('an import without .ts is refused, naming the rule', {
		native: () => {
			check('an import without .ts is refused, naming the rule', extensionless?.includes('an import names its .ts file') === true, String(extensionless));
			check('so is an import of a .js', javascript?.includes('an import names its .ts file') === true, String(javascript));
		},
		// The export holds neither file, so the browser fails to fetch it. Each browser words that its own way, and
		// Safari's names no file, so only the rejection is checked.
		web: () => {
			check('an import without .ts fails on the web', extensionless !== undefined);
			check('so does an import of a .js', javascript !== undefined);
		},
	});
}

// test/src/stray/not-a-script.js: no loader takes a .js, and no export packs it.
function javaScriptIsNoScript(): void {
	const path = 'res://src/stray/not-a-script.js';
	const [loaded, errors] = withLoggedErrors('loading a .js file, which is not a script', () => ResourceLoader.load(path));
	check('a .js file is not a script', !ResourceLoader.exists(path) && !(loaded instanceof Script), errors.join(' | '));
}

// test/src/excluded/: files typescript/modules/exclude leaves out, each of which throws if evaluated. evaluate_at_start
// lists res://src/, so one evaluated ahead fails the run.
const EXCLUDED_TEST = 'res://src/excluded/node-only.test.ts';
const EXCLUDED_FIXTURE = 'res://src/excluded/__fixtures__/reads-a-file.ts';
const EXCLUDED_FIXTURE_RELATIVE = './excluded/__fixtures__/reads-a-file.ts';

async function excludedFilesAreNoScripts(): Promise<void> {
	check('ResourceLoader.exists refuses a file typescript/modules/exclude leaves out', !ResourceLoader.exists(EXCLUDED_TEST) && !ResourceLoader.exists(EXCLUDED_FIXTURE));
	const byPath = await importRejection(EXCLUDED_TEST);
	const relative = await importRejection(EXCLUDED_FIXTURE_RELATIVE);
	onTarget('importing an excluded file fails, naming the setting and its pattern', {
		native: () => {
			equal('importing an excluded file fails, naming the setting and its pattern', byPath,
				`import('${EXCLUDED_TEST}'): ${EXCLUDED_TEST} is not a script: typescript/modules/exclude leaves it out ("**/*.test.ts")`);
			equal('so does a relative import, naming the resolved path', relative,
				`import('${EXCLUDED_FIXTURE_RELATIVE}'): ${EXCLUDED_FIXTURE} is not a script: typescript/modules/exclude leaves it out ("**/__fixtures__/")`);
		},
		// The import map has no entry for an excluded file: the browser fails to fetch it, in words of its own that in
		// Safari name no file, so only the rejection is checked.
		web: () => {
			check('importing an excluded file fails on the web', byPath !== undefined);
			check('so does a relative import', relative !== undefined);
		},
	});
}

// test/src/dependencies/ and test/broken-imports/: a script's dependencies are the scripts it imports statically, then
// the worker modules it names with import.meta.resolve, read from its file.
function importsAreDependencies(): void {
	const dependencies = (path: string): string[] => Array.from(ResourceLoader.get_dependencies(`res://src/dependencies/${path}`));
	onTarget('a script lists the scripts it imports statically as its dependencies', {
		native: () => {
			equal('a script lists the scripts it imports statically as its dependencies', dependencies('lists-its-imports.ts'), [
				'res://imported/imported-statically.ts',
				'res://src/dependencies/by-path.ts',
				'res://src/dependencies/cycle-a.ts',
				'res://src/dependencies/helper.ts',
				'res://src/dependencies/reexported.ts',
				'res://src/dependencies/started.worker.ts',
			]);
			equal('a module in a cycle lists the other', dependencies('cycle-a.ts'), ['res://src/dependencies/cycle-b.ts']);
			equal('a missing file is listed, and a file typescript/modules/exclude leaves out is not',
				Array.from(ResourceLoader.get_dependencies('res://broken-imports/imports-missing-and-excluded.ts')),
				['res://src/dependencies/helper.ts', 'res://broken-imports/missing.ts']);
		},
		web: { skip: 'the pck\'s .ts files are empty, since the page runs each module from scripts/' },
	});
}

// Verifies that test/tsconfig.json excludes every pattern in typescript/modules/exclude plus *.worker.ts (checked
// separately by test/src/workers/tsconfig.json against godot-worker.d.ts).
function tsconfigExcludesWhatTheProjectExcludes(): void {
	const name = 'tsconfig.json\'s exclude is typescript/modules/exclude\'s and the worker modules';
	if (inExport()) return skip(name, 'an export holds no tsconfig.json');
	const tsconfig = JSON.parse(FileAccess.get_file_as_string('res://tsconfig.json')) as { exclude?: string[] };
	equal(name, [...Array.from(ProjectSettings.get_setting('typescript/modules/exclude') as string[]), '**/*.worker.ts'], tsconfig.exclude);
}

// A module under a folder typescript/modules/evaluate_at_start lists (res://src/), written after test/import.sh wrote
// the declarations file's module list: evaluated on demand, it warns that the list is out of date.
function moduleListOutOfDate(): void {
	const name = 'a module the module list lacks warns that the list is out of date';
	if (onWeb()) return skip(name, 'on the web: the page evaluates only the modules its export holds');
	if (inExport()) return skip(name, 'an export\'s res:// is read-only');
	const path = 'res://src/written-after-the-module-list.ts';
	const file = FileAccess.open(path, FileAccess.WRITE);
	file?.store_string("import { Node } from 'godot';\n\nexport default class WrittenAfterTheModuleList extends Node {}\n");
	file?.close();
	try {
		const [, log] = withLog(() => (ResourceLoader.load(path) as Script).can_instantiate());
		check(name, log.length === 1 && log[0]?.includes(`${path} was evaluated when Godot first needed it`) === true &&
			log[0]?.includes('The module list in res://.godot/typescript/declarations.json is out of date: open the project in the editor, or run godot --headless --editor --path <project> -- --write-declarations') === true, log.join(' | '));
	} finally {
		DirAccess.remove_absolute(path);
	}
}

// Each target's preset excludes the test project's TypeScript editor plugin, res://addons/ts_plugin/ (EXCLUDE_FILTERS
// in test/export/export-presets.ts). evaluate_ahead picks from the module list, which in an export holds only the
// modules the export shipped, so it must find none of the plugin's modules.
async function leftOutModulesAreNotEvaluatedAhead(): Promise<void> {
	const name = 'evaluate_ahead finds no module the export left out';
	if (!inExport()) return skip(name, 'only an export leaves res://addons/ts_plugin/ out');
	equal(name, await evaluate_ahead(['res://addons/ts_plugin/']), { evaluated: [], failed: {} });
}

// A module the engine evaluated other than ahead (as another's static import, or through import()) counts as
// evaluated on every target: its script loads, with no warning.
async function modulesEvaluatedOtherwise(): Promise<void> {
	const [statically, staticLog] = withLog(() => {
		const script = ResourceLoader.load('res://imported/imported-statically.ts') as Script;
		const node = new ImportedStatically();
		const loaded = script.can_instantiate() && node.get_script() === script;
		node.free();
		return loaded;
	});
	check('a script a start module imports statically, through a bare name, loads with no warning', statically && staticLog.length === 0, staticLog.join(' | '));
	await import('../imported/imported-later.ts');
	const [later, laterLog] = withLog(() => (ResourceLoader.load('res://imported/imported-later.ts') as Script).can_instantiate());
	check('a script import() evaluated loads with no warning', later && laterLog.length === 0, laterLog.join(' | '));
}

// test/ahead/ is outside typescript/modules/evaluate_at_start (res://src/): its script is evaluated on demand first,
// then evaluate_ahead evaluates the folder from the module manifest.
async function modulesEvaluatedAhead(): Promise<void> {
	const onDemand = 'res://ahead/on-demand.ts';
	await onTarget('a script evaluated on demand warns once', {
		native: () => {
			const [, firstLog] = withLog(() => (ResourceLoader.load(onDemand) as Script).can_instantiate());
			const warnings = firstLog.filter((line) => line.includes('was evaluated when Godot first needed it'));
			check('a script evaluated on demand warns once', warnings.length === 1 && warnings[0]?.includes(onDemand) === true, firstLog.join(' | '));
			check('naming the folder setting to list it in', warnings[0]?.includes('list its folder in typescript/modules/evaluate_at_start') === true, firstLog.join(' | '));
			const [, secondLog] = withLog(() => (ResourceLoader.load(onDemand) as Script).can_instantiate());
			check('and not again', !secondLog.some((line) => line.includes('was evaluated when Godot first needed it')), secondLog.join(' | '));
		},
		// The page can't evaluate a module when Godot asks for its script: the load fails with the same advice.
		web: () => {
			const [instantiable, errors] = withLoggedErrors('loading a script that was not evaluated ahead', () => (ResourceLoader.load(onDemand) as Script).can_instantiate());
			check('a script not evaluated ahead fails to load on the web, naming the fix', !instantiable && errors.some((error) => error.includes(onDemand) && error.includes('evaluate_ahead')), errors.join(' | '));
		},
	});
	const [evaluating, aheadLog] = withLog(() => evaluate_ahead(['res://ahead/']));
	const evaluated = await evaluating;
	equal('evaluate_ahead evaluates the folder, a module evaluated already included', evaluated.evaluated, ['res://ahead/on-demand.ts', 'res://ahead/plain.ts']);
	check('a module that throws is reported with its message', evaluated.failed['res://ahead/throws-at-load.ts']?.includes('thrown at load, on purpose') === true, JSON.stringify(evaluated.failed));
	check('quietly when typescript/modules/expected_to_fail lists it', aheadLog.length === 0, aheadLog.join(' | '));
	await onTarget('a script not evaluated ahead loads once evaluate_ahead evaluated it', {
		native: () => undefined,
		web: () => {
			const [reloaded, reloadErrors] = withLog(() => ResourceLoader.load(onDemand, '', ResourceLoader.CACHE_MODE_IGNORE) as Script);
			check('a script not evaluated ahead loads once evaluate_ahead evaluated it', reloaded.can_instantiate(), reloadErrors.join(' | '));
		},
	});
	const plain = await import('../ahead/plain.ts');
	check('import() after evaluate_ahead gets the module it evaluated', plain.evaluations === 1, String(plain.evaluations));
}
