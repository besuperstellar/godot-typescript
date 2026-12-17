#include "export_plugin.h"

#include <algorithm>
#include <deque>

#include <godot_cpp/classes/config_file.hpp>
#include <godot_cpp/classes/dir_access.hpp>
#include <godot_cpp/classes/editor_export_preset.hpp>
#include <godot_cpp/classes/editor_file_system.hpp>
#include <godot_cpp/classes/editor_interface.hpp>
#include <godot_cpp/classes/file_system_dock.hpp>
#include <godot_cpp/classes/json.hpp>
#include <godot_cpp/classes/file_access.hpp>
#include <godot_cpp/classes/os.hpp>
#include <godot_cpp/classes/project_settings.hpp>
#include <godot_cpp/classes/scene_tree.hpp>
#include <godot_cpp/classes/time.hpp>
#include <godot_cpp/godot.hpp>
#include <godot_cpp/variant/utility_functions.hpp>

#include "bindings.h"
#include "declarations.h"
#include "declarations_writer.h"
#include "extension_files.h"
#include "file_system_pass.h"
#include "import_closure.h"
#include "language.h"
#include "runtime.h"
#include "script_files.h"
#include "ts_files.h"
#include "web_modules.h"
#include "worker_runtime.h"

namespace jsb {
extern const char* dependency_sources_hash; // the generated dependency_sources.gen.cpp
}

namespace godot {

namespace {

// Holds {"dependency_sources_hash": "<hash>"}: the hash of the sources that decided the dependencies Godot cached.
constexpr const char* DEPENDENCY_SCAN_FILE = "res://.godot/typescript/dependency-scan.json";
constexpr const char* DEPENDENCY_SCAN_KEY = "dependency_sources_hash";

bool dependency_scan_matches() {
	if (!FileAccess::file_exists(DEPENDENCY_SCAN_FILE)) return false;
	Ref<JSON> json;
	json.instantiate();
	if (json->parse(FileAccess::get_file_as_string(DEPENDENCY_SCAN_FILE)) != OK || json->get_data().get_type() != Variant::DICTIONARY) return false;
	return String(Dictionary(json->get_data()).get(DEPENDENCY_SCAN_KEY, String())) == String(jsb::dependency_sources_hash);
}

void write_dependency_scan() {
	DirAccess::make_dir_recursive_absolute(String(DEPENDENCY_SCAN_FILE).get_base_dir());
	Dictionary data;
	data[DEPENDENCY_SCAN_KEY] = String(jsb::dependency_sources_hash);
	Ref<FileAccess> file = FileAccess::open(DEPENDENCY_SCAN_FILE, FileAccess::WRITE);
	if (file.is_valid()) file->store_string(JSON::stringify(data) + "\n");
}

std::optional<std::vector<std::string>> dependencies_of_file(const std::string& path, const jsb::ModuleSettings& settings) {
	String module = jsb::string_from_utf8(path);
	if (!FileAccess::file_exists(module)) return std::nullopt;
	PackedByteArray bytes = FileAccess::get_file_as_bytes(module);
	std::vector<std::string> dependencies;
	for (const String& script : jsb::module_dependencies(std::string_view(reinterpret_cast<const char*>(bytes.ptr()), static_cast<size_t>(bytes.size())), module, settings))
		dependencies.push_back(jsb::utf8_std_string(script));
	return dependencies;
}

std::optional<std::vector<WorkerModuleImport>> worker_imports_of_file(const std::string& path, const jsb::ModuleSettings& settings) {
	String module = jsb::string_from_utf8(path);
	if (!FileAccess::file_exists(module)) return std::nullopt;
	PackedByteArray bytes = FileAccess::get_file_as_bytes(module);
	return jsb::worker_module_imports(std::string_view(reinterpret_cast<const char*>(bytes.ptr()), static_cast<size_t>(bytes.size())), module, settings);
}

// A module's fingerprint: the SHA-256 of fingerprint_text over amaro's transform-mode output, which drops comments,
// whitespace and types. Main thread only, as stripping is.
bool module_fingerprint(const String& source, const String& path, String& fingerprint, String& error) {
	jsb::Runtime* runtime = jsb::Runtime::get();
	if (runtime == nullptr) {
		error = path + String(": the JavaScript runtime has shut down");
		return false;
	}
	String transformed;
	if (!runtime->strip_types(source, path, jsb::StripMode::Transform, transformed, error)) return false;
	fingerprint = jsb::string_from_utf8(fingerprint_text(TYPESCRIPT_AMARO_VERSION, jsb::utf8_std_string(transformed))).sha256_text();
	return true;
}

std::string text_of(const PackedByteArray& bytes) {
	return std::string(reinterpret_cast<const char*>(bytes.ptr()), static_cast<size_t>(bytes.size()));
}

PackedByteArray bytes_of(const std::string& text) {
	PackedByteArray bytes;
	bytes.resize(static_cast<int64_t>(text.size()));
	std::copy(text.begin(), text.end(), bytes.ptrw());
	return bytes;
}

String option_text(const Variant& value) {
	return value.get_type() == Variant::STRING ? String(value).strip_edges() : String();
}

// The script each plugin in editor_plugins/enabled names, as Godot reads it (EditorNode::set_addon_plugin_enabled):
// [plugin] script joined to its plugin.cfg's folder, an entry not starting with res:// being the folder's name in
// res://addons/.
std::vector<std::string> enabled_plugin_scripts() {
	std::vector<std::string> scripts;
	Variant enabled = ProjectSettings::get_singleton()->get_setting("editor_plugins/enabled", PackedStringArray());
	if (enabled.get_type() != Variant::PACKED_STRING_ARRAY) return scripts;
	for (String config_path : PackedStringArray(enabled)) {
		if (!config_path.begins_with("res://")) config_path = String("res://addons/").path_join(config_path).path_join("plugin.cfg");
		Ref<ConfigFile> config;
		config.instantiate();
		if (config->load(config_path) != OK) continue;
		String script = config->get_value("plugin", "script", String());
		if (!script.is_empty()) scripts.push_back(jsb::utf8_std_string(config_path.get_base_dir().path_join(script)));
	}
	return scripts;
}

bool is_command_line_export() {
	for (const String& argument : OS::get_singleton()->get_cmdline_args())
		if (argument == "--export-release" || argument == "--export-debug" || argument == "--export-pack" || argument == "--export-patch") return true;
	return false;
}

void remove_recursively(const String& path) {
	if (!DirAccess::dir_exists_absolute(path)) {
		if (FileAccess::file_exists(path)) DirAccess::remove_absolute(path);
		return;
	}
	Ref<DirAccess> directory = DirAccess::open(path);
	if (directory.is_null()) return;
	directory->set_include_hidden(true);
	for (const String& name : directory->get_files()) DirAccess::remove_absolute(path.path_join(name));
	// get_directories lists a link to a folder (a framework's Versions/Current) too: remove the link, never what it
	// points to.
	for (const String& name : directory->get_directories()) {
		if (directory->is_link(path.path_join(name))) DirAccess::remove_absolute(path.path_join(name));
		else remove_recursively(path.path_join(name));
	}
	DirAccess::remove_absolute(path);
}

}

// Godot's own rule for its files (editor/export/editor_export_platform.cpp:691-716 in 4.7.2): a filter names a file when
// it matches, ignoring case, the file's res:// path or that path without res://.
bool excluded_by_preset(const PackedStringArray& filters, const String& path) {
	String without_root = path.trim_prefix("res://");
	for (const String& filter : filters)
		if (path.matchn(filter) || without_root.matchn(filter)) return true;
	return false;
}

TsExportAction ts_export_action(const String& path, const jsb::ModuleSettings& settings) {
	jsb::ScriptFileKind kind = jsb::script_file_kind(path, settings);
	if (kind == jsb::ScriptFileKind::TypeDeclaration || kind == jsb::ScriptFileKind::ExcludedTypeScript || path.get_file() == "tsconfig.json") return TsExportAction::Skip;
	if (kind == jsb::ScriptFileKind::TypeScript || kind == jsb::ScriptFileKind::WorkerTypeScript) return TsExportAction::Strip;
	return TsExportAction::Keep;
}

FailedExportSteps failed_export_steps(const PackedStringArray& failures, bool is_command_line) {
	FailedExportSteps steps;
	steps.message = String("TypeScript: the export failed: ") + String::num_int64(failures.size()) + (failures.size() == 1 ? " file" : " files");
	for (const String& failure : failures) steps.message += String("\n") + failure;
	steps.exit_with_failure = is_command_line && !failures.is_empty();
	return steps;
}

String TypeScriptExportPlugin::_get_name() const { return "TypeScript"; }

bool TypeScriptExportPlugin::_supports_platform(const Ref<EditorExportPlatform>&) const { return true; }

TypedArray<Dictionary> TypeScriptExportPlugin::_get_export_options(const Ref<EditorExportPlatform>&) const {
	TypedArray<Dictionary> options;
	for (const char* name : {PACK_MAIN_PRESET_OPTION, PACK_MAIN_FINGERPRINTS_OPTION}) {
		Dictionary property;
		property["name"] = name;
		property["type"] = Variant::STRING;
		if (String(name) == PACK_MAIN_FINGERPRINTS_OPTION) {
			property["hint"] = PROPERTY_HINT_GLOBAL_FILE;
			property["hint_string"] = "*.json";
		}
		Dictionary option;
		option["option"] = property;
		option["default_value"] = String();
		options.push_back(option);
	}
	return options;
}

// Reads the pack options as the export begins: a refused export (failures says why) gets no kind.
std::optional<ExportKind> TypeScriptExportPlugin::decide_kind(const String& path) {
	ExportKindChoice choice = choose_export_kind(jsb::utf8_std_string(option_text(get_option(PACK_MAIN_PRESET_OPTION))),
			jsb::utf8_std_string(option_text(get_option(PACK_MAIN_FINGERPRINTS_OPTION))), jsb::utf8_std_string(path));
	if (const ExportKindRefusal* refusal = std::get_if<ExportKindRefusal>(&choice)) {
		fail(jsb::string_from_utf8(refusal->message));
		return std::nullopt;
	}
	if (const PackExportChoice* pack = std::get_if<PackExportChoice>(&choice)) {
		std::optional<PackExport> read = read_main_build_fingerprints(*pack);
		if (!read) return std::nullopt;
		return ExportKind(std::move(*read));
	}
	return ExportKind(MainBuildExport{});
}

std::optional<PackExport> TypeScriptExportPlugin::read_main_build_fingerprints(const PackExportChoice& choice) {
	main_build_fingerprints_file = jsb::string_from_utf8(choice.fingerprints_path);
	if (!FileAccess::file_exists(main_build_fingerprints_file)) {
		fail(String("no fingerprints file at ") + main_build_fingerprints_file + ": " + jsb::string_from_utf8(choice.missing_fix));
		return std::nullopt;
	}
	Ref<JSON> json;
	json.instantiate();
	if (json->parse(FileAccess::get_file_as_string(main_build_fingerprints_file)) != OK || json->get_data().get_type() != Variant::DICTIONARY) {
		fail(main_build_fingerprints_file + " is not a fingerprints file: export the main build again");
		return std::nullopt;
	}
	Dictionary data = json->get_data();
	String staleness = file_staleness(data, MAIN_BUILD_FINGERPRINTS_FORMAT);
	if (!staleness.is_empty()) {
		fail(main_build_fingerprints_file + " " + staleness + ": export the main build again");
		return std::nullopt;
	}
	PackExport pack;
	pack.name = choice.name;
	Dictionary modules = data.get("modules", Dictionary());
	Array paths = modules.keys();
	for (int64_t at = 0; at < paths.size(); ++at) pack.main_build_fingerprints[jsb::utf8_std_string(paths[at])] = jsb::utf8_std_string(modules[paths[at]]);
	return pack;
}

void TypeScriptExportPlugin::_export_begin(const PackedStringArray& features, bool, const String& path, uint32_t) {
	export_path = path;
	web = features.has("web");
	web_gathered = WebExportGathered();
	web_gathered.features = features;
	web_gathered.module_settings = *jsb::current_module_settings();
	// Linux, Windows (unless the pack is embedded) and the web write <name>.pck beside the file at the export path; a
	// .pck or a .zip at that path is the whole export.
	Ref<EditorExportPlatform> platform = get_export_platform();
	bool pack_beside = platform.is_valid() && (platform->is_class("EditorExportPlatformWeb") || (platform->is_class("EditorExportPlatformPC") && !bool(get_option("binary_format/embed_pck"))));
	String extension = path.get_extension().to_lower();
	pack_beside_path = pack_beside && extension != "pck" && extension != "zip" ? path.get_basename() + ".pck" : String();
	preset_exclude_filters.clear();
	preset_name = String();
	Ref<EditorExportPreset> preset = get_export_preset();
	if (preset.is_valid()) {
		preset_name = preset->get_preset_name();
		for (const String& filter : preset->get_exclude_filter().split(","))
			if (!filter.strip_edges().is_empty()) preset_exclude_filters.push_back(filter.strip_edges());
	}
	added_modules.clear();
	missing_modules.clear();
	module_fingerprints.clear();
	imports_read.clear();
	checkout_fingerprints.clear();
	declared_scripts = Dictionary();
	declared_failures = Dictionary();
	main_build_fingerprints_file = String();
	failures.clear();
	stripped_count = 0;
	stripped_usec = 0;
	fingerprinted_usec = 0;
	kind = decide_kind(path);
	if (!kind) return;
	// The declarations, completed as the headless writer completes them, ship in every export: a main build's as the
	// declarations file, a pack's as its header and its modules' entries. Files added in _export_end come too late, and
	// .godot/ is not exported otherwise. The stripped_at_export mark says every .ts in the pck holds the JavaScript
	// this export strips it to. The shipped file has no module list, since _export_begin runs before the export knows
	// which modules it ships. In the exported main build, module_manifest (src/shared/declarations.cpp) reads the module
	// list from the fingerprint files strip_and_add adds.
	DeclarationsCompletion completion = complete_declarations();
	for (const String& failure : completion.failures) {
		failures.push_back(failure);
		UtilityFunctions::push_error("TypeScript: ", failure);
		if (platform.is_valid()) platform->add_message(EditorExportPlatform::EXPORT_MESSAGE_ERROR, "TypeScript", failure);
	}
	const PackExport* pack = std::get_if<PackExport>(&*kind);
	if (pack == nullptr) {
		add_file(DECLARATIONS_FILE, declarations_file_text(true).to_utf8_buffer(), false);
		return;
	}
	Ref<JSON> json;
	json.instantiate();
	if (json->parse(declarations_file_text(true)) == OK && json->get_data().get_type() == Variant::DICTIONARY) {
		Dictionary completed = json->get_data();
		declared_scripts = completed.get("scripts", Dictionary());
		declared_failures = completed.get("failed", Dictionary());
	}
	add_file(jsb::string_from_utf8(jsb::pack_header_path(pack->name)), declarations_file_text(true, [](const String&) { return false; }).to_utf8_buffer(), false);
}

bool TypeScriptExportPlugin::provided_elsewhere(const std::string& module) const {
	if (const PackExport* pack = std::get_if<PackExport>(&*kind)) return pack->main_build_fingerprints.contains(module);
	return excluded_by_preset(preset_exclude_filters, jsb::string_from_utf8(module));
}

std::optional<std::vector<std::string>> TypeScriptExportPlugin::imports_of(const std::string& module) {
	auto read = imports_read.find(module);
	if (read == imports_read.end()) read = imports_read.emplace(module, dependencies_of_file(module, web_gathered.module_settings)).first;
	return read->second;
}

std::optional<std::string> TypeScriptExportPlugin::checkout_fingerprint(const std::string& module) {
	auto computed = checkout_fingerprints.find(module);
	if (computed != checkout_fingerprints.end()) return computed->second;
	String path = jsb::string_from_utf8(module);
	String fingerprint;
	String error;
	std::optional<std::string> result;
	if (FileAccess::file_exists(path) && module_fingerprint(FileAccess::get_file_as_string(path), path, fingerprint, error)) result = jsb::utf8_std_string(fingerprint);
	checkout_fingerprints.emplace(module, result);
	return result;
}

// The extension's own .gdextension: where its web library is, read from the file, and whether the page's files are
// beside it.
void TypeScriptExportPlugin::gather_extension(const String& path) {
	web_gathered.packed_extension = true;
	Ref<ConfigFile> config;
	config.instantiate();
	if (config->load(path) != OK) return;
	String library = config->get_value("libraries", "web.nothreads.wasm32", String());
	if (library.is_empty()) return;
	web_gathered.wasm_library = library.is_relative_path() ? path.get_base_dir().path_join(library) : library;
	web_gathered.wasm_library_exists = FileAccess::file_exists(web_gathered.wasm_library);
	String page = web_gathered.wasm_library.get_base_dir().path_join("web");
	web_gathered.page_files_exist = FileAccess::file_exists(page.path_join("page.js")) && FileAccess::file_exists(page.path_join("godot.js")) && FileAccess::file_exists(page.path_join("worker.js"));
}

void TypeScriptExportPlugin::fail(const String& failure) {
	failures.push_back(failure);
	UtilityFunctions::push_error(failure.begins_with("typescript web export: ") ? failure : String("TypeScript: ") + failure);
	Ref<EditorExportPlatform> platform = get_export_platform();
	if (platform.is_valid()) platform->add_message(EditorExportPlatform::EXPORT_MESSAGE_ERROR, "TypeScript", failure);
}

void TypeScriptExportPlugin::_export_file(const String& path, const String&, const PackedStringArray&) {
	if (web && path.get_file() == "typescript.gdextension") gather_extension(path);
	TsExportAction action = ts_export_action(path, web_gathered.module_settings);
	if (action == TsExportAction::Keep) return;
	skip(); // a .ts, a .d.ts or a tsconfig.json: no TypeScript source reaches an export
	if (action == TsExportAction::Skip || !kind) return;
	const PackExport* pack = std::get_if<PackExport>(&*kind);
	std::string root = jsb::utf8_std_string(path);
	// Godot hands a pack the main modules its scripts import, as their dependencies (TypeScriptLoader::_get_dependencies).
	if (pack != nullptr && pack->main_build_fingerprints.contains(root)) return;
	ImportClosure closure = import_closure({root}, [this](const std::string& module) { return imports_of(module); },
			[this](const std::string& module) { return provided_elsewhere(module); }, added_modules);
	// Godot hands over a .ts that doesn't exist when a module's cached dependencies name it, and would store it empty.
	for (const ImportedModule& missing : closure.missing) {
		std::string& importer = missing_modules[missing.path];
		if (importer.empty()) importer = missing.importer;
	}
	for (const ImportedModule& module : closure.modules) {
		added_modules.insert(module.path);
		String module_path = jsb::string_from_utf8(module.path);
		if (pack != nullptr && excluded_by_preset(preset_exclude_filters, module_path)) {
			fail(jsb::string_from_utf8(module.importer) + " imports " + module_path + ", which the pack's preset excludes and the main build doesn't have: stop excluding it, or export the main build with it");
			continue;
		}
		if (jsb::script_file_kind(module_path, web_gathered.module_settings) == jsb::ScriptFileKind::WorkerTypeScript) {
			WorkerClosure worker = worker_closure(module.path, [this](const std::string& path) { return worker_imports_of_file(path, web_gathered.module_settings); });
			if (worker.refused) fail(jsb::string_from_utf8(refused_worker_import_text(*worker.refused)));
		}
		if (strip_and_add(module_path) && pack != nullptr) describe_pack_module(*pack, module.path);
	}
}

bool TypeScriptExportPlugin::strip_and_add(const String& path) {
	uint64_t started = Time::get_singleton()->get_ticks_usec();
	String failure;
	String stripped;
	String source = FileAccess::get_file_as_string(path);
	jsb::Runtime* runtime = jsb::Runtime::get();
	if (runtime == nullptr)
		failure = path + String(": the JavaScript runtime has shut down");
	else if (runtime->strip_types(source, path, jsb::StripMode::StripOnly, stripped, failure)) {
		uint64_t stripped_at = Time::get_singleton()->get_ticks_usec();
		// Only a main build's modules get fingerprint files. At run time, module_manifest (src/shared/declarations.cpp)
		// reads an export's module list from the fingerprint folder, so fingerprint files in a mounted pack would let
		// evaluate_ahead evaluate the pack's modules before add_pack_modules merges their declarations.
		bool main_build = std::holds_alternative<MainBuildExport>(*kind);
		String fingerprint;
		// No pack could be checked against this build without the module's fingerprint.
		if (main_build && !module_fingerprint(source, path, fingerprint, failure)) {
			fail(failure);
			return false;
		}
		PackedByteArray javascript = stripped.to_utf8_buffer();
		// Web exports run scripts from scripts/ and workers from workers/, keeping empty .ts placeholders in the .pck for
		// Godot's loader.
		bool worker = jsb::script_file_kind(path, web_gathered.module_settings) == jsb::ScriptFileKind::WorkerTypeScript;
		if (web) (worker ? web_gathered.workers : web_gathered.modules).emplace_back(path, javascript);
		add_file(path, web ? PackedByteArray() : javascript, false);
		if (main_build) {
			add_file(jsb::string_from_utf8(jsb::fingerprint_path(jsb::utf8_std_string(path))), fingerprint.to_utf8_buffer(), false);
			module_fingerprints[jsb::utf8_std_string(path)] = jsb::utf8_std_string(fingerprint);
		}
		stripped_count += 1;
		stripped_usec += static_cast<int64_t>(stripped_at - started);
		fingerprinted_usec += static_cast<int64_t>(Time::get_singleton()->get_ticks_usec() - stripped_at);
		return true;
	}
	fail(failure);
	return false;
}

// The module's entry under the pack's folder: its script's declarations entry or its failure, and each main module it
// relies on with the main build's fingerprint, which the mount compares with the running build's.
void TypeScriptExportPlugin::describe_pack_module(const PackExport& pack, const std::string& module) {
	MainModulesReliedOn relied = main_modules_relied_on(module, [this](const std::string& path) { return imports_of(path); },
			[this](const std::string& path) { return checkout_fingerprint(path); }, pack.main_build_fingerprints);
	if (relied.differing) {
		fail(jsb::string_from_utf8(relied.differing->path) + ", which " + jsb::string_from_utf8(relied.differing->importer) +
				" imports, has changed since the main build: its fingerprint here isn't the one " + main_build_fingerprints_file +
				" holds. Export the main build again, or export the pack from the main build's sources");
		return;
	}
	Dictionary relies_on;
	for (const auto& [path, fingerprint] : relied.fingerprints) relies_on[jsb::string_from_utf8(path)] = jsb::string_from_utf8(fingerprint);
	Dictionary entry;
	entry["relies_on"] = relies_on;
	String path = jsb::string_from_utf8(module);
	// Marks worker entries so merge_pack_declarations omits them from main-thread evaluation.
	if (jsb::script_file_kind(path, web_gathered.module_settings) == jsb::ScriptFileKind::WorkerTypeScript) entry["worker"] = true;
	if (declared_scripts.has(path)) entry["script"] = declared_scripts[path];
	else if (declared_failures.has(path)) entry["failed"] = declared_failures[path];
	add_file(jsb::string_from_utf8(jsb::pack_entry_path(pack.name, module)), JSON::stringify(entry, "", true, true).to_utf8_buffer(), false);
}

// After the platform wrote index.html: plans the page's part, then writes all of it, or fails the export with
// nothing written.
void TypeScriptExportPlugin::write_web_export() {
	jsb::Runtime* runtime = jsb::Runtime::get();
	web_gathered.prelude = runtime == nullptr ? String() : runtime->prelude_path();
	String html = FileAccess::get_file_as_string(export_path);
	WebExportPlan plan = web_export_plan(web_gathered, html);
	for (const String& error : plan.errors) fail(error);
	if (!failures.is_empty()) return;
	String folder = export_path.get_base_dir();
	String page = web_gathered.wasm_library.get_base_dir().path_join("web");
	plan.files.emplace_back("typescript/page.js", FileAccess::get_file_as_bytes(page.path_join("page.js")));
	plan.files.emplace_back("typescript/godot.js", FileAccess::get_file_as_bytes(page.path_join("godot.js")));
	plan.files.emplace_back("typescript/worker.js", FileAccess::get_file_as_bytes(page.path_join("worker.js")));
	plan.files.emplace_back("typescript/csp-hashes.txt", plan.csp_hashes.to_utf8_buffer());
	plan.files.emplace_back(export_path.get_file(), plan.html.to_utf8_buffer());
	for (const std::pair<String, PackedByteArray>& file : plan.files) {
		String target = folder.path_join(file.first);
		DirAccess::make_dir_recursive_absolute(target.get_base_dir());
		Ref<FileAccess> written = FileAccess::open(target, FileAccess::WRITE);
		if (written.is_null() || !written->store_buffer(file.second)) {
			fail(String("typescript web export: could not write ") + target);
			return;
		}
	}
	UtilityFunctions::print_verbose("TypeScript: the page imports ", web_start_manifest(web_gathered).size(), " of ", static_cast<int64_t>(web_gathered.modules.size()), " modules before the engine starts");
}

// After Godot wrote the .pck: plans the pack's folder of modules, then replaces the folder an earlier export left with
// all of it, or fails the export with nothing written.
void TypeScriptExportPlugin::write_web_pack(const PackExport& pack) {
	const jsb::ModuleSettings& settings = web_gathered.module_settings;
	WebPackGathered gathered;
	gathered.name = pack.name;
	for (const std::pair<String, PackedByteArray>& added : web_gathered.modules) gathered.modules.push_back(web_module(added.first, text_of(added.second), settings, true));
	for (const std::pair<String, PackedByteArray>& added : web_gathered.workers) gathered.workers.push_back(jsb::utf8_std_string(added.first));
	WebPackPlan plan = web_pack_plan(gathered, pack.main_build_fingerprints);
	for (const std::string& error : plan.errors) fail(jsb::string_from_utf8(error));
	// Browser Workers lack an import map, so <pack>.workers/ must include copies of any main-build modules a pack worker
	// reaches; describe_pack_module already verified that the checkout's copies match pack.main_build_fingerprints.
	std::vector<WebPackModule> workers;
	for (const std::pair<String, PackedByteArray>& added : web_gathered.workers) workers.push_back(web_module(added.first, text_of(added.second), settings, false));
	std::map<std::string, WebPackModule> modules;
	for (const std::pair<String, PackedByteArray>& added : web_gathered.modules) modules.emplace(jsb::utf8_std_string(added.first), web_module(added.first, text_of(added.second), settings, false));
	std::deque<const WebPackModule*> pending;
	for (const WebPackModule& worker : workers) pending.push_back(&worker);
	while (!pending.empty()) {
		const WebPackModule* module = pending.front();
		pending.pop_front();
		for (const jsb::PackModuleImport& imported : module->imports) {
			if (imported.target.empty() || modules.contains(imported.target) || !pack.main_build_fingerprints.contains(imported.target)) continue;
			String path = jsb::string_from_utf8(imported.target);
			String stripped;
			String error;
			jsb::Runtime* runtime = jsb::Runtime::get();
			if (runtime == nullptr || !runtime->strip_types(FileAccess::get_file_as_string(path), path, jsb::StripMode::StripOnly, stripped, error)) {
				fail(error.is_empty() ? path + String(": the JavaScript runtime has shut down") : error);
				continue;
			}
			pending.push_back(&modules.emplace(imported.target, web_module(path, jsb::utf8_std_string(stripped), settings, false)).first->second);
		}
	}
	std::string workers_folder = web_pack_workers_folder(pack.name);
	WebWorkersPlan workers_plan = web_workers_plan(workers_folder, workers_folder + "/" + WEB_PACK_WORKER_HOOK, workers, modules);
	for (const std::string& error : workers_plan.errors) fail(jsb::string_from_utf8(error));
	if (!failures.is_empty()) return;
	String folder = export_path.get_base_dir();
	String scripts = folder.path_join(jsb::string_from_utf8(web_pack_scripts_folder(pack.name)));
	String workers_path = folder.path_join(jsb::string_from_utf8(workers_folder));
	remove_recursively(scripts);
	remove_recursively(workers_path);
	std::vector<std::pair<std::string, PackedByteArray>> files;
	for (const std::pair<std::string, std::string>& file : plan.files) files.emplace_back(file.first, bytes_of(file.second));
	for (const std::pair<std::string, std::string>& file : workers_plan.files) files.emplace_back(file.first, bytes_of(file.second));
	// Copy worker.js into <pack>.workers/ so pack workers can import it relatively when served from another path.
	String library;
	godot::gdextension_interface::get_library_path(godot::gdextension_interface::library, library._native_ptr());
	if (!workers.empty()) files.emplace_back(workers_folder + "/" + WEB_PACK_WORKER_HOOK, FileAccess::get_file_as_bytes(library.get_base_dir().path_join("web/worker.js")));
	for (const std::pair<std::string, PackedByteArray>& file : files) {
		String target = folder.path_join(jsb::string_from_utf8(file.first));
		DirAccess::make_dir_recursive_absolute(target.get_base_dir());
		Ref<FileAccess> written = FileAccess::open(target, FileAccess::WRITE);
		if (written.is_null() || !written->store_buffer(file.second)) {
			fail(String("typescript web export: could not write ") + target);
			remove_recursively(scripts);
			remove_recursively(workers_path);
			return;
		}
	}
}

// Written at _export_end, so it lists what the export holds, the modules import_closure added included. That's too
// late for the pck, so both copies are outside it: the project's, which typescript/pack/main_preset reads, and the
// one beside the export, to keep with a release for typescript/pack/main_fingerprints.
void TypeScriptExportPlugin::write_main_build_fingerprints() {
	Dictionary data = this_build_file_stamp(MAIN_BUILD_FINGERPRINTS_FORMAT);
	Dictionary modules;
	for (const auto& [module, fingerprint] : module_fingerprints) modules[jsb::string_from_utf8(module)] = jsb::string_from_utf8(fingerprint);
	data["modules"] = modules;
	PackedByteArray text = (JSON::stringify(data, "\t", true, true) + "\n").to_utf8_buffer();
	String beside = jsb::string_from_utf8(jsb::fingerprints_beside_export(jsb::utf8_std_string(export_path)));
	String in_project = jsb::string_from_utf8(jsb::main_build_fingerprints_path(jsb::utf8_std_string(preset_name)));
	for (const String& target : {beside, in_project}) {
		DirAccess::make_dir_recursive_absolute(target.get_base_dir());
		Ref<FileAccess> written = FileAccess::open(target, FileAccess::WRITE);
		if (written.is_null() || !written->store_buffer(text)) {
			fail(String("could not write ") + target);
			DirAccess::remove_absolute(beside);
			return;
		}
	}
}

// Runs after Godot has written the export (a .pck in place, a .zip or .apk moved there from a temporary file, an
// executable or web page with its .pck beside it), so what is at export_path and pack_beside_path is this export's.
void TypeScriptExportPlugin::_export_end() {
	Ref<EditorExportPlatform> platform = get_export_platform();
	bool pack = kind && std::holds_alternative<PackExport>(*kind);
	for (const std::pair<const std::string, std::string>& missing : missing_modules) {
		String imported = missing.second.empty() ? String() : String(", and ") + jsb::string_from_utf8(missing.second) + " imports it";
		if (pack) {
			fail(jsb::string_from_utf8(missing.first) + " doesn't exist" + imported + ": the pack can't carry it, and the main build doesn't have it");
			continue;
		}
		String warning = jsb::string_from_utf8(missing.first) + " doesn't exist" + imported + ": the export leaves it out";
		UtilityFunctions::push_warning("TypeScript: ", warning);
		if (platform.is_valid()) platform->add_message(EditorExportPlatform::EXPORT_MESSAGE_WARNING, "TypeScript", warning);
	}
	UtilityFunctions::print_verbose("TypeScript: stripped ", stripped_count, " .ts files in ", String::num(static_cast<double>(stripped_usec) / 1000.0, 1),
			" ms, and fingerprinted them in ", String::num(static_cast<double>(fingerprinted_usec) / 1000.0, 1), " ms");
	bool packed_module = !web_gathered.modules.empty() || !web_gathered.workers.empty();
	if (kind && web_export_applies(*kind, web_gathered.features, packed_module, web_gathered.packed_extension)) write_web_export();
	const PackExport* web_pack = web && kind ? std::get_if<PackExport>(&*kind) : nullptr;
	if (web_pack != nullptr && failures.is_empty()) write_web_pack(*web_pack);
	if (failures.is_empty() && kind && std::holds_alternative<MainBuildExport>(*kind)) write_main_build_fingerprints();
	if (failures.is_empty()) return;
	FailedExportSteps steps = failed_export_steps(failures, is_command_line_export());
	UtilityFunctions::push_error(steps.message);
	if (!export_path.is_empty()) remove_recursively(export_path);
	if (!pack_beside_path.is_empty()) remove_recursively(pack_beside_path);
	if (web_pack != nullptr) {
		remove_recursively(export_path.get_base_dir().path_join(jsb::string_from_utf8(web_pack_scripts_folder(web_pack->name))));
		remove_recursively(export_path.get_base_dir().path_join(jsb::string_from_utf8(web_pack_workers_folder(web_pack->name))));
	}
	if (steps.exit_with_failure) command_line_export_failed = true;
}

bool TypeScriptExportPlugin::failed_on_command_line() const { return command_line_export_failed; }

void TypeScriptEditorPlugin::_enter_tree() {
	entered_tree = true;
	export_plugin.instantiate();
	add_export_plugin(export_plugin);
	ProjectSettings::get_singleton()->connect("settings_changed", callable_mp(this, &TypeScriptEditorPlugin::follow_module_settings));
	EditorInterface::get_singleton()->get_file_system_dock()->connect("files_moved", callable_mp(this, &TypeScriptEditorPlugin::add_moved_file));
	run_file_system_pass_after_scan();
	if (!OS::get_singleton()->get_cmdline_user_args().has("--write-declarations")) return;
	// The plugin enters while the first scan runs, and imports finish within it: its end is the first sources_changed.
	EditorFileSystem* file_system = EditorInterface::get_singleton()->get_resource_filesystem();
	Callable write = callable_mp(this, &TypeScriptEditorPlugin::write_declarations_and_quit);
	if (file_system->is_scanning()) file_system->connect("sources_changed", write.unbind(1), Object::CONNECT_ONE_SHOT | Object::CONNECT_DEFERRED);
	else write.call_deferred();
}

// settings_changed also comes once at every start, with every setting marked changed: reading them again then is
// harmless, and include and exclude are compared, not taken as changed.
void TypeScriptEditorPlugin::follow_module_settings() {
	ProjectSettings* project = ProjectSettings::get_singleton();
	bool pass_needed = project->check_changed_settings_in_group("editor_plugins") && enabled_plugin_scripts() != plugin_scripts_of_last_pass;
	if (project->check_changed_settings_in_group("typescript/imports") || project->check_changed_settings_in_group("typescript/modules")) {
		std::shared_ptr<const jsb::ModuleSettings> before = jsb::current_module_settings();
		jsb::reload_module_settings();
		std::shared_ptr<const jsb::ModuleSettings> after = jsb::current_module_settings();
		pass_needed = pass_needed || before->include != after->include || before->exclude != after->exclude;
	}
	if (pass_needed) run_file_system_pass_after_scan();
}

// Until a scan ends, Godot's file system holds the tree from before it: an empty one during the first scan.
void TypeScriptEditorPlugin::run_file_system_pass_after_scan() {
	EditorFileSystem* file_system = EditorInterface::get_singleton()->get_resource_filesystem();
	if (!file_system->is_scanning()) {
		run_file_system_pass();
		return;
	}
	if (file_system_pass_waits_for_scan) return;
	file_system_pass_waits_for_scan = true;
	file_system->connect("sources_changed", callable_mp(this, &TypeScriptEditorPlugin::run_file_system_pass).unbind(1), Object::CONNECT_ONE_SHOT | Object::CONNECT_DEFERRED);
}

void TypeScriptEditorPlugin::run_file_system_pass() {
	file_system_pass_waits_for_scan = false;
	EditorFileSystem* file_system = EditorInterface::get_singleton()->get_resource_filesystem();
	bool scan_hash_matches = dependency_scan_matches();
	std::shared_ptr<const jsb::ModuleSettings> settings = jsb::current_module_settings();
	plugin_scripts_of_last_pass = enabled_plugin_scripts();
	FileSystemPass pass = plan_file_system_pass(ts_files_in_file_system(), *settings, scan_hash_matches, plugin_scripts_of_last_pass);
	for (const std::string& path : pass.to_update) file_system->update_file(jsb::string_from_utf8(path));
	// update_file lists each file in Godot's filesystem_update4, so the next start reads it again into the cache file.
	if (!scan_hash_matches) write_dependency_scan();
	// The module list gains and loses the files whose kind changed, and the editor's writer writes it.
	if (!pass.to_update.empty()) set_project_modules(project_scripts());
	if (!pass.plugin_scripts_left_out.empty()) UtilityFunctions::push_warning(jsb::string_from_utf8(plugin_scripts_left_out_warning(pass.plugin_scripts_left_out, *settings)));
	if (pass.leftover_uid_files.empty() || warned_of_leftover_uid_files) return;
	warned_of_leftover_uid_files = true;
	UtilityFunctions::push_warning(jsb::string_from_utf8(leftover_uid_warning(pass.leftover_uid_files)));
}

void TypeScriptEditorPlugin::add_moved_file(const String& old_path, const String& new_path) {
	if (move_renames.empty()) callable_mp(this, &TypeScriptEditorPlugin::rewrite_imports_after_move).call_deferred();
	move_renames[jsb::utf8_std_string(old_path)] = jsb::utf8_std_string(new_path);
	set_dock_move_renames(move_renames);
}

// Reads every .ts rather than asking Godot's cached dependencies which files import a moved one: those miss a file
// changed outside the editor, and a moved file's own relative imports need rewriting when nothing it imports moved.
void TypeScriptEditorPlugin::rewrite_imports_after_move() {
	std::map<std::string, std::string> renames;
	renames.swap(move_renames);
	std::shared_ptr<const jsb::ModuleSettings> settings = jsb::current_module_settings();
	// Until its rescan ends, Godot's file system may list a moved file at its old path, and lack a moved folder.
	std::set<std::string> paths;
	std::map<std::string, std::string> old_paths;
	for (const TsFileInFileSystem& file : ts_files_in_file_system()) {
		auto moved = renames.find(file.path);
		paths.insert(moved == renames.end() ? file.path : moved->second);
	}
	for (const auto& [from, to] : renames) {
		old_paths[to] = from;
		if (jsb::script_file_kind(to, *settings) != jsb::ScriptFileKind::Other) paths.insert(to);
	}
	std::vector<jsb::ModuleBeforeMove> modules;
	for (const std::string& path : paths) {
		String module = jsb::string_from_utf8(path);
		if (!FileAccess::file_exists(module)) continue;
		auto old_path = old_paths.find(path);
		modules.push_back(read_module_before_move(module, old_path == old_paths.end() ? module : jsb::string_from_utf8(old_path->second), *settings));
	}
	jsb::ImportRewrites rewrites = jsb::plan_import_rewrites(renames, modules, *settings);
	std::vector<String> written;
	for (const jsb::RewrittenModule& module : rewrites.modules)
		if (write_rewritten_module(module)) written.push_back(jsb::string_from_utf8(module.path));
	if (!rewrites.import_names.empty()) {
		ProjectSettings* project = ProjectSettings::get_singleton();
		Variant configured = project->get_setting("typescript/imports", Dictionary());
		Dictionary imports = configured.get_type() == Variant::DICTIONARY ? Dictionary(configured).duplicate() : Dictionary();
		for (const auto& [name, value] : rewrites.import_names) imports[jsb::string_from_utf8(name)] = jsb::string_from_utf8(value);
		project->set_setting("typescript/imports", imports);
		if (project->save() != OK) UtilityFunctions::push_error("TypeScript: could not save project.godot with the moved files' typescript/imports values");
		jsb::reload_module_settings();
	}
	// Godot asks for each written file's dependencies again, resolved with the new typescript/imports.
	EditorFileSystem* file_system = EditorInterface::get_singleton()->get_resource_filesystem();
	for (const String& path : written) file_system->update_file(path);
	UtilityFunctions::print_verbose("TypeScript: a move of ", static_cast<int64_t>(renames.size()), " files rewrote imports in ", static_cast<int64_t>(written.size()),
			" files and ", static_cast<int64_t>(rewrites.import_names.size()), " typescript/imports values");
}

void TypeScriptEditorPlugin::write_declarations_and_quit() {
	DeclarationsCompletion completion = complete_declarations();
	String text = declarations_file_text(false);
	if (!write_declarations_file(text)) completion.failures.push_back(String("could not write ") + DECLARATIONS_FILE);
	Ref<JSON> json;
	json.instantiate();
	int64_t scripts = json->parse(text) == OK ? Dictionary(Dictionary(json->get_data()).get("scripts", Dictionary())).size() : 0;
	UtilityFunctions::print("TypeScript: declarations of ", scripts, " scripts (", completion.modules.size(), " modules) written");
	for (const String& failure : completion.failures) UtilityFunctions::push_error("TypeScript: ", failure);
	declarations_write_failed = !completion.failures.is_empty();
	get_tree()->quit(declarations_write_failed ? 1 : 0);
}

// Godot's shutdown order (main/main.cpp Main::cleanup, scene/main/scene_tree.cpp SceneTree::finalize): every node's
// _exit_tree runs; the tree's nodes are deleted, this plugin before EditorExport, which holds the export platforms;
// ~EditorNode destroys EditorSettings; the script languages finish; the extension's SCENE level runs
// shut_down_bindings. A reference JavaScript still held there would destroy its object after EditorSettings, and
// Android's export platform reads an editor setting as it is destroyed. _exit_tree is too soon: the edited scene's tool
// scripts run their own _exit_tree later, and use what they kept (docs/design.md, "Releasing references at exit").
void TypeScriptEditorPlugin::_notification(int what) {
	if (what == NOTIFICATION_PREDELETE && entered_tree) jsb::detach_bindings();
}

void TypeScriptEditorPlugin::_exit_tree() {
	remove_export_plugin(export_plugin);
	ProjectSettings::get_singleton()->disconnect("settings_changed", callable_mp(this, &TypeScriptEditorPlugin::follow_module_settings));
	// Null once the dock is freed, whichever the editor frees first when it quits.
	FileSystemDock* dock = EditorInterface::get_singleton()->get_file_system_dock();
	Callable moved = callable_mp(this, &TypeScriptEditorPlugin::add_moved_file);
	if (dock != nullptr && dock->is_connected("files_moved", moved)) dock->disconnect("files_moved", moved);
	// A command-line export exits 0 whatever its plugins report. SceneTree::quit only sets the exit code, the last
	// call wins, and an editor plugin leaves the tree in SceneTree::finalize, after the editor's own quit(0) and
	// before Godot reads the code, so this status is the process's and Godot's shutdown still runs.
	bool failed = declarations_write_failed || (export_plugin.is_valid() && export_plugin->failed_on_command_line());
	if (failed && get_tree() != nullptr) get_tree()->quit(1);
	export_plugin.unref();
}

}
