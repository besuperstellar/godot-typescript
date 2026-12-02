# Included through CMAKE_PROJECT_INCLUDE, after Emscripten's toolchain file has turned shared libraries off: lets
# add_library(SHARED) make the wasm32 side module Godot's dlink web templates load (godot-cpp's cmake/emsdkHack.cmake
# does the same for its own project). Does nothing in a native build.
if(EMSCRIPTEN)
  set_property(GLOBAL PROPERTY TARGET_SUPPORTS_SHARED_LIBS TRUE)
  set(CMAKE_SHARED_LIBRARY_CREATE_C_FLAGS "-sSIDE_MODULE=1")
  set(CMAKE_SHARED_LIBRARY_CREATE_CXX_FLAGS "-sSIDE_MODULE=1")
  set(CMAKE_SHARED_LIBRARY_SUFFIX ".wasm")
  set(CMAKE_STRIP FALSE)
  # Emscripten's toolchain says x86; godot-cpp names its web build after this.
  set(CMAKE_SYSTEM_PROCESSOR "wasm32")
endif()
