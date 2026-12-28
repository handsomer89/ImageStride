cmake_minimum_required(VERSION 3.24)
set(CMAKE_MSVC_RUNTIME_LIBRARY MultiThreaded)
project(ImageStrideRaw LANGUAGES CXX)
set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
find_package(OpenMP REQUIRED COMPONENTS CXX)

# Use the official, unmodified distribution. The older revision is for
# developer-only comparisons against our pinned WebAssembly decoder.
include(FetchContent)
option(COMPARE_WASM "Build the older LibRaw version for parity tests only" OFF)
if(COMPARE_WASM)
  set(version 0.22.1)
  set(sha256 a789dc4e2409e2901d93793a4e0b80c7b49d0d97cf6ad71c850eb7616acfd786)
else()
  set(version 0.22.3)
  set(sha256 789f3c33466210a1a0907f747a97c715d21bbf4af712f257fcbbd90111b227e4)
endif()
FetchContent_Declare(libraw
  URL "https://www.libraw.org/data/LibRaw-${version}.tar.gz"
  URL_HASH "SHA256=${sha256}"
  TLS_VERIFY ON
  DOWNLOAD_EXTRACT_TIMESTAMP FALSE)
FetchContent_MakeAvailable(libraw)

# Match the full processor in Makefile.am. *_ph.cpp are mutually exclusive
# stubs. As with our WASM build, omit the optional JPEG, zlib and LCMS codecs.
file(GLOB_RECURSE sources "${libraw_SOURCE_DIR}/src/*.cpp")
list(FILTER sources EXCLUDE REGEX "_ph[.]cpp$")
add_library(raw STATIC ${sources})
target_include_directories(raw PUBLIC "${libraw_SOURCE_DIR}")
target_compile_definitions(raw PUBLIC LIBRAW_NODLL)
target_link_libraries(raw PUBLIC OpenMP::OpenMP_CXX)

add_executable(imagestride-raw main.cpp)
target_link_libraries(imagestride-raw PRIVATE raw)
install(TARGETS imagestride-raw RUNTIME DESTINATION .)

if(MSVC)
  # /MT embeds the C/C++ runtime. OpenMP still requires its release DLL.
  # Select it from Visual Studio's x64 Redist tree, never from PATH.
  set(CMAKE_INSTALL_OPENMP_LIBRARIES TRUE)
  set(CMAKE_INSTALL_SYSTEM_RUNTIME_LIBS_SKIP TRUE)
  include(InstallRequiredSystemLibraries)
  list(FILTER CMAKE_INSTALL_SYSTEM_RUNTIME_LIBS INCLUDE REGEX "/vcomp140[.]dll$")
  if(NOT CMAKE_INSTALL_SYSTEM_RUNTIME_LIBS)
    message(FATAL_ERROR "Install the VS 2022 x64 MSVC v143 redistributable files (vcomp140.dll)")
  endif()
  install(FILES ${CMAKE_INSTALL_SYSTEM_RUNTIME_LIBS} DESTINATION .)
endif()
