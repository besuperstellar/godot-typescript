import type { BindingPlan, BoundMethod, ClassBinding, Signature } from './binding-plan.ts'
import { argumentPointer, decodeLines, flatArgumentCount, returnLines } from './codecs.ts'

function marshallerSource(position: number, signature: Signature): string[] {
  const lines = [
    `void m${position}(const v8::FunctionCallbackInfo<v8::Value>& info) {`,
    '\tconst MethodData* data = method_data(info);',
  ]
  if (signature.kind === 'method') {
    lines.push(
      '\tGDExtensionObjectPtr self = receiver(info);',
      '\tif (self == nullptr) return throw_freed(info);',
    )
  }
  let at = 0
  let objectIndex = 0
  const pointers: string[] = []
  signature.arguments.forEach((codec, position) => {
    const local = `a${position}`
    lines.push(...decodeLines(codec, local, at, objectIndex).map(line => `\t${line}`))
    if (codec.kind === 'object') objectIndex += 1
    pointers.push(argumentPointer(codec, local))
    at += flatArgumentCount(codec)
  })
  const count = signature.arguments.length
  lines.push(
    `\tconst GDExtensionConstTypePtr args[${Math.max(1, count)}] = {${pointers.join(', ') || 'nullptr'}};`,
  )
  const { storage, storagePointer, after } = returnLines(signature.returned)
  if (storage) lines.push(`\t${storage}`)
  if (signature.kind === 'utility') {
    lines.push(`\tdata->utility(${storagePointer}, args, ${count});`)
  } else {
    const owner = signature.kind === 'method' ? 'self' : 'nullptr'
    lines.push(
      `\tgodot::gdextension_interface::object_method_bind_ptrcall(data->bind, ${owner}, args, ${storagePointer});`,
    )
  }
  lines.push(...after.map(line => `\t${line}`), '}')
  return lines
}

export function marshallersSource(plan: BindingPlan): string {
  const lines = ['#include "marshal.h"', '', 'namespace jsb {', '']
  plan.signatures.forEach((signature, position) => {
    lines.push(...marshallerSource(position, signature))
  })
  lines.push('', '}')
  return `${lines.join('\n')}\n`
}

function methodRow(bound: BoundMethod): string {
  const tags =
    bound.objectClasses.length > 0
      ? `{${bound.objectClasses.map(className => `"${className}"`).join(', ')}}`
      : '{}'
  return `\t{"${bound.method.name}", ${bound.method.hash}u, ${bound.marshaller}, ${bound.isStatic}, ${bound.returnsReference}, ${bound.objectClasses.length}, ${tags}, ${bound.stringNameArguments}},`
}

function methodTableName(binding: ClassBinding): string {
  return `methods_${binding.apiClass.name}`
}

function classRow(binding: ClassBinding): string {
  const table = binding.methods.length > 0 ? methodTableName(binding) : 'nullptr'
  return `\t{"${binding.apiClass.name}", ${binding.parentIndex}, ${binding.apiClass.is_instantiable ?? false}, ${binding.isRefCounted}, ${binding.isEditorOnly}, ${table}, ${binding.methods.length}},`
}

export function classesSource(plan: BindingPlan): string {
  const forward = plan.signatures
    .map((_signature, position) => `void m${position}(const v8::FunctionCallbackInfo<v8::Value>&);`)
    .join('\n')
  const tables = plan.classes
    .filter(binding => binding.methods.length > 0)
    .map(
      binding =>
        `static const MethodEntry ${methodTableName(binding)}[] = {\n${binding.methods.map(methodRow).join('\n')}\n};`,
    )
  const lines = [
    '#include "marshal.h"',
    '',
    'namespace jsb {',
    '',
    forward,
    '',
    ...tables,
    '',
    'const ClassEntry classes[] = {',
    ...plan.classes.map(classRow),
    '};',
    `const int class_count = ${plan.classes.length};`,
    '',
    'const UtilityEntry utilities[] = {',
    ...plan.utilities.map(
      bound => `\t{"${bound.utility.name}", ${bound.utility.hash}u, ${bound.marshaller}},`,
    ),
    '};',
    `const int utility_count = ${plan.utilities.length};`,
    '',
    'const SingletonEntry singletons[] = {',
    ...plan.singletons.map(
      ([name, className]) => `\t{"${name}", ${plan.classPositions.get(className) ?? -1}},`,
    ),
    '};',
    `const int singleton_count = ${plan.singletons.length};`,
    '',
    '}',
  ]
  return `${lines.join('\n')}\n`
}
