// The host tests: the extension's std-only decisions, run without Godot or V8 (make test).
//
//   typescript-native-tests
//     runs the cases below, printing "[native-test] ok|FAIL <name>" and an end line; exits 1 when one failed.
//   typescript-native-tests module-exclusion include|exclude <pattern>
//     reads res:// paths, one a line, and prints "<path>\tscript", "<path>\tinclude" or "<path>\texclude\t<pattern>"
//     for each, with the pattern as the setting's only one. compare_patterns.mjs compares that with TypeScript.

#include <cstdio>
#include <iostream>
#include <optional>
#include <string>
#include <vector>

#include "file_system_pass.h"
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
	if (argument_count != 1) {
		std::fprintf(stderr, "usage: typescript-native-tests [module-exclusion include|exclude <pattern>]\n");
		return 2;
	}
	check_patterns();
	check_module_exclusion();
	check_script_file_kind();
	check_file_system_pass();
	check_leftover_uid_warning();
	std::printf("[native-test] end passed=%d failed=%d\n", passed, failed);
	return failed == 0 ? 0 : 1;
}
