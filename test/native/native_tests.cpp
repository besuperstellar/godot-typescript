// The host tests: the extension's std-only decisions, run without Godot or V8 (make test).
//
//   typescript-native-tests
//     runs the cases below, printing "[native-test] ok|FAIL <name>" and an end line; exits 1 when one failed.
//   typescript-native-tests module-exclusion include|exclude <pattern>
//     reads res:// paths, one a line, and prints "<path>\tscript", "<path>\tinclude" or "<path>\texclude\t<pattern>"
//     for each, with the pattern as the setting's only one. compare_patterns.mjs compares that with TypeScript.
//   typescript-native-tests scan-imports
//     reads file paths, one a line, and prints {"file": <path>, "imports": [<specifier>, …], "type_only": […]} for
//     each, one a line: the specifiers scan_static_imports finds, in order, type-only ones apart. compare_imports.mjs
//     compares the first with V8's module requests, and the second with TypeScript's parser.

#include <algorithm>
#include <cstdio>
#include <fstream>
#include <iostream>
#include <map>
#include <optional>
#include <set>
#include <sstream>
#include <string>
#include <variant>
#include <vector>

#include "extension_files.h"
#include "file_system_pass.h"
#include "import_closure.h"
#include "import_rewrites.h"
#include "import_scanner.h"
#include "module_patterns.h"
#include "module_settings.h"
#include "pack_export.h"
#include "web_modules.h"

namespace {

int passed = 0;
int failed = 0;

void check(const std::string& name, bool condition, const std::string& detail = std::string()) {
	if (condition) {
		passed += 1;
		std::printf("[native-test] ok %s\n", name.c_str());
		return;
	}
	failed += 1;
	std::printf("[native-test] FAIL %s%s\n", name.c_str(), detail.empty() ? "" : (" (" + detail + ")").c_str());
}

std::string joined(const std::vector<std::string>& strings) {
	std::string text;
	for (const std::string& string : strings) text += (text.empty() ? "" : ", ") + string;
	return "[" + text + "]";
}

jsb::ModuleSettings settings_of(std::vector<std::string> include, std::vector<std::string> exclude) {
	jsb::ModuleSettings settings;
	settings.include = std::move(include);
	settings.exclude = std::move(exclude);
	return settings;
}

std::string exclusion_text(const std::optional<jsb::ModuleExclusion>& exclusion) {
	if (!exclusion) return "script";
	return exclusion->setting == jsb::ModuleSetting::Include ? "include" : "exclude\t" + exclusion->pattern;
}

void check_patterns() {
	check("res:// names every file", jsb::module_pattern_matches("res://", "a/b/c.ts"));
	check("an empty pattern names every file", jsb::module_pattern_matches("", "c.ts"));
	check("res:// is optional on a pattern", jsb::module_pattern_matches("res://**/*.test.ts", "c.test.ts") && jsb::module_pattern_matches("**/*.test.ts", "c.test.ts"));
	check("a trailing / names a folder and everything in it", jsb::module_pattern_matches("src/", "src/a.ts") && jsb::module_pattern_matches("src/", "src/deep/b.ts"));
	check("a trailing / names no file of that name", !jsb::module_pattern_matches("src/", "src"));
	check("a folder pattern names no folder that only starts with it", !jsb::module_pattern_matches("src/", "srcs/a.ts"));
	check("a pattern without / that matches a folder names everything in it", jsb::module_pattern_matches("**/__fixtures__", "a/__fixtures__/n/x.ts"));
	check("matching is case-sensitive", !jsb::module_pattern_matches("**/*.Test.ts", "a/c.test.ts") && !jsb::module_pattern_matches("SRC/", "src/a.ts"));
	check("* stays within a folder", !jsb::module_pattern_matches("src/*.ts", "src/deep/a.ts") && jsb::module_pattern_matches("src/*.ts", "src/a.ts"));
	check("? is one character, not one byte", jsb::module_pattern_matches("?.ts", "\xC3\xA9.ts") && !jsb::module_pattern_matches("??.ts", "\xC3\xA9.ts"));
	check("? never matches /", !jsb::module_pattern_matches("a?b.ts", "a/b.ts"));
}

void check_module_exclusion() {
	jsb::ModuleSettings defaults;
	check("the default settings keep every .ts", !jsb::module_exclusion("res://a/b.ts", defaults));
	jsb::ModuleSettings settings = settings_of({"res://src/", "main.ts"}, {"**/*.test.ts", "**/*.ts", "**/__fixtures__/"});
	check("a path no include pattern names is left out by include", exclusion_text(jsb::module_exclusion("res://other/a.ts", settings)) == "include");
	check("the first exclude pattern that names a path is the one given", exclusion_text(jsb::module_exclusion("res://src/a.test.ts", settings)) == "exclude\t**/*.test.ts");
	check("an exclude pattern is given as written, res:// and all",
			exclusion_text(jsb::module_exclusion("res://a.ts", settings_of({"res://"}, {"res://*.ts"}))) == "exclude\tres://*.ts");
	check("include is applied before exclude", exclusion_text(jsb::module_exclusion("res://other/a.test.ts", settings)) == "include");
	check("a path outside res:// is never left out", !jsb::module_exclusion("user://a.test.ts", settings) && !jsb::module_exclusion("user://a.ts", settings_of({"src/"}, {})));
	check("no include pattern leaves out everything", exclusion_text(jsb::module_exclusion("res://a.ts", settings_of({}, {}))) == "include");
}

void check_script_file_kind() {
	jsb::ModuleSettings settings = settings_of({"res://"}, {"**/*.test.ts", "**/*.d.ts"});
	check("a .ts the settings keep is TypeScript", jsb::script_file_kind("res://a.ts", settings) == jsb::ScriptFileKind::TypeScript);
	check("a .ts the settings leave out is ExcludedTypeScript", jsb::script_file_kind("res://a.test.ts", settings) == jsb::ScriptFileKind::ExcludedTypeScript);
	check("a .d.ts is TypeDeclaration, whatever the settings", jsb::script_file_kind("res://a.d.ts", settings) == jsb::ScriptFileKind::TypeDeclaration);
	check("the extension's case doesn't matter", jsb::script_file_kind("res://A.TS", settings) == jsb::ScriptFileKind::TypeScript && jsb::script_file_kind("res://a.D.Ts", settings) == jsb::ScriptFileKind::TypeDeclaration);
	check("a .js is Other", jsb::script_file_kind("res://a.js", settings) == jsb::ScriptFileKind::Other);
}

void check_file_system_pass() {
	jsb::ModuleSettings settings = settings_of({"res://"}, {"**/*.test.ts"});
	std::vector<godot::TsFileInFileSystem> files = {
		{"res://script.ts", "TypeScript", true},           // agrees
		{"res://now-excluded.test.ts", "TypeScript", true}, // typed under settings without the exclude
		{"res://now-script.ts", "", true},                  // untyped under settings that left it out
		{"res://excluded.test.ts", "", true},               // agrees, with a leftover .uid
		{"res://excluded-clean.test.ts", "", false},        // agrees, no .uid
		{"res://types.d.ts", "", false},                    // agrees
	};
	godot::FileSystemPass pass = godot::plan_file_system_pass(files, settings, true, {});
	check("the pass updates each .ts whose cached type disagrees, in both directions",
			pass.to_update == std::vector<std::string>{"res://now-excluded.test.ts", "res://now-script.ts"}, joined(pass.to_update));
	check("the pass finds each excluded .ts's leftover .uid",
			pass.leftover_uid_files == std::vector<std::string>{"res://now-excluded.test.ts.uid", "res://excluded.test.ts.uid"}, joined(pass.leftover_uid_files));
	godot::FileSystemPass rescan = godot::plan_file_system_pass(files, settings, false, {});
	check("a changed scan hash updates every .ts", rescan.to_update.size() == files.size(), joined(rescan.to_update));
	check("a pass over agreeing types updates nothing", godot::plan_file_system_pass({files[0], files[3], files[5]}, settings, true, {}).to_update.empty());
}

void check_plugin_scripts_left_out() {
	jsb::ModuleSettings settings = settings_of({"res://src/", "res://addons/kept/"}, {"**/*.test.ts"});
	std::vector<std::string> plugin_scripts = {"res://addons/kept/plugin.ts", "res://addons/left_out/plugin.ts", "res://addons/kept/plugin.test.ts",
		"res://addons/gdscript/plugin.gd"};
	godot::FileSystemPass pass = godot::plan_file_system_pass({}, settings, true, plugin_scripts);
	check("the pass lists each plugin script the module settings leave out, and no script of another language",
			pass.plugin_scripts_left_out == std::vector<std::string>{"res://addons/left_out/plugin.ts", "res://addons/kept/plugin.test.ts"}, joined(pass.plugin_scripts_left_out));
	check("a pass with every plugin script kept lists none", godot::plan_file_system_pass({}, settings, true, {plugin_scripts[0], plugin_scripts[3]}).plugin_scripts_left_out.empty());
	std::string one = godot::plugin_scripts_left_out_warning({"res://addons/left_out/plugin.ts"}, settings);
	check("the warning names a plugin include leaves out, and the folder to add to include",
			one == "TypeScript: Godot can't load an editor plugin whose script the module settings leave out. res://addons/left_out/plugin.ts: "
				   "typescript/modules/include leaves it out; add \"res://addons/left_out/\" to it.", one);
	std::string two = godot::plugin_scripts_left_out_warning(pass.plugin_scripts_left_out, settings);
	check("and a plugin exclude leaves out, with the pattern", two.starts_with("TypeScript: Godot can't load editor plugins ") &&
			two.ends_with(" res://addons/kept/plugin.test.ts: typescript/modules/exclude leaves it out (\"**/*.test.ts\"); take that pattern out of it."), two);
}

void check_leftover_uid_warning() {
	std::string one = godot::leftover_uid_warning({"res://a.test.ts.uid"});
	check("the warning names one .uid file", one == "TypeScript: 1 .uid file belongs to a .ts typescript/modules/include or exclude leaves out: res://a.test.ts.uid. "
			"Godot keeps their uids registered and ships them in exports' uid caches. Delete these .uid files.", one);
	std::vector<std::string> seven;
	for (int at = 1; at <= 7; ++at) seven.push_back("res://" + std::to_string(at) + ".test.ts.uid");
	std::string many = godot::leftover_uid_warning(seven);
	check("the warning counts them and names five", many.starts_with("TypeScript: 7 .uid files belong") && many.find("res://5.test.ts.uid, and 2 more. ") != std::string::npos &&
			many.find("res://6.test.ts.uid") == std::string::npos, many);
}

// The specifiers of the module requests (type_only false) or of the type-only imports (true).
std::vector<std::string> specifiers(const std::string& text, bool type_only = false) {
	std::vector<std::string> found;
	for (const jsb::ScannedImport& scanned : jsb::scan_static_imports(text))
		if (scanned.type_only == type_only) found.push_back(scanned.specifier);
	return found;
}

void check_scanned(const std::string& name, const std::string& text, const std::vector<std::string>& expected,
		const std::vector<std::string>& expected_type_only = {}) {
	std::vector<std::string> found = specifiers(text);
	std::vector<std::string> type_only = specifiers(text, true);
	check(name, found == expected && type_only == expected_type_only, joined(found) + " type-only " + joined(type_only));
}

void check_import_scanner() {
	check_scanned("every form of static import and re-export is found, in order",
			"import './a.ts';\nimport b from \"./b.ts\";\nimport * as c from './c.ts';\nimport d, { e as f } from './d.ts';\n"
			"export * from './e.ts';\nexport { g } from './f.ts';\nexport * as h from './g.ts';\n",
			{"./a.ts", "./b.ts", "./c.ts", "./d.ts", "./e.ts", "./f.ts", "./g.ts"});
	check_scanned("type-only imports and re-exports make no request, and are marked type-only",
			"import type { A } from './a.ts';\nexport type { B } from './b.ts';\nexport type * from './c.ts';\nimport type D from './d.ts';\n"
			"import type * as E from './e.ts';\nexport type * as F from './f.ts';\nimport type from from './g.ts';\n",
			{}, {"./a.ts", "./b.ts", "./c.ts", "./d.ts", "./e.ts", "./f.ts", "./g.ts"});
	check_scanned("a type alias and an import-equals name no module", "export type X = 1;\nimport type Y = require('./y.ts');\nimport type = require('./z.ts');\n", {});
	check_scanned("an import with only inline type names is a request", "import { type A } from './a.ts';\n", {"./a.ts"});
	check_scanned("import(), import.meta and a member named import are left out",
			"const m = import('./a.ts');\nconst u = import.meta.url;\no.import('./b.ts');\n", {});
	check_scanned("comments, strings, templates and regular expressions are skipped",
			"// import './a.ts';\n/* import './b.ts'; */\nconst s = \"import './c.ts'\";\nconst t = `${`import './d.ts'`}`;\nconst r = /import '.\\/e.ts'/;\nimport './f.ts';\n",
			{"./f.ts"});
	check_scanned("imports inside a block, a class or declare module are left out",
			"if (x) { import('./a.ts'); }\ndeclare module 'm' { import b from './b.ts'; }\nimport './c.ts';\n", {"./c.ts"});
	check_scanned("a / after a ) divides, and a / after a block's } starts a regular expression",
			"const d = (4) / 2; import './a.ts';\nfunction f() {}\n/'/.test(\"'\"); import './b.ts';\n", {"./a.ts", "./b.ts"});
	check_scanned("every occurrence is returned", "import './a.ts';\nimport { b } from './a.ts';\n", {"./a.ts", "./a.ts"});
	check_scanned("an escape in a specifier is decoded", "import './\\u0061.ts';\n", {"./a.ts"});
	check_scanned("a binding named type or from is a binding", "import type from './a.ts';\nimport from from './b.ts';\nimport type, { c } from './c.ts';\n",
			{"./a.ts", "./b.ts", "./c.ts"});
	std::string text = "import {\n\tx,\n} from\n\t\"./x.ts\";\nexport * from '\xC3\xA9.ts';\n";
	std::vector<jsb::ScannedImport> scanned = jsb::scan_static_imports(text);
	check("a literal's range is its bytes, quotes included",
			scanned.size() == 2 && text.substr(scanned[0].literal_begin, scanned[0].literal_end - scanned[0].literal_begin) == "\"./x.ts\"" &&
					text.substr(scanned[1].literal_begin, scanned[1].literal_end - scanned[1].literal_begin) == "'\xC3\xA9.ts'");
}

// A module graph for import_closure: each module's imports, and the modules missing from it.
struct Graph {
	std::map<std::string, std::vector<std::string>> modules;
	std::vector<std::string>* read = nullptr; // when set, each module imports_of was asked about

	std::optional<std::vector<std::string>> imports_of(const std::string& path) const {
		if (read != nullptr) read->push_back(path);
		auto found = modules.find(path);
		if (found == modules.end()) return std::nullopt;
		return found->second;
	}

	godot::ImportClosure closure(const std::vector<std::string>& roots, const std::set<std::string>& provided_elsewhere = {}, const std::set<std::string>& added = {}) const {
		return godot::import_closure(
				roots, [this](const std::string& path) { return imports_of(path); },
				[&provided_elsewhere](const std::string& path) { return provided_elsewhere.contains(path); }, added);
	}
};

std::vector<std::string> paths_of(const std::vector<godot::ImportedModule>& modules) {
	std::vector<std::string> paths;
	for (const godot::ImportedModule& module : modules) paths.push_back(module.path);
	return paths;
}

std::string missing_text(const std::vector<godot::ImportedModule>& missing) {
	std::vector<std::string> lines;
	for (const godot::ImportedModule& module : missing) lines.push_back(module.path + " from " + (module.importer.empty() ? "(root)" : module.importer));
	return joined(lines);
}

void check_import_closure() {
	Graph graph;
	graph.modules = {
		{"res://main.ts", {"res://a.ts", "res://b.ts"}},
		{"res://a.ts", {"res://shared.ts"}},
		{"res://b.ts", {"res://shared.ts", "res://missing.ts"}},
		{"res://shared.ts", {}},
		{"res://cycle-a.ts", {"res://cycle-b.ts"}},
		{"res://cycle-b.ts", {"res://cycle-a.ts"}},
		{"res://unreached.ts", {}},
	};
	std::vector<std::string> read;
	graph.read = &read;
	godot::ImportClosure closure = graph.closure({"res://main.ts"});
	check("the closure holds the root, then each module it reaches, once",
			paths_of(closure.modules) == std::vector<std::string>{"res://main.ts", "res://a.ts", "res://b.ts", "res://shared.ts"}, joined(paths_of(closure.modules)));
	check("a module reached twice is read once", std::count(read.begin(), read.end(), "res://shared.ts") == 1, joined(read));
	check("a missing import is reported with its importer, and not added", missing_text(closure.missing) == "[res://missing.ts from res://b.ts]", missing_text(closure.missing));
	graph.read = nullptr;
	godot::ImportClosure cycle = graph.closure({"res://cycle-a.ts"});
	check("a cycle ends", paths_of(cycle.modules) == std::vector<std::string>{"res://cycle-a.ts", "res://cycle-b.ts"}, joined(paths_of(cycle.modules)));
	godot::ImportClosure filtered = graph.closure({"res://main.ts"}, {"res://a.ts", "res://missing.ts"});
	check("a module provided elsewhere is left out, with what only it reaches",
			paths_of(filtered.modules) == std::vector<std::string>{"res://main.ts", "res://b.ts", "res://shared.ts"} && filtered.missing.empty(), joined(paths_of(filtered.modules)));
	godot::ImportClosure root_filtered = graph.closure({"res://a.ts"}, {"res://a.ts"});
	check("provided_elsewhere doesn't apply to a root, which Godot chose", paths_of(root_filtered.modules) == std::vector<std::string>{"res://a.ts", "res://shared.ts"}, joined(paths_of(root_filtered.modules)));
	godot::ImportClosure later = graph.closure({"res://b.ts"}, {}, {"res://main.ts", "res://a.ts", "res://shared.ts"});
	check("a module an earlier call added is neither added nor read again", paths_of(later.modules) == std::vector<std::string>{"res://b.ts"}, joined(paths_of(later.modules)));
	check("an added root gives nothing", graph.closure({"res://a.ts"}, {}, {"res://a.ts"}).modules.empty());
	godot::ImportClosure missing_root = graph.closure({"res://missing.ts"});
	check("a root that doesn't exist is reported with no importer", missing_root.modules.empty() && missing_text(missing_root.missing) == "[res://missing.ts from (root)]", missing_text(missing_root.missing));
	check("each module reached carries the module that imports it",
			closure.modules.size() == 4 && closure.modules[0].importer.empty() && closure.modules[1].importer == "res://main.ts" && closure.modules[3].importer == "res://a.ts");

	// The predicate of each export kind, as TypeScriptExportPlugin::provided_elsewhere builds it.
	godot::ModuleFingerprints main_build = {{"res://shared.ts", "f-shared"}, {"res://a.ts", "f-a"}};
	godot::ImportClosure pack = godot::import_closure({"res://main.ts"}, [&graph](const std::string& path) { return graph.imports_of(path); },
			[&main_build](const std::string& path) { return main_build.contains(path); }, {});
	check("a pack's closure leaves out the main build's modules, and doesn't follow them",
			paths_of(pack.modules) == std::vector<std::string>{"res://main.ts", "res://b.ts"} && missing_text(pack.missing) == "[res://missing.ts from res://b.ts]", joined(paths_of(pack.modules)));
	std::vector<std::string> filters = {"res://a.ts"};
	godot::ImportClosure main = godot::import_closure({"res://main.ts"}, [&graph](const std::string& path) { return graph.imports_of(path); },
			[&filters](const std::string& path) { return std::find(filters.begin(), filters.end(), path) != filters.end(); }, {});
	check("a main build's closure leaves out what its preset excludes, and still carries the rest",
			paths_of(main.modules) == std::vector<std::string>{"res://main.ts", "res://b.ts", "res://shared.ts"}, joined(paths_of(main.modules)));
}

std::string choice_text(const godot::ExportKindChoice& choice) {
	if (std::holds_alternative<godot::MainBuildExport>(choice)) return "main build";
	if (const godot::ExportKindRefusal* refusal = std::get_if<godot::ExportKindRefusal>(&choice)) return "refused: " + refusal->message;
	const godot::PackExportChoice& pack = std::get<godot::PackExportChoice>(choice);
	return "pack " + pack.name + " from " + pack.fingerprints_path + " (" + pack.missing_fix + ")";
}

void check_export_kind() {
	check("no pack option makes a main build", choice_text(godot::choose_export_kind("", "", "/out/game.zip")) == "main build");
	std::string from_preset = choice_text(godot::choose_export_kind("Android", "", "/out/levels.pck"));
	check("typescript/pack/main_preset makes a pack named for its .pck, reading the preset's fingerprints in the project",
			from_preset == "pack levels from res://.godot/typescript/main-builds/Android.json (export the preset Android first)", from_preset);
	std::string from_file = choice_text(godot::choose_export_kind("", "/releases/game.typescript-fingerprints.json", "/out/Levels.v2.ZIP"));
	check("typescript/pack/main_fingerprints makes a pack, named for its .zip, reading that file",
			from_file.starts_with("pack Levels.v2 from /releases/game.typescript-fingerprints.json (set typescript/pack/main_fingerprints to "), from_file);
	std::string both = choice_text(godot::choose_export_kind("Android", "/releases/game.typescript-fingerprints.json", "/out/levels.pck"));
	check("both options set refuse the export, naming both", both.starts_with("refused: typescript/pack/main_preset and typescript/pack/main_fingerprints are both set"), both);
	std::string whole = choice_text(godot::choose_export_kind("Android", "", "/out/index.html"));
	check("a pack exported as a whole game is refused", whole.starts_with("refused: a pack preset exports a .pck or a .zip") && whole.ends_with("not index.html"), whole);
	check("a preset's name becomes a file name", jsb::main_build_fingerprints_path("Web: a/b") == "res://.godot/typescript/main-builds/Web_ a_b.json");
	check("the fingerprints beside an export replace its extension",
			jsb::fingerprints_beside_export("/out/v1.2/index.html") == "/out/v1.2/index.typescript-fingerprints.json" &&
					jsb::fingerprints_beside_export("/out/v1.2/game") == "/out/v1.2/game.typescript-fingerprints.json");
	check("a module's fingerprint and pack entry sit under its path",
			jsb::fingerprint_path("res://src/a.ts") == "res://.godot/typescript/fingerprints/src/a.ts" &&
					jsb::pack_entry_path("levels", "res://pack/b.ts") == "res://.godot/typescript/packs/levels/pack/b.ts.json" &&
					jsb::pack_header_path("levels") == "res://.godot/typescript/packs/levels.json");
	check("a fingerprint file's path gives its module back", jsb::fingerprint_module(jsb::fingerprint_path("res://src/a.ts")) == "res://src/a.ts" &&
			!jsb::fingerprint_module("res://.godot/typescript/fingerprints/") && !jsb::fingerprint_module("res://src/a.ts") &&
			!jsb::fingerprint_module(jsb::pack_entry_path("levels", "res://pack/b.ts")));
	std::vector<std::string> main_build = jsb::main_build_modules({jsb::fingerprint_path("res://src/b.ts"), jsb::pack_header_path("levels"),
			jsb::fingerprint_path("res://a.ts"), jsb::pack_entry_path("levels", "res://pack/b.ts"), jsb::fingerprint_path("res://src/a/c.ts")});
	check("the main build's modules are its fingerprint files' modules, sorted, and no other file's",
			main_build == std::vector<std::string>{"res://a.ts", "res://src/a/c.ts", "res://src/b.ts"}, joined(main_build));
	check("the fingerprinted text starts with amaro's version", godot::fingerprint_text("1.1.9", "x;\n") == "amaro 1.1.9\nx;\n");
}

std::string staleness_of(const jsb::ExtensionFileStamp& found, const jsb::ExtensionFileStamp& expected) {
	std::optional<jsb::Staleness> staleness = jsb::declarations_staleness(found, expected);
	return staleness ? jsb::staleness_text(*staleness) : "current";
}

void check_declarations_staleness() {
	jsb::ExtensionFileStamp current{"godot-typescript-declarations/1", "layer", "settings"};
	check("a file with this build's format and hashes is current", staleness_of(current, current) == "current");
	check("another format is reported before the hashes, which it may not have",
			staleness_of({"godot-typescript-main-build-fingerprints/1", "other", "other"}, current) == "is in another format");
	check("another layer hash is another build of the extension", staleness_of({current.format, "other", current.settings}, current) == "was written by another build of the extension");
	check("another settings hash is other settings", staleness_of({current.format, current.layer, "other"}, current) == "was written for other typescript/imports or another prelude");
	check("a missing stamp is another format", staleness_of({}, current) == "is in another format");
}

std::string relied_on_text(const godot::MainModulesReliedOn& relied) {
	std::string text;
	for (const auto& [path, fingerprint] : relied.fingerprints) text += (text.empty() ? "" : ", ") + path + "=" + fingerprint;
	if (relied.differing) text += " differing " + relied.differing->path + " from " + relied.differing->importer;
	return text;
}

void check_main_modules_relied_on() {
	Graph graph;
	graph.modules = {
		{"res://pack/thing.ts", {"res://pack/sibling.ts", "res://main/a.ts"}},
		{"res://pack/sibling.ts", {"res://main/d.ts"}},
		{"res://main/a.ts", {"res://main/b.ts", "res://main/not-in-main-build.ts"}},
		{"res://main/b.ts", {"res://main/c.ts"}},
		{"res://main/c.ts", {"res://main/a.ts"}},
		{"res://main/d.ts", {}},
		{"res://main/not-in-main-build.ts", {"res://main/d.ts"}},
	};
	godot::ModuleFingerprints main_build = {{"res://main/a.ts", "fa"}, {"res://main/b.ts", "fb"}, {"res://main/c.ts", "fc"}, {"res://main/d.ts", "fd"}};
	std::vector<std::string> fingerprinted;
	auto relied_on = [&](const godot::ModuleFingerprints& checkout) {
		fingerprinted.clear();
		return godot::main_modules_relied_on("res://pack/thing.ts", [&graph](const std::string& path) { return graph.imports_of(path); },
				[&](const std::string& path) -> std::optional<std::string> {
					fingerprinted.push_back(path);
					auto found = checkout.find(path);
					if (found == checkout.end()) return std::nullopt;
					return found->second;
				},
				main_build);
	};
	std::string matching = relied_on_text(relied_on(main_build));
	check("a pack module relies on each main module it reaches, through a chain, a cycle and a pack sibling",
			matching == "res://main/a.ts=fa, res://main/b.ts=fb, res://main/c.ts=fc, res://main/d.ts=fd", matching);
	check("a main module's import of a module the main build lacks is not followed",
			std::find(fingerprinted.begin(), fingerprinted.end(), "res://main/not-in-main-build.ts") == fingerprinted.end() && fingerprinted.size() == 4, joined(fingerprinted));
	godot::ModuleFingerprints edited = main_build;
	edited["res://main/b.ts"] = "fb-edited";
	godot::MainModulesReliedOn differing = relied_on(edited);
	check("a main module that differs in the middle of a chain stops the walk, naming it and its importer",
			differing.differing && differing.differing->path == "res://main/b.ts" && differing.differing->importer == "res://main/a.ts", relied_on_text(differing));
	check("the differing module's imports are not followed", std::find(fingerprinted.begin(), fingerprinted.end(), "res://main/c.ts") == fingerprinted.end(), joined(fingerprinted));
	godot::ModuleFingerprints deleted = main_build;
	deleted.erase("res://main/d.ts");
	godot::MainModulesReliedOn gone = relied_on(deleted);
	check("a main module with no fingerprint in the checkout differs", gone.differing && gone.differing->path == "res://main/d.ts", relied_on_text(gone));
}

std::string merge_text(const jsb::PackMergePlan& plan) {
	return plan.problems.empty() ? "modules " + joined(plan.modules) : "problems " + joined(plan.problems);
}

void check_plan_pack_merge() {
	jsb::ExtensionFileStamp current{"godot-typescript-declarations/1", "layer", "settings"};
	jsb::ModuleFingerprints running = {{"res://kit/shared.ts", "f-shared"}, {"res://kit/base.ts", "f-base"}};
	std::vector<jsb::PackEntryFile> levels = {
		{jsb::pack_entry_path("levels", "res://levels/one.ts"), {{"res://kit/shared.ts", "f-shared"}, {"res://kit/base.ts", "f-base"}}},
		{jsb::pack_entry_path("levels", "res://levels/two.ts"), {{"res://kit/shared.ts", "f-shared"}}},
	};
	std::string matching = merge_text(jsb::plan_pack_merge("levels", current, current, levels, running));
	check("a pack whose every relied-on fingerprint matches merges its modules", matching == "modules [res://levels/one.ts, res://levels/two.ts]", matching);

	jsb::ModuleFingerprints changed = running;
	changed["res://kit/shared.ts"] = "f-shared-changed";
	std::string different = merge_text(jsb::plan_pack_merge("levels", current, current, levels, changed));
	check("a different fingerprint refuses the pack, naming the module once and the fix, and merges nothing",
			different == "problems [the pack levels was built against another res://kit/shared.ts than this game has: export the pack again against this build]", different);

	jsb::ModuleFingerprints without_base = running;
	without_base.erase("res://kit/base.ts");
	std::string missing = merge_text(jsb::plan_pack_merge("levels", current, current, levels, without_base));
	check("a relied-on module the running build lacks refuses the pack",
			missing == "problems [the pack levels relies on res://kit/base.ts, which this game doesn't have: export the pack again against this build]", missing);

	std::string stale = merge_text(jsb::plan_pack_merge("levels", {current.format, "other layer", current.settings}, current, levels, changed));
	check("a stale header refuses the pack, and no fingerprint is compared",
			stale == "problems [res://.godot/typescript/packs/levels.json was written by another build of the extension: export the pack again against this build]", stale);

	// Both packs' entry files, as a listing of res://.godot/typescript/packs/ gives them: a name that starts another's
	// is no prefix of its folder.
	std::vector<jsb::PackEntryFile> both = levels;
	both.push_back({jsb::pack_entry_path("levels2", "res://levels2/three.ts"), {{"res://kit/shared.ts", "f-shared-changed"}}});
	both.push_back({jsb::pack_header_path("levels2"), {}});
	std::string first = merge_text(jsb::plan_pack_merge("levels", current, current, both, running));
	std::string second = merge_text(jsb::plan_pack_merge("levels2", current, current, both, changed));
	check("each pack's merge takes only its own entries, and checks only what they rely on",
			first == "modules [res://levels/one.ts, res://levels/two.ts]" && second == "modules [res://levels2/three.ts]", first + " / " + second);
	check("an entry's path gives its module back", jsb::pack_entry_module("levels", jsb::pack_entry_path("levels", "res://a/b.ts")) == "res://a/b.ts" &&
			!jsb::pack_entry_module("levels", "res://.godot/typescript/packs/levels/.json") && !jsb::pack_entry_module("levels", "res://.godot/typescript/packs/levels/a.ts"));
}

// A module as the editor plugin hands it to plan_import_rewrites: its imports scanned, each resolved from old_path
// as resolve_import resolves it, with a target only when it names a .ts. A ".." past res:// stays, as Godot's
// simplify_path keeps it.
jsb::ModuleBeforeMove module_before_move(const std::string& path, const std::string& old_path, const std::string& text, const jsb::ModuleSettings& settings = {}) {
	jsb::ModuleBeforeMove module{path, old_path, text, {}};
	for (const jsb::ScannedImport& scanned : jsb::scan_static_imports(text)) {
		std::string specifier = scanned.specifier;
		std::string referrer = old_path;
		auto mapped = settings.imports.find(specifier);
		if (mapped != settings.imports.end()) {
			specifier = mapped->second;
			referrer = "res://-";
		}
		std::string target;
		if (specifier.starts_with("res://")) target = specifier;
		else if (specifier.starts_with("./") || specifier.starts_with("../")) {
			std::vector<std::string> parts;
			std::stringstream folders(referrer.substr(6));
			for (std::string part; std::getline(folders, part, '/');) parts.push_back(part);
			parts.pop_back();
			std::stringstream relative(specifier);
			for (std::string part; std::getline(relative, part, '/');) {
				if (part == ".." && !parts.empty() && parts.back() != "..") parts.pop_back();
				else if (part != ".") parts.push_back(part);
			}
			target = "res:/";
			for (const std::string& part : parts) target += "/" + part;
		}
		module.imports.push_back(jsb::ImportBeforeMove{scanned.literal_begin, scanned.literal_end, scanned.specifier, target.ends_with(".ts") ? target : std::string()});
	}
	return module;
}

std::string rewrites_text(const jsb::ImportRewrites& rewrites) {
	std::string text;
	for (const jsb::RewrittenModule& module : rewrites.modules) text += "\n" + module.path + ":\n" + module.text;
	for (const auto& [name, value] : rewrites.import_names) text += "\n" + name + " = " + value;
	return text;
}

// One module's plan: its text after the move, or the module's own text when the plan leaves it alone.
std::string planned_text(const jsb::ImportRewrites& rewrites, const jsb::ModuleBeforeMove& module) {
	for (const jsb::RewrittenModule& rewritten : rewrites.modules)
		if (rewritten.path == module.path) return rewritten.text;
	return module.text;
}

void check_rewrite(const std::string& name, const std::map<std::string, std::string>& renames, const jsb::ModuleBeforeMove& module, const std::string& expected) {
	jsb::ImportRewrites rewrites = jsb::plan_import_rewrites(renames, {module}, {});
	std::string text = planned_text(rewrites, module);
	bool changed_only_when_expected = (text == module.text) == rewrites.modules.empty();
	check(name, text == expected && changed_only_when_expected, rewrites_text(rewrites));
}

void check_import_rewrites() {
	check("a relative specifier from the same folder", jsb::relative_specifier("res://a/m.ts", "res://a/x.ts") == "./x.ts");
	check("a relative specifier up and across", jsb::relative_specifier("res://a/b/m.ts", "res://a/c/x.ts") == "../c/x.ts" && jsb::relative_specifier("res://a/m.ts", "res://x.ts") == "../x.ts");
	check("a relative specifier from res:// down", jsb::relative_specifier("res://m.ts", "res://a/b/x.ts") == "./a/b/x.ts");
	std::string quoted = jsb::rewrite_import_specifiers("import a from 'x';\nimport \"y\";\n", {{14, 17, "it's"}, {26, 29, "z"}});
	check("a rewrite keeps each literal's quote, escapes it, and changes nothing else", quoted == "import a from 'it\\'s';\nimport \"z\";\n", quoted);

	std::map<std::string, std::string> renamed = {{"res://lib/a.ts", "res://lib/b.ts"}};
	check_rewrite("a rename in place rewrites a relative import of the file", renamed,
			module_before_move("res://lib/user.ts", "res://lib/user.ts", "import { a } from './a.ts';\n"), "import { a } from './b.ts';\n");
	std::map<std::string, std::string> moved = {{"res://lib/a.ts", "res://other/deep/a.ts"}};
	check_rewrite("a move to another folder rewrites a relative import from the importer's folder, and a res:// one as the new path", moved,
			module_before_move("res://lib/user.ts", "res://lib/user.ts", "import a from \"./a.ts\";\nexport * from 'res://lib/a.ts';\n"),
			"import a from \"../other/deep/a.ts\";\nexport * from 'res://other/deep/a.ts';\n");
	check_rewrite("both quote kinds and a multi-line import are rewritten in place", renamed,
			module_before_move("res://lib/user.ts", "res://lib/user.ts", "import {\n\ta,\n} from\n\t\"./a.ts\";\nexport * from './a.ts';\n"),
			"import {\n\ta,\n} from\n\t\"./b.ts\";\nexport * from './b.ts';\n");
	check_rewrite("an importer that moved rewrites its relative imports, and keeps its res:// ones", {{"res://lib/user.ts", "res://other/user.ts"}},
			module_before_move("res://other/user.ts", "res://lib/user.ts", "import './a.ts';\nimport 'res://lib/a.ts';\nimport { Node } from 'godot';\n"),
			"import '../lib/a.ts';\nimport 'res://lib/a.ts';\nimport { Node } from 'godot';\n");
	std::map<std::string, std::string> together = {{"res://lib/user.ts", "res://new/user.ts"}, {"res://lib/a.ts", "res://new/a.ts"}};
	check_rewrite("an importer moved with its import keeps the relative specifier, and its res:// one follows", together,
			module_before_move("res://new/user.ts", "res://lib/user.ts", "import './a.ts';\nimport 'res://lib/a.ts';\n"),
			"import './a.ts';\nimport 'res://new/a.ts';\n");
	check_rewrite("a relative specifier that still names its file is kept as written", {{"res://lib/user.ts", "res://lib/renamed.ts"}},
			module_before_move("res://lib/renamed.ts", "res://lib/user.ts", "import './x/../a.ts';\n"), "import './x/../a.ts';\n");
	check_rewrite("a type-only import is rewritten", renamed,
			module_before_move("res://lib/user.ts", "res://lib/user.ts", "import type { A } from './a.ts';\nexport type { B } from \"./a.ts\";\n"),
			"import type { A } from './b.ts';\nexport type { B } from \"./b.ts\";\n");
	check_rewrite("a .ts typescript/modules/exclude leaves out is rewritten", renamed,
			module_before_move("res://lib/a.test.ts", "res://lib/a.test.ts", "import { a } from './a.ts';\n"), "import { a } from './b.ts';\n");
	check_rewrite("a .d.ts is rewritten", moved,
			module_before_move("res://types/a.d.ts", "res://types/a.d.ts", "import type { A } from '../lib/a.ts';\n"), "import type { A } from '../other/deep/a.ts';\n");
	check_rewrite("an import of anything but a .ts is left alone", {{"res://lib/user.ts", "res://other/user.ts"}},
			module_before_move("res://other/user.ts", "res://lib/user.ts", "import data from './data.json';\nimport 'pkg';\n"),
			"import data from './data.json';\nimport 'pkg';\n");

	// A duplicated folder: Godot hands each copy the map from every original to its copy.
	std::map<std::string, std::string> duplicated = {{"res://kit/a.ts", "res://copies/kit/a.ts"}, {"res://kit/b.ts", "res://copies/kit/b.ts"}};
	check_rewrite("a copy of a duplicated folder imports the other copies, and the same files outside it", duplicated,
			module_before_move("res://copies/kit/a.ts", "res://kit/a.ts", "import './b.ts';\nimport 'res://kit/b.ts';\nimport '../shared.ts';\n"),
			"import './b.ts';\nimport 'res://copies/kit/b.ts';\nimport '../../shared.ts';\n");

	jsb::ModuleSettings named;
	named.imports = {{"#kit", "res://kit/a.ts"}, {"#relative", "./kit/b.ts"}, {"#other", "res://other.ts"}, {"pkg", "bare"}};
	std::map<std::string, std::string> kit_moved = {{"res://kit/a.ts", "res://lib/kit/a.ts"}, {"res://kit/b.ts", "res://lib/kit/b.ts"}};
	jsb::ModuleBeforeMove names_kit = module_before_move("res://user.ts", "res://user.ts", "import '#kit';\nimport '#relative';\n", named);
	jsb::ImportRewrites by_name = jsb::plan_import_rewrites(kit_moved, {names_kit}, named);
	check("a typescript/imports name is never rewritten; its value follows the move, res:// or relative as it was",
			by_name.modules.empty() && by_name.import_names == std::map<std::string, std::string>{{"#kit", "res://lib/kit/a.ts"}, {"#relative", "./lib/kit/b.ts"}},
			rewrites_text(by_name));

	// The whole move at once, then the rewritten modules planned again at their new places.
	std::map<std::string, std::string> move = {{"res://lib/a.ts", "res://other/deep/a.ts"}, {"res://lib/user.ts", "res://top.ts"}};
	std::vector<jsb::ModuleBeforeMove> modules = {
		module_before_move("res://top.ts", "res://lib/user.ts", "import './a.ts';\nimport './sibling.ts';\n"),
		module_before_move("res://other/deep/a.ts", "res://lib/a.ts", "import './sibling.ts';\n"),
		module_before_move("res://lib/sibling.ts", "res://lib/sibling.ts", "import type { A } from 'res://lib/a.ts';\n"),
		module_before_move("res://unrelated.ts", "res://unrelated.ts", "import './lib/sibling.ts';\n"),
	};
	jsb::ImportRewrites first = jsb::plan_import_rewrites(move, modules, {});
	check("a move rewrites the importers of moved files and the moved files' own imports, and nothing else",
			rewrites_text(first) == "\nres://top.ts:\nimport './other/deep/a.ts';\nimport './lib/sibling.ts';\n"
									"\nres://other/deep/a.ts:\nimport '../../lib/sibling.ts';\n"
									"\nres://lib/sibling.ts:\nimport type { A } from 'res://other/deep/a.ts';\n",
			rewrites_text(first));
	std::vector<jsb::ModuleBeforeMove> after;
	for (const jsb::ModuleBeforeMove& module : modules) after.push_back(module_before_move(module.path, module.path, planned_text(first, module)));
	jsb::ImportRewrites second = jsb::plan_import_rewrites(move, after, {});
	check("planning the rewritten modules again changes nothing", second.modules.empty() && second.import_names.empty(), rewrites_text(second));
}

// A pack module's imports as the web export plugin hands them to plan_pack_import_edits: scanned, and each resolved
// from the module's path as module_before_move resolves it.
std::vector<jsb::PackModuleImport> pack_module_imports(const std::string& path, const std::string& text, const jsb::ModuleSettings& settings) {
	std::vector<jsb::PackModuleImport> imports;
	for (const jsb::ImportBeforeMove& imported : module_before_move(path, path, text, settings).imports)
		imports.push_back(jsb::PackModuleImport{imported.literal_begin, imported.literal_end, imported.specifier, imported.target});
	return imports;
}

// res://pack/ is the pack; res://kit/ is its main build's. "#main" names a main module, "#pack-data" one of the pack's.
const std::set<std::string> PACK_OF_THREE = {"res://pack/thing.ts", "res://pack/data.ts", "res://pack/sub/sibling.ts"};

jsb::ModuleSettings pack_import_names() {
	jsb::ModuleSettings settings;
	settings.imports = {{"#main", "res://kit/main.ts"}, {"#pack-data", "res://pack/data.ts"}};
	return settings;
}

void check_pack_edits(const std::string& name, const std::string& module, const std::string& text, const std::string& expected, size_t expected_edits) {
	std::vector<jsb::SpecifierEdit> edits = jsb::plan_pack_import_edits(module, pack_module_imports(module, text, pack_import_names()), PACK_OF_THREE);
	std::string edited = jsb::rewrite_import_specifiers(text, edits);
	check(name, edited == expected && edits.size() == expected_edits, edited + " in " + std::to_string(edits.size()) + " edits");
}

void check_pack_import_edits() {
	check_pack_edits("a pack module's res:// import of another pack module becomes relative, in both quote kinds", "res://pack/thing.ts",
			"import { b } from \"res://pack/data.ts\";\nimport 'res://pack/sub/sibling.ts';\n", "import { b } from \"./data.ts\";\nimport './sub/sibling.ts';\n", 2);
	check_pack_edits("a pack module's relative import of a pack module stays when it is the relative path, and is made it otherwise", "res://pack/sub/sibling.ts",
			"import '../thing.ts';\nimport '../../pack/data.ts';\n", "import '../thing.ts';\nimport '../data.ts';\n", 1);
	check_pack_edits("a typescript/imports name of a pack module becomes relative, since the main build's import map lacks it", "res://pack/sub/sibling.ts",
			"import data from '#pack-data';\n", "import data from '../data.ts';\n", 1);
	check_pack_edits("a relative import of a main module becomes its res:// path, which the main build's import map names", "res://pack/thing.ts",
			"import { c } from '../kit/relative.ts';\nexport * from \"../kit/other.ts\";\n", "import { c } from 'res://kit/relative.ts';\nexport * from \"res://kit/other.ts\";\n", 2);
	check_pack_edits("a res:// import of a main module, a typescript/imports name of one, godot and an import of no .ts stay", "res://pack/thing.ts",
			"import 'res://kit/shared.ts';\nimport { e } from '#main';\nimport { Node } from 'godot';\nimport './other.js';\n",
			"import 'res://kit/shared.ts';\nimport { e } from '#main';\nimport { Node } from 'godot';\nimport './other.js';\n", 0);
	check_pack_edits("a multi-line import is edited in its literal only, so no line or column moves", "res://pack/thing.ts",
			"import {\n\tg,\n} from\n\t'res://pack/sub/sibling.ts';\nimport {\n\th,\n} from\n\t\"../kit/relative.ts\"; // h\n",
			"import {\n\tg,\n} from\n\t'./sub/sibling.ts';\nimport {\n\th,\n} from\n\t\"res://kit/relative.ts\"; // h\n", 2);
}

void check_web_pack_plan() {
	check("a main build's module registers itself by its res:// path", godot::registering_module("res://a.ts", "res://a.ts", "x;") ==
			"x;\nimport * as $typescriptModule from \"res://a.ts\"; globalThis.typescriptPage.registerModule(\"res://a.ts\", $typescriptModule);\n");
	jsb::ModuleSettings settings = pack_import_names();
	std::string one = "import { two } from 'res://levels/deep/two.ts';\nimport { shared } from \"../kit/shared.ts\";\nimport { main } from '#main';\n";
	godot::WebPackGathered gathered{"levels", {
		{"res://levels/one.ts", one, pack_module_imports("res://levels/one.ts", one, settings)},
		{"res://levels/deep/two.ts", "export const two = 2;\n", {}},
	}};
	jsb::ModuleFingerprints main_build = {{"res://kit/shared.ts", "f-shared"}, {"res://kit/main.ts", "f-main"}};
	godot::WebPackPlan plan = godot::web_pack_plan(gathered, main_build);
	std::vector<std::pair<std::string, std::string>> expected = {
		{"levels.scripts/levels/one.ts", "import { two } from './deep/two.ts';\nimport { shared } from \"res://kit/shared.ts\";\nimport { main } from '#main';\n"
				"\nimport * as $typescriptModule from \"./one.ts\"; globalThis.typescriptPage.registerModule(\"res://levels/one.ts\", $typescriptModule);\n"},
		{"levels.scripts/levels/deep/two.ts", "export const two = 2;\n"
				"\nimport * as $typescriptModule from \"./two.ts\"; globalThis.typescriptPage.registerModule(\"res://levels/deep/two.ts\", $typescriptModule);\n"},
		{"levels.scripts/.gdignore", ""},
	};
	std::string files;
	for (const auto& [path, text] : plan.files) files += "\n" + path + ":\n" + text;
	check("a web pack is each module in <pack>.scripts/, its imports edited and registering itself by its file name, and a .gdignore",
			plan.errors.empty() && plan.files == expected, files);

	godot::WebPackPlan lacking = godot::web_pack_plan(gathered, {{"res://kit/shared.ts", "f-shared"}});
	check("a web pack importing a module neither it nor its main build has is refused, with no file",
			lacking.files.empty() && lacking.errors == std::vector<std::string>{"typescript web export: res://levels/one.ts imports res://kit/main.ts, which neither the pack nor its main build has: export the main build with it"},
			joined(lacking.errors));
	check("a web pack with no module has no folder", godot::web_pack_plan(godot::WebPackGathered{"levels", {}}, main_build).files.empty());
}

// The FileSystem dock's own calls to _rename_dependencies for a move, which a windowed editor makes after
// plan_import_rewrites has planned the move, since Godot's progress dialog runs the deferred plan inside the dock's move.
void check_dock_move_renames() {
	std::map<std::string, std::string> folder_moved = {
		{"res://a/sub/leaf.ts", "res://deeper/x/sub/leaf.ts"}, {"res://a/sub/m.ts", "res://deeper/x/sub/m.ts"}, {"res://a/sub/n.ts", "res://deeper/x/sub/n.ts"}};
	check("a call whose renames are the dock's latest move's files_moved pairs is the dock's", jsb::renames_of_dock_move(folder_moved, folder_moved));
	check("a call with one of those pairs, as a Dependency Editor fix makes, is not",
			!jsb::renames_of_dock_move({{"res://a/sub/m.ts", "res://deeper/x/sub/m.ts"}}, folder_moved));
	check("a duplicated folder's renames are not", !jsb::renames_of_dock_move({{"res://a/sub/m.ts", "res://a/sub_copy/m.ts"}}, folder_moved));
	check("before any move, no call is the dock's", !jsb::renames_of_dock_move({}, {}) && !jsb::renames_of_dock_move(folder_moved, {}));

	// Why those calls must change nothing: the moved module the plan rewrote, planned again from its old path.
	std::string planned = "import { shared } from '../../../shared.ts';\nimport { leaf } from './leaf.ts';\n";
	check_rewrite("a module moved deeper has its import from outside the folder rewritten", folder_moved,
			module_before_move("res://deeper/x/sub/m.ts", "res://a/sub/m.ts", "import { shared } from '../../shared.ts';\nimport { leaf } from './leaf.ts';\n"),
			planned);
	check_rewrite("planned again from its old path, that import names a file above res://", folder_moved,
			module_before_move("res://deeper/x/sub/m.ts", "res://a/sub/m.ts", planned),
			"import { shared } from '../../../../shared.ts';\nimport { leaf } from './leaf.ts';\n");
}

std::string json_string(const std::string& text) {
	std::string quoted = "\"";
	for (unsigned char c : text) {
		if (c == '"' || c == '\\') quoted += std::string("\\") + static_cast<char>(c);
		else if (c < 0x20) {
			char escaped[8];
			std::snprintf(escaped, sizeof(escaped), "\\u%04x", c);
			quoted += escaped;
		} else quoted += static_cast<char>(c);
	}
	return quoted + "\"";
}

int answer_scan_imports() {
	for (std::string path; std::getline(std::cin, path);) {
		std::ifstream file(path, std::ios::binary);
		if (!file) {
			std::fprintf(stderr, "scan-imports: cannot read %s\n", path.c_str());
			return 1;
		}
		std::stringstream text;
		text << file.rdbuf();
		std::string imports;
		for (const std::string& specifier : specifiers(text.str())) imports += (imports.empty() ? "" : ", ") + json_string(specifier);
		std::string type_only;
		for (const std::string& specifier : specifiers(text.str(), true)) type_only += (type_only.empty() ? "" : ", ") + json_string(specifier);
		std::printf("{\"file\": %s, \"imports\": [%s], \"type_only\": [%s]}\n", json_string(path).c_str(), imports.c_str(), type_only.c_str());
	}
	return 0;
}

int answer_module_exclusion(const std::string& setting, const std::string& pattern) {
	jsb::ModuleSettings settings;
	if (setting == "include") settings.include = {pattern};
	else if (setting == "exclude") settings.exclude = {pattern};
	else {
		std::fprintf(stderr, "module-exclusion: the setting is include or exclude, not %s\n", setting.c_str());
		return 2;
	}
	for (std::string path; std::getline(std::cin, path);) std::printf("%s\t%s\n", path.c_str(), exclusion_text(jsb::module_exclusion(path, settings)).c_str());
	return 0;
}

}

int main(int argument_count, char** arguments) {
	if (argument_count == 4 && std::string(arguments[1]) == "module-exclusion") return answer_module_exclusion(arguments[2], arguments[3]);
	if (argument_count == 2 && std::string(arguments[1]) == "scan-imports") return answer_scan_imports();
	if (argument_count != 1) {
		std::fprintf(stderr, "usage: typescript-native-tests [module-exclusion include|exclude <pattern> | scan-imports]\n");
		return 2;
	}
	check_patterns();
	check_module_exclusion();
	check_script_file_kind();
	check_file_system_pass();
	check_plugin_scripts_left_out();
	check_leftover_uid_warning();
	check_import_scanner();
	check_import_closure();
	check_export_kind();
	check_declarations_staleness();
	check_main_modules_relied_on();
	check_plan_pack_merge();
	check_import_rewrites();
	check_pack_import_edits();
	check_web_pack_plan();
	check_dock_move_renames();
	std::printf("[native-test] end passed=%d failed=%d\n", passed, failed);
	return failed == 0 ? 0 : 1;
}
