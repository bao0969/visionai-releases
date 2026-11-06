#pragma once
#include <stdint.h>

namespace visionai_csi {
// Decimate HISTORY storage, not amplitude/report samples. A 24-slot ring then
// spans >500 ms even when AP traffic bursts at hundreds of frames per second.
constexpr uint32_t kHistorySpacingMs = 22;
constexpr bool historyDue(uint32_t now, uint32_t last, unsigned count) {
  return count == 0 || static_cast<uint32_t>(now - last) >= kHistorySpacingMs;
}

constexpr bool trustedPair(unsigned pair, unsigned rawPairs, bool invalidFirst) {
  if (invalidFirst && pair < 2) return false;
  if (rawPairs != 256) return pair < rawPairs;
  return (pair >= 6 && pair <= 126) || (pair >= 130 && pair <= 195);
}

constexpr unsigned trustedCount(unsigned rawPairs, bool invalidFirst) {
  // Invalid first four BYTES do not shift native HE subcarrier indices. They
  // are already outside the trusted HE ranges; 256 must not become 254.
  return rawPairs == 256 ? 187 : rawPairs - (invalidFirst && rawPairs >= 2 ? 2 : 0);
}

template <unsigned Slots>
constexpr int reference(uint32_t now, uint32_t lag, const uint32_t (&times)[Slots],
                        unsigned count, unsigned next) {
  for (unsigned back = 1; back <= count; ++back) {
    const unsigned slot = (next + Slots - back) % Slots;
    const uint32_t age = now - times[slot];
    if (age >= lag) return age <= 4 * lag ? static_cast<int>(slot) : -1;
  }
  return -1;
}

// Compile-time regressions execute with the actual target compiler. This is
// timing/index correctness, never evidence of physical human recognition.
constexpr bool burstKeepsBothLags() {
  uint32_t times[24] = {};
  unsigned count = 0, next = 0;
  uint32_t last = 0;
  for (uint32_t now = 0; now <= 1000; now += 5) {
    if (historyDue(now, last, count)) {
      times[next] = now;
      next = (next + 1) % 24;
      if (count < 24) ++count;
      last = now;
    }
  }
  const int fast = reference(1000, 150, times, count, next);
  const int slow = reference(1000, 300, times, count, next);
  return fast >= 0 && slow >= 0 && 1000 - times[fast] >= 150
    && 1000 - times[fast] < 175 && 1000 - times[slow] >= 300
    && 1000 - times[slow] < 325 && reference(3000, 300, times, count, next) == -1;
}
static_assert(burstKeepsBothLags(), "burst history must retain both lags and reject gaps");
static_assert(!historyDue(5, 0xfffffff0u, 24) && historyDue(6, 0xfffffff0u, 24),
              "history spacing must survive millis wrap");
static_assert(trustedCount(256, true) == trustedCount(256, false)
              && trustedPair(6, 256, true) && !trustedPair(128, 256, true)
              && !trustedPair(196, 256, true) && trustedCount(64, true) == 62,
              "invalid first word must preserve native HE mask");
}  // namespace visionai_csi
