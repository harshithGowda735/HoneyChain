// ============================================================================
// HoneyChain — ESP32 Smart Hive Telemetry Node (Physical Hardware Firmware)
//
// Target Board: ESP32 DevKit V1 (ESP32-WROOM-32)
// IDE: Arduino IDE (with ESP32 board package by Espressif)
//
// Verified Physical Pinout:
// - DS18B20 DATA -> GPIO 4  (with 4.7kΩ pull-up resistor to 3.3V)
// - HX711 DT     -> GPIO 18
// - HX711 SCK    -> GPIO 19
//
// Required Libraries (Install via Arduino Library Manager):
// 1. OneWire (by Paul Stoffregen)
// 2. DallasTemperature (by Miles Burton)
// 3. HX711 (by Bogdan Necula)
//
// Data Flow:
// Sensors -> ESP32 -> Wi-Fi (Verified HTTPS POST) -> HoneyChain Backend -> Cloud Firestore -> Mobile App
// ============================================================================

#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <OneWire.h>
#include <DallasTemperature.h>
#include <HX711.h>
#include <math.h>
#include <time.h>

#include "certs.h"

// Load credentials and pin configuration
#if __has_include("config.h")
  #include "config.h"
#else
  #include "config.example.h"
#endif

// Safe defaults if an older config.h is used
#ifndef TELEMETRY_INTERVAL_MS
  #ifdef REPORT_INTERVAL_MS
    #define TELEMETRY_INTERVAL_MS ((unsigned long)REPORT_INTERVAL_MS)
  #else
    #define TELEMETRY_INTERVAL_MS 30000UL
  #endif
#endif
#ifndef RETRY_INTERVAL_MS
  #define RETRY_INTERVAL_MS 5000UL
#endif
#ifndef MAX_RETRY_ATTEMPTS
  #define MAX_RETRY_ATTEMPTS 2
#endif
#ifndef NTP_SERVER_1
  #define NTP_SERVER_1 "pool.ntp.org"
#endif
#ifndef NTP_SERVER_2
  #define NTP_SERVER_2 "time.nist.gov"
#endif

// Hardware driver instances
static OneWire oneWire(PIN_DS18B20_DATA);
static DallasTemperature tempSensor(&oneWire);
static HX711 scale;

// Non-blocking schedule & retry state
struct PendingTelemetry {
  bool hasPending = false;
  float temperature = 0.0f;
  bool hasWeight = false;
  float weight = 0.0f;
  bool hasTimestamp = false;
  char timestampIso[25] = {0}; // YYYY-MM-DDTHH:MM:SSZ
  int retryCount = 0;
  unsigned long nextAttemptAt = 0;
};

static PendingTelemetry pendingReading;
static unsigned long lastSampleAt = 0;
static unsigned long lastWifiAttemptAt = 0;
static bool hasSampledOnce = false;
static bool ntpInitialized = false;
static bool scaleCalibrated = false;

static void syncNtpTimeIfConnected() {
  if (WiFi.status() == WL_CONNECTED && !ntpInitialized) {
    configTime(0, 0, NTP_SERVER_1, NTP_SERVER_2);
    ntpInitialized = true;
    Serial.println(F("[Time] NTP UTC synchronization started."));
  }
}

static bool getCurrentUtcIso(char* outBuf, size_t bufLen) {
  time_t now = time(nullptr);
  if (now < 1700000000) {
    return false; // NTP not yet synchronized
  }
  struct tm utcTm;
  gmtime_r(&now, &utcTm);
  strftime(outBuf, bufLen, "%Y-%m-%dT%H:%M:%SZ", &utcTm);
  return true;
}

static void ensureWifiNonBlocking(unsigned long nowMs) {
  if (WiFi.status() == WL_CONNECTED) {
    syncNtpTimeIfConnected();
    return;
  }

  if (lastWifiAttemptAt == 0 || (nowMs - lastWifiAttemptAt >= 10000UL)) {
    lastWifiAttemptAt = nowMs;
    Serial.println(F("⚠️ Wi-Fi disconnected. Attempting non-blocking reconnect..."));
    WiFi.disconnect(false);
    WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  }
}

static bool readSensors(float& outTemp, float& outWeight, bool& outHasWeight) {
  Serial.println(F("--------------------------------------------------"));
  Serial.println(F("[Cycle] Sampling hive sensors..."));

  // 1. Read Brood Chamber Temperature (DS18B20 on GPIO 4)
  tempSensor.requestTemperatures();
  float temperature = tempSensor.getTempCByIndex(0);
  bool validTemp = false;

  // Filter out disconnected code (-127°C), power-on reset state (85°C), and out-of-range values
  if (temperature != DEVICE_DISCONNECTED_C &&
      temperature != 85.0f &&
      !isnan(temperature) &&
      temperature >= -20.0f &&
      temperature <= 60.0f) {
    validTemp = true;
    outTemp = temperature;
    Serial.print(F("🌡️ Temperature: "));
    Serial.print(temperature, 2);
    Serial.println(F(" °C"));
  } else {
    Serial.print(F("❌ DS18B20 reading invalid or disconnected (raw: "));
    Serial.print(temperature, 2);
    Serial.println(F(" °C)"));
  }

  // 2. Read Calibrated Hive Weight (HX711 on DT=18, SCK=19 — average 5 readings)
  outHasWeight = false;
  if (!scaleCalibrated) {
    Serial.println(F("⚠️ HX711 calibration factor invalid (0); skipping weight to avoid reporting raw ADC counts."));
  } else if (scale.wait_ready_timeout(1000)) {
    float sampledWeight = scale.get_units(5);

    // Clamp small zero-point drift (-0.05 kg to 0.00 kg) to 0.00 kg
    if (sampledWeight >= -0.05f && sampledWeight < 0.0f) {
      sampledWeight = 0.0f;
    }

    if (sampledWeight >= 0.0f && sampledWeight <= 250.0f && !isnan(sampledWeight)) {
      outWeight = sampledWeight;
      outHasWeight = true;
      Serial.print(F("⚖️ Calibrated Hive Weight: "));
      Serial.print(outWeight, 2);
      Serial.println(F(" kg"));
    } else {
      Serial.print(F("❌ Calibrated weight out of bounds (0.0 to 250.0 kg): "));
      Serial.print(sampledWeight, 2);
      Serial.println(F(" kg"));
    }
  } else {
    Serial.println(F("⚠️ HX711 scale timed out / disconnected; omitting weight from this reading."));
  }

  // Safety check: Never transmit fabricated data if DS18B20 failed
  if (!validTemp) {
    Serial.println(F("⚠️ SKIPPED: Telemetry transmission aborted due to invalid DS18B20 reading."));
    return false;
  }

  return true;
}

static void transmitPendingReading(unsigned long nowMs) {
  if (!pendingReading.hasPending) {
    return;
  }

  if (WiFi.status() != WL_CONNECTED) {
    ensureWifiNonBlocking(nowMs);
    pendingReading.nextAttemptAt = nowMs + RETRY_INTERVAL_MS;
    return;
  }

  bool isHttps = String(BACKEND_URL).startsWith("https://");
  if (isHttps && time(nullptr) < 1700000000) {
    // Wait briefly for NTP clock sync so X.509 certificate validity checks succeed
    syncNtpTimeIfConnected();
    Serial.println(F("⏳ Waiting for NTP time sync before verified HTTPS TLS handshake..."));
    pendingReading.nextAttemptAt = nowMs + 2000UL;
    return;
  }

  // Build JSON payload (only include calibrated weight when available; never invent humidity)
  // Reuse identical timestampIso on retries so the backend deduplicates safely
  String jsonPayload = String("{\"deviceId\":\"") + DEVICE_ID +
                       "\",\"temperature\":" + String(pendingReading.temperature, 2);
  if (pendingReading.hasWeight) {
    jsonPayload += String(",\"weight\":") + String(pendingReading.weight, 2);
  }
  if (pendingReading.hasTimestamp) {
    jsonPayload += String(",\"timestamp\":\"") + pendingReading.timestampIso + "\"";
  }
  jsonPayload += "}";

  Serial.print(F("🚀 Sending POST to: "));
  Serial.println(BACKEND_URL);
  Serial.print(F("📦 Payload: "));
  Serial.println(jsonPayload);

  HTTPClient http;
  WiFiClientSecure secureClient;
  bool begun = false;

  if (isHttps) {
    secureClient.setCACert(HONEYCHAIN_ROOT_CA);
    begun = http.begin(secureClient, BACKEND_URL);
  } else {
    begun = http.begin(BACKEND_URL);
  }

  if (!begun) {
    Serial.println(F("❌ HTTPClient begin() failed."));
    http.end();
    if (pendingReading.retryCount < MAX_RETRY_ATTEMPTS) {
      pendingReading.retryCount++;
      pendingReading.nextAttemptAt = nowMs + RETRY_INTERVAL_MS;
    } else {
      pendingReading.hasPending = false;
    }
    return;
  }

  http.addHeader(F("Content-Type"), F("application/json"));
  http.addHeader(F("X-Device-Key"), DEVICE_API_KEY);
  http.setTimeout(10000); // 10-second HTTP timeout

  int httpResponseCode = http.POST(jsonPayload);

  if (httpResponseCode > 0) {
    String responseBody = http.getString();
    Serial.print(F("📡 HTTP Response Code: "));
    Serial.println(httpResponseCode);
    Serial.print(F("📥 Server Response: "));
    Serial.println(responseBody);

    if (httpResponseCode == 201) {
      Serial.println(F("✅ SUCCESS: Telemetry saved and Firestore updated."));
      pendingReading.hasPending = false;
    } else if (httpResponseCode == 409) {
      Serial.println(F("ℹ️ INFO 409: Reading already recorded (deduplicated)."));
      pendingReading.hasPending = false;
    } else if (httpResponseCode == 400 || httpResponseCode == 401 || httpResponseCode == 404 || httpResponseCode == 422) {
      Serial.println(F("❌ Non-retryable HTTP error. Check device key, pairing, or payload."));
      pendingReading.hasPending = false;
    } else if (httpResponseCode == 429) {
      Serial.println(F("⏳ HTTP 429 Rate Limited. Waiting for next 30s cycle."));
      pendingReading.hasPending = false;
    } else {
      // Transient 5xx or unexpected status: schedule bounded retry
      if (pendingReading.retryCount < MAX_RETRY_ATTEMPTS) {
        pendingReading.retryCount++;
        pendingReading.nextAttemptAt = nowMs + RETRY_INTERVAL_MS;
        Serial.println(F("⏳ Scheduling retry for transient server error..."));
      } else {
        Serial.println(F("❌ Max retries reached; dropping reading until next 30s cycle."));
        pendingReading.hasPending = false;
      }
    }
  } else {
    Serial.print(F("❌ HTTP POST Failed: "));
    Serial.println(http.errorToString(httpResponseCode));
    if (pendingReading.retryCount < MAX_RETRY_ATTEMPTS) {
      pendingReading.retryCount++;
      pendingReading.nextAttemptAt = nowMs + RETRY_INTERVAL_MS;
      Serial.println(F("⏳ Scheduling retry after network failure..."));
    } else {
      Serial.println(F("❌ Max retries reached; dropping reading until next 30s cycle."));
      pendingReading.hasPending = false;
    }
  }

  http.end();
}

void setup() {
  Serial.begin(115200);
  delay(1000);

  Serial.println(F("\n========================================================"));
  Serial.println(F("🐝 HoneyChain ESP32 Smart Hive Telemetry Node"));
  Serial.print(F("📌 Device ID: "));
  Serial.println(DEVICE_ID);
  Serial.print(F("🌐 Backend URL: "));
  Serial.println(BACKEND_URL);
  Serial.print(F("⏱️ Sampling Interval: "));
  Serial.print(TELEMETRY_INTERVAL_MS / 1000);
  Serial.println(F(" seconds"));
  Serial.println(F("========================================================\n"));

  // 1. Initialize DS18B20 Temperature Sensor (GPIO 4)
  Serial.print(F("[Sensors] Initializing DS18B20 on GPIO "));
  Serial.print(PIN_DS18B20_DATA);
  Serial.println(F("..."));
  tempSensor.begin();
  int deviceCount = tempSensor.getDeviceCount();
  if (deviceCount > 0) {
    Serial.print(F("✅ DS18B20 detected ("));
    Serial.print(deviceCount);
    Serial.println(F(" sensor found)."));
  } else {
    Serial.println(F("⚠️ WARNING: No DS18B20 sensor found! Check 4.7kΩ pull-up resistor and wiring."));
  }

  // 2. Initialize HX711 Load Cell Amplifier (DT=18, SCK=19)
  Serial.print(F("[Sensors] Initializing HX711 scale (DT: "));
  Serial.print(PIN_HX711_DOUT);
  Serial.print(F(", SCK: "));
  Serial.print(PIN_HX711_SCK);
  Serial.println(F(")..."));
  scale.begin(PIN_HX711_DOUT, PIN_HX711_SCK);

  scaleCalibrated = fabsf(HX711_CALIBRATION_FACTOR) > 0.01f;
  if (!scaleCalibrated) {
    Serial.println(F("❌ ERROR: HX711_CALIBRATION_FACTOR is 0! Run hx711_calibration.ino first. Weight reporting disabled."));
  } else if (scale.wait_ready_timeout(1500)) {
    scale.set_scale(HX711_CALIBRATION_FACTOR);
    if (HX711_AUTO_TARE_ON_BOOT) {
      scale.tare(10); // Only tare on boot if explicitly enabled for empty bench testing
      Serial.println(F("⚖️ HX711 auto-tared on boot (HX711_AUTO_TARE_ON_BOOT=true)."));
    } else {
      scale.set_offset(HX711_TARE_OFFSET);
      Serial.print(F("✅ HX711 applied persisted tare offset: "));
      Serial.println(HX711_TARE_OFFSET);
      if (HX711_TARE_OFFSET == 0L) {
        Serial.println(F("⚠️ NOTE: HX711_TARE_OFFSET is 0L. Run hx711_calibration.ino for accurate kg readings."));
      }
    }
    Serial.print(F("✅ HX711 ready. Calibration factor: "));
    Serial.println(HX711_CALIBRATION_FACTOR);
  } else {
    Serial.println(F("⚠️ WARNING: HX711 not responding! Check DT/SCK wiring and 3.3V VCC."));
  }

  // 3. Connect to Wi-Fi
  Serial.print(F("\n[Wi-Fi] Connecting to SSID: "));
  Serial.println(WIFI_SSID);
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);

  int wifiAttempts = 0;
  while (WiFi.status() != WL_CONNECTED && wifiAttempts < 30) {
    delay(500);
    Serial.print(F("."));
    wifiAttempts++;
  }
  Serial.println();

  if (WiFi.status() == WL_CONNECTED) {
    Serial.print(F("✅ Wi-Fi Connected! ESP32 IP address: "));
    Serial.println(WiFi.localIP());
    syncNtpTimeIfConnected();
  } else {
    Serial.println(F("❌ Wi-Fi Connection Failed. Will retry non-blockingly in loop..."));
  }

  Serial.println(F("\n--- Starting Non-Blocking 30s Telemetry Loop ---\n"));
}

void loop() {
  unsigned long nowMs = millis();

  // Keep Wi-Fi and NTP alive without blocking the 30s schedule
  ensureWifiNonBlocking(nowMs);

  // Sample once immediately on first loop, then every TELEMETRY_INTERVAL_MS (30s)
  if (!hasSampledOnce || (nowMs - lastSampleAt >= TELEMETRY_INTERVAL_MS)) {
    hasSampledOnce = true;
    lastSampleAt = nowMs;

    float temperature = 0.0f;
    float weight = 0.0f;
    bool hasWeight = false;
    if (readSensors(temperature, weight, hasWeight)) {
      pendingReading.hasPending = true;
      pendingReading.temperature = temperature;
      pendingReading.hasWeight = hasWeight;
      pendingReading.weight = weight;
      pendingReading.retryCount = 0;
      pendingReading.nextAttemptAt = nowMs;
      pendingReading.hasTimestamp = getCurrentUtcIso(
        pendingReading.timestampIso,
        sizeof(pendingReading.timestampIso)
      );
    }
  }

  // Send pending reading (or bounded retry using identical timestamp)
  if (pendingReading.hasPending && (long)(nowMs - pendingReading.nextAttemptAt) >= 0) {
    transmitPendingReading(nowMs);
  }

  delay(50); // Short yield to keep ESP32 Wi-Fi/RTOS watchdog healthy
}
