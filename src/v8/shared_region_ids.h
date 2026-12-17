#pragma once

#include <cstdint>

// Bit-packing helpers for shared-memory region ids and 64-bit atomic subscriber words (shared_memory_bridge.cpp).
// Header-only std types so test/native/ exercises it directly.
namespace jsb {

constexpr uint32_t REGION_SLOT_BITS = 6;
constexpr uint32_t REGION_SLOTS = 1u << REGION_SLOT_BITS;
constexpr uint32_t REGION_SUBSCRIBERS = 16; // max concurrent mappings of a single region across all workers
// Generations 1..(REGION_GENERATIONS - 1) fit in bits 6..29 of a positive non-zero int32_t.
constexpr uint32_t REGION_GENERATIONS = 1u << 24;

// Packs monotonically increasing `generation` with `slot` so recycled slots never reuse an earlier region id.
constexpr int32_t encode_region_id(uint32_t generation, uint32_t slot) {
	return static_cast<int32_t>(generation << REGION_SLOT_BITS | slot);
}

// Extracts the slot index [0, REGION_SLOTS) for any int32_t `id` (unsigned modulo avoids negative remainder UB).
constexpr uint32_t decode_region_slot(int32_t id) {
	return static_cast<uint32_t>(id) % REGION_SLOTS;
}

// Subscriber word layout: [63..32] positive region_id | [31] SUBSCRIBER_NOTIFIED | [30..0] wake_slot_index (< 65,536).
// Because valid region_ids are >= 64, a subscriber word of 0 always denotes an empty mapping slot.
constexpr uint64_t SUBSCRIBER_NOTIFIED = uint64_t(1) << 31;

constexpr uint64_t subscriber_word(int32_t region_id, uint32_t wake_index) {
	return uint64_t(static_cast<uint32_t>(region_id)) << 32 | wake_index;
}

constexpr int32_t subscriber_region(uint64_t word) {
	return static_cast<int32_t>(word >> 32);
}

constexpr uint32_t subscriber_wake_index(uint64_t word) {
	return static_cast<uint32_t>(word & (SUBSCRIBER_NOTIFIED - 1));
}

}
