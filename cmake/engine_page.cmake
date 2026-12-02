# The web side: the browser's own engine behind the seam, so no V8, no amaro and no generated V8 bindings. godot-cpp's
# web.cmake supplies Godot's web flags. Hidden visibility leaves typescript_library_init, Emscripten's relocation entry
# points, the EM_JS bodies and two libc++ type infos as the exports: the page reaches the rest through function-table
# entries.
file(GLOB TYPESCRIPT_PAGE_SOURCES CONFIGURE_DEPENDS src/page/*.cpp)
add_library(typescript SHARED ${TYPESCRIPT_SHARED_SOURCES} ${TYPESCRIPT_PAGE_SOURCES}
  "${TYPESCRIPT_GENERATED_DIR}/page/classes.gen.cpp" "${TYPESCRIPT_GENERATED_DIR}/page/exports.gen.cpp")
target_include_directories(typescript PRIVATE src/shared src/page)
target_link_libraries(typescript PRIVATE godot::cpp)
set_target_properties(typescript PROPERTIES CXX_VISIBILITY_PRESET hidden VISIBILITY_INLINES_HIDDEN ON)

# The page's files beside the library, as bin/web/page.js and bin/web/godot.js; the .gdignore keeps the editor from
# scanning the folder. The web export copies them beside index.html.
install(FILES src/page/js/page.js DESTINATION bin/web COMPONENT web)
install(FILES "${TYPESCRIPT_GENERATED_DIR}/page/godot.gen.js" DESTINATION bin/web RENAME godot.js COMPONENT web)
install(FILES "${CMAKE_BINARY_DIR}/folder.gdignore" DESTINATION bin/web RENAME .gdignore COMPONENT web)
