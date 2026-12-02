import type { BindingPlan } from './binding-plan.ts'
import type { ValueTypePlan } from './value-types.ts'

export function bindingSummary(plan: BindingPlan): string {
  const boundMethods = plan.classes.reduce((total, binding) => total + binding.methods.length, 0)
  const declaredVirtuals = plan.classes.reduce((total, binding) => total + binding.virtualMethods.length, 0)
  return `${plan.api.header.version_full_name}: bound ${boundMethods} methods of ${plan.classes.length} classes through ${plan.signatures.length} signature marshallers; ${plan.utilities.length} utility functions; ${plan.virtualMethodCount} virtual methods left to scripts, ${declaredVirtuals} of them declared; skipped ${plan.skipped.length}`
}

function exactIntegerLines(plan: BindingPlan): string[] {
  const methods = plan.classes.flatMap(binding =>
    binding.methods.flatMap(bound => {
      const name = `${binding.apiClass.name}.${bound.method.name}`
      return [
        ...bound.parameters
          .filter(parameter => parameter.codec.kind === 'exactInteger')
          .map(parameter => `bigint ${name}: argument ${parameter.argument.name}`),
        ...(bound.returned?.kind === 'exactInteger' ? [`bigint ${name}: return`] : []),
      ]
    }),
  )
  const utilities = plan.utilities.flatMap(bound => [
    ...bound.parameters
      .filter(parameter => parameter.codec.kind === 'exactInteger')
      .map(
        parameter => `bigint utility ${bound.utility.name}: argument ${parameter.argument.name}`,
      ),
    ...(bound.returned?.kind === 'exactInteger'
      ? [`bigint utility ${bound.utility.name}: return`]
      : []),
  ])
  return [...methods, ...utilities]
}

function engineAccessLines(plan: BindingPlan): string[] {
  return plan.classes.flatMap(binding =>
    binding.properties
      .filter(property => property.setter?.kind === 'engine')
      .map(
        property =>
          `engine ${binding.apiClass.name}.${property.name}: ${property.getter.kind === 'engine' ? 'get and set' : 'set'}`,
      ),
  )
}

function nonNullLines(plan: BindingPlan): string[] {
  return plan.classes.flatMap(binding =>
    binding.methods
      .filter(bound => bound.nullReturn !== 'nullable')
      .map(bound => `non-null ${binding.apiClass.name}.${bound.method.name}: ${bound.nullReturn}`),
  )
}

function valueTypeEngineLines(valueTypes: ValueTypePlan): string[] {
  return valueTypes.engineMethods.map(
    bound =>
      `value ${bound.className}.${bound.method.name}${bound.isStatic ? ' (static)' : ''}: engine`,
  )
}

export function exceptionsSource(plan: BindingPlan, valueTypes: ValueTypePlan): string {
  const lines = [
    bindingSummary(plan),
    ...plan.skipped.map(({ name, reason }) =>
      reason === undefined ? `skipped ${name}` : `skipped ${name}: ${reason}`,
    ),
    ...exactIntegerLines(plan),
    ...engineAccessLines(plan),
    ...nonNullLines(plan),
    ...valueTypeEngineLines(valueTypes),
    ...plan.hiddenSignals.map(name => `no signal property ${name}: the name is taken`),
  ]
  return `${lines.join('\n')}\n`
}
