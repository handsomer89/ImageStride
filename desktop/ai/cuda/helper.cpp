// One process per live session, isolated from the Node binding and its ORT.
// Only verified model bytes and float tensors cross anonymous pipes (LE x64).
#define ORT_API_MANUAL_INIT
#include <onnxruntime_cxx_api.h>
#include <cstdio>
#include <filesystem>
#include <stdexcept>
#include <thread>
#ifdef _WIN32
#include <windows.h>
#include <psapi.h>
#include <shlobj.h>
#include <fcntl.h>
#include <io.h>
#else
#include <dlfcn.h>
#include <signal.h>
#include <sys/prctl.h>
#include <unistd.h>
#endif

namespace fs = std::filesystem;
static void check(bool ok) {
  if (!ok) throw std::runtime_error("ORT helper");
}

#ifdef _WIN32
using Module = HMODULE;
static auto symbol(Module m, const char* name) { return GetProcAddress(m, name); }
static void addBins(const fs::path& dir) {
  for (const auto& bin : {dir, dir / "x64"}) {
    if (fs::is_directory(bin)) check(AddDllDirectory(bin.c_str()) != nullptr);
  }
}
// Restrict searches to verified ORT files, System32 and NVIDIA installation
// directories under Program Files. Never honor the caller's PATH, CWD or SDK paths.
static void setup(const fs::path& lib, unsigned parent) {
  check(SetDefaultDllDirectories(LOAD_LIBRARY_SEARCH_SYSTEM32 | LOAD_LIBRARY_SEARCH_USER_DIRS));
  check(AddDllDirectory(lib.parent_path().c_str()) != nullptr);
  PWSTR folder = nullptr;
  check(SUCCEEDED(SHGetKnownFolderPath(FOLDERID_ProgramFiles, 0, nullptr, &folder)));
  const fs::path root(folder);
  CoTaskMemFree(folder);
  for (int minor = 0; minor <= 9; ++minor) {
    const auto cuda = "v13." + std::to_string(minor);
    addBins(root / "NVIDIA GPU Computing Toolkit" / "CUDA" / cuda / "bin");
  }
  const auto cudnn = root / "NVIDIA" / "CUDNN";
  if (fs::is_directory(cudnn)) {
    for (auto& p : fs::directory_iterator(cudnn)) {
      if (p.path().filename().wstring().rfind(L"v9.", 0) != 0) continue;
      const auto bin = p.path() / "bin";
      if (fs::is_directory(bin)) {
        for (auto& sdk : fs::directory_iterator(bin))
          if (sdk.path().filename().wstring().rfind(L"13.", 0) == 0) addBins(sdk.path());
      }
    }
  }
  _setmode(_fileno(stdin), _O_BINARY);
  _setmode(_fileno(stdout), _O_BINARY);
  HANDLE owner = OpenProcess(SYNCHRONIZE, FALSE, parent);
  check(owner != nullptr);
  std::thread([owner]() { WaitForSingleObject(owner, INFINITE); ExitProcess(1); }).detach();
}
#else
using Module = void*;
static auto symbol(Module m, const char* name) { return dlsym(m, name); }
static void setup(const fs::path&, unsigned parent) {
  check(prctl(PR_SET_PDEATHSIG, SIGKILL) == 0 && unsigned(getppid()) == parent);
}
#endif

template<typename... A>
static void driver(Module m, const char* name, A... args) {
  const auto fn = reinterpret_cast<int(*)(A...)>(symbol(m, name));
  check(fn && fn(args...) == 0);
}

static void cuda(Ort::SessionOptions& options, int device) {
  OrtCUDAProviderOptions gpu;
  gpu.device_id = device;
  options.AppendExecutionProvider_CUDA(gpu);
  options.AddConfigEntry("session.record_ep_graph_assignment_info", "1");
}

static Module cudaDriver() {
#ifdef _WIN32
  auto m = LoadLibraryExW(L"nvcuda.dll", nullptr, LOAD_LIBRARY_SEARCH_SYSTEM32);
  check(m && LoadLibraryW(L"cublasLt64_13.dll") && LoadLibraryW(L"cublas64_13.dll") &&
        LoadLibraryW(L"cudart64_13.dll") && LoadLibraryW(L"cudnn64_9.dll"));
#else
  auto m = dlopen("libcuda.so.1", RTLD_NOW);
  check(m && dlopen("libcublasLt.so.13", RTLD_NOW) && dlopen("libcublas.so.13", RTLD_NOW) &&
        dlopen("libcudart.so.13", RTLD_NOW) && dlopen("libcurand.so.10", RTLD_NOW) &&
        dlopen("libcudnn.so.9", RTLD_NOW));
#endif
  return m;
}

static void probe(bool preflight) {
  auto m = cudaDriver();
  driver(m, "cuInit", 0u);
  int version = 0, count = 0;
  driver(m, "cuDriverGetVersion", &version);
  driver(m, "cuDeviceGetCount", &count);
  check(version >= 13000 && count > 0 && count <= 32);
  for (int i = 0; i < count; ++i) {
    int device, major, minor;
    driver(m, "cuDeviceGet", &device, i);
    driver(m, "cuDeviceComputeCapability", &major, &minor, device);
    if (major * 10 + minor < 75) continue;
    if (!preflight) {
      Ort::SessionOptions options;
      cuda(options, i);
    }
    char name[128] = {};
    size_t bytes;
    driver(m, "cuDeviceGetName", name, 127, device);
    driver(m, "cuDeviceTotalMem_v2", &bytes, device);
    std::printf("%d %d %zu %s\n", i, version, bytes, name);
  }
}

static void read(void* p, size_t n) { check(std::fread(p, 1, n, stdin) == n); }
static uint32_t word() { uint32_t v; read(&v, 4); return v; }
static void write(const void* p, size_t n) { check(std::fwrite(p, 1, n, stdout) == n); }
static void send(size_t n) { check(n <= UINT32_MAX); uint32_t v = uint32_t(n); write(&v, 4); }
static std::vector<const char*> describe(const std::vector<std::string>& names) {
  check(!names.empty() && names.size() <= 64);
  send(names.size());
  std::vector<const char*> result;
  for (const auto& name : names) {
    check(!name.empty() && name.size() <= 256);
    send(name.size());
    write(name.data(), name.size());
    result.push_back(name.c_str());
  }
  return result;
}

static size_t residentMiB() {
#ifdef _WIN32
  PROCESS_MEMORY_COUNTERS counters = {};
  if (GetProcessMemoryInfo(GetCurrentProcess(), &counters, sizeof(counters)))
    return counters.WorkingSetSize >> 20;
#else
  if (auto file = std::fopen("/proc/self/statm", "r")) {
    size_t pages = 0;
    auto ok = std::fscanf(file, "%*d %zu", &pages);
    std::fclose(file);
    if (ok == 1) return (pages * sysconf(_SC_PAGESIZE)) >> 20;
  }
#endif
  return 0;
}

static void serve(Ort::Env& env, Ort::SessionOptions& options, bool gpu) {
  auto size = word();
  check(size && size <= (1u << 30));
  std::vector<char> model(size);
  read(model.data(), size);
  Ort::Session session(env, model.data(), size, options);
  std::vector<char>().swap(model);
  if (gpu) {
    bool used = false;
    for (const auto& group : session.GetEpGraphAssignmentInfo()) {
      if (group.GetEpName() == "CUDAExecutionProvider" && !group.GetNodes().empty()) used = true;
    }
    check(used); // A wholly CPU graph cannot count as a CUDA timing.
  }
  auto inputs = session.GetInputNames(), outputs = session.GetOutputNames();
  const auto in = describe(inputs), out = describe(outputs);
  const auto memory = Ort::MemoryInfo::CreateCpu(OrtArenaAllocator, OrtMemTypeDefault);
  while (true) {
    send(residentMiB());
    check(std::fflush(stdout) == 0);
    std::vector<std::vector<float>> buffers(in.size());
    std::vector<Ort::Value> values;
    for (auto& data : buffers) {
      auto rank = word();
      check(rank <= 8);
      std::vector<int64_t> dims(rank);
      size_t n = 1;
      for (auto& d : dims) {
        d = word();
        check(d > 0 && d <= (1u << 27) / n);
        n *= d;
      }
      data.resize(n);
      read(data.data(), n * sizeof(float));
      values.emplace_back(Ort::Value::CreateTensor<float>(memory, data.data(), n, dims.data(), dims.size()));
    }
    const auto result = session.Run(Ort::RunOptions{nullptr}, in.data(), values.data(), in.size(),
                                    out.data(), out.size());
    for (const auto& value : result) {
      const auto info = value.GetTensorTypeAndShapeInfo();
      check(info.GetElementType() == ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT);
      auto dims = info.GetShape();
      send(dims.size());
      for (auto d : dims) send(d);
      write(value.GetTensorData<float>(), info.GetElementCount() * sizeof(float));
    }
  }
}

#ifdef _WIN32
int wmain(int argc, wchar_t** argv) {
#else
int main(int argc, char** argv) {
#endif
  try {
    check(argc == 6);
    const fs::path lib(argv[1]);
    check(lib.is_absolute());
    setup(lib, std::stoul(argv[4]));
    const auto mode = fs::path(argv[2]).string();
    if (mode == "driver") { probe(true); return 0; }
#ifdef _WIN32
    auto m = LoadLibraryExW(lib.c_str(), nullptr, LOAD_LIBRARY_SEARCH_SYSTEM32 | LOAD_LIBRARY_SEARCH_USER_DIRS);
#else
    auto m = dlopen(lib.c_str(), RTLD_NOW | RTLD_LOCAL);
#endif
    check(m != nullptr);
    auto get = reinterpret_cast<decltype(&OrtGetApiBase)>(symbol(m, "OrtGetApiBase"));
    check(get && std::string(get()->GetVersionString()) == "1.31.1");
    auto api = get()->GetApi(ORT_API_VERSION);
    check(api != nullptr);
    Ort::InitApi(api);
    Ort::Env env(ORT_LOGGING_LEVEL_ERROR, "ImageStride");
    env.DisableTelemetryEvents();
    if (mode == "probe") { probe(false); return 0; }
    const int threads = std::stoi(argv[3]);
    check(threads > 0 && threads <= 8);
    Ort::SessionOptions options;
    options.SetIntraOpNumThreads(threads).SetInterOpNumThreads(1).DisableMemPattern();
    if (std::stoi(argv[5])) options.DisableCpuMemArena();
    if (mode != "cpu") {
      cudaDriver();
      cuda(options, std::stoi(mode));
    }
    serve(env, options, mode != "cpu");
    return 0;
  } catch (...) {
    return 1; // Never forward model details, paths or raw ORT errors.
  }
}
