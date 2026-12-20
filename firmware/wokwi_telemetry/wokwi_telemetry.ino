// ============================================================================
// HoneyChain — Wokwi ESP32 + DS18B20 Temperature Telemetry Simulation
//
// Target Board: ESP32 DevKit V1 (Wokwi)
// Sensor: DS18B20 on GPIO 4 (with 4.7kΩ pull-up to 3.3V)
// Wi-Fi: Wokwi-GUEST
// Interval: 30 seconds (non-blocking millis() schedule)
//
// Required Libraries:
// 1. OneWire (Paul Stoffregen)
// 2. DallasTemperature (Miles Burton)
// ============================================================================

#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <OneWire.h>
#include <DallasTemperature.h>
#include <time.h>

#if __has_include("config.h")
  #include "config.h"
#else
  #include "config.example.h"
#endif

#ifndef TELEMETRY_INTERVAL_MS
  #define TELEMETRY_INTERVAL_MS 30000UL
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

static OneWire oneWire(PIN_DS18B20_DATA);
static DallasTemperature tempSensor(&oneWire);

struct PendingTelemetry {
  bool hasPending = false;
  float temperature = 0.0f;
  bool hasTimestamp = false;
  char timestampIso[25] = {0};
  int retryCount = 0;
  unsigned long nextAttemptAt = 0;
};

static PendingTelemetry pendingReading;
static unsigned long lastSampleAt = 0;
static unsigned long lastWifiAttemptAt = 0;
static bool hasSampledOnce = false;
static bool ntpInitialized = false;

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
    return false;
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
    Serial.println(F("[Wi-Fi] Disconnected. Reconnecting to Wokwi-GUEST..."));
    WiFi.disconnect(false);
    WiFi.begin(WIFI_SSID, WIFI_PASSWORD, 6);
  }
}

static bool readTemperatureSensor(float& outTemp) {
  Serial.println(F("--------------------------------------------------"));
  Serial.println(F("[Sensor] Reading simulated DS18B20 on GPIO 4..."));

  tempSensor.requestTemperatures();
  float temperature = tempSensor.getTempCByIndex(0);

  if (temperature != DEVICE_DISCONNECTED_C &&
      temperature != 85.0f &&
      !isnan(temperature) &&
      temperature >= -20.0f &&
      temperature <= 60.0f) {
    outTemp = temperature;
    Serial.print(F("[Sensor] Temperature: "));
    Serial.print(temperature, 2);
    Serial.println(F(" C"));
    return true;
  }

  Serial.print(F("[Sensor] ERROR: Invalid DS18B20 reading (raw="));
  Serial.print(temperature, 2);
  Serial.println(F(" C). Skipping transmission."));
  return false;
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

  // Temperature-only payload (never fabricate weight or humidity)
  String jsonPayload = String("{\"deviceId\":\"") + DEVICE_ID +
                       "\",\"temperature\":" + String(pendingReading.temperature, 2);
  if (pendingReading.hasTimestamp) {
    jsonPayload += String(",\"timestamp\":\"") + pendingReading.timestampIso + "\"";
  }
  jsonPayload += "}";

  Serial.print(F("[HTTP] POST "));
  Serial.println(BACKEND_URL);
  Serial.print(F("[HTTP] Payload: "));
  Serial.println(jsonPayload);

  HTTPClient http;
  WiFiClientSecure secureClient;
  bool isHttps = String(BACKEND_URL).startsWith("https://");
  bool begun = false;

  if (isHttps) {
    secureClient.setInsecure();
    begun = http.begin(secureClient, BACKEND_URL);
  } else {
    begun = http.begin(BACKEND_URL);
  }

  if (!begun) {
    Serial.println(F("[HTTP] ERROR: HTTPClient.begin() failed."));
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
  http.setTimeout(10000);

  int statusCode = http.POST(jsonPayload);

  if (statusCode > 0) {
    String responseBody = http.getString();
    Serial.print(F("[HTTP] Status Code: "));
    Serial.println(statusCode);
    Serial.print(F("[HTTP] Response: "));
    Serial.println(responseBody);

    if (statusCode == 201) {
      Serial.println(F("[Telemetry] SUCCESS: Temperature saved to Firestore."));
      pendingReading.hasPending = false;
    } else if (statusCode == 409) {
      Serial.println(F("[Telemetry] INFO 409: Duplicate reading ignored by backend."));
      pendingReading.hasPending = false;
    } else if (statusCode == 401) {
      Serial.println(F("[Telemetry] ERROR 401: Unauthorized. Check DEVICE_API_KEY matches ESP32_TEST_API_KEY."));
      pendingReading.hasPending = false;
    } else if (statusCode == 404) {
      Serial.println(F("[Telemetry] ERROR 404: Test deviceId not paired with any hive (set sensorDeviceId)."));
      pendingReading.hasPending = false;
    } else if (statusCode == 400 || statusCode == 422) {
      Serial.println(F("[Telemetry] ERROR: Non-retryable validation/timestamp error."));
      pendingReading.hasPending = false;
    } else {
      if (pendingReading.retryCount < MAX_RETRY_ATTEMPTS) {
        pendingReading.retryCount++;
        pendingReading.nextAttemptAt = nowMs + RETRY_INTERVAL_MS;
        Serial.println(F("[Telemetry] Transient server error; scheduling retry..."));
      } else {
        Serial.println(F("[Telemetry] Max retries reached; waiting for next 30s cycle."));
        pendingReading.hasPending = false;
      }
    }
  } else {
    Serial.print(F("[HTTP] ERROR: Request failed: "));
    Serial.println(http.errorToString(statusCode));
    if (pendingReading.retryCount < MAX_RETRY_ATTEMPTS) {
      pendingReading.retryCount++;
      pendingReading.nextAttemptAt = nowMs + RETRY_INTERVAL_MS;
      Serial.println(F("[Telemetry] Network error; scheduling retry..."));
    } else {
      Serial.println(F("[Telemetry] Max retries reached; waiting for next 30s cycle."));
      pendingReading.hasPending = false;
    }
  }

  http.end();
}

void setup() {
  Serial.begin(115200);
  delay(500);

  Serial.println(F("\n========================================================"));
  Serial.println(F("HoneyChain Wokwi ESP32 + DS18B20 Temperature Simulation"));
  Serial.print(F("Test Device ID: "));
  Serial.println(DEVICE_ID);
  Serial.print(F("Backend URL:    "));
  Serial.println(BACKEND_URL);
  Serial.print(F("Interval:       "));
  Serial.print(TELEMETRY_INTERVAL_MS / 1000);
  Serial.println(F(" seconds"));
  Serial.println(F("========================================================\n"));

  tempSensor.begin();
  int count = tempSensor.getDeviceCount();
  if (count > 0) {
    Serial.print(F("[Sensor] DS18B20 detected on GPIO "));
    Serial.println(PIN_DS18B20_DATA);
  } else {
    Serial.println(F("[Sensor] WARNING: DS18B20 not detected on GPIO 4. Check diagram.json wiring."));
  }

  Serial.print(F("[Wi-Fi] Connecting to "));
  Serial.println(WIFI_SSID);
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD, 6);

  int attempts = 0;
  while (WiFi.status() != WL_CONNECTED && attempts < 30) {
    delay(500);
    Serial.print(F("."));
    attempts++;
  }
  Serial.println();

  if (WiFi.status() == WL_CONNECTED) {
    Serial.print(F("[Wi-Fi] Connected! IP: "));
    Serial.println(WiFi.localIP());
    syncNtpTimeIfConnected();
  } else {
    Serial.println(F("[Wi-Fi] Initial connection timed out. Will retry in loop."));
  }
}

void loop() {
  unsigned long nowMs = millis();

  ensureWifiNonBlocking(nowMs);

  if (!hasSampledOnce || (nowMs - lastSampleAt >= TELEMETRY_INTERVAL_MS)) {
    hasSampledOnce = true;
    lastSampleAt = nowMs;

    float temperature = 0.0f;
    if (readTemperatureSensor(temperature)) {
      pendingReading.hasPending = true;
      pendingReading.temperature = temperature;
      pendingReading.retryCount = 0;
      pendingReading.nextAttemptAt = nowMs;
      pendingReading.hasTimestamp = getCurrentUtcIso(
        pendingReading.timestampIso,
        sizeof(pendingReading.timestampIso)
      );
    }
  }

  if (pendingReading.hasPending && (long)(nowMs - pendingReading.nextAttemptAt) >= 0) {
    transmitPendingReading(nowMs);
  }

  delay(50);
}
