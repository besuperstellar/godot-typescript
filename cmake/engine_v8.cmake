# The native side: V8 (from libnode) behind the seam, the bindings generated for it, and amaro, the type stripper the
# editor and development runs use.
if(NOT V8_LIBRARY)
  if(V8_LIBNODE_CACHE_DIR)
    set(LIBNODE_ZIP "${V8_LIBNODE_CACHE_DIR}/${V8_LIBNODE_SHA256}/libnode.zip")
  else()
    set(LIBNODE_ZIP "${CMAKE_BINARY_DIR}/downloads/libnode-${V8_LIBNODE_VERSION}.zip")
  endif()
  set(LIBNODE_ROOT "${CMAKE_BINARY_DIR}/libnode-${V8_LIBNODE_VERSION}")
  if(NOT EXISTS "${LIBNODE_ZIP}")
    message(STATUS "Downloading V8 with ICU (libnode ${V8_LIBNODE_VERSION}, 344 MB, once) from ${V8_LIBNODE_URL}")
    # Downloaded beside its final name and renamed once checked, so an interrupted download, or another
    # checkout downloading into the same shared folder, never leaves a partial libnode.zip.
    string(RANDOM LENGTH 8 LIBNODE_DOWNLOAD_SUFFIX)
    set(LIBNODE_DOWNLOAD "${LIBNODE_ZIP}.${LIBNODE_DOWNLOAD_SUFFIX}.part")
    file(DOWNLOAD "${V8_LIBNODE_URL}" "${LIBNODE_DOWNLOAD}"
      EXPECTED_HASH SHA256=${V8_LIBNODE_SHA256}
      SHOW_PROGRESS)
    file(RENAME "${LIBNODE_DOWNLOAD}" "${LIBNODE_ZIP}")
  endif()
  get_filename_component(LIBNODE_FOLDER "${LIBNODE_ZIP}" DIRECTORY)
  set(LIBNODE_LICENSE "${LIBNODE_FOLDER}/node-LICENSE")
  if(NOT EXISTS "${LIBNODE_LICENSE}")
    string(RANDOM LENGTH 8 LIBNODE_DOWNLOAD_SUFFIX)
    set(LIBNODE_LICENSE_DOWNLOAD "${LIBNODE_LICENSE}.${LIBNODE_DOWNLOAD_SUFFIX}.part")
    file(DOWNLOAD "${V8_LIBNODE_LICENSE_URL}" "${LIBNODE_LICENSE_DOWNLOAD}"
      EXPECTED_HASH SHA256=${V8_LIBNODE_LICENSE_SHA256})
    file(RENAME "${LIBNODE_LICENSE_DOWNLOAD}" "${LIBNODE_LICENSE}")
  endif()
  configure_file("${LIBNODE_LICENSE}" "${CMAKE_BINARY_DIR}/licenses/node-LICENSE" COPYONLY)
  install(FILES "${CMAKE_BINARY_DIR}/licenses/node-LICENSE" DESTINATION licenses COMPONENT common)
  if(NOT EXISTS "${LIBNODE_ROOT}/libnode/${TARGET_PLATFORM}/${TARGET_ARCH}/libnode.a")
    file(ARCHIVE_EXTRACT INPUT "${LIBNODE_ZIP}" DESTINATION "${LIBNODE_ROOT}"
      PATTERNS "libnode/include/*" "libnode/${TARGET_PLATFORM}/${TARGET_ARCH}/*")
  endif()
  set(V8_INCLUDE_DIR "${LIBNODE_ROOT}/libnode/include")
  set(V8_LIBRARY "${LIBNODE_ROOT}/libnode/${TARGET_PLATFORM}/${TARGET_ARCH}/libnode.a")
endif()
if(NOT EXISTS "${V8_LIBRARY}" OR NOT EXISTS "${V8_INCLUDE_DIR}/v8.h")
  message(FATAL_ERROR "No V8 for ${TARGET_PLATFORM}/${TARGET_ARCH}: ${V8_LIBRARY}, ${V8_INCLUDE_DIR}")
endif()

# The type stripper (src/v8/type_stripper.cpp) reads amaro's files from the addon's amaro/, beside the library's bin/.
set(AMARO_VERSION "1.1.9") # the amaro the addon ships, pinned on its own, not to Node's (docs/contributing.md, "amaro")
set(AMARO_SHA512 "431e7e8878b798a5b3f795cdc7f58f165f3244c64418da1164368e9287a3ef6931028db415b0d5c7b8c02dcbf23a7fcddfe87e19ba0a8a9e3dc9b6bbc6a2e528")
set(AMARO_URL "https://registry.npmjs.org/amaro/-/amaro-${AMARO_VERSION}.tgz"
  CACHE STRING "Where amaro's npm package is downloaded from; its SHA-512 must be AMARO_SHA512")
set(AMARO_TGZ "${TYPESCRIPT_CACHE_DIR}/amaro/amaro-${AMARO_VERSION}.tgz")
set(AMARO_PACKAGE "${CMAKE_BINARY_DIR}/amaro-${AMARO_VERSION}/package")
if(NOT EXISTS "${AMARO_TGZ}")
  message(STATUS "Downloading amaro ${AMARO_VERSION} (the type stripper) from ${AMARO_URL}")
  string(RANDOM LENGTH 8 AMARO_DOWNLOAD_SUFFIX)
  set(AMARO_DOWNLOAD "${AMARO_TGZ}.${AMARO_DOWNLOAD_SUFFIX}.part")
  file(DOWNLOAD "${AMARO_URL}" "${AMARO_DOWNLOAD}" EXPECTED_HASH SHA512=${AMARO_SHA512})
  file(RENAME "${AMARO_DOWNLOAD}" "${AMARO_TGZ}")
endif()
if(NOT EXISTS "${AMARO_PACKAGE}/dist/index.js")
  file(ARCHIVE_EXTRACT INPUT "${AMARO_TGZ}" DESTINATION "${CMAKE_BINARY_DIR}/amaro-${AMARO_VERSION}")
endif()

set(AMARO_FILES
  "${CMAKE_BINARY_DIR}/amaro/amaro.js"
  "${CMAKE_BINARY_DIR}/amaro/amaro.wasm"
  "${CMAKE_BINARY_DIR}/amaro/LICENSE"
  "${CMAKE_BINARY_DIR}/amaro/LICENSE-swc")
add_custom_command(
  OUTPUT ${AMARO_FILES}
  COMMAND "${NODE_EXECUTABLE}" generator/split-amaro.ts "${AMARO_PACKAGE}" "${CMAKE_BINARY_DIR}/amaro"
  DEPENDS generator/split-amaro.ts "${AMARO_PACKAGE}/dist/index.js"
  WORKING_DIRECTORY "${CMAKE_CURRENT_SOURCE_DIR}"
  COMMENT "Splitting amaro ${AMARO_VERSION} into its glue and its wasm")
add_custom_target(amaro DEPENDS ${AMARO_FILES})
install(FILES ${AMARO_FILES} DESTINATION amaro COMPONENT common)

# wslay frames worker WebSocket messages (src/v8/worker_websocket.cpp), pinned to the commit Godot 4.7.2 vendors
# (thirdparty/README.md, "wslay") and compiled with hidden visibility so its symbols never collide with Godot's copy.
set(WSLAY_ENTRY "wslay-0e7d106f")
stellar_build(WSLAY_FETCHED fetch ${WSLAY_ENTRY})
message(STATUS "${WSLAY_ENTRY}: ${WSLAY_FETCHED}")
stellar_build(WSLAY_SOURCE pinned-path ${WSLAY_ENTRY})
set(WSLAY_GENERATED "${CMAKE_BINARY_DIR}/wslay")
include(CheckIncludeFile)
include(TestBigEndian)
check_include_file("arpa/inet.h" HAVE_ARPA_INET_H)
check_include_file("netinet/in.h" HAVE_NETINET_IN_H)
test_big_endian(WORDS_BIGENDIAN)
set(PACKAGE_VERSION "1.1.1")
configure_file("${WSLAY_SOURCE}/lib/config.h.in" "${WSLAY_GENERATED}/config.h")
configure_file("${WSLAY_SOURCE}/lib/includes/wslay/wslayver.h.in" "${WSLAY_GENERATED}/includes/wslay/wslayver.h" @ONLY)
add_library(wslay STATIC "${WSLAY_SOURCE}/lib/wslay_event.c" "${WSLAY_SOURCE}/lib/wslay_frame.c" "${WSLAY_SOURCE}/lib/wslay_net.c"
  "${WSLAY_SOURCE}/lib/wslay_queue.c")
target_include_directories(wslay PUBLIC "${WSLAY_SOURCE}/lib/includes" "${WSLAY_GENERATED}/includes" PRIVATE "${WSLAY_GENERATED}")
target_compile_definitions(wslay PRIVATE HAVE_CONFIG_H)
set_target_properties(wslay PROPERTIES C_STANDARD 99 C_VISIBILITY_PRESET hidden)
configure_file("${WSLAY_SOURCE}/COPYING" "${CMAKE_BINARY_DIR}/licenses/wslay-COPYING" COPYONLY)
install(FILES "${CMAKE_BINARY_DIR}/licenses/wslay-COPYING" DESTINATION licenses COMPONENT common)

# The shared sources as their own object library, whose include path holds only src/shared and godot-cpp: a shared
# file that includes a file of src/v8/ or a V8 header fails to compile here.
add_library(typescript_shared OBJECT ${TYPESCRIPT_SHARED_SOURCES})
target_include_directories(typescript_shared PRIVATE src/shared)
target_link_libraries(typescript_shared PRIVATE godot::cpp)

file(GLOB TYPESCRIPT_V8_SOURCES CONFIGURE_DEPENDS src/v8/*.cpp)
add_library(typescript SHARED $<TARGET_OBJECTS:typescript_shared> ${TYPESCRIPT_V8_SOURCES} ${TYPESCRIPT_GENERATED})
add_dependencies(typescript amaro)
target_include_directories(typescript PRIVATE src/shared src/v8 addon/include "${V8_INCLUDE_DIR}")
target_link_libraries(typescript PRIVATE godot::cpp "${V8_LIBRARY}" wslay)
# A module's fingerprint hashes amaro's version with its output (src/v8/pack_export.h, fingerprint_text).
target_compile_definitions(typescript PRIVATE "TYPESCRIPT_AMARO_VERSION=\"${AMARO_VERSION}\"")
if(V8_ICU)
  target_compile_definitions(typescript PRIVATE TYPESCRIPT_V8_EMBEDDED_ICU_DATA=1)
endif()
if(TYPESCRIPT_V8_INSPECTOR)
  target_compile_definitions(typescript PRIVATE TYPESCRIPT_V8_INSPECTOR=1)
endif()
# Godot looks up only typescript_library_init (entry_symbol in addon/typescript.gdextension). Exporting V8 or C++
# runtime symbols from static archives lets the dynamic linker bind them across GDExtensions in the same process.
set_target_properties(typescript typescript_shared PROPERTIES CXX_VISIBILITY_PRESET hidden VISIBILITY_INLINES_HIDDEN ON)
if(APPLE)
  target_link_libraries(typescript PRIVATE "-framework CoreFoundation" "-Wl,-dead_strip"
    "-Wl,-exported_symbol,_typescript_library_init")
else()
  # --exclude-libs,ALL hides symbols from linked static archives, where CXX_VISIBILITY_PRESET does not apply.
  target_link_libraries(typescript PRIVATE "-Wl,--exclude-libs,ALL" "-Wl,--gc-sections")
endif()
# godot-cpp already strips Release builds; keep --strip-all off desktop so RelWithDebInfo builds (such as the tsan
# preset) retain symbol names for ThreadSanitizer reports.
if(ANDROID)
  target_link_libraries(typescript PRIVATE log "-Wl,--strip-all")
endif()
