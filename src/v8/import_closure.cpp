#include "import_closure.h"

#include <deque>

namespace godot {

ImportClosure import_closure(const std::vector<std::string>& roots,
		const std::function<std::optional<std::vector<std::string>>(const std::string&)>& imports_of,
		const std::function<bool(const std::string&)>& excluded_by_preset, const std::set<std::string>& added) {
	ImportClosure closure;
	std::set<std::string> reached;
	auto first_reached = [&](const std::string& path) { return !added.contains(path) && reached.insert(path).second; };
	std::deque<ImportedModule> pending;
	for (const std::string& root : roots)
		if (first_reached(root)) pending.push_back(ImportedModule{root, std::string()});
	while (!pending.empty()) {
		ImportedModule next = pending.front();
		pending.pop_front();
		std::optional<std::vector<std::string>> imports = imports_of(next.path);
		if (!imports) {
			closure.missing.push_back(next);
			continue;
		}
		closure.modules.push_back(next.path);
		for (const std::string& imported : *imports)
			if (!excluded_by_preset(imported) && first_reached(imported)) pending.push_back(ImportedModule{imported, next.path});
	}
	return closure;
}

}
