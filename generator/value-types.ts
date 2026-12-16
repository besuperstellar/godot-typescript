import type {
  ExtensionApi,
  ExtensionApiArgument,
  ExtensionApiBuiltinClass,
  ExtensionApiBuiltinMethod,
} from '@besuperstellar/stellar-build/godot-api'
import type { ApiIndex } from './api.ts'
import {
  isStructName,
  jsDefault,
  jsName,
  jsonString,
  tsTypeFromValue,
  variantTypeIndex,
} from './codecs.ts'

export interface ValueTypeMethod {
  readonly className: string
  readonly method: ExtensionApiBuiltinMethod
  readonly isStatic: boolean
  readonly parameters: readonly {
    readonly jsName: string
    readonly argument: ExtensionApiArgument
    readonly defaultSource: string | undefined
  }[]
}

export interface ValueTypeConstant {
  readonly className: string
  readonly name: string
  readonly source: string
}

export interface ValueTypePlan {
  readonly engineMethods: readonly ValueTypeMethod[]
  readonly constants: readonly ValueTypeConstant[]
  readonly declarations: string
}

const JS_CLASS = /class (\w+) \{\n([\s\S]*?)\n\};/g
const JS_MEMBER = /^\t(static )?(?:get )?(\w+)\(/gm
const JS_CONSTANT = /^(\w+)\.(\w+) = /gm
const DECLARED_CLASS = /export class (\w+) \{\n([\s\S]*?)\n\}/g
const DECLARED_MEMBER = /^\t(static )?(?:readonly )?(?:get )?(\w+)[(:?<]/gm
const DECLARED_FIELD = /readonly (\w+): (\w+);/g

function memberKey(isStatic: boolean, name: string): string {
  return isStatic ? `static ${name}` : name
}

function membersByClass(
  source: string,
  classPattern: RegExp,
  memberPattern: RegExp,
): Map<string, Set<string>> {
  const members = new Map<string, Set<string>>()
  for (const [, className = '', body = ''] of source.matchAll(classPattern)) {
    const names = new Set<string>()
    for (const [, isStatic, name = ''] of body.matchAll(memberPattern))
      names.add(memberKey(isStatic !== undefined, name))
    members.set(className, names)
  }
  return members
}

function jsMembers(valuesSource: string): Map<string, Set<string>> {
  const members = membersByClass(valuesSource, JS_CLASS, JS_MEMBER)
  for (const [, className = '', name = ''] of valuesSource.matchAll(JS_CONSTANT))
    members.get(className)?.add(memberKey(true, name))
  return members
}

function valueClasses(api: ExtensionApi): ExtensionApiBuiltinClass[] {
  return (api.builtin_classes ?? []).filter(builtin => isStructName(builtin.name))
}

function methodParameters(
  method: ExtensionApiBuiltinMethod,
  index: ApiIndex,
): ValueTypeMethod['parameters'] {
  const argumentList = method.arguments ?? []
  const defaults = argumentList.map(argument =>
    jsDefault(argument, { methodName: method.name }, index),
  )
  let optionalFrom = argumentList.length
  for (let position = argumentList.length - 1; position >= 0; position--) {
    if (defaults[position] === undefined) break
    optionalFrom = position
  }
  return argumentList.map((argument, position) => ({
    jsName: jsName(argument.name),
    argument,
    defaultSource: position >= optionalFrom ? defaults[position] : undefined,
  }))
}

function isTyped(method: ExtensionApiBuiltinMethod, index: ApiIndex): boolean {
  const types = [
    ...(method.arguments ?? []).map(argument => argument.type),
    ...(method.return_type ? [method.return_type] : []),
  ]
  return types.every(
    type => tsTypeFromValue({ type }, { methodName: method.name }, index) !== 'never',
  )
}

function methodDeclaration(method: ValueTypeMethod, index: ApiIndex): string {
  const place = { methodName: method.method.name }
  const parameters = method.parameters.map(
    parameter =>
      `${parameter.jsName}${parameter.defaultSource !== undefined ? '?' : ''}: ${tsTypeFromValue({ type: parameter.argument.type }, place, index)}`,
  )
  const returned = method.method.return_type
    ? tsTypeFromValue({ type: method.method.return_type }, place, index)
    : 'void'
  return `\t${method.isStatic ? 'static ' : ''}${method.method.name}(${parameters.join(', ')}): ${returned};`
}

// A value type's fields as an object type, from its non-static `readonly name: Type;` lines: a field holding another
// value type becomes that type's own fields. edit()'s block parameter reads it through the class's [FIELDS] member.
function fieldsType(body: string, bodies: ReadonlyMap<string, string>): string {
  const fields = body
    .split('\n')
    .filter(line => line.startsWith('\treadonly '))
    .flatMap(line => Array.from(line.matchAll(DECLARED_FIELD), ([, name = '', type = '']) => {
      const nested = bodies.get(type)
      return `${name}: ${nested === undefined ? type : fieldsType(nested, bodies)}`
    }))
  return `{ ${fields.join('; ')} }`
}

function spliceDeclarations(
  declarations: string,
  additions: ReadonlyMap<string, readonly string[]>,
): string {
  return declarations.replace(DECLARED_CLASS, (block: string, className: string, body: string) => {
    const lines = additions.get(className) ?? []
    return lines.length === 0
      ? block
      : `export class ${className} {\n${body}\n${lines.join('\n')}\n}`
  })
}

export function valueTypePlan(
  api: ExtensionApi,
  index: ApiIndex,
  valuesSource: string,
  valuesDeclarations: string,
): ValueTypePlan {
  const implemented = jsMembers(valuesSource)
  const declared = membersByClass(valuesDeclarations, DECLARED_CLASS, DECLARED_MEMBER)
  const bodies = new Map(
    Array.from(valuesDeclarations.matchAll(DECLARED_CLASS), ([, className = '', body = '']) => [className, body]),
  )
  const engineMethods: ValueTypeMethod[] = []
  const constants: ValueTypeConstant[] = []
  const additions = new Map<string, string[]>()
  for (const builtin of valueClasses(api)) {
    const inJs = implemented.get(builtin.name) ?? new Set<string>()
    const inDeclarations = declared.get(builtin.name) ?? new Set<string>()
    const lines: string[] = []
    for (const constant of builtin.constants ?? []) {
      const key = memberKey(true, constant.name)
      const source = jsDefault(
        { name: constant.name, type: builtin.name, default_value: constant.value },
        { methodName: constant.name },
        index,
      )
      if (source === undefined) continue
      if (!inJs.has(key)) constants.push({ className: builtin.name, name: constant.name, source })
      if (!inDeclarations.has(key))
        lines.push(`\tstatic readonly ${constant.name}: ${builtin.name};`)
    }
    for (const method of builtin.methods ?? []) {
      if (method.is_vararg || !isTyped(method, index)) continue
      const isStatic = method.is_static ?? false
      const key = memberKey(isStatic, method.name)
      const bound: ValueTypeMethod = {
        className: builtin.name,
        method,
        isStatic,
        parameters: methodParameters(method, index),
      }
      if (!inJs.has(key)) engineMethods.push(bound)
      if (!inDeclarations.has(key)) lines.push(methodDeclaration(bound, index))
    }
    const body = bodies.get(builtin.name)
    if (inDeclarations.has('with') && body !== undefined)
      lines.push(`\treadonly [FIELDS]: ${fieldsType(body, bodies)};`)
    additions.set(builtin.name, lines)
  }
  return {
    engineMethods,
    constants,
    declarations: spliceDeclarations(valuesDeclarations, additions),
  }
}

export function valueTypeInstallers(plan: ValueTypePlan): string[] {
  const methods = plan.engineMethods.map(bound => {
    const name = bound.method.name
    const parameters = bound.parameters.map(parameter =>
      parameter.defaultSource === undefined
        ? parameter.jsName
        : `${parameter.jsName} = ${parameter.defaultSource}`,
    )
    const passed = bound.parameters.map(parameter => `, ${parameter.jsName}`).join('')
    const call = bound.isStatic
      ? `VS(${variantTypeIndex(bound.className)}, ${jsonString(name)}${passed})`
      : `VM(this, ${jsonString(name)}${passed})`
    const target = bound.isStatic ? `V.${bound.className}` : `V.${bound.className}.prototype`
    return `M(${target}, ${jsonString(name)}, function (${parameters.join(', ')}) { return ${call}; });`
  })
  const constants = plan.constants.map(
    constant => `V.${constant.className}.${constant.name} = ${constant.source};`,
  )
  return [
    'const M = (P, name, value) => Object.defineProperty(P, name, { value, writable: true, configurable: true });',
    ...methods,
    ...constants,
  ]
}
