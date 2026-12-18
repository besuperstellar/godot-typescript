import type { ExtensionApiEnum, ExtensionApiMethod, ExtensionApiSignal } from '@besuperstellar/stellar-build/godot-api'
import type {
  BindingPlan,
  BoundMethod,
  BoundParameter,
  BoundUtility,
  ClassBinding,
} from './binding-plan.ts'
import { jsName, tsClassName, tsTypeFromValue } from './codecs.ts'

function enumDeclaration(apiEnum: ExtensionApiEnum): string {
  return `export enum ${apiEnum.name} { ${apiEnum.values.map(value => `${value.name} = ${value.value}`).join(', ')} }`
}

function parameterDeclaration(parameter: BoundParameter, plan: BindingPlan): string {
  const optional = parameter.isOptional && parameter.defaultSource !== undefined ? '?' : ''
  return `${parameter.jsName}${optional}: ${tsTypeFromValue(parameter.argument, parameter.place, plan.index)}`
}

function methodDeclaration(bound: BoundMethod, plan: BindingPlan): string {
  const parameters = bound.parameters.map(parameter => parameterDeclaration(parameter, plan))
  if (bound.isVararg) parameters.push('...rest: Variant[]')
  const returned = bound.method.return_value
  const returnType = !returned
    ? 'void'
    : bound.nullReturn !== 'nullable'
      ? tsClassName(returned.type, plan.index)
      : tsTypeFromValue(returned, bound.returnPlace, plan.index)
  const declaration = `\t${bound.isStatic ? 'static ' : ''}${bound.method.name}(${parameters.join(', ')}): ${returnType};`
  if (!bound.checksNodeClass) return declaration
  const nullable = returnType.endsWith(' | null') ? ' | null' : ''
  return `${declaration}\n\t${bound.method.name}<T extends Node>(${parameters.join(', ')}, type: abstract new (...args: never[]) => T): T${nullable};`
}

function virtualMethodDeclaration(method: ExtensionApiMethod, className: string, plan: BindingPlan): string {
  const place = { className, methodName: method.name }
  const parameters = (method.arguments ?? []).map(argument => {
    const type =
      argument.meta === 'required'
        ? tsClassName(argument.type, plan.index)
        : tsTypeFromValue(argument, place, plan.index)
    return `${jsName(argument.name)}: ${type}`
  })
  const returnType = method.return_value
    ? tsTypeFromValue(method.return_value, place, plan.index)
    : 'void'
  return `\t${method.name}?(${parameters.join(', ')}): ${returnType};`
}

function signalDeclaration(signal: ExtensionApiSignal, plan: BindingPlan): string {
  const place = { methodName: signal.name }
  const parameters = (signal.arguments ?? []).map(argument => {
    const type = plan.index.boundClasses.has(argument.type)
      ? tsClassName(argument.type, plan.index)
      : tsTypeFromValue({ type: argument.type }, place, plan.index)
    return `${jsName(argument.name)}: ${type}`
  })
  return `\tget ${signal.name}(): Signal<[${parameters.join(', ')}]>;`
}

const EDITOR_ONLY_COMMENT =
  '/** Only in the editor: a game has no such class, so `new` throws and `instanceof` is false. */'

function classDeclaration(binding: ClassBinding, plan: BindingPlan): string {
  const apiClass = binding.apiClass
  const className = tsClassName(apiClass.name, plan.index)
  const enums = apiClass.enums ?? []
  const constants = [
    ...(apiClass.constants ?? []).map(constant => `\tstatic readonly ${constant.name}: number;`),
    ...enums.flatMap(apiEnum =>
      apiEnum.values.map(
        value => `\tstatic readonly ${value.name} = ${className}.${apiEnum.name}.${value.name};`,
      ),
    ),
  ]
  const properties = binding.properties.flatMap(property => {
    const type =
      property.getterNullReturn === 'nullable'
        ? tsTypeFromValue(property.getterReturn, property.getterPlace, plan.index)
        : tsClassName(property.getterReturn.type, plan.index)
    const getter = `\tget ${property.name}(): ${type};`
    if (property.setter === undefined) return [getter]
    const setterType =
      property.setterArgument === undefined
        ? type
        : tsTypeFromValue(property.setterArgument.value, property.setterArgument.place, plan.index)
    return [getter, `\tset ${property.name}(value: ${setterType});`]
  })
  const signals = binding.signals.map(signal => signalDeclaration(signal, plan))
  const methods = binding.methods.map(bound => methodDeclaration(bound, plan))
  if (apiClass.name === 'Object') methods.push('\tfree(): void;')
  methods.push(...binding.virtualMethods.map(method => virtualMethodDeclaration(method, apiClass.name, plan)))
  const parent = apiClass.inherits ? ` extends ${tsClassName(apiClass.inherits, plan.index)}` : ''
  const comment = binding.isEditorOnly ? `${EDITOR_ONLY_COMMENT}\n` : ''
  const declaration = `${comment}export class ${className}${parent} {\n${[...constants, ...properties, ...signals, ...methods].join('\n')}\n}`
  if (enums.length === 0) return declaration
  return `${declaration}\nexport namespace ${className} {\n${enums.map(apiEnum => `\t${enumDeclaration(apiEnum)}`).join('\n')}\n}`
}

function utilityDeclaration(bound: BoundUtility, plan: BindingPlan): string {
  const parameters = bound.parameters.map(
    parameter =>
      `${parameter.jsName}: ${tsTypeFromValue(parameter.argument, parameter.place, plan.index)}`,
  )
  if (bound.utility.is_vararg) parameters.push('...rest: Variant[]')
  const returnType = bound.utility.return_type
    ? tsTypeFromValue(
        { type: bound.utility.return_type },
        { methodName: bound.utility.name },
        plan.index,
      )
    : 'void'
  return `export function ${jsName(bound.utility.name)}(${parameters.join(', ')}): ${returnType};`
}

function globalDeclarations(plan: BindingPlan): string[] {
  const enums = plan.api.global_enums
    .filter(apiEnum => !apiEnum.name.includes('.'))
    .flatMap(apiEnum => [
      enumDeclaration(apiEnum),
      ...apiEnum.values.map(value => `export const ${value.name} = ${apiEnum.name}.${value.name};`),
    ])
  const constants = (plan.api.global_constants ?? []).map(
    constant => `export const ${constant.name}: number;`,
  )
  return [...enums, ...constants]
}

// Declares MessagePort with a subset of lib.dom.d.ts methods so projects with DOM types merge the two interfaces and
// pass MessageChannel ports to postMessage without a type assertion.
export const TRANSFERABLE_DECLARATION = [
  "/** A MessageChannel's port. Transfers on the web only; native builds throw DataCloneError. */",
  'interface MessagePort {',
  '\tclose(): void;',
  '\tstart(): void;',
  '}',
  'type WorkerTransferable = ArrayBuffer | MessagePort;',
]

const CONSOLE_DECLARATION = [
  'interface Console {',
  '\tlog(...values: unknown[]): void;',
  '\tinfo(...values: unknown[]): void;',
  '\tdebug(...values: unknown[]): void;',
  '\twarn(...values: unknown[]): void;',
  '\terror(...values: unknown[]): void;',
  '\ttrace(...values: unknown[]): void;',
  '\tassert(condition: unknown, ...values: unknown[]): void;',
  '\ttime(label?: string): void;',
  '\ttimeEnd(label?: string): void;',
  '\tcount(label?: string): void;',
  '}',
  'declare var console: Console;',
  // Omit readonly so ImportMeta merges cleanly with lib.dom.d.ts, which declares url mutable.
  'interface ImportMeta {',
  '\turl: string;',
  "\t/** Resolves `specifier` from this module to a `res://` path natively or a URL on the web, for `new Worker(url)`. */",
  '\tresolve(specifier: string): string;',
  '}',
]

const SIGNAL_DECLARATION = [
  'export class Signal<A extends unknown[] = Variant[]> {',
  '\tconstructor(object: GodotObject, name: string);',
  '\treadonly object: GodotObject;',
  '\treadonly name: string;',
  '\tconnect(callable: (...args: A) => void, flags?: number): number;',
  '\tdisconnect(callable: (...args: A) => void): void;',
  '\tis_connected(callable: (...args: A) => void): boolean;',
  '\temit(...args: A): void;',
  '\tget_connections(): Record<string, Variant>[];',
  '\thas_connections(): boolean;',
  '\tget_name(): string;',
  '\tget_object(): GodotObject;',
  '}',
]

const RUNTIME_DECLARATION = [
  'export interface RuntimeStatistics {',
  "\treadonly engine: 'v8' | 'browser';",
  '\t// The release queue: engine objects whose wrappers were collected, released within typescript/release_budget_ms',
  '\t// a frame. Counts since the runtime started, except queue (now) and queue_max (since the last drain).',
  '\treadonly release: { readonly released: number; readonly release_usec: number; readonly queue: number; readonly queue_max: number };',
  '\treadonly function_callables: number; // JS functions the engine holds now as Callables: a growing count is a leak',
  '\treadonly heap?: { readonly used: number; readonly total: number; readonly limit: number }; // bytes, where the engine reports them',
  '\t// V8 only. `active`, `active_sockets` (connecting, open, or closing), `shared_regions`, and `open_region_mappings` are current.',
  '\t// `started`, `terminated` (by terminate() or self.close()), `errors`, and `socket_polls` (every 5 ms while a socket is open)',
  '\t// are cumulative. `pending_events` counts worker messages and errors waiting for end-of-frame delivery, which grow while frames are paused.',
  '\treadonly workers?: {',
  '\t\treadonly active: number; readonly started: number; readonly terminated: number; readonly errors: number;',
  '\t\treadonly active_sockets: number; readonly socket_polls: number; readonly pending_events: number;',
  '\t\treadonly shared_regions: number; readonly open_region_mappings: number;',
  '\t};',
  '\treadonly collections?: { // V8 only',
  '\t\treadonly count: number; readonly total_usec: number; readonly max_usec: number;',
  '\t\treadonly by_type: Readonly<Record<CollectionType, { readonly count: number; readonly total_usec: number; readonly max_usec: number }>>;',
  '\t\treadonly events: readonly (readonly [type: CollectionType, start_usec: number, duration_usec: number])[]; // since the last drain',
  '\t};',
  '}',
  "export type CollectionType = 'scavenge' | 'minor_mark_sweep' | 'mark_sweep_compact' | 'incremental_marking' | 'process_weak_callbacks';",
  '// Scripts on objects made off the main thread: placeholders, set up on the main thread. Counts since the start.',
  'export interface ThreadStatistics {',
  '\treadonly placeholders_made: number; readonly placeholders_waiting: number;',
  '\treadonly set_up_on_use: number; readonly set_up_by_load: number; readonly set_up_usec: number; readonly set_up_max_usec: number;',
  '\treadonly freed_before_set_up: number; readonly set_up_failed: number;',
  '\treadonly walks: number; readonly walks_skipped: number; readonly walk_objects: number; readonly walk_usec: number; readonly walk_max_usec: number;',
  '\treadonly recorded_sets: number; readonly late_sets: number;',
  '\treadonly calls_refused_off_main_thread: number; readonly missing_methods_off_main_thread: number; readonly notifications_dropped: number;',
  '\treadonly unknown_names: number; readonly constructed_off_main_thread: number; readonly runtime_refused_off_main_thread: number;',
  '\treadonly declarations_scripts: number; readonly declarations_bytes: number; readonly declarations_read_usec: number;',
  '\treadonly declarations_error: string;',
  '}',
  '/** The runtime\'s own static API: the class Godot registers for the language, TypeScript. */',
  'export const TypeScript: {',
  '\t/** The runtime\'s statistics. drain (default true) clears collections.events and resets release.queue_max. */',
  '\truntime_statistics(drain?: boolean): RuntimeStatistics;',
  '\t/** Forces a full garbage collection now (slow: not for every frame). False where the engine can\'t (the web). */',
  '\tcollect_garbage(): boolean;',
  '\t/** The counters of scripts on objects made off the main thread. */',
  '\tthread_statistics(): ThreadStatistics;',
  '\t/** True while object\'s script is a placeholder made off the main thread and not set up yet. */',
  '\tis_waiting_for_set_up(object: GodotObject): boolean;',
  '};',
]

// FieldsOf is a conditional type, which TypeScript leaves unresolved over a class's `this`: fine for the block's
// parameter, which resolves when the block is checked, and why Editable keeps every key of O instead of filtering
// them. The block's return type refuses a block that returns a value or a promise: every field is a number.
const EDIT_DECLARATION = [
  'type FieldsOf<V> = V extends { readonly [FIELDS]: infer F } ? F : never;',
  '/** A block for edit(): it changes the fields of its parameter, a copy of the property\'s value. */',
  'export type EditBlock<F> = (fields: F) => void | number;',
  '/** What edit(object) returns: a method per property, each running a block on that property\'s fields. */',
  'export type Editable<O> = { readonly [K in keyof O]: (block: EditBlock<FieldsOf<O[K]>>) => void };',
  '/**',
  ' * `edit(this).position((p) => { p.x += 1; })`: reads the property once, runs the block on a copy of its value\'s fields,',
  ' * and assigns the property once if a field changed.',
  ' */',
  'export function edit<O extends GodotObject>(object: O): Editable<O>;',
]

// Main-thread Worker API implemented by src/js/workers.js; worker modules use godot-worker.d.ts.
const WORKER_DECLARATION = [
  '/** Holds a structured-cloned value posted by a worker. */',
  'export class WorkerMessageEvent<T = unknown> {',
  "\treadonly type: 'message';",
  '\treadonly target: Worker;',
  '\treadonly currentTarget: Worker;',
  '\treadonly data: T;',
  '}',
  '/** Reports an uncaught exception or unhandled promise rejection from a worker. */',
  'export class WorkerErrorEvent {',
  "\treadonly type: 'error';",
  '\treadonly target: Worker;',
  '\treadonly currentTarget: Worker;',
  '\treadonly message: string;',
  '\t/** Module `res://` path where the error originated, or `""` when unavailable. */',
  '\treadonly filename: string;',
  '\treadonly lineno: number;',
  '\treadonly colno: number;',
  '\treadonly stack: string;',
  '\treadonly defaultPrevented: boolean;',
  '\t/** Suppresses pushing the error as a Godot engine error. */',
  '\tpreventDefault(): void;',
  '}',
  '/**',
  ' * Runs a `.worker.ts` module and its static imports on a background thread (a separate V8 isolate natively, or a',
  " * browser `Worker` on the web). Start one with `new Worker(import.meta.resolve('./name.worker.ts'))`.",
  ' */',
  'export class Worker {',
  '\tconstructor(url: string);',
  '\tonmessage: ((this: Worker, event: WorkerMessageEvent) => void) | null;',
  '\tonerror: ((this: Worker, event: WorkerErrorEvent) => void) | null;',
  '\t/** Structured-clones `message` to the worker, detaching and moving each transferred `ArrayBuffer` (or `MessagePort` on the web). */',
  '\tpostMessage(message: unknown, transfer?: readonly WorkerTransferable[] | { readonly transfer?: readonly WorkerTransferable[] }): void;',
  '\t/** Stops the worker immediately and discards any undelivered messages from it. */',
  '\tterminate(): void;',
  "\taddEventListener(type: 'message', listener: (this: Worker, event: WorkerMessageEvent) => void): void;",
  "\taddEventListener(type: 'error', listener: (this: Worker, event: WorkerErrorEvent) => void): void;",
  "\tremoveEventListener(type: 'message', listener: (this: Worker, event: WorkerMessageEvent) => void): void;",
  "\tremoveEventListener(type: 'error', listener: (this: Worker, event: WorkerErrorEvent) => void): void;",
  '}',
]

const VARIANT_DECLARATION =
  'export type Variant = null | boolean | number | bigint | string | GodotObject | Vector2 | Vector2i | Vector3 | Vector3i | Vector4 | Vector4i | Color | Rect2 | Rect2i | Transform2D | Transform3D | Basis | Quaternion | Plane | AABB | Projection | RID | Callable | Variant[] | { [key: string]: Variant } | Map<Variant, Variant> | Uint8Array | Int32Array | BigInt64Array | Float32Array | Float64Array;'

// A singleton's value, and a namespace of its class's enum types under the singleton's name. declared names the class
// where the declaration stands: its own name, or $editor's for an editor singleton.
function singletonDeclarations(name: string, className: string, declared: string, plan: BindingPlan): string[] {
  const singleton = `export const ${name}: ${declared} & Omit<typeof ${declared}, 'prototype'>;`
  const enums = plan.index.boundClasses.get(className)?.enums ?? []
  if (name === tsClassName(className, plan.index) || enums.length === 0) return [singleton]
  const aliases = enums.map(apiEnum => `\ttype ${apiEnum.name} = ${declared}.${apiEnum.name};`)
  return [singleton, `export namespace ${name} {\n${aliases.join('\n')}\n}`]
}

function isEditorSingleton(className: string, plan: BindingPlan): boolean {
  const position = plan.classPositions.get(className)
  return position !== undefined && plan.classes[position]?.isEditorOnly === true
}

// The editor classes in godot.d.ts, which a game's program includes: the classes in $editor, and each public name a
// type alias, so a game file can name an editor type and can't use an editor class as a value. godot-editor.d.ts adds
// the values. An export and its type alias can't be split across two files (TypeScript reports a duplicate
// identifier), so the public names are aliases and the classes live under $editor.
function editorClassDeclarations(plan: BindingPlan): string[] {
  const editorClasses = plan.classes.filter(binding => binding.isEditorOnly)
  const aliases = editorClasses.flatMap(binding => {
    const className = tsClassName(binding.apiClass.name, plan.index)
    const alias = `export type ${className} = $editor.${className};`
    const enums = binding.apiClass.enums ?? []
    if (enums.length === 0) return [alias]
    const enumAliases = enums.map(apiEnum => `\texport type ${apiEnum.name} = $editor.${className}.${apiEnum.name};`)
    return [alias, `export namespace ${className} {\n${enumAliases.join('\n')}\n}`]
  })
  return [
    'export namespace $editor {',
    ...editorClasses.map(binding => classDeclaration(binding, plan)),
    '}',
    ...aliases,
  ]
}

// godot-editor.d.ts: the editor classes and singletons as values, for the tsconfig.json of an editor plugin's folder.
export function editorDeclarationsSource(plan: BindingPlan): string {
  const singletonClassNames = new Set(plan.singletons.map(([, className]) => className))
  const classes = plan.classes
    .filter(binding => binding.isEditorOnly && !singletonClassNames.has(binding.apiClass.name))
    .map(binding => {
      const className = tsClassName(binding.apiClass.name, plan.index)
      return `export const ${className}: typeof $editor.${className};`
    })
  const singletons = plan.singletons
    .filter(([, className]) => isEditorSingleton(className, plan))
    .flatMap(([name, className]) =>
      singletonDeclarations(name, className, `$editor.${tsClassName(className, plan.index)}`, plan),
    )
  const lines = [
    "// The editor's classes and singletons as values. Only an editor plugin's tsconfig.json includes this file, beside",
    "// godot.d.ts: a game's leaves it out, so game code can't use them.",
    "declare module 'godot' {",
    ...classes,
    ...singletons,
    '}',
  ]
  return `${lines.join('\n')}\n`
}

export function declarationsSource(
  plan: BindingPlan,
  valueTypesDeclarations: string,
  scriptDeclarations: string,
): string {
  const singletons = plan.singletons
    .filter(([, className]) => !isEditorSingleton(className, plan))
    .flatMap(([name, className]) => singletonDeclarations(name, className, tsClassName(className, plan.index), plan))
  const lines = [
    ...CONSOLE_DECLARATION,
    ...TRANSFERABLE_DECLARATION,
    "declare module 'godot' {",
    // Only what is marked export can be imported: FIELDS and the helper types stay inside the module.
    'export {};',
    VARIANT_DECLARATION,
    'export type Callable = (...args: any[]) => any;',
    ...SIGNAL_DECLARATION,
    ...RUNTIME_DECLARATION,
    scriptDeclarations,
    valueTypesDeclarations,
    ...plan.classes.filter(binding => !binding.isEditorOnly).map(binding => classDeclaration(binding, plan)),
    ...editorClassDeclarations(plan),
    ...plan.utilities.map(bound => utilityDeclaration(bound, plan)),
    ...globalDeclarations(plan),
    ...singletons,
    'export const classes: Record<string, unknown>;',
    'export function is_instance_valid(value: unknown): boolean;',
    'export function to_signal<A extends unknown[]>(signal: Signal<A>): Promise<A>;',
    'export function to_signal(source: GodotObject, signal: string): Promise<Variant[]>;',
    ...EDIT_DECLARATION,
    ...WORKER_DECLARATION,
    'export interface EvaluatedModules {',
    '\treadonly evaluated: readonly string[]; // res:// paths, sorted (the manifest\'s order)',
    '\treadonly failed: { readonly [path: string]: string }; // each module that threw, with its message',
    '}',
    '/**',
    ' * Evaluates every module of the manifest whose res:// path starts with one of the prefixes (a folder ending in \'/\', or',
    ' * a file), with import(), and resolves once all have settled. A module evaluated already (at start, as another\'s',
    ' * import, or by an earlier call) settles at once and is listed in evaluated too. A module that throws is reported',
    ' * with push_error, or quietly when typescript/modules/expected_to_fail lists it, and the rest still evaluate; the',
    ' * promise never rejects. A listed module the build doesn\'t have is skipped.',
    ' */',
    'export function evaluate_ahead(prefixes: readonly string[]): Promise<EvaluatedModules>;',
    '/**',
    ' * Adds a pack mounted with ProjectSettings.load_resource_pack: merges its scripts\' declarations, adds its modules to',
    ' * the manifest evaluate_ahead reads, and evaluates them as evaluate_ahead does. pack is the name of the .pck or .zip',
    ' * it was exported as, without the extension. Rejects, merging nothing, when no pack of that name is mounted, naming',
    ' * those that are, or when the pack doesn\'t fit this build: exported by another build of the extension, or against',
    ' * main modules that differ from this game\'s, naming each.',
    ' * scripts_url is the URL of the <pack>.scripts/ folder its web export wrote, absolute or relative to the page. Web',
    ' * builds require it, while native builds ignore it. workers_url is the URL of <pack>.workers/ on the web (defaulting',
    ' * to the sibling of a scripts_url ending in <pack>.scripts/, and ignored natively). Pack worker modules are not',
    ' * evaluated here; each runs when started with `new Worker(...)`.',
    ' */',
    'export function add_pack_modules(pack: string, options?: { readonly scripts_url?: string; readonly workers_url?: string }): Promise<EvaluatedModules>;',
    '}',
  ]
  return `${lines.join('\n')}\n`
}
