#pragma once

#include <map>
#include <optional>
#include <set>
#include <string>
#include <vector>

#include <godot_cpp/classes/editor_export_platform.hpp>
#include <godot_cpp/classes/editor_export_plugin.hpp>
#include <godot_cpp/classes/editor_plugin.hpp>

#include "pack_export.h"
#include "web_export.h"

namespace godot {

// Strips exported .ts files to JavaScript under their original res:// paths (preserving paths, stacks, and imports),
// writes per-module fingerprints (src/shared/extension_files.h), and pulls in unprovided static imports and
// import.meta.resolve worker modules (import_closure.h). Skips .d.ts and tsconfig.json. Fails the export on strip
// errors, unexpected module evaluation throws (outside typescript/modules/expected_to_fail), or worker static import
// closures that reach "godot" or another worker module. Behavior then splits by ExportKind (pack_export.h):
// - Main builds honor the preset's exclude_filter, warn on missing .ts imports, ship a completed declarations.json
//   marked stripped_at_export, and write whole-build fingerprints into the project and beside the artifact. Web main
//   builds packing scripts or the extension write the page runtime, scripts/, and workers/ beside index.html
//   (web_export.h), storing empty .ts placeholders inside the .pck.
// - Packs omit modules present in the target main build, fail on any other missing import or changed main-module
//   fingerprint, and write per-module entries under res://.godot/typescript/packs/ (marking worker modules with
//   "worker": true) instead of declarations.json. Web packs write <pack>.scripts/ and <pack>.workers/ beside the
//   empty-.ts .pck (web_modules.h) without touching index.html.
class TypeScriptExportPlugin : public EditorExportPlugin {
	GDCLASS(TypeScriptExportPlugin, EditorExportPlugin)

	String export_path;                      // _export_begin's path: what a failed export removes
	String preset_name;
	std::optional<ExportKind> kind;          // empty when _export_begin refused the export
	String main_build_fingerprints_file;     // a pack's: where its main build's fingerprints came from
	Dictionary declared_scripts;             // a pack's: the completed declarations' `scripts`, for its entries
	Dictionary declared_failures;            // and their `failed`
	String pack_beside_path;                 // <name>.pck beside export_path when the platform writes one, or empty
	PackedStringArray failures;              // one "<path>:<line>:<column>: <message>" per refused .ts
	bool command_line_export_failed = false; // read by TypeScriptEditorPlugin when the editor exits
	int64_t stripped_count = 0;
	int64_t stripped_usec = 0;
	int64_t fingerprinted_usec = 0; // amaro's transform-mode runs and their hashing, for the added modules
	bool web = false; // the export's features include "web"
	WebExportGathered web_gathered;
	PackedStringArray preset_exclude_filters;
	std::set<std::string> added_modules;                // each .ts this export stripped and added, or refused
	std::map<std::string, std::string> missing_modules; // each .ts that doesn't exist, with a module importing it if any
	std::map<std::string, std::string> module_fingerprints; // each module this export added, with its fingerprint
	std::map<std::string, std::optional<std::vector<std::string>>> imports_read; // each module's imported scripts, read once
	std::map<std::string, std::optional<std::string>> checkout_fingerprints;    // a pack's main modules', computed once

	std::optional<ExportKind> decide_kind(const String& path);
	std::optional<PackExport> read_main_build_fingerprints(const PackExportChoice& choice);
	bool provided_elsewhere(const std::string& module) const;
	std::optional<std::vector<std::string>> imports_of(const std::string& module);
	std::optional<std::string> checkout_fingerprint(const std::string& module);
	void gather_extension(const String& path);
	bool strip_and_add(const String& path); // false when it failed the export
	void describe_pack_module(const PackExport& pack, const std::string& module);
	void fail(const String& failure);
	void write_web_export();
	void write_web_pack(const PackExport& pack);
	void write_main_build_fingerprints();

protected:
	static void _bind_methods() {}

public:
	String _get_name() const override; // "TypeScript"
	bool _supports_platform(const Ref<EditorExportPlatform>& platform) const override; // every platform
	// PACK_MAIN_PRESET_OPTION and PACK_MAIN_FINGERPRINTS_OPTION, empty, on every platform's presets.
	TypedArray<Dictionary> _get_export_options(const Ref<EditorExportPlatform>& platform) const override;
	void _export_begin(const PackedStringArray& features, bool is_debug, const String& path, uint32_t flags) override;
	void _export_file(const String& path, const String& type, const PackedStringArray& features) override;
	void _export_end() override;
	bool failed_on_command_line() const;
};

// Registers the export plugin while the editor runs, and gives a failed command-line export its exit status. After the
// first scan, and when typescript/modules/include or exclude changes, it brings Godot's cached types in line with
// script_file_kind (plan_file_system_pass), and warns once about .uid files left beside .ts files they leave out. The
// pass also runs when a plugin is turned on or off, and warns about each enabled plugin whose .ts they leave out. When
// res://.godot/typescript/dependency-scan.json holds no hash, or another than this build's dependency_sources_hash, the
// pass also has Godot ask for every .ts's dependencies again, since it keeps them cached while a file's time is
// unchanged. After a move in the FileSystem dock it rewrites the imports of every .ts that named a moved file, and
// typescript/imports values that did (plan_import_rewrites). Run as
// `godot --headless --editor --path <project> -- --write-declarations`, it is the headless declarations writer: after
// the editor's first file-system scan it completes and writes the declarations file, then quits, with status 1 when
// a module not listed in typescript/modules/expected_to_fail threw. As it is deleted, it releases the references
// JavaScript holds (jsb::detach_bindings).
class TypeScriptEditorPlugin : public EditorPlugin {
	GDCLASS(TypeScriptEditorPlugin, EditorPlugin)
	Ref<TypeScriptExportPlugin> export_plugin;
	bool entered_tree = false; // Godot also makes and deletes an instance it never adds to the tree
	bool declarations_write_failed = false; // read by _exit_tree, as failed_on_command_line() is
	bool file_system_pass_waits_for_scan = false;
	bool warned_of_leftover_uid_files = false;
	// The last pass's plugin scripts: settings_changed, which also comes at start with every setting marked changed,
	// runs the pass for editor_plugins only when they differ.
	std::vector<std::string> plugin_scripts_of_last_pass;
	std::map<std::string, std::string> move_renames; // the move's files_moved pairs so far, old path to new

	// files_moved: the dock emits one per moved file, then calls _rename_dependencies on the files its cache says
	// import one, which set_dock_move_renames has leave them alone. The first has rewrite_imports_after_move run
	// deferred: in a windowed editor, inside the dock's move (docs/design.md, "The language").
	void add_moved_file(const String& old_path, const String& new_path);
	void rewrite_imports_after_move();

	void write_declarations_and_quit();
	// settings_changed: reads the module settings again when one of them changed, and runs the file-system pass when
	// include or exclude did, or the scripts of the plugins editor_plugins/enabled lists.
	void follow_module_settings();
	void run_file_system_pass_after_scan(); // now, or when the scan under way ends
	void run_file_system_pass();

protected:
	static void _bind_methods() {}
	void _notification(int what); // NOTIFICATION_PREDELETE: jsb::detach_bindings

public:
	void _enter_tree() override; // add_export_plugin, follow_module_settings and add_moved_file, the first pass
	void _exit_tree() override;  // remove_export_plugin; get_tree()->quit(1) when an export or the writer failed
};

// The pure decisions, kept apart from the plugin as inspector_request.{h,cpp} is from the inspector.
enum class TsExportAction { Skip, Strip, Keep };
// Whether a preset's exclude filter (split at commas, each stripped, none empty) names a file.
bool excluded_by_preset(const PackedStringArray& filters, const String& path);
// Skip: a .d.ts, a .ts the module settings leave out, or a tsconfig.json; Strip: a script; Keep: anything else.
TsExportAction ts_export_action(const String& path, const jsb::ModuleSettings& settings);
struct FailedExportSteps {
	String message;         // "TypeScript: the export failed: <n> files" and each failure, one per line
	bool exit_with_failure; // a command-line export: Godot would exit 0
};
FailedExportSteps failed_export_steps(const PackedStringArray& failures, bool is_command_line);

}
