// The processor's CRC-32C, 8 bytes at a time, as `crc32c` of `@perryts/native`.
#include <stdint.h>
#include <string.h>
#if defined(__aarch64__)
#include <arm_acle.h>
#define T __attribute__((target("crc")))
#define S8 __crc32cd
#define S4 __crc32cw
#define S2 __crc32ch
#define S1 __crc32cb
#else
#include <nmmintrin.h>
#define T __attribute__((target("sse4.2")))
#define S8 _mm_crc32_u64
#define S4 _mm_crc32_u32
#define S2 _mm_crc32_u16
#define S1 _mm_crc32_u8
#endif
T uint32_t twin_crc32c(uint32_t crc, const uint8_t *b, uint32_t i, uint32_t to) {
  uint32_t c = ~crc;
  for (; i + 8 <= to; i += 8) { uint64_t v; memcpy(&v, b + i, 8); c = (uint32_t)S8(c, v); }
  if (i + 4 <= to) { uint32_t v; memcpy(&v, b + i, 4); c = S4(c, v); i += 4; }
  if (i + 2 <= to) { uint16_t v; memcpy(&v, b + i, 2); c = S2(c, v); i += 2; }
  if (i < to) c = S1(c, b[i]);
  return ~c;
}
