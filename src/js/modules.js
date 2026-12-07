// evaluate_ahead: a game's modules evaluated before its scenes need them, from the module manifest (the declarations
// file's `modules`; G.$module_manifest gives it with typescript/modules/expected_to_fail). The web can't evaluate a
// module at the moment Godot asks for a script, so every target evaluates them first.
{
	const messageOf = (error) => (error instanceof Error ? error.message : String(error));
	// import(), or the web page's own (G.$import_module), which tries a fetch the browser aborted again.
	const importModule = (path) => (G.$import_module ? G.$import_module(path) : import(path));
	G.evaluate_ahead = async (prefixes) => {
		const { modules, expected_to_fail } = G.$module_manifest();
		const expected = new Set(expected_to_fail);
		// The rule of folders_and_files_name (src/shared/script_files.cpp): an entry ending in "/" names a folder.
		const chosen = modules.filter((path) => prefixes.some((prefix) => (prefix.endsWith('/') ? path.startsWith(prefix) : path === prefix)));
		// Every import() starts before any is awaited: natively each module evaluates during its import() call, and
		// awaiting them one by one would spread them over a frame each.
		const settled = await Promise.allSettled(chosen.map(importModule));
		const evaluated = [];
		const failed = {};
		settled.forEach((result, at) => {
			const path = chosen[at];
			if (result.status === 'fulfilled') {
				evaluated.push(path);
				return;
			}
			failed[path] = messageOf(result.reason);
			if (!expected.has(path)) G.push_error(`TypeScript: ${path} did not evaluate: ${result.reason?.stack ?? failed[path]}`);
		});
		return { evaluated, failed };
	};
}
