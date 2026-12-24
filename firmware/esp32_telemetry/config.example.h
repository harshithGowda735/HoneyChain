#ifndef HONEYCHAIN_CONFIG_H
#define HONEYCHAIN_CONFIG_H

// ============================================================================
// HoneyChain ESP32 Telemetry Node Configuration
//
// INSTRUCTIONS:
// 1. Copy this file to `config.h` in the same folder:
//    cp config.example.h config.h
// 2. Open `config.h` and enter your Wi-Fi credentials and PC LAN IP address.
// 3. `config.h` is excluded by Git (.gitignore) so your secrets remain safe.
// ============================================================================

// --- Wi-Fi Credentials ---
#define WIFI_SSID          "YOUR_WIFI_SSID"
#define WIFI_PASSWORD      "YOUR_WIFI_PASSWORD"

// --- HoneyChain Express Ingestion Endpoint ---
// IMPORTANT:
// - Production (Railway): "https://honeychain-production.up.railway.app/api/telemetry/reading"
// - Local dev: replace 192.168.1.50 with your computer's LAN IPv4 (`ipconfig` on Windows).
// - DO NOT use "localhost" or "127.0.0.1" (those refer to the ESP32 itself).
#define BACKEND_URL        "https://honeychain-production.up.railway.app/api/telemetry/reading"

// --- Hardware Device Authentication ---
// Device ID paired with your hive in the HoneyChain mobile app (e.g. HC-ESP32-001)
#define DEVICE_ID          "HC-ESP32-001"

// Secret API key validated against backend ESP32_API_KEY environment variable
#define DEVICE_API_KEY     "YOUR_ESP32_SECRET_KEY"

// --- Hardware GPIO Pin Connections ---
#define PIN_DS18B20_DATA   4     // DS18B20 1-Wire data pin (requires 4.7kΩ pull-up to 3.3V)
#define PIN_HX711_DOUT     18    // HX711 DT / DOUT digital data output pin
#define PIN_HX711_SCK      19    // HX711 SCK serial clock pin

// --- HX711 Load Cell Calibration ---
// NOTE: Run `firmware/hx711_calibration/hx711_calibration.ino` with a known weight
// (e.g. 5.0 kg) and paste the printed factor and tare offset below.
// Keep HX711_AUTO_TARE_ON_BOOT false in field deployments so reboots never zero a loaded hive.
#define HX711_CALIBRATION_FACTOR 2280.0f
#define HX711_TARE_OFFSET        0L
#define HX711_AUTO_TARE_ON_BOOT  false

// --- Telemetry Reporting Interval (30 seconds) ---
#define TELEMETRY_INTERVAL_MS 30000UL // Send one combined reading every 30 seconds
#define RETRY_INTERVAL_MS     5000UL  // Retry delay after transient HTTP/network failure
#define MAX_RETRY_ATTEMPTS    2       // Max retries per reading before next 30s cycle

// --- NTP Time Synchronization (UTC) ---
#define NTP_SERVER_1 "pool.ntp.org"
#define NTP_SERVER_2 "time.nist.gov"

#endif // HONEYCHAIN_CONFIG_H
