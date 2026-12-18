#include "worker_wake.h"

#include <cerrno>
#include <ctime>
#include <limits>
#include <mutex>
#include <vector>

namespace jsb {

namespace {

using Clock = std::chrono::steady_clock;

constexpr uint32_t SLOTS_PER_CHUNK = 64;
constexpr uint32_t CHUNKS = 1024;

// Published with release semantics before handing out any slot index in the chunk, and never freed, so wake_slot_at
// reads lock-free.
std::atomic<WorkerWakeSlot*> chunks[CHUNKS] = {};

struct FreeSlots {
	std::mutex mutex;
	std::vector<uint32_t> indices;
	uint32_t made = 0;
};

// Intentionally leaked so worker destructors running during process exit never hit a destroyed mutex.
FreeSlots& free_slots() {
	static FreeSlots* slots = new FreeSlots();
	return *slots;
}

#if !defined(__APPLE__)
// Converts steady_clock `deadline` to an absolute CLOCK_MONOTONIC timespec, clamping overflow to time_t::max().
timespec monotonic_deadline(Clock::time_point deadline) {
	timespec now{};
	clock_gettime(CLOCK_MONOTONIC, &now);
	auto remaining = std::chrono::duration_cast<std::chrono::nanoseconds>(deadline - Clock::now()).count();
	if (remaining < 0) remaining = 0;
	constexpr time_t latest = std::numeric_limits<time_t>::max();
	time_t seconds = static_cast<time_t>(remaining / 1000000000);
	long nanoseconds = now.tv_nsec + static_cast<long>(remaining % 1000000000);
	if (nanoseconds >= 1000000000) {
		nanoseconds -= 1000000000;
		seconds += 1;
	}
	if (seconds > latest - now.tv_sec) return timespec{latest, 0};
	return timespec{now.tv_sec + seconds, nanoseconds};
}
#endif

}

WorkerWakeSlot::WorkerWakeSlot() noexcept {
#if defined(__APPLE__)
	semaphore = dispatch_semaphore_create(0);
#else
	sem_init(&semaphore, 0, 0);
#endif
}

void WorkerWakeSlot::signal() noexcept {
	if (signaled.exchange(true, std::memory_order_acq_rel)) return;
#if defined(__APPLE__)
	dispatch_semaphore_signal(semaphore);
#else
	sem_post(&semaphore);
#endif
}

// Must use an acquire RMW (`exchange`), not `store(false)`: a second `signal()` that saw `signaled == true` skipped
// posting to the semaphore, so only acquiring `signaled`'s RMW chain synchronizes with writes before that coalesced
// `signal()`.
void WorkerWakeSlot::taken() noexcept {
	signaled.exchange(false, std::memory_order_acq_rel);
}

void WorkerWakeSlot::wait() noexcept {
#if defined(__APPLE__)
	dispatch_semaphore_wait(semaphore, DISPATCH_TIME_FOREVER);
#else
	while (sem_wait(&semaphore) != 0 && errno == EINTR) {
	}
#endif
	taken();
}

bool WorkerWakeSlot::wait_until(Clock::time_point deadline) noexcept {
#if defined(__APPLE__)
	auto remaining = std::chrono::duration_cast<std::chrono::nanoseconds>(deadline - Clock::now()).count();
	if (dispatch_semaphore_wait(semaphore, dispatch_time(DISPATCH_TIME_NOW, remaining < 0 ? 0 : remaining)) != 0) return false;
#else
	timespec until = monotonic_deadline(deadline);
	int result;
#if defined(__ANDROID__)
	while ((result = sem_timedwait_monotonic_np(&semaphore, &until)) != 0 && errno == EINTR) {
	}
#else
	while ((result = sem_clockwait(&semaphore, CLOCK_MONOTONIC, &until)) != 0 && errno == EINTR) {
	}
#endif
	if (result != 0) return false;
#endif
	taken();
	return true;
}

WorkerWakeSlot* acquire_wake_slot() {
	FreeSlots& slots = free_slots();
	std::lock_guard<std::mutex> lock(slots.mutex);
	if (!slots.indices.empty()) {
		uint32_t index = slots.indices.back();
		slots.indices.pop_back();
		return wake_slot_at(index);
	}
	if (slots.made == SLOTS_PER_CHUNK * CHUNKS) return nullptr;
	uint32_t index = slots.made++;
	if (index % SLOTS_PER_CHUNK == 0) {
		WorkerWakeSlot* chunk = new WorkerWakeSlot[SLOTS_PER_CHUNK];
		for (uint32_t at = 0; at < SLOTS_PER_CHUNK; ++at) chunk[at].index = index + at;
		chunks[index / SLOTS_PER_CHUNK].store(chunk, std::memory_order_release);
	}
	return wake_slot_at(index);
}

void release_wake_slot(WorkerWakeSlot* slot) {
	if (slot == nullptr) return;
	FreeSlots& slots = free_slots();
	std::lock_guard<std::mutex> lock(slots.mutex);
	slots.indices.push_back(wake_slot_index(slot));
}

uint32_t wake_slot_index(const WorkerWakeSlot* slot) {
	return slot->index;
}

WorkerWakeSlot* wake_slot_at(uint32_t index) {
	return chunks[index / SLOTS_PER_CHUNK].load(std::memory_order_acquire) + index % SLOTS_PER_CHUNK;
}

}
