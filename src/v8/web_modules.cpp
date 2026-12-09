#include "web_modules.h"

#include <cstdio>
#include <set>
#include <string_view>

namespace godot {

namespace {

constexpr std::string_view RES = "res://";

// `text` as a double-quoted JSON string, which is also a JavaScript string literal.
std::string quoted(const std::string& text) {
	std::string literal = "\"";
	for (char c : text) {
		switch (c) {
			case '"': literal += "\\\""; break;
			case '\\': literal += "\\\\"; break;
			case '\n': literal += "\\n"; break;
			case '\r': literal += "\\r"; break;
			case '\t': literal += "\\t"; break;
			default:
				if (static_cast<unsigned char>(c) < 0x20) {
					char escaped[7];
					std::snprintf(escaped, sizeof(escaped), "\\u%04x", static_cast<unsigned>(c));
					literal += escaped;
				} else {
					literal += c;
				}
		}
	}
	return literal + "\"";
}

std::string file_name(const std::string& path) {
	size_t slash = path.rfind('/');
	return slash == std::string::npos ? path : path.substr(slash + 1);
}

}

std::string web_pack_scripts_folder(const std::string& pack) { return pack + ".scripts"; }

std::string web_module_file(const std::string& folder, const std::string& res_path) {
	std::string_view under_res(res_path);
	if (under_res.starts_with(RES)) under_res.remove_prefix(RES.size());
	return folder + "/" + std::string(under_res);
}

std::string registering_module(const std::string& path, const std::string& self_specifier, const std::string& javascript) {
	return javascript + "\nimport * as $typescriptModule from " + quoted(self_specifier) + "; globalThis.typescriptPage.registerModule(" + quoted(path) +
			", $typescriptModule);\n";
}

WebPackPlan web_pack_plan(const WebPackGathered& gathered, const jsb::ModuleFingerprints& main_build_fingerprints) {
	WebPackPlan plan;
	if (gathered.modules.empty()) return plan;
	std::set<std::string> pack_modules;
	for (const WebPackModule& module : gathered.modules) pack_modules.insert(module.path);
	std::string folder = web_pack_scripts_folder(gathered.name);
	for (const WebPackModule& module : gathered.modules) {
		for (const jsb::PackModuleImport& imported : module.imports)
			if (!imported.target.empty() && !pack_modules.contains(imported.target) && !main_build_fingerprints.contains(imported.target))
				plan.errors.push_back("typescript web export: " + module.path + " imports " + imported.target +
						", which neither the pack nor its main build has: export the main build with it");
		std::string javascript = jsb::rewrite_import_specifiers(module.javascript, jsb::plan_pack_import_edits(module.path, module.imports, pack_modules));
		plan.files.emplace_back(web_module_file(folder, module.path), registering_module(module.path, "./" + file_name(module.path), javascript));
	}
	// The modules are .ts files: in an export folder inside the project, Godot would take them for the project's scripts.
	plan.files.emplace_back(folder + "/.gdignore", std::string());
	if (!plan.errors.empty()) plan.files.clear();
	return plan;
}

}
