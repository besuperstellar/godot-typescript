#pragma once

#include <cstddef>
#include <string>
#include <string_view>
#include <vector>

namespace jsb {

// One static import or re-export of a module: its specifier, decoded, and the byte range of its string literal,
// quotes included.
struct ScannedImport {
	std::string specifier;
	size_t literal_begin = 0;
	size_t literal_end = 0;
	// `import type … from` or `export type … from`: stripping the types removes it, so it is no module request, but
	// tsc reads it, and a move rewrites it.
	bool type_only = false;
};

// The static imports of a TypeScript or JavaScript module's UTF-8 text, found without parsing it, so any thread may
// ask (the editor's scan asks on its own): `import … from '…'`, `import '…'` and `export … from '…'` at the top
// level, every occurrence, in source order, type-only ones marked. `import()` and `import.meta` are left out, as V8
// leaves them out of a module's requests. Comments, strings, template literals and regular expression literals are
// skipped. std only, so the host tests (test/native/) compare it with V8's module requests, and the type-only ones
// with TypeScript's parser.
//
// Known gap: a `/` after an identifier named `of`, `yield` or `await` that is divided, rather than the keyword, reads
// as the start of a regular expression. When the same line also holds a `/` and a quote, an import later on that line
// is missed. The next line is read correctly.
std::vector<ScannedImport> scan_static_imports(std::string_view text);

// Scans UTF-8 module text for `import.meta.resolve('<literal>')` calls (with an optional trailing comma) at any brace
// or template-expression depth, returning every occurrence in source order. Exports trace worker dependencies and
// editor moves rewrite specifiers from these matches. Shares scan_static_imports' comment/string skipping and `/`
// ambiguity after `of`, `yield`, or `await`.
std::vector<ScannedImport> scan_module_references(std::string_view text);

}
