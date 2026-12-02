#include <cstring>
#include <vector>

#include <godot_cpp/godot.hpp>

#include "page.h"

namespace jsb::page {

namespace {

constexpr int32_t INITIAL_VALUES = 4096;    // doubles
constexpr int32_t INITIAL_BYTES = 1 << 16;  // strings (UTF-32) and packed arrays

alignas(8) int32_t table[AREA_TABLE_SIZE];
std::vector<double>* values = nullptr;
std::vector<uint8_t>* bytes = nullptr;

void publish() {
	table[AREA_VALUES] = static_cast<int32_t>(reinterpret_cast<intptr_t>(values->data()));
	table[AREA_VALUE_CAPACITY] = static_cast<int32_t>(values->size());
	table[AREA_BYTES] = static_cast<int32_t>(reinterpret_cast<intptr_t>(bytes->data()));
	table[AREA_BYTE_CAPACITY] = static_cast<int32_t>(bytes->size());
}

void ensure() {
	if (values != nullptr) return;
	values = new std::vector<double>(INITIAL_VALUES);
	bytes = new std::vector<uint8_t>(INITIAL_BYTES);
	publish();
}

}

int32_t* area_table() {
	ensure();
	return table;
}

double* values_area() {
	ensure();
	return values->data();
}

uint8_t* byte_area() {
	ensure();
	return bytes->data();
}

int32_t* side_results() {
	return table + AREA_SIDE;
}

// Growth keeps what is written: offsets into an area stay valid, its address does not.
void grow_values(int32_t doubles) {
	ensure();
	if (doubles <= static_cast<int32_t>(values->size())) return;
	values->resize(static_cast<size_t>(doubles) * 2);
	publish();
}

void grow_bytes(int32_t size) {
	ensure();
	if (size <= static_cast<int32_t>(bytes->size())) return;
	bytes->resize(static_cast<size_t>(size) * 2);
	publish();
}

int32_t put_text_at_start(const godot::String& text) {
	int32_t count = static_cast<int32_t>(text.length());
	grow_bytes(count * 4);
	if (count > 0) memcpy(byte_area(), text.ptr(), static_cast<size_t>(count) * 4);
	return count;
}

godot::String text_at(int32_t offset, int32_t count) {
	godot::String text;
	godot::gdextension_interface::string_new_with_utf32_chars_and_len(text._native_ptr(), reinterpret_cast<const char32_t*>(byte_area() + offset), count);
	return text;
}

}
