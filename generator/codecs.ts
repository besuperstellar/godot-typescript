import type { ExtensionApiArgument, ExtensionApiValue } from '@besuperstellar/stellar-build/godot-api'
import type { ApiIndex } from './api.ts'

export type StructName =
  | 'Vector2'
  | 'Vector2i'
  | 'Vector3'
  | 'Vector3i'
  | 'Vector4'
  | 'Vector4i'
  | 'Color'
  | 'Quaternion'
  | 'Rect2'
  | 'Rect2i'
  | 'Plane'
  | 'AABB'
  | 'Transform2D'
  | 'Basis'
  | 'Transform3D'
  | 'Projection'

export type PackedName =
  | 'PackedByteArray'
  | 'PackedInt32Array'
  | 'PackedInt64Array'
  | 'PackedFloat32Array'
  | 'PackedFloat64Array'
  | 'PackedStringArray'
  | 'PackedVector2Array'
  | 'PackedVector3Array'
  | 'PackedVector4Array'
  | 'PackedColorArray'

export type Codec =
  | { readonly kind: 'bool' }
  | { readonly kind: 'int' }
  | { readonly kind: 'exactInteger' }
  | { readonly kind: 'float' }
  | { readonly kind: 'struct'; readonly struct: StructName }
  | { readonly kind: 'string' }
  | { readonly kind: 'stringName' }
  | { readonly kind: 'nodePath' }
  | { readonly kind: 'variant' }
  | { readonly kind: 'array' }
  | { readonly kind: 'dictionary' }
  | { readonly kind: 'callable' }
  | { readonly kind: 'rid' }
  | { readonly kind: 'typedArray'; readonly element: string }
  | { readonly kind: 'objectTypedArray'; readonly className: string }
  | { readonly kind: 'packed'; readonly packed: PackedName }
  | { readonly kind: 'object' }

export interface ValuePlace {
  readonly className?: string
  readonly methodName: string
  readonly argumentName?: string
}

type StructField = readonly [cppField: string, jsField: string]

const XYZ = ['x', 'y', 'z']
const XYZW = ['x', 'y', 'z', 'w']

function basisFields(prefix: string): StructField[] {
  return [0, 1, 2].flatMap(row =>
    XYZ.map((column): StructField => [`${prefix}rows[${row}].${column}`, `${XYZ[row]}${column}`]),
  )
}

export const STRUCT_FIELDS: Readonly<Record<StructName, readonly StructField[]>> = {
  Vector2: [
    ['x', 'x'],
    ['y', 'y'],
  ],
  Vector2i: [
    ['x', 'x'],
    ['y', 'y'],
  ],
  Vector3: [
    ['x', 'x'],
    ['y', 'y'],
    ['z', 'z'],
  ],
  Vector3i: [
    ['x', 'x'],
    ['y', 'y'],
    ['z', 'z'],
  ],
  Vector4: [
    ['x', 'x'],
    ['y', 'y'],
    ['z', 'z'],
    ['w', 'w'],
  ],
  Vector4i: [
    ['x', 'x'],
    ['y', 'y'],
    ['z', 'z'],
    ['w', 'w'],
  ],
  Color: [
    ['r', 'r'],
    ['g', 'g'],
    ['b', 'b'],
    ['a', 'a'],
  ],
  Quaternion: [
    ['x', 'x'],
    ['y', 'y'],
    ['z', 'z'],
    ['w', 'w'],
  ],
  Rect2: [
    ['position.x', 'x'],
    ['position.y', 'y'],
    ['size.x', 'width'],
    ['size.y', 'height'],
  ],
  Rect2i: [
    ['position.x', 'x'],
    ['position.y', 'y'],
    ['size.x', 'width'],
    ['size.y', 'height'],
  ],
  Plane: [
    ['normal.x', 'x'],
    ['normal.y', 'y'],
    ['normal.z', 'z'],
    ['d', 'd'],
  ],
  AABB: [
    ['position.x', 'x'],
    ['position.y', 'y'],
    ['position.z', 'z'],
    ['size.x', 'width'],
    ['size.y', 'height'],
    ['size.z', 'depth'],
  ],
  Transform2D: [
    ['columns[0].x', 'xx'],
    ['columns[0].y', 'xy'],
    ['columns[1].x', 'yx'],
    ['columns[1].y', 'yy'],
    ['columns[2].x', 'ox'],
    ['columns[2].y', 'oy'],
  ],
  Basis: basisFields(''),
  Transform3D: [
    ...basisFields('basis.'),
    ['origin.x', 'ox'],
    ['origin.y', 'oy'],
    ['origin.z', 'oz'],
  ],
  Projection: [0, 1, 2, 3].flatMap(column =>
    XYZW.map((axis): StructField => [`columns[${column}].${axis}`, `c${column}${axis}`]),
  ),
}

const INTEGER_STRUCTS: ReadonlySet<StructName> = new Set([
  'Vector2i',
  'Vector3i',
  'Vector4i',
  'Rect2i',
])

export const PACKED_JS_TYPES: Readonly<Record<PackedName, string>> = {
  PackedByteArray: 'Uint8Array',
  PackedInt32Array: 'Int32Array',
  PackedInt64Array: 'BigInt64Array',
  PackedFloat32Array: 'Float32Array',
  PackedFloat64Array: 'Float64Array',
  PackedStringArray: 'string[]',
  PackedVector2Array: 'Vector2[]',
  PackedVector3Array: 'Vector3[]',
  PackedVector4Array: 'Vector4[]',
  PackedColorArray: 'Color[]',
}

// Godot's Variant.Type, in its order. generator/generate.ts checks it against extension_api.json.
export const VARIANT_TYPE_NAMES = [
  'Nil',
  'bool',
  'int',
  'float',
  'String',
  'Vector2',
  'Vector2i',
  'Rect2',
  'Rect2i',
  'Vector3',
  'Vector3i',
  'Transform2D',
  'Vector4',
  'Vector4i',
  'Plane',
  'Quaternion',
  'AABB',
  'Basis',
  'Transform3D',
  'Projection',
  'Color',
  'StringName',
  'NodePath',
  'RID',
  'Object',
  'Callable',
  'Signal',
  'Dictionary',
  'Array',
  'PackedByteArray',
  'PackedInt32Array',
  'PackedInt64Array',
  'PackedFloat32Array',
  'PackedFloat64Array',
  'PackedStringArray',
  'PackedVector2Array',
  'PackedVector3Array',
  'PackedColorArray',
  'PackedVector4Array',
]

export function variantTypeIndex(name: string): number {
  return VARIANT_TYPE_NAMES.indexOf(name)
}

// The name of a type's Variant.Type value: 'PackedVector2Array' is TYPE_PACKED_VECTOR2_ARRAY.
export function variantTypeConstant(name: string): string {
  const words = name.replace(/([a-z])([A-Z])/g, '$1_$2').replace(/([0-9])([A-Z][a-z])/g, '$1_$2')
  return `TYPE_${words.toUpperCase()}`
}

export function isStructName(name: string): name is StructName {
  return Object.hasOwn(STRUCT_FIELDS, name)
}

function isPackedName(name: string): name is PackedName {
  return Object.hasOwn(PACKED_JS_TYPES, name)
}

export function structFields(codec: Codec): readonly StructField[] {
  return codec.kind === 'struct' ? STRUCT_FIELDS[codec.struct] : []
}

export function flatArgumentCount(codec: Codec): number {
  return codec.kind === 'struct' ? STRUCT_FIELDS[codec.struct].length : 1
}

const ID_UTILITIES: ReadonlySet<string> = new Set(['instance_from_id', 'is_instance_id_valid'])
const UID_CLASS = 'ResourceUID'
const UID_RETURNS: ReadonlySet<string> = new Set(['ResourceLoader.get_resource_uid'])
const UID_ARGUMENTS: ReadonlySet<string> = new Set(['ResourceSaver.set_uid(uid)'])

function isObjectIdName(name: string): boolean {
  return name === 'id' || name.endsWith('_id')
}

export function isExactInteger(value: ExtensionApiValue, place: ValuePlace): boolean {
  if (value.type !== 'int') return false
  if (place.className === undefined) {
    return place.argumentName !== undefined && ID_UTILITIES.has(place.methodName)
  }
  if (place.className === UID_CLASS) return true
  const qualified = `${place.className}.${place.methodName}`
  const isUid =
    place.argumentName === undefined
      ? UID_RETURNS.has(qualified)
      : UID_ARGUMENTS.has(`${qualified}(${place.argumentName})`)
  return (
    isUid || (value.meta === 'uint64' && isObjectIdName(place.argumentName ?? place.methodName))
  )
}

function codecFromType(typeName: string, index: ApiIndex): Codec | undefined {
  if (typeName === 'bool') return { kind: 'bool' }
  if (typeName === 'int' || typeName.startsWith('enum::') || typeName.startsWith('bitfield::')) {
    return { kind: 'int' }
  }
  if (typeName === 'float') return { kind: 'float' }
  if (isStructName(typeName)) return { kind: 'struct', struct: typeName }
  if (typeName === 'String') return { kind: 'string' }
  if (typeName === 'StringName') return { kind: 'stringName' }
  if (typeName === 'NodePath') return { kind: 'nodePath' }
  if (typeName === 'Variant') return { kind: 'variant' }
  if (typeName === 'Array') return { kind: 'array' }
  if (typeName.startsWith('typedarray::')) {
    const element = typeName.slice('typedarray::'.length)
    if (index.boundClasses.has(element)) return { kind: 'objectTypedArray', className: element }
    if (VARIANT_TYPE_NAMES.includes(element)) return { kind: 'typedArray', element }
    return undefined
  }
  if (typeName === 'Dictionary' || typeName.startsWith('typeddictionary::'))
    return { kind: 'dictionary' }
  if (typeName === 'Callable') return { kind: 'callable' }
  if (typeName === 'RID') return { kind: 'rid' }
  if (isPackedName(typeName)) return { kind: 'packed', packed: typeName }
  if (index.boundClasses.has(typeName)) return { kind: 'object' }
  return undefined
}

export function codecFromValue(
  value: ExtensionApiValue,
  place: ValuePlace,
  index: ApiIndex,
): Codec | undefined {
  if (isExactInteger(value, place)) return { kind: 'exactInteger' }
  return codecFromType(value.type, index)
}

const MARSHALLER_KEYS: Readonly<Record<string, string>> = {
  bool: 'bool',
  int: 'int',
  exactInteger: 'exact_integer',
  float: 'float',
  string: 'string',
  stringName: 'string_name',
  nodePath: 'node_path',
  variant: 'variant',
  array: 'array',
  dictionary: 'dictionary',
  callable: 'callable',
  rid: 'rid',
  object: 'object',
}

export function marshallerKey(codec: Codec): string {
  switch (codec.kind) {
    case 'struct':
      return `struct:${codec.struct}`
    case 'packed':
      return `packed:${codec.packed}`
    case 'typedArray':
      return `typed_array:${codec.element}`
    case 'objectTypedArray':
      return `typed_array:object:${codec.className}`
    default:
      return MARSHALLER_KEYS[codec.kind] ?? codec.kind
  }
}

const CPP_TYPES: Readonly<Record<string, string>> = {
  bool: 'GDExtensionBool',
  int: 'int64_t',
  exactInteger: 'int64_t',
  float: 'double',
  string: 'godot::String',
  stringName: 'godot::StringName',
  nodePath: 'godot::NodePath',
  variant: 'godot::Variant',
  array: 'godot::Array',
  dictionary: 'godot::Dictionary',
  callable: 'godot::Callable',
  rid: 'godot::RID',
}

function cppType(codec: Codec): string {
  switch (codec.kind) {
    case 'struct':
      return `godot::${codec.struct}`
    case 'packed':
      return `godot::${codec.packed}`
    case 'typedArray':
    case 'objectTypedArray':
      return 'godot::Array'
    default:
      return CPP_TYPES[codec.kind] ?? ''
  }
}

function structCast(struct: StructName): string {
  if (struct === 'Color') return '(float)'
  return INTEGER_STRUCTS.has(struct) ? '(int32_t)' : '(real_t)'
}

export function decodeLines(
  codec: Codec,
  local: string,
  at: number,
  objectIndex: number,
): string[] {
  switch (codec.kind) {
    case 'bool':
      return [`GDExtensionBool ${local} = info[${at}]->BooleanValue(info.GetIsolate());`]
    case 'int':
    case 'exactInteger':
      return [`int64_t ${local} = integer_at(info, ${at});`]
    case 'float':
      return [`double ${local} = number_at(info, ${at});`]
    case 'struct': {
      const cast = structCast(codec.struct)
      return [
        `godot::${codec.struct} ${local};`,
        ...STRUCT_FIELDS[codec.struct].map(
          ([cppField], position) =>
            `${local}.${cppField} = ${cast}number_at(info, ${at + position});`,
        ),
      ]
    }
    case 'string':
      return [`const godot::String& ${local} = cached_string(info[${at}]);`]
    case 'stringName':
      return [`const godot::StringName& ${local} = cached_string_name(info[${at}]);`]
    case 'nodePath':
      return [`const godot::NodePath& ${local} = cached_node_path(info[${at}]);`]
    case 'object':
      return [
        `GDExtensionObjectPtr ${local} = nullptr;`,
        `if (!object_argument(info, ${at}, data->tags[${objectIndex}], ${local})) return;`,
      ]
    case 'variant':
      return [`godot::Variant ${local} = to_variant(info[${at}]);`]
    case 'array':
      return [`godot::Array ${local} = to_array(info[${at}]);`]
    case 'objectTypedArray':
      return [
        `godot::Array ${local} = to_typed_array(info[${at}], godot::Variant::OBJECT, "${codec.className}");`,
      ]
    case 'typedArray':
      return [
        `godot::Array ${local} = to_typed_array(info[${at}], (godot::Variant::Type)${VARIANT_TYPE_NAMES.indexOf(codec.element)}, "");`,
      ]
    case 'dictionary':
      return [`godot::Dictionary ${local} = to_dictionary(info[${at}]);`]
    case 'callable':
      return [`godot::Callable ${local} = to_callable(info[${at}]);`]
    case 'rid':
      return [`godot::RID ${local} = to_rid(info[${at}]);`]
    case 'packed':
      if (codec.packed === 'PackedInt64Array') {
        return [
          `godot::PackedInt64Array ${local};`,
          `if (!packed_int64_argument(info, ${at}, ${local})) return;`,
        ]
      }
      return [`godot::${codec.packed} ${local} = to_${codec.packed}(info[${at}]);`]
  }
}

const NATIVE_POINTER_KINDS: ReadonlySet<Codec['kind']> = new Set([
  'string',
  'stringName',
  'nodePath',
  'variant',
  'array',
  'dictionary',
  'callable',
  'packed',
  'typedArray',
  'objectTypedArray',
])

export function argumentPointer(codec: Codec, local: string): string {
  return NATIVE_POINTER_KINDS.has(codec.kind) ? `${local}._native_ptr()` : `&${local}`
}

export interface ReturnLines {
  readonly storage: string
  readonly storagePointer: string
  readonly after: readonly string[]
}

export function returnLines(codec: Codec | undefined): ReturnLines {
  if (codec === undefined) return { storage: '', storagePointer: 'nullptr', after: [] }
  switch (codec.kind) {
    case 'struct':
      return {
        storage: `godot::${codec.struct} r;`,
        storagePointer: '&r',
        after: STRUCT_FIELDS[codec.struct].map(
          ([cppField], position) => `scratch()[${position}] = (double)r.${cppField};`,
        ),
      }
    case 'bool':
      return {
        storage: 'GDExtensionBool r = 0;',
        storagePointer: '&r',
        after: ['info.GetReturnValue().Set(r != 0);'],
      }
    case 'int':
      return {
        storage: 'int64_t r = 0;',
        storagePointer: '&r',
        after: ['info.GetReturnValue().Set((double)r);'],
      }
    case 'exactInteger':
      return {
        storage: 'int64_t r = 0;',
        storagePointer: '&r',
        after: ['info.GetReturnValue().Set(v8::BigInt::New(info.GetIsolate(), r));'],
      }
    case 'float':
      return {
        storage: 'double r = 0;',
        storagePointer: '&r',
        after: ['info.GetReturnValue().Set(r);'],
      }
    case 'object':
      return {
        storage: 'GDExtensionObjectPtr r = nullptr;',
        storagePointer: '&r',
        after: ['info.GetReturnValue().Set(wrap(r, data->returns_reference));'],
      }
    default:
      return {
        storage: `${cppType(codec)} r;`,
        storagePointer: codec.kind === 'rid' ? '&r' : 'r._native_ptr()',
        after: ['info.GetReturnValue().Set(to_js(godot::Variant(r)));'],
      }
  }
}

const TS_TYPES: Readonly<Record<string, string>> = {
  bool: 'boolean',
  int: 'number',
  exactInteger: 'bigint',
  float: 'number',
  string: 'string',
  stringName: 'string',
  nodePath: 'string',
  variant: 'Variant',
  array: 'Variant[]',
  dictionary: 'Record<string, Variant>',
  callable: 'Callable',
  rid: 'RID',
}

const TYPED_ARRAY_ELEMENT_TS_TYPES: Readonly<Record<string, string>> = {
  String: 'string',
  StringName: 'string',
  NodePath: 'string',
  int: 'number',
  float: 'number',
  bool: 'boolean',
}

function isWideInteger(value: ExtensionApiValue): boolean {
  return value.type === 'int' && (value.meta === 'int64' || value.meta === 'uint64')
}

export function tsClassName(className: string, index: ApiIndex): string {
  if (className === 'Object') return 'GodotObject'
  return index.singletonClassNames.has(className) ? `${className}Class` : className
}

export function tsEnumName(typeName: string, index: ApiIndex): string | undefined {
  if (!typeName.startsWith('enum::')) return undefined
  const name = typeName.slice('enum::'.length)
  const dot = name.indexOf('.')
  if (dot === -1) return index.globalEnumNames.has(name) ? name : undefined
  const className = name.slice(0, dot)
  const enumName = name.slice(dot + 1)
  const isDeclared = index.boundClasses
    .get(className)
    ?.enums?.some(apiEnum => apiEnum.name === enumName)
  return isDeclared ? `${tsClassName(className, index)}.${enumName}` : undefined
}

export function tsTypeFromValue(value: ExtensionApiValue, place: ValuePlace, index: ApiIndex): string {
  const codec = codecFromValue(value, place, index)
  if (codec === undefined) return 'never'
  switch (codec.kind) {
    case 'struct':
      return codec.struct
    case 'packed':
      return PACKED_JS_TYPES[codec.packed]
    case 'objectTypedArray':
      return `${tsClassName(codec.className, index)}[]`
    case 'typedArray': {
      const element =
        TYPED_ARRAY_ELEMENT_TS_TYPES[codec.element] ??
        (isStructName(codec.element) || codec.element === 'RID' ? codec.element : 'Variant')
      return `${element}[]`
    }
    case 'object':
      return `${tsClassName(value.type, index)} | null`
    case 'int':
      if (place.argumentName !== undefined && isWideInteger(value)) return 'number | bigint'
      return tsEnumName(value.type, index) ?? 'number'
    default:
      return TS_TYPES[codec.kind] ?? 'never'
  }
}

const JS_RESERVED: ReadonlySet<string> = new Set(
  'break case catch class const continue debugger default delete do else enum export extends false finally for function if import in instanceof new null return super switch this throw true try typeof var void while with yield let static implements interface package private protected public await arguments eval'.split(
    ' ',
  ),
)

export function isJsReserved(name: string): boolean {
  return JS_RESERVED.has(name)
}

export function jsName(name: string): string {
  return JS_RESERVED.has(name) ? `${name}_` : name
}

export function jsonString(text: string): string {
  return JSON.stringify(text).replace(
    /[\u0080-\uffff]/g,
    character => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`,
  )
}

const PYTHON_FLOAT =
  /^[+-]?(?:(?:\d(?:_?\d)*)?\.\d(?:_?\d)*|\d(?:_?\d)*\.?)(?:[eE][+-]?\d(?:_?\d)*)?$|^[+-]?(?:inf|infinity|nan)$/i

function isFloatText(text: string): boolean {
  return PYTHON_FLOAT.test(text.trim())
}

const STRING_DEFAULT = /^(?:&|\^|NodePath\()?"(.*)"\)?$/
const STRUCT_DEFAULT_NUMBER = /^-?[0-9.e+-]+$|^-?inf$/
const TYPED_ARRAY_DEFAULT = /^Array\[.*\]\(\[\]\)$/
const PACKED_DEFAULT = /^Packed\w+Array\(\)$/
const EXACT_INTEGER_DEFAULT = /^-?\d+$/

function infinityText(text: string): string {
  if (text === 'inf') return 'Infinity'
  if (text === '-inf') return '-Infinity'
  return text
}

function structDefault(struct: StructName, value: string): string | undefined {
  const match = new RegExp(`^${struct}\\((.*)\\)$`).exec(value)
  if (match === null) return undefined
  const inside = match[1] ?? ''
  const numbers = inside.trim() ? inside.split(',').map(number => number.trim()) : []
  if (!numbers.every(number => STRUCT_DEFAULT_NUMBER.test(number))) return undefined
  if (numbers.length !== 0 && numbers.length !== STRUCT_FIELDS[struct].length) return undefined
  return `new V.${struct}(${numbers.map(infinityText).join(', ')})`
}

export function jsDefault(
  argument: ExtensionApiArgument,
  place: ValuePlace,
  index: ApiIndex,
): string | undefined {
  const value = argument.default_value
  if (value === undefined) return undefined
  const codec = codecFromValue(argument, place, index)
  const kind = codec?.kind
  if ((value === 'true' || value === 'false') && kind === 'bool') return value
  if (kind === 'exactInteger') return EXACT_INTEGER_DEFAULT.test(value) ? `${value}n` : undefined
  if (kind === 'int' || kind === 'float') {
    if (value === 'inf') return 'Infinity'
    if (value === '-inf') return '-Infinity'
    return isFloatText(value) ? value : undefined
  }
  if (kind === 'string' || kind === 'stringName' || kind === 'nodePath') {
    const match = STRING_DEFAULT.exec(value)
    return match === null ? undefined : jsonString(match[1] ?? '')
  }
  if (value === 'null') return 'null'
  if (codec === undefined) return undefined
  switch (codec.kind) {
    case 'struct':
      return structDefault(codec.struct, value)
    case 'array':
    case 'typedArray':
    case 'objectTypedArray':
      return value === '[]' || TYPED_ARRAY_DEFAULT.test(value) || value === 'Array()'
        ? '[]'
        : undefined
    case 'dictionary':
      return value === '{}' || value === 'Dictionary()' ? '{}' : undefined
    case 'callable':
      return value === 'Callable()' ? 'null' : undefined
    case 'rid':
      return value === 'RID()' ? 'null' : undefined
    case 'variant':
      if (isFloatText(value)) return value
      return value.startsWith('"') ? jsonString(value.slice(1, -1)) : undefined
    case 'packed': {
      if (!PACKED_DEFAULT.test(value)) return undefined
      const target = PACKED_JS_TYPES[codec.packed]
      return target.endsWith('[]') ? '[]' : `new ${target}(0)`
    }
    default:
      return undefined
  }
}
