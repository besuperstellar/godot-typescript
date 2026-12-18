#include "import_scanner.h"

#include <cstring>

namespace jsb {

namespace {

constexpr size_t not_found = static_cast<size_t>(-1);

bool is_identifier_byte(unsigned char c) {
	return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_' || c == '$' || c >= 0x80;
}

bool is_digit(unsigned char c) { return c >= '0' && c <= '9'; }

bool is_line_end(char c) { return c == '\n' || c == '\r'; }

bool is_quote(char c) { return c == '\'' || c == '"'; }

int hex_value(char c) {
	if (c >= '0' && c <= '9') return c - '0';
	if (c >= 'a' && c <= 'f') return c - 'a' + 10;
	if (c >= 'A' && c <= 'F') return c - 'A' + 10;
	return -1;
}

void append_utf8(std::string& out, unsigned long code) {
	if (code < 0x80) out += static_cast<char>(code);
	else if (code < 0x800) {
		out += static_cast<char>(0xC0 | (code >> 6));
		out += static_cast<char>(0x80 | (code & 0x3F));
	} else if (code < 0x10000) {
		out += static_cast<char>(0xE0 | (code >> 12));
		out += static_cast<char>(0x80 | ((code >> 6) & 0x3F));
		out += static_cast<char>(0x80 | (code & 0x3F));
	} else {
		out += static_cast<char>(0xF0 | (code >> 18));
		out += static_cast<char>(0x80 | ((code >> 12) & 0x3F));
		out += static_cast<char>(0x80 | ((code >> 6) & 0x3F));
		out += static_cast<char>(0x80 | (code & 0x3F));
	}
}

// What came before a `/`, which decides whether it starts a regular expression or divides.
enum class Previous { start, value, operation, dot };

struct Scanner {
	const char* s;
	size_t n;
	std::vector<ScannedImport> found;
	std::vector<ScannedImport> references;

	bool word_is(size_t begin, size_t end, const char* word) const {
		size_t length = std::strlen(word);
		return end - begin == length && std::memcmp(s + begin, word, length) == 0;
	}

	size_t identifier_end(size_t at) const {
		while (at < n && is_identifier_byte(static_cast<unsigned char>(s[at]))) ++at;
		return at;
	}

	size_t skip_trivia(size_t at) const {
		while (at < n) {
			unsigned char c = static_cast<unsigned char>(s[at]);
			if (c == ' ' || c == '\t' || c == '\n' || c == '\r' || c == '\v' || c == '\f') {
				++at;
			} else if (c == 0xC2 && at + 1 < n && static_cast<unsigned char>(s[at + 1]) == 0xA0) {
				at += 2;
			} else if (c == 0xEF && at + 2 < n && static_cast<unsigned char>(s[at + 1]) == 0xBB && static_cast<unsigned char>(s[at + 2]) == 0xBF) {
				at += 3;
			} else if (c == '/' && at + 1 < n && s[at + 1] == '/') {
				at += 2;
				while (at < n && !is_line_end(s[at])) ++at;
			} else if (c == '/' && at + 1 < n && s[at + 1] == '*') {
				at += 2;
				while (at + 1 < n && !(s[at] == '*' && s[at + 1] == '/')) ++at;
				at = at + 1 < n ? at + 2 : n;
			} else {
				break;
			}
		}
		return at;
	}

	// The end of the string literal at `at`, past its closing quote. A string can't span lines, so an unterminated one
	// ends at its line's end, which keeps a stray quote's damage to one line.
	size_t string_end(size_t at, bool& terminated) const {
		char quote = s[at++];
		terminated = false;
		while (at < n) {
			char c = s[at];
			if (c == '\\') {
				at += (at + 2 < n && s[at + 1] == '\r' && s[at + 2] == '\n') ? 3 : 2;
				continue;
			}
			if (c == quote) {
				terminated = true;
				return at + 1;
			}
			if (is_line_end(c)) return at;
			++at;
		}
		return n;
	}

	std::string decoded(size_t begin, size_t end) const {
		std::string out;
		for (size_t at = begin; at < end; ++at) {
			if (s[at] != '\\' || at + 1 >= end) {
				out += s[at];
				continue;
			}
			char e = s[++at];
			switch (e) {
				case 'n': out += '\n'; break;
				case 't': out += '\t'; break;
				case 'r': out += '\r'; break;
				case 'b': out += '\b'; break;
				case 'f': out += '\f'; break;
				case 'v': out += '\v'; break;
				case '0': out += '\0'; break;
				case '\r':
					if (at + 1 < end && s[at + 1] == '\n') ++at;
					break;
				case '\n': break;
				case 'x':
					if (at + 2 < end && hex_value(s[at + 1]) >= 0 && hex_value(s[at + 2]) >= 0) {
						append_utf8(out, static_cast<unsigned long>(hex_value(s[at + 1]) * 16 + hex_value(s[at + 2])));
						at += 2;
					} else out += e;
					break;
				case 'u': {
					unsigned long code = 0;
					size_t digits_end = at + 1;
					if (digits_end < end && s[digits_end] == '{') {
						size_t close = digits_end + 1;
						while (close < end && hex_value(s[close]) >= 0) code = code * 16 + static_cast<unsigned long>(hex_value(s[close++]));
						if (close < end && s[close] == '}') {
							append_utf8(out, code);
							at = close;
							break;
						}
					} else if (at + 4 < end) {
						bool valid = true;
						for (size_t digit = at + 1; digit <= at + 4; ++digit) {
							if (hex_value(s[digit]) < 0) valid = false;
							else code = code * 16 + static_cast<unsigned long>(hex_value(s[digit]));
						}
						if (valid) {
							append_utf8(out, code);
							at += 4;
							break;
						}
					}
					out += e;
					break;
				}
				default: out += e;
			}
		}
		return out;
	}

	// The end of the regular expression literal at `at`, or not_found when none ends on this line, so the `/` divides.
	size_t regex_end(size_t at) const {
		bool in_class = false;
		for (++at; at < n; ++at) {
			char c = s[at];
			if (is_line_end(c)) return not_found;
			if (c == '\\') {
				++at;
				continue;
			}
			if (in_class) {
				if (c == ']') in_class = false;
			} else if (c == '[') {
				in_class = true;
			} else if (c == '/') {
				return identifier_end(at + 1);
			}
		}
		return not_found;
	}

	// Template characters from `at` (after a backtick or a substitution's closing brace) to the closing backtick, or to
	// a substitution's `${`, whose depth goes on `templates` until its `}`.
	size_t template_end(size_t at, std::vector<int>& templates, int depth, bool& substitution) const {
		substitution = false;
		while (at < n) {
			char c = s[at];
			if (c == '\\') {
				at += 2;
				continue;
			}
			if (c == '`') return at + 1;
			if (c == '$' && at + 1 < n && s[at + 1] == '{') {
				templates.push_back(depth);
				substitution = true;
				return at + 2;
			}
			++at;
		}
		return n;
	}

	void add_literal(size_t at, bool type_only) {
		bool terminated = false;
		size_t end = string_end(at, terminated);
		if (!terminated) return;
		for (const ScannedImport& earlier : found)
			if (earlier.literal_begin == at) return;
		found.push_back(ScannedImport{decoded(at + 1, end - 1), at, end, type_only});
	}

	// The bindings of an import or export, then `from` and the specifier. Anything else ends it without a request:
	// `export { a };`, TypeScript's `import x = require(…)`.
	void bindings_then_from(size_t at, bool type_only) {
		bool grouped = false;
		for (int tokens = 0; tokens < 64; ++tokens) {
			at = skip_trivia(at);
			if (at >= n) return;
			char c = s[at];
			if (c == '{') {
				if (grouped) return;
				int braces = 0;
				while (at < n) {
					at = skip_trivia(at);
					if (at >= n) return;
					if (s[at] == '{') ++braces;
					else if (s[at] == '}') {
						if (--braces == 0) {
							++at;
							break;
						}
					} else if (is_quote(s[at])) {
						bool terminated = false;
						at = string_end(at, terminated);
						continue;
					} else if (s[at] == ';' || s[at] == '(') return;
					++at;
				}
				grouped = true;
				continue;
			}
			if (c == ',' || c == '*') {
				if (grouped) return;
				++at;
				continue;
			}
			if (is_quote(c)) {
				// `export * as "name" from …`
				if (grouped) return;
				bool terminated = false;
				at = string_end(at, terminated);
				continue;
			}
			if (!is_identifier_byte(static_cast<unsigned char>(c)) || is_digit(static_cast<unsigned char>(c))) return;
			size_t end = identifier_end(at);
			if (word_is(at, end, "from")) {
				size_t specifier = skip_trivia(end);
				if (specifier < n && is_quote(s[specifier])) {
					add_literal(specifier, type_only);
					return;
				}
				// `import from from '…'` binds a name `from`.
			}
			if (grouped) return;
			at = end;
		}
	}

	void import_at(size_t at) {
		at = skip_trivia(at);
		if (at >= n) return;
		char c = s[at];
		if (is_quote(c)) {
			add_literal(at, false);
			return;
		}
		if (c == '{' || c == '*') {
			bindings_then_from(at, false);
			return;
		}
		if (!is_identifier_byte(static_cast<unsigned char>(c)) || is_digit(static_cast<unsigned char>(c))) return;
		size_t end = identifier_end(at);
		if (!word_is(at, end, "type")) {
			bindings_then_from(at, false);
			return;
		}
		// `import type …` is type-only, unless `type` is the default binding's name: `import type from '…'` and
		// `import type, { … } from '…'`.
		size_t next = skip_trivia(end);
		if (next >= n) return;
		if (s[next] == ',') {
			bindings_then_from(next, false);
			return;
		}
		if (s[next] == '{' || s[next] == '*') {
			bindings_then_from(next, true);
			return;
		}
		if (!is_identifier_byte(static_cast<unsigned char>(s[next]))) return;
		size_t next_end = identifier_end(next);
		size_t specifier = skip_trivia(next_end);
		if (word_is(next, next_end, "from") && specifier < n && is_quote(s[specifier])) add_literal(specifier, false);
		else bindings_then_from(next, true);
	}

	size_t word_after(size_t at, const char* word) const {
		at = skip_trivia(at);
		size_t end = identifier_end(at);
		return word_is(at, end, word) ? end : not_found;
	}

	size_t character_after(size_t at, char c) const {
		at = skip_trivia(at);
		return at < n && s[at] == c ? at + 1 : not_found;
	}

	// Parses `.meta.resolve('<literal>')` starting immediately after an `import` keyword.
	void reference_at(size_t at) {
		for (const char* word : {"meta", "resolve"}) {
			at = character_after(at, '.');
			if (at == not_found) return;
			at = word_after(at, word);
			if (at == not_found) return;
		}
		at = character_after(at, '(');
		if (at == not_found) return;
		size_t literal = skip_trivia(at);
		if (literal >= n || !is_quote(s[literal])) return;
		bool terminated = false;
		size_t end = string_end(literal, terminated);
		if (!terminated) return;
		size_t after = skip_trivia(end);
		if (after < n && s[after] == ',') after = skip_trivia(after + 1);
		if (after >= n || s[after] != ')') return;
		references.push_back(ScannedImport{decoded(literal + 1, end - 1), literal, end, false});
	}

	void export_at(size_t at) {
		at = skip_trivia(at);
		if (at >= n) return;
		if (s[at] == '{' || s[at] == '*') {
			bindings_then_from(at, false);
			return;
		}
		// `export type { … } from` and `export type * from` are type-only; `export type X = …` names no module.
		size_t end = identifier_end(at);
		if (!word_is(at, end, "type")) return;
		size_t next = skip_trivia(end);
		if (next < n && (s[next] == '{' || s[next] == '*')) bindings_then_from(next, true);
	}

	static bool opens_condition(const char* word, size_t length) {
		static const char* const keywords[] = {"if", "while", "for", "with"};
		for (const char* keyword : keywords)
			if (std::strlen(keyword) == length && std::memcmp(keyword, word, length) == 0) return true;
		return false;
	}

	static bool precedes_expression(const char* word, size_t length) {
		static const char* const keywords[] = {"return", "typeof", "instanceof", "in", "of", "new", "delete", "void", "throw", "case", "do", "else", "yield", "await", "default", "extends"};
		for (const char* keyword : keywords)
			if (std::strlen(keyword) == length && std::memcmp(keyword, word, length) == 0) return true;
		return false;
	}

	void run() {
		size_t at = 0;
		int depth = 0;
		std::vector<int> templates;
		// Whether each open parenthesis follows if, while, for or with: a `/` after its `)` starts a statement.
		std::vector<bool> conditions;
		bool after_condition_keyword = false;
		Previous previous = Previous::start;
		if (n >= 2 && s[0] == '#' && s[1] == '!')
			while (at < n && !is_line_end(s[at])) ++at;
		while (at < n) {
			at = skip_trivia(at);
			if (at >= n) break;
			unsigned char c = static_cast<unsigned char>(s[at]);
			bool opens_condition_paren = after_condition_keyword;
			after_condition_keyword = false;
			if (is_quote(static_cast<char>(c))) {
				bool terminated = false;
				at = string_end(at, terminated);
				previous = Previous::value;
			} else if (c == '`') {
				bool substitution = false;
				at = template_end(at + 1, templates, depth, substitution);
				previous = substitution ? Previous::operation : Previous::value;
			} else if (is_digit(c)) {
				at = identifier_end(at);
				if (at < n && s[at] == '.') at = identifier_end(at + 1);
				previous = Previous::value;
			} else if (is_identifier_byte(c) || c == '#') {
				size_t end = identifier_end(at + 1);
				bool top_level = depth == 0 && templates.empty() && previous != Previous::dot;
				if (previous != Previous::dot && word_is(at, end, "import")) reference_at(end);
				if (top_level && word_is(at, end, "import")) import_at(end);
				else if (top_level && word_is(at, end, "export")) export_at(end);
				previous = precedes_expression(s + at, end - at) ? Previous::operation : Previous::value;
				after_condition_keyword = opens_condition(s + at, end - at);
				at = end;
			} else if (c == '/') {
				size_t end = previous == Previous::value ? not_found : regex_end(at);
				at = end == not_found ? at + 1 : end;
				previous = end == not_found ? Previous::operation : Previous::value;
			} else if (c == '{') {
				++depth;
				++at;
				previous = Previous::operation;
			} else if (c == '}') {
				if (!templates.empty() && templates.back() == depth) {
					templates.pop_back();
					bool substitution = false;
					at = template_end(at + 1, templates, depth, substitution);
					previous = substitution ? Previous::operation : Previous::value;
				} else {
					// A block's end, far more often than an object literal's: a `/` after it starts a regular expression.
					if (depth > 0) --depth;
					++at;
					previous = Previous::start;
				}
			} else if (c == '(') {
				conditions.push_back(opens_condition_paren);
				++at;
				previous = Previous::operation;
			} else if (c == ')') {
				bool condition = !conditions.empty() && conditions.back();
				if (!conditions.empty()) conditions.pop_back();
				++at;
				previous = condition ? Previous::start : Previous::value;
			} else if (c == ']') {
				++at;
				previous = Previous::value;
			} else if (c == '.' && at + 2 < n && s[at + 1] == '.' && s[at + 2] == '.') {
				at += 3;
				previous = Previous::operation;
			} else if (c == '.' && at + 1 < n && is_digit(static_cast<unsigned char>(s[at + 1]))) {
				at = identifier_end(at + 1);
				previous = Previous::value;
			} else if (c == '.' || (c == '?' && at + 1 < n && s[at + 1] == '.' && !(at + 2 < n && is_digit(static_cast<unsigned char>(s[at + 2]))))) {
				at += c == '.' ? 1 : 2;
				previous = Previous::dot;
			} else {
				++at;
				previous = Previous::operation;
			}
		}
	}
};

}

std::vector<ScannedImport> scan_static_imports(std::string_view text) {
	Scanner scanner{text.data(), text.size(), {}, {}};
	scanner.run();
	return std::move(scanner.found);
}

std::vector<ScannedImport> scan_module_references(std::string_view text) {
	Scanner scanner{text.data(), text.size(), {}, {}};
	scanner.run();
	return std::move(scanner.references);
}

}
