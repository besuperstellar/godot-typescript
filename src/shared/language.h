#pragma once

#include <map>
#include <memory>
#include <mutex>
#include <set>
#include <thread>
#include <vector>

#include <godot_cpp/classes/resource_format_loader.hpp>
#include <godot_cpp/classes/resource_format_saver.hpp>
#include <godot_cpp/classes/script_extension.hpp>
#include <godot_cpp/classes/script_language_extension.hpp>
#include <godot_cpp/templates/hash_map.hpp>
#include <godot_cpp/templates/hash_set.hpp>
#include <godot_cpp/variant/typed_array.hpp>

#include "declarations.h"
#include "import_rewrites.h"
#include "module_settings.h"
#include "placeholders.h"
#include "script_engine.h"

namespace godot {

struct TypeScriptStackLevel {
	String source;
	int32_t line = 0;
	String function;
};

class TypeScriptLanguage : public ScriptLanguageExtension {
	GDCLASS(TypeScriptLanguage, ScriptLanguageExtension)

	static TypeScriptLanguage* singleton;
	String debug_error;
	std::vector<TypeScriptStackLevel> debug_stack;

protected:
	static void _bind_methods() {}

public:
	static TypeScriptLanguage* get_singleton() { return singleton; }
	TypeScriptLanguage();
	~TypeScriptLanguage();
	bool is_editor_debugger_active() const;
	void break_in_editor_debugger(const String& error, const std::vector<TypeScriptStackLevel>& levels);

	String _get_name() const override;
	void _init() override;
	String _get_type() const override;
	String _get_extension() const override;
	void _finish() override;
	PackedStringArray _get_reserved_words() const override;
	bool _is_control_flow_keyword(const String& keyword) const override;
	PackedStringArray _get_comment_delimiters() const override;
	PackedStringArray _get_doc_comment_delimiters() const override;
	PackedStringArray _get_string_delimiters() const override;
	Ref<Script> _make_template(const String& p_template, const String& class_name, const String& base_class_name) const override;
	TypedArray<Dictionary> _get_built_in_templates(const StringName& object) const override;
	bool _is_using_templates() override;
	Dictionary _validate(const String& script, const String& path, bool validate_functions, bool validate_errors, bool validate_warnings, bool validate_safe_lines) const override;
	String _validate_path(const String& path) const override;
	bool _has_named_classes() const override;
	bool _supports_builtin_mode() const override;
	bool _supports_documentation() const override;
	bool _can_inherit_from_file() const override;
	int32_t _find_function(const String& function, const String& code) const override;
	String _make_function(const String& class_name, const String& function_name, const PackedStringArray& function_args) const override;
	bool _can_make_function() const override;
	Error _open_in_external_editor(const Ref<Script>& script, int32_t line, int32_t column) override;
	bool _overrides_external_editor() override;
	ScriptLanguage::ScriptNameCasing _preferred_file_name_casing() const override;
	Dictionary _complete_code(const String& code, const String& path, Object* owner) const override;
	Dictionary _lookup_code(const String& code, const String& symbol, const String& path, Object* owner) const override;
	String _auto_indent_code(const String& code, int32_t from_line, int32_t to_line) const override;
	void _add_global_constant(const StringName& name, const Variant& value) override;
	void _add_named_global_constant(const StringName& name, const Variant& value) override;
	void _remove_named_global_constant(const StringName& name) override;
	void _thread_enter() override;
	void _thread_exit() override;
	String _debug_get_error() const override;
	int32_t _debug_get_stack_level_count() const override;
	int32_t _debug_get_stack_level_line(int32_t level) const override;
	String _debug_get_stack_level_function(int32_t level) const override;
	String _debug_get_stack_level_source(int32_t level) const override;
	Dictionary _debug_get_stack_level_locals(int32_t level, int32_t max_subitems, int32_t max_depth) override;
	Dictionary _debug_get_stack_level_members(int32_t level, int32_t max_subitems, int32_t max_depth) override;
	void* _debug_get_stack_level_instance(int32_t level) override;
	Dictionary _debug_get_globals(int32_t max_subitems, int32_t max_depth) override;
	String _debug_parse_stack_level_expression(int32_t level, const String& expression, int32_t max_subitems, int32_t max_depth) override;
	TypedArray<Dictionary> _debug_get_current_stack_info() override;
	void _reload_all_scripts() override;
	void _reload_scripts(const Array& scripts, bool soft_reload) override;
	void _reload_tool_script(const Ref<Script>& script, bool soft_reload) override;
	PackedStringArray _get_recognized_extensions() const override;
	TypedArray<Dictionary> _get_public_functions() const override;
	Dictionary _get_public_constants() const override;
	TypedArray<Dictionary> _get_public_annotations() const override;
	void _profiling_start() override;
	void _profiling_stop() override;
	void _profiling_set_save_native_calls(bool enable) override;
	int32_t _profiling_get_accumulated_data(ScriptLanguageExtensionProfilingInfo* info_array, int32_t info_max) override;
	int32_t _profiling_get_frame_data(ScriptLanguageExtensionProfilingInfo* info_array, int32_t info_max) override;
	void _frame() override;
	bool _handles_global_class_type(const String& type) const override;
	Dictionary _get_global_class_name(const String& path) const override;
};

class TypeScript : public ScriptExtension {
	GDCLASS(TypeScript, ScriptExtension)

protected:
	static void _bind_methods();

public:
	// Empty before the runtime starts and off the main thread.
	static Dictionary runtime_statistics(bool drain);
	// False only off the main thread; true before the runtime starts, when there is nothing to collect.
	static bool collect_garbage();
	// The placeholder counters (src/shared/placeholders.h), any thread.
	static Dictionary thread_statistics();
	// True while `object`'s script instance is a placeholder not set up yet.
	static bool is_waiting_for_set_up(Object* object);
	String source;
	String error; // why compile() left the script invalid, always "<module_path()>: <reason>"
	bool valid = false;
	bool compiled = false;
	bool has_notification = false;
	StringName base_type = "Object";
	// The engine's slot for this script (its module, class and methods), released on the main thread
	// (release_class_ref).
	jsb::script_engine::ClassRef class_ref = -1;
	// method_index keyed by the address of each name's interned data, which equal StringNames share. A lookup hashes
	// the address in place of calling into the engine to hash and compare the StringName. The declarations keep the
	// names, so their addresses stay valid while the declarations do.
	HashMap<const void*, int> method_by_name_data;
	// Replaced at the end of a compile, never changed in place, and never null. The main thread, the only writer,
	// reads it as it is; any other thread reads it through declarations_here().
	std::shared_ptr<const ScriptDeclarations> declarations = std::make_shared<const ScriptDeclarations>();
	// Guards declarations' writes, compiled_declarations and lookup.
	mutable std::mutex declarations_mutex;
	// A compile succeeded: declarations answer off the main thread too. _set_source_code leaves it set, so off the main
	// thread a script answers from its last compile until the main thread compiles it again.
	bool compiled_declarations = false;
	mutable bool looked_up = false; // lookup holds the file's answer; reset by _set_source_code
	mutable DeclarationsLookup lookup;
	// The main thread's declarations after ensure(); off it, the compiled ones if any, else the declarations file's
	// entry. Null only off the main thread, for a script with no usable entry (blind).
	std::shared_ptr<const ScriptDeclarations> declarations_here() const;
	// Resource-path defaults, loaded on first ask and held for the script's lifetime, indexed like
	// defaults_declarations->properties. default_of is a const query that fills them, and never holds the mutex
	// across a load.
	mutable std::mutex defaults_mutex;
	mutable std::shared_ptr<const ScriptDeclarations> defaults_declarations;
	mutable std::vector<Ref<Resource>> default_resources;
	mutable std::vector<std::vector<std::thread::id>> default_loading_on; // the threads loading each default, while they load
	mutable std::vector<bool> default_failed;                              // missing or of another class: reported once
	// The first instance the engine constructs compared its fields with their declared defaults (main thread).
	bool checked_field_initializers = false;
	Variant default_of(const std::shared_ptr<const ScriptDeclarations>& tables, int property) const;
	Variant default_of(int property) const { return default_of(declarations, property); }
	Variant default_of(const StringName& name) const;
	// The base class's own properties. As in GDScript, where no member can take one of these names, the engine reads
	// and writes them on the object without asking JavaScript whether the instance has an own property of that name.
	std::shared_ptr<const HashSet<StringName>> native_property_names;
	bool checked_shadowed_fields = false;

	bool has_native_property(const StringName& name) const { return native_property_names != nullptr && native_property_names->has(name); }
	// The engine's `get` of a script signal gives Godot's Signal, as GDScript's instance does, and its `set` is
	// refused. A declared signal is an own property of each instance holding a JS Signal, which would otherwise
	// answer both.
	bool is_signal_name(const StringName& name) const { return !declarations->signal_names.is_empty() && declarations->signal_names.has(name); }
	// A loader thread's _instance_create adds to it.
	mutable std::mutex instances_mutex;
	std::set<GDExtensionObjectPtr> instances;

	~TypeScript();
	void ensure() const;
	void compile();
	String module_path() const; // get_path(), or res://<inline script>.js: what its module and its errors are named
	// Hands class_ref to the main thread to release (off it, queued: the engine's state is the main thread's).
	void release_class_ref();

	bool _editor_can_reload_from_file() override;
	void _placeholder_erased(void* placeholder) override;
	bool _can_instantiate() const override;
	Ref<Script> _get_base_script() const override;
	StringName _get_global_name() const override;
	bool _inherits_script(const Ref<Script>& script) const override;
	StringName _get_instance_base_type() const override;
	void* _instance_create(Object* for_object) const override;
	void* _placeholder_instance_create(Object* for_object) const override;
	bool _instance_has(Object* object) const override;
	bool _has_source_code() const override;
	String _get_source_code() const override;
	void _set_source_code(const String& code) override;
	Error _reload(bool keep_state) override;
	StringName _get_doc_class_name() const override;
	TypedArray<Dictionary> _get_documentation() const override;
	String _get_class_icon_path() const override;
	bool _has_method(const StringName& method) const override;
	bool _has_static_method(const StringName& method) const override;
	Variant _get_script_method_argument_count(const StringName& method) const override;
	Dictionary _get_method_info(const StringName& method) const override;
	bool _is_tool() const override;
	bool _is_valid() const override;
	bool _is_abstract() const override;
	ScriptLanguage* _get_language() const override;
	bool _has_script_signal(const StringName& signal) const override;
	TypedArray<Dictionary> _get_script_signal_list() const override;
	bool _has_property_default_value(const StringName& property) const override;
	Variant _get_property_default_value(const StringName& property) const override;
	void _update_exports() override;
	TypedArray<Dictionary> _get_script_method_list() const override;
	TypedArray<Dictionary> _get_script_property_list() const override;
	int32_t _get_member_line(const StringName& member) const override;
	Dictionary _get_constants() const override;
	TypedArray<StringName> _get_members() const override;
	bool _is_placeholder_fallback_enabled() const override;
	Variant _get_rpc_config() const override;
};

// Runtime::wrap: sets up the placeholder on `owner`, if it has one waiting, so JavaScript gets the script's object.
bool set_up_placeholder_of_owner(GDExtensionObjectPtr owner);

class TypeScriptLoader : public ResourceFormatLoader {
	GDCLASS(TypeScriptLoader, ResourceFormatLoader)

protected:
	static void _bind_methods() {}

public:
	PackedStringArray _get_recognized_extensions() const override;
	bool _recognize_path(const String& path, const StringName& type) const override;
	bool _handles_type(const StringName& type) const override;
	String _get_resource_type(const String& path) const override;
	Variant _load(const String& path, const String& original_path, bool use_sub_threads, int32_t cache_mode) const override;
	// Any thread: the editor's scan asks on its own, so this reads the file and never touches V8.
	PackedStringArray _get_dependencies(const String& path, bool add_types) const override;
	// Main thread: rewrites the file's imports of the renamed files (plan_import_rewrites), unless they are the dock's
	// latest move (set_dock_move_renames).
	Error _rename_dependencies(const String& path, const Dictionary& renames) const override;
};

// The .ts at `path`, which was at `old_path` before a move: its text, read now, and its imports resolved from there.
jsb::ModuleBeforeMove read_module_before_move(const String& path, const String& old_path, const jsb::ModuleSettings& settings);
// Writes a module plan_import_rewrites rewrote; false, with an error naming it, when it can't.
bool write_rewritten_module(const jsb::RewrittenModule& module);
// TypeScriptEditorPlugin's, at each files_moved: the dock's latest move so far, old path to new. TypeScriptEditorPlugin
// plans that move whole, so _rename_dependencies leaves every file alone when its renames are these, whether the dock
// calls it before the plan (the headless editor) or after it (a windowed editor).
void set_dock_move_renames(const std::map<std::string, std::string>& renames);

class TypeScriptSaver : public ResourceFormatSaver {
	GDCLASS(TypeScriptSaver, ResourceFormatSaver)

protected:
	static void _bind_methods() {}

public:
	Error _save(const Ref<Resource>& resource, const String& path, uint32_t flags) override;
	bool _recognize(const Ref<Resource>& resource) const override;
	PackedStringArray _get_recognized_extensions(const Ref<Resource>& resource) const override;
};

// The language, its loader and saver, registered at the scene level by each engine's initialize_typescript; unregistered
// after the engine shut down.
void register_language();
void unregister_language();

}
