import type {
  ExtensionApi,
  ExtensionApiArgument,
  ExtensionApiClass,
  ExtensionApiMethod,
  ExtensionApiSignal,
  ExtensionApiUtilityFunction,
  ExtensionApiValue,
} from '@besuperstellar/stellar-build/godot-api'
import { type ApiIndex, classChain, isEditorOnly, isRefCounted, methodsInChain } from './api.ts'
import {
  type Codec,
  codecFromValue,
  isJsReserved,
  jsDefault,
  jsName,
  marshallerKey,
  type ValuePlace,
} from './codecs.ts'

export type SignatureKind = 'method' | 'static' | 'utility'

export interface Signature {
  readonly kind: SignatureKind
  readonly returned: Codec | undefined
  readonly arguments: readonly Codec[]
}

export interface BoundParameter {
  readonly argument: ExtensionApiArgument
  readonly place: ValuePlace
  readonly codec: Codec
  readonly jsName: string
  readonly defaultSource: string | undefined
  readonly isOptional: boolean
}

export interface BoundMethod {
  readonly method: ExtensionApiMethod
  readonly className: string
  readonly marshaller: string
  readonly isStatic: boolean
  readonly isVararg: boolean
  readonly objectClasses: readonly string[]
  readonly stringNameArguments: number
  readonly returnsReference: boolean
  readonly returned: Codec | undefined
  readonly returnPlace: ValuePlace
  readonly parameters: readonly BoundParameter[]
  readonly nullReturn: NullReturn
  readonly checksNodeClass: boolean
  readonly needsShim: boolean
}

export type NullReturn = 'nullable' | 'outsideTree' | 'missingNode' | 'error'

export type PropertyAccess =
  | { readonly kind: 'method'; readonly method: string }
  | { readonly kind: 'engine' }

export interface BoundProperty {
  readonly name: string
  readonly getter: PropertyAccess
  readonly setter: PropertyAccess | undefined
  readonly index: number | undefined
  readonly getterReturn: ExtensionApiValue
  readonly getterPlace: ValuePlace
  readonly getterNullReturn: NullReturn
  readonly setterArgument: PropertySetterArgument | undefined
}

export interface PropertySetterArgument {
  readonly value: ExtensionApiValue
  readonly place: ValuePlace
}

export interface ClassBinding {
  readonly apiClass: ExtensionApiClass
  readonly parentIndex: number
  readonly isRefCounted: boolean
  // Every check of whether a class is editor-only reads this: the declarations, the native class table and the page's.
  readonly isEditorOnly: boolean
  readonly methods: readonly BoundMethod[]
  readonly properties: readonly BoundProperty[]
  readonly signals: readonly ExtensionApiSignal[]
  readonly virtualMethods: readonly ExtensionApiMethod[]
}

export interface BoundUtility {
  readonly utility: ExtensionApiUtilityFunction
  readonly marshaller: string
  readonly returned: Codec | undefined
  readonly parameters: readonly BoundParameter[]
  readonly needsShim: boolean
}

export interface SkippedBinding {
  readonly name: string
  readonly reason: string | undefined
}

export interface BindingPlan {
  readonly api: ExtensionApi
  readonly index: ApiIndex
  readonly classes: readonly ClassBinding[]
  readonly classPositions: ReadonlyMap<string, number>
  readonly signatures: readonly Signature[]
  readonly utilities: readonly BoundUtility[]
  readonly skipped: readonly SkippedBinding[]
  readonly hiddenSignals: readonly string[]
  readonly virtualMethodCount: number
  readonly singletons: readonly (readonly [name: string, className: string])[]
}

function argumentPlace(
  owner: string | undefined,
  methodName: string,
  argument: ExtensionApiArgument,
): ValuePlace {
  return owner === undefined
    ? { methodName, argumentName: argument.name }
    : { className: owner, methodName, argumentName: argument.name }
}

function returnPlace(owner: string | undefined, methodName: string): ValuePlace {
  return owner === undefined ? { methodName } : { className: owner, methodName }
}

function skipReasonFromMethod(
  method: ExtensionApiMethod,
  className: string,
  index: ApiIndex,
): string | undefined {
  if (method.is_virtual) return 'virtual'
  for (const argument of method.arguments ?? []) {
    if (
      codecFromValue(argument, argumentPlace(className, method.name, argument), index) === undefined
    ) {
      return `argument type ${argument.type}`
    }
  }
  const returned = method.return_value
  if (
    returned &&
    codecFromValue(returned, returnPlace(className, method.name), index) === undefined
  ) {
    return `return type ${returned.type}`
  }
  return undefined
}

function isVirtualMethodDeclarable(method: ExtensionApiMethod, className: string, index: ApiIndex): boolean {
  const values = [...(method.arguments ?? []), ...(method.return_value ? [method.return_value] : [])]
  return values.every(
    value => codecFromValue(value, returnPlace(className, method.name), index) !== undefined,
  )
}

function isMethodBindable(method: ExtensionApiMethod, className: string, index: ApiIndex): boolean {
  return skipReasonFromMethod(method, className, index) === undefined
}

function requiredCodec(value: ExtensionApiValue, place: ValuePlace, index: ApiIndex): Codec {
  const codec = codecFromValue(value, place, index)
  if (codec === undefined)
    throw new Error(`no codec for ${value.type} in ${place.className}.${place.methodName}`)
  return codec
}

function boundParameters(
  owner: string | undefined,
  methodName: string,
  argumentList: readonly ExtensionApiArgument[],
  index: ApiIndex,
  hasDefaults: boolean,
): BoundParameter[] {
  const places = argumentList.map(argument => argumentPlace(owner, methodName, argument))
  const defaults = argumentList.map((argument, position) =>
    hasDefaults ? jsDefault(argument, places[position] ?? { methodName }, index) : undefined,
  )
  let optionalFrom = argumentList.length
  for (let position = argumentList.length - 1; position >= 0; position--) {
    if (defaults[position] === undefined) break
    optionalFrom = position
  }
  return argumentList.map((argument, position) => {
    const place = places[position] ?? { methodName }
    return {
      argument,
      place,
      codec: requiredCodec(argument, place, index),
      jsName: jsName(argument.name),
      defaultSource: defaults[position],
      isOptional: position >= optionalFrom,
    }
  })
}

class SignatureTable {
  readonly signatures: Signature[] = []
  readonly #positions = new Map<string, number>()

  marshallerFromSignature(signature: Signature): string {
    const key = `${signature.kind}|${signature.returned === undefined ? 'void' : marshallerKey(signature.returned)}|${signature.arguments.map(marshallerKey).join(',')}`
    let position = this.#positions.get(key)
    if (position === undefined) {
      position = this.signatures.length
      this.#positions.set(key, position)
      this.signatures.push(signature)
    }
    return `m${position}`
  }
}

const NULL_ONLY_OUTSIDE_TREE: ReadonlySet<string> = new Set([
  'Node.get_tree',
  'Node.get_viewport',
  'Node.get_window',
  'Node.get_multiplayer',
  'Node3D.get_world_3d',
  'CanvasItem.get_world_2d',
])

const NODE_LOOKUPS_WITH_CLASS: ReadonlySet<string> = new Set(['Node.get_node', 'Node.get_node_or_null'])

function nullReturnOf(method: ExtensionApiMethod, className: string, index: ApiIndex): NullReturn {
  const returned = method.return_value
  if (
    returned === undefined ||
    codecFromValue(returned, returnPlace(className, method.name), index)?.kind !== 'object'
  )
    return 'nullable'
  const qualified = `${className}.${method.name}`
  if (NULL_ONLY_OUTSIDE_TREE.has(qualified)) return 'outsideTree'
  if (qualified === 'Node.get_node') return 'missingNode'
  return returned.meta === 'required' ? 'error' : 'nullable'
}

function bindMethod(
  method: ExtensionApiMethod,
  className: string,
  index: ApiIndex,
  signatures: SignatureTable,
): BoundMethod {
  const isVararg = method.is_vararg ?? false
  const isStatic = method.is_static ?? false
  const parameters = boundParameters(className, method.name, method.arguments ?? [], index, true)
  const place = returnPlace(className, method.name)
  const returned = method.return_value
    ? requiredCodec(method.return_value, place, index)
    : undefined
  const marshaller = isVararg
    ? isStatic
      ? 'vararg_static'
      : 'vararg_method'
    : signatures.marshallerFromSignature({
        kind: isStatic ? 'static' : 'method',
        returned,
        arguments: parameters.map(parameter => parameter.codec),
      })
  const nullReturn = nullReturnOf(method, className, index)
  const checksNodeClass = NODE_LOOKUPS_WITH_CLASS.has(`${className}.${method.name}`)
  const needsShim =
    !isVararg &&
    (nullReturn !== 'nullable' ||
      checksNodeClass ||
      parameters.some(
        parameter => parameter.codec.kind === 'struct' || parameter.defaultSource !== undefined,
      ) ||
      returned?.kind === 'struct')
  return {
    method,
    className,
    marshaller,
    isStatic,
    isVararg,
    objectClasses: parameters
      .filter(parameter => parameter.codec.kind === 'object')
      .map(parameter => parameter.argument.type),
    stringNameArguments: isVararg ? stringNameArgumentMask(method.arguments ?? []) : 0,
    returnsReference:
      returned?.kind === 'object' &&
      method.return_value !== undefined &&
      isRefCounted(method.return_value.type, index),
    returned,
    returnPlace: place,
    parameters,
    nullReturn,
    checksNodeClass,
    needsShim,
  }
}

function stringNameArgumentMask(argumentList: readonly ExtensionApiArgument[]): number {
  return argumentList.reduce(
    (mask, argument, position) => (argument.type === 'StringName' && position < 8 ? mask | (1 << position) : mask),
    0,
  )
}

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/

function boundProperties(apiClass: ExtensionApiClass, index: ApiIndex): BoundProperty[] {
  const chainMethods = methodsInChain(apiClass.name, index)
  const chainNames = new Set(chainMethods.map(({ method }) => method.name))
  const isBindableNamed = (name: string): boolean =>
    chainMethods.some(
      ({ method, className }) => method.name === name && isMethodBindable(method, className, index),
    )
  const setterArgument = (
    setter: string,
    propertyIndex: number | undefined,
  ): PropertySetterArgument | undefined => {
    const setterMethod = chainMethods.find(({ method }) => method.name === setter)
    const argument = setterMethod?.method.arguments?.[propertyIndex === undefined ? 0 : 1]
    if (setterMethod === undefined || argument === undefined) return undefined
    return {
      value: argument,
      place: argumentPlace(setterMethod.className, setterMethod.method.name, argument),
    }
  }
  const properties: BoundProperty[] = []
  for (const property of apiClass.properties ?? []) {
    const getter = property.getter ?? ''
    const setter = property.setter ?? ''
    if (
      !IDENTIFIER.test(property.name) ||
      isJsReserved(property.name) ||
      chainNames.has(property.name)
    )
      continue
    const isSetterHidden = setter !== '' && !chainNames.has(setter)
    const setterAccess: PropertyAccess | undefined = isSetterHidden
      ? { kind: 'engine' }
      : setter && isBindableNamed(setter)
        ? { kind: 'method', method: setter }
        : undefined
    if (getter !== '' && !chainNames.has(getter)) {
      const place = returnPlace(apiClass.name, getter)
      const type = { type: property.type }
      if (!isSetterHidden || codecFromValue(type, place, index) === undefined) continue
      properties.push({
        name: property.name,
        getter: { kind: 'engine' },
        setter: setterAccess,
        index: property.index,
        getterReturn: type,
        getterPlace: place,
        getterNullReturn: 'nullable',
        setterArgument: undefined,
      })
      continue
    }
    if (!isBindableNamed(getter)) continue
    const getterMethod = chainMethods.find(({ method }) => method.name === getter)
    const getterReturn = getterMethod?.method.return_value
    if (getterMethod === undefined || getterReturn === undefined) continue
    properties.push({
      name: property.name,
      getter: { kind: 'method', method: getter },
      setter: setterAccess,
      index: property.index,
      getterReturn,
      getterPlace: returnPlace(getterMethod.className, getterMethod.method.name),
      getterNullReturn: nullReturnOf(getterMethod.method, getterMethod.className, index),
      setterArgument:
        setterAccess?.kind === 'method'
          ? setterArgument(setterAccess.method, property.index)
          : undefined,
    })
  }
  return properties
}

function bindUtility(
  utility: ExtensionApiUtilityFunction,
  index: ApiIndex,
  signatures: SignatureTable,
): BoundUtility {
  const parameters = boundParameters(undefined, utility.name, utility.arguments ?? [], index, false)
  const returned = utility.return_type
    ? requiredCodec({ type: utility.return_type }, returnPlace(undefined, utility.name), index)
    : undefined
  const isVararg = utility.is_vararg ?? false
  const marshaller = isVararg
    ? utility.return_type === 'Variant'
      ? 'vararg_utility'
      : utility.return_type === 'String'
        ? 'vararg_utility_string'
        : 'vararg_utility_void'
    : signatures.marshallerFromSignature({
        kind: 'utility',
        returned,
        arguments: parameters.map(parameter => parameter.codec),
      })
  const needsShim =
    !isVararg &&
    (parameters.some(parameter => parameter.codec.kind === 'struct') || returned?.kind === 'struct')
  return { utility, marshaller, returned, parameters, needsShim }
}

function isUtilityBindable(utility: ExtensionApiUtilityFunction, index: ApiIndex): boolean {
  const argumentsBind = (utility.arguments ?? []).every(
    argument =>
      codecFromValue(argument, argumentPlace(undefined, utility.name, argument), index) !==
      undefined,
  )
  const returnBinds =
    !utility.return_type ||
    codecFromValue({ type: utility.return_type }, returnPlace(undefined, utility.name), index) !==
      undefined
  return argumentsBind && returnBinds
}

function instanceMemberNames(apiClass: ExtensionApiClass): string[] {
  return [
    ...(apiClass.methods ?? []).filter(method => !method.is_static).map(method => method.name),
    ...(apiClass.properties ?? []).map(property => property.name),
    ...(apiClass.name === 'Object' ? ['free'] : []),
  ]
}

function descendantMemberNames(index: ApiIndex): Map<string, Set<string>> {
  const names = new Map<string, Set<string>>()
  for (const apiClass of index.boundClasses.values()) {
    const members = instanceMemberNames(apiClass)
    for (const ancestor of classChain(apiClass.name, index)) {
      const set = names.get(ancestor.name) ?? new Set<string>()
      for (const member of members) set.add(member)
      names.set(ancestor.name, set)
    }
  }
  return names
}

function boundSignals(
  apiClass: ExtensionApiClass,
  index: ApiIndex,
  descendantNames: ReadonlyMap<string, ReadonlySet<string>>,
  hidden: string[],
): ExtensionApiSignal[] {
  const ancestors = classChain(apiClass.name, index).slice(1)
  const signals: ExtensionApiSignal[] = []
  for (const signal of apiClass.signals ?? []) {
    if (ancestors.some(ancestor => ancestor.signals?.some(other => other.name === signal.name)))
      continue
    const isTaken =
      !IDENTIFIER.test(signal.name) ||
      isJsReserved(signal.name) ||
      descendantNames.get(apiClass.name)?.has(signal.name) === true ||
      ancestors.some(ancestor => instanceMemberNames(ancestor).includes(signal.name))
    if (isTaken) hidden.push(`${apiClass.name}.${signal.name}`)
    else signals.push(signal)
  }
  return signals
}

export function bindingPlanFromApi(api: ExtensionApi, index: ApiIndex): BindingPlan {
  const signatures = new SignatureTable()
  const skipped: SkippedBinding[] = []
  let virtualMethodCount = 0
  const hiddenSignals: string[] = []
  const descendantNames = descendantMemberNames(index)
  const names = [...index.boundClasses.keys()].sort()
  const classPositions = new Map(names.map((name, position) => [name, position]))
  const classes: ClassBinding[] = []
  for (const name of names) {
    const apiClass = index.boundClasses.get(name)
    if (apiClass === undefined) continue
    const methods: BoundMethod[] = []
    const virtualMethods: ExtensionApiMethod[] = []
    for (const method of apiClass.methods ?? []) {
      if (method.is_virtual) {
        virtualMethodCount += 1
        if (isVirtualMethodDeclarable(method, name, index)) virtualMethods.push(method)
        continue
      }
      const reason = skipReasonFromMethod(method, name, index)
      if (reason !== undefined) {
        skipped.push({ name: `${name}.${method.name}`, reason })
        continue
      }
      methods.push(bindMethod(method, name, index, signatures))
    }
    classes.push({
      apiClass,
      parentIndex: classPositions.get(apiClass.inherits ?? '') ?? -1,
      isRefCounted: isRefCounted(name, index),
      isEditorOnly: isEditorOnly(apiClass),
      methods,
      properties: boundProperties(apiClass, index),
      signals: boundSignals(apiClass, index, descendantNames, hiddenSignals),
      virtualMethods,
    })
  }
  const utilities: BoundUtility[] = []
  for (const utility of api.utility_functions) {
    if (!isUtilityBindable(utility, index)) {
      skipped.push({ name: `utility ${utility.name}`, reason: undefined })
      continue
    }
    utilities.push(bindUtility(utility, index, signatures))
  }
  const singletons = new Map<string, string>()
  for (const singleton of api.singletons) {
    if (index.boundClasses.has(singleton.type)) singletons.set(singleton.name, singleton.type)
  }
  return {
    api,
    index,
    classes,
    classPositions,
    signatures: signatures.signatures,
    utilities,
    skipped,
    hiddenSignals,
    virtualMethodCount,
    singletons: [...singletons],
  }
}
