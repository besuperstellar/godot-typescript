#pragma once

#include <functional>
#include <map>
#include <optional>
#include <string>
#include <variant>
#include <vector>

// The pure decisions of an export's kind: a main build, or a pack made to be mounted into one. The export plugin
// (export_plugin.cpp) reads the files and the options; these decide. Std only, so the host tests (test/native/) run
// them.
namespace godot {

// The export options a pack preset names its main build with. A main build sets neither.
constexpr const char* PACK_MAIN_PRESET_OPTION = "typescript/pack/main_preset";
constexpr const char* PACK_MAIN_FINGERPRINTS_OPTION = "typescript/pack/main_fingerprints";
// The format of a main build's fingerprints file: {"format", "layer", "settings", "modules": {res:// path: fingerprint}}.
constexpr const char* MAIN_BUILD_FINGERPRINTS_FORMAT = "godot-typescript-main-build-fingerprints/1";

// Each module of a build with its fingerprint, by res:// path.
using ModuleFingerprints = std::map<std::string, std::string>;

struct MainBuildExport {};
struct PackExport {
	std::string name; // the .pck's or .zip's file name without its extension
	ModuleFingerprints main_build_fingerprints;
};
// Decided once, at _export_begin: every later step of the export asks this, never the options again.
using ExportKind = std::variant<MainBuildExport, PackExport>;

// A pack, before its main build's fingerprints file is read.
struct PackExportChoice {
	std::string name;
	std::string fingerprints_path;
	std::string missing_fix; // what to do when there's no file at fingerprints_path
};
struct ExportKindRefusal {
	std::string message;
};
using ExportKindChoice = std::variant<MainBuildExport, PackExportChoice, ExportKindRefusal>;
// What the two pack options make an export to export_path: a main build when both are empty, a pack when one is set,
// and refused when both are, or when a pack's export path is not a .pck or a .zip.
ExportKindChoice choose_export_kind(const std::string& main_preset, const std::string& main_fingerprints, const std::string& export_path);

// The text a module's fingerprint is the SHA-256 of: amaro's version, then its transform-mode output, since another
// amaro may print the same code differently. test/native/compare_fingerprints.mjs builds the same text.
std::string fingerprint_text(const std::string& amaro_version, const std::string& transform_output);

struct DifferingMainModule {
	std::string path;
	std::string importer;
};
struct MainModulesReliedOn {
	ModuleFingerprints fingerprints;              // each main module reached, with the main build's fingerprint
	std::optional<DifferingMainModule> differing; // the first one whose fingerprint in the checkout isn't the main build's
};
// The main modules a pack module reaches through any number of imports, the pack's own modules' included. Each is
// checked as it's reached, and only one whose checkout fingerprint is the main build's has its imports followed: equal
// fingerprints mean equal imports, so the walk follows only imports the main build has. The walk stops at the first
// that differs. A main module's import of a module the main build lacks is left to the main build.
//   imports_of(path): the module's imported scripts, or nothing when its file doesn't exist.
//   fingerprint_of(path): the module's fingerprint in the checkout, or nothing when it has none.
MainModulesReliedOn main_modules_relied_on(const std::string& pack_module,
		const std::function<std::optional<std::vector<std::string>>(const std::string&)>& imports_of,
		const std::function<std::optional<std::string>(const std::string&)>& fingerprint_of,
		const ModuleFingerprints& main_build_fingerprints);

}
