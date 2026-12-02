#include "threads.h"

#include <mutex>
#include <thread>
#include <utility>
#include <vector>

namespace jsb {

namespace {

std::thread::id main_thread;
std::mutex releases_mutex;
std::vector<std::function<void()>> releases;

}

void set_main_thread() {
	main_thread = std::this_thread::get_id();
}

bool on_main_thread() {
	return std::this_thread::get_id() == main_thread;
}

void release_on_main_thread(std::function<void()> release) {
	std::lock_guard<std::mutex> lock(releases_mutex);
	releases.push_back(std::move(release));
}

void run_releases_on_main_thread() {
	for (;;) {
		std::vector<std::function<void()>> due;
		{
			std::lock_guard<std::mutex> lock(releases_mutex);
			if (releases.empty()) return;
			due.swap(releases);
		}
		for (std::function<void()>& release : due) release();
	}
}

}
