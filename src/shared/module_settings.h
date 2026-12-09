#pragma once

#include <map>
#include <memory>
#include <string>
#include <vector>

namespace jsb {

// The project settings that decide what a module is and how one is imported, read together. A snapshot is never
// changed once made, so a thread holding one reads it while the editor reloads the settings into another.
struct ModuleSettings {
	std::vector<std::string> include = {"res://"}; // typescript/modules/include
	std::vector<std::string> exclude;              // typescript/modules/exclude
	std::vector<std::string> evaluate_at_start;    // typescript/modules/evaluate_at_start: folders ending in "/", and files
	std::vector<std::string> expected_to_fail;     // typescript/modules/expected_to_fail
	std::map<std::string, std::string> imports;    // typescript/imports: bare name -> path
};

// Any thread: the snapshot, read from ProjectSettings on first use.
std::shared_ptr<const ModuleSettings> current_module_settings();
// Main thread, when the editor's settings change: reads them again into a new snapshot.
void reload_module_settings();

}
