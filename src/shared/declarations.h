#pragma once

#include <functional>
#include <memory>
#include <vector>

#include <godot_cpp/classes/global_constants.hpp>
#include <godot_cpp/templates/hash_map.hpp>
#include <godot_cpp/templates/hash_set.hpp>
#include <godot_cpp/variant/typed_array.hpp>
#include <godot_cpp/variant/variant.hpp>

namespace godot {

// One entry of a script's property list: a property, a tool button (press names its method), or a category, group
// or subgroup entry.
struct TypeScriptProperty {
	StringName name;
	Variant::Type type = Variant::NIL;
	StringName class_name;
	uint32_t hint = 0;
	String hint_string;
	uint32_t usage = PROPERTY_USAGE_DEFAULT;
	Variant default_value; // converted to `type`; null for an object property
	String default_path;   // a resource default's res:// or uid:// path, loaded by TypeScript::default_of
	StringName press;      // a tool button's method
	bool is_group() const { return (usage & (PROPERTY_USAGE_CATEGORY | PROPERTY_USAGE_GROUP | PROPERTY_USAGE_SUBGROUP)) != 0; }
};

struct ScriptMethod {
	StringName name;
	int32_t argument_count = 0; // the JS function's length
};

// What one script declares, built once by declarations_from and never changed, so any thread may read it through
// its shared_ptr. Move-only: property_infos and method_infos point into properties' and methods' elements, which a
// move keeps in place and a copy would not.
struct ScriptDeclarations {
	StringName base_type;                                // the declaration's engine class
	bool tool = false;
	bool abstract = false;
	String icon_path;                                    // resolved against the script's folder
	std::vector<TypeScriptProperty> properties;          // property-list order, group entries included
	HashMap<StringName, int> property_index;             // real properties only: index into properties
	std::vector<GDExtensionPropertyInfo> property_infos; // one per entry of properties, pointing into it
	TypedArray<Dictionary> signal_list;                  // typed arguments, as _get_script_signal_list returns them
	HashSet<StringName> signal_names;
	std::vector<StringName> onready_names;
	Dictionary rpc_config;
	std::vector<ScriptMethod> methods;               // own prototype methods, from the class down to its engine base
	HashMap<StringName, int> method_index;           // name -> index into methods
	std::vector<GDExtensionMethodInfo> method_infos; // one per method, pointing into methods
	bool has_method(const StringName& name) const { return method_index.has(name); }
	ScriptDeclarations() = default;
	ScriptDeclarations(ScriptDeclarations&&) = default;
	ScriptDeclarations(const ScriptDeclarations&) = delete;
	ScriptDeclarations& operator=(const ScriptDeclarations&) = delete;
};

// Pure: a decoded declaration (declarationOf(class) with its methods) into tables. Converts each
// default to its declared type, resolves the icon against script_path's folder, and leaves out a tool button of a
// script without tool, with GDScript's message in `warnings` (reported as errors, as GDScript's parser reports it).
// Null, with `error` set, when the declaration is malformed.
std::shared_ptr<const ScriptDeclarations> declarations_from(const Dictionary& declaration, const String& script_path,
		PackedStringArray& warnings, String& error);

// Decodes one entry (the JSON text of src/js/declarations.js's $declaration_entry: the tags undone, then
// declarations_from on the declaration with its methods). Any thread; no V8.
std::shared_ptr<const ScriptDeclarations> declarations_from_entry(const String& entry_json, const String& script_path,
		PackedStringArray& warnings, String& error);
// The same, from an entry the declarations file's parse already gave.
std::shared_ptr<const ScriptDeclarations> declarations_from_decoded_entry(const Variant& entry, const String& script_path,
		PackedStringArray& warnings, String& error);

// Where a script's declarations come from when it is asked about off the main thread.
enum class DeclarationsSource { compiled, file, missing, stale, failed, unreadable };
struct DeclarationsLookup {
	std::shared_ptr<const ScriptDeclarations> declarations; // null unless compiled or file
	DeclarationsSource source = DeclarationsSource::missing;
	String reason; // for the warning: "has no entry in …", "its entry is for other source (…)", …
};
// res://.godot/typescript/declarations.json: every script's entry, written by the editor after a compile, by the
// headless writer (--write-declarations) and by the export, and read off the main thread.
constexpr const char* DECLARATIONS_FILE = "res://.godot/typescript/declarations.json";

// Any thread, no V8: this process's compile of `path`, else the file's entry when its layer, settings and source
// hashes are this build's and the files' now. A file marked stripped_at_export skips the source hashes: the export
// wrote it from the sources it then stripped, and an exported pack's files never change.
DeclarationsLookup look_up_declarations(const String& path);
// Any thread: whether the declarations file is an export's, whose every res:// .ts holds the JavaScript the export
// stripped it to.
bool scripts_stripped_at_export();
// Main thread, after a compile: this path's entry is now the compiled one (trusted, no hash check). With sources (the
// editor's compile, which hashes them), the writer writes the entry to the file.
void put_compiled_declarations(const String& path, std::shared_ptr<const ScriptDeclarations> declarations, const String& entry_json = String(), const Dictionary& sources = Dictionary());
// A module whose evaluation or compile failed when a writer ran it: the file's `failed`.
void put_failed_declarations(const String& path, const String& failure);
// A module a writer evaluated: the file's `modules` gains it.
void put_evaluated_module(const String& path);
// complete_declarations' list of every project module.
void set_project_modules(const PackedStringArray& modules);
// Returns the module list, sorted, with the mounted packs' merged modules. In an export (a declarations file marked
// stripped_at_export), the list is the modules the main build's fingerprint files name, listed on the first call,
// excluding worker modules (which the main thread never evaluates). Outside an export, it is the declarations file's
// `modules`, even when the file's entries are stale. Sets `problem` when there is no declarations file, or it can't be
// read, or it has another format.
PackedStringArray module_manifest(String& problem);
struct MergedPack {
	PackedStringArray modules; // sorted res:// paths added to the module list
	PackedStringArray workers; // sorted res:// worker paths, excluded from the module list
};
// Main thread: merges a mounted pack's entries (under res://.godot/typescript/packs/<pack>/) into the table and adds
// its non-worker modules to the module list under the table lock when the pack fits the running build
// (jsb::plan_pack_merge). Returns the pack's modules and workers, or empty arrays with `error` naming each mismatch
// and fix when the pack is unmounted or incompatible (merging nothing).
MergedPack merge_pack_declarations(const String& pack, String& error);
// Whether typescript/modules/expected_to_fail lists the module: it fails on purpose.
bool is_expected_to_fail(const String& path);
// Returns the table as the declarations file's text: compact JSON, object keys sorted, with this build's `layer` and
// `settings` stamps, merged over the file as it is on disk. An export passes stripped_at_export true. Its copy has no
// `modules`, because the export writes it before it strips any script, and so before it knows which modules it ships.
// With admits_module, the file holds only the modules admits_module admits. A pack's header passes one that admits
// none.
String declarations_file_text(bool stripped_at_export, const std::function<bool(const String&)>& admits_module = nullptr);
// The `format`, `layer` and `settings` that mark a file of the extension's (src/shared/extension_files.h) as this
// build's, and why a file holding `data` isn't ("was written by another build of the extension"; empty when it is).
Dictionary this_build_file_stamp(const String& format);
String file_staleness(const Dictionary& data, const String& expected_format);
// <name>.<pid>.tmp, then a rename over the file.
bool write_declarations_file(const String& text);
// TypeScriptLanguage::_frame, in the editor: at most once a frame, when a compile changed the table.
void write_declarations_file_if_changed();
void clear_declarations_table(); // uninitialize_typescript, beside Runtime::shut_down: the table holds StringNames
// The declarations counters TypeScript.thread_statistics() reports.
void add_declarations_statistics(Dictionary& statistics);

}
