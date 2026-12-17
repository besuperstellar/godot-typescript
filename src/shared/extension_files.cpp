#include "extension_files.h"

#include <algorithm>
#include <string_view>

namespace jsb {

namespace {

constexpr const char* FOLDER = "res://.godot/typescript/";

std::string under_res(const std::string& module) {
	return module.starts_with("res://") ? module.substr(6) : module;
}

}

std::optional<Staleness> declarations_staleness(const ExtensionFileStamp& found, const ExtensionFileStamp& expected) {
	if (found.format != expected.format) return Staleness::OtherFormat;
	if (found.layer != expected.layer) return Staleness::OtherLayer;
	if (found.settings != expected.settings) return Staleness::OtherSettings;
	return std::nullopt;
}

std::string staleness_text(Staleness staleness) {
	switch (staleness) {
		case Staleness::OtherFormat: return "is in another format";
		case Staleness::OtherLayer: return "was written by another build of the extension";
		case Staleness::OtherSettings: return "was written for other typescript/imports or another prelude";
	}
	return std::string();
}

std::string fingerprint_path(const std::string& module) {
	return fingerprints_folder() + under_res(module);
}

std::string fingerprints_folder() {
	return std::string(FOLDER) + "fingerprints/";
}

std::optional<std::string> fingerprint_module(const std::string& file) {
	std::string folder = fingerprints_folder();
	if (!file.starts_with(folder) || file.size() == folder.size()) return std::nullopt;
	return "res://" + file.substr(folder.size());
}

std::vector<std::string> main_build_modules(const std::vector<std::string>& fingerprint_files) {
	std::vector<std::string> modules;
	for (const std::string& file : fingerprint_files)
		if (std::optional<std::string> module = fingerprint_module(file)) modules.push_back(*module);
	std::sort(modules.begin(), modules.end());
	return modules;
}

std::string pack_header_path(const std::string& pack) {
	return std::string(FOLDER) + "packs/" + pack + ".json";
}

std::string pack_entry_path(const std::string& pack, const std::string& module) {
	return std::string(FOLDER) + "packs/" + pack + "/" + under_res(module) + ".json";
}

std::optional<std::string> pack_entry_module(const std::string& pack, const std::string& entry_path) {
	std::string folder = pack_entries_folder(pack);
	constexpr std::string_view EXTENSION = ".json";
	if (!entry_path.starts_with(folder) || !entry_path.ends_with(EXTENSION) || entry_path.size() <= folder.size() + EXTENSION.size()) return std::nullopt;
	return "res://" + entry_path.substr(folder.size(), entry_path.size() - folder.size() - EXTENSION.size());
}

std::string pack_entries_folder(const std::string& pack) {
	return std::string(FOLDER) + "packs/" + pack + "/";
}

std::string main_build_fingerprints_path(const std::string& preset) {
	std::string name = preset;
	for (char& c : name)
		if (std::string(":/\\?*\"|%<>").find(c) != std::string::npos) c = '_';
	return std::string(FOLDER) + "main-builds/" + name + ".json";
}

std::string fingerprints_beside_export(const std::string& export_path) {
	size_t folder_end = export_path.find_last_of('/');
	size_t dot = export_path.find_last_of('.');
	bool has_extension = dot != std::string::npos && (folder_end == std::string::npos || dot > folder_end);
	return (has_extension ? export_path.substr(0, dot) : export_path) + ".typescript-fingerprints.json";
}

PackMergePlan plan_pack_merge(const std::string& pack, const ExtensionFileStamp& header, const ExtensionFileStamp& expected,
		const std::vector<PackEntryFile>& entries, const ModuleFingerprints& running_fingerprints) {
	PackMergePlan plan;
	const std::string fix = ": export the pack again against this build";
	// A header from another build or other settings says its fingerprints were made another way: none is compared.
	if (std::optional<Staleness> staleness = declarations_staleness(header, expected)) {
		plan.problems.push_back(pack_header_path(pack) + " " + staleness_text(*staleness) + fix);
		return plan;
	}
	ModuleFingerprints relied_on;
	for (const PackEntryFile& entry : entries) {
		std::optional<std::string> module = pack_entry_module(pack, entry.path);
		if (!module) continue;
		(entry.worker ? plan.workers : plan.modules).push_back(*module);
		relied_on.insert(entry.relies_on.begin(), entry.relies_on.end());
	}
	for (const auto& [module, fingerprint] : relied_on) {
		auto running = running_fingerprints.find(module);
		if (running == running_fingerprints.end()) plan.problems.push_back("the pack " + pack + " relies on " + module + ", which this game doesn't have" + fix);
		else if (running->second != fingerprint) plan.problems.push_back("the pack " + pack + " was built against another " + module + " than this game has" + fix);
	}
	if (!plan.problems.empty()) {
		plan.modules.clear();
		plan.workers.clear();
	}
	std::sort(plan.modules.begin(), plan.modules.end());
	std::sort(plan.workers.begin(), plan.workers.end());
	return plan;
}

}
