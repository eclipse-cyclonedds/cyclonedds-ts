# package.json is the single source of truth for the wrapper version; release tags pin the same core version.
get_filename_component(DDSTS_ROOT "${CMAKE_CURRENT_LIST_DIR}/.." ABSOLUTE)
set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS
  "${DDSTS_ROOT}/package.json" "${DDSTS_ROOT}/scripts/core-ref.mjs")
file(READ "${DDSTS_ROOT}/package.json" ddsts_package_json)
string(JSON DDSTS_VERSION GET "${ddsts_package_json}" version)
find_program(NODE_EXECUTABLE node REQUIRED)
set(CYCLONEDDS_TS_RELEASE_TAG "" CACHE STRING "Release tag for source archives without Git metadata (X.Y.Z or vX.Y.Z)")
set(ddsts_ref_args)
if(NOT CYCLONEDDS_TS_RELEASE_TAG STREQUAL "")
  list(APPEND ddsts_ref_args --tag "${CYCLONEDDS_TS_RELEASE_TAG}")
endif()
execute_process(COMMAND "${NODE_EXECUTABLE}" "${DDSTS_ROOT}/scripts/core-ref.mjs" ${ddsts_ref_args}
  OUTPUT_VARIABLE DDSTS_CORE_REF OUTPUT_STRIP_TRAILING_WHITESPACE
  ERROR_VARIABLE ddsts_ref_error RESULT_VARIABLE ddsts_ref_result)
if(NOT ddsts_ref_result EQUAL 0)
  message(FATAL_ERROR "${ddsts_ref_error}")
endif()
message(STATUS "Cyclone DDS TypeScript ${DDSTS_VERSION}: core ref ${DDSTS_CORE_REF}")
