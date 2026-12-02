#pragma once

#include <utility>
#include <vector>

#include <godot_cpp/variant/dictionary.hpp>
#include <godot_cpp/variant/packed_byte_array.hpp>
#include <godot_cpp/variant/packed_string_array.hpp>
#include <godot_cpp/variant/string.hpp>

// The web half of the export plugin, as pure decisions: what a web export of a project with scripts writes beside
// index.html, or why it is refused. The plugin gathers (export_plugin.cpp's _export_file), this plans, and the plugin
// writes the plan in _export_end, so a refused export never leaves half a page.
namespace godot {

struct WebExportGathered {
	PackedStringArray features;
	std::vector<std::pair<String, PackedByteArray>> modules; // res:// path and the JavaScript the browser runs
	bool packed_extension = false;                           // typescript.gdextension is in the export
	String wasm_library;                                     // its web.nothreads.wasm32 library, resolved; "" for none
	bool wasm_library_exists = false;
	bool page_files_exist = false; // web/page.js and web/godot.js beside the wasm library
	Dictionary project_imports;    // typescript/imports: bare name -> res:// path
	String prelude;                // typescript/prelude, resolved as an import from res://; "" for none
	PackedStringArray evaluate_at_start, expected_to_fail;
};

struct WebExportPlan {
	PackedStringArray errors;                              // each "typescript web export: <problem>: <fix>"
	std::vector<std::pair<String, PackedByteArray>> files; // paths relative to index.html's folder: scripts/ (with its .gdignore), typescript/loader.js
	String html;                                           // the rewritten index.html
	String csp_hashes;                                     // typescript/csp-hashes.txt
};

// Whether the web half acts on this export: a web export that packs a module or the extension itself.
bool web_export_applies(const PackedStringArray& features, bool packed_module, bool packed_extension);
WebExportPlan web_export_plan(const WebExportGathered& gathered, const String& html);

// The parts, each pure. The import map: "godot", every module by its res:// path, and the project's bare names, each
// resolved as resolve_import (src/shared/script_files.h) resolves it natively and mapped to its ./scripts/ URL.
String web_import_map(const WebExportGathered& gathered);
// The modules imported before the engine starts: the prelude, then every module under typescript/modules/
// evaluate_at_start (a prefix ending in "/" names a folder, any other path one module), in path order.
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
