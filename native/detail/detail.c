// Opaque RGB16 development only. Keep the arithmetic and neighbour order
// in src/engine/develop/noise.ts, including double sums and float stores.
// Build with scripts/build-detail.mjs, without contraction or reassociation.
typedef double Pair __attribute__((vector_size(16), aligned(1), may_alias));
#define EXPORT(name) __attribute__((export_name(#name)))
enum { radius = 16, rows = 2 * radius + 1, stride = EDGE + 2 * radius + 1 };
static float tile[2][EDGE * EDGE * 4];
static double Y[rows * stride], R[rows * stride], B[rows * stride], A[rows * stride];

EXPORT(buffer) float *buffer(void) { return tile[0]; }

static inline Pair read2(const double *p) { return *(const Pair *)p; }
static inline Pair clip(Pair x, double a, double b) {
  return __builtin_elementwise_max((Pair){a, a}, __builtin_elementwise_min((Pair){b, b}, x));
}
static inline int pos(int y) { return ((y + rows) % rows) * stride + radius; }

// Each scanline has zero-weight margins plus one initialized spare lane
// for odd widths. The actual RGBA reads and writes never cross a row.
static void load(const float *src, int y, int w, int h, int color) {
  int base = pos(y);
  for (int x = -radius; x <= w + radius; x++) {
    int i = base + x;
    if (y < 0 || y >= h || x < 0 || x >= w) {
      A[i] = Y[i] = R[i] = B[i] = 0;
    } else {
      const float *q = src + 4 * (y * w + x);
      A[i] = 255;
      Y[i] = q[0] * .299 + q[1] * .587 + q[2] * .114;
      if (color) {
        R[i] = q[0] - Y[i];
        B[i] = q[2] - Y[i];
      }
    }
  }
}

EXPORT(noise) int noise(int w, int h, double lum, double chroma, double invY, double invC,
                        double contrast, int dist, double smooth) {
  if (w < 1 || h < 1 || w > EDGE || h > EDGE || dist < 2 || dist > 5) return 0;
  for (int y = -5; y < 5; y++) load(tile[0], y, w, h, 1);
  for (int y = 0; y < h; y++) {
    load(tile[0], y + 5, w, h, 1);
    int offsets[24], count = 0;
    double wy[24], wc[24];
    for (int ring = 0; ring < (chroma ? 3 : 2); ring++) {
      int k = ring == 0 ? 1 : ring == 1 ? 2 : dist;
      for (int u = -1; u <= 1; u++) for (int v = -1; v <= 1; v++) {
        if (!u && !v) continue;
        double base = ((u && v ? .65 : 1.) * 255.) / 255.;
        offsets[count] = pos(y + v * k) + u * k;
        wy[count] = base * (ring ? .48 : 1.);
        wc[count++] = base * (ring == 2 ? smooth : ring ? .7 : 1.);
      }
    }
    for (int x = 0; x < w; x += 2) {
      int i = pos(y) + x;
      Pair mid = read2(Y+i), cr = read2(R+i), cb = read2(B+i);
      Pair wY = {1,1}, wC = {1,1}, dy = {0}, dr = {0}, db = {0}, variance = {0};
      for (int n = 0; n < count; n++) {
        int j = offsets[n] + x;
        Pair diff = read2(Y+j) - mid, red = read2(R+j) - cr, blue = read2(B+j) - cb;
        Pair valid = read2(A+j) * (1. / 255.);
        Pair tone = diff * diff, color = red * red + blue * blue;
        if (n < 16 && lum) {
          Pair den = 1. + tone * invY + color * .000064, mass = (valid * wy[n]) / (den * den);
          wY += mass;
          dy += mass * diff;
          variance += mass * tone;
        }
        if (chroma) {
          Pair den = 1. + tone * .00028 + color * invC, mass = (valid * wc[n]) / (den * den);
          wC += mass;
          dr += mass * red;
          db += mass * blue;
        }
      }
      Pair local = variance / wY, bump = (dy / wY) * lum * (1. - (contrast * local) / (local + 45.));
      Pair red = (dr / wC) * chroma, blue = (db / wC) * chroma;
      Pair green = (.299 * red + .114 * blue) / .587;
      int p = 4 * (y * w + x);
      for (int lane = 0; lane < 2 && x + lane < w; lane++, p += 4) {
        tile[1][p] = __builtin_fmin(255., __builtin_fmax(0., tile[0][p] + bump[lane] + red[lane]));
        tile[1][p+1] = __builtin_fmin(255., __builtin_fmax(0., tile[0][p+1] + bump[lane] - green[lane]));
        tile[1][p+2] = __builtin_fmin(255., __builtin_fmax(0., tile[0][p+2] + bump[lane] + blue[lane]));
        tile[1][p+3] = 255;
      }
    }
  }
  return 1;
}

static inline Pair blur(int y, int x, int k) {
  Pair sum = {0}, den = {0};
  for (int u = -1; u <= 1; u++) for (int v = -1; v <= 1; v++) {
    int j = pos(y + v * k) + x + u * k;
    Pair weight = read2(A+j) * (double)((u ? 1 : 2) * (v ? 1 : 2));
    sum += read2(Y+j) * weight;
    den += weight;
  }
  // Only the discarded lane at an odd right edge can have zero mass.
  return sum / __builtin_elementwise_max(den, (Pair){1,1});
}

EXPORT(micro) int micro(int w, int h, int reverse, double gain, double detail, double mask,
                        double r2, double r3, double scale, double texture, double clarity, double dehaze) {
  if (w < 1 || h < 1 || w > EDGE || h > EDGE) return 0;
  const float *src = tile[!!reverse];
  float *dst = tile[!reverse];
  for (int y = -radius; y < radius; y++) load(src, y, w, h, 0);
  for (int y = 0; y < h; y++) {
    load(src, y + radius, w, h, 0);
    for (int x = 0; x < w; x += 2) {
      Pair mid = read2(Y + pos(y) + x), a = blur(y,x,1), b = blur(y,x,2), low = a + (b-a) * r2;
      if (r3) low += (blur(y,x,3) - b) * r3;
      Pair fine = mid - a, delta = b - mid, alpha = {1,1};
      if (mask > 0.) {
        Pair edge = __builtin_elementwise_abs(fine) + __builtin_elementwise_abs(delta);
        alpha = clip((edge - mask * mask * 22.) / (1. + 10. * mask), 0, 1);
      }
      Pair sharp = gain * alpha * scale * ((mid - low) * .88 + fine * detail * .86);
      Pair med = texture || clarity ? blur(y,x,4) : mid;
      Pair broad = clarity ? (blur(y,x,8) + blur(y,x,12) + blur(y,x,16)) / 3. : mid;
      Pair lift = sharp + texture * clip(a - med, -24, 24) + clarity * clip(med - broad, -42, 42);
      int p = 4 * (y * w + x);
      for (int lane = 0; lane < 2 && x + lane < w; lane++, p += 4) {
        for (int k = 0; k < 3; k++) {
          double c = src[p+k];
          dst[p+k] = c + lift[lane] + dehaze * (c - 170.);
        }
        dst[p+3] = 255;
      }
    }
  }
  return 1;
}
