include(GenerateExportHeader)
include(GNUInstallDirs)
if(NOT TARGET CycloneDDS::idl OR NOT TARGET CycloneDDS::idlc)
  message(FATAL_ERROR "idlts requires Cyclone DDS built with BUILD_IDLC=ON and INSTALL_IDLC=ON")
endif()
add_library(idlts SHARED src/generator.c src/types.c)
generate_export_header(idlts EXPORT_FILE_NAME "${CMAKE_CURRENT_BINARY_DIR}/idlts_export.h")
target_compile_features(idlts PRIVATE c_std_99)
target_include_directories(idlts PRIVATE "${CMAKE_CURRENT_BINARY_DIR}")
target_link_libraries(idlts PRIVATE CycloneDDS::idl)
set_target_properties(idlts PROPERTIES
  OUTPUT_NAME cycloneddsidlts
  VERSION ${PROJECT_VERSION} SOVERSION ${PROJECT_VERSION_MAJOR}
  LIBRARY_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/lib"
  RUNTIME_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/lib"
  C_VISIBILITY_PRESET hidden)
if(NOT MSVC)
  target_compile_options(idlts PRIVATE -Wall -Wextra -Wpedantic)
endif()
add_library(CycloneDDS-TS::idlts ALIAS idlts)
# The npm launcher consumes these paths; native idlc -l ts uses normal library lookup.
if(CMAKE_CONFIGURATION_TYPES)
  set(idlts_config "${CMAKE_BINARY_DIR}/$<CONFIG>/idlts-config.json")
else()
  set(idlts_config "${CMAKE_BINARY_DIR}/idlts-config.json")
endif()
file(GENERATE OUTPUT "${idlts_config}" CONTENT
  "{\"idlc\":\"$<TARGET_FILE:CycloneDDS::idlc>\",\"backend\":\"$<TARGET_FILE:idlts>\"}\n")
if(WIN32 AND CMAKE_CONFIGURATION_TYPES)
  add_custom_command(TARGET idlts POST_BUILD
    COMMAND ${CMAKE_COMMAND} -E copy_if_different "${idlts_config}" "${CMAKE_BINARY_DIR}/idlts-config.json"
    VERBATIM)
endif()
install(TARGETS idlts EXPORT CycloneDDS-TS LIBRARY DESTINATION ${CMAKE_INSTALL_LIBDIR}
  RUNTIME DESTINATION ${CMAKE_INSTALL_BINDIR} ARCHIVE DESTINATION ${CMAKE_INSTALL_LIBDIR})
include(CMakePackageConfigHelpers)
set(package_dir "${CMAKE_INSTALL_LIBDIR}/cmake/CycloneDDS-TS")
configure_package_config_file("${PROJECT_SOURCE_DIR}/cmake/PackageConfig.cmake.in"
  "${CMAKE_CURRENT_BINARY_DIR}/CycloneDDS-TSConfig.cmake" INSTALL_DESTINATION "${package_dir}")
write_basic_package_version_file("${CMAKE_CURRENT_BINARY_DIR}/CycloneDDS-TSConfigVersion.cmake"
  VERSION ${PROJECT_VERSION} COMPATIBILITY ExactVersion)
install(EXPORT CycloneDDS-TS FILE CycloneDDS-TSTargets.cmake NAMESPACE CycloneDDS-TS:: DESTINATION "${package_dir}")
install(FILES "${CMAKE_CURRENT_BINARY_DIR}/CycloneDDS-TSConfig.cmake"
  "${CMAKE_CURRENT_BINARY_DIR}/CycloneDDS-TSConfigVersion.cmake" DESTINATION "${package_dir}")
install(FILES Generate.cmake DESTINATION ${CMAKE_INSTALL_LIBDIR}/cmake/CycloneDDS-TS/idlts)
include(Generate.cmake)
if(EXISTS "${PROJECT_SOURCE_DIR}/examples/helloworld/HelloWorld.idl")
  idlts_generate(TARGET helloworld_types
    FILES "${PROJECT_SOURCE_DIR}/examples/helloworld/HelloWorld.idl"
    OUTPUT_DIR "${PROJECT_SOURCE_DIR}/examples/helloworld/generated")
endif()
