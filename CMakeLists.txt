cmake_minimum_required(VERSION 3.24)
# The released library loads on macOS 12 or later (docs/contributing.md, "Platforms"); unset, the dylib takes the
# building Mac's own macOS as its minimum. Read only before project(). FORCE, because a
# build folder configured before this line holds an empty entry that a plain CACHE set leaves alone; a -D still wins.
if(NOT CMAKE_OSX_DEPLOYMENT_TARGET)
  set(CMAKE_OSX_DEPLOYMENT_TARGET "12.0" CACHE STRING "The oldest macOS the library loads on" FORCE)
endif()
# Under Emscripten (the web preset) this file lets add_library(SHARED) make the wasm32 side module Godot's dlink web
# templates load; natively it does nothing.
set(CMAKE_PROJECT_INCLUDE "${CMAKE_CURRENT_LIST_DIR}/cmake/emscripten_side_module.cmake")
project(typescript LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_POSITION_INDEPENDENT_CODE ON)
set(V8_INCLUDE_DIR "" CACHE PATH "V8's headers; with V8_LIBRARY, replaces the download")
set(V8_LIBRARY "" CACHE FILEPATH "A static library holding V8 (and ICU, unless V8_ICU is OFF)")
option(V8_ICU "Hand ICU the small (English) data built into the library, for \\p{...} and Intl" ON)
option(TYPESCRIPT_V8_INSPECTOR "Link V8's inspector and serve the Chrome DevTools Protocol when a run passes --inspect" ON)
set(V8_LIBNODE_VERSION "24.21.0")
set(V8_LIBNODE_SHA256 "f8c3cc7fe5174f598a56e41665ff0fbae7e5fcd04fd63318ee3afaf7fda4fa7d")
set(V8_LIBNODE_URL "https://public-assets.dev.learnwithloomi.com/native-libraries/libnode/${V8_LIBNODE_SHA256}/libnode.zip"
  CACHE STRING "Where libnode.zip (V8 and ICU) is downloaded from; its SHA-256 must be V8_LIBNODE_SHA256")
# Node's LICENSE, which covers V8 and ICU, kept beside libnode.zip; a release ships it as licenses/node-LICENSE.
set(V8_LIBNODE_LICENSE_SHA256 "5888dbb9a1d2b18f2c3e6c5f6af1b39de658372b402a0577b002777f14c62ace")
set(V8_LIBNODE_LICENSE_URL "https://public-assets.dev.learnwithloomi.com/native-libraries/libnode/${V8_LIBNODE_SHA256}/LICENSE"
  CACHE STRING "Where Node's LICENSE for libnode.zip is downloaded from; its SHA-256 must be V8_LIBNODE_LICENSE_SHA256")
# The downloads every checkout shares (libnode, amaro's package, Emscripten, the debugger test's adapter); the Makefile
# exports the same folder as TYPESCRIPT_CACHE_DIR for its scripts.
if(DEFINED ENV{XDG_CACHE_HOME} AND NOT "$ENV{XDG_CACHE_HOME}" STREQUAL "")
  set(TYPESCRIPT_DEFAULT_CACHE_DIR "$ENV{XDG_CACHE_HOME}/godot-typescript")
else()
  set(TYPESCRIPT_DEFAULT_CACHE_DIR "$ENV{HOME}/.cache/godot-typescript")
endif()
set(TYPESCRIPT_CACHE_DIR "${TYPESCRIPT_DEFAULT_CACHE_DIR}" CACHE PATH "The downloads every checkout shares")
set(V8_LIBNODE_CACHE_DIR "${TYPESCRIPT_CACHE_DIR}/libnode" CACHE PATH
  "The folder holding libnode.zip at <SHA-256>/libnode.zip; empty keeps it in this build folder")
# The generator's output, shared by every build of this checkout (generator/generate.ts rewrites only changed files).
set(TYPESCRIPT_GENERATED_DIR "${CMAKE_CURRENT_SOURCE_DIR}/build/intermediate/generated")

# The JavaScript engine behind the seam (src/shared/ calls it): V8 natively, the browser's own engine on the web, where
# there is no V8 to choose.
if(EMSCRIPTEN)
  set(TYPESCRIPT_ENGINE "page")
else()
  set(TYPESCRIPT_ENGINE "v8")
endif()

find_program(NODE_EXECUTABLE node REQUIRED)
execute_process(COMMAND "${NODE_EXECUTABLE}" --version OUTPUT_VARIABLE NODE_VERSION OUTPUT_STRIP_TRAILING_WHITESPACE)
string(REGEX REPLACE "^v" "" NODE_VERSION "${NODE_VERSION}")
if(NODE_VERSION VERSION_LESS 24)
  message(FATAL_ERROR "Building godot-typescript requires Node 24 or later; "
    "${NODE_EXECUTABLE} is ${NODE_VERSION} (brew install node)")
endif()

set(STELLAR_BUILD "${CMAKE_SOURCE_DIR}/node_modules/.bin/stellar-build")
if(NOT EXISTS "${STELLAR_BUILD}")
  message(FATAL_ERROR "${STELLAR_BUILD} is missing: run make node_modules")
endif()
# Master commit after 10.0.0-stable: 10.0.0-stable lacks godot-cpp #2073 (Variant self-assignment memory corruption)
# and #2066 (hidden libstdc++ symbols on Linux).
set(GODOT_CPP_ENTRY "godot-cpp-2bb1acf6")
# Re-run CMake configure when pinned-files.json changes, so godot-cpp and Godot API paths update.
set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS "${CMAKE_SOURCE_DIR}/pinned-files.json")
function(stellar_build variable)
  execute_process(
    COMMAND "${NODE_EXECUTABLE}" "${STELLAR_BUILD}" ${ARGN} --lock "${CMAKE_SOURCE_DIR}/pinned-files.json"
    WORKING_DIRECTORY "${CMAKE_SOURCE_DIR}"
    RESULT_VARIABLE result
    OUTPUT_VARIABLE output
    ERROR_VARIABLE error
    OUTPUT_STRIP_TRAILING_WHITESPACE)
  if(NOT result EQUAL 0)
    list(JOIN ARGN " " arguments)
    message(FATAL_ERROR "stellar-build ${arguments} exited with ${result}:\n${error}")
  endif()
  set(${variable} "${output}" PARENT_SCOPE)
endfunction()
stellar_build(GODOT_CPP_FETCHED fetch ${GODOT_CPP_ENTRY})
message(STATUS "${GODOT_CPP_ENTRY}: ${GODOT_CPP_FETCHED}")
stellar_build(GODOT_CPP_SOURCE pinned-path ${GODOT_CPP_ENTRY})
# Dumps the pinned Godot editor's API on cache miss and returns its cache directory.
stellar_build(GODOT_API_DIR godot api)

if(EMSCRIPTEN)
  # Godot's web export without threads loads only a side module built without them. One file serves both web
  # templates, debug and release, as one native library does.
  set(GODOTCPP_THREADS OFF CACHE BOOL "godot-cpp with threads; the web side is single-threaded")
  set(GODOTCPP_TARGET "template_release" CACHE STRING "godot-cpp's build target")
endif()
# FORCE overwrites cached paths when pinned-files.json moves to a new Godot build.
set(GODOTCPP_CUSTOM_API_FILE "${GODOT_API_DIR}/extension_api.json" CACHE FILEPATH
  "The pinned Godot editor's extension_api.json, from stellar-build godot api" FORCE)
set(GODOTCPP_GDEXTENSION_DIR "${GODOT_API_DIR}" CACHE PATH
  "The folder holding the pinned Godot editor's gdextension_interface.json, from stellar-build godot api" FORCE)
add_subdirectory("${GODOT_CPP_SOURCE}" godot-cpp)
# An addon ships the licences of what the library links; godot-cpp's comes with its source.
configure_file("${GODOT_CPP_SOURCE}/LICENSE.md" "${CMAKE_BINARY_DIR}/licenses/godot-cpp-LICENSE" COPYONLY)

if(EMSCRIPTEN)
  set(TARGET_PLATFORM "web")
elseif(APPLE AND CMAKE_SYSTEM_NAME STREQUAL "iOS")
  set(TARGET_PLATFORM "ios")
elseif(APPLE)
  set(TARGET_PLATFORM "macos")
elseif(ANDROID)
  set(TARGET_PLATFORM "android")
elseif(WIN32)
  set(TARGET_PLATFORM "windows")
else()
  set(TARGET_PLATFORM "linux")
endif()
if(EMSCRIPTEN)
  set(TARGET_ARCH "wasm32")
elseif(CMAKE_SYSTEM_PROCESSOR MATCHES "^(arm64|aarch64|ARM64)$" OR CMAKE_ANDROID_ARCH_ABI STREQUAL "arm64-v8a")
  set(TARGET_ARCH "arm64")
else()
  set(TARGET_ARCH "x64")
endif()

file(GLOB TYPESCRIPT_GENERATOR CONFIGURE_DEPENDS generator/*.ts)
set(TYPESCRIPT_GENERATED
  "${TYPESCRIPT_GENERATED_DIR}/marshallers.gen.cpp"
  "${TYPESCRIPT_GENERATED_DIR}/classes.gen.cpp"
  "${TYPESCRIPT_GENERATED_DIR}/layer.gen.cpp"
  "${TYPESCRIPT_GENERATED_DIR}/dependency_sources.gen.cpp")
set(TYPESCRIPT_GENERATED_PAGE
  "${TYPESCRIPT_GENERATED_DIR}/page/classes.gen.cpp"
  "${TYPESCRIPT_GENERATED_DIR}/page/exports.gen.cpp"
  "${TYPESCRIPT_GENERATED_DIR}/page/godot.gen.js")
# One run writes every generated file; each engine compiles its own. generator/emit-dependency-sources.ts hashes the
# last three sources.
add_custom_command(
  OUTPUT ${TYPESCRIPT_GENERATED} ${TYPESCRIPT_GENERATED_PAGE} "${TYPESCRIPT_GENERATED_DIR}/godot.d.ts" "${TYPESCRIPT_GENERATED_DIR}/godot-editor.d.ts"
    "${TYPESCRIPT_GENERATED_DIR}/godot-worker.d.ts"
  COMMAND "${NODE_EXECUTABLE}" generator/generate.ts "${TYPESCRIPT_GENERATED_DIR}" "${GODOT_API_DIR}"
  DEPENDS ${TYPESCRIPT_GENERATOR} "${GODOT_API_DIR}/extension_api.json"
    src/js/values.js src/js/values.d.ts src/js/edit.js src/js/console.js src/js/signals.js src/js/runtime.js
    src/js/declarations.js src/js/modules.js src/js/workers.js src/js/script.js src/js/script.d.ts src/v8/runtime.cpp
    src/shared/import_scanner.cpp src/shared/script_files.cpp src/shared/module_patterns.cpp
  WORKING_DIRECTORY "${CMAKE_CURRENT_SOURCE_DIR}"
  COMMENT "Generating the bindings from the pinned Godot editor's API")

# The engine-independent part, compiled into both sides.
file(GLOB TYPESCRIPT_SHARED_SOURCES CONFIGURE_DEPENDS src/shared/*.cpp)
include("${CMAKE_CURRENT_LIST_DIR}/cmake/engine_${TYPESCRIPT_ENGINE}.cmake")

set_target_properties(typescript PROPERTIES
  OUTPUT_NAME "typescript.${TARGET_PLATFORM}.${TARGET_ARCH}"
  PREFIX "lib")

# Host unit tests (test/native/) link neither Godot nor V8, and build only when not cross-compiling so `make test`
# can run them on the build machine.
if(NOT CMAKE_CROSSCOMPILING)
  add_executable(typescript-native-tests test/native/native_tests.cpp src/shared/module_patterns.cpp src/shared/import_scanner.cpp
    src/shared/import_rewrites.cpp src/shared/extension_files.cpp src/v8/file_system_pass.cpp src/v8/import_closure.cpp
    src/v8/pack_export.cpp src/v8/web_modules.cpp src/v8/websocket_handshake.cpp src/v8/worker_wake.cpp)
  target_include_directories(typescript-native-tests PRIVATE src/shared src/v8)
  find_package(Threads REQUIRED)
  target_link_libraries(typescript-native-tests PRIVATE Threads::Threads)
  # Companion test GDExtension loaded by test/native_bridge_peer/ to exercise addon/include/typescript_native_bridge.h.
  # Built for host tests only and never installed into the addon.
  add_library(native_bridge_peer SHARED test/native_bridge_peer/native_bridge_peer.cpp)
  target_include_directories(native_bridge_peer PRIVATE addon/include)
  target_link_libraries(native_bridge_peer PRIVATE godot::cpp)
  set_target_properties(native_bridge_peer PROPERTIES CXX_VISIBILITY_PRESET hidden VISIBILITY_INLINES_HIDDEN ON)
endif()

# Bundle each game export check into a standalone file so games need only Node 24, with no node_modules.
# esbuild embeds source paths relative to WORKING_DIRECTORY; running from the source root keeps bundles
# byte-identical across release jobs, as stellar-build release zip requires.
if(NOT EMSCRIPTEN)
  set(ESBUILD "${CMAKE_SOURCE_DIR}/node_modules/.bin/esbuild")
  if(NOT EXISTS "${ESBUILD}")
    message(FATAL_ERROR "${ESBUILD} is missing: run make node_modules")
  endif()
  file(GLOB TYPESCRIPT_CHECKS_SOURCES CONFIGURE_DEPENDS tools/checks/*.ts)
  list(FILTER TYPESCRIPT_CHECKS_SOURCES EXCLUDE REGEX "\\.test\\.ts$")
  set(TYPESCRIPT_CHECKS_DIR "${CMAKE_BINARY_DIR}/checks")
  set(TYPESCRIPT_CHECKS
    "${TYPESCRIPT_CHECKS_DIR}/apk-typescript.mjs"
    "${TYPESCRIPT_CHECKS_DIR}/godot-export.mjs"
    "${TYPESCRIPT_CHECKS_DIR}/LICENSES.md")
  set(TYPESCRIPT_CHECKS_METAFILES
    "${TYPESCRIPT_CHECKS_DIR}/apk-typescript.meta.json"
    "${TYPESCRIPT_CHECKS_DIR}/godot-export.meta.json")
  # Escape ; so CMake passes METAFILES as one -DMETAFILES=... argument.
  list(JOIN TYPESCRIPT_CHECKS_METAFILES "$<SEMICOLON>" TYPESCRIPT_CHECKS_METAFILES_ARGUMENT)
  # --legal-comments=eof preserves @license comments (including stellar-build's WebAssembly crate notices).
  set(ESBUILD_OPTIONS --bundle --platform=node --format=esm --target=node24 --legal-comments=eof --log-level=warning)
  add_custom_command(
    OUTPUT ${TYPESCRIPT_CHECKS} ${TYPESCRIPT_CHECKS_METAFILES}
    COMMAND "${ESBUILD}" tools/checks/apk-typescript-command.ts ${ESBUILD_OPTIONS}
      "--outfile=${TYPESCRIPT_CHECKS_DIR}/apk-typescript.mjs"
      "--metafile=${TYPESCRIPT_CHECKS_DIR}/apk-typescript.meta.json"
    COMMAND "${ESBUILD}" tools/checks/godot-export-command.ts ${ESBUILD_OPTIONS}
      "--outfile=${TYPESCRIPT_CHECKS_DIR}/godot-export.mjs"
      "--metafile=${TYPESCRIPT_CHECKS_DIR}/godot-export.meta.json"
    COMMAND "${CMAKE_COMMAND}" "-DOUTPUT=${TYPESCRIPT_CHECKS_DIR}/LICENSES.md"
      "-DMETAFILES=${TYPESCRIPT_CHECKS_METAFILES_ARGUMENT}" -P cmake/checks_licenses.cmake
    DEPENDS ${TYPESCRIPT_CHECKS_SOURCES} package-lock.json cmake/checks_licenses.cmake
    WORKING_DIRECTORY "${CMAKE_CURRENT_SOURCE_DIR}"
    VERBATIM
    COMMENT "Bundling the export checks with esbuild")
  add_custom_target(export_checks ALL DEPENDS ${TYPESCRIPT_CHECKS})
endif()

# The addon, declared one file at a time so nothing else left in these folders is installed. Each rule's component
# says whose file it is: the platform's (TARGET_PLATFORM), or common, every platform's, from a native build. The
# Makefile's `make` and `make install` and the release install these components. install(FILES) copies the library as
# linked, where install(TARGETS) may rewrite its install name and RPATHs and so the bytes the linker signed.
install(FILES "$<TARGET_FILE:typescript>" DESTINATION bin COMPONENT ${TARGET_PLATFORM})
# Every .gdignore the addon holds. Godot reads only that the file is there; its line tells a person why it's there.
file(CONFIGURE OUTPUT "${CMAKE_BINARY_DIR}/folder.gdignore" CONTENT "Godot neither imports nor exports this folder.\n")
if(NOT EMSCRIPTEN)
  install(FILES addon/typescript.gdextension DESTINATION . COMPONENT common)
  install(FILES ${TYPESCRIPT_CHECKS} DESTINATION checks COMPONENT common)
  install(FILES "${TYPESCRIPT_GENERATED_DIR}/godot.d.ts" "${TYPESCRIPT_GENERATED_DIR}/godot-editor.d.ts"
    "${TYPESCRIPT_GENERATED_DIR}/godot-worker.d.ts" DESTINATION types COMPONENT common)
  install(FILES addon/include/typescript_native_bridge.h DESTINATION include COMPONENT common)
  install(FILES LICENSE "${CMAKE_BINARY_DIR}/licenses/godot-cpp-LICENSE" DESTINATION licenses COMPONENT common)
  # Godot neither imports nor exports a folder holding a .gdignore.
  foreach(folder amaro checks types include licenses)
    install(FILES "${CMAKE_BINARY_DIR}/folder.gdignore" DESTINATION ${folder} RENAME .gdignore COMPONENT common)
  endforeach()
endif()
