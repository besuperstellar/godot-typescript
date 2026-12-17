#include "waking_platform.h"

#include <utility>

namespace jsb {

namespace {

// Wraps an isolate's default foreground TaskRunner and signals the worker's wake slot after every posted task.
class WakingTaskRunner final : public v8::TaskRunner {
public:
	WakingTaskRunner(std::shared_ptr<v8::TaskRunner> inner, std::shared_ptr<WorkerForegroundTasks> tasks, v8::Platform* clock) :
			inner(std::move(inner)), tasks(std::move(tasks)), clock(clock) {}

	bool IdleTasksEnabled() override { return inner->IdleTasksEnabled(); }
	bool NonNestableTasksEnabled() const override { return inner->NonNestableTasksEnabled(); }
	bool NonNestableDelayedTasksEnabled() const override { return inner->NonNestableDelayedTasksEnabled(); }

protected:
	void PostTaskImpl(std::unique_ptr<v8::Task> task, const v8::SourceLocation& location) override {
		inner->PostTask(std::move(task), location);
		tasks->wake->signal();
	}
	void PostNonNestableTaskImpl(std::unique_ptr<v8::Task> task, const v8::SourceLocation& location) override {
		inner->PostNonNestableTask(std::move(task), location);
		tasks->wake->signal();
	}
	void PostDelayedTaskImpl(std::unique_ptr<v8::Task> task, double delay_in_seconds, const v8::SourceLocation& location) override {
		inner->PostDelayedTask(std::move(task), delay_in_seconds, location);
		posted_delayed(delay_in_seconds);
	}
	void PostNonNestableDelayedTaskImpl(std::unique_ptr<v8::Task> task, double delay_in_seconds, const v8::SourceLocation& location) override {
		inner->PostNonNestableDelayedTask(std::move(task), delay_in_seconds, location);
		posted_delayed(delay_in_seconds);
	}
	void PostIdleTaskImpl(std::unique_ptr<v8::IdleTask> task, const v8::SourceLocation& location) override {
		inner->PostIdleTask(std::move(task), location);
		tasks->wake->signal();
	}

private:
	// Read the clock after inner->Post*DelayedTask so our recorded deadline is never earlier than libplatform's internal
	// deadline; otherwise the worker could wake slightly early and PumpMessageLoop would not yet see the task as due.
	void posted_delayed(double delay_in_seconds) {
		tasks->add_due(clock->MonotonicallyIncreasingTime() + delay_in_seconds);
		tasks->wake->signal();
	}

	const std::shared_ptr<v8::TaskRunner> inner;
	const std::shared_ptr<WorkerForegroundTasks> tasks;
	v8::Platform* const clock;
};

}

void WorkerForegroundTasks::add_due(double due) {
	std::lock_guard<std::mutex> lock(mutex);
	due_times.push(due);
}

std::optional<double> WorkerForegroundTasks::next_due(double pumped_at) {
	std::lock_guard<std::mutex> lock(mutex);
	while (!due_times.empty() && due_times.top() <= pumped_at) due_times.pop();
	if (due_times.empty()) return std::nullopt;
	return due_times.top();
}

WakingPlatform::WakingPlatform(std::unique_ptr<v8::Platform> default_platform) : default_platform(std::move(default_platform)) {}

std::shared_ptr<WorkerForegroundTasks> WakingPlatform::register_worker(v8::Isolate* isolate, WorkerWakeSlot* wake) {
	auto tasks = std::make_shared<WorkerForegroundTasks>(wake);
	std::lock_guard<std::mutex> lock(registrations_mutex);
	registrations.insert_or_assign(isolate, Registration{tasks, {}});
	return tasks;
}

void WakingPlatform::unregister_worker(v8::Isolate* isolate, const std::shared_ptr<WorkerForegroundTasks>& tasks) {
	std::lock_guard<std::mutex> lock(registrations_mutex);
	auto found = registrations.find(isolate);
	if (found != registrations.end() && found->second.tasks == tasks) registrations.erase(found);
}

v8::PageAllocator* WakingPlatform::GetPageAllocator() {
	return default_platform->GetPageAllocator();
}

v8::ThreadIsolatedAllocator* WakingPlatform::GetThreadIsolatedAllocator() {
	return default_platform->GetThreadIsolatedAllocator();
}

void WakingPlatform::OnCriticalMemoryPressure() {
	default_platform->OnCriticalMemoryPressure();
}

int WakingPlatform::NumberOfWorkerThreads() {
	return default_platform->NumberOfWorkerThreads();
}

std::shared_ptr<v8::TaskRunner> WakingPlatform::GetForegroundTaskRunner(v8::Isolate* isolate, v8::TaskPriority priority) {
	std::shared_ptr<v8::TaskRunner> inner_runner = default_platform->GetForegroundTaskRunner(isolate, priority);
	std::lock_guard<std::mutex> lock(registrations_mutex);
	auto found = registrations.find(isolate);
	if (found == registrations.end()) return inner_runner;
	std::shared_ptr<v8::TaskRunner>& runner = found->second.runners[static_cast<int>(priority)];
	if (runner == nullptr) runner = std::make_shared<WakingTaskRunner>(std::move(inner_runner), found->second.tasks, default_platform.get());
	return runner;
}

bool WakingPlatform::IdleTasksEnabled(v8::Isolate* isolate) {
	return default_platform->IdleTasksEnabled(isolate);
}

std::unique_ptr<v8::ScopedBlockingCall> WakingPlatform::CreateBlockingScope(v8::BlockingType blocking_type) {
	return default_platform->CreateBlockingScope(blocking_type);
}

double WakingPlatform::MonotonicallyIncreasingTime() {
	return default_platform->MonotonicallyIncreasingTime();
}

int64_t WakingPlatform::CurrentClockTimeMilliseconds() {
	return default_platform->CurrentClockTimeMilliseconds();
}

double WakingPlatform::CurrentClockTimeMillis() {
	return default_platform->CurrentClockTimeMillis();
}

double WakingPlatform::CurrentClockTimeMillisecondsHighResolution() {
	return default_platform->CurrentClockTimeMillisecondsHighResolution();
}

v8::Platform::StackTracePrinter WakingPlatform::GetStackTracePrinter() {
	return default_platform->GetStackTracePrinter();
}

v8::TracingController* WakingPlatform::GetTracingController() {
	return default_platform->GetTracingController();
}

void WakingPlatform::DumpWithoutCrashing() {
	default_platform->DumpWithoutCrashing();
}

v8::HighAllocationThroughputObserver* WakingPlatform::GetHighAllocationThroughputObserver() {
	return default_platform->GetHighAllocationThroughputObserver();
}

std::unique_ptr<v8::JobHandle> WakingPlatform::CreateJobImpl(v8::TaskPriority priority, std::unique_ptr<v8::JobTask> job_task, const v8::SourceLocation& location) {
	return default_platform->CreateJob(priority, std::move(job_task), location);
}

void WakingPlatform::PostTaskOnWorkerThreadImpl(v8::TaskPriority priority, std::unique_ptr<v8::Task> task, const v8::SourceLocation& location) {
	default_platform->PostTaskOnWorkerThread(priority, std::move(task), location);
}

void WakingPlatform::PostDelayedTaskOnWorkerThreadImpl(v8::TaskPriority priority, std::unique_ptr<v8::Task> task, double delay_in_seconds, const v8::SourceLocation& location) {
	default_platform->PostDelayedTaskOnWorkerThread(priority, std::move(task), delay_in_seconds, location);
}

}
