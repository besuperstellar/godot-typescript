// import "./line-comment.ts";
/* import "./block-comment.ts"; */
/**
 * export * from "./jsdoc.ts";
 */
const s1 = 'import "./in-single-string.ts"';
const s2 = "export * from './in-double-string.ts'";
const t1 = `import "./in-template.ts"`;
const t2 = `${`import "./nested-template.ts"`} and ${ { a: `import "./deep.ts"` }.a }`;
const t3 = `multi
import "./template-line-start.ts"
line`;
const r1 = /import "\.\/regex.ts"/;
const r2 = /[/]import '.\/class.ts'/g;
const r3 = s1.replace(/'/g, "x"); import "./after-regex-quote.ts";
const d1 = (4) / 2; import "./after-division.ts";
const d2 = [1][0] / 2 / 1; import "./after-division2.ts";
const lazy = import("./dynamic.ts");
const meta = import.meta.url;
const o = { import: 1, export: 2 };
o.import; o?.import;
class C { import() { return 1; } export() { return 2; } }
function f() { return /"/.test("x"); } import "./after-function-regex.ts";
declare module "ambient" {
	import x from "./inside-declare-module.ts";
	export * from "./inside-declare-module2.ts";
}
declare namespace N { export const q: 1; }
type Lazy = typeof import("./type-import.ts");
type Q = import("./type-import2.ts").X;
if (true) { const re = /}/; } import "./after-brace-regex.ts";
const tt = `${"}"}`; import "./after-template-brace-string.ts";
const div = a / b / c; import "./after-two-divisions.ts";
const html = "<!-- import './x.ts' -->";
let x = 1
/re/g.test("re") && x; import "./after-statement-start-regex.ts";
