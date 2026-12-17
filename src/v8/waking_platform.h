#pragma once

#include <map>
#include <memory>
#include <mutex>
#include <optional>
#include <queue>
#include <vector>

#include <v8-platform.h>

#include "worker_wake.h"

// Wraps libplatform's default v8::Platform so foreground tasks posted by V8 to a worker isolate (such as
// Atomics.waitAsync timeouts or async WebAssembly compilation) wake that worker's sleeping thread.
namespace jsb {

// Tracks foreground tasks posted to one worker isolate: its wake slot and pending delayed-task deadlines.
class WorkerForegroundTasks {
public:
	explicit WorkerForegroundTasks(WorkerWakeSlot* wake) : wake(wake) {}

	WorkerWakeSlot* const wake;

	// Thread-safe; called from any V8 thread with `due` in MonotonicallyIncreasingTime() seconds.
	void add_due(double due);
	// Worker thread only: drops deadlines at or before `pumped_at` (captured before PumpMessageLoop) and returns the
	// earliest remaining deadline.
	std::optional<double> next_due(double pumped_at);

private:
	std::mutex mutex;
	std::priority_queue<double, std::vector<double>, std::greater<double>> due_times;
};

class WakingPlatform final : public v8::Platform {
public:
	explicit WakingPlatform(std::unique_ptr<v8::Platform> default_platform);

	// Returns the unwrapped libplatform instance required by v8::platform::PumpMessageLoop and NotifyIsolateShutdown.
	v8::Platform* inner() const { return default_platform.get(); }

	// Must run between Isolate::Allocate and Isolate::Initialize, because V8 caches GetForegroundTaskRunner results
	// during Isolate::Initialize.
	std::shared_ptr<WorkerForegroundTasks> register_worker(v8::Isolate* isolate, WorkerWakeSlot* wake);
	// Removes `tasks` after Isolate::Dispose; checks `tasks` identity in case a new isolate reused the same address.
	void unregister_worker(v8::Isolate* isolate, const std::shared_ptr<WorkerForegroundTasks>& tasks);

	v8::PageAllocator* GetPageAllocator() override;
	v8::ThreadIsolatedAllocator* GetThreadIsolatedAllocator() override;
	void OnCriticalMemoryPressure() override;
	int NumberOfWorkerThreads() override;
	std::shared_ptr<v8::TaskRunner> GetForegroundTaskRunner(v8::Isolate* isolate, v8::TaskPriority priority) override;
	bool IdleTasksEnabled(v8::Isolate* isolate) override;
	std::unique_ptr<v8::ScopedBlockingCall> CreateBlockingScope(v8::BlockingType blocking_type) override;
	double MonotonicallyIncreasingTime() override;
	int64_t CurrentClockTimeMilliseconds() override;
	double CurrentClockTimeMillis() override;
	double CurrentClockTimeMillisecondsHighResolution() override;
	StackTracePrinter GetStackTracePrinter() override;
	v8::TracingController* GetTracingController() override;
	void DumpWithoutCrashing() override;
	v8::HighAllocationThroughputObserver* GetHighAllocationThroughputObserver() override;

protected:
	std::unique_ptr<v8::JobHandle> CreateJobImpl(v8::TaskPriority priority, std::unique_ptr<v8::JobTask> job_task, const v8::SourceLocation& location) override;
	void PostTaskOnWorkerThreadImpl(v8::TaskPriority priority, std::unique_ptr<v8::Task> task, const v8::SourceLocation& location) override;
	void PostDelayedTaskOnWorkerThreadImpl(v8::TaskPriority priority, std::unique_ptr<v8::Task> task, double delay_in_seconds, const v8::SourceLocation& location) override;

private:
	static constexpr int PRIORITIES = static_cast<int>(v8::TaskPriority::kMaxPriority) + 1;
	struct Registration {
		std::shared_ptr<WorkerForegroundTasks> tasks;
		std::shared_ptr<v8::TaskRunner> runners[PRIORITIES];
	};

	std::unique_ptr<v8::Platform> default_platform;
	std::mutex registrations_mutex;
	std::map<v8::Isolate*, Registration> registrations;
};

}
