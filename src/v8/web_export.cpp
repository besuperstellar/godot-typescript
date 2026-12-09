#include "web_export.h"

#include <algorithm>

#include <godot_cpp/classes/json.hpp>
#include <godot_cpp/classes/marshalls.hpp>

#include "script_files.h"
#include "web_modules.h"

namespace godot {

namespace {

constexpr const char* PREFIX = "typescript web export: ";
constexpr const char* INDEX_SCRIPT = "<script src=\"index.js\"></script>";

// typescript/loader.js, a module, with the manifest in place of MANIFEST.
constexpr const char* LOADER = R"(// Written by the TypeScript export plugin: the page runtime and the `godot` module, then the prelude and the modules under
// typescript/modules/evaluate_at_start, evaluated one by one in this order before the engine starts (the start hook
// waits for them). The page's modulepreload links fetch them all at once; each module registers itself as it ends.
const manifest = MANIFEST;
const ready = globalThis.typescriptReady;
try {
	const started = performance.now();
	await import('./page.js');
	await import('./godot.js');
	const page = globalThis.typescriptPage;
	page.setManifest(manifest);
	for (const path of manifest.start) {
		try {
			await import(path);
		} catch (error) {
			page.registerFailure(path, error);
			if (!manifest.expected_to_fail.includes(path)) console.error(`TypeScript: ${path} did not evaluate: ${error?.stack ?? error}`);
		}
	}
	console.log(`[typescript loader] imported ${manifest.start.length} modules in ${Math.round(performance.now() - started)} ms, before the engine started (${Math.round(performance.now())} ms after the page began loading)`);
	ready.resolve();
} catch (error) {
	ready.fail(String(error?.stack ?? error));
}
)";

constexpr const char* SCRIPTS_FOLDER = "scripts";

String script_file(const String& res_path) {
	return jsb::string_from_utf8(web_module_file(SCRIPTS_FOLDER, jsb::utf8_std_string(res_path)));
}

String script_url(const String& res_path) {
	return String("./") + script_file(res_path);
}

// A main build's module registers itself by its res:// path, which the import map names.
PackedByteArray registering_main_module(const String& path, const PackedByteArray& javascript) {
	std::string module = jsb::utf8_std_string(path);
	std::string registering = registering_module(module, module, std::string(reinterpret_cast<const char*>(javascript.ptr()), static_cast<size_t>(javascript.size())));
	PackedByteArray bytes;
	bytes.resize(static_cast<int64_t>(registering.size()));
	std::copy(registering.begin(), registering.end(), bytes.ptrw());
	return bytes;
}

bool has_module(const WebExportGathered& gathered, const String& path) {
	for (const std::pair<String, PackedByteArray>& module : gathered.modules)
		if (module.first == path) return true;
	return false;
}

PackedStringArray sorted_module_paths(const WebExportGathered& gathered) {
	PackedStringArray paths;
	for (const std::pair<String, PackedByteArray>& module : gathered.modules) paths.push_back(module.first);
	paths.sort();
	return paths;
}

Array array_of(const PackedStringArray& strings) {
	Array array;
	for (const String& text : strings) array.push_back(text);
	return array;
}

String sha256_base64(const String& text) {
	return Marshalls::get_singleton()->raw_to_base64(text.sha256_buffer());
}

// The text of every inline element named `tag` (a <script> with no src attribute, or a <style>), in page order.
PackedStringArray inline_texts(const String& html, const String& tag) {
	PackedStringArray texts;
	String opening = String("<") + tag;
	String closing = String("</") + tag + ">";
	int64_t at = html.find(opening);
	while (at >= 0) {
		int64_t tag_end = html.find(">", at);
		if (tag_end < 0) break;
		String attributes = html.substr(at + opening.length(), tag_end - at - opening.length());
		int64_t content_end = html.find(closing, tag_end + 1);
		if (content_end < 0) break;
		bool external = attributes.contains(" src=") || attributes.contains("\tsrc=") || attributes.contains("\nsrc=");
		if (!external && (attributes.is_empty() || attributes[0] == ' ' || attributes[0] == '\t' || attributes[0] == '\n'))
			texts.push_back(html.substr(tag_end + 1, content_end - tag_end - 1));
		at = html.find(opening, content_end + closing.length());
	}
	return texts;
}

}

// Godot's Engine makes a new prototype for each instance (SafeEngine), so the hook waits in the one global its start
// goes through: the Emscripten factory `Godot`, which engine.init calls once the wasm is fetched.
const char* const WEB_START_HOOK = R"((() => {
	const ready = {};
	ready.promise = new Promise((resolve, reject) => {
		ready.resolve = resolve;
		ready.reject = reject;
	});
	ready.fail = (reason) => {
		console.error(`[typescript loader] failed: ${reason}`);
		ready.reject(new Error(reason));
	};
	globalThis.typescriptReady = ready;
	document.getElementById('typescript-loader').addEventListener('error', () => ready.fail('typescript/loader.js, or a file it imports, did not load'));
	const createGodot = Godot;
	Godot = (moduleArg) => ready.promise.then(() => createGodot(moduleArg));
})();)";

bool web_export_applies(const ExportKind& kind, const PackedStringArray& features, bool packed_module, bool packed_extension) {
	return std::holds_alternative<MainBuildExport>(kind) && features.has("web") && (packed_module || packed_extension);
}

String web_import_map(const WebExportGathered& gathered) {
	Dictionary imports;
	imports["godot"] = "./typescript/godot.js";
	PackedStringArray paths = sorted_module_paths(gathered);
	for (const String& path : paths) imports[path] = script_url(path);
	for (const std::pair<const std::string, std::string>& mapped : gathered.module_settings.imports) {
		String name = jsb::string_from_utf8(mapped.first);
		jsb::ImportResolution resolution = jsb::resolve_import(name, "res://", gathered.module_settings);
		if (resolution.outcome == jsb::ImportOutcome::Script && has_module(gathered, resolution.path)) imports[name] = script_url(resolution.path);
	}
	Dictionary map;
	map["imports"] = imports;
	return JSON::stringify(map, "", false);
}

PackedStringArray web_start_manifest(const WebExportGathered& gathered) {
	PackedStringArray start;
	if (!gathered.prelude.is_empty() && has_module(gathered, gathered.prelude)) start.push_back(gathered.prelude);
	for (const String& path : sorted_module_paths(gathered)) {
		if (path == gathered.prelude) continue;
		if (jsb::folders_and_files_name(gathered.module_settings.evaluate_at_start, jsb::utf8_std_string(path))) start.push_back(path);
	}
	return start;
}

String page_with_scripts(const String& html, const String& import_map_json, const PackedStringArray& start, String& error) {
	int64_t index_script = html.find(INDEX_SCRIPT);
	int64_t first_script = html.find("<script");
	if (index_script < 0 || first_script < 0) {
		error = String(PREFIX) + "index.html has no " + INDEX_SCRIPT + ", where the start hook goes: export with Godot's own HTML shell";
		return String();
	}
	String head = String("<script type=\"importmap\">") + import_map_json + "</script>\n\t\t";
	for (const String& path : start) head += String("<link rel=\"modulepreload\" href=\"") + script_url(path).xml_escape(true) + "\">\n\t\t";
	head += "<script type=\"module\" src=\"typescript/loader.js\" id=\"typescript-loader\"></script>\n\t\t";
	String hook = String("\n\t\t<script>") + WEB_START_HOOK + "</script>";
	int64_t after_index = index_script + String(INDEX_SCRIPT).length();
	return html.substr(0, first_script) + head + html.substr(first_script, after_index - first_script) + hook + html.substr(after_index);
}

String csp_hashes(const String& html) {
	String scripts = "script-src";
	for (const String& text : inline_texts(html, "script")) scripts += String(" 'sha256-") + sha256_base64(text) + "'";
	String styles = "style-src";
	for (const String& text : inline_texts(html, "style")) styles += String(" 'sha256-") + sha256_base64(text) + "'";
	return scripts + "\n" + styles + "\n";
}

WebExportPlan web_export_plan(const WebExportGathered& gathered, const String& html) {
	WebExportPlan plan;
	if (gathered.features.has("threads"))
		plan.errors.push_back(String(PREFIX) + "the web build of the extension is single-threaded: turn Thread Support off");
	if (gathered.packed_extension && !gathered.features.has("web_extensions"))
		plan.errors.push_back(String(PREFIX) + "the page can't load the extension with Extensions Support off: turn Extensions Support on");
	if (gathered.packed_extension && !gathered.wasm_library_exists)
		plan.errors.push_back(String(PREFIX) + (gathered.wasm_library.is_empty() ? String("typescript.gdextension names no web.nothreads.wasm32 library") : gathered.wasm_library + String(" is missing")) + ": install the extension's web files");
	if (gathered.packed_extension && gathered.wasm_library_exists && !gathered.page_files_exist)
		plan.errors.push_back(String(PREFIX) + "web/page.js and web/godot.js are missing beside " + gathered.wasm_library + ": install the extension's web files");
	if (!gathered.modules.empty() && !gathered.packed_extension) {
		PackedStringArray paths = sorted_module_paths(gathered);
		String named = String(", ").join(paths.slice(0, 3)) + (paths.size() > 3 ? String(" and ") + String::num_int64(paths.size() - 3) + " more" : String());
		plan.errors.push_back(String(PREFIX) + "the export packs scripts (" + named + ") and leaves typescript.gdextension out: scripts need the extension: stop excluding it, or exclude those files if they are not scripts");
	}
	if (!plan.errors.is_empty()) return plan;
	String error;
	plan.html = page_with_scripts(html, web_import_map(gathered), web_start_manifest(gathered), error);
	if (!error.is_empty()) {
		plan.errors.push_back(error);
		plan.html = String();
		return plan;
	}
	for (const std::pair<String, PackedByteArray>& module : gathered.modules)
		plan.files.emplace_back(script_file(module.first), registering_main_module(module.first, module.second));
	// The modules are .ts files: in an export folder inside the project, Godot would take them for the project's scripts.
	plan.files.emplace_back("scripts/.gdignore", PackedByteArray());
	Dictionary manifest;
	manifest["modules"] = array_of(sorted_module_paths(gathered));
	Array expected_to_fail;
	for (const std::string& path : gathered.module_settings.expected_to_fail) expected_to_fail.push_back(jsb::string_from_utf8(path));
	manifest["expected_to_fail"] = expected_to_fail;
	manifest["start"] = array_of(web_start_manifest(gathered));
	String loader = String(LOADER).replace("MANIFEST", JSON::stringify(manifest, "", false));
	plan.files.emplace_back("typescript/loader.js", loader.to_utf8_buffer());
	plan.csp_hashes = csp_hashes(plan.html);
	return plan;
}

}
