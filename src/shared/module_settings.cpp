#include "module_settings.h"

#include <mutex>

#include <godot_cpp/classes/project_settings.hpp>
#include <godot_cpp/variant/array.hpp>
#include <godot_cpp/variant/dictionary.hpp>
#include <godot_cpp/variant/packed_string_array.hpp>

#include "script_files.h"

using godot::Array;
using godot::Dictionary;
using godot::PackedStringArray;
using godot::ProjectSettings;
using godot::String;
using godot::Variant;

namespace jsb {

namespace {

// Plain std values only: a Godot value at namespace scope is constructed when the library loads, before Godot has
// handed the extension its interface, and crashes the load.
std::mutex snapshot_mutex;
std::shared_ptr<const ModuleSettings> snapshot;

std::vector<std::string> strings_setting(ProjectSettings* settings, const String& name, const PackedStringArray& default_value) {
	PackedStringArray values = settings->get_setting(name, default_value);
	std::vector<std::string> strings;
	for (const String& value : values) strings.push_back(utf8_std_string(value));
	return strings;
}

std::shared_ptr<const ModuleSettings> read_module_settings() {
	ProjectSettings* settings = ProjectSettings::get_singleton();
	auto read = std::make_shared<ModuleSettings>();
	PackedStringArray every_file;
	every_file.push_back("res://");
	read->include = strings_setting(settings, "typescript/modules/include", every_file);
	read->exclude = strings_setting(settings, "typescript/modules/exclude", PackedStringArray());
	read->evaluate_at_start = strings_setting(settings, "typescript/modules/evaluate_at_start", PackedStringArray());
	read->expected_to_fail = strings_setting(settings, "typescript/modules/expected_to_fail", PackedStringArray());
	Variant imports = settings->get_setting("typescript/imports", Dictionary());
	if (imports.get_type() == Variant::DICTIONARY) {
		Dictionary names = imports;
		Array keys = names.keys();
		for (int64_t at = 0; at < keys.size(); ++at) read->imports[utf8_std_string(String(keys[at]))] = utf8_std_string(String(names[keys[at]]));
	}
	return read;
}

}

std::shared_ptr<const ModuleSettings> current_module_settings() {
	std::lock_guard<std::mutex> lock(snapshot_mutex);
	if (snapshot == nullptr) snapshot = read_module_settings();
	return snapshot;
}

void reload_module_settings() {
	std::shared_ptr<const ModuleSettings> read = read_module_settings();
	std::lock_guard<std::mutex> lock(snapshot_mutex);
	snapshot = std::move(read);
}

}
