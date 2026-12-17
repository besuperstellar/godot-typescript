import { createHash } from 'node:crypto'
import type { ExtensionApiEnum } from '@besuperstellar/stellar-build/godot-api'
import type {
  BindingPlan,
  BoundMethod,
  BoundParameter,
  BoundProperty,
  BoundUtility,
  ClassBinding,
} from './binding-plan.ts'
import {
  type Codec,
  jsName,
  jsonString,
  PACKED_JS_TYPES,
  STRUCT_FIELDS,
  structFields,
  VARIANT_TYPE_NAMES,
  variantTypeConstant,
  variantTypeIndex,
} from './codecs.ts'
import { type ValueTypePlan, valueTypeInstallers } from './value-types.ts'

export interface LayerScripts {
  readonly valueTypesSource: string
  readonly valueTypesDeclarations: string
  // src/js/edit.js: edit(), over the value classes in V.
  readonly editSource: string
  readonly consoleSource: string
  readonly signalsSource: string
  readonly runtimeSource: string
  // src/js/declarations.js: a script's declarations entry, as the compile and the declarations file hold it.
  readonly declarationEntrySource: string
  // src/js/modules.js: evaluate_ahead, over the module manifest, and add_pack_modules.
  readonly modulesSource: string
  // src/js/workers.js: Worker, over each engine's natives.
  readonly workersSource: string
  readonly scriptSource: string
  readonly scriptDeclarations: string
}

function flattenedArguments(parameters: readonly BoundParameter[]): string[] {
  return parameters.flatMap(parameter =>
    parameter.codec.kind === 'struct'
      ? structFields(parameter.codec).map(([, jsField]) => `${parameter.jsName}.${jsField}`)
      : [parameter.jsName],
  )
}

function scratchReads(returned: Codec & { kind: 'struct' }): string {
  return STRUCT_FIELDS[returned.struct].map((_field, position) => `S[${position}]`).join(', ')
}

function nullReturnMessage(bound: BoundMethod): string {
  const name = bound.method.name
  const owner = bound.isStatic ? jsonString(bound.className) : 'this.$get_class()'
  switch (bound.nullReturn) {
    case 'outsideTree':
      return `${owner} + ${jsonString(`.${name}(): the node is not in a scene tree`)}`
    case 'missingNode':
      return `${owner} + ${jsonString(`.${name}(`)} + JSON.stringify(String(${bound.parameters[0]?.jsName ?? '""'})) + "): node not found"`
    default:
      return `${owner} + ${jsonString(`.${name}() returned null: Godot's error above says why`)}`
  }
}

function methodInstaller(bound: BoundMethod): string {
  const name = bound.method.name
  const target = bound.isStatic ? 'C' : 'P'
  if (!bound.needsShim)
    return `${target}[${jsonString(name)}] = ${target}[${jsonString(`$${name}`)}];`
  const parameters = bound.parameters.map(parameter =>
    parameter.isOptional && parameter.defaultSource !== undefined
      ? `${parameter.jsName} = ${parameter.defaultSource}`
      : parameter.jsName,
  )
  if (bound.checksNodeClass) parameters.push('type')
  const call = `${bound.isStatic ? 'C' : 'this'}.$${name}(${flattenedArguments(bound.parameters).join(', ')})`
  const checkedClass = (node: string): string =>
    `NC(this, ${jsonString(name)}, ${bound.parameters[0]?.jsName ?? '""'}, ${node}, type)`
  const returned = bound.returned
  const functionBody =
    bound.checksNodeClass
      ? bound.nullReturn !== 'nullable'
        ? `const r = ${call}; if (r === null) throw new Error(${nullReturnMessage(bound)}); return ${checkedClass('r')};`
        : `return ${checkedClass(call)};`
      : bound.nullReturn !== 'nullable'
      ? `const r = ${call}; if (r === null) throw new Error(${nullReturnMessage(bound)}); return r;`
      : returned?.kind === 'struct'
        ? `${call}; return new V.${returned.struct}(${scratchReads(returned)});`
        : returned !== undefined
          ? `return ${call};`
          : `${call};`
  return `${target}[${jsonString(name)}] = function (${parameters.join(', ')}) { ${functionBody} };`
}

function propertyInstaller(property: BoundProperty): string {
  const name = jsonString(property.name)
  const indexArgument = property.index === undefined ? '' : `${property.index}`
  const getCode =
    property.getter.kind === 'engine'
      ? `function () { return this.$get(${name}); }`
      : `function () { return this.${property.getter.method}(${indexArgument}); }`
  const setCode =
    property.setter === undefined
      ? 'undefined'
      : property.setter.kind === 'engine'
        ? `function (v) { this.$set(${name}, v); }`
        : `function (v) { this.${property.setter.method}(${property.index === undefined ? '' : `${indexArgument}, `}v); }`
  return `D(P, ${name}, ${getCode}, ${setCode});`
}

function enumObject(apiEnum: ExtensionApiEnum): string {
  return `Object.freeze({${apiEnum.values.map(value => `${value.name}: ${value.value}`).join(', ')}})`
}

function classInstaller(binding: ClassBinding): string {
  const apiClass = binding.apiClass
  const body = [
    ...binding.methods.map(methodInstaller),
    ...binding.properties.map(propertyInstaller),
    ...binding.signals.map(signal => `SP(P, ${jsonString(signal.name)});`),
    ...(apiClass.constants ?? []).map(constant => `C.${constant.name} = ${constant.value};`),
    ...(apiClass.enums ?? []).flatMap(apiEnum => [
      `C.${apiEnum.name} = ${enumObject(apiEnum)};`,
      ...apiEnum.values.map(value => `C.${value.name} = ${value.value};`),
    ]),
  ]
  return `I[${jsonString(apiClass.name)}] = function (P, C) {\n${body.join('\n')}\n};`
}

function utilityInstaller(bound: BoundUtility): string[] {
  const name = bound.utility.name
  const lines: string[] = []
  if (bound.needsShim) {
    const parameters = bound.parameters.map(parameter => parameter.jsName).join(', ')
    const call = `G.$${name}(${flattenedArguments(bound.parameters).join(', ')})`
    const returned = bound.returned
    lines.push(
      returned?.kind === 'struct'
        ? `G.${name} = function (${parameters}) { ${call}; return new V.${returned.struct}(${scratchReads(returned)}); };`
        : `G.${name} = function (${parameters}) { return ${call}; };`,
    )
  } else {
    lines.push(`G[${jsonString(name)}] = G[${jsonString(`$${name}`)}];`)
  }
  if (jsName(name) !== name) lines.push(`G[${jsonString(jsName(name))}] = G[${jsonString(name)}];`)
  return lines
}

function globalInstallers(plan: BindingPlan): string[] {
  const enums = plan.api.global_enums
    .filter(apiEnum => !apiEnum.name.includes('.'))
    .flatMap(apiEnum => [
      `G.${apiEnum.name} = ${enumObject(apiEnum)};`,
      ...apiEnum.values.map(value => `G.${value.name} = ${value.value};`),
    ])
  const constants = (plan.api.global_constants ?? []).map(
    constant => `G.${constant.name} = ${constant.value};`,
  )
  return [...enums, ...constants]
}

// Variant.Type's values, and the type of each value class and typed array, for src/js/script.js.
function variantTypeConstants(valueTypeNames: readonly string[]): string[] {
  const typedArrays = Object.entries(PACKED_JS_TYPES).filter(([, jsType]) => !jsType.endsWith('[]'))
  const valueTypes = [
    ...valueTypeNames.map(name => `[V.${name}, ${variantTypeIndex(name)}]`),
    ...typedArrays.map(([packed, jsType]) => `[${jsType}, ${variantTypeIndex(packed)}]`),
  ]
  return [
    `const VARIANT_TYPE = Object.freeze({ ${VARIANT_TYPE_NAMES.map((name, index) => `${variantTypeConstant(name)}: ${index}`).join(', ')} });`,
    `const VALUE_TYPE_OF = new Map([${valueTypes.join(', ')}]);`,
  ]
}

// The layer's JavaScript, `(function (G, S, I) { … })`: the same text on every engine. G is the namespace the
// engine's natives fill (generator/layer-natives.ts), S the struct results' scratch, I the class installers.
export function layerScript(
  plan: BindingPlan,
  scripts: LayerScripts,
  valueTypes: ValueTypePlan,
): string {
  const valueTypeNames = [...new Set([...Object.keys(STRUCT_FIELDS), 'RID'])].sort()
  return [
    '(function (G, S, I) {',
    'const D = (P, name, get, set) => Object.defineProperty(P, name, { get, set, configurable: true });',
    'const VM = G.$value_method, VS = G.$value_static;',
    'const SP = (P, name) => D(P, name, function () { return new Signal(this, name); });',
    'const NC = (self, method, path, node, type) => { if (type === undefined || node === null || node instanceof type) return node; throw new TypeError(`${self.$get_class()}.${method}(${JSON.stringify(String(path))}): expected ${type.name}, found ${node.constructor.name}`); };',
    scripts.valueTypesSource,
    `const V = { ${valueTypeNames.join(', ')} };`,
    ...variantTypeConstants(valueTypeNames),
    ...valueTypeInstallers(valueTypes),
    scripts.editSource,
    ...plan.classes.map(classInstaller),
    ...plan.utilities.flatMap(utilityInstaller),
    ...globalInstallers(plan),
    // runtime.js declares the stand-ins' messages the console reads.
    scripts.runtimeSource,
    scripts.consoleSource,
    scripts.signalsSource,
    scripts.declarationEntrySource,
    scripts.scriptSource,
    scripts.modulesSource,
    scripts.workersSource,
    '})',
  ].join('\n')
}

// The layer's hash keys V8's code cache of it (layer_source_hash) and the page's check that godot.js and the side
// module come from one generator run.
export function layerHash(layer: string): string {
  return createHash('sha256').update(layer).digest('hex').slice(0, 16)
}

// layer.gen.cpp, generated: the layer's text for V8 (jsb::layer_source) and its hash.
export function layerSource(layer: string): string {
  return `#include "marshal.h"\n\nconst char* jsb::layer_source = R"JSLAYER(${layer})JSLAYER";\nconst char* jsb::layer_source_hash = "${layerHash(layer)}";\n`
}
