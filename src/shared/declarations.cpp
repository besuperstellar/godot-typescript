#include "declarations.h"

#include <algorithm>
#include <cmath>
#include <limits>
#include <mutex>
#include <optional>

#include <godot_cpp/classes/dir_access.hpp>
#include <godot_cpp/classes/file_access.hpp>
#include <godot_cpp/classes/json.hpp>
#include <godot_cpp/classes/os.hpp>
#include <godot_cpp/classes/project_settings.hpp>
#include <godot_cpp/classes/time.hpp>
#include <godot_cpp/variant/utility_functions.hpp>

#include "extension_files.h"
#include "script_files.h"

namespace jsb {
extern const char* layer_source_hash; // the generated layer.gen.cpp: the layer's hash, the file's `layer`
}

namespace godot {

namespace {

bool is_array_of_dictionaries(const Variant& value) {
	if (value.get_type() != Variant::ARRAY) return false;
	Array items = value;
	for (int64_t at = 0; at < items.size(); ++at)
		if (items[at].get_type() != Variant::DICTIONARY) return false;
	return true;
}

const StringName& empty_name() {
	static StringName empty;
	return empty;
}

const String& empty_string() {
	static String empty;
	return empty;
}

Variant::Type variant_type(const Variant& value) {
	int64_t type = value;
	return type >= 0 && type < Variant::VARIANT_MAX ? static_cast<Variant::Type>(type) : Variant::NIL;
}

}

std::shared_ptr<const ScriptDeclarations> declarations_from(const Dictionary& declaration, const String& script_path,
		PackedStringArray& warnings, String& error) {
	const Variant base = declaration.get("base", Variant());
	const Variant properties = declaration.get("properties", Array());
	const Variant signals = declaration.get("signals", Array());
	const Variant onready = declaration.get("onready", Array());
	const Variant rpc = declaration.get("rpc", Dictionary());
	if (base.get_type() != Variant::STRING || !is_array_of_dictionaries(properties) || !is_array_of_dictionaries(signals) ||
			onready.get_type() != Variant::ARRAY || rpc.get_type() != Variant::DICTIONARY) {
		error = "the script's declaration is malformed";
		return nullptr;
	}
	auto tables = std::make_shared<ScriptDeclarations>();
	tables->base_type = StringName(String(base));
	tables->tool = bool(declaration.get("tool", false));
	tables->abstract = bool(declaration.get("abstract", false));
	String icon = declaration.get("icon", String());
	if (!icon.is_empty()) tables->icon_path = icon.is_relative_path() ? script_path.get_base_dir().path_join(icon).simplify_path() : icon.simplify_path();

	const Variant methods = declaration.get("methods", Array());
	if (methods.get_type() != Variant::ARRAY) {
		error = "the script's methods are malformed";
		return nullptr;
	}
	Array method_list = methods;
	for (int64_t at = 0; at < method_list.size(); ++at) {
		Variant method = method_list[at];
		if (method.get_type() != Variant::ARRAY || Array(method).size() != 2) {
			error = "the script's methods are malformed";
			return nullptr;
		}
		Array pair = method;
		StringName name = String(pair[0]);
		if (tables->method_index.has(name)) continue;
		tables->method_index.insert(name, static_cast<int>(tables->methods.size()));
		tables->methods.push_back({name, static_cast<int32_t>(int64_t(pair[1]))});
	}
	// Godot calls a tool button's Callable and an rpc through the script instance, which knows only these methods.
	auto names_a_method = [&](const String& name) {
		if (tables->method_index.has(StringName(name))) return true;
		warnings.push_back(String("TypeScript: ") + script_path + ": " + name + " names no method of the class (an arrow-function field is not a method: write " + name + "() {} in the class body)");
		return false;
	};

	Array property_list = properties;
	for (int64_t at = 0; at < property_list.size(); ++at) {
		Dictionary property = property_list[at];
		TypeScriptProperty entry;
		entry.name = StringName(String(property.get("name", String())));
		entry.type = variant_type(property.get("type", 0));
		entry.class_name = StringName(String(property.get("class_name", String())));
		entry.hint = static_cast<uint32_t>(int64_t(property.get("hint", 0)));
		entry.hint_string = property.get("hint_string", String());
		entry.usage = static_cast<uint32_t>(int64_t(property.get("usage", PROPERTY_USAGE_DEFAULT)));
		if (property.has("default_path")) entry.default_path = property["default_path"];
		if (property.has("press")) entry.press = StringName(String(property["press"]));
		if (!entry.press.is_empty() && !names_a_method(entry.press)) continue;
		// GDScript's message for @export_tool_button outside a tool script; like GDScript, the script gets no button.
		if (!entry.press.is_empty() && !tables->tool) {
			warnings.push_back(String("TypeScript: ") + script_path + ": " + entry.name + ": Tool buttons can only be used in tool scripts (pass { tool: true } to script()).");
			continue;
		}
		// jsb::to_variant gives an int for any integral number, so inspect(120) arrives as 120 and becomes a float here.
		if (!entry.is_group() && entry.type != Variant::NIL && entry.type != Variant::OBJECT) {
			Variant value = property.get("default", Variant());
			entry.default_value = value.get_type() == entry.type ? value : UtilityFunctions::type_convert(value, entry.type);
		}
		if (!entry.is_group()) {
			if (tables->property_index.has(entry.name)) {
				error = String("'") + entry.name + "' is declared twice";
				return nullptr;
			}
			tables->property_index.insert(entry.name, static_cast<int>(tables->properties.size()));
		}
		tables->properties.push_back(entry);
	}
	tables->property_infos.reserve(tables->properties.size());
	for (TypeScriptProperty& entry : tables->properties)
		tables->property_infos.push_back({static_cast<GDExtensionVariantType>(entry.type), entry.name._native_ptr(), entry.class_name._native_ptr(), entry.hint, entry.hint_string._native_ptr(), entry.usage});

	Array signal_list = signals;
	for (int64_t at = 0; at < signal_list.size(); ++at) {
		Dictionary signal = signal_list[at];
		StringName name(String(signal.get("name", String())));
		Variant declared_arguments = signal.get("args", Array());
		if (!is_array_of_dictionaries(declared_arguments)) {
			error = String("the signal '") + name + "' has malformed arguments";
			return nullptr;
		}
		Array arguments;
		Array declared = declared_arguments;
		for (int64_t index = 0; index < declared.size(); ++index) {
			Dictionary declared_argument = declared[index];
			Dictionary argument;
			argument["name"] = StringName(String(declared_argument.get("name", String())));
			argument["type"] = variant_type(declared_argument.get("type", 0));
			argument["class_name"] = StringName(String(declared_argument.get("class_name", String())));
			argument["hint"] = PROPERTY_HINT_NONE;
			argument["hint_string"] = String();
			argument["usage"] = int64_t(declared_argument.get("usage", PROPERTY_USAGE_DEFAULT));
			arguments.push_back(argument);
		}
		Dictionary entry;
		entry["name"] = name;
		entry["args"] = arguments;
		tables->signal_list.push_back(entry);
		tables->signal_names.insert(name);
	}

	Array onready_list = onready;
	for (int64_t at = 0; at < onready_list.size(); ++at) tables->onready_names.push_back(StringName(String(onready_list[at])));
	Dictionary declared_rpc = rpc;
	Array rpc_methods = declared_rpc.keys();
	for (int64_t at = 0; at < rpc_methods.size(); ++at)
		if (names_a_method(rpc_methods[at])) tables->rpc_config[rpc_methods[at]] = declared_rpc[rpc_methods[at]];

	tables->method_infos.reserve(tables->methods.size());
	for (const ScriptMethod& method : tables->methods) {
		GDExtensionPropertyInfo returns = {GDEXTENSION_VARIANT_TYPE_NIL, const_cast<StringName&>(empty_name())._native_ptr(), const_cast<StringName&>(empty_name())._native_ptr(), 0, const_cast<String&>(empty_string())._native_ptr(), PROPERTY_USAGE_DEFAULT};
		tables->method_infos.push_back({method.name._native_ptr(), returns, METHOD_FLAG_NORMAL, 0, 0, nullptr, 0, nullptr});
	}
	return tables;
}

namespace {

bool decode(const Variant& encoded, Variant& value, String& error);

// A JSON number by jsb::to_variant's rule for JS numbers: integral within ±2^53 an int, otherwise a float.
Variant number_from_json(double number) {
	if (std::floor(number) == number && std::fabs(number) < 9007199254740992.0) return Variant(static_cast<int64_t>(number));
	return Variant(number);
}

bool component(const Variant& encoded, double& number, String& error) {
	Variant decoded;
	if (!decode(encoded, decoded, error)) return false;
	if (decoded.get_type() != Variant::INT && decoded.get_type() != Variant::FLOAT) {
		error = "a value type's component is not a number";
		return false;
	}
	number = decoded;
	return true;
}

// A value class's components, in the order src/js/declarations.js writes them.
bool value_from_components(const String& tag, const Array& items, Variant& value, String& error) {
	std::vector<double> c(static_cast<size_t>(items.size()));
	for (int64_t at = 0; at < items.size(); ++at)
		if (!component(items[at], c[at], error)) return false;
	auto needs = [&](size_t count) {
		if (c.size() == count) return true;
		error = tag + String(" needs ") + String::num_int64(static_cast<int64_t>(count)) + String(" components");
		return false;
	};
	if (tag == "Vector2") { if (!needs(2)) return false; value = Vector2(c[0], c[1]); }
	else if (tag == "Vector2i") { if (!needs(2)) return false; value = Vector2i(c[0], c[1]); }
	else if (tag == "Rect2") { if (!needs(4)) return false; value = Rect2(c[0], c[1], c[2], c[3]); }
	else if (tag == "Rect2i") { if (!needs(4)) return false; value = Rect2i(c[0], c[1], c[2], c[3]); }
	else if (tag == "Vector3") { if (!needs(3)) return false; value = Vector3(c[0], c[1], c[2]); }
	else if (tag == "Vector3i") { if (!needs(3)) return false; value = Vector3i(c[0], c[1], c[2]); }
	else if (tag == "Transform2D") { if (!needs(6)) return false; value = Transform2D(Vector2(c[0], c[1]), Vector2(c[2], c[3]), Vector2(c[4], c[5])); }
	else if (tag == "Vector4") { if (!needs(4)) return false; value = Vector4(c[0], c[1], c[2], c[3]); }
	else if (tag == "Vector4i") { if (!needs(4)) return false; value = Vector4i(c[0], c[1], c[2], c[3]); }
	else if (tag == "Plane") { if (!needs(4)) return false; value = Plane(c[0], c[1], c[2], c[3]); }
	else if (tag == "Quaternion") { if (!needs(4)) return false; value = Quaternion(c[0], c[1], c[2], c[3]); }
	else if (tag == "AABB") { if (!needs(6)) return false; value = AABB(Vector3(c[0], c[1], c[2]), Vector3(c[3], c[4], c[5])); }
	else if (tag == "Basis") { if (!needs(9)) return false; value = Basis(c[0], c[1], c[2], c[3], c[4], c[5], c[6], c[7], c[8]); }
	else if (tag == "Transform3D") { if (!needs(12)) return false; value = Transform3D(Basis(c[0], c[1], c[2], c[3], c[4], c[5], c[6], c[7], c[8]), Vector3(c[9], c[10], c[11])); }
	else if (tag == "Projection") { if (!needs(16)) return false; value = Projection(Vector4(c[0], c[1], c[2], c[3]), Vector4(c[4], c[5], c[6], c[7]), Vector4(c[8], c[9], c[10], c[11]), Vector4(c[12], c[13], c[14], c[15])); }
	else if (tag == "Color") { if (!needs(4)) return false; value = Color(c[0], c[1], c[2], c[3]); }
	else if (tag == "PackedByteArray") { PackedByteArray packed; for (double n : c) packed.push_back(static_cast<uint8_t>(n)); value = packed; }
	else if (tag == "PackedInt32Array") { PackedInt32Array packed; for (double n : c) packed.push_back(static_cast<int32_t>(n)); value = packed; }
	else if (tag == "PackedFloat32Array") { PackedFloat32Array packed; for (double n : c) packed.push_back(static_cast<float>(n)); value = packed; }
	else if (tag == "PackedFloat64Array") { PackedFloat64Array packed; for (double n : c) packed.push_back(n); value = packed; }
	else {
		error = String("an unknown tag '") + tag + "'";
		return false;
	}
	return true;
}

bool decode_tagged(const Dictionary& tagged, Variant& value, String& error) {
	String tag = tagged.get("$", String());
	Variant content = tagged.get("v", Variant());
	if (tag == "float") {
		String which = content;
		if (which == "inf") value = std::numeric_limits<double>::infinity();
		else if (which == "-inf") value = -std::numeric_limits<double>::infinity();
		else if (which == "nan") value = std::numeric_limits<double>::quiet_NaN();
		else {
			error = String("a float tagged '") + which + "'";
			return false;
		}
		return true;
	}
	if (tag == "int") {
		value = String(content).to_int();
		return true;
	}
	if (content.get_type() != Variant::ARRAY) {
		error = String("the tag '") + tag + "' holds no list";
		return false;
	}
	Array items = content;
	if (tag == "Dictionary") {
		Dictionary dictionary;
		for (int64_t at = 0; at < items.size(); ++at) {
			Array pair = items[at];
			Variant key, item;
			if (pair.size() != 2 || !decode(pair[0], key, error) || !decode(pair[1], item, error)) {
				if (error.is_empty()) error = "a Dictionary entry is not a pair";
				return false;
			}
			dictionary[key] = item;
		}
		value = dictionary;
		return true;
	}
	if (tag == "PackedInt64Array") {
		PackedInt64Array packed;
		for (int64_t at = 0; at < items.size(); ++at) packed.push_back(items[at].get_type() == Variant::STRING ? String(items[at]).to_int() : int64_t(double(items[at])));
		value = packed;
		return true;
	}
	return value_from_components(tag, items, value, error);
}

// Godot's JSON parse gives every number as a float, and every object as a Dictionary: the tags are undone here.
bool decode(const Variant& encoded, Variant& value, String& error) {
	switch (encoded.get_type()) {
		case Variant::FLOAT:
			value = number_from_json(encoded);
			return true;
		case Variant::ARRAY: {
			Array items = encoded;
			Array decoded;
			decoded.resize(items.size());
			for (int64_t at = 0; at < items.size(); ++at) {
				Variant item;
				if (!decode(items[at], item, error)) return false;
				decoded[at] = item;
			}
			value = decoded;
			return true;
		}
		case Variant::DICTIONARY: {
			Dictionary object = encoded;
			if (object.has("$")) return decode_tagged(object, value, error);
			Dictionary decoded;
			Array keys = object.keys();
			for (int64_t at = 0; at < keys.size(); ++at) {
				Variant item;
				if (!decode(object[keys[at]], item, error)) return false;
				decoded[keys[at]] = item;
			}
			value = decoded;
			return true;
		}
		default:
			value = encoded;
			return true;
	}
}

}

std::shared_ptr<const ScriptDeclarations> declarations_from_entry(const String& entry_json, const String& script_path,
		PackedStringArray& warnings, String& error) {
	Ref<JSON> json;
	json.instantiate();
	if (json->parse(entry_json) != OK) {
		error = String("its declarations entry is not JSON: ") + json->get_error_message();
		return nullptr;
	}
	Variant entry;
	if (!decode(json->get_data(), entry, error)) {
		error = String("its declarations entry holds ") + error;
		return nullptr;
	}
	return declarations_from_decoded_entry(entry, script_path, warnings, error);
}

std::shared_ptr<const ScriptDeclarations> declarations_from_decoded_entry(const Variant& entry, const String& script_path,
		PackedStringArray& warnings, String& error) {
	if (entry.get_type() != Variant::DICTIONARY || Dictionary(entry).get("declaration", Variant()).get_type() != Variant::DICTIONARY) {
		error = "its declarations entry is malformed";
		return nullptr;
	}
	Dictionary declaration = Dictionary(entry)["declaration"];
	declaration = declaration.duplicate();
	declaration["methods"] = Dictionary(entry).get("methods", Array());
	return declarations_from(declaration, script_path, warnings, error);
}

namespace {

constexpr const char* DECLARATIONS_FORMAT = "godot-typescript-declarations/1";

// What this process knows of a script beyond the file: its main thread's compile, or the failure of one.
struct CompiledEntry {
	std::shared_ptr<const ScriptDeclarations> declarations; // null when it failed
	Variant entry;                                           // the decoded file entry, sources included, for the writer
	String failure;
};

// Godot's Variant types can't be constructed before the extension is initialized, so the table's state is made on
// first use and dropped by clear_declarations_table. Guarded by table_mutex.
struct Table {
	HashMap<String, CompiledEntry> compiled;
	HashSet<String> evaluated_modules; // modules this process evaluated, for the file's modules
	PackedStringArray project_modules; // complete_declarations' list
	bool changed = false;
	// The file, read once (again only when a writer finds it changed on disk).
	bool file_read = false;
	uint64_t file_modified = 0;
	String file_problem; // why none of its entries can be used: the reason a lookup reports
	DeclarationsSource file_problem_source = DeclarationsSource::missing;
	String manifest_problem; // why file_modules is empty: no file, or one that can't be read
	Dictionary file_scripts;
	Dictionary file_failed;
	Array file_modules;
	bool file_stripped_at_export = false;
	// An export's module list: the modules of the main build's fingerprint files (jsb::fingerprints_folder()), which
	// module_manifest lists once. An export's file lists no modules, since the export writes it before it knows which
	// modules it ships.
	bool main_build_modules_listed = false;
	PackedStringArray main_build_modules;
	HashMap<String, std::shared_ptr<const ScriptDeclarations>> file_decoded;
	HashMap<String, String> file_hashes; // FileAccess::get_sha256 of each source, once per process
	// The mounted packs' entries and modules (merge_pack_declarations), kept apart from the file's: a re-read of the
	// file keeps them, and a writer never writes them. The file may hold an entry of a pack's module too, from the main
	// build's export, so a pack's entry is answered first.
	Dictionary pack_scripts;
	Dictionary pack_failed;
	HashSet<String> pack_modules;
	HashMap<String, std::shared_ptr<const ScriptDeclarations>> pack_decoded;
	int64_t statistics_scripts = 0;
	int64_t statistics_bytes = 0;
	int64_t statistics_read_usec = 0;
	String statistics_error;
};

std::mutex table_mutex;
std::unique_ptr<Table> table_state;

Table& table() {
	if (table_state == nullptr) table_state = std::make_unique<Table>();
	return *table_state;
}

// The setting values only: the prelude's text is a source of every entry (module_sources, src/shared/language.cpp), so an
// export, which ships the prelude stripped, still matches.
String settings_hash() {
	String prelude = ProjectSettings::get_singleton()->get_setting("typescript/prelude", String());
	Dictionary imports;
	for (const std::pair<const std::string, std::string>& mapped : jsb::current_module_settings()->imports) imports[jsb::string_from_utf8(mapped.first)] = jsb::string_from_utf8(mapped.second);
	return (JSON::stringify(imports, "", true, true) + "\n" + prelude + "\n").sha256_text();
}

jsb::ExtensionFileStamp stamp_of(const Dictionary& data) {
	return jsb::ExtensionFileStamp{jsb::utf8_std_string(data.get("format", String())), jsb::utf8_std_string(data.get("layer", String())),
		jsb::utf8_std_string(data.get("settings", String()))};
}

jsb::ExtensionFileStamp this_build_stamp(const String& format) {
	return jsb::ExtensionFileStamp{jsb::utf8_std_string(format), jsb::layer_source_hash, jsb::utf8_std_string(settings_hash())};
}

const String& file_hash_locked(const String& path) {
	const String* found = table().file_hashes.getptr(path);
	if (found != nullptr) return *found;
	table().file_hashes.insert(path, FileAccess::file_exists(path) ? FileAccess::get_sha256(path) : String());
	return *table().file_hashes.getptr(path);
}

void read_file_locked() {
	if (table().file_read) return;
	table().file_read = true;
	table().file_problem = String();
	table().file_scripts = Dictionary();
	table().file_failed = Dictionary();
	table().file_modules = Array();
	table().file_stripped_at_export = false;
	table().manifest_problem = String();
	table().file_decoded.clear();
	uint64_t started = Time::get_singleton()->get_ticks_usec();
	String path = DECLARATIONS_FILE;
	if (!FileAccess::file_exists(path)) {
		table().file_problem = String("has no entry: there is no ") + path;
		table().file_problem_source = DeclarationsSource::missing;
		table().manifest_problem = String("there is no ") + path;
		table().statistics_error = "no file";
		return;
	}
	table().file_modified = FileAccess::get_modified_time(path);
	String text = FileAccess::get_file_as_string(path);
	table().statistics_bytes = text.utf8().length();
	Ref<JSON> json;
	json.instantiate();
	if (json->parse(text) != OK || json->get_data().get_type() != Variant::DICTIONARY) {
		table().file_problem = String("has no usable entry: ") + path + " is not JSON (" + json->get_error_message() + ")";
		table().file_problem_source = DeclarationsSource::unreadable;
		table().manifest_problem = path + " is not JSON (" + json->get_error_message() + ")";
		table().statistics_error = table().file_problem;
		return;
	}
	Dictionary data = json->get_data();
	table().file_problem_source = DeclarationsSource::stale;
	std::optional<jsb::Staleness> staleness = jsb::declarations_staleness(stamp_of(data), this_build_stamp(DECLARATIONS_FORMAT));
	String why = staleness ? jsb::string_from_utf8(jsb::staleness_text(*staleness)) : String();
	if (staleness == jsb::Staleness::OtherFormat) {
		table().file_problem = String("has no usable entry: ") + path + " " + why;
		table().file_problem_source = DeclarationsSource::unreadable;
		table().manifest_problem = path + " " + why;
	} else if (staleness)
		table().file_problem = String("has a stale entry: ") + path + " " + why;
	table().statistics_read_usec = static_cast<int64_t>(Time::get_singleton()->get_ticks_usec() - started);
	// The editor's module list and the stripped_at_export mark don't depend on the file's `layer` or `settings` stamp,
	// so a file stale by either still gives them. An export's file has no `modules`: module_manifest lists the
	// fingerprint files instead.
	if (table().manifest_problem.is_empty()) {
		table().file_modules = data.get("modules", Array());
		table().file_stripped_at_export = bool(data.get("stripped_at_export", false));
	}
	if (!table().file_problem.is_empty()) {
		table().statistics_error = table().file_problem;
		return;
	}
	table().file_scripts = data.get("scripts", Dictionary());
	table().file_failed = data.get("failed", Dictionary());
	table().statistics_scripts = table().file_scripts.size();
	table().statistics_error = String();
}

// An entry of the file's or of a pack's, decoded once into `decoded`; `where` names its file for the reason.
DeclarationsLookup decoded_entry_locked(const String& path, const Variant& entry, HashMap<String, std::shared_ptr<const ScriptDeclarations>>& decoded, const String& where) {
	DeclarationsLookup lookup;
	Variant decoded_entry;
	String error;
	PackedStringArray warnings;
	std::shared_ptr<const ScriptDeclarations> tables;
	if (decode(entry, decoded_entry, error)) tables = declarations_from_decoded_entry(decoded_entry, path, warnings, error);
	if (tables == nullptr) {
		lookup.source = DeclarationsSource::unreadable;
		lookup.reason = String("has an unreadable entry in ") + where + ": " + error;
		return lookup;
	}
	decoded.insert(path, tables);
	lookup.declarations = tables;
	lookup.source = DeclarationsSource::file;
	return lookup;
}

}

DeclarationsLookup look_up_declarations(const String& path) {
	DeclarationsLookup lookup;
	std::lock_guard<std::mutex> lock(table_mutex);
	const CompiledEntry* compiled = table().compiled.getptr(path);
	if (compiled != nullptr && compiled->declarations != nullptr) {
		lookup.declarations = compiled->declarations;
		lookup.source = DeclarationsSource::compiled;
		return lookup;
	}
	// A pack's entries are its export's, which stripped its scripts: no source hash to check.
	if (table().pack_failed.has(path)) {
		lookup.source = DeclarationsSource::failed;
		lookup.reason = String("has no entry: its module threw when its pack was exported (") + String(table().pack_failed[path]) + ")";
		return lookup;
	}
	if (table().pack_scripts.has(path)) {
		const std::shared_ptr<const ScriptDeclarations>* decoded = table().pack_decoded.getptr(path);
		if (decoded != nullptr) {
			lookup.declarations = *decoded;
			lookup.source = DeclarationsSource::file;
			return lookup;
		}
		return decoded_entry_locked(path, table().pack_scripts[path], table().pack_decoded, "its pack");
	}
	read_file_locked();
	if (!table().file_problem.is_empty()) {
		lookup.source = table().file_problem_source;
		lookup.reason = table().file_problem;
		return lookup;
	}
	if (table().file_failed.has(path)) {
		lookup.source = DeclarationsSource::failed;
		lookup.reason = String("has no entry: its module threw when the declarations were written (") + String(table().file_failed[path]) + ")";
		return lookup;
	}
	if (!table().file_scripts.has(path)) {
		lookup.source = DeclarationsSource::missing;
		lookup.reason = String("has no entry in ") + DECLARATIONS_FILE;
		return lookup;
	}
	const std::shared_ptr<const ScriptDeclarations>* decoded = table().file_decoded.getptr(path);
	if (decoded != nullptr) {
		lookup.declarations = *decoded;
		lookup.source = DeclarationsSource::file;
		return lookup;
	}
	Dictionary entry = table().file_scripts[path];
	if (!table().file_stripped_at_export) {
		Dictionary sources = entry.get("sources", Dictionary());
		Array source_paths = sources.keys();
		for (int64_t at = 0; at < source_paths.size(); ++at) {
			String source = source_paths[at];
			if (file_hash_locked(source) == String(sources[source])) continue;
			lookup.source = DeclarationsSource::stale;
			lookup.reason = String("has a stale entry in ") + DECLARATIONS_FILE + ": it is for other source (" + source + " changed)";
			return lookup;
		}
	}
	return decoded_entry_locked(path, entry, table().file_decoded, DECLARATIONS_FILE);
}

void put_compiled_declarations(const String& path, std::shared_ptr<const ScriptDeclarations> declarations, const String& entry_json, const Dictionary& sources) {
	CompiledEntry compiled;
	compiled.declarations = std::move(declarations);
	if (!sources.is_empty()) {
		Ref<JSON> json;
		json.instantiate();
		if (json->parse(entry_json) == OK && json->get_data().get_type() == Variant::DICTIONARY) {
			Dictionary entry = json->get_data();
			entry["sources"] = sources;
			compiled.entry = entry;
		}
	}
	std::lock_guard<std::mutex> lock(table_mutex);
	table().compiled[path] = compiled;
	table().evaluated_modules.insert(path);
	if (!sources.is_empty()) table().changed = true;
}

void put_failed_declarations(const String& path, const String& failure) {
	std::lock_guard<std::mutex> lock(table_mutex);
	CompiledEntry compiled;
	compiled.failure = failure;
	table().compiled[path] = compiled;
	table().evaluated_modules.insert(path);
	table().changed = true;
}

void put_evaluated_module(const String& path) {
	std::lock_guard<std::mutex> lock(table_mutex);
	if (table().evaluated_modules.has(path)) return;
	table().evaluated_modules.insert(path);
	table().changed = true;
}

void set_project_modules(const PackedStringArray& modules) {
	std::lock_guard<std::mutex> lock(table_mutex);
	table().project_modules = modules;
	table().changed = true;
}

bool scripts_stripped_at_export() {
	std::lock_guard<std::mutex> lock(table_mutex);
	read_file_locked();
	return table().file_stripped_at_export;
}

namespace {

// Each file under `folder`, through any number of folders.
void files_under(const String& folder, PackedStringArray& files) {
	Ref<DirAccess> directory = DirAccess::open(folder);
	if (directory.is_null()) return;
	for (const String& name : directory->get_files()) files.push_back(folder.path_join(name));
	for (const String& name : directory->get_directories()) files_under(folder.path_join(name), files);
}

Variant parsed_json_file(const String& path) {
	Ref<JSON> json;
	json.instantiate();
	if (json->parse(FileAccess::get_file_as_string(path)) != OK) return Variant();
	return json->get_data();
}

}

PackedStringArray module_manifest(String& problem) {
	bool list_main_build = false;
	{
		std::lock_guard<std::mutex> lock(table_mutex);
		read_file_locked();
		list_main_build = table().file_stripped_at_export && !table().main_build_modules_listed;
	}
	// Loader threads take table_mutex in look_up_declarations, and on Android a folder's listing goes through the
	// AssetManager, so module_manifest lists the fingerprint files without holding table_mutex.
	PackedStringArray main_build;
	if (list_main_build) {
		uint64_t started = Time::get_singleton()->get_ticks_usec();
		String folder = jsb::string_from_utf8(jsb::fingerprints_folder());
		PackedStringArray files;
		files_under(folder, files);
		std::vector<std::string> fingerprint_files;
		for (const String& file : files) fingerprint_files.push_back(jsb::utf8_std_string(file));
		std::shared_ptr<const jsb::ModuleSettings> settings = jsb::current_module_settings();
		for (const std::string& module : jsb::main_build_modules(fingerprint_files))
			if (jsb::script_file_kind(module, *settings) != jsb::ScriptFileKind::WorkerTypeScript) main_build.push_back(jsb::string_from_utf8(module));
		double milliseconds = static_cast<double>(Time::get_singleton()->get_ticks_usec() - started) / 1000.0;
		UtilityFunctions::print_verbose("TypeScript: listed ", main_build.size(), " modules from ", folder, " in ", String::num(milliseconds, 2), " ms");
	}
	std::lock_guard<std::mutex> lock(table_mutex);
	if (list_main_build && !table().main_build_modules_listed) {
		table().main_build_modules = main_build;
		table().main_build_modules_listed = true;
	}
	problem = table().manifest_problem;
	HashSet<String> listed;
	if (table().file_stripped_at_export)
		for (const String& module : table().main_build_modules) listed.insert(module);
	else
		for (int64_t at = 0; at < table().file_modules.size(); ++at) listed.insert(table().file_modules[at]);
	for (const String& module : table().pack_modules) listed.insert(module);
	PackedStringArray modules;
	for (const String& module : listed) modules.push_back(module);
	modules.sort();
	return modules;
}

MergedPack merge_pack_declarations(const String& pack, String& error) {
	const String fix = ": export the pack again against this build";
	String header_path = jsb::string_from_utf8(jsb::pack_header_path(jsb::utf8_std_string(pack)));
	if (!FileAccess::file_exists(header_path)) {
		String packs_folder = header_path.get_base_dir() + "/";
		PackedStringArray names;
		for (const String& file : DirAccess::get_files_at(packs_folder))
			if (file.get_extension() == "json") names.push_back(file.get_basename());
		names.sort();
		error = String("no pack named ") + pack + " is mounted: " + packs_folder +
				(names.is_empty() ? String(" holds none, so mount it first with ProjectSettings.load_resource_pack") : String(" holds ") + String(", ").join(names));
		return MergedPack();
	}
	Variant header = parsed_json_file(header_path);
	if (header.get_type() != Variant::DICTIONARY) {
		error = header_path + String(" is not JSON") + fix;
		return MergedPack();
	}
	std::vector<jsb::PackEntryFile> entries;
	HashMap<String, Dictionary> entry_data;
	jsb::ModuleFingerprints running_fingerprints;
	PackedStringArray files;
	files_under(jsb::string_from_utf8(jsb::pack_entries_folder(jsb::utf8_std_string(pack))), files);
	for (const String& file : files) {
		Variant data = parsed_json_file(file);
		if (data.get_type() != Variant::DICTIONARY) {
			error = file + String(" is not JSON") + fix;
			return MergedPack();
		}
		jsb::PackEntryFile entry{jsb::utf8_std_string(file), {}, bool(Dictionary(data).get("worker", false))};
		Dictionary relies_on = Dictionary(data).get("relies_on", Dictionary());
		Array modules = relies_on.keys();
		for (int64_t at = 0; at < modules.size(); ++at) {
			std::string module = jsb::utf8_std_string(modules[at]);
			entry.relies_on[module] = jsb::utf8_std_string(relies_on[modules[at]]);
			String fingerprint = jsb::string_from_utf8(jsb::fingerprint_path(module));
			if (!running_fingerprints.contains(module) && FileAccess::file_exists(fingerprint)) running_fingerprints[module] = jsb::utf8_std_string(FileAccess::get_file_as_string(fingerprint));
		}
		entries.push_back(std::move(entry));
		entry_data.insert(file, data);
	}
	jsb::PackMergePlan plan = jsb::plan_pack_merge(jsb::utf8_std_string(pack), stamp_of(header), this_build_stamp(DECLARATIONS_FORMAT), entries, running_fingerprints);
	if (!plan.problems.empty()) {
		PackedStringArray problems;
		for (const std::string& problem : plan.problems) problems.push_back(jsb::string_from_utf8(problem));
		error = String("\n").join(problems);
		return MergedPack();
	}
	MergedPack merged;
	for (const std::string& worker : plan.workers) merged.workers.push_back(jsb::string_from_utf8(worker));
	std::lock_guard<std::mutex> lock(table_mutex);
	for (const std::string& planned : plan.modules) {
		String module = jsb::string_from_utf8(planned);
		const Dictionary& data = entry_data[jsb::string_from_utf8(jsb::pack_entry_path(jsb::utf8_std_string(pack), planned))];
		table().pack_scripts.erase(module);
		table().pack_failed.erase(module);
		table().pack_decoded.erase(module);
		if (data.has("script")) table().pack_scripts[module] = data["script"];
		else if (data.has("failed")) table().pack_failed[module] = data["failed"];
		table().pack_modules.insert(module);
		merged.modules.push_back(module);
	}
	return merged;
}

bool is_expected_to_fail(const String& path) {
	std::shared_ptr<const jsb::ModuleSettings> settings = jsb::current_module_settings();
	return std::find(settings->expected_to_fail.begin(), settings->expected_to_fail.end(), jsb::utf8_std_string(path)) != settings->expected_to_fail.end();
}

Dictionary this_build_file_stamp(const String& format) {
	jsb::ExtensionFileStamp stamp = this_build_stamp(format);
	Dictionary data;
	data["format"] = format;
	data["layer"] = jsb::string_from_utf8(stamp.layer);
	data["settings"] = jsb::string_from_utf8(stamp.settings);
	return data;
}

String file_staleness(const Dictionary& data, const String& expected_format) {
	std::optional<jsb::Staleness> staleness = jsb::declarations_staleness(stamp_of(data), this_build_stamp(expected_format));
	return staleness ? jsb::string_from_utf8(jsb::staleness_text(*staleness)) : String();
}

String declarations_file_text(bool stripped_at_export, const std::function<bool(const String&)>& admits_module) {
	std::lock_guard<std::mutex> lock(table_mutex);
	// A writer's run meanwhile (the headless writer, an export) changed the file: merge over what it wrote.
	if (FileAccess::file_exists(DECLARATIONS_FILE) && FileAccess::get_modified_time(DECLARATIONS_FILE) != table().file_modified) table().file_read = false;
	read_file_locked();
	HashSet<String> modules;
	for (int64_t at = 0; at < table().file_modules.size(); ++at) modules.insert(table().file_modules[at]);
	for (const String& module : table().evaluated_modules) modules.insert(module);
	for (const String& module : table().project_modules) modules.insert(module);
	Dictionary scripts = table().file_scripts.duplicate();
	Dictionary failed = table().file_failed.duplicate();
	for (const KeyValue<String, CompiledEntry>& compiled : table().compiled) {
		if (compiled.value.declarations != nullptr) {
			failed.erase(compiled.key);
			if (compiled.value.entry.get_type() == Variant::DICTIONARY) scripts[compiled.key] = compiled.value.entry;
		} else if (!compiled.value.failure.is_empty()) {
			scripts.erase(compiled.key);
			failed[compiled.key] = compiled.value.failure;
		}
	}
	// The file's old lists are merged in: a path the module settings now leave out goes from each.
	std::shared_ptr<const jsb::ModuleSettings> settings = jsb::current_module_settings();
	auto kept = [&](const String& path) { return jsb::is_script_path(path, *settings) && (!admits_module || admits_module(path)); };
	Array script_paths = scripts.keys();
	for (int64_t at = 0; at < script_paths.size(); ++at)
		if (is_expected_to_fail(script_paths[at]) || !kept(script_paths[at])) scripts.erase(script_paths[at]);
	Array failed_paths = failed.keys();
	for (int64_t at = 0; at < failed_paths.size(); ++at)
		if (!kept(failed_paths[at])) failed.erase(failed_paths[at]);
	PackedStringArray sorted;
	for (const String& module : modules)
		if (kept(module)) sorted.push_back(module);
	sorted.sort();
	Dictionary data;
	data["format"] = DECLARATIONS_FORMAT;
	data["layer"] = String(jsb::layer_source_hash);
	data["settings"] = settings_hash();
	if (!stripped_at_export) data["modules"] = sorted;
	data["scripts"] = scripts;
	data["failed"] = failed;
	if (stripped_at_export) data["stripped_at_export"] = true;
	return JSON::stringify(data, "", true, true);
}

bool write_declarations_file(const String& text) {
	String folder = String(DECLARATIONS_FILE).get_base_dir();
	DirAccess::make_dir_recursive_absolute(folder);
	String written = String(DECLARATIONS_FILE).get_basename() + "." + String::num_int64(OS::get_singleton()->get_process_id()) + ".tmp";
	Ref<FileAccess> file = FileAccess::open(written, FileAccess::WRITE);
	bool stored = false;
	if (file.is_valid()) {
		file->store_string(text);
		stored = file->get_error() == OK;
		file->close();
		stored = stored && DirAccess::rename_absolute(written, DECLARATIONS_FILE) == OK;
		if (!stored) DirAccess::remove_absolute(written);
	}
	// Cleared on a failed write too: write_declarations_file_if_changed would otherwise retry it every frame.
	std::lock_guard<std::mutex> lock(table_mutex);
	table().changed = false;
	if (stored) table().file_modified = FileAccess::get_modified_time(DECLARATIONS_FILE);
	return stored;
}

void write_declarations_file_if_changed() {
	{
		std::lock_guard<std::mutex> lock(table_mutex);
		if (!table().changed) return;
	}
	write_declarations_file(declarations_file_text(false));
}

void clear_declarations_table() {
	std::lock_guard<std::mutex> lock(table_mutex);
	table_state.reset();
}

void add_declarations_statistics(Dictionary& statistics) {
	std::lock_guard<std::mutex> lock(table_mutex);
	statistics["declarations_scripts"] = table().statistics_scripts;
	statistics["declarations_bytes"] = table().statistics_bytes;
	statistics["declarations_read_usec"] = table().statistics_read_usec;
	statistics["declarations_error"] = table().statistics_error;
}

}
