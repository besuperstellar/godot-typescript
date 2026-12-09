const a = 1, b = 2, g = 3;
// a } that ends a block, then a regular expression holding a quote
function f() {}
/'/.test("'"); import "./after-block-then-regex-with-quote.ts";
// a ) before a regex
if (a) /`/.test("x"); import "./after-paren-regex-with-backtick.ts";
const v = a < b ? a : b; import "./after-ternary.ts";
const w = <T,>(x: T) => x; import "./after-generic-arrow.ts";
