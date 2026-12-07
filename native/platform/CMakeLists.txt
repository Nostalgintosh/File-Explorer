# File Explorer platform layer (C ABI, Objective-C++ on macOS) and the plain-C
# ABI smoke test. Build the Rust core first: `cargo build --release` in ../core.
cmake_minimum_required(VERSION 3.20)
project(fe_platform LANGUAGES C CXX OBJCXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_OSX_DEPLOYMENT_TARGET "13.0" CACHE STRING "")

if(NOT APPLE)
  message(FATAL_ERROR "Only the macOS platform layer exists so far.")
endif()

add_library(fe_platform SHARED macos/fe_platform.mm)
target_include_directories(fe_platform PUBLIC include)
target_compile_options(fe_platform PRIVATE -fobjc-arc -Wall -Wextra)
target_link_libraries(fe_platform PRIVATE "-framework AppKit" "-framework Foundation" "-framework ImageIO" "-framework QuickLookThumbnailing" "-framework UniformTypeIdentifiers")
# Found beside the app's executable inside the bundle.
set_target_properties(fe_platform PROPERTIES INSTALL_NAME_DIR "@rpath" BUILD_WITH_INSTALL_NAME_DIR ON)

# The Rust core, built by cargo.
set(FE_CORE_DIR "${CMAKE_CURRENT_SOURCE_DIR}/../core")
add_library(fe_core SHARED IMPORTED)
set_target_properties(fe_core PROPERTIES
  IMPORTED_LOCATION "${FE_CORE_DIR}/target/release/libfe_core.dylib"
  INTERFACE_INCLUDE_DIRECTORIES "${FE_CORE_DIR}/include")

enable_testing()
add_executable(abi_smoke tests/abi_smoke.c)
target_compile_options(abi_smoke PRIVATE -Wall -Wextra -std=c11)
target_link_libraries(abi_smoke PRIVATE fe_core fe_platform)
set_target_properties(abi_smoke PROPERTIES BUILD_RPATH "${FE_CORE_DIR}/target/release;${CMAKE_CURRENT_BINARY_DIR}")
add_test(NAME abi_smoke COMMAND abi_smoke)
