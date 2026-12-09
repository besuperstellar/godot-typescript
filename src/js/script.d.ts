type Ctor<T = object> = abstract new (...args: any[]) => T;
/** One declaration of script(): a property, a signal, an onready node or a group. T is the field's type. */
export interface Entry<T, Access extends 'field' | 'readonly' = 'field'> {
	readonly kind: 'property' | 'signal' | 'onready' | 'group';
	readonly __type?: T;
	readonly __access?: Access;
}
export type Declarations = Record<string, Entry<unknown, 'field' | 'readonly'>>;
type TypeOf<E> = E extends Entry<infer T, any> ? T : never;
type IsReadonly<E> = E extends Entry<any, 'readonly'> ? true : false;
/** The fields script()'s declarations give an instance: a signal's field is readonly. */
export type Fields<D> = { -readonly [K in keyof D as IsReadonly<D[K]> extends true ? never : K]: TypeOf<D[K]> } & {
	readonly [K in keyof D as IsReadonly<D[K]> extends true ? K : never]: TypeOf<D[K]>;
};
export interface Flags { tool?: boolean; icon?: string; abstract?: boolean }
/** What `tool: true` adds to an instance: editor_interface, the EditorInterface singleton in the editor and null in a game. */
export type ToolScriptMembers<F> = F extends { readonly tool: true } ? { readonly editor_interface: EditorInterfaceClass | null } : {};
/** The class script() returns. Its base's static rpc and buttons are left out, so a subclass declares its own. */
export type ScriptClass<B extends Ctor<GodotObject>, D, F = {}> =
	(abstract new (...args: ConstructorParameters<B>) => InstanceType<B> & Fields<D> & ToolScriptMembers<F>) & Omit<B, 'prototype' | 'rpc' | 'buttons'>;
/** `class Player extends script(Node2D, { speed: inspect(120) }) {}`: the class to extend, with its declarations. */
export function script<B extends Ctor<GodotObject>, const D extends Declarations, const F extends Flags = {}>(base: B, declarations: D, flags?: F): ScriptClass<B, D, F>;

/** What a default may be: Variant without GodotObject and Callable, through arrays and records. */
export type DefaultValue =
	| null | boolean | number | bigint | string
	| Vector2 | Vector2i | Vector3 | Vector3i | Vector4 | Vector4i | Color | Rect2 | Rect2i | Transform2D | Transform3D
	| Basis | Quaternion | Plane | AABB | Projection | RID
	| Uint8Array | Int32Array | BigInt64Array | Float32Array | Float64Array
	| readonly DefaultValue[] | { readonly [key: string]: DefaultValue } | Map<DefaultValue, DefaultValue>;

/** A type for a signal argument: int, float, string, bool. */
export interface Token<T> { readonly type: number; readonly __type?: T }
/** A default with the type and hint it forces: int(3), enumerated(…), array(Class). */
export interface TypedDefault<T> { readonly type: number; readonly hint: number; readonly hint_string: string; readonly default: T }
export const int: Token<number> & ((value?: number) => TypedDefault<number>);
export const float: Token<number>;
export const string: Token<string>;
export const bool: Token<boolean>;
export type ResourcePath = `res://${string}` | `uid://${string}`;
export interface InspectOptions<T> { readonly default?: T }
export type RangeHint = 'or_greater' | 'or_less' | 'exp' | 'radians_as_degrees' | 'degrees' | 'hide_control' | 'prefer_slider' | `suffix:${string}`;
export function array<T extends Resource | Node>(type: abstract new (...args: never[]) => T): TypedDefault<T[]>;
export function enumerated<const E extends { readonly [name: string]: number | string }>(values: E, value?: Extract<E[keyof E], number>): TypedDefault<Extract<E[keyof E], number>>;

/** A resource picker, null unless its default names the resource's path; or a node picker, null until a scene sets it. */
export function inspect<T extends Resource>(type: abstract new (...args: never[]) => T, options?: { readonly default?: ResourcePath | null }): Entry<T | null>;
export function inspect<T extends Node>(type: abstract new (...args: never[]) => T): Entry<T | null>;
export function inspect(value: number): Entry<number>;
export function inspect(value: string): Entry<string>;
export function inspect(value: boolean): Entry<boolean>;
export function inspect<T>(value: TypedDefault<T>): Entry<T>;
export function inspect<T extends DefaultValue>(value: T): Entry<T>;
export function inspect_range(min: number, max: number, ...rest: [step?: number, ...hints: RangeHint[]] | [options: InspectOptions<number | TypedDefault<number>>] | [step: number, ...hints: RangeHint[], options: InspectOptions<number | TypedDefault<number>>]): Entry<number>;
type ValuedName = `${string}:${number}`;
/** Names with a value ('Walk:0', GDScript's Name:N) make an int enum; plain names a String of one of them. */
export function inspect_enum<const N extends string[]>(...names: N): Entry<[Extract<N[number], ValuedName>] extends [never] ? N[number] : number>;
export function inspect_enum<const N extends string[]>(...names: [...N, { readonly default: [Extract<N[number], ValuedName>] extends [never] ? N[number] : never }]): Entry<N[number]>;
export function inspect_enum<const N extends string[]>(...names: [...N, { readonly default: number }]): Entry<number>;
export function inspect_file(...filters: [...filters: string[]] | [...filters: string[], options: InspectOptions<string>]): Entry<string>;
export function inspect_file_path(...filters: [...filters: string[]] | [...filters: string[], options: InspectOptions<string>]): Entry<string>;
export function inspect_global_file(...filters: [...filters: string[]] | [...filters: string[], options: InspectOptions<string>]): Entry<string>;
export function inspect_dir(options?: InspectOptions<string>): Entry<string>;
export function inspect_global_dir(options?: InspectOptions<string>): Entry<string>;
export function inspect_multiline(...hints: [...hints: string[]] | [...hints: string[], options: InspectOptions<string>]): Entry<string>;
export function inspect_multiline(...hints: [...hints: string[], options: { readonly default: { [key: string]: DefaultValue } }]): Entry<{ [key: string]: DefaultValue }>;
export function inspect_placeholder(placeholder: string, options?: InspectOptions<string>): Entry<string>;
export function inspect_exp_easing(...hints: [...hints: ('attenuation' | 'positive_only')[]] | [...hints: ('attenuation' | 'positive_only')[], options: InspectOptions<number>]): Entry<number>;
export function inspect_color_no_alpha(options?: InspectOptions<Color>): Entry<Color>;
export function inspect_node_path(...types: [...types: (string | (abstract new (...args: never[]) => Node))[]] | [...types: (string | (abstract new (...args: never[]) => Node))[], options: InspectOptions<string>]): Entry<string>;
export function inspect_flags(...names: [...names: string[]] | [...names: string[], options: InspectOptions<number>]): Entry<number>;
export function inspect_flags_2d_render(options?: InspectOptions<number>): Entry<number>;
export function inspect_flags_2d_physics(options?: InspectOptions<number>): Entry<number>;
export function inspect_flags_2d_navigation(options?: InspectOptions<number>): Entry<number>;
export function inspect_flags_3d_render(options?: InspectOptions<number>): Entry<number>;
export function inspect_flags_3d_physics(options?: InspectOptions<number>): Entry<number>;
export function inspect_flags_3d_navigation(options?: InspectOptions<number>): Entry<number>;
export function inspect_flags_avoidance(options?: InspectOptions<number>): Entry<number>;
/** Saved in scenes but not shown in the inspector. */
export function inspect_storage(options: { readonly default: number }): Entry<number>;
export function inspect_storage(options: { readonly default: string }): Entry<string>;
export function inspect_storage(options: { readonly default: boolean }): Entry<boolean>;
export function inspect_storage<T>(options: { readonly default: TypedDefault<T> }): Entry<T>;
export function inspect_storage<T extends DefaultValue>(options: { readonly default: T }): Entry<T>;
export function inspect_custom(hint: number, hint_string: string, ...rest: [options: { readonly default: number }] | [usage: number, options: { readonly default: number }]): Entry<number>;
export function inspect_custom(hint: number, hint_string: string, ...rest: [options: { readonly default: string }] | [usage: number, options: { readonly default: string }]): Entry<string>;
export function inspect_custom(hint: number, hint_string: string, ...rest: [options: { readonly default: boolean }] | [usage: number, options: { readonly default: boolean }]): Entry<boolean>;
export function inspect_custom<T>(hint: number, hint_string: string, ...rest: [options: { readonly default: TypedDefault<T> }] | [usage: number, options: { readonly default: TypedDefault<T> }]): Entry<T>;
export function inspect_custom<T extends DefaultValue>(hint: number, hint_string: string, ...rest: [options: { readonly default: T }] | [usage: number, options: { readonly default: T }]): Entry<T>;
/** The node at `path`, set just before _ready. */
export function onready(path: string): Entry<Node>;
export function onready<T extends Node>(path: string, type: abstract new (...args: never[]) => T): Entry<T>;

type SignalArgument = string | readonly [name: string, type: Token<unknown> | (abstract new (...args: never[]) => unknown)];
type ArgumentType<A> = A extends string ? Variant
	: A extends readonly [string, infer X] ? (X extends Token<infer T> ? T : X extends abstract new (...args: never[]) => infer I ? I : never)
	: never;
/** A signal, each argument [name, type] or a bare name for a Variant. Its field holds the Signal and can't be assigned. */
export function signal<const A extends readonly SignalArgument[]>(...args: A): Entry<Signal<{ -readonly [I in keyof A]: ArgumentType<A[I]> }>, 'readonly'>;

/** An inspector group holding the declarations given; a prefix shortens their names in it. */
export function group<const D extends Declarations>(name: string, prefix: string, declarations: D): D;
export function group<const D extends Declarations>(name: string, declarations: D): D;
export function subgroup<const D extends Declarations>(name: string, prefix: string, declarations: D): D;
export function subgroup<const D extends Declarations>(name: string, declarations: D): D;
export function category<const D extends Declarations>(name: string, declarations: D): D;

type Methods<T> = { [K in keyof T]: T[K] extends (...args: any[]) => any ? K : never }[keyof T];
export interface RpcConfig {
	mode?: 'authority' | 'any_peer';
	sync?: 'call_remote' | 'call_local';
	transfer?: 'reliable' | 'unreliable' | 'unreliable_ordered';
	channel?: number;
}
/** `static rpc = { shoot: { mode: 'any_peer' } } satisfies Rpcs<Gunner>`: GDScript's @rpc, per method. */
export type Rpcs<T> = Partial<Record<Methods<T>, RpcConfig>>;
export interface ToolButton<T> { text: string; icon?: string; press: Methods<T> }
/** `static buttons = { reload: { text: 'Reload', press: 'reload' } } satisfies ToolButtons<Gunner>`, in a tool script. */
export type ToolButtons<T> = Record<string, ToolButton<T>>;
