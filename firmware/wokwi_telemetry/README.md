# HoneyChain — Wokwi ESP32 + DS18B20 Temperature Simulation

Simulate an ESP32 DevKit V1 + DS18B20 temperature sensor (GPIO 4) in Wokwi and stream 30-second temperature readings through HoneyChain's existing telemetry pipeline (`POST /api/telemetry/reading` → Cloud Firestore → Expo App).

## 1. Files

- `diagram.json` — ESP32 DevKit V1 + `wokwi-ds18b20` on GPIO 4 + 4.7kΩ pull-up resistor to `3V3`.
- `wokwi_telemetry.ino` — Non-blocking 30-second `millis()` loop, `Wokwi-GUEST` Wi-Fi, NTP UTC sync, and HTTPS POST (temperature-only, no fabricated weight).
- `config.example.h` — Template configuration (copy to `config.h`, which is git-ignored).
- `libraries.txt` — Required Arduino libraries (`OneWire`, `DallasTemperature`).
- `wokwi.toml` — Wokwi project configuration.

## 2. Dedicated Test Device Credential (Security)

Never reuse your production `ESP32_API_KEY` inside a shared Wokwi project.

1. Set `ESP32_TEST_API_KEY` on your **separate Railway test service** (recommended) or backend environment.
2. Set `ESP32_TEST_DEVICE_IDS=HC-WOKWI-TEST-01` (`ESP32_TEST_API_KEY` is accepted **only** for device IDs explicitly listed in `ESP32_TEST_DEVICE_IDS`).
3. Copy `config.example.h` to `config.h` and set:
   - `BACKEND_URL` → `"https://<your-railway-test-service>.up.railway.app/api/telemetry/reading"`
   - `DEVICE_ID` → `"HC-WOKWI-TEST-01"`
   - `DEVICE_API_KEY` → your `ESP32_TEST_API_KEY` value.

## 3. Pair the Test Hive in HoneyChain / Firestore

1. Create a dedicated test hive in the HoneyChain Expo app (e.g., `Wokwi Test Hive`).
2. Set its **Sensor / ESP32 Device ID** (`sensorDeviceId` in `hives/{hiveId}`) to `HC-WOKWI-TEST-01`.
3. Run the Wokwi simulation; adjust the DS18B20 temperature slider in `diagram.json` / Wokwi UI and watch the live temperature update in the Expo app every 30 seconds.
