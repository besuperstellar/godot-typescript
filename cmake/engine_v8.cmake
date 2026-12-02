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

# The shared sources as their own object library, whose include path holds only src/shared and godot-cpp: a shared
# file that includes a file of src/v8/ or a V8 header fails to compile here.
add_library(typescript_shared OBJECT ${TYPESCRIPT_SHARED_SOURCES})
target_include_directories(typescript_shared PRIVATE src/shared)
target_link_libraries(typescript_shared PRIVATE godot::cpp)

file(GLOB TYPESCRIPT_V8_SOURCES CONFIGURE_DEPENDS src/v8/*.cpp)
add_library(typescript SHARED $<TARGET_OBJECTS:typescript_shared> ${TYPESCRIPT_V8_SOURCES} ${TYPESCRIPT_GENERATED})
target_include_directories(typescript PRIVATE src/shared src/v8 "${V8_INCLUDE_DIR}")
target_link_libraries(typescript PRIVATE godot::cpp "${V8_LIBRARY}")
if(V8_ICU)
  target_compile_definitions(typescript PRIVATE TYPESCRIPT_V8_EMBEDDED_ICU_DATA=1)
endif()
if(APPLE)
  target_link_libraries(typescript PRIVATE "-framework CoreFoundation" "-Wl,-dead_strip")
endif()
