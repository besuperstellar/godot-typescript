#pragma once

#include <functional>

// JavaScript runs on Godot's main thread only, captured when the extension initializes. Free of V8 includes.
namespace jsb {

// initialize_typescript, at MODULE_INITIALIZATION_LEVEL_SCENE, which Godot runs on its main thread.
void set_main_thread();
bool on_main_thread();

// Destroys `release` on the main thread, at the next Runtime::frame: off the main thread, an object owning V8
// handles is queued whole, since even moving a v8::Global calls into V8.
void release_on_main_thread(std::function<void()> release);
// Main thread: runs every queued release, including ones queued while it runs.
void run_releases_on_main_thread();

}
