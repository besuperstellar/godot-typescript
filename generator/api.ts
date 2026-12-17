import type { ExtensionApi, ExtensionApiClass, ExtensionApiMethod } from '@besuperstellar/stellar-build/godot-api'

export interface MethodInClass {
  readonly method: ExtensionApiMethod
  readonly className: string
}

export interface ApiIndex {
  readonly boundClasses: ReadonlyMap<string, ExtensionApiClass>
  readonly singletonClassNames: ReadonlySet<string>
  readonly globalEnumNames: ReadonlySet<string>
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
export function isEditorOnly(apiClass: ExtensionApiClass): boolean {
  return apiClass.api_type === 'editor'
}

export function classChain(className: string, index: ApiIndex): ExtensionApiClass[] {
  const chain: ExtensionApiClass[] = []
  let current = index.boundClasses.get(className)
  while (current !== undefined) {
    chain.push(current)
    current = current.inherits ? index.boundClasses.get(current.inherits) : undefined
  }
  return chain
}

export function isRefCounted(className: string, index: ApiIndex): boolean {
  return index.boundClasses.get(className)?.is_refcounted ?? false
}

export function methodsInChain(className: string, index: ApiIndex): MethodInClass[] {
  return classChain(className, index).flatMap(apiClass =>
    (apiClass.methods ?? []).map(method => ({ method, className: apiClass.name })),
  )
}
