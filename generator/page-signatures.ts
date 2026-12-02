// The page's call shapes, shared by its two generated halves: godot.gen.js numbers them (SIGNATURES), and
// classes.gen.cpp has one typed export per shape a method without varargs uses (emit-page.ts pageExportsSource).
import type { BindingPlan, BoundMethod, BoundUtility } from './binding-plan.ts'
import { type Codec, variantTypeIndex } from './codecs.ts'
import { codecVariantType } from './emit-page.ts'

// How a value crosses on the page, as page.js reads it: b bool, i int (a number), I an exact integer (a bigint),
// f float, s String, n StringName, p NodePath, o<class index> an object of that class or null (o alone: a result), v
// Variant (also Array and Dictionary) with its Variant.Type after it (-1: a Variant itself), c Callable, r RID,
// S<type> a struct (its fields flattened in the call, in S for a result), P<type> a packed array.
export function codecCode(codec: Codec, objectClass = -1): string {
  switch (codec.kind) {
    case 'bool':
      return 'b'
    case 'int':
      return 'i'
    case 'exactInteger':
      return 'I'
    case 'float':
      return 'f'
    case 'string':
      return 's'
    case 'stringName':
      return 'n'
    case 'nodePath':
      return 'p'
    case 'object':
      return objectClass < 0 ? 'o' : `o${objectClass}`
    case 'callable':
      return 'c'
    case 'rid':
      return 'r'
    case 'struct':
      return `S${variantTypeIndex(codec.struct)}`
    case 'packed':
      return `P${variantTypeIndex(codec.packed)}`
    case 'typedArray':
    case 'objectTypedArray':
    case 'array':
    case 'dictionary':
    case 'variant':
      return `v${codecVariantType(codec)}`
  }
}

export interface PageSignature {
  readonly returned: string // '' for none
  readonly codes: readonly string[]
  readonly typed: boolean // a method without varargs uses it: it has a typed export
}

export interface PageSignatures {
  readonly rows: PageSignature[]
  readonly classMethods: string[][] // per class, its methods as godot.gen.js rows
  readonly utilities: string[]
}

export const STATIC = 1
export const VARARG = 2
export const RETURNS_REFERENCE = 4
// The page sets up the placeholders reachable from the result, as the native hand-written marshaller does.
export const WALKS_RESULT = 8

export function pageSignatures(plan: BindingPlan, walkedResults: readonly (readonly [string, string])[] = []): PageSignatures {
  const walked = new Set(walkedResults.map(([className, methodName]) => `${className}.${methodName}`))
  const rows: PageSignature[] = []
  const positions = new Map<string, number>()
  const signatureOf = (returned: Codec | undefined, codecs: readonly Codec[], typed: boolean, objectClasses: readonly number[] = []): number => {
    let objectAt = 0
    const codes = codecs.map(codec => codecCode(codec, codec.kind === 'object' ? (objectClasses[objectAt++] ?? -1) : -1))
    const key = JSON.stringify([returned === undefined ? '' : codecCode(returned), codes])
    let position = positions.get(key)
    if (position === undefined) {
      position = rows.length
      rows.push({ returned: returned === undefined ? '' : codecCode(returned), codes, typed })
      positions.set(key, position)
    } else if (typed && !rows[position]!.typed) {
      rows[position] = { ...rows[position]!, typed: true }
    }
    return position
  }
  const methodRow = (bound: BoundMethod): string => {
    const flags = (bound.isStatic ? STATIC : 0) | (bound.isVararg ? VARARG : 0) | (bound.returnsReference ? RETURNS_REFERENCE : 0) |
      (walked.has(`${bound.className}.${bound.method.name}`) ? WALKS_RESULT : 0)
    const objectClasses = bound.objectClasses.map(className => plan.classPositions.get(className) ?? -1)
    const signature = signatureOf(bound.returned, bound.parameters.map(parameter => parameter.codec), !bound.isVararg, objectClasses)
    return `[${JSON.stringify(bound.method.name)},${bound.method.hash},${signature},${flags}]`
  }
  const utilityRow = (bound: BoundUtility, position: number): string => {
    const signature = signatureOf(bound.returned, bound.parameters.map(parameter => parameter.codec), false)
    return `[${JSON.stringify(bound.utility.name)},${position},${signature},${bound.utility.is_vararg ? VARARG : 0}]`
  }
  const classMethods = plan.classes.map(binding => binding.methods.map(methodRow))
  const utilities = plan.utilities.map(utilityRow)
  return { rows, classMethods, utilities }
}
