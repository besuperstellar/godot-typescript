#!/usr/bin/env node
import "./side-effect.ts";
import './single.ts'
import def from "./default.ts";
import * as ns from "./namespace.ts";
import def2, { a, b as c } from "./mixed.ts";
import def3, * as ns3 from "./mixed-ns.ts";
import { "string name" as sn } from "./string-name.ts";
import {
	multi,
	line,
} from
	"./multi-line.ts";
import /* comment */ { x } /* comment */ from /* comment */ "./comments-between.ts";
import json from "./data.json" with { type: "json" };
import from from "./from-binding.ts";
import type from "./type-binding.ts";
import type2, { t2 } from "./default-and-named.ts";
import { type OnlyType } from "./named-type-only.ts";
import { type T1, value } from "./named-mixed.ts";
import type { T } from "./type-only.ts";
import type * as TN from "./type-only-ns.ts";
import type TD from "./type-only-default.ts";
export * from "./reexport-all.ts";
export * as all from "./reexport-ns.ts";
export * as "str" from "./reexport-ns-string.ts";
export { r1, r2 as r3 } from "./reexport-named.ts";
export { default as d } from "./reexport-default.ts";
export { type RT } from "./reexport-named-type.ts";
export type { ET } from "./export-type-only.ts";
export type * from "./export-type-star.ts";
export { a as aa };
export const exported = 1;
export default class K {}
import "./same.ts";
import "./same.ts";
import "./escaped\u002ets";
