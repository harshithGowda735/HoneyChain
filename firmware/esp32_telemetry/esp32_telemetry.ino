
// ============================================================================
// HoneyChain - ESP32 Smart Hive Telemetry Node
// Hardware: ESP32 DevKit V1 (ESP32-WROOM-32)
//
// PIN CONFIGURATION:
// DS18B20 DATA -> GPIO 4
// HX711 DT     -> GPIO 18
// HX711 SCK    -> GPIO 19
//
// DATA FLOW:
// Sensors -> ESP32 -> Wi-Fi -> HTTPS -> Railway FastAPI -> Firestore
//
// TELEMETRY:
// Real sensor readings every 30 seconds
// HTTPS certificate verification enabled
// Device authentication using X-Device-Key
// ============================================================================

#include <DallasTemperature.h>
#include <HTTPClient.h>
#include <HX711.h>
#include <OneWire.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <math.h>
#include <time.h>

#include "certs.h"

#if __has_include("config.h")
#include "config.h"
#else
#include "config.example.h"
#endif

// ---------------------------------------------------------------------------
// DEFAULT CONFIGURATION
// ---------------------------------------------------------------------------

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

// ---------------------------------------------------------------------------
// HARDWARE
// ---------------------------------------------------------------------------

static OneWire oneWire(PIN_DS18B20_DATA);
static DallasTemperature tempSensor(&oneWire);
static HX711 scale;

// ---------------------------------------------------------------------------
// STATE
// ---------------------------------------------------------------------------

struct PendingTelemetry {
  bool hasPending = false;

  float temperature = 0.0f;

  bool hasWeight = false;
  float weight = 0.0f;

  bool hasRawLoadCell = false;
  long rawLoadCell = 0;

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
static bool scaleConnected = false;
static bool scaleCalibrated = false;

// ---------------------------------------------------------------------------
// TIME SYNCHRONIZATION
// ---------------------------------------------------------------------------

static void syncNtpTimeIfConnected() {
  if (WiFi.status() == WL_CONNECTED && !ntpInitialized) {
    configTime(0, 0, NTP_SERVER_1, NTP_SERVER_2);

    ntpInitialized = true;

    Serial.println("[TIME] NTP UTC synchronization started.");
  }
}

static bool getCurrentUtcIso(char *outBuf, size_t bufLen) {
  time_t now = time(nullptr);

  if (now < 1700000000) {
    return false;
  }

  struct tm utcTm;

  gmtime_r(&now, &utcTm);

  return strftime(outBuf, bufLen, "%Y-%m-%dT%H:%M:%SZ", &utcTm) > 0;
}

// ---------------------------------------------------------------------------
// WI-FI MANAGEMENT
// ---------------------------------------------------------------------------

static void ensureWifiNonBlocking(unsigned long nowMs) {

  if (WiFi.status() == WL_CONNECTED) {
    syncNtpTimeIfConnected();
    return;
  }

  if (lastWifiAttemptAt == 0 || nowMs - lastWifiAttemptAt >= 10000UL) {

    lastWifiAttemptAt = nowMs;

    Serial.println("[WIFI] Connection lost. Reconnecting...");

    WiFi.disconnect(false);
    WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  }
}

// ---------------------------------------------------------------------------
// SENSOR READING
// ---------------------------------------------------------------------------

static bool readSensors(float &outTemp, float &outWeight, bool &outHasWeight,
                        long &outRawLoadCell, bool &outHasRawLoadCell) {

  Serial.println();
  Serial.println("======================================");
  Serial.println("[SENSOR] Starting sensor sampling");

  // DS18B20 TEMPERATURE

  tempSensor.requestTemperatures();

  float temperature = tempSensor.getTempCByIndex(0);

  bool validTemp = false;

  if (temperature != DEVICE_DISCONNECTED_C && temperature != 85.0f &&
      !isnan(temperature) && temperature >= -20.0f && temperature <= 60.0f) {

    validTemp = true;

    outTemp = temperature;

    Serial.print("[TEMP] ");
    Serial.print(temperature, 2);
    Serial.println(" C");

  } else {

    Serial.print("[TEMP] Invalid reading: ");
    Serial.println(temperature);
  }

  // HX711 RAW & CALIBRATED WEIGHT

  outHasWeight = false;
  outHasRawLoadCell = false;

  if (scale.is_ready()) {
    long rawVal = scale.read();
    outRawLoadCell = rawVal;
    outHasRawLoadCell = true;

    Serial.print("[HX711] Load Cell Raw Reading: ");
    Serial.println(rawVal);
  } else {
    Serial.println("[HX711] Scale not ready for raw read.");
  }

  if (!scaleCalibrated) {

    Serial.println("[WEIGHT] Calibration unavailable. Calibrated kg weight omitted.");

  } else if (scale.wait_ready_timeout(1000)) {

    float sampledWeight = scale.get_units(5);

    // Remove small negative zero-point drift.

    if (sampledWeight >= -0.05f && sampledWeight < 0.0f) {
      sampledWeight = 0.0f;
    }

    if (!isnan(sampledWeight) && isfinite(sampledWeight) &&
        sampledWeight >= 0.0f && sampledWeight <= 250.0f) {

      outWeight = sampledWeight;
      outHasWeight = true;

      Serial.print("[WEIGHT] ");
      Serial.print(outWeight, 2);
      Serial.println(" kg");

    } else {

      Serial.print("[WEIGHT] Invalid calibrated value: ");
      Serial.println(sampledWeight, 2);
    }

  } else {

    Serial.println("[WEIGHT] HX711 timeout. Weight omitted.");
  }

  // Never send telemetry without valid temperature.

  if (!validTemp) {

    Serial.println("[SENSOR] Telemetry skipped: invalid temperature.");

    return false;
  }

  Serial.println("[SENSOR] Sampling completed.");

  return true;
}

// ---------------------------------------------------------------------------
// TELEMETRY TRANSMISSION
// ---------------------------------------------------------------------------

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

  // Wait for valid system time before verified HTTPS.

  if (isHttps && time(nullptr) < 1700000000) {

    syncNtpTimeIfConnected();

    Serial.println("[HTTPS] Waiting for NTP synchronization.");

    pendingReading.nextAttemptAt = nowMs + 2000UL;

    return;
  }

  // Construct telemetry JSON.

  String jsonPayload =
      String("{\"deviceId\":\"") + DEVICE_ID +
      "\",\"temperature\":" + String(pendingReading.temperature, 2);

  if (pendingReading.hasWeight) {

    jsonPayload += String(",\"weight\":") + String(pendingReading.weight, 2);
  }

  if (pendingReading.hasRawLoadCell) {

    jsonPayload +=
        String(",\"rawLoadCell\":") + String(pendingReading.rawLoadCell);
  }

  if (pendingReading.hasTimestamp) {

    jsonPayload +=
        String(",\"timestamp\":\"") + pendingReading.timestampIso + "\"";
  }

  jsonPayload += "}";

  Serial.println();
  Serial.println("[HTTP] Sending telemetry...");

  Serial.print("[HTTP] Endpoint: ");
  Serial.println(BACKEND_URL);

  Serial.print("[HTTP] Payload: ");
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

    Serial.println("[HTTP] Failed to initialize HTTP connection.");

    http.end();

    if (pendingReading.retryCount < MAX_RETRY_ATTEMPTS) {

      pendingReading.retryCount++;

      pendingReading.nextAttemptAt = nowMs + RETRY_INTERVAL_MS;

    } else {

      pendingReading.hasPending = false;
    }

    return;
  }

  http.addHeader("Content-Type", "application/json");

  http.addHeader("X-Device-Key", DEVICE_API_KEY);

  http.setTimeout(10000);

  int responseCode = http.POST(jsonPayload);

  if (responseCode > 0) {

    String responseBody = http.getString();

    Serial.print("[HTTP] Response code: ");
    Serial.println(responseCode);

    Serial.print("[HTTP] Server response: ");
    Serial.println(responseBody);

    if (responseCode == 201) {

      Serial.println("[SUCCESS] Telemetry accepted by backend.");

      pendingReading.hasPending = false;

    } else if (responseCode == 409) {

      Serial.println("[INFO] Duplicate telemetry already recorded.");

      pendingReading.hasPending = false;

    } else if (responseCode == 400 || responseCode == 401 ||
               responseCode == 403 || responseCode == 404 ||
               responseCode == 422) {

      Serial.println(
          "[ERROR] Non-retryable response. Check device configuration.");

      pendingReading.hasPending = false;

    } else if (responseCode == 429) {

      Serial.println("[RATE LIMIT] Backend rate limit reached.");

      pendingReading.hasPending = false;

    } else {

      if (pendingReading.retryCount < MAX_RETRY_ATTEMPTS) {

        pendingReading.retryCount++;

        pendingReading.nextAttemptAt = nowMs + RETRY_INTERVAL_MS;

        Serial.println("[HTTP] Transient server error. Retry scheduled.");

      } else {

        Serial.println("[HTTP] Maximum retries reached.");

        pendingReading.hasPending = false;
      }
    }

  } else {

    Serial.print("[HTTP] Request failed: ");

    Serial.println(http.errorToString(responseCode));

    if (pendingReading.retryCount < MAX_RETRY_ATTEMPTS) {

      pendingReading.retryCount++;

      pendingReading.nextAttemptAt = nowMs + RETRY_INTERVAL_MS;

    } else {

      Serial.println("[HTTP] Maximum retries reached.");

      pendingReading.hasPending = false;
    }
  }

  http.end();
}

// ---------------------------------------------------------------------------
// SETUP
// ---------------------------------------------------------------------------

void setup() {

  Serial.begin(115200);

  delay(1000);

  Serial.println();
  Serial.println("================================================");
  Serial.println("      HONEYCHAIN SMART HIVE TELEMETRY NODE");
  Serial.println("================================================");

  Serial.print("[DEVICE] Device ID: ");
  Serial.println(DEVICE_ID);

  Serial.print("[BACKEND] URL: ");
  Serial.println(BACKEND_URL);

  Serial.print("[INTERVAL] ");
  Serial.print(TELEMETRY_INTERVAL_MS / 1000);
  Serial.println(" seconds");

  // DS18B20 INITIALIZATION

  Serial.println();
  Serial.println("[INIT] Initializing DS18B20...");

  tempSensor.begin();
  tempSensor.setResolution(10); // 10-bit (0.25C) = ~187ms fast conversion

  int deviceCount = tempSensor.getDeviceCount();

  if (deviceCount > 0) {

    Serial.print("[SUCCESS] DS18B20 detected: ");
    Serial.println(deviceCount);

  } else {

    Serial.println("[WARNING] DS18B20 not detected. Check wiring.");
  }

  // HX711 INITIALIZATION

  Serial.println();
  Serial.println("[INIT] Initializing HX711...");

  Serial.print("[HX711] DT: ");
  Serial.println(PIN_HX711_DOUT);

  Serial.print("[HX711] SCK: ");
  Serial.println(PIN_HX711_SCK);

  scale.begin(PIN_HX711_DOUT, PIN_HX711_SCK);

  // Check hardware readiness independently of calibration factor.
  scaleConnected = scale.wait_ready_timeout(1500);
  scaleCalibrated = false;

  if (!scaleConnected) {

    Serial.println("[WARNING] HX711 not responding. Check DT/SCK wiring.");

  } else if (fabsf(HX711_CALIBRATION_FACTOR) > 0.01f) {

    scale.set_scale(HX711_CALIBRATION_FACTOR);

    if (HX711_AUTO_TARE_ON_BOOT) {

      scale.tare(10);

      Serial.println("[HX711] Auto tare completed.");

    } else {

      scale.set_offset(HX711_TARE_OFFSET);

      Serial.print("[HX711] Tare offset: ");

      Serial.println(HX711_TARE_OFFSET);
    }

    scaleCalibrated = true;

    Serial.println("[SUCCESS] HX711 calibration initialized.");

  } else {

    Serial.println("[INFO] HX711 connected without calibration; rawLoadCell enabled, kg weight omitted.");
  }

  // WIFI INITIALIZATION

  Serial.println();
  Serial.println("[WIFI] Connecting...");

  WiFi.mode(WIFI_STA);

  WiFi.setAutoReconnect(true);

  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);

  int wifiAttempts = 0;

  while (WiFi.status() != WL_CONNECTED && wifiAttempts < 30) {

    delay(500);

    Serial.print(".");

    wifiAttempts++;
  }

  Serial.println();

  if (WiFi.status() == WL_CONNECTED) {

    Serial.println("[SUCCESS] Wi-Fi connected.");

    Serial.print("[WIFI] IP address: ");

    Serial.println(WiFi.localIP());

    syncNtpTimeIfConnected();

  } else {

    Serial.println("[WARNING] Wi-Fi connection failed. Reconnection enabled.");
  }

  Serial.println();
  Serial.println("================================================");
  Serial.println("[READY] HoneyChain telemetry node is running.");
  Serial.println("================================================");
}

// ---------------------------------------------------------------------------
// MAIN LOOP
// ---------------------------------------------------------------------------

void loop() {

  unsigned long nowMs = millis();

  // Maintain Wi-Fi connectivity.

  ensureWifiNonBlocking(nowMs);

  // Sample immediately on startup, then every 30 seconds.

  if (!hasSampledOnce || nowMs - lastSampleAt >= TELEMETRY_INTERVAL_MS) {

    hasSampledOnce = true;

    lastSampleAt = nowMs;

    float temperature = 0.0f;
    float weight = 0.0f;
    long rawLoadCell = 0;

    bool hasWeight = false;
    bool hasRawLoadCell = false;

    if (readSensors(temperature, weight, hasWeight, rawLoadCell,
                    hasRawLoadCell)) {

      // Preserve a pending reading rather than silently replacing it.

      if (!pendingReading.hasPending) {

        pendingReading.hasPending = true;

        pendingReading.temperature = temperature;

        pendingReading.hasWeight = hasWeight;

        pendingReading.weight = weight;

        pendingReading.hasRawLoadCell = hasRawLoadCell;

        pendingReading.rawLoadCell = rawLoadCell;

        pendingReading.retryCount = 0;

        pendingReading.nextAttemptAt = nowMs;

        pendingReading.hasTimestamp = getCurrentUtcIso(
            pendingReading.timestampIso, sizeof(pendingReading.timestampIso));

        Serial.println("[TELEMETRY] New reading queued.");

      } else {

        Serial.println("[TELEMETRY] Previous reading still pending; new "
                       "reading not queued.");
      }
    }
  }

  // Send or retry pending telemetry.

  if (pendingReading.hasPending &&
      (long)(nowMs - pendingReading.nextAttemptAt) >= 0) {

    transmitPendingReading(nowMs);
  }

  // Yield to ESP32 Wi-Fi and RTOS tasks.

  delay(50);
}
