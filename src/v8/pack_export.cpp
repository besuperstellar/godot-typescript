#include "pack_export.h"

#include <algorithm>
#include <cctype>
#include <deque>
#include <set>

#include "extension_files.h"

namespace godot {

ExportKindChoice choose_export_kind(const std::string& main_preset, const std::string& main_fingerprints, const std::string& export_path) {
	if (main_preset.empty() && main_fingerprints.empty()) return MainBuildExport{};
	if (!main_preset.empty() && !main_fingerprints.empty())
		return ExportKindRefusal{std::string(PACK_MAIN_PRESET_OPTION) + " and " + PACK_MAIN_FINGERPRINTS_OPTION + " are both set: a pack names its main build one way, so clear one"};
	std::string file = export_path.substr(export_path.find_last_of('/') == std::string::npos ? 0 : export_path.find_last_of('/') + 1);
	size_t dot = file.find_last_of('.');
	std::string extension = dot == std::string::npos ? std::string() : file.substr(dot + 1);
	std::transform(extension.begin(), extension.end(), extension.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
	if (extension != "pck" && extension != "zip")
		return ExportKindRefusal{"a pack preset exports a .pck or a .zip (Export PCK/ZIP..., or --export-pack), not " + file};
	PackExportChoice pack;
	pack.name = file.substr(0, dot);
	if (!main_preset.empty()) {
		pack.fingerprints_path = jsb::main_build_fingerprints_path(main_preset);
		pack.missing_fix = "export the preset " + main_preset + " first";
	} else {
		pack.fingerprints_path = main_fingerprints;
		pack.missing_fix = std::string("set ") + PACK_MAIN_FINGERPRINTS_OPTION + " to the .typescript-fingerprints.json file the main build's export wrote beside it";
	}
	return pack;
}

std::string fingerprint_text(const std::string& amaro_version, const std::string& transform_output) {
	return "amaro " + amaro_version + "\n" + transform_output;
}

MainModulesReliedOn main_modules_relied_on(const std::string& pack_module,
		const std::function<std::optional<std::vector<std::string>>(const std::string&)>& imports_of,
		const std::function<std::optional<std::string>(const std::string&)>& fingerprint_of,
		const ModuleFingerprints& main_build_fingerprints) {
	MainModulesReliedOn relied;
	std::set<std::string> reached{pack_module};
	std::deque<std::string> pending{pack_module};
	while (!pending.empty()) {
		std::string module = pending.front();
		pending.pop_front();
		bool module_is_main = main_build_fingerprints.contains(module);
		std::optional<std::vector<std::string>> imports = imports_of(module);
		if (!imports) continue;
		for (const std::string& imported : *imports) {
			auto main = main_build_fingerprints.find(imported);
			if (main == main_build_fingerprints.end() && module_is_main) continue;
			if (!reached.insert(imported).second) continue;
			if (main != main_build_fingerprints.end()) {
				if (fingerprint_of(imported) != main->second) {
					relied.differing = DifferingMainModule{imported, module};
					return relied;
				}
				relied.fingerprints.insert(*main);
			}
			pending.push_back(imported);
		}
	}
	return relied;
}

}
