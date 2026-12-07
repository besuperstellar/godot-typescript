#include "import_rewrites.h"

#include <algorithm>

namespace jsb {

namespace {

constexpr std::string_view RES = "res://";

bool is_relative(std::string_view specifier) { return specifier.starts_with("./") || specifier.starts_with("../"); }

// The names between '/', without empty ones, of a path with its res:// taken off.
std::vector<std::string> path_parts(std::string_view path) {
	if (path.starts_with(RES)) path.remove_prefix(RES.size());
	std::vector<std::string> parts;
	size_t begin = 0;
	while (begin <= path.size()) {
		size_t end = std::min(path.find('/', begin), path.size());
		if (end > begin) parts.emplace_back(path.substr(begin, end - begin));
		begin = end + 1;
	}
	return parts;
}

std::vector<std::string> folder_parts(std::string_view path) {
	std::vector<std::string> parts = path_parts(path);
	if (!parts.empty()) parts.pop_back();
	return parts;
}

std::string res_path(const std::vector<std::string>& parts) {
	std::string path(RES);
	for (size_t at = 0; at < parts.size(); ++at) path += (at == 0 ? "" : "/") + parts[at];
	return path;
}

// A relative specifier joined to a folder, as resolve_import joins it (Godot's path_join, then simplify_path, which
// keeps a ".." it can't take back).
std::string joined_path(std::vector<std::string> folders, std::string_view relative) {
	for (std::string& part : path_parts(relative)) {
		if (part == ".") continue;
		if (part == ".." && !folders.empty() && folders.back() != "..") folders.pop_back();
		else folders.push_back(std::move(part));
	}
	return res_path(folders);
}

std::string relative_from(const std::vector<std::string>& folders, const std::string& to) {
	std::vector<std::string> to_parts = path_parts(to);
	size_t common = 0;
	while (common < folders.size() && common + 1 < to_parts.size() && folders[common] == to_parts[common]) ++common;
	std::string specifier;
	for (size_t at = common; at < folders.size(); ++at) specifier += "../";
	if (specifier.empty()) specifier = "./";
	for (size_t at = common; at < to_parts.size(); ++at) specifier += (at == common ? "" : "/") + to_parts[at];
	return specifier;
}

const std::string& after_move(const std::map<std::string, std::string>& renames, const std::string& path) {
	auto moved = renames.find(path);
	return moved == renames.end() ? path : moved->second;
}

}

bool renames_of_dock_move(const std::map<std::string, std::string>& renames, const std::map<std::string, std::string>& dock_move) {
	return !dock_move.empty() && renames == dock_move;
}

std::string relative_specifier(const std::string& from, const std::string& to) { return relative_from(folder_parts(from), to); }

std::string rewrite_import_specifiers(std::string_view text, std::vector<SpecifierEdit> edits) {
	std::string rewritten(text);
	// From the last literal to the first, so each edit's range still holds when it is made.
	std::sort(edits.begin(), edits.end(), [](const SpecifierEdit& a, const SpecifierEdit& b) { return a.literal_begin > b.literal_begin; });
	for (const SpecifierEdit& edit : edits) {
		if (edit.literal_end > rewritten.size() || edit.literal_begin + 2 > edit.literal_end) continue;
		char quote = rewritten[edit.literal_begin];
		std::string literal(1, quote);
		for (char c : edit.specifier) {
			if (c == quote || c == '\\') literal += '\\';
			literal += c;
		}
		literal += quote;
		rewritten.replace(edit.literal_begin, edit.literal_end - edit.literal_begin, literal);
	}
	return rewritten;
}

std::vector<SpecifierEdit> plan_pack_import_edits(const std::string& module, const std::vector<PackModuleImport>& imports,
		const std::set<std::string>& pack_modules) {
	std::vector<SpecifierEdit> edits;
	for (const PackModuleImport& imported : imports) {
		if (imported.target.empty()) continue;
		std::string wanted;
		if (pack_modules.contains(imported.target)) wanted = relative_specifier(module, imported.target);
		else if (is_relative(imported.specifier) || imported.specifier.starts_with(RES)) wanted = imported.target;
		else continue;
		if (wanted != imported.specifier) edits.push_back(SpecifierEdit{imported.literal_begin, imported.literal_end, wanted});
	}
	return edits;
}

ImportRewrites plan_import_rewrites(const std::map<std::string, std::string>& renames, const std::vector<ModuleBeforeMove>& modules,
		const ModuleSettings& settings) {
	ImportRewrites rewrites;
	for (const ModuleBeforeMove& module : modules) {
		std::vector<SpecifierEdit> edits;
		for (const ImportBeforeMove& imported : module.imports) {
			if (imported.target.empty() || settings.imports.contains(imported.specifier)) continue;
			const std::string& target = after_move(renames, imported.target);
			if (imported.specifier.starts_with(RES)) {
				if (target != imported.target) edits.push_back(SpecifierEdit{imported.literal_begin, imported.literal_end, target});
			} else if (is_relative(imported.specifier) && joined_path(folder_parts(module.path), imported.specifier) != target) {
				edits.push_back(SpecifierEdit{imported.literal_begin, imported.literal_end, relative_specifier(module.path, target)});
			}
		}
		if (edits.empty()) continue;
		std::string text = rewrite_import_specifiers(module.text, std::move(edits));
		if (text != module.text) rewrites.modules.push_back(RewrittenModule{module.path, std::move(text)});
	}
	// A value is read from res://, as resolve_import reads it.
	for (const auto& [name, value] : settings.imports) {
		bool by_path = value.starts_with(RES);
		if (!by_path && !is_relative(value)) continue;
		auto moved = renames.find(by_path ? value : joined_path({}, value));
		if (moved == renames.end()) continue;
		rewrites.import_names[name] = by_path ? moved->second : relative_from({}, moved->second);
	}
	return rewrites;
}

}
