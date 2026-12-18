#include "import_closure.h"

#include <deque>
#include <map>

namespace godot {

ImportClosure import_closure(const std::vector<std::string>& roots,
		const std::function<std::optional<std::vector<std::string>>(const std::string&)>& imports_of,
		const std::function<bool(const std::string&)>& provided_elsewhere, const std::set<std::string>& added) {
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
		closure.modules.push_back(next);
		for (const std::string& imported : *imports)
			if (!provided_elsewhere(imported) && first_reached(imported)) pending.push_back(ImportedModule{imported, next.path});
	}
	return closure;
}

WorkerClosure worker_closure(const std::string& worker, const std::function<std::optional<std::vector<WorkerModuleImport>>(const std::string&)>& imports_of) {
	WorkerClosure closure;
	std::map<std::string, std::string> importer_of{{worker, std::string()}};
	auto chain_to = [&importer_of](std::string module) {
		std::vector<std::string> chain;
		for (; !module.empty(); module = importer_of[module]) chain.insert(chain.begin(), module);
		return chain;
	};
	std::deque<std::string> pending{worker};
	while (!pending.empty()) {
		std::string module = pending.front();
		pending.pop_front();
		std::optional<std::vector<WorkerModuleImport>> imports = imports_of(module);
		if (!imports) continue;
		closure.modules.push_back(module);
		for (const WorkerModuleImport& imported : *imports) {
			bool godot_module = imported.target.empty() && imported.specifier == "godot";
			if (!closure.refused && (godot_module || imported.worker)) closure.refused = RefusedWorkerImport{chain_to(module), godot_module ? std::string("godot") : imported.target};
			if (imported.target.empty() || imported.worker || importer_of.contains(imported.target)) continue;
			importer_of[imported.target] = module;
			pending.push_back(imported.target);
		}
	}
	return closure;
}

std::string refused_worker_import_text(const RefusedWorkerImport& refused) {
	std::string text;
	for (size_t at = 0; at < refused.chain.size(); ++at) text += at == 0 ? refused.chain[at] : (at == 1 ? " imports " : ", which imports ") + refused.chain[at];
	text += refused.chain.size() == 1 ? " imports " : ", which imports ";
	if (refused.imported == "godot")
		return text + "'godot': a worker's modules can't import 'godot', which only the main thread has; pass what the worker needs in its messages";
	std::string file = refused.imported.substr(refused.imported.find_last_of('/') + 1);
	return text + refused.imported + ": a worker's modules can't import a worker's module; start it with new Worker(import.meta.resolve(\"./" + file + "\"))";
}

}
