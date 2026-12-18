# Machine-readable build outputs for npm's self-contained platform packages.
if(BUILD_DDSLIB AND BUILD_IDLLIB)
  file(GENERATE OUTPUT "${CMAKE_BINARY_DIR}/native-artifacts-$<CONFIG>.json" CONTENT
"{
  \"version\": \"${PROJECT_VERSION}\",
  \"coreVersion\": \"${CycloneDDS_VERSION}\",
  \"native\": \"$<TARGET_FILE:ddsts>\",
  \"idlc\": \"$<TARGET_FILE:CycloneDDS::idlc>\",
  \"backend\": \"$<TARGET_FILE:idlts>\",
  \"libraries\": [
    { \"source\": \"$<TARGET_FILE:CycloneDDS::ddsc>\", \"name\": \"$<TARGET_SONAME_FILE_NAME:CycloneDDS::ddsc>\" },
    { \"source\": \"$<TARGET_FILE:CycloneDDS::idl>\", \"name\": \"$<TARGET_SONAME_FILE_NAME:CycloneDDS::idl>\" },
    { \"source\": \"$<TARGET_FILE:CycloneDDS::libidlc>\", \"name\": \"${CMAKE_SHARED_LIBRARY_PREFIX}cycloneddsidlc${CMAKE_SHARED_LIBRARY_SUFFIX}\" }
  ]
}")
endif()
