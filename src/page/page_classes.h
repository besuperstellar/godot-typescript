#pragma once

#include <cstdint>

#include <godot_cpp/variant/variant.hpp>

// The tables generator/emit-page.ts writes into the generated page/classes.gen.cpp, which the page's godot
// module (typescript/godot.js) numbers the same way.
namespace jsb::page {

constexpr int PAGE_UTILITY_ARGUMENTS_MAX = 16;

struct PageClass {
	const char* name;
	int parent; // index, -1 for Object
	bool ref_counted;
	bool instantiable;
};

// A utility function and how it crosses: each argument's and the result's Variant.Type, -1 for a Variant itself, and
// for the result -2 for none.
struct PageUtility {
	const char* name;
	uint32_t hash;
	int32_t returned;
	bool vararg;
	int32_t argument_count;
	int32_t arguments[PAGE_UTILITY_ARGUMENTS_MAX];
};

struct PageSingleton {
	const char* name;
	int class_index;
};

extern const PageClass classes[];
extern const int class_count;
extern const PageUtility utilities[];
extern const int utility_count;
extern const PageSingleton singletons[];
extern const int singleton_count;
// Stamped into godot.js too: the page refuses a godot.js from another generator run.
extern const char* const generator_hash;

godot::Variant struct_from_fields(int32_t type, const double* fields);
int32_t struct_to_fields(const godot::Variant& value, double* fields);

}
