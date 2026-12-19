# Machine-readable build outputs for npm's self-contained platform packages.
if(BUILD_DDSLIB AND BUILD_IDLLIB)
  if(WIN32)
    set(library_name TARGET_FILE_NAME)
  else()
    set(library_name TARGET_SONAME_FILE_NAME)
  endif()
  file(GENERATE OUTPUT "${CMAKE_BINARY_DIR}/native-artifacts-$<CONFIG>.json" CONTENT
"{
  \"version\": \"${PROJECT_VERSION}\",
  \"coreVersion\": \"${CycloneDDS_VERSION}\",
  \"coreRef\": \"${DDSTS_CORE_REF}\",
  \"native\": \"$<TARGET_FILE:ddsts>\",
  \"idlc\": \"$<TARGET_FILE:CycloneDDS::idlc>\",
  \"backend\": \"$<TARGET_FILE:idlts>\",
  \"libraries\": [
    { \"source\": \"$<TARGET_FILE:CycloneDDS::ddsc>\", \"name\": \"$<${library_name}:CycloneDDS::ddsc>\" },
    { \"source\": \"$<TARGET_FILE:CycloneDDS::idl>\", \"name\": \"$<${library_name}:CycloneDDS::idl>\" },
    { \"source\": \"$<TARGET_FILE:CycloneDDS::libidlc>\", \"name\": \"${CMAKE_SHARED_LIBRARY_PREFIX}cycloneddsidlc${CMAKE_SHARED_LIBRARY_SUFFIX}\" }
  ]
}")
endif()
