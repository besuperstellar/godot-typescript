#include "module_patterns.h"

#include <string_view>

namespace jsb {

namespace {

constexpr std::string_view PROJECT_ROOT = "res://";

bool glob_matches(std::string_view pattern, size_t at_pattern, std::string_view path, size_t at_path) {
	while (at_pattern < pattern.size()) {
		char c = pattern[at_pattern];
		bool starts_segment = at_pattern == 0 || pattern[at_pattern - 1] == '/';
		if (c == '*' && starts_segment && at_pattern + 1 < pattern.size() && pattern[at_pattern + 1] == '*') {
			// A trailing "**" is everything under the folder before it.
			if (at_pattern + 2 == pattern.size()) return at_path < path.size();
			if (pattern[at_pattern + 2] == '/') {
				if (glob_matches(pattern, at_pattern + 3, path, at_path)) return true;
				for (size_t at = at_path; at < path.size(); ++at)
					if (path[at] == '/' && glob_matches(pattern, at_pattern + 3, path, at + 1)) return true;
				return false;
			}
		}
		if (c == '*') {
			for (size_t at = at_path; at <= path.size(); ++at) {
				if (glob_matches(pattern, at_pattern + 1, path, at)) return true;
				if (at < path.size() && path[at] == '/') return false;
			}
			return false;
		}
		if (at_path >= path.size()) return false;
		if (c == '?') {
			if (path[at_path] == '/') return false;
			// One character, not one byte: past the UTF-8 continuation bytes.
			++at_path;
			while (at_path < path.size() && (static_cast<unsigned char>(path[at_path]) & 0xC0) == 0x80) ++at_path;
			++at_pattern;
			continue;
		}
		if (c != path[at_path]) return false;
		++at_pattern;
		++at_path;
	}
	return at_path == path.size();
}

bool ends_with_ignoring_case(const std::string& text, std::string_view suffix) {
	if (text.size() < suffix.size()) return false;
	size_t start = text.size() - suffix.size();
	for (size_t at = 0; at < suffix.size(); ++at) {
		char c = text[start + at];
		if (c >= 'A' && c <= 'Z') c = static_cast<char>(c - 'A' + 'a');
		if (c != suffix[at]) return false;
	}
	return true;
}

}

bool module_pattern_matches(const std::string& pattern, const std::string& path) {
	std::string_view glob = pattern;
	if (glob.starts_with(PROJECT_ROOT)) glob.remove_prefix(PROJECT_ROOT.size());
	bool names_folder = glob.ends_with('/');
	if (names_folder) glob.remove_suffix(1);
	if (glob.empty()) return true;
	if (!names_folder && glob_matches(glob, 0, path, 0)) return true;
	for (size_t at = path.find('/'); at != std::string::npos; at = path.find('/', at + 1))
		if (glob_matches(glob, 0, std::string_view(path).substr(0, at), 0)) return true;
	return false;
}

std::optional<ModuleExclusion> module_exclusion(const std::string& path, const ModuleSettings& settings) {
	if (!path.starts_with(PROJECT_ROOT)) return std::nullopt;
	std::string relative = path.substr(PROJECT_ROOT.size());
	bool included = false;
	for (const std::string& pattern : settings.include) {
		if (!module_pattern_matches(pattern, relative)) continue;
		included = true;
		break;
	}
	if (!included) return ModuleExclusion{ModuleSetting::Include, std::string()};
	for (const std::string& pattern : settings.exclude)
		if (module_pattern_matches(pattern, relative)) return ModuleExclusion{ModuleSetting::Exclude, pattern};
	return std::nullopt;
}

ScriptFileKind script_file_kind(const std::string& path, const ModuleSettings& settings) {
	if (ends_with_ignoring_case(path, ".d.ts")) return ScriptFileKind::TypeDeclaration;
	if (!ends_with_ignoring_case(path, ".ts")) return ScriptFileKind::Other;
	if (module_exclusion(path, settings)) return ScriptFileKind::ExcludedTypeScript;
	return ends_with_ignoring_case(path, ".worker.ts") ? ScriptFileKind::WorkerTypeScript : ScriptFileKind::TypeScript;
}

}
