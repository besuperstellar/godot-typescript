// The `godot` module outside V8: the page's typescript/godot.js (the generated page/godot.gen.js). It builds the
// namespace G from the page's natives (src/page/js/page.js, pageNatives), calls the layer's own text (layerScript)
// with it, and exports every name of G that does not start with `$`, the rule Runtime::godot_module_local applies
// natively.
import type { BindingPlan } from './binding-plan.ts'
import { STRUCT_FIELDS, VARIANT_TYPE_NAMES, variantTypeIndex } from './codecs.ts'
import type { PageSignature, PageSignatures } from './page-signatures.ts'

// The names the layer leaves on G, found by running it with stand-in natives: the module's exports must be listed
// when it is written.
export function godotModuleExports(plan: BindingPlan, layer: string): string[] {
  const singletonNames = new Set(plan.singletons.map(([name]) => name))
  const G: Record<string, unknown> = {}
  const classes: Record<string, unknown> = {}
  for (const binding of plan.classes) {
    const constructor = function () {}
    classes[binding.apiClass.name] = constructor
    if (!singletonNames.has(binding.apiClass.name)) G[binding.apiClass.name] = constructor
    if (binding.apiClass.name === 'Object') G.GodotObject = constructor
  }
  for (const name of singletonNames) G[name] = {}
  G.classes = classes
  for (const bound of plan.utilities) G[`$${bound.utility.name}`] = () => undefined
  for (const name of ['$value_method', '$value_static', '$default_resource', '$module_manifest']) G[name] = () => undefined
  const browserConsole = globalThis.console
  try {
    ;(0, eval)(layer)(G, new Float64Array(16), {})
  } finally {
    globalThis.console = browserConsole
  }
  return Object.keys(G).filter(name => !name.startsWith('$'))
}

// One factory per call shape with a typed export: it makes a method's `$name` function from the method's state
// (its bind, looked up on first call, and whether it owns a returned reference) and the page's helpers H
// (src/page/js/page.js typedHelpers), as a one-line call of the shape's typed export, H.T[shape].
function typedFactory(position: number, row: PageSignature): string {
  const parameters: string[] = []
  const names: string[] = []
  const writes: string[] = []
  const passed: string[] = []
  let flat = 0
  let usesAreas = false
  for (const code of row.codes) {
    const a = `a${flat}`
    switch (code[0]) {
      case 'b': passed.push(`${a} ? 1 : 0`); break
      case 'i': passed.push(`H.i(${a})`); break
      case 'I': passed.push(`H.I(${a})`); break
      case 'f': passed.push(`+${a}`); break
      case 'r': passed.push(`H.r(${a})`); break
      case 'n':
        names.push(`const n${flat} = H.n(${a});`)
        passed.push(`n${flat}`)
        break
      case 's':
      case 'p':
        usesAreas = true
        writes.push(`const t${flat} = H.t(${a}), l${flat} = H.l;`)
        passed.push(`t${flat}`, `l${flat}`)
        break
      case 'o': passed.push(code.length > 1 ? `H.o(${a}, ${code.slice(1)})` : `H.o(${a}, -1)`); break
      case 'S': {
        const count = (STRUCT_FIELDS as Record<string, readonly unknown[]>)[VARIANT_TYPE_NAMES[Number(code.slice(1))]!]!.length
        for (let field = 0; field < count; field++) {
          parameters.push(`a${flat + field}`)
          passed.push(`+a${flat + field}`)
        }
        flat += count
        continue
      }
      default:
        usesAreas = true
        writes.push(`H.v(${JSON.stringify(code)}, ${a});`)
    }
    parameters.push(a)
    flat += 1
  }
  const call = `H.T[${position}](s.bind, h, s.owns${passed.map(value => `, ${value}`).join('')})`
  const returned =
    row.returned === '' ? `${call};` :
    row.returned === 'b' ? `return ${call} !== 0;` :
    row.returned === 'i' || row.returned === 'f' || row.returned === 'I' ? `return ${call};` :
    row.returned[0] === 'o' ? `return H.w(${call});` :
    `${call}; return H.d(${JSON.stringify(row.returned)});`
  const body = [`const h = H.h(this, s);`, ...names, ...(usesAreas ? ['H.begin();'] : []), ...writes, returned]
  return `(s, H) => function (${parameters.join(', ')}) { ${body.join(' ')} }`
}

export function godotModuleSource(plan: BindingPlan, signatures: PageSignatures, layer: string, layerHash: string, generatorHash: string): string {
  const classRows = plan.classes.map(
    (binding, index) =>
      `[${JSON.stringify(binding.apiClass.name)},${binding.parentIndex},${binding.isRefCounted ? 1 : 0},${binding.apiClass.is_instantiable ? 1 : 0},[${signatures.classMethods[index]!.join(',')}],${binding.isEditorOnly ? 1 : 0}]`,
  )
  const signatureRows = signatures.rows.map(row => JSON.stringify([row.returned, row.codes, row.typed ? 1 : 0]))
  const singletonRows = plan.singletons.map(([name, className]) => `[${JSON.stringify(name)},${plan.classPositions.get(className) ?? -1}]`)
  const structRows = Object.entries(STRUCT_FIELDS).map(
    ([name, fields]) => `[${variantTypeIndex(name)},${JSON.stringify(name)},${JSON.stringify(fields.map(([, jsField]) => jsField))}]`,
  )
  const exportNames = godotModuleExports(plan, layer)
  const lines = [
    '// Generated by generator/emit-godot-module.ts: the `godot` module on the page.',
    "import { pageNatives } from './page.js';",
    '',
    `export const generatorHash = ${JSON.stringify(generatorHash)};`,
    `export const layerHash = ${JSON.stringify(layerHash)};`,
    `const SIGNATURES = [${signatureRows.join(',\n')}];`,
    `const FACTORIES = [${signatures.rows.map((row, position) => (row.typed ? typedFactory(position, row) : 'null')).join(',\n')}];`,
    `const CLASSES = [${classRows.join(',\n')}];`,
    `const UTILITIES = [${signatures.utilities.join(',\n')}];`,
    `const SINGLETONS = [${singletonRows.join(',')}];`,
    `const STRUCTS = [${structRows.join(',')}];`,
    'const natives = pageNatives({ signatures: SIGNATURES, factories: FACTORIES, classes: CLASSES, utilities: UTILITIES, singletons: SINGLETONS, structs: STRUCTS, generatorHash });',
    '// The layer replaces globalThis.console with one that prints through Godot; on the page scripts keep the',
    "// browser's, where Godot's web build already prints.",
    'const browserConsole = globalThis.console;',
    `const layer = ${layer};`,
    'layer(natives.G, natives.scratch, natives.installers);',
    'globalThis.console = browserConsole;',
    'natives.afterLayer();',
    'const G = natives.G;',
    // Through locals: an export name may be a reserved word (the utility `typeof`), which only `export { … as … }`
    // allows.
    ...exportNames.map((name, position) => `const e${position} = G[${JSON.stringify(name)}];`),
    `export { ${exportNames.map((name, position) => `e${position} as ${name}`).join(', ')} };`,
    '',
  ]
  return lines.join('\n')
}
