// Writes generated bindings and .d.ts files into <output folder>, and generator/extension_api.exceptions.txt into the
// source tree, from the Godot API dump directory printed by `stellar-build godot api`.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { readGodotApi } from '@besuperstellar/stellar-build/godot-api'
import { bindingsFromApi } from './bindings.ts'
import { VARIANT_TYPE_NAMES, variantTypeConstant } from './codecs.ts'
import { DEPENDENCY_SOURCES, dependencySourcesSource } from './emit-dependency-sources.ts'

const root = join(import.meta.dirname, '..')
const [outputArgument, apiArgument] = process.argv.slice(2)
if (outputArgument === undefined || apiArgument === undefined) {
  console.error('usage: node generator/generate.ts <output folder> <API folder>')
  process.exit(2)
}
const outputFolder = resolve(outputArgument)
const readText = (path: string): string => readFileSync(join(root, path), 'utf8')

const godotApi = await readGodotApi(resolve(apiArgument))
if ('problems' in godotApi) {
  for (const problem of godotApi.problems) console.error(problem)
  process.exit(1)
}
const api = godotApi.extensionApi
const variantTypes = api.global_enums
  .find(apiEnum => apiEnum.name === 'Variant.Type')
  ?.values.filter(value => value.name !== 'TYPE_MAX')
  .map(value => `${value.name} = ${value.value}`)
const expectedTypes = VARIANT_TYPE_NAMES.map((name, index) => `${variantTypeConstant(name)} = ${index}`)
if (variantTypes?.join(', ') !== expectedTypes.join(', '))
  throw new Error(
    `generator/codecs.ts VARIANT_TYPE_NAMES differs from extension_api.json's Variant.Type:\n  ${expectedTypes.join(', ')}\n  ${variantTypes?.join(', ')}`,
  )

// Methods whose marshaller src/v8/runtime.cpp writes by hand, read from its HAND_WRITTEN_MARSHALLERS table so there is one
// list: each sets up the placeholders a background load returns before JavaScript sees the result. A method renamed or
// given another signature in a future API would leave the generated marshaller in place without the set-up, so
// generation stops.
const handWrittenTable = readText('src/v8/runtime.cpp').split('HAND_WRITTEN_MARSHALLERS[] = {')[1]?.split('};')[0] ?? ''
const HAND_WRITTEN_MARSHALLERS = Array.from(handWrittenTable.matchAll(/\{"(\w+)", "(\w+)", (\d+)u, \w+\}/g), ([, className, methodName, hash]) => [className!, methodName!, Number(hash)] as const)
const tableLines = handWrittenTable.split('\n').filter(line => line.trim().startsWith('{')).length
if (HAND_WRITTEN_MARSHALLERS.length === 0 || HAND_WRITTEN_MARSHALLERS.length !== tableLines)
  throw new Error('src/v8/runtime.cpp: each HAND_WRITTEN_MARSHALLERS line must read {"Class", "method", <hash>u, marshaller},')
for (const [className, methodName, hash] of HAND_WRITTEN_MARSHALLERS) {
  const method = api.classes.find(apiClass => apiClass.name === className)?.methods?.find(apiMethod => apiMethod.name === methodName)
  if (method === undefined || method.hash !== hash)
    throw new Error(
      `src/v8/runtime.cpp writes the marshaller of ${className}.${methodName} (hash ${hash}) by hand, and extension_api.json ${method === undefined ? 'has no such method' : `gives it the hash ${method.hash}`}: update HAND_WRITTEN_MARSHALLERS there`,
    )
}

const bindings = bindingsFromApi(api, {
  valueTypesSource: readText('src/js/values.js'),
  valueTypesDeclarations: readText('src/js/values.d.ts'),
  editSource: readText('src/js/edit.js'),
  consoleSource: readText('src/js/console.js'),
  signalsSource: readText('src/js/signals.js'),
  runtimeSource: readText('src/js/runtime.js'),
  declarationEntrySource: readText('src/js/declarations.js'),
  modulesSource: readText('src/js/modules.js'),
  workersSource: readText('src/js/workers.js'),
  scriptSource: readText('src/js/script.js'),
  scriptDeclarations: readText('src/js/script.d.ts'),
}, HAND_WRITTEN_MARSHALLERS.map(([className, methodName]) => [className, methodName] as const))

// Unchanged files keep their time: the build runs the generator again when src/v8/runtime.cpp changes, and recompiles
// only what it rewrote, in every build that shares the folder.
const writeChanged = (path: string, text: string): void => {
  mkdirSync(dirname(path), { recursive: true })
  if (!existsSync(path) || readFileSync(path, 'utf8') !== text) writeFileSync(path, text)
}
for (const [path, text] of bindings.files) writeChanged(join(outputFolder, path), text)
writeChanged(join(outputFolder, 'dependency_sources.gen.cpp'), dependencySourcesSource(new Map(DEPENDENCY_SOURCES.map(path => [path, readText(path)]))))
writeChanged(join(root, 'generator/extension_api.exceptions.txt'), bindings.exceptions)
console.log(bindings.summary)
