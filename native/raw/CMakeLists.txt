cmake_minimum_required(VERSION 3.24)
set(CMAKE_MSVC_RUNTIME_LIBRARY MultiThreaded)
project(ImageStrideRaw LANGUAGES CXX)
set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
if(APPLE)
  # AppleClang does not ship a runtime. Use only the selected arm64 libomp.
  if(NOT CMAKE_OSX_ARCHITECTURES STREQUAL "arm64" OR NOT IS_ABSOLUTE "${OMP_ROOT}")
    message(FATAL_ERROR "Use arm64 with an explicit OMP_ROOT")
  endif()
  find_library(omp_runtime omp PATHS "${OMP_ROOT}/lib" NO_DEFAULT_PATH REQUIRED)
  find_path(omp_header omp.h PATHS "${OMP_ROOT}/include" NO_DEFAULT_PATH REQUIRED)
elseif(CMAKE_SYSTEM_NAME STREQUAL "Linux" AND CMAKE_CXX_COMPILER_ID STREQUAL "GNU")
  # The AppImage must also run on machines without a system libgomp.
  execute_process(COMMAND "${CMAKE_CXX_COMPILER}" -print-file-name=libgomp.a
    OUTPUT_VARIABLE gomp_archive OUTPUT_STRIP_TRAILING_WHITESPACE COMMAND_ERROR_IS_FATAL ANY)
  if(NOT IS_ABSOLUTE "${gomp_archive}" OR NOT EXISTS "${gomp_archive}")
    message(FATAL_ERROR "Install GCC with static libgomp")
  endif()
  find_package(Threads REQUIRED)
else()
  find_package(OpenMP REQUIRED COMPONENTS CXX)
endif()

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
if(APPLE)
  # AppleClang can fuse multiply-adds on arm64. Round each operation as in
  # the WASM decoder, including the last rounding before integer conversion.
  target_compile_options(raw PRIVATE -ffp-contract=off)
  target_compile_options(raw PUBLIC -Xpreprocessor -fopenmp)
  target_include_directories(raw PUBLIC "${omp_header}")
  target_link_libraries(raw PUBLIC "${omp_runtime}")
  install(FILES "${omp_runtime}" DESTINATION . RENAME libomp.dylib)
elseif(gomp_archive)
  target_compile_options(raw PUBLIC -fopenmp)
  target_link_libraries(raw PUBLIC "${gomp_archive}" Threads::Threads ${CMAKE_DL_LIBS})
else()
  target_link_libraries(raw PUBLIC OpenMP::OpenMP_CXX)
endif()

add_executable(imagestride-raw main.cpp)
target_link_libraries(imagestride-raw PRIVATE raw)
if(APPLE)
  target_link_options(imagestride-raw PRIVATE -Wl,-headerpad_max_install_names)
  set_target_properties(imagestride-raw PROPERTIES INSTALL_RPATH "@loader_path")
endif()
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
