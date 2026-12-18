# The same Cyclone idlc driver and generic generation helper used by other mappings.
function(IDLTS_GENERATE)
  cmake_parse_arguments(IDLTS "" "TARGET;DEFAULT_EXTENSIBILITY;BASE_DIR;OUTPUT_DIR;RUNTIME" "FILES;FEATURES;INCLUDES;WARNINGS;DEFINES;DEPENDS" ${ARGN})
  if(NOT IDLTS_TARGET OR NOT IDLTS_FILES)
    message(FATAL_ERROR "idlts_generate requires TARGET and FILES")
  endif()
  if(NOT TARGET CycloneDDS::ddsc)
    find_package(CycloneDDS REQUIRED)
  endif()
  if(TARGET CycloneDDS-TS::idlts)
    set(backend "$<TARGET_FILE:CycloneDDS-TS::idlts>")
    set(backend_depends CycloneDDS-TS::idlts)
  else()
    find_library(IDLTS_BACKEND cycloneddsidlts REQUIRED)
    set(backend "${IDLTS_BACKEND}")
    set(backend_depends "${IDLTS_BACKEND}")
  endif()
  if(NOT IDLTS_DEFAULT_EXTENSIBILITY)
    set(IDLTS_DEFAULT_EXTENSIBILITY final)
  endif()
  if(IDLTS_RUNTIME)
    list(APPEND IDLTS_FEATURES "ts-runtime=${IDLTS_RUNTIME}")
  endif()
  # Prefer the idlc from the exact package that supplies the AST/backend libraries.
  set(BUILD_IDLC ON)
  idlc_generate_generic(TARGET ${IDLTS_TARGET} BACKEND "${backend}"
    FILES ${IDLTS_FILES} SUFFIXES .ts .mjs
    DEFAULT_EXTENSIBILITY ${IDLTS_DEFAULT_EXTENSIBILITY}
    BASE_DIR ${IDLTS_BASE_DIR} OUTPUT_DIR ${IDLTS_OUTPUT_DIR}
    FEATURES ${IDLTS_FEATURES} INCLUDES ${IDLTS_INCLUDES}
    WARNINGS ${IDLTS_WARNINGS} DEFINES ${IDLTS_DEFINES}
    DEPENDS ${backend_depends} ${IDLTS_DEPENDS})
endfunction()
