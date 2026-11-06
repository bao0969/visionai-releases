// VisionAI ESP32-C6 Wi-Fi CSI receiver for Arduino-ESP32 3.3.x (ESP-IDF 5.5).
//
// Board: ESP32C6 Dev Module, USB CDC On Boot: Enabled (JSON Lines go to the
// USB-Serial/JTAG port). Emits serial protocol v1 (docs/WIFI_SENSING.md):
// hello, status and csi_features. The firmware reports amplitude features only;
// it never infers presence. Lines starting with '#' are diagnostics that the
// web parser ignores.

#include <Preferences.h>
#include <WiFi.h>

#if __has_include("bootloader_random.h")
#include "bootloader_random.h"
#endif
#include "esp_crt_bundle.h"
#include "esp_http_client.h"
#include "esp_idf_version.h"
#include "esp_random.h"
#include "esp_wifi.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "lwip/ip_addr.h"
#include "ping/ping_sock.h"
#include "csi_history.h"

#if __has_include("wifi_secrets.h")
#include "wifi_secrets.h"
#endif
#ifndef SENSING_WIFI_SSID
#define SENSING_WIFI_SSID ""
#endif
#ifndef SENSING_WIFI_PASSWORD
#define SENSING_WIFI_PASSWORD ""
#endif

namespace {

constexpr int kProtocolVersion = 1;
constexpr const char *kFirmwareVersion = "0.6.4";
constexpr int kBins = 8;
constexpr uint32_t kReportPeriodMs = 200;      // 5 csi_features reports per second at most
constexpr uint32_t kStatusPeriodMs = 1000;
#ifndef SENSING_PING_INTERVAL_MS
#define SENSING_PING_INTERVAL_MS 25
#endif
// Small ICMP requests to the gateway so the AP keeps sending frames: 40/s by
// default, about 45 CSI frames/s, so a 300 ms lag still has a fresh reference.
constexpr uint32_t kPingIntervalMs = SENSING_PING_INTERVAL_MS;
constexpr uint32_t kReconnectPeriodMs = 10000;
constexpr uint32_t kFormatSwitchWindows = 10;  // windows without the locked CSI length before switching
constexpr int kQueueDepth = 128;
constexpr int kWindowCapacity = 128;

constexpr unsigned kMaxPairs = 384;            // HE20 CSI is 256 I/Q pairs; room for longer formats

struct CsiFeature {
  uint16_t amplitude[kBins];
  float mean;
  float jitter;      // 1 - Pearson r against the frame ~150 ms earlier; -1 when not comparable
  float jitterSlow;  // same against the frame ~300 ms earlier
  int8_t rssi;
  uint8_t channel;
  uint16_t csiLen;
};

QueueHandle_t featureQueue = nullptr;
portMUX_TYPE apLock = portMUX_INITIALIZER_UNLOCKED;
uint8_t apBssid[6] = {0};
bool apBound = false;
volatile bool wifiConnected = false;
volatile bool csiReapply = false;
volatile uint32_t csiReceived = 0;   // CSI frames from the associated AP
volatile uint32_t csiDropped = 0;    // frames lost because the queue was full
volatile uint32_t csiCallbacks = 0;  // every CSI callback, before the AP filter
volatile uint32_t csiOtherSource = 0;  // CSI frames from transmitters other than the AP
volatile uint32_t csiByFormat[8] = {0};  // AP frames by rx_ctrl.cur_bb_format
volatile uint32_t csiNearAp = 0;     // non-AP frames whose MAC differs from the BSSID only in the last byte
volatile uint32_t pingReplies = 0;
volatile uint32_t pingTimeouts = 0;
uint32_t sequence = 0;
// Drawn once per boot and sent as "boot" on hello, status and csi_features, so
// the server can tell a reboot (a new id) from a replayed post (the same id
// with a seq it has already seen) without guessing from the counters.
uint32_t bootId = 0;
esp_ping_handle_t pingHandle = nullptr;
bool credentialsConfigured = false;
// Results of the CSI setup calls. Repeated in the 5 s diagnostic line because a
// host that attaches after boot misses the first lines.
esp_err_t csiCallbackResult = ESP_FAIL;
esp_err_t csiConfigResult = ESP_FAIL;
esp_err_t promiscuousResult = ESP_FAIL;
esp_err_t csiEnableResult = ESP_FAIL;

uint16_t lockedLen = 0;
uint32_t windowsWithoutLocked = 0;
uint32_t lastReportMs = 0;
uint32_t lastStatusMs = 0;
uint32_t lastStatusPackets = 0;
uint32_t lastDiagnosticMs = 0;
uint32_t lastReconnectMs = 0;
uint32_t statusPps = 0;
uint32_t lastCsiObservedMs = 0;
uint32_t lastCsiObservedPackets = 0;
uint32_t lastCsiRecoveryMs = 0;
uint32_t csiRecoveries = 0;
uint32_t serialShortWrites = 0;
uint32_t serialLostBytes = 0;
constexpr uint32_t kCsiStallMs = 5000;
constexpr uint32_t kCsiRecoveryCooldownMs = 15000;
CsiFeature window[kWindowCapacity];

// Per-subcarrier power of recent AP frames with their arrival times, a ring
// owned by the Wi-Fi task (csiCallback), so it needs no lock. Each frame is
// compared with the newest frame at least kFastLagMs and kSlowLagMs older.
// Labeled recordings on the board: ~150 ms separated a hand waving over the
// board best; ~300 ms gave walking to and from the desk the most contrast
// (4-13x the typing level) because a walking body changes the channel slower.
constexpr uint32_t kFastLagMs = 150;
constexpr uint32_t kSlowLagMs = 300;
constexpr unsigned kRingFrames = 24;  // time-spaced history also survives high-rate AP bursts
uint16_t powerRing[kRingFrames][kMaxPairs] = {};
uint32_t ringTimeMs[kRingFrames] = {};
uint16_t currentPower[kMaxPairs] = {};
unsigned ringPairs = 0;
unsigned ringCount = 0;
unsigned ringNext = 0;  // slot the next frame is written to
uint32_t lastHistoryMs = 0;

#ifdef CSI_DEBUG_STREAM
// Debug build only (-DCSI_DEBUG_STREAM): every AP frame's trusted per-subcarrier
// power as a '#' line, for offline feature analysis of labeled recordings.
constexpr unsigned kStreamPairs = 192;
struct StreamFrame {
  uint32_t timeMs;
  int8_t rssi;
  uint16_t count;
  uint16_t power[kStreamPairs];
};
QueueHandle_t streamQueue = nullptr;
#endif

#ifdef CSI_DEBUG_RAW
// Debug build only (-DCSI_DEBUG_RAW): raw CSI bytes of two consecutive AP frames.
volatile bool rawRequest = false;
volatile int rawCaptured = 0;
int8_t rawFrames[2][768];
uint16_t rawLens[2];
bool rawInvalid[2];
uint8_t rawFormat[2];
#endif

// Per-length counters for the '#' diagnostic line; written only by loop().
constexpr int kLenSlots = 6;
uint16_t lenSeen[kLenSlots] = {0};
uint32_t lenCount[kLenSlots] = {0};

void uplinkEnqueue(const char *line, bool isStatus);

void emitLine(const char *line) {
  // One bounded ring-buffer item includes its newline. Separate zero-timeout
  // writes could silently lose either the JSON body or its delimiter.
  char framed[1536];  // also accommodates the optional 1400-byte debug stream
  const size_t length = strlen(line);
  if (length + 1 > sizeof(framed)) {
    ++serialShortWrites;
    serialLostBytes += length + 1;
    return;
  }
  memcpy(framed, line, length);
  framed[length] = '\n';
  const size_t written = Serial.write(reinterpret_cast<const uint8_t *>(framed), length + 1);
  if (written < length + 1) {
    ++serialShortWrites;
    serialLostBytes += length + 1 - written;
  }
}

// HE20 SU CSI on the ESP32-C6 is 256 I/Q pairs ordered from subcarrier -128.
// Measured on the board (raw dumps, 2026-10-01): pairs 0-4 and 128 are always
// zero (guard, DC), and pairs from about 196 up are often left over from an
// earlier frame, byte-identical across frames seconds apart. Using them made
// consecutive frames look uncorrelated (r ~0.3); the trusted range alone gives
// r 0.90-0.995. Other CSI lengths have not been observed and are used whole.
bool isTrustedPair(unsigned pair, unsigned pairs, bool invalidFirst = false) {
  return visionai_csi::trustedPair(pair, pairs, invalidFirst);
}

unsigned trustedPairCount(unsigned pairs, bool invalidFirst = false) {
  return visionai_csi::trustedCount(pairs, invalidFirst);
}

// Newest ring slot at least lagMs older than nowMs, or -1. A reference more than
// four lags old means frames stopped for a while; comparing across that gap
// would report the gap, not motion.
int ringReference(uint32_t nowMs, uint32_t lagMs) {
  return visionai_csi::reference(nowMs, lagMs, ringTimeMs, ringCount, ringNext);
}

// 1 - Pearson r of two per-subcarrier power vectors. Correlation ignores the
// frames' overall gain, so AGC steps do not register; a body moving near the
// path changes the shape and lowers it. -1 when either vector is flat.
float decorrelation(const uint16_t *x, const uint16_t *y, unsigned n) {
  int64_t sumX = 0, sumY = 0, sumXX = 0, sumYY = 0, sumXY = 0;
  for (unsigned i = 0; i < n; ++i) {
    const int64_t a = x[i], b = y[i];
    sumX += a; sumY += b; sumXX += a * a; sumYY += b * b; sumXY += a * b;
  }
  const double covariance = sumXY - sumX * static_cast<double>(sumY) / n;
  const double varianceX = sumXX - sumX * static_cast<double>(sumX) / n;
  const double varianceY = sumYY - sumY * static_cast<double>(sumY) / n;
  if (varianceX <= 0 || varianceY <= 0) return -1.0f;
  return static_cast<float>(1.0 - covariance / sqrt(varianceX * varianceY));
}

// Runs in the Wi-Fi task: bounded arithmetic and a non-blocking queue write only.
void csiCallback(void *, wifi_csi_info_t *info) {
  __atomic_fetch_add(&csiCallbacks, 1, __ATOMIC_RELAXED);
  if (!info || !info->buf || info->len < 2 * kBins + 4) return;
  uint8_t bssid[6];
  bool bound;
  portENTER_CRITICAL(&apLock);
  bound = apBound;
  memcpy(bssid, apBssid, sizeof(bssid));
  portEXIT_CRITICAL(&apLock);
  if (!bound || memcmp(info->mac, bssid, sizeof(bssid)) != 0) {
    __atomic_fetch_add(&csiOtherSource, 1, __ATOMIC_RELAXED);
    // Same OUI and middle bytes: likely another virtual BSSID of the same router.
    if (bound && memcmp(info->mac, bssid, 5) == 0) __atomic_fetch_add(&csiNearAp, 1, __ATOMIC_RELAXED);
    return;
  }
  __atomic_fetch_add(&csiByFormat[info->rx_ctrl.cur_bb_format & 0x7], 1, __ATOMIC_RELAXED);

  // Keep native pair indices: dropping four bytes must not turn a 256-pair HE
  // buffer into an unmasked 254-pair one containing stale guard/tail bytes.
  const bool invalidFirst = info->first_word_invalid;
  const unsigned pairs = info->len / 2;
  if (pairs < kBins) return;
  uint32_t sum[kBins] = {0};
  uint16_t count[kBins] = {0};
  uint32_t total = 0;
  const unsigned trusted = trustedPairCount(pairs, invalidFirst);
  const unsigned usable = trusted < kMaxPairs ? trusted : kMaxPairs;
  if (ringPairs != usable) {
    ringPairs = usable;
    ringCount = ringNext = 0;
  }
  unsigned index = 0;  // position among trusted pairs
  for (unsigned pair = 0; pair < pairs; ++pair) {
    if (!isTrustedPair(pair, pairs, invalidFirst)) continue;
    const int imaginary = info->buf[2 * pair];
    const int real = info->buf[2 * pair + 1];
    const uint32_t power = static_cast<uint32_t>(imaginary * imaginary + real * real);
    const unsigned bin = index * kBins / trusted;
    sum[bin] += power;
    ++count[bin];
    total += power;
    if (index < usable) currentPower[index] = static_cast<uint16_t>(power > 65535 ? 65535 : power);
    ++index;
  }
  const uint32_t nowMs = millis();
  const int fastReference = ringReference(nowMs, kFastLagMs);
  const int slowReference = ringReference(nowMs, kSlowLagMs);
#ifdef CSI_DEBUG_RAW
  // Copy two consecutive frames' raw bytes when loop() asks; loop() prints them.
  if (rawRequest && rawCaptured < 2 && info->len <= sizeof(rawFrames[0])) {
    memcpy(rawFrames[rawCaptured], info->buf, info->len);
    rawLens[rawCaptured] = info->len;
    rawInvalid[rawCaptured] = info->first_word_invalid;
    rawFormat[rawCaptured] = info->rx_ctrl.cur_bb_format;
    const int captured = rawCaptured + 1;  // ++ on a volatile is deprecated in C++20
    rawCaptured = captured;
    if (captured == 2) rawRequest = false;
  }
#endif
  CsiFeature feature;
  feature.jitter = fastReference < 0 ? -1.0f : decorrelation(currentPower, powerRing[fastReference], usable);
  feature.jitterSlow = slowReference < 0 ? -1.0f : decorrelation(currentPower, powerRing[slowReference], usable);
  if (visionai_csi::historyDue(nowMs, lastHistoryMs, ringCount)) {
    memcpy(powerRing[ringNext], currentPower, usable * sizeof(uint16_t));
    ringTimeMs[ringNext] = nowMs;
    ringNext = (ringNext + 1) % kRingFrames;
    if (ringCount < kRingFrames) ++ringCount;
    lastHistoryMs = nowMs;
  }
  for (int bin = 0; bin < kBins; ++bin) {
    // Mean squared I/Q amplitude per bin; avoids a square root in the Wi-Fi task.
    feature.amplitude[bin] = count[bin] ? static_cast<uint16_t>(sum[bin] / count[bin]) : 0;
  }
  feature.mean = static_cast<float>(total) / trusted;
  feature.rssi = info->rx_ctrl.rssi;
  feature.channel = info->rx_ctrl.channel;
  feature.csiLen = info->len;
  __atomic_fetch_add(&csiReceived, 1, __ATOMIC_RELAXED);
  if (xQueueSend(featureQueue, &feature, 0) != pdTRUE) {
    __atomic_fetch_add(&csiDropped, 1, __ATOMIC_RELAXED);
  }
#ifdef CSI_DEBUG_STREAM
  if (streamQueue) {
    StreamFrame frame;
    frame.timeMs = millis();
    frame.rssi = info->rx_ctrl.rssi;
    frame.count = usable < kStreamPairs ? usable : kStreamPairs;
    memcpy(frame.power, currentPower, frame.count * sizeof(uint16_t));
    xQueueSend(streamQueue, &frame, 0);
  }
#endif
}

void stopPing() {
  if (!pingHandle) return;
  esp_ping_stop(pingHandle);
  esp_ping_delete_session(pingHandle);
  pingHandle = nullptr;
}

void startPing() {
  stopPing();
  ip_addr_t target = {};
  if (!ipaddr_aton(WiFi.gatewayIP().toString().c_str(), &target)) return;
  esp_ping_config_t config = ESP_PING_DEFAULT_CONFIG();
  config.target_addr = target;
  config.count = ESP_PING_COUNT_INFINITE;
  config.interval_ms = kPingIntervalMs;
  config.timeout_ms = 1000;
  config.data_size = 32;
  esp_ping_callbacks_t callbacks = {};
  callbacks.on_ping_success = [](esp_ping_handle_t, void *) { __atomic_fetch_add(&pingReplies, 1, __ATOMIC_RELAXED); };
  callbacks.on_ping_timeout = [](esp_ping_handle_t, void *) { __atomic_fetch_add(&pingTimeouts, 1, __ATOMIC_RELAXED); };
  esp_err_t result = esp_ping_new_session(&config, &callbacks, &pingHandle);
  if (result == ESP_OK) result = esp_ping_start(pingHandle);
  Serial.printf("# gateway ping %s at %lu ms interval\n", esp_err_to_name(result),
                static_cast<unsigned long>(kPingIntervalMs));
}

void onWifiEvent(arduino_event_id_t event, arduino_event_info_t info) {
  switch (event) {
    case ARDUINO_EVENT_WIFI_STA_CONNECTED:
      portENTER_CRITICAL(&apLock);
      memcpy(apBssid, info.wifi_sta_connected.bssid, sizeof(apBssid));
      apBound = true;
      portEXIT_CRITICAL(&apLock);
      Serial.printf("# wifi associated channel=%u\n", info.wifi_sta_connected.channel);
      break;
    case ARDUINO_EVENT_WIFI_STA_GOT_IP:
      wifiConnected = true;
      Serial.printf("# wifi got ip=%s\n", WiFi.localIP().toString().c_str());
      csiReapply = true;  // ESP-CSI examples configure CSI on a connected station
      startPing();
      break;
    case ARDUINO_EVENT_WIFI_STA_DISCONNECTED:
      portENTER_CRITICAL(&apLock);
      apBound = false;
      portEXIT_CRITICAL(&apLock);
      wifiConnected = false;
      stopPing();
      Serial.printf("# wifi disconnected reason=%u\n", info.wifi_sta_disconnected.reason);
      break;
    default:
      break;
  }
}

esp_err_t enableCsi() {
  wifi_csi_config_t config = {};
#if CONFIG_IDF_TARGET_ESP32C5 || CONFIG_IDF_TARGET_ESP32C6 || CONFIG_IDF_TARGET_ESP32C61
  // ESP32-C6: wifi_csi_config_t is wifi_csi_acquire_config_t. A Wi-Fi 6 AP sends
  // HE SU frames to this station, so the HE flags are required (legacy + HT20 alone
  // produced zero AP CSI on the test router). The report loop locks onto one CSI length.
  config.enable = 1;
  config.acquire_csi_legacy = 1;
  config.acquire_csi_ht20 = 1;
  config.acquire_csi_ht40 = 1;
  config.acquire_csi_su = 1;
  config.acquire_csi_mu = 1;
  config.acquire_csi_dcm = 1;
  config.acquire_csi_beamformed = 1;
  config.acquire_csi_he_stbc = 2;
#else
  config.lltf_en = true;
  config.htltf_en = true;
  config.ltf_merge_en = true;
  config.channel_filter_en = true;
#endif
  csiCallbackResult = esp_wifi_set_csi_rx_cb(csiCallback, nullptr);
  if (csiCallbackResult != ESP_OK) return csiCallbackResult;
  csiConfigResult = esp_wifi_set_csi_config(&config);
  if (csiConfigResult != ESP_OK) return csiConfigResult;
  promiscuousResult = esp_wifi_set_promiscuous(true);
  csiEnableResult = esp_wifi_set_csi(true);
  return csiEnableResult;
}

void countLen(uint16_t len) {
  for (int i = 0; i < kLenSlots; ++i) {
    if (lenSeen[i] == len || lenSeen[i] == 0) {
      lenSeen[i] = len;
      ++lenCount[i];
      return;
    }
  }
}

// Returns the CSI length to aggregate: the locked one while it keeps arriving,
// otherwise the most frequent length in this window.
uint16_t selectLen(int packets) {
  uint16_t lens[kLenSlots] = {0};
  int counts[kLenSlots] = {0};
  bool lockedPresent = false;
  for (int i = 0; i < packets; ++i) {
    const uint16_t len = window[i].csiLen;
    if (len == lockedLen) lockedPresent = true;
    for (int slot = 0; slot < kLenSlots; ++slot) {
      if (lens[slot] == len || lens[slot] == 0) {
        lens[slot] = len;
        ++counts[slot];
        break;
      }
    }
  }
  if (lockedPresent) {
    windowsWithoutLocked = 0;
    return lockedLen;
  }
  if (lockedLen && ++windowsWithoutLocked < kFormatSwitchWindows) return 0;
  int best = 0;
  for (int slot = 1; slot < kLenSlots; ++slot) {
    if (counts[slot] > counts[best]) best = slot;
  }
  lockedLen = lens[best];
  windowsWithoutLocked = 0;
  return lockedLen;
}

void reportFeatures(uint32_t nowMs) {
  int packets = 0;
  CsiFeature feature;
  while (packets < kWindowCapacity && xQueueReceive(featureQueue, &feature, 0) == pdTRUE) {
    window[packets++] = feature;
    countLen(feature.csiLen);
  }
  // Drain anything beyond the window capacity so stale frames never leak into the next report.
  while (xQueueReceive(featureQueue, &feature, 0) == pdTRUE) {
    __atomic_fetch_add(&csiDropped, 1, __ATOMIC_RELAXED);
  }
  const uint32_t elapsedMs = nowMs - lastReportMs;
  lastReportMs = nowMs;
  if (!packets || !wifiConnected) return;
  const uint16_t len = selectLen(packets);
  if (!len) return;

  uint32_t sums[kBins] = {0};
  int32_t rssiSum = 0;
  double meanSum = 0;
  double meanSquares = 0;
  uint32_t used = 0;
  uint8_t channel = 0;
  double jitterSum = 0, jitterSlowSum = 0;
  uint32_t jitterCount = 0, jitterSlowCount = 0;
  for (int i = 0; i < packets; ++i) {
    if (window[i].csiLen != len) continue;
    if (window[i].jitter >= 0) {
      jitterSum += window[i].jitter;
      ++jitterCount;
    }
    if (window[i].jitterSlow >= 0) {
      jitterSlowSum += window[i].jitterSlow;
      ++jitterSlowCount;
    }
    for (int bin = 0; bin < kBins; ++bin) sums[bin] += window[i].amplitude[bin];
    rssiSum += window[i].rssi;
    meanSum += window[i].mean;
    meanSquares += static_cast<double>(window[i].mean) * window[i].mean;
    channel = window[i].channel;
    ++used;
  }
  if (!used) return;
  const double amplitudeMean = meanSum / used;
  // Temporal variance of the per-frame mean within this report window: a motion-related feature.
  const double amplitudeVariance = used > 1 ? fmax(0.0, meanSquares / used - amplitudeMean * amplitudeMean) : 0.0;
  const uint32_t pps = elapsedMs ? (used * 1000 + elapsedMs / 2) / elapsedMs : 0;
  // Mean frame-to-frame decorrelation in this window; omitted when no frame had a comparable predecessor.
  char jitterField[64] = "";
  int jitterLength = 0;
  if (jitterCount) {
    jitterLength = snprintf(jitterField, sizeof(jitterField), "\"jitter\":%.5f,", jitterSum / jitterCount);
  }
  if (jitterSlowCount && jitterLength >= 0 && jitterLength < static_cast<int>(sizeof(jitterField))) {
    snprintf(jitterField + jitterLength, sizeof(jitterField) - jitterLength, "\"jitterSlow\":%.5f,",
             jitterSlowSum / jitterSlowCount);
  }

  char line[512];
  int length = snprintf(line, sizeof(line),
      "{\"type\":\"csi_features\",\"protocolVersion\":%d,\"boot\":%lu,\"seq\":%lu,\"timeMs\":%lu,"
      "\"csiPackets\":%lu,\"windowPackets\":%lu,\"dropped\":%lu,\"rssi\":%ld,\"channel\":%u,"
      "\"csiLen\":%u,\"pps\":%lu,\"amplitudeMean\":%.1f,\"amplitudeVariance\":%.1f,%s\"amplitude\":[",
      kProtocolVersion, static_cast<unsigned long>(bootId), static_cast<unsigned long>(++sequence),
      static_cast<unsigned long>(nowMs), static_cast<unsigned long>(__atomic_load_n(&csiReceived, __ATOMIC_RELAXED)),
      static_cast<unsigned long>(used),
      static_cast<unsigned long>(__atomic_load_n(&csiDropped, __ATOMIC_RELAXED)),
      static_cast<long>(rssiSum / static_cast<int32_t>(used)), channel, len,
      static_cast<unsigned long>(pps), amplitudeMean, amplitudeVariance, jitterField);
  for (int bin = 0; bin < kBins && length > 0 && length < static_cast<int>(sizeof(line)); ++bin) {
    length += snprintf(line + length, sizeof(line) - length, "%s%lu", bin ? "," : "",
                       static_cast<unsigned long>(sums[bin] / used));
  }
  if (length > 0 && length + 3 < static_cast<int>(sizeof(line))) {
    snprintf(line + length, sizeof(line) - length, "]}");
    emitLine(line);
    uplinkEnqueue(line, false);
  }
}

const char *wifiState() {
  if (!credentialsConfigured) return "unconfigured";
  if (wifiConnected) return "connected";
  return WiFi.status() == WL_DISCONNECTED || WiFi.status() == WL_IDLE_STATUS ? "connecting" : "disconnected";
}

void reportStatus(uint32_t nowMs) {
  const uint32_t received = __atomic_load_n(&csiReceived, __ATOMIC_RELAXED);
  const uint32_t elapsedMs = nowMs - lastStatusMs;
  statusPps = elapsedMs ? ((received - lastStatusPackets) * 1000 + elapsedMs / 2) / elapsedMs : 0;
  lastStatusPackets = received;
  lastStatusMs = nowMs;
  const bool connected = wifiConnected;
  char line[384];
  snprintf(line, sizeof(line),
      "{\"type\":\"status\",\"protocolVersion\":%d,\"boot\":%lu,\"seq\":%lu,\"timeMs\":%lu,\"wifi\":\"%s\","
      "\"rssi\":%d,\"channel\":%u,\"csiEnabled\":%s,\"firmwareVersion\":\"%s\","
      "\"csiPackets\":%lu,\"dropped\":%lu,\"pps\":%lu}",
      kProtocolVersion, static_cast<unsigned long>(bootId), static_cast<unsigned long>(++sequence),
      static_cast<unsigned long>(nowMs), wifiState(), connected ? static_cast<int>(WiFi.RSSI()) : 0,
      connected ? static_cast<unsigned>(WiFi.channel()) : 0u,
      csiEnableResult == ESP_OK ? "true" : "false", kFirmwareVersion,
      static_cast<unsigned long>(received),
      static_cast<unsigned long>(__atomic_load_n(&csiDropped, __ATOMIC_RELAXED)),
      static_cast<unsigned long>(statusPps));
  emitLine(line);
  uplinkEnqueue(line, true);
}

void reportLengths() {
  char line[384];
  int length = snprintf(line, sizeof(line),
      "# csi rx_cb=%s config=%s promiscuous=%s enable=%s ip=%s ping_ok=%lu ping_timeout=%lu callbacks=%lu"
      " other_source=%lu near_ap=%lu recoveries=%lu serial_short=%lu serial_lost=%lu"
      " formats=%lu/%lu/%lu/%lu/%lu/%lu/%lu/%lu lengths locked=%u",
      esp_err_to_name(csiCallbackResult), esp_err_to_name(csiConfigResult),
      esp_err_to_name(promiscuousResult), esp_err_to_name(csiEnableResult),
      wifiConnected ? WiFi.localIP().toString().c_str() : "-",
      static_cast<unsigned long>(pingReplies), static_cast<unsigned long>(pingTimeouts),
      static_cast<unsigned long>(csiCallbacks), static_cast<unsigned long>(csiOtherSource),
      static_cast<unsigned long>(csiNearAp),
      static_cast<unsigned long>(csiRecoveries),
      static_cast<unsigned long>(serialShortWrites), static_cast<unsigned long>(serialLostBytes),
      static_cast<unsigned long>(csiByFormat[0]), static_cast<unsigned long>(csiByFormat[1]),
      static_cast<unsigned long>(csiByFormat[2]), static_cast<unsigned long>(csiByFormat[3]),
      static_cast<unsigned long>(csiByFormat[4]), static_cast<unsigned long>(csiByFormat[5]),
      static_cast<unsigned long>(csiByFormat[6]), static_cast<unsigned long>(csiByFormat[7]), lockedLen);
  for (int i = 0; i < kLenSlots && lenSeen[i] && length > 0 && length < static_cast<int>(sizeof(line)); ++i) {
    length += snprintf(line + length, sizeof(line) - length, " %u:%lu", lenSeen[i],
                       static_cast<unsigned long>(lenCount[i]));
  }
  emitLine(line);
}

// One blocking scan at boot: says whether the configured network is on 2.4 GHz
// in range, without printing its name. ESP32-C6 cannot join a 5 GHz-only SSID.
void reportScan() {
  const int networks = WiFi.scanNetworks();
  int matches = 0;
  char line[160];
  int length = snprintf(line, sizeof(line), "# scan networks=%d configured_ssid", networks);
  for (int i = 0; i < networks && length > 0 && length < static_cast<int>(sizeof(line)); ++i) {
    if (WiFi.SSID(i) != SENSING_WIFI_SSID) continue;
    ++matches;
    length += snprintf(line + length, sizeof(line) - length, " channel=%ld rssi=%ld",
                       static_cast<long>(WiFi.channel(i)), static_cast<long>(WiFi.RSSI(i)));
  }
  if (!matches && length > 0 && length < static_cast<int>(sizeof(line))) {
    snprintf(line + length, sizeof(line) - length, " not found on 2.4 GHz");
  }
  emitLine(line);
  WiFi.scanDelete();
}

// ---------------------------------------------------------------------------
// Network uplink. Once paired, the board posts its status and csi_features
// lines to the VisionAI server, so it can run on a phone charger anywhere.
// Pairing arrives once over USB from the signed-in dashboard as
//   {"cmd":"pair","url":"https://…/api/wifi-sensing/ingest","device":"esp-…","token":"…"}
// and is stored in NVS. The token is never printed. HTTPS is verified against
// the ESP-IDF Mozilla certificate bundle. Posts run in their own task so a slow
// network never delays CSI reporting; the server answers how often to post
// (2 s while a dashboard watches, 30 s otherwise, status only).
// ---------------------------------------------------------------------------
constexpr size_t kUplinkLineBytes = 480;
constexpr int kUplinkQueueDepth = 40;
constexpr int kUplinkMaxLines = 30;
struct UplinkLine { char text[kUplinkLineBytes]; };

QueueHandle_t uplinkQueue = nullptr;
portMUX_TYPE uplinkLock = portMUX_INITIALIZER_UNLOCKED;
char uplinkUrl[200] = "";
char uplinkDevice[24] = "";
char uplinkToken[48] = "";
char uplinkLatestStatus[kUplinkLineBytes] = "";
volatile bool uplinkPaired = false;
volatile bool uplinkActive = false;
volatile bool uplinkWake = false;  // post on the next tick instead of waiting out the interval
volatile uint32_t uplinkIntervalMs = 15000;
volatile uint32_t uplinkOk = 0;
volatile uint32_t uplinkFail = 0;
volatile int uplinkLastHttp = 0;
char serialCommand[512];
size_t serialCommandLength = 0;

void uplinkEnqueue(const char *line, bool isStatus) {
  if (!uplinkPaired || !uplinkQueue || strlen(line) >= kUplinkLineBytes) return;
  if (isStatus) {
    portENTER_CRITICAL(&uplinkLock);
    strncpy(uplinkLatestStatus, line, sizeof(uplinkLatestStatus) - 1);
    portEXIT_CRITICAL(&uplinkLock);
  }
  // Unwatched, the task posts only the newest status and discards the queue, so
  // queueing feature lines (5 per second, two 480-byte copies each once the
  // queue is full) was work thrown away.
  if (!isStatus && !uplinkActive) return;
  UplinkLine item;
  strncpy(item.text, line, sizeof(item.text) - 1);
  item.text[sizeof(item.text) - 1] = '\0';
  if (xQueueSend(uplinkQueue, &item, 0) != pdTRUE) {
    UplinkLine dropped;  // full: drop the oldest, keep the newest
    xQueueReceive(uplinkQueue, &dropped, 0);
    xQueueSend(uplinkQueue, &item, 0);
  }
}

// Appends `line` as a JSON string (the lines are JSON already, so only quotes
// and backslashes need escaping). Returns false when the body is full.
bool appendJsonString(char *body, size_t capacity, size_t &used, const char *line) {
  if (used + 1 >= capacity) return false;
  body[used++] = '"';
  for (const char *c = line; *c; ++c) {
    if (used + 3 >= capacity) return false;
    if (*c == '"' || *c == '\\') body[used++] = '\\';
    body[used++] = *c;
  }
  body[used++] = '"';
  body[used] = '\0';
  return true;
}

char uplinkResponse[256];
size_t uplinkResponseLength = 0;

esp_err_t uplinkHttpEvent(esp_http_client_event_t *event) {
  if (event->event_id == HTTP_EVENT_ON_DATA && event->data_len > 0) {
    const size_t room = sizeof(uplinkResponse) - 1 - uplinkResponseLength;
    const size_t take = static_cast<size_t>(event->data_len) < room ? event->data_len : room;
    memcpy(uplinkResponse + uplinkResponseLength, event->data, take);
    uplinkResponseLength += take;
    uplinkResponse[uplinkResponseLength] = '\0';
  }
  return ESP_OK;
}

void uplinkTask(void *) {
  static char body[16384];
  static char authorization[64];
  // This task's own copy of the pairing. A pair or unpair command rewrites the
  // shared strings from loop(); reading them mid-post could send a half-written
  // URL or token.
  static char url[sizeof(uplinkUrl)];
  static char device[sizeof(uplinkDevice)];
  esp_http_client_handle_t client = nullptr;
  uint32_t lastPostMs = 0;
  for (;;) {
    // Short ticks, so pairing and interval changes take effect at once.
    vTaskDelay(pdMS_TO_TICKS(200));
    if (!uplinkPaired || !wifiConnected) continue;
    if (!uplinkWake && millis() - lastPostMs < uplinkIntervalMs) continue;
    uplinkWake = false;
    lastPostMs = millis();
    portENTER_CRITICAL(&uplinkLock);
    const bool paired = uplinkPaired;
    memcpy(url, uplinkUrl, sizeof(url));
    memcpy(device, uplinkDevice, sizeof(device));
    snprintf(authorization, sizeof(authorization), "Bearer %s", uplinkToken);
    portEXIT_CRITICAL(&uplinkLock);
    if (!paired) continue;
    size_t used = snprintf(body, sizeof(body), "{\"lines\":[");
    int lines = 0;
    UplinkLine item;
    if (uplinkActive) {
      while (lines < kUplinkMaxLines && xQueueReceive(uplinkQueue, &item, 0) == pdTRUE) {
        if (lines && used + 1 < sizeof(body)) body[used++] = ',';
        if (!appendJsonString(body, sizeof(body), used, item.text)) break;
        ++lines;
      }
    } else {
      // Nobody watching: drop the backlog and send only the newest status.
      while (xQueueReceive(uplinkQueue, &item, 0) == pdTRUE) {}
      char status[kUplinkLineBytes];
      portENTER_CRITICAL(&uplinkLock);
      strncpy(status, uplinkLatestStatus, sizeof(status) - 1);
      status[sizeof(status) - 1] = '\0';
      portEXIT_CRITICAL(&uplinkLock);
      if (status[0] && appendJsonString(body, sizeof(body), used, status)) ++lines;
    }
    if (used + 3 >= sizeof(body)) continue;
    body[used++] = ']';
    body[used++] = '}';
    body[used] = '\0';
    esp_err_t result = ESP_FAIL;
    // Two tries: a kept-alive connection the server has since closed fails once,
    // and a fresh connection then succeeds.
    for (int attempt = 0; attempt < 2 && result != ESP_OK; ++attempt) {
      if (!client) {
        esp_http_client_config_t config = {};
        config.url = url;
        config.method = HTTP_METHOD_POST;
        config.timeout_ms = 8000;
        config.crt_bundle_attach = esp_crt_bundle_attach;
        config.disable_auto_redirect = true; // Never forward a bearer token to another origin or plaintext HTTP.
        config.keep_alive_enable = true;
        config.event_handler = uplinkHttpEvent;
        client = esp_http_client_init(&config);
        if (!client) break;
      }
      esp_http_client_set_url(client, url);
      esp_http_client_set_method(client, HTTP_METHOD_POST);
      esp_http_client_set_header(client, "Content-Type", "application/json");
      esp_http_client_set_header(client, "X-Device-Id", device);
      esp_http_client_set_header(client, "Authorization", authorization);
      esp_http_client_set_post_field(client, body, static_cast<int>(used));
      uplinkResponseLength = 0;
      uplinkResponse[0] = '\0';
      result = esp_http_client_perform(client);
      if (result != ESP_OK) {
        esp_http_client_cleanup(client);  // a broken connection is not reused
        client = nullptr;
      }
    }
    const int http = result == ESP_OK ? esp_http_client_get_status_code(client) : -1;
    uplinkLastHttp = http;
    if (http == 202) {
      __atomic_fetch_add(&uplinkOk, 1, __ATOMIC_RELAXED);
      uplinkActive = strstr(uplinkResponse, "\"active\":true") != nullptr;
      const char *interval = strstr(uplinkResponse, "\"intervalMs\":");
      if (interval) {
        const long value = strtol(interval + 13, nullptr, 10);
        if (value >= 1000 && value <= 60000) uplinkIntervalMs = static_cast<uint32_t>(value);
      }
    } else {
      __atomic_fetch_add(&uplinkFail, 1, __ATOMIC_RELAXED);
      if (http == 401) uplinkIntervalMs = 60000;  // revoked or wrong token: back off
    }
  }
}

bool validPairing(const char *url, const char *device, const char *token);

void uplinkLoad() {
  Preferences prefs;
  if (!prefs.begin("visionai", true)) return;
  prefs.getString("url", uplinkUrl, sizeof(uplinkUrl));
  prefs.getString("device", uplinkDevice, sizeof(uplinkDevice));
  prefs.getString("token", uplinkToken, sizeof(uplinkToken));
  prefs.end();
  uplinkPaired = validPairing(uplinkUrl, uplinkDevice, uplinkToken);
  uplinkWake = uplinkPaired;  // report in right after boot
}

// Copies the string value of `key` from a flat JSON object into out.
bool jsonString(const char *json, const char *key, char *out, size_t capacity) {
  char pattern[24];
  snprintf(pattern, sizeof(pattern), "\"%s\":\"", key);
  const char *start = strstr(json, pattern);
  if (!start) return false;
  start += strlen(pattern);
  const char *end = strchr(start, '"');
  if (!end || static_cast<size_t>(end - start) >= capacity) return false;
  memcpy(out, start, end - start);
  out[end - start] = '\0';
  return true;
}

bool validPairing(const char *url, const char *device, const char *token) {
  const bool urlOk = strncmp(url, "https://", 8) == 0
      && strstr(url, "/api/wifi-sensing/ingest") != nullptr;
  bool deviceOk = strlen(device) == 16 && strncmp(device, "esp-", 4) == 0;
  for (const char *c = device + 4; deviceOk && *c; ++c) deviceOk = isxdigit(static_cast<unsigned char>(*c));
  bool tokenOk = strlen(token) == 43;
  for (const char *c = token; tokenOk && *c; ++c) tokenOk = isalnum(static_cast<unsigned char>(*c)) || *c == '-' || *c == '_';
  return urlOk && deviceOk && tokenOk;
}

void handleSerialCommand(const char *line) {
  if (!strstr(line, "\"cmd\"")) return;
  if (strstr(line, "\"cmd\":\"unpair\"")) {
    Preferences prefs;
    if (prefs.begin("visionai", false)) { prefs.clear(); prefs.end(); }
    portENTER_CRITICAL(&uplinkLock);
    uplinkPaired = false;
    uplinkUrl[0] = uplinkDevice[0] = uplinkToken[0] = '\0';
    portEXIT_CRITICAL(&uplinkLock);
    emitLine("{\"type\":\"unpaired\",\"protocolVersion\":1}");
    return;
  }
  if (!strstr(line, "\"cmd\":\"pair\"")) return;
  char url[200], device[24], token[48];
  if (!jsonString(line, "url", url, sizeof(url)) || !jsonString(line, "device", device, sizeof(device))
      || !jsonString(line, "token", token, sizeof(token)) || !validPairing(url, device, token)) {
    emitLine("{\"type\":\"pair_error\",\"protocolVersion\":1}");
    return;
  }
  Preferences prefs;
  if (!prefs.begin("visionai", false)) {
    emitLine("{\"type\":\"pair_error\",\"protocolVersion\":1}");
    return;
  }
  prefs.putString("url", url);
  prefs.putString("device", device);
  prefs.putString("token", token);
  prefs.end();
  portENTER_CRITICAL(&uplinkLock);
  strncpy(uplinkUrl, url, sizeof(uplinkUrl) - 1);
  strncpy(uplinkDevice, device, sizeof(uplinkDevice) - 1);
  strncpy(uplinkToken, token, sizeof(uplinkToken) - 1);
  uplinkPaired = true;
  portEXIT_CRITICAL(&uplinkLock);
  uplinkIntervalMs = 2000;  // report in quickly so the dashboard sees the board
  uplinkWake = true;
  char reply[96];
  snprintf(reply, sizeof(reply), "{\"type\":\"paired\",\"protocolVersion\":1,\"device\":\"%s\"}", device);
  emitLine(reply);
}

void readSerialCommands() {
  while (Serial.available() > 0) {
    const int c = Serial.read();
    if (c < 0) break;
    if (c == '\n' || c == '\r') {
      if (serialCommandLength) {
        serialCommand[serialCommandLength] = '\0';
        handleSerialCommand(serialCommand);
      }
      serialCommandLength = 0;
    } else if (serialCommandLength + 1 < sizeof(serialCommand)) {
      serialCommand[serialCommandLength++] = static_cast<char>(c);
    } else {
      serialCommandLength = 0;  // overlong: discard
    }
  }
}

void reportUplink() {
  char line[160];
  snprintf(line, sizeof(line), "# uplink paired=%s device=%s active=%s interval_ms=%lu ok=%lu fail=%lu last_http=%d",
           uplinkPaired ? "yes" : "no", uplinkPaired ? uplinkDevice : "-", uplinkActive ? "yes" : "no",
           static_cast<unsigned long>(uplinkIntervalMs), static_cast<unsigned long>(uplinkOk),
           static_cast<unsigned long>(uplinkFail), uplinkLastHttp);
  emitLine(line);
}

}  // namespace

void setup() {
#if ARDUINO_USB_CDC_ON_BOOT && !ARDUINO_USB_MODE_TINYUSB
  // Room for several report lines: with the default buffer and a zero timeout,
  // whole lines were dropped whenever the host read late.
  Serial.setTxBufferSize(4096);
#endif
  Serial.begin(115200);
#if ARDUINO_USB_CDC_ON_BOOT && !ARDUINO_USB_MODE_TINYUSB
  // The bundled core caps a blocked item at 20 attempts: ~40 ms with 2 ms
  // waits. A connected host gets time to drain; standalone uplink stays bounded.
  Serial.setTxTimeoutMs(2);
#endif
  delay(300);
  // Before Wi-Fi starts the RNG has no RF noise to draw on; the bootloader's
  // internal entropy source makes this first draw truly random. It must be off
  // again before Wi-Fi starts, so it is enabled only around this one call.
#if __has_include("bootloader_random.h")
  bootloader_random_enable();
  bootId = esp_random();
  bootloader_random_disable();
#else
  bootId = esp_random();
#endif
  char hello[320];
  snprintf(hello, sizeof(hello),
      "{\"type\":\"hello\",\"protocolVersion\":%d,\"boot\":%lu,\"seq\":%lu,\"timeMs\":%lu,\"chip\":\"ESP32-C6\","
      "\"firmwareVersion\":\"%s\",\"firmware\":\"arduino-csi\",\"bins\":%d,\"core\":\"%s\",\"idf\":\"%s\"}",
      kProtocolVersion, static_cast<unsigned long>(bootId), static_cast<unsigned long>(++sequence),
      static_cast<unsigned long>(millis()), kFirmwareVersion, kBins, ESP_ARDUINO_VERSION_STR, esp_get_idf_version());
  emitLine(hello);

#ifdef CSI_DEBUG_STREAM
  streamQueue = xQueueCreate(48, sizeof(StreamFrame));
#endif
  featureQueue = xQueueCreate(kQueueDepth, sizeof(CsiFeature));
  if (!featureQueue) {
    emitLine("# csi queue allocation failed");
    return;
  }
  credentialsConfigured = strlen(SENSING_WIFI_SSID) > 0;
  WiFi.onEvent(onWifiEvent);
  WiFi.mode(WIFI_STA);
  WiFi.setSleep(false);  // power save would drop most CSI frames
  WiFi.setAutoReconnect(true);
  if (credentialsConfigured) {
    reportScan();
    WiFi.begin(SENSING_WIFI_SSID, SENSING_WIFI_PASSWORD);
    lastReconnectMs = millis();
  } else {
    emitLine("# wifi unconfigured: copy wifi_secrets.example.h to wifi_secrets.h");
  }
  enableCsi();
  uplinkQueue = xQueueCreate(kUplinkQueueDepth, sizeof(UplinkLine));
  uplinkLoad();
  if (uplinkQueue) xTaskCreate(uplinkTask, "csi_uplink", 8192, nullptr, 3, nullptr);
  lastReportMs = lastStatusMs = lastDiagnosticMs = millis();
}

void loop() {
  if (!featureQueue) {
    delay(1000);
    return;
  }
  const uint32_t nowMs = millis();
  readSerialCommands();
#ifdef CSI_DEBUG_STREAM
  {
    static StreamFrame frame;
    static char line[1400];
    while (streamQueue && xQueueReceive(streamQueue, &frame, 0) == pdTRUE) {
      int length = snprintf(line, sizeof(line), "# f t=%lu r=%d p=", static_cast<unsigned long>(frame.timeMs), frame.rssi);
      for (unsigned i = 0; i < frame.count && length > 0 && length < static_cast<int>(sizeof(line)) - 8; ++i) {
        length += snprintf(line + length, sizeof(line) - length, i ? ",%u" : "%u", frame.power[i]);
      }
      emitLine(line);
    }
  }
#endif
  if (csiReapply) {
    csiReapply = false;
    enableCsi();
  }
  const uint32_t received = __atomic_load_n(&csiReceived, __ATOMIC_RELAXED);
  if (!wifiConnected || received != lastCsiObservedPackets) {
    lastCsiObservedMs = nowMs;
    lastCsiObservedPackets = received;
  } else if (nowMs - lastCsiObservedMs >= kCsiStallMs
             && nowMs - lastCsiRecoveryMs >= kCsiRecoveryCooldownMs) {
    // Wi-Fi connected is not evidence of CSI delivery. Recover the CSI driver
    // only, without disconnecting Wi-Fi, changing pairing or fabricating data.
    lastCsiRecoveryMs = nowMs;
    ++csiRecoveries;
    esp_wifi_set_csi(false);
    enableCsi();
  }
  if (nowMs - lastReportMs >= kReportPeriodMs) reportFeatures(nowMs);
  if (nowMs - lastStatusMs >= kStatusPeriodMs) reportStatus(nowMs);
  if (nowMs - lastDiagnosticMs >= 5000) {
    reportLengths();
    reportUplink();
    lastDiagnosticMs = nowMs;
#ifdef CSI_DEBUG_RAW
    if (rawCaptured == 2) {
      for (int f = 0; f < 2; ++f) {
        Serial.printf("# raw f=%d len=%u invalid=%d format=%u bytes=", f, rawLens[f], rawInvalid[f], rawFormat[f]);
        for (unsigned i = 0; i < rawLens[f]; ++i) Serial.printf("%d,", rawFrames[f][i]);
        Serial.write('\n');
      }
      rawCaptured = 0;
    }
    if (wifiConnected) rawRequest = true;
#endif
  }
  if (wifiConnected) lastReconnectMs = nowMs;
  if (credentialsConfigured && !wifiConnected && nowMs - lastReconnectMs >= kReconnectPeriodMs) {
    // Auto-reconnect covers most drops; this restarts association if it gave up.
    WiFi.disconnect();
    WiFi.begin(SENSING_WIFI_SSID, SENSING_WIFI_PASSWORD);
    lastReconnectMs = nowMs;
  }
  delay(10);
}
