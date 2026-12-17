#pragma once

#include <optional>
#include <string>

#include "module_settings.h"

namespace jsb {

// Whether a pattern of typescript/modules/include or exclude names `path` (relative to res://), read as tsconfig.json's
// exclude reads its patterns: '*' and '?' never cross '/', "**/" is any number of folders (none included), and a
// pattern that matches one of the path's folders names everything in it. The pattern may start with res://, and
// one ending in '/' names a folder. A pattern that is res:// or empty names everything. Case-sensitive: an export's
// pack and Linux and Android file systems are.
bool module_pattern_matches(const std::string& pattern, const std::string& path);

enum class ModuleSetting { Include, Exclude };
struct ModuleExclusion {
	ModuleSetting setting = ModuleSetting::Exclude;
	std::string pattern; // for Exclude, the first of its patterns that names the path, as written
};
// Why the module settings leave a res:// path out: no include pattern names it, or an exclude pattern does. Empty
// when they keep it, and for a path outside res://, which they don't speak of.
std::optional<ModuleExclusion> module_exclusion(const std::string& path, const ModuleSettings& settings);

// What a path is to the language, decided in one place: every rule about .ts and .d.ts reads this.
enum class ScriptFileKind {
	TypeScript,         // a .ts the module settings keep: a script
	WorkerTypeScript,   // an included .worker.ts: runs in a Worker, never loaded as a Script
	TypeDeclaration,    // a .d.ts, whatever the module settings say
	ExcludedTypeScript, // a .ts the module settings leave out: as if it weren't a .ts
	Other,
};
ScriptFileKind script_file_kind(const std::string& path, const ModuleSettings& settings);

}
