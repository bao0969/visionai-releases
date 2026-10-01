#include <inttypes.h>
#include <stdbool.h>
#include <stdio.h>
#include <string.h>

#include "esp_event.h"
#include "esp_netif.h"
#include "esp_timer.h"
#include "esp_wifi.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "freertos/task.h"
#include "nvs_flash.h"
#include "sdkconfig.h"

#define PROTOCOL_VERSION 1
#define FIRMWARE_VERSION "0.1.0"
#define BINS 8
#define QUEUE_DEPTH 64

typedef struct {
    uint16_t amplitude[BINS];
    int8_t rssi;
    uint8_t channel;
    uint16_t csi_len;
} csi_feature_t;

static QueueHandle_t s_queue;
static portMUX_TYPE s_lock = portMUX_INITIALIZER_UNLOCKED;
static uint8_t s_ap_bssid[6];
static bool s_ap_bound;
static volatile bool s_wifi_connected;
static volatile bool s_connect_requested;
static uint32_t s_received;
static uint32_t s_dropped;
static uint32_t s_sequence;

static void emit_status(const char *wifi_state, int rssi, uint8_t channel)
{
    printf("{\"type\":\"status\",\"protocolVersion\":%d,\"seq\":%" PRIu32
           ",\"timeMs\":%" PRIu64 ",\"wifi\":\"%s\",\"rssi\":%d,\"channel\":%u"
           ",\"csiEnabled\":true,\"firmwareVersion\":\"" FIRMWARE_VERSION "\",\"csiPackets\":%" PRIu32 ",\"dropped\":%" PRIu32 "}\n",
           PROTOCOL_VERSION, ++s_sequence, (uint64_t)(esp_timer_get_time() / 1000),
           wifi_state, rssi, channel, __atomic_load_n(&s_received, __ATOMIC_RELAXED),
           __atomic_load_n(&s_dropped, __ATOMIC_RELAXED));
    fflush(stdout);
}

/* This callback runs in the Wi-Fi task. Only bounded I/Q work and a nonblocking queue write occur here. */
static void csi_callback(void *ctx, wifi_csi_info_t *data)
{
    (void)ctx;
    if (!data || !data->buf || data->len < 32) return;
    uint8_t bssid[6];
    bool bound;
    portENTER_CRITICAL(&s_lock);
    bound = s_ap_bound;
    memcpy(bssid, s_ap_bssid, sizeof(bssid));
    portEXIT_CRITICAL(&s_lock);
    if (!bound || memcmp(data->mac, bssid, sizeof(bssid)) != 0) return;

    csi_feature_t feature = { .rssi = data->rx_ctrl.rssi,
                              .channel = data->rx_ctrl.channel, .csi_len = data->len };
    unsigned start = data->first_word_invalid ? 4 : 0;
    unsigned pairs = (data->len - start) / 2;
    if (pairs < BINS) return;
    uint32_t sum[BINS] = {0};
    uint16_t count[BINS] = {0};
    for (unsigned pair = 0; pair < pairs; ++pair) {
        unsigned offset = start + 2 * pair;
        int i = data->buf[offset];
        int q = data->buf[offset + 1];
        unsigned bin = pair * BINS / pairs;
        sum[bin] += (uint32_t)(i * i + q * q);
        ++count[bin];
    }
    for (unsigned bin = 0; bin < BINS; ++bin) {
        /* Mean squared amplitude avoids an expensive square root in the Wi-Fi callback. */
        feature.amplitude[bin] = count[bin] ? (uint16_t)(sum[bin] / count[bin]) : 0;
    }
    __atomic_fetch_add(&s_received, 1, __ATOMIC_RELAXED);
    if (xQueueSend(s_queue, &feature, 0) != pdTRUE) {
        __atomic_fetch_add(&s_dropped, 1, __ATOMIC_RELAXED);
    }
}

static void wifi_event(void *arg, esp_event_base_t base, int32_t id, void *event_data)
{
    (void)arg;
    if (base != WIFI_EVENT) return;
    if (id == WIFI_EVENT_STA_CONNECTED) {
        wifi_event_sta_connected_t *event = event_data;
        portENTER_CRITICAL(&s_lock);
        memcpy(s_ap_bssid, event->bssid, sizeof(s_ap_bssid));
        s_ap_bound = true;
        portEXIT_CRITICAL(&s_lock);
        s_wifi_connected = true;
        s_connect_requested = false;
    } else if (id == WIFI_EVENT_STA_DISCONNECTED) {
        portENTER_CRITICAL(&s_lock);
        s_ap_bound = false;
        portEXIT_CRITICAL(&s_lock);
        s_wifi_connected = false;
        s_connect_requested = true;
    }
}

static void telemetry_task(void *arg)
{
    (void)arg;
    const TickType_t period = pdMS_TO_TICKS(1000 / CONFIG_SENSING_REPORT_HZ);
    TickType_t last = xTaskGetTickCount();
    uint64_t last_status_ms = 0;
    uint64_t last_connect_ms = 0;
    while (true) {
        uint32_t sums[BINS] = {0};
        uint32_t packets = 0;
        int32_t rssi_sum = 0;
        uint8_t channel = 0;
        uint16_t csi_len = 0;
        csi_feature_t feature;
        while (xQueueReceive(s_queue, &feature, 0) == pdTRUE) {
            for (int bin = 0; bin < BINS; ++bin) sums[bin] += feature.amplitude[bin];
            rssi_sum += feature.rssi;
            channel = feature.channel;
            csi_len = feature.csi_len;
            ++packets;
        }
        uint64_t now_ms = (uint64_t)(esp_timer_get_time() / 1000);
        if (packets && s_wifi_connected) {
            char line[512];
            int used = snprintf(line, sizeof(line), "{\"type\":\"csi_features\",\"protocolVersion\":%d,\"seq\":%" PRIu32
                   ",\"timeMs\":%" PRIu64 ",\"csiPackets\":%" PRIu32
                   ",\"windowPackets\":%" PRIu32 ",\"dropped\":%" PRIu32
                   ",\"rssi\":%" PRId32 ",\"channel\":%u,\"csiLen\":%u,\"amplitude\":[",
                   PROTOCOL_VERSION, ++s_sequence, now_ms,
                   __atomic_load_n(&s_received, __ATOMIC_RELAXED), packets,
                   __atomic_load_n(&s_dropped, __ATOMIC_RELAXED), rssi_sum / (int32_t)packets,
                   channel, csi_len);
            for (int bin = 0; bin < BINS && used > 0 && used < sizeof(line); ++bin) {
                used += snprintf(line + used, sizeof(line) - used, "%s%" PRIu32,
                                 bin ? "," : "", sums[bin] / packets);
            }
            if (used > 0 && used + 3 < sizeof(line)) {
                snprintf(line + used, sizeof(line) - used, "]}");
                puts(line);
                fflush(stdout);
            }
        }
        if (now_ms - last_status_ms >= 1000) {
            wifi_ap_record_t ap = {0};
            int rssi = s_wifi_connected && esp_wifi_sta_get_ap_info(&ap) == ESP_OK ? ap.rssi : 0;
            emit_status(s_wifi_connected ? "connected" : (CONFIG_SENSING_WIFI_SSID[0] ? "disconnected" : "unconfigured"),
                        rssi, s_wifi_connected ? ap.primary : 0);
            last_status_ms = now_ms;
        }
        if (CONFIG_SENSING_WIFI_SSID[0] && s_connect_requested && !s_wifi_connected
            && now_ms - last_connect_ms >= 5000) {
            esp_err_t result = esp_wifi_connect();
            if (result != ESP_OK) {
                fprintf(stderr, "CSI Wi-Fi reconnect failed: %s\n", esp_err_to_name(result));
            }
            last_connect_ms = now_ms;
        }
        vTaskDelayUntil(&last, period);
    }
}

void app_main(void)
{
    printf("{\"type\":\"hello\",\"protocolVersion\":%d,\"seq\":%" PRIu32
           ",\"timeMs\":0,\"chip\":\"ESP32-C6\",\"firmwareVersion\":\"%s\",\"bins\":%d}\n",
           PROTOCOL_VERSION, ++s_sequence, FIRMWARE_VERSION, BINS);
    fflush(stdout);
    s_queue = xQueueCreate(QUEUE_DEPTH, sizeof(csi_feature_t));
    if (!s_queue) { fprintf(stderr, "CSI queue allocation failed\n"); return; }
    esp_err_t nvs_result = nvs_flash_init();
    if (nvs_result != ESP_OK) {
        fprintf(stderr, "NVS init failed: %s; RF calibration may run on every boot\n",
                esp_err_to_name(nvs_result));
    }
    ESP_ERROR_CHECK(esp_netif_init());
    ESP_ERROR_CHECK(esp_event_loop_create_default());
    esp_netif_create_default_wifi_sta();
    wifi_init_config_t init = WIFI_INIT_CONFIG_DEFAULT();
    ESP_ERROR_CHECK(esp_wifi_init(&init));
    ESP_ERROR_CHECK(esp_wifi_set_storage(WIFI_STORAGE_RAM));
    ESP_ERROR_CHECK(esp_event_handler_register(WIFI_EVENT, ESP_EVENT_ANY_ID, wifi_event, NULL));
    wifi_config_t credentials = {0};
    strncpy((char *)credentials.sta.ssid, CONFIG_SENSING_WIFI_SSID, sizeof(credentials.sta.ssid) - 1);
    strncpy((char *)credentials.sta.password, CONFIG_SENSING_WIFI_PASSWORD, sizeof(credentials.sta.password) - 1);
    ESP_ERROR_CHECK(esp_wifi_set_mode(WIFI_MODE_STA));
    if (CONFIG_SENSING_WIFI_SSID[0]) ESP_ERROR_CHECK(esp_wifi_set_config(WIFI_IF_STA, &credentials));
    ESP_ERROR_CHECK(esp_wifi_start());
    ESP_ERROR_CHECK(esp_wifi_set_ps(WIFI_PS_NONE));
    wifi_csi_config_t csi = {0};
    csi.enable = 1;
    csi.acquire_csi_legacy = 1;
    ESP_ERROR_CHECK(esp_wifi_set_csi_rx_cb(csi_callback, NULL));
    ESP_ERROR_CHECK(esp_wifi_set_csi_config(&csi));
    ESP_ERROR_CHECK(esp_wifi_set_csi(true));
    ESP_ERROR_CHECK(esp_wifi_set_promiscuous(true));
    if (CONFIG_SENSING_WIFI_SSID[0]) s_connect_requested = true;
    emit_status(CONFIG_SENSING_WIFI_SSID[0] ? "connecting" : "unconfigured", 0, 0);
    xTaskCreate(telemetry_task, "csi_telemetry", 4096, NULL, 4, NULL);
}
