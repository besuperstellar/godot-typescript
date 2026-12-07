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
};

// The module requests of a TypeScript or JavaScript module's UTF-8 text, found without parsing it, so any thread may
// ask (the editor's scan asks on its own): `import … from '…'`, `import '…'` and `export … from '…'` at the top
// level, every occurrence, in source order. `import type` and `export type` make no request, since stripping the types
// removes them, and neither do `import()` and `import.meta`. Comments, strings, template literals and regular
// expression literals are skipped. std only, so the host tests (test/native/) compare it with V8's module requests.
//
// Known gap: a `/` after an identifier named `of`, `yield` or `await` that is divided, rather than the keyword, reads
// as the start of a regular expression. When the same line also holds a `/` and a quote, an import later on that line
// is missed. The next line is read correctly.
std::vector<ScannedImport> scan_static_imports(std::string_view text);

}
