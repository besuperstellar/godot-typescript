#pragma once

#include <utility>
#include <vector>

#include <godot_cpp/variant/dictionary.hpp>
#include <godot_cpp/variant/packed_byte_array.hpp>
#include <godot_cpp/variant/packed_string_array.hpp>
#include <godot_cpp/variant/string.hpp>

#include "module_settings.h"
#include "pack_export.h"
#include "web_modules.h"

// The web half of the export plugin, as pure decisions: what a web export of a project with scripts writes beside
// index.html, or why it is refused. The plugin gathers (export_plugin.cpp's _export_file), this plans, and the plugin
// writes the plan in _export_end, so a refused export never leaves half a page.
namespace godot {

struct WebExportGathered {
	PackedStringArray features;
	std::vector<std::pair<String, PackedByteArray>> modules; // res:// path and the JavaScript the browser runs
	std::vector<std::pair<String, PackedByteArray>> workers; // stripped *.worker.ts entry modules
	bool packed_extension = false;                           // typescript.gdextension is in the export
	String wasm_library;                                     // its web.nothreads.wasm32 library, resolved; "" for none
	bool wasm_library_exists = false;
	bool page_files_exist = false;       // web/page.js, web/godot.js and web/worker.js beside the wasm library
	String prelude;                      // typescript/prelude, resolved as an import from res://; "" for none
	jsb::ModuleSettings module_settings; // the snapshot at the export's start
};

struct WebExportPlan {
	PackedStringArray errors;                              // each "typescript web export: <problem>: <fix>"
	std::vector<std::pair<String, PackedByteArray>> files; // paths relative to index.html's folder: scripts/ and workers/ (each with its .gdignore), typescript/loader.js
	String html;                                           // the rewritten index.html
	String csp_hashes;                                     // typescript/csp-hashes.txt
};

// Whether the web half acts on this export: a web export of a main build that packs a module or the extension itself.
// A pack's modules aren't the page's: its export leaves index.html alone, and needs no extension of its own.
bool web_export_applies(const ExportKind& kind, const PackedStringArray& features, bool packed_module, bool packed_extension);
// Builds a WebPackModule with resolved static imports and, when `references` is true, import.meta.resolve literals.
WebPackModule web_module(const String& path, const std::string& javascript, const jsb::ModuleSettings& settings, bool references);
WebExportPlan web_export_plan(const WebExportGathered& gathered, const String& html);

// Builds the page's JSON import map: "godot", every script and worker module by res:// path, and bare names from
// typescript/imports, all mapped to ./scripts/ URLs. Worker entries in ./scripts/ are throwing stubs
// (worker_module_stub) so import.meta.resolve works on the page while page.js redirects new Worker() to ./workers/.
String web_import_map(const WebExportGathered& gathered);
// The modules imported before the engine starts: the prelude, then every module typescript/modules/evaluate_at_start
// names (folders_and_files_name, src/shared/script_files.h), in path order.
PackedStringArray web_start_manifest(const WebExportGathered& gathered);
// The inline import map before the page's first <script, then a modulepreload link per start module, then the
// loader; the start hook directly after <script src="index.js"></script>. Empty, with `error` set, when the page has
// no such tag.
String page_with_scripts(const String& html, const String& import_map_json, const PackedStringArray& start, String& error);
// "script-src 'sha256-…' …" and "style-src 'sha256-…' …", one line each, over every inline <script> and <style>.
String csp_hashes(const String& html);
// The start hook: the engine's start waits for the loader (typescriptReady), which imports the start manifest.
extern const char* const WEB_START_HOOK;

}
