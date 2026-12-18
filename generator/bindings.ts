import type { ExtensionApi } from '@besuperstellar/stellar-build/godot-api'
import { indexFromApi } from './api.ts'
import { bindingPlanFromApi } from './binding-plan.ts'
import { classesSource, marshallersSource } from './emit-cpp.ts'
import { declarationsSource, editorDeclarationsSource } from './emit-declarations.ts'
import { workerDeclarationsSource } from './emit-worker-declarations.ts'
import { createHash } from 'node:crypto'
import { godotModuleSource } from './emit-godot-module.ts'
import { type LayerScripts, layerHash, layerScript, layerSource } from './emit-layer.ts'
import { pageClassesSource, pageExportsSource } from './emit-page.ts'
import { pageSignatures } from './page-signatures.ts'
import { exceptionsSource, bindingSummary } from './emit-exceptions.ts'
import { valueTypePlan } from './value-types.ts'

// Each generated file's path inside the folder generate.ts is given.
export type GeneratedPath =
  | 'marshallers.gen.cpp'
  | 'classes.gen.cpp'
  | 'layer.gen.cpp'
  | 'page/classes.gen.cpp'
  | 'page/godot.gen.js'
  | 'page/exports.gen.cpp'
  | 'godot.d.ts'
  | 'godot-editor.d.ts'
  | 'godot-worker.d.ts'

export interface Bindings {
  readonly files: ReadonlyMap<GeneratedPath, string>
  // generator/extension_api.exceptions.txt, which is committed
  readonly exceptions: string
  readonly summary: string
}

// walkedResults: the methods whose result natively passes through src/v8/runtime.cpp's hand-written marshaller, which
// sets up the placeholders a background load made; the page calls the same walk after them.
export function bindingsFromApi(api: ExtensionApi, scripts: LayerScripts, walkedResults: readonly (readonly [string, string])[] = []): Bindings {
  const plan = bindingPlanFromApi(api, indexFromApi(api))
  const valueTypes = valueTypePlan(
    api,
    plan.index,
    scripts.valueTypesSource,
    scripts.valueTypesDeclarations,
  )
  const layer = layerScript(plan, scripts, valueTypes)
  const signatures = pageSignatures(plan, walkedResults)
  const pageClassesWithoutHash = pageClassesSource(plan, '', layerHash(layer))
  // One hash for the page's two halves, so page.js can refuse a godot.js from another run than the side module's.
  const generatorHash = createHash('sha256').update(pageClassesWithoutHash).update(layer).digest('hex').slice(0, 16)
  const files = new Map<GeneratedPath, string>([
    ['marshallers.gen.cpp', marshallersSource(plan)],
    ['classes.gen.cpp', classesSource(plan)],
    ['layer.gen.cpp', layerSource(layer)],
    ['page/classes.gen.cpp', pageClassesSource(plan, generatorHash, layerHash(layer))],
    ['page/godot.gen.js', godotModuleSource(plan, signatures, layer, layerHash(layer), generatorHash)],
    ['page/exports.gen.cpp', pageExportsSource(signatures)],
    ['godot.d.ts', declarationsSource(plan, valueTypes.declarations, scripts.scriptDeclarations)],
    ['godot-editor.d.ts', editorDeclarationsSource(plan)],
    ['godot-worker.d.ts', workerDeclarationsSource()],
  ])
  return { files, exceptions: exceptionsSource(plan, valueTypes), summary: bindingSummary(plan) }
}
