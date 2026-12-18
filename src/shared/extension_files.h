#pragma once

#include <map>
#include <optional>
#include <string>
#include <vector>

// The extension's own files under res://.godot/typescript/ that describe modules, and the one beside an export: where
// each is, whether one is current for this build, and whether a mounted pack's fit it. Std only, so the host tests
// (test/native/) run it.
namespace jsb {

// Each module of a build with its fingerprint, by res:// path.
using ModuleFingerprints = std::map<std::string, std::string>;

// What makes such a file current: its format, and the hashes of the build and the settings that wrote it.
struct ExtensionFileStamp {
	std::string format;
	std::string layer;    // the layer's hash (jsb::layer_source_hash) of the extension build
	std::string settings; // the hash of typescript/imports and typescript/prelude
};
enum class Staleness { OtherFormat, OtherLayer, OtherSettings };
// Why a file stamped `found` is no use to a reader expecting `expected`, or nothing when it is current. The format is
// compared first: a file in another format says nothing by its hashes.
std::optional<Staleness> declarations_staleness(const ExtensionFileStamp& found, const ExtensionFileStamp& expected);
// "is in another format", "was written by another build of the extension", or "was written for other
// typescript/imports or another prelude", to follow the file's path.
std::string staleness_text(Staleness staleness);

// res://.godot/typescript/fingerprints/<path under res://>: the fingerprint of a module a main build's export shipped,
// in the same pck as the module. A main build is the export that packs are mounted into. Only a main build writes
// fingerprint files, so the folder records exactly the modules that build shipped.
std::string fingerprint_path(const std::string& module);
// res://.godot/typescript/fingerprints/: the folder of the fingerprint files.
std::string fingerprints_folder();
// The module whose fingerprint is at `file`, or nothing when `file` is no fingerprint file: the inverse of
// fingerprint_path.
std::optional<std::string> fingerprint_module(const std::string& file);
// The module of each fingerprint file among fingerprint_files, sorted; any other file is left out.
std::vector<std::string> main_build_modules(const std::vector<std::string>& fingerprint_files);
// res://.godot/typescript/packs/<pack>.json: a pack's header, the declarations file's stamp with no module.
std::string pack_header_path(const std::string& pack);
// res://.godot/typescript/packs/<pack>/<path under res://>.json: one module of the pack, its script's declarations
// entry or its failure, and the main modules it relies on.
std::string pack_entry_path(const std::string& pack, const std::string& module);
// The pack's module whose entry is at entry_path, or nothing when entry_path is no entry of `pack`'s: the inverse of
// pack_entry_path.
std::optional<std::string> pack_entry_module(const std::string& pack, const std::string& entry_path);
// res://.godot/typescript/packs/<pack>/: the folder of a pack's entries, one file per module.
std::string pack_entries_folder(const std::string& pack);
// res://.godot/typescript/main-builds/<preset>.json: the project's copy of the fingerprints file of the preset's last
// export, with each of :/\?*"|%<> in the preset's name replaced by _.
std::string main_build_fingerprints_path(const std::string& preset);
// <export path without its extension>.typescript-fingerprints.json: the copy kept with a release.
std::string fingerprints_beside_export(const std::string& export_path);

// One entry file of a mounted pack, as merge_pack_declarations (src/shared/declarations.cpp) read it.
struct PackEntryFile {
	std::string path;             // under res://.godot/typescript/packs/
	ModuleFingerprints relies_on; // each main module its module reaches, with the main build's fingerprint at export
	bool worker = false;          // true when the entry has "worker": true; excluded from main-thread evaluation
};
// Whether a mounted pack fits the running build: either problems, each naming its fix, or the pack's modules.
struct PackMergePlan {
	std::vector<std::string> problems;
	std::vector<std::string> modules; // res:// paths, sorted; empty when there are problems, so the pack merges nothing
	std::vector<std::string> workers; // sorted res:// worker paths, kept separate from `modules`; cleared on problems
};
// A pack fits when `header` matches `expected` and every main module relied on by `pack`'s entries (including worker
// entries) has the same fingerprint in `running_fingerprints`. Entries for other packs are ignored.
PackMergePlan plan_pack_merge(const std::string& pack, const ExtensionFileStamp& header, const ExtensionFileStamp& expected,
		const std::vector<PackEntryFile>& entries, const ModuleFingerprints& running_fingerprints);

}
