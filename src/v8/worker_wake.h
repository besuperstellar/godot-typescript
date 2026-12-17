#pragma once

#include <atomic>
#include <chrono>
#include <cstdint>

#if defined(__APPLE__)
#include <dispatch/dispatch.h>
#else
#include <semaphore.h>
#endif

// Binary wake semaphores for sleeping worker threads. Uses std and OS primitives only so test/native/ builds it.
namespace jsb {

// Coalescing binary semaphore (count 0 or 1). `signal()` is lock-free and allocation-free so real-time audio threads
// can call it safely. Pool chunks are never freed, so a stale signal after a worker exits hits valid slot memory and
// at worst causes one spurious wake for the next worker assigned that slot.
class WorkerWakeSlot {
public:
	WorkerWakeSlot() noexcept;
	WorkerWakeSlot(const WorkerWakeSlot&) = delete;
	WorkerWakeSlot& operator=(const WorkerWakeSlot&) = delete;

	void signal() noexcept;
	void wait() noexcept;
	// Returns true when woken by a signal, or false on timeout.
	bool wait_until(std::chrono::steady_clock::time_point deadline) noexcept;

private:
	// True while a posted semaphore token has not yet been consumed by wait/wait_until; coalesces extra signal() calls.
	std::atomic<bool> signaled{false};
#if defined(__APPLE__)
	dispatch_semaphore_t semaphore;
#else
	sem_t semaphore;
#endif
	uint32_t index = 0; // pool index, assigned once when the slot's chunk is allocated
	void taken() noexcept;
	friend WorkerWakeSlot* acquire_wake_slot();
	friend uint32_t wake_slot_index(const WorkerWakeSlot* slot);
};

// Acquires an unused slot, or returns null when all 65,536 pool slots are active.
WorkerWakeSlot* acquire_wake_slot();
void release_wake_slot(WorkerWakeSlot* slot);
uint32_t wake_slot_index(const WorkerWakeSlot* slot);
// Looks up a previously acquired slot by index without locking.
WorkerWakeSlot* wake_slot_at(uint32_t index);

}
