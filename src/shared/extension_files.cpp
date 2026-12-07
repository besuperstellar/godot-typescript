#include "extension_files.h"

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
	return std::string(FOLDER) + "fingerprints/" + under_res(module);
}

std::string pack_header_path(const std::string& pack) {
	return std::string(FOLDER) + "packs/" + pack + ".json";
}

std::string pack_entry_path(const std::string& pack, const std::string& module) {
	return std::string(FOLDER) + "packs/" + pack + "/" + under_res(module) + ".json";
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

}
