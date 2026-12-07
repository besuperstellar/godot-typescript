// The host tests: the extension's std-only decisions, run without Godot or V8 (make test).
//
//   typescript-native-tests
//     runs the cases below, printing "[native-test] ok|FAIL <name>" and an end line; exits 1 when one failed.
//   typescript-native-tests module-exclusion include|exclude <pattern>
//     reads res:// paths, one a line, and prints "<path>\tscript", "<path>\tinclude" or "<path>\texclude\t<pattern>"
//     for each, with the pattern as the setting's only one. compare_patterns.mjs compares that with TypeScript.
//   typescript-native-tests scan-imports
//     reads file paths, one a line, and prints {"file": <path>, "imports": [<specifier>, …]} for each, one a line, the
//     specifiers scan_static_imports finds in order. compare_imports.mjs compares that with V8.

#include <algorithm>
#include <cstdio>
#include <fstream>
#include <iostream>
#include <map>
#include <optional>
#include <set>
#include <sstream>
#include <string>
#include <vector>

#include "file_system_pass.h"
#include "import_closure.h"
#include "import_scanner.h"
#include "module_patterns.h"
#include "module_settings.h"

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
	godot::FileSystemPass pass = godot::plan_file_system_pass(files, settings, true);
	check("the pass updates each .ts whose cached type disagrees, in both directions",
			pass.to_update == std::vector<std::string>{"res://now-excluded.test.ts", "res://now-script.ts"}, joined(pass.to_update));
	check("the pass finds each excluded .ts's leftover .uid",
			pass.leftover_uid_files == std::vector<std::string>{"res://now-excluded.test.ts.uid", "res://excluded.test.ts.uid"}, joined(pass.leftover_uid_files));
	godot::FileSystemPass rescan = godot::plan_file_system_pass(files, settings, false);
	check("a changed scan hash updates every .ts", rescan.to_update.size() == files.size(), joined(rescan.to_update));
	check("a pass over agreeing types updates nothing", godot::plan_file_system_pass({files[0], files[3], files[5]}, settings, true).to_update.empty());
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

std::vector<std::string> specifiers(const std::string& text) {
	std::vector<std::string> found;
	for (const jsb::ScannedImport& scanned : jsb::scan_static_imports(text)) found.push_back(scanned.specifier);
	return found;
}

void check_scanned(const std::string& name, const std::string& text, const std::vector<std::string>& expected) {
	std::vector<std::string> found = specifiers(text);
	check(name, found == expected, joined(found));
}

void check_import_scanner() {
	check_scanned("every form of static import and re-export is found, in order",
			"import './a.ts';\nimport b from \"./b.ts\";\nimport * as c from './c.ts';\nimport d, { e as f } from './d.ts';\n"
			"export * from './e.ts';\nexport { g } from './f.ts';\nexport * as h from './g.ts';\n",
			{"./a.ts", "./b.ts", "./c.ts", "./d.ts", "./e.ts", "./f.ts", "./g.ts"});
	check_scanned("type-only imports and re-exports are left out", "import type { A } from './a.ts';\nexport type { B } from './b.ts';\nexport type * from './c.ts';\n", {});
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
	check_scanned("a binding named type or from is a binding", "import type from './a.ts';\nimport from from './b.ts';\n", {"./a.ts", "./b.ts"});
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

	godot::ImportClosure closure(const std::vector<std::string>& roots, const std::set<std::string>& excluded = {}, const std::set<std::string>& added = {}) const {
		return godot::import_closure(
				roots,
				[this](const std::string& path) -> std::optional<std::vector<std::string>> {
					if (read != nullptr) read->push_back(path);
					auto found = modules.find(path);
					if (found == modules.end()) return std::nullopt;
					return found->second;
				},
				[&excluded](const std::string& path) { return excluded.contains(path); }, added);
	}
};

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
			closure.modules == std::vector<std::string>{"res://main.ts", "res://a.ts", "res://b.ts", "res://shared.ts"}, joined(closure.modules));
	check("a module reached twice is read once", std::count(read.begin(), read.end(), "res://shared.ts") == 1, joined(read));
	check("a missing import is reported with its importer, and not added", missing_text(closure.missing) == "[res://missing.ts from res://b.ts]", missing_text(closure.missing));
	graph.read = nullptr;
	godot::ImportClosure cycle = graph.closure({"res://cycle-a.ts"});
	check("a cycle ends", cycle.modules == std::vector<std::string>{"res://cycle-a.ts", "res://cycle-b.ts"}, joined(cycle.modules));
	godot::ImportClosure filtered = graph.closure({"res://main.ts"}, {"res://a.ts", "res://missing.ts"});
	check("the preset's filter leaves out a module and what only it reaches",
			filtered.modules == std::vector<std::string>{"res://main.ts", "res://b.ts", "res://shared.ts"} && filtered.missing.empty(), joined(filtered.modules));
	godot::ImportClosure root_filtered = graph.closure({"res://a.ts"}, {"res://a.ts"});
	check("the preset's filter doesn't apply to a root, which Godot chose", root_filtered.modules == std::vector<std::string>{"res://a.ts", "res://shared.ts"}, joined(root_filtered.modules));
	godot::ImportClosure later = graph.closure({"res://b.ts"}, {}, {"res://main.ts", "res://a.ts", "res://shared.ts"});
	check("a module an earlier call added is neither added nor read again", later.modules == std::vector<std::string>{"res://b.ts"}, joined(later.modules));
	check("an added root gives nothing", graph.closure({"res://a.ts"}, {}, {"res://a.ts"}).modules.empty());
	godot::ImportClosure missing_root = graph.closure({"res://missing.ts"});
	check("a root that doesn't exist is reported with no importer", missing_root.modules.empty() && missing_text(missing_root.missing) == "[res://missing.ts from (root)]", missing_text(missing_root.missing));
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
		std::printf("{\"file\": %s, \"imports\": [%s]}\n", json_string(path).c_str(), imports.c_str());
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
	check_leftover_uid_warning();
	check_import_scanner();
	check_import_closure();
	std::printf("[native-test] end passed=%d failed=%d\n", passed, failed);
	return failed == 0 ? 0 : 1;
}
