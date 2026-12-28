// One read-only input, one bitmap, one process. See desktop/raw/native.cjs.
#include <libraw/libraw.h>
#include <omp.h>
#include <array>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <memory>
#ifdef _WIN32
#include <fcntl.h>
#include <io.h>
#endif

namespace {
enum Status { ok = 0, invalid = 1, unsupported = 2, failed = 3, skipThumbnail = 4, ioError = 5 };
using Header = std::array<unsigned char, 192>;

// Explicit offsets, no struct padding or string interpolation. Both targets
// are little endian. Never serialize EXIF blocks or bytes past a string's NUL.
template <class T> void put(Header& header, size_t offset, T value) {
    static_assert(sizeof(T) == 4);
    std::memcpy(header.data() + offset, &value, sizeof(value));
}

void name(Header& header, size_t offset, const char (&text)[64]) {
    for (size_t i = 0; i < 64 && text[i]; ++i)
        header[offset + i] = static_cast<unsigned char>(text[i]);
}

int decodeFrame(char mode, int fbdd, bool recover, int threads) {
    const bool thumbnail = mode == 't';
    const bool linear = mode == 'l';
    omp_set_dynamic(0);
    omp_set_num_threads(threads);
#ifdef _WIN32
    if (_setmode(_fileno(stdin), _O_BINARY) == -1 || _setmode(_fileno(stdout), _O_BINARY) == -1)
        return ioError;
#endif
    // The parent passes the open file as stdin, never a shell argument.
    if (std::fseek(stdin, 0, SEEK_END)) return ioError;
    const long size = std::ftell(stdin);
    if (size <= 0 || size > 512 * 1024 * 1024 || std::fseek(stdin, 0, SEEK_SET)) return invalid;
    auto input = std::unique_ptr<unsigned char[]>(new unsigned char[size]);
    if (std::fread(input.get(), 1, size, stdin) != static_cast<size_t>(size)) return ioError;
    std::fclose(stdin);

    // LibRaw owns large internal tables. Keep them off the Windows stack.
    auto raw = std::make_unique<LibRaw>(LIBRAW_OPTIONS_NO_DATAERR_CALLBACK);
    if (raw->open_buffer(input.get(), size) != LIBRAW_SUCCESS) return unsupported;
    const auto& data = raw->imgdata;
    const auto& sensor = data.sizes;
    const auto& camera = data.idata;
    const uint64_t pixels = uint64_t(sensor.raw_width) * sensor.raw_height;
    const bool bayer = !camera.is_foveon && camera.filters > 1000 && camera.colors == 3;
    const int fullWidth = (sensor.flip & 4) ? sensor.height : sensor.width;
    const int fullHeight = (sensor.flip & 4) ? sensor.width : sensor.height;
    if (thumbnail && (!bayer || sensor.pixel_aspect != 1 || fullWidth % 2 || fullHeight % 2 ||
                      pixels > 64000000)) return skipThumbnail;
    if (!pixels || pixels > 160000000 || (fbdd && !bayer)) return unsupported;
    // Upstream changed X-Trans interpolation in 0.22.3. Keep the original
    // developer for the existing look on these cameras.
    if (!linear && camera.filters == 9) return unsupported;

    Header header{};
    std::memcpy(header.data(), "ISR1", 4);
    header[4] = mode;
    header[5] = static_cast<unsigned char>(fbdd);
    header[6] = recover;
    header[7] = bayer;
    put(header, 8, LibRaw::versionNumber());
    put(header, 12, threads);
    put(header, 40, data.other.iso_speed);
    put(header, 44, data.other.focal_len);
    put(header, 48, data.other.shutter);
    put(header, 52, data.other.aperture);
    name(header, 64, camera.make);
    name(header, 128, camera.model);

    auto& p = raw->imgdata.params;
    p.fbdd_noiserd = fbdd;
    p.half_size = thumbnail;
    p.use_camera_wb = 1;
    p.output_color = 1;
    p.output_bps = (linear || recover) ? 16 : 8;
    p.gamm[0] = (linear || recover) ? 1 : 1.0 / 2.4;
    p.gamm[1] = (linear || recover) ? 1 : 12.92;
    p.highlight = recover ? 2 : 0;
    p.bright = (!linear && recover) ? 0.5f : 1.0f;
    p.no_auto_bright = linear;
    if (raw->unpack() || raw->dcraw_process() || raw->error_count()) return failed;

    int width, height, colors, bits;
    raw->get_mem_image_format(&width, &height, &colors, &bits);
    if (width <= 0 || height <= 0 || uint64_t(width) * height > 160000000 ||
        (colors != 3 && colors != 1) || bits != ((linear || recover) ? 16 : 8)) return unsupported;
    if (thumbnail && (width * 2 != fullWidth || height * 2 != fullHeight || colors != 3))
        return skipThumbnail;
    // An uncalibrated camera-space array must never be called linear sRGB.
    if (linear && (colors != 3 || raw->get_internal_data_pointer()->internal_output_params.raw_color))
        return unsupported;
    const int stride = width * colors * (bits / 8);
    const int bytes = stride * height;
    put(header, 16, width);
    put(header, 20, height);
    put(header, 24, colors);
    put(header, 28, bits);
    put(header, 32, stride);
    put(header, 36, bytes);

    auto bitmap = std::unique_ptr<unsigned char[]>(new unsigned char[bytes]);
    if (raw->copy_mem_image(bitmap.get(), stride, 0)) return failed;
    raw.reset();
    input.reset();
    if (std::fwrite(header.data(), 1, header.size(), stdout) != header.size()) return ioError;
    // Limit individual pipe writes, especially on Windows where the CRT
    // can otherwise request hundreds of MiB in one WriteFile operation.
    constexpr int block = 256 * 1024;
    for (int offset = 0; offset < bytes; offset += block) {
        const size_t count = (bytes - offset < block) ? bytes - offset : block;
        if (std::fwrite(bitmap.get() + offset, 1, count, stdout) != count) return ioError;
    }
    if (std::fflush(stdout)) return ioError;
    return ok;
}
} // namespace

int main(int argc, char** argv) {
    if (argc == 2 && std::strcmp(argv[1], "--version") == 0) {
        std::puts(LibRaw::version());
        return ok;
    }
    if (argc != 5) return invalid;
    for (int i = 1; i < argc; ++i)
        if (std::strlen(argv[i]) != 1) return invalid;
    const char mode = argv[1][0];
    const int fbdd = argv[2][0] - '0', recover = argv[3][0] - '0', threads = argv[4][0] - '0';
    if (!std::strchr("plt", mode) || fbdd < 0 || fbdd > 2 || recover < 0 || recover > 1 ||
        (mode == 't' && (fbdd || recover)) || threads < 1 || threads > 4) return invalid;
    try {
        return decodeFrame(mode, fbdd, recover != 0, threads);
    } catch (...) {
        return failed;
    }
}
