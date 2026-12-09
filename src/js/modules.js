// evaluate_ahead: a game's modules evaluated before its scenes need them, from the module manifest (the declarations
// file's `modules` and the mounted packs'; G.$module_manifest gives it with typescript/modules/expected_to_fail). The
// web can't evaluate a module at the moment Godot asks for a script, so every target evaluates them first.
// add_pack_modules: a mounted pack's modules joined to the manifest and evaluated the same way.
{
	const messageOf = (error) => (error instanceof Error ? error.message : String(error));
	// import(), or the web page's own (G.$import_module), which tries a fetch the browser aborted again, and counts the
	// module at res:// path evaluated only once it has registered itself.
	const importModule = (path, specifier) => (G.$import_module ? G.$import_module(path, specifier) : import(specifier));
	// Imports each module by specifier_of(path) and resolves with { evaluated, failed } by res:// path. The page wraps
	// it (src/page/js/page.js), so evaluate_ahead and add_pack_modules call it through G.
	G.$evaluate_modules = async (paths, specifier_of) => {
		const expected = new Set(G.$module_manifest().expected_to_fail);
		// Every import() starts before any is awaited: natively each module evaluates during its import() call, and
		// awaiting them one by one would spread them over a frame each.
		const settled = await Promise.allSettled(paths.map((path) => importModule(path, specifier_of(path))));
		const evaluated = [];
		const failed = {};
		settled.forEach((result, at) => {
			const path = paths[at];
			if (result.status === 'fulfilled') {
				evaluated.push(path);
				return;
			}
			failed[path] = messageOf(result.reason);
			if (!expected.has(path)) G.push_error(`TypeScript: ${path} did not evaluate: ${result.reason?.stack ?? failed[path]}`);
		});
		return { evaluated, failed };
	};
	G.evaluate_ahead = async (prefixes) => {
		const { modules } = G.$module_manifest();
		// The rule of folders_and_files_name (src/shared/script_files.cpp): an entry ending in "/" names a folder.
		const chosen = modules.filter((path) => prefixes.some((prefix) => (prefix.endsWith('/') ? path.startsWith(prefix) : path === prefix)));
		return G.$evaluate_modules(chosen, (path) => path);
	};
	// Natively a pack's module is imported by its res:// path, so the options' scripts_url goes unused. The page replaces
	// this with its own, which imports them from scripts_url (src/page/js/page.js).
	G.add_pack_modules = async (pack) => G.$evaluate_modules(G.$add_pack_modules(pack), (path) => path);
}
