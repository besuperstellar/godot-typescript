#pragma once

#include <optional>
#include <string>

// The extension's own files under res://.godot/typescript/ that describe modules, and the one beside an export: where
// each is, and whether one is current for this build. Std only, so the host tests (test/native/) run it.
namespace jsb {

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

// res://.godot/typescript/fingerprints/<path under res://>: the fingerprint of an exported module, beside it in the
// export's pack.
std::string fingerprint_path(const std::string& module);
// res://.godot/typescript/packs/<pack>.json: a pack's header, the declarations file's stamp with no module.
std::string pack_header_path(const std::string& pack);
// res://.godot/typescript/packs/<pack>/<path under res://>.json: one module of the pack, its script's declarations
// entry or its failure, and the main modules it relies on.
std::string pack_entry_path(const std::string& pack, const std::string& module);
// res://.godot/typescript/main-builds/<preset>.json: the project's copy of the fingerprints file of the preset's last
// export, with each of :/\?*"|%<> in the preset's name replaced by _.
std::string main_build_fingerprints_path(const std::string& preset);
// <export path without its extension>.typescript-fingerprints.json: the copy kept with a release.
std::string fingerprints_beside_export(const std::string& export_path);

}
