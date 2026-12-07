#include "export_plugin.h"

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
#include <godot_cpp/variant/utility_functions.hpp>

#include "bindings.h"
#include "declarations.h"
#include "declarations_writer.h"
#include "file_system_pass.h"
#include "import_closure.h"
#include "language.h"
#include "runtime.h"
#include "script_files.h"
#include "ts_files.h"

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

std::optional<std::vector<std::string>> imported_scripts_of_file(const std::string& path, const jsb::ModuleSettings& settings) {
	String module = jsb::string_from_utf8(path);
	if (!FileAccess::file_exists(module)) return std::nullopt;
	PackedByteArray bytes = FileAccess::get_file_as_bytes(module);
	std::vector<std::string> imported;
	for (const String& script : jsb::imported_scripts(std::string_view(reinterpret_cast<const char*>(bytes.ptr()), static_cast<size_t>(bytes.size())), module, settings))
		imported.push_back(jsb::utf8_std_string(script));
	return imported;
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
	if (kind == jsb::ScriptFileKind::TypeScript) return TsExportAction::Strip;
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
	Ref<EditorExportPreset> preset = get_export_preset();
	if (preset.is_valid())
		for (const String& filter : preset->get_exclude_filter().split(","))
			if (!filter.strip_edges().is_empty()) preset_exclude_filters.push_back(filter.strip_edges());
	added_modules.clear();
	missing_modules.clear();
	failures.clear();
	stripped_count = 0;
	stripped_usec = 0;
	// The declarations file, completed as the headless writer completes it, ships in every export: files added in
	// _export_end come too late. .godot/ is not exported otherwise. Its stripped_at_export mark says every .ts in the
	// pack holds the JavaScript this export strips it to.
	DeclarationsCompletion completion = complete_declarations();
	for (const String& failure : completion.failures) {
		failures.push_back(failure);
		UtilityFunctions::push_error("TypeScript: ", failure);
		if (platform.is_valid()) platform->add_message(EditorExportPlatform::EXPORT_MESSAGE_ERROR, "TypeScript", failure);
	}
	add_file(DECLARATIONS_FILE, declarations_file_text(true).to_utf8_buffer(), false);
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
	web_gathered.page_files_exist = FileAccess::file_exists(page.path_join("page.js")) && FileAccess::file_exists(page.path_join("godot.js"));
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
	if (action == TsExportAction::Skip) return;
	const jsb::ModuleSettings& settings = web_gathered.module_settings;
	ImportClosure closure = import_closure({jsb::utf8_std_string(path)},
			[&settings](const std::string& module) { return imported_scripts_of_file(module, settings); },
			[this](const std::string& module) { return excluded_by_preset(preset_exclude_filters, jsb::string_from_utf8(module)); }, added_modules);
	// Godot hands over a .ts that doesn't exist when a module's cached dependencies name it, and would store it empty.
	for (const ImportedModule& missing : closure.missing) {
		std::string& importer = missing_modules[missing.path];
		if (importer.empty()) importer = missing.importer;
	}
	for (const std::string& module : closure.modules) {
		added_modules.insert(module);
		strip_and_add(jsb::string_from_utf8(module));
	}
}

void TypeScriptExportPlugin::strip_and_add(const String& path) {
	uint64_t started = Time::get_singleton()->get_ticks_usec();
	String failure;
	String stripped;
	jsb::Runtime* runtime = jsb::Runtime::get();
	if (runtime == nullptr)
		failure = path + String(": the JavaScript runtime has shut down");
	else if (runtime->strip_types(FileAccess::get_file_as_string(path), path, stripped, failure)) {
		PackedByteArray javascript = stripped.to_utf8_buffer();
		// On the web the page runs the module from scripts/, and the pck keeps an empty one for Godot's loader.
		if (web) web_gathered.modules.emplace_back(path, javascript);
		add_file(path, web ? PackedByteArray() : javascript, false);
		stripped_count += 1;
		stripped_usec += static_cast<int64_t>(Time::get_singleton()->get_ticks_usec() - started);
		return;
	}
	fail(failure);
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

// Runs after Godot has written the export (a .pck in place, a .zip or .apk moved there from a temporary file, an
// executable or web page with its .pck beside it), so what is at export_path and pack_beside_path is this export's.
void TypeScriptExportPlugin::_export_end() {
	Ref<EditorExportPlatform> platform = get_export_platform();
	for (const std::pair<const std::string, std::string>& missing : missing_modules) {
		String warning = jsb::string_from_utf8(missing.first) + " doesn't exist" +
				(missing.second.empty() ? String() : String(", and ") + jsb::string_from_utf8(missing.second) + " imports it") + ": the export leaves it out";
		UtilityFunctions::push_warning("TypeScript: ", warning);
		if (platform.is_valid()) platform->add_message(EditorExportPlatform::EXPORT_MESSAGE_WARNING, "TypeScript", warning);
	}
	UtilityFunctions::print_verbose("TypeScript: stripped ", stripped_count, " .ts files in ", String::num(static_cast<double>(stripped_usec) / 1000.0, 1), " ms");
	if (web_export_applies(web_gathered.features, !web_gathered.modules.empty(), web_gathered.packed_extension)) write_web_export();
	if (failures.is_empty()) return;
	FailedExportSteps steps = failed_export_steps(failures, is_command_line_export());
	UtilityFunctions::push_error(steps.message);
	if (!export_path.is_empty()) remove_recursively(export_path);
	if (!pack_beside_path.is_empty()) remove_recursively(pack_beside_path);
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
