import { type ExtensionApi, indexFromApi } from './api.ts'
import { bindingPlanFromApi } from './binding-plan.ts'
import { classesSource, marshallersSource } from './emit-cpp.ts'
import { declarationsSource } from './emit-declarations.ts'
import { createHash } from 'node:crypto'
import { type LayerScripts, layerHash, layerScript, layerSource } from './emit-layer.ts'
import { exceptionsSource, bindingSummary } from './emit-exceptions.ts'
import { valueTypePlan } from './value-types.ts'

// Each generated file's path inside the folder generate.ts is given.
export type GeneratedPath =
  | 'marshallers.gen.cpp'
  | 'classes.gen.cpp'
  | 'layer.gen.cpp'
  | 'godot.d.ts'

export interface Bindings {
  readonly files: ReadonlyMap<GeneratedPath, string>
  // generator/extension_api.exceptions.txt, which is committed
  readonly exceptions: string
  readonly summary: string
}

export function bindingsFromApi(api: ExtensionApi, scripts: LayerScripts, walkedResults: readonly (readonly [string, string])[] = []): Bindings {
  const plan = bindingPlanFromApi(api, indexFromApi(api))
  const valueTypes = valueTypePlan(
    api,
    plan.index,
    scripts.valueTypesSource,
    scripts.valueTypesDeclarations,
  )
  const layer = layerScript(plan, scripts, valueTypes)
  const files = new Map<GeneratedPath, string>([
    ['marshallers.gen.cpp', marshallersSource(plan)],
    ['classes.gen.cpp', classesSource(plan)],
    ['layer.gen.cpp', layerSource(layer)],
    ['godot.d.ts', declarationsSource(plan, valueTypes.declarations, scripts.scriptDeclarations)],
  ])
  return { files, exceptions: exceptionsSource(plan, valueTypes), summary: bindingSummary(plan) }
}
