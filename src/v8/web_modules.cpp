#include "web_modules.h"

#include <cstdio>
#include <set>
#include <string_view>

#include "import_closure.h"

namespace godot {

namespace {

constexpr std::string_view RES = "res://";

// `text` as a double-quoted JSON string, which is also a JavaScript string literal.
std::string quoted(const std::string& text) {
	std::string literal = "\"";
	for (char c : text) {
		switch (c) {
			case '"': literal += "\\\""; break;
			case '\\': literal += "\\\\"; break;
			case '\n': literal += "\\n"; break;
			case '\r': literal += "\\r"; break;
			case '\t': literal += "\\t"; break;
			default:
				if (static_cast<unsigned char>(c) < 0x20) {
					char escaped[7];
					std::snprintf(escaped, sizeof(escaped), "\\u%04x", static_cast<unsigned>(c));
					literal += escaped;
				} else {
					literal += c;
				}
		}
	}
	return literal + "\"";
}

std::string file_name(const std::string& path) {
	size_t slash = path.rfind('/');
	return slash == std::string::npos ? path : path.substr(slash + 1);
}

}

const char* const WEB_PACK_WORKER_HOOK = "worker.js";

std::string web_pack_scripts_folder(const std::string& pack) { return pack + ".scripts"; }

std::string web_pack_workers_folder(const std::string& pack) { return pack + ".workers"; }

std::string web_module_file(const std::string& folder, const std::string& res_path) {
	std::string_view under_res(res_path);
	if (under_res.starts_with(RES)) under_res.remove_prefix(RES.size());
	return folder + "/" + std::string(under_res);
}

std::string registering_module(const std::string& path, const std::string& self_specifier, const std::string& javascript) {
	return javascript + "\nimport * as $typescriptModule from " + quoted(self_specifier) + "; globalThis.typescriptPage.registerModule(" + quoted(path) +
			", $typescriptModule);\n";
}

std::string worker_module_stub(const std::string& path) {
	std::string file = file_name(path);
	return "throw new TypeError(" + quoted(path + " is a worker's module, which runs on a thread of its own and no module imports: start it with new Worker(import.meta.resolve(\"./" + file + "\"))") + ");\n";
}

WebPackPlan web_pack_plan(const WebPackGathered& gathered, const jsb::ModuleFingerprints& main_build_fingerprints) {
	WebPackPlan plan;
	if (gathered.modules.empty() && gathered.workers.empty()) return plan;
	std::set<std::string> pack_modules(gathered.workers.begin(), gathered.workers.end());
	for (const WebPackModule& module : gathered.modules) pack_modules.insert(module.path);
	std::string folder = web_pack_scripts_folder(gathered.name);
	for (const std::string& worker : gathered.workers) plan.files.emplace_back(web_module_file(folder, worker), worker_module_stub(worker));
	for (const WebPackModule& module : gathered.modules) {
		for (const jsb::PackModuleImport& imported : module.imports)
			if (!imported.target.empty() && !pack_modules.contains(imported.target) && !main_build_fingerprints.contains(imported.target))
				plan.errors.push_back("typescript web export: " + module.path + " imports " + imported.target +
						", which neither the pack nor its main build has: export the main build with it");
		std::string javascript = jsb::rewrite_import_specifiers(module.javascript, jsb::plan_pack_import_edits(module.path, module.imports, pack_modules));
		plan.files.emplace_back(web_module_file(folder, module.path), registering_module(module.path, "./" + file_name(module.path), javascript));
	}
	// The modules are .ts files: in an export folder inside the project, Godot would take them for the project's scripts.
	plan.files.emplace_back(folder + "/.gdignore", std::string());
	if (!plan.errors.empty()) plan.files.clear();
	return plan;
}

WebWorkersPlan web_workers_plan(const std::string& folder, const std::string& hook, const std::vector<WebPackModule>& workers,
		const std::map<std::string, WebPackModule>& modules) {
	WebWorkersPlan plan;
	if (workers.empty()) return plan;
	std::map<std::string, const WebPackModule*> runnable;
	std::set<std::string> worker_paths;
	for (const WebPackModule& worker : workers) {
		runnable[worker.path] = &worker;
		worker_paths.insert(worker.path);
	}
	for (const auto& [path, module] : modules) runnable.emplace(path, &module);
	auto imports_of = [&](const std::string& path) -> std::optional<std::vector<WorkerModuleImport>> {
		auto found = runnable.find(path);
		if (found == runnable.end()) return std::nullopt;
		std::vector<WorkerModuleImport> imports;
		for (const jsb::PackModuleImport& imported : found->second->imports)
			imports.push_back(WorkerModuleImport{imported.specifier, imported.target, worker_paths.contains(imported.target)});
		return imports;
	};
	std::set<std::string> written;
	for (const WebPackModule& worker : workers) {
		WorkerClosure closure = worker_closure(worker.path, imports_of);
		if (closure.refused) {
			plan.errors.push_back("typescript web export: " + refused_worker_import_text(*closure.refused));
			continue;
		}
		for (const std::string& path : closure.modules) {
			if (!written.insert(path).second) continue;
			const WebPackModule& module = *runnable.at(path);
			std::vector<jsb::SpecifierEdit> edits;
			for (const jsb::PackModuleImport& imported : module.imports) {
				if (imported.target.empty()) continue;
				if (!runnable.contains(imported.target)) {
					plan.errors.push_back("typescript web export: " + path + " imports " + imported.target + ", which a worker runs and the export doesn't hold: export it with " + worker.path);
					continue;
				}
				std::string relative = jsb::relative_specifier(path, imported.target);
				if (relative != imported.specifier) edits.push_back(jsb::SpecifierEdit{imported.literal_begin, imported.literal_end, relative});
			}
			std::string file = web_module_file(folder, path);
			std::string javascript = jsb::rewrite_import_specifiers(module.javascript, edits);
			if (worker_paths.contains(path)) javascript += "\nimport " + quoted(jsb::relative_specifier("res://" + file, "res://" + hook)) + ";\n";
			plan.files.emplace_back(file, javascript);
		}
	}
	plan.files.emplace_back(folder + "/.gdignore", std::string());
	if (!plan.errors.empty()) plan.files.clear();
	return plan;
}

}
