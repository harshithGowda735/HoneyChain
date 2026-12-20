#ifndef HONEYCHAIN_WOKWI_CONFIG_H
#define HONEYCHAIN_WOKWI_CONFIG_H

// ============================================================================
// HoneyChain Wokwi Simulation Configuration (Temperature-Only Test Node)
//
// INSTRUCTIONS:
// 1. Copy this file to `config.h` in the same folder (or set values in Wokwi).
// 2. `config.h` is git-ignored so test device keys are never committed.
// 3. NEVER reuse production ESP32_API_KEY values in a shared Wokwi project;
//    use a dedicated ESP32_TEST_API_KEY paired with a test device ID.
// ============================================================================

// --- Wokwi Simulated Wi-Fi ---
#define WIFI_SSID          "Wokwi-GUEST"
#define WIFI_PASSWORD      ""

// --- HoneyChain Backend Ingestion Endpoint ---
// Use your dedicated Railway test service URL (or production URL only if approved)
#define BACKEND_URL        "https://honeychain-test.up.railway.app/api/telemetry/reading"

// --- Dedicated Test Device Identity & Credential ---
// Must start with "HC-WOKWI-" (or be listed in backend ESP32_TEST_DEVICE_IDS)
// Pair this exact ID with a dedicated test hive's `sensorDeviceId` in Firestore.
#define DEVICE_ID          "HC-WOKWI-TEST-01"
#define DEVICE_API_KEY     "REPLACE_WITH_ESP32_TEST_API_KEY"

// --- DS18B20 GPIO Pin ---
#define PIN_DS18B20_DATA   4

// --- 30-Second Telemetry Schedule ---
#define TELEMETRY_INTERVAL_MS 30000UL
#define RETRY_INTERVAL_MS     5000UL
#define MAX_RETRY_ATTEMPTS    2

// --- NTP UTC Time Synchronization ---
#define NTP_SERVER_1 "pool.ntp.org"
#define NTP_SERVER_2 "time.nist.gov"

#endif // HONEYCHAIN_WOKWI_CONFIG_H
