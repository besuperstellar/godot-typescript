export type ApiInteger = number | bigint

export interface ApiValue {
  readonly type: string
  readonly meta?: string
}

export interface ApiArgument extends ApiValue {
  readonly name: string
  readonly default_value?: string
}

export interface ApiMethod {
  readonly name: string
  readonly hash: number
  readonly is_virtual?: boolean
  readonly is_vararg?: boolean
  readonly is_static?: boolean
  readonly return_value?: ApiValue
  readonly arguments?: readonly ApiArgument[]
}

export interface ApiProperty {
  readonly name: string
  readonly type: string
  readonly getter?: string
  readonly setter?: string
  readonly index?: number
}

export interface ApiConstant {
  readonly name: string
  readonly value: ApiInteger
}

export interface ApiEnum {
  readonly name: string
  readonly values: readonly ApiConstant[]
}

export interface ApiSignal {
  readonly name: string
  readonly arguments?: readonly ApiArgument[]
}

export interface ApiClass {
  readonly name: string
  readonly api_type: string
  readonly inherits?: string
  readonly is_instantiable?: boolean
  readonly methods?: readonly ApiMethod[]
  readonly properties?: readonly ApiProperty[]
  readonly signals?: readonly ApiSignal[]
  readonly constants?: readonly ApiConstant[]
  readonly enums?: readonly ApiEnum[]
}

export interface ApiUtility {
  readonly name: string
  readonly hash: number
  readonly return_type?: string
  readonly is_vararg?: boolean
  readonly arguments?: readonly ApiArgument[]
}

export interface ApiBuiltinMethod {
  readonly name: string
  readonly return_type?: string
  readonly is_vararg?: boolean
  readonly is_static?: boolean
  readonly arguments?: readonly ApiArgument[]
}

export interface ApiBuiltinConstant {
  readonly name: string
  readonly type: string
  readonly value: string
}

export interface ApiBuiltinClass {
  readonly name: string
  readonly methods?: readonly ApiBuiltinMethod[]
  readonly constants?: readonly ApiBuiltinConstant[]
}

export interface ApiSingleton {
  readonly name: string
  readonly type: string
}

export interface ExtensionApi {
  readonly header: { readonly version_full_name: string }
  readonly builtin_classes?: readonly ApiBuiltinClass[]
  readonly classes: readonly ApiClass[]
  readonly global_enums: readonly ApiEnum[]
  readonly global_constants?: readonly ApiConstant[]
  readonly utility_functions: readonly ApiUtility[]
  readonly singletons: readonly ApiSingleton[]
}

export interface MethodInClass {
  readonly method: ApiMethod
  readonly className: string
}

export interface ApiIndex {
  readonly boundClasses: ReadonlyMap<string, ApiClass>
  readonly singletonClassNames: ReadonlySet<string>
  readonly globalEnumNames: ReadonlySet<string>
}

function exactIntegerReviver(_key: string, value: unknown, context?: { source: string }): unknown {
  if (typeof value === 'number' && !Number.isSafeInteger(value) && context !== undefined) {
    if (/^-?\d+$/.test(context.source)) return BigInt(context.source)
  }
  return value
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isExtensionApi(value: unknown): value is ExtensionApi {
  return (
    isRecord(value) &&
    isRecord(value.header) &&
    typeof value.header.version_full_name === 'string' &&
    Array.isArray(value.classes) &&
    Array.isArray(value.global_enums) &&
    Array.isArray(value.utility_functions) &&
    Array.isArray(value.singletons)
  )
}

export function apiFromJson(text: string): ExtensionApi {
  const parsed: unknown = JSON.parse(text, exactIntegerReviver)
  if (!isExtensionApi(parsed))
    throw new Error('extension_api.json is not a Godot extension API dump')
  return parsed
}

export function indexFromApi(api: ExtensionApi): ApiIndex {
  const boundClasses = new Map(
    api.classes
      .filter(apiClass => apiClass.api_type === 'core' || apiClass.api_type === 'editor')
      .map(apiClass => [apiClass.name, apiClass]),
  )
  const singletonClassNames = new Set(
    api.singletons
      .filter(singleton => singleton.name === singleton.type && boundClasses.has(singleton.type))
      .map(singleton => singleton.name),
  )
  const globalEnumNames = new Set(
    api.global_enums.filter(apiEnum => !apiEnum.name.includes('.')).map(apiEnum => apiEnum.name),
  )
  return { boundClasses, singletonClassNames, globalEnumNames }
}

// An editor class exists only in the editor binary: an export template lacks it, and the editor binary running a game
// refuses to construct it.
export function isEditorOnly(apiClass: ApiClass): boolean {
  return apiClass.api_type === 'editor'
}

export function classChain(className: string, index: ApiIndex): ApiClass[] {
  const chain: ApiClass[] = []
  let current = index.boundClasses.get(className)
  while (current !== undefined) {
    chain.push(current)
    current = current.inherits ? index.boundClasses.get(current.inherits) : undefined
  }
  return chain
}

export function isRefCounted(className: string, index: ApiIndex): boolean {
  let name: string | undefined = className
  while (name) {
    if (name === 'RefCounted') return true
    name = index.boundClasses.get(name)?.inherits
  }
  return false
}

export function methodsInChain(className: string, index: ApiIndex): MethodInClass[] {
  return classChain(className, index).flatMap(apiClass =>
    (apiClass.methods ?? []).map(method => ({ method, className: apiClass.name })),
  )
}
