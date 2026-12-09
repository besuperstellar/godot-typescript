#pragma once

#include <variant>

#include <godot_cpp/variant/string.hpp>
#include <v8.h>

#include "script_files.h"

namespace jsb {

class Runtime;

// amaro's two modes. Each runs with only its mode set, as Node's stripTypeScriptTypes runs it, so the export check and
// test/native/compare_fingerprints.mjs can compare the output with Node's byte for byte.
enum class StripMode {
	StripOnly, // the JavaScript that runs: types become spaces, so every line and column stays where the .ts had it
	Transform, // SWC's printer's output, without comments, whitespace or types: what a module's fingerprint hashes
};

// amaro (the stripper Node 24 bundles) in its own context of the runtime's isolate. The stripper is made with the
// runtime; amaro itself loads on the first strip. The context is never announced to the inspector, so a debugger
// neither lists nor pauses in amaro.
class TypeStripper {
public:
	explicit TypeStripper(Runtime* runtime);
	// On success, amaro's output in that mode. On failure, error is "<path>:<line>:<column>: <message>" for a refused
	// file, or "<path>: <why amaro could not load>".
	bool strip(const godot::String& source, const godot::String& path, StripMode mode, godot::String& stripped, godot::String& error);

private:
	struct NotLoaded {};
	struct Loaded {
		v8::Global<v8::Context> context;
		v8::Global<v8::Function> transform;        // amaro's transformSync
		v8::Global<v8::Object> strip_only_options; // { mode: 'strip-only' }
		v8::Global<v8::Object> transform_options;  // { mode: 'transform' }
	};
	struct Failed {
		godot::String error; // reported again, after each later file's path
	};
	bool load(godot::String& error); // NotLoaded -> Loaded or Failed, once
	Runtime* runtime;
	std::variant<NotLoaded, Loaded, Failed> state; // no invalid combination of "tried", an error and the globals
};

// <folder of the loaded library>/../amaro: addons/typescript/amaro in a game and in the test project.
godot::String amaro_folder();

}
