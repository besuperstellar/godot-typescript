#include <atomic>
#include <deque>
#include <cstring>
#include <vector>

#include <godot_cpp/godot.hpp>
#include <godot_cpp/templates/hash_map.hpp>
#include <godot_cpp/variant/array.hpp>
#include <godot_cpp/variant/callable.hpp>
#include <godot_cpp/variant/dictionary.hpp>
#include <godot_cpp/variant/rid.hpp>

#include "page.h"
#include "page_classes.h"

using godot::Array;
using godot::Callable;
using godot::Dictionary;
using godot::String;
using godot::StringName;
using godot::Variant;

namespace jsb::page {

namespace {

// The tags page.js reads besides Variant.Type's own values.
constexpr int32_t EXACT_INT = 102;      // [102, low 32 bits, high 32 bits]
constexpr int32_t HELD_CALLABLE = 125; // [125, id]
constexpr double SAFE_INTEGER = 9007199254740991.0;

int32_t struct_field_count(int32_t type) {
	switch (type) {
		case Variant::VECTOR2:
		case Variant::VECTOR2I: return 2;
		case Variant::VECTOR3:
		case Variant::VECTOR3I: return 3;
		case Variant::RECT2:
		case Variant::RECT2I:
		case Variant::VECTOR4:
		case Variant::VECTOR4I:
		case Variant::PLANE:
		case Variant::QUATERNION:
		case Variant::COLOR: return 4;
		case Variant::TRANSFORM2D:
		case Variant::AABB: return 6;
		case Variant::BASIS: return 9;
		case Variant::TRANSFORM3D: return 12;
		case Variant::PROJECTION: return 16;
		default: return 0;
	}
}

// ---- Names.
// Deques: an export holds a name by reference for its whole call, which can run JavaScript that interns more.
struct Names {
	godot::HashMap<StringName, int32_t> ids;
	std::deque<StringName> names;
	std::deque<Variant> variants;
};
Names* names = nullptr;

Names& name_table() {
	if (names == nullptr) names = new Names();
	return *names;
}

// ---- JavaScript functions held as Callables: the page's function id, and the page told when the last Callable of
// it is freed.
int callable_token = 0;
std::atomic<int64_t> page_functions_alive{0};

struct PageFunction {
	int32_t id;
};

void page_function_call(void* userdata, const GDExtensionConstVariantPtr* arguments, GDExtensionInt count, GDExtensionVariantPtr result, GDExtensionCallError* error) {
	error->error = GDEXTENSION_CALL_OK;
	int32_t id = static_cast<PageFunction*>(userdata)->id;
	{
		Writer writer;
		for (GDExtensionInt at = 0; at < count; ++at) writer.write(*static_cast<const Variant*>(arguments[at]));
	}
	if (typescript_page_invoke(id, static_cast<int32_t>(count)) != 1) return;
	Reader reader;
	Variant* out = static_cast<Variant*>(result);
	*out = reader.read();
}

void page_function_free(void* userdata) {
	page_functions_alive.fetch_sub(1, std::memory_order_relaxed);
	PageFunction* function = static_cast<PageFunction*>(userdata);
	typescript_page_release_function(function->id);
	delete function;
}

uint32_t page_function_hash(void* userdata) {
	return static_cast<uint32_t>(static_cast<PageFunction*>(userdata)->id) * 2654435761u;
}

GDExtensionBool page_function_equal(void* a, void* b) {
	return static_cast<PageFunction*>(a)->id == static_cast<PageFunction*>(b)->id;
}

GDExtensionBool page_function_less(void* a, void* b) {
	return static_cast<PageFunction*>(a)->id < static_cast<PageFunction*>(b)->id;
}

// ---- Godot Callables the page holds as functions.
std::vector<Callable>* held = nullptr;
std::vector<int32_t>* free_held = nullptr;

template <typename Packed, typename Element>
void put_packed(Writer& writer, int32_t tag, const Packed& packed) {
	int32_t count = static_cast<int32_t>(packed.size());
	int32_t size = count * static_cast<int32_t>(sizeof(Element));
	writer.byte_at = (writer.byte_at + 7) & ~7;
	grow_bytes(writer.byte_at + size);
	if (size > 0) memcpy(byte_area() + writer.byte_at, packed.ptr(), static_cast<size_t>(size));
	writer.put(tag);
	writer.put(writer.byte_at);
	writer.put(count);
	writer.byte_at += size;
}

template <typename Packed>
void put_packed_values(Writer& writer, int32_t tag, const Packed& packed) {
	writer.put(tag);
	writer.put(static_cast<double>(packed.size()));
	for (int64_t at = 0; at < packed.size(); ++at) writer.write(Variant(packed[at]));
}

template <typename Packed, typename Element>
Packed read_packed(Reader& reader) {
	int32_t offset = static_cast<int32_t>(reader.take());
	int32_t count = static_cast<int32_t>(reader.take());
	Packed packed;
	packed.resize(count);
	if (count > 0) memcpy(packed.ptrw(), byte_area() + offset, static_cast<size_t>(count) * sizeof(Element));
	return packed;
}

Array read_items(Reader& reader) {
	int32_t count = static_cast<int32_t>(reader.take());
	Array items;
	items.resize(count);
	for (int32_t at = 0; at < count; ++at) items[at] = reader.read();
	return items;
}

}

int32_t intern(const StringName& name) {
	Names& table = name_table();
	const int32_t* found = table.ids.getptr(name);
	if (found != nullptr) return *found;
	int32_t id = static_cast<int32_t>(table.names.size());
	table.ids.insert(name, id);
	table.names.push_back(name);
	table.variants.emplace_back(name);
	int32_t length = put_text_at_start(String(name));
	typescript_page_learn_name(id, length);
	return id;
}

// The page's own interning: it knows the text already.
int32_t intern_text(const String& text) {
	StringName name(text);
	Names& table = name_table();
	const int32_t* found = table.ids.getptr(name);
	if (found != nullptr) return *found;
	int32_t id = static_cast<int32_t>(table.names.size());
	table.ids.insert(name, id);
	table.names.push_back(name);
	table.variants.emplace_back(name);
	return id;
}

const StringName& name_of(int32_t id) {
	return name_table().names[static_cast<size_t>(id)];
}

const Variant& name_variant_of(int32_t id) {
	return name_table().variants[static_cast<size_t>(id)];
}

Callable page_function(int32_t id) {
	page_functions_alive.fetch_add(1, std::memory_order_relaxed);
	GDExtensionCallableCustomInfo2 info = {};
	info.callable_userdata = new PageFunction{id};
	info.token = &callable_token;
	info.call_func = page_function_call;
	info.free_func = page_function_free;
	info.hash_func = page_function_hash;
	info.equal_func = page_function_equal;
	info.less_than_func = page_function_less;
	Callable callable;
	godot::gdextension_interface::callable_custom_create2(callable._native_ptr(), &info);
	return callable;
}

int64_t page_function_count() {
	return page_functions_alive.load(std::memory_order_relaxed);
}

int32_t hold_callable(const Callable& callable) {
	if (held == nullptr) {
		held = new std::vector<Callable>(1);
		free_held = new std::vector<int32_t>();
	}
	int32_t id;
	if (!free_held->empty()) {
		id = free_held->back();
		free_held->pop_back();
	} else {
		id = static_cast<int32_t>(held->size());
		held->emplace_back();
	}
	(*held)[static_cast<size_t>(id)] = callable;
	return id;
}

bool held_callable(int32_t id, Callable& callable) {
	if (held == nullptr || id <= 0 || id >= static_cast<int32_t>(held->size())) return false;
	callable = (*held)[static_cast<size_t>(id)];
	return true;
}

void release_held_callable(int32_t id) {
	if (held == nullptr || id <= 0 || id >= static_cast<int32_t>(held->size())) return;
	(*held)[static_cast<size_t>(id)] = Callable();
	free_held->push_back(id);
}

void release_all_held_callables() {
	if (held == nullptr) return;
	held->clear();
	free_held->clear();
	delete names;
	names = nullptr;
}

void Writer::put(double value) {
	grow_values(at + 1);
	values_area()[at++] = value;
}

void Writer::put_text(int32_t tag, const String& value) {
	int32_t count = static_cast<int32_t>(value.length());
	byte_at = (byte_at + 3) & ~3;
	grow_bytes(byte_at + count * 4);
	if (count > 0) memcpy(byte_area() + byte_at, value.ptr(), static_cast<size_t>(count) * 4);
	put(tag);
	put(byte_at);
	put(count);
	byte_at += count * 4;
}

void Writer::write(const Variant& value) {
	int32_t type = static_cast<int32_t>(value.get_type());
	switch (value.get_type()) {
		case Variant::NIL: return put(Variant::NIL);
		case Variant::BOOL:
			put(type);
			return put(static_cast<bool>(value) ? 1 : 0);
		case Variant::INT: {
			int64_t integer = value;
			if (static_cast<double>(integer) <= SAFE_INTEGER && static_cast<double>(integer) >= -SAFE_INTEGER) {
				put(type);
				return put(static_cast<double>(integer));
			}
			put(EXACT_INT);
			put(static_cast<double>(static_cast<uint32_t>(static_cast<uint64_t>(integer) & 0xffffffffu)));
			return put(static_cast<double>(static_cast<int32_t>(integer >> 32)));
		}
		case Variant::FLOAT:
			put(type);
			return put(static_cast<double>(value));
		case Variant::STRING: return put_text(Variant::STRING, value);
		case Variant::STRING_NAME:
		case Variant::NODE_PATH: return put_text(Variant::STRING, value.stringify());
		case Variant::RID: {
			godot::RID rid = value;
			put(type);
			return put(static_cast<double>(rid.get_id()));
		}
		case Variant::OBJECT: {
			godot::Object* object = value;
			int32_t handle = object == nullptr ? 0 : object_result(object->_owner, false);
			put(type);
			put(handle);
			put(handle < 0 ? side_results()[0] : 0);
			return put(handle < 0 ? side_results()[1] : 0);
		}
		case Variant::CALLABLE: {
			Callable callable = value;
			void* userdata = godot::gdextension_interface::callable_custom_get_userdata(callable._native_ptr(), &callable_token);
			if (userdata != nullptr) {
				put(type);
				return put(static_cast<PageFunction*>(userdata)->id);
			}
			put(HELD_CALLABLE);
			return put(hold_callable(callable));
		}
		case Variant::DICTIONARY: {
			Dictionary dictionary = value;
			Array keys = dictionary.keys();
			put(type);
			put(static_cast<double>(keys.size()));
			for (int64_t at_key = 0; at_key < keys.size(); ++at_key) {
				write(keys[at_key]);
				write(dictionary[keys[at_key]]);
			}
			return;
		}
		case Variant::ARRAY: {
			Array array = value;
			put(type);
			put(static_cast<double>(array.size()));
			for (int64_t item = 0; item < array.size(); ++item) write(array[item]);
			return;
		}
		case Variant::PACKED_BYTE_ARRAY: return put_packed<godot::PackedByteArray, uint8_t>(*this, type, value);
		case Variant::PACKED_INT32_ARRAY: return put_packed<godot::PackedInt32Array, int32_t>(*this, type, value);
		case Variant::PACKED_INT64_ARRAY: return put_packed<godot::PackedInt64Array, int64_t>(*this, type, value);
		case Variant::PACKED_FLOAT32_ARRAY: return put_packed<godot::PackedFloat32Array, float>(*this, type, value);
		case Variant::PACKED_FLOAT64_ARRAY: return put_packed<godot::PackedFloat64Array, double>(*this, type, value);
		case Variant::PACKED_STRING_ARRAY: return put_packed_values(*this, type, godot::PackedStringArray(value));
		case Variant::PACKED_VECTOR2_ARRAY: return put_packed_values(*this, type, godot::PackedVector2Array(value));
		case Variant::PACKED_VECTOR3_ARRAY: return put_packed_values(*this, type, godot::PackedVector3Array(value));
		case Variant::PACKED_COLOR_ARRAY: return put_packed_values(*this, type, godot::PackedColorArray(value));
		case Variant::PACKED_VECTOR4_ARRAY: return put_packed_values(*this, type, godot::PackedVector4Array(value));
		default: break;
	}
	double fields[16];
	int32_t count = struct_to_fields(value, fields);
	if (count == 0) return put_text(Variant::STRING, value.stringify());
	put(type);
	for (int32_t field = 0; field < count; ++field) put(fields[field]);
}

double Reader::take() {
	return values_area()[at++];
}

Variant Reader::read() {
	int32_t tag = static_cast<int32_t>(take());
	switch (tag) {
		case Variant::NIL: return Variant();
		case Variant::BOOL: return Variant(take() != 0);
		case Variant::INT: return Variant(static_cast<int64_t>(take()));
		case EXACT_INT: {
			uint64_t low = static_cast<uint32_t>(take());
			int64_t high = static_cast<int64_t>(take());
			return Variant(static_cast<int64_t>((static_cast<uint64_t>(high) << 32) | low));
		}
		case Variant::FLOAT: return Variant(take());
		case Variant::STRING: {
			int32_t offset = static_cast<int32_t>(take());
			return Variant(text_at(offset, static_cast<int32_t>(take())));
		}
		case Variant::RID: {
			int64_t id = static_cast<int64_t>(take());
			godot::RID rid;
			memcpy(static_cast<void*>(&rid), &id, sizeof(id));
			return Variant(rid);
		}
		case Variant::OBJECT: {
			PageSlot* slot = slot_at(static_cast<int32_t>(take()));
			if (slot == nullptr || slot->owner == nullptr) return Variant();
			static GDExtensionVariantFromTypeConstructorFunc from_object = godot::gdextension_interface::get_variant_from_type_constructor(GDEXTENSION_VARIANT_TYPE_OBJECT);
			Variant out;
			GDExtensionObjectPtr owner = slot->owner;
			from_object(out._native_ptr(), &owner);
			return out;
		}
		case Variant::CALLABLE: return Variant(page_function(static_cast<int32_t>(take())));
		case HELD_CALLABLE: {
			Callable callable;
			held_callable(static_cast<int32_t>(take()), callable);
			return Variant(callable);
		}
		case Variant::DICTIONARY: {
			int32_t count = static_cast<int32_t>(take());
			Dictionary dictionary;
			for (int32_t entry = 0; entry < count; ++entry) {
				Variant key = read();
				dictionary[key] = read();
			}
			return dictionary;
		}
		case Variant::ARRAY: return Variant(read_items(*this));
		case Variant::PACKED_BYTE_ARRAY: return Variant(read_packed<godot::PackedByteArray, uint8_t>(*this));
		case Variant::PACKED_INT32_ARRAY: return Variant(read_packed<godot::PackedInt32Array, int32_t>(*this));
		case Variant::PACKED_INT64_ARRAY: return Variant(read_packed<godot::PackedInt64Array, int64_t>(*this));
		case Variant::PACKED_FLOAT32_ARRAY: return Variant(read_packed<godot::PackedFloat32Array, float>(*this));
		case Variant::PACKED_FLOAT64_ARRAY: return Variant(read_packed<godot::PackedFloat64Array, double>(*this));
		case Variant::PACKED_STRING_ARRAY: return Variant(godot::PackedStringArray(read_items(*this)));
		case Variant::PACKED_VECTOR2_ARRAY: return Variant(godot::PackedVector2Array(read_items(*this)));
		case Variant::PACKED_VECTOR3_ARRAY: return Variant(godot::PackedVector3Array(read_items(*this)));
		case Variant::PACKED_COLOR_ARRAY: return Variant(godot::PackedColorArray(read_items(*this)));
		case Variant::PACKED_VECTOR4_ARRAY: return Variant(godot::PackedVector4Array(read_items(*this)));
		default: break;
	}
	int32_t count = struct_field_count(tag);
	double fields[16] = {};
	for (int32_t field = 0; field < count; ++field) fields[field] = take();
	return struct_from_fields(tag, fields);
}

}
