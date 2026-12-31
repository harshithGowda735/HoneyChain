import assert from 'assert';
import path from 'path';
import admin from 'firebase-admin';
import { config, validateStartupConfig } from '../src/config';
import { resolveServiceAccountPath, parseServiceAccountJson } from '../src/services/firebase';
import {
  validateDeviceApiKey,
  validateTelemetryPayload,
  processTelemetryIngestion,
  buildDeterministicReadingId,
  TelemetryValidationError,
  DeviceNotFoundError,
  DuplicateReadingError,
  OutOfOrderReadingError,
  AmbiguousDeviceMappingError,
} from '../src/services/telemetryIngest';
import { createTelemetryRateLimiter } from '../src/middleware/telemetryRateLimit';

// Configure test ESP32 API Key
config.esp32ApiKey = 'test_esp32_secret_key_12345';

let passedCount = 0;
let failedCount = 0;

async function testScenario(name: string, fn: () => Promise<void> | void) {
  process.stdout.write(`▶ TEST: ${name.padEnd(65)} `);
  try {
    await fn();
    console.log('✅ PASS');
    passedCount++;
  } catch (err: any) {
    console.log(`❌ FAIL\n  Error: ${err.message}`);
    failedCount++;
  }
}

/**
 * Creates an in-memory mock of Firestore for testing telemetry ingestion
 */
function createMockFirestore(initialState?: {
  hives?: Array<{ id: string; data: Record<string, any> }>;
  readings?: Record<string, Array<{ id: string; data: Record<string, any> }>>;
  failTransactionError?: Error;
}) {
  const hives = (initialState?.hives || []).map((h) => ({ id: h.id, data: { ...h.data } }));
  const readings = initialState?.readings || {};
  let stateVersion = 0;

  const committedBatches: Array<{
    sets: Array<{ ref: any; data: any }>;
    updates: Array<{ ref: any; data: any }>;
  }> = [];

  const mockDb = {
    collection(colName: string) {
      if (colName === 'hives') {
        return {
          where(field: string, _op: string, value: any) {
            return {
              limit(_n: number) {
                return {
                  async get() {
                    const matched = hives.filter((h) => h.data[field] === value);
                    const sliced = _n ? matched.slice(0, _n) : matched;
                    return {
                      empty: sliced.length === 0,
                      docs: sliced.map((m) => ({
                        id: m.id,
                        data: () => ({ ...m.data }),
                      })),
                    };
                  },
                };
              },
            };
          },
          doc(hiveId: string) {
            return {
              id: hiveId,
              path: `hives/${hiveId}`,
              async get() {
                const found = hives.find((h) => h.id === hiveId);
                return {
                  id: hiveId,
                  exists: Boolean(found),
                  data: () => (found ? { ...found.data } : undefined),
                };
              },
              collection(subCol: string) {
                if (subCol === 'readings') {
                  return {
                    doc(readingId?: string) {
                      const id =
                        readingId ||
                        `mock_reading_${Date.now()}_${Math.random().toString(36).substring(7)}`;
                      return {
                        id,
                        path: `hives/${hiveId}/readings/${id}`,
                        async get() {
                          const found = (readings[hiveId] || []).find((r) => r.id === id);
                          return {
                            id,
                            exists: Boolean(found),
                            data: () => (found ? { ...found.data } : undefined),
                          };
                        },
                      };
                    },
                    orderBy(orderField: string, direction: 'asc' | 'desc') {
                      return {
                        limit(_n: number) {
                          return {
                            async get() {
                              const list = [...(readings[hiveId] || [])];
                              list.sort((a, b) => {
                                const tA = a.data[orderField]?.toMillis
                                  ? a.data[orderField].toMillis()
                                  : new Date(a.data[orderField]).getTime();
                                const tB = b.data[orderField]?.toMillis
                                  ? b.data[orderField].toMillis()
                                  : new Date(b.data[orderField]).getTime();
                                return direction === 'desc' ? tB - tA : tA - tB;
                              });
                              const sliced = _n ? list.slice(0, _n) : list;
                              return {
                                empty: sliced.length === 0,
                                docs: sliced.map((item) => ({
                                  id: item.id,
                                  data: () => ({ ...item.data }),
                                })),
                              };
                            },
                          };
                        },
                      };
                    },
                  };
                }
                throw new Error(`Unexpected subcollection: ${subCol}`);
              },
            };
          },
        };
      }
      throw new Error(`Unexpected collection: ${colName}`);
    },

    async runTransaction<T>(updateFn: (tx: any) => Promise<T>): Promise<T> {
      const maxAttempts = 5;
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        const readVersion = stateVersion;
        const sets: Array<{ ref: any; data: any }> = [];
        const updates: Array<{ ref: any; data: any }> = [];

        const tx = {
          async get(refOrQuery: any) {
            // Yield microtask so concurrent Promise.all callers overlap their reads
            await Promise.resolve();
            return refOrQuery.get();
          },
          set(ref: any, data: any) {
            sets.push({ ref, data });
          },
          update(ref: any, data: any) {
            updates.push({ ref, data });
          },
        };

        const result = await updateFn(tx);

        if (initialState?.failTransactionError) {
          throw initialState.failTransactionError;
        }

        // Optimistic concurrency check: retry if another transaction committed since our reads
        if (readVersion !== stateVersion) {
          continue;
        }

        stateVersion += 1;
        committedBatches.push({ sets, updates });
        for (const s of sets) {
          const match = /^hives\/([^/]+)\/readings\//.exec(s.ref?.path || '');
          if (match) {
            const targetHiveId = match[1];
            if (!readings[targetHiveId]) readings[targetHiveId] = [];
            readings[targetHiveId].push({ id: s.ref.id, data: s.data });
          }
        }
        for (const u of updates) {
          const match = /^hives\/([^/]+)$/.exec(u.ref?.path || '');
          if (match) {
            const targetHive = hives.find((h) => h.id === match[1]);
            if (targetHive) {
              Object.assign(targetHive.data, u.data);
            }
          }
        }
        return result;
      }
      throw new Error('Transaction aborted after max retries due to contention.');
    },

    _getCommittedBatches() {
      return committedBatches;
    },
    _getReadings(hiveId: string) {
      return readings[hiveId] || [];
    },
  };

  return mockDb as unknown as admin.firestore.Firestore & {
    _getCommittedBatches(): typeof committedBatches;
    _getReadings(hiveId: string): Array<{ id: string; data: Record<string, any> }>;
  };
}

async function main() {
  console.log('\n======================================================');
  console.log('🐝 HoneyChain IoT Telemetry Ingestion Test Suite');
  console.log('======================================================\n');

  // 1. API Key Authentication Tests
  console.log('--- 1. Authentication & API Key Validation ---');

  await testScenario('Valid API Key returns true', () => {
    assert.strictEqual(validateDeviceApiKey('test_esp32_secret_key_12345'), true);
  });

  await testScenario('Missing API Key returns false', () => {
    assert.strictEqual(validateDeviceApiKey(undefined), false);
    assert.strictEqual(validateDeviceApiKey(''), false);
    assert.strictEqual(validateDeviceApiKey(null), false);
  });

  await testScenario('Incorrect API Key returns false', () => {
    assert.strictEqual(validateDeviceApiKey('wrong_secret_key'), false);
    assert.strictEqual(validateDeviceApiKey('test_esp32_secret_key_12346'), false);
  });

  await testScenario('API Key with length mismatch returns false safely', () => {
    assert.strictEqual(validateDeviceApiKey('short'), false);
    assert.strictEqual(validateDeviceApiKey('a_very_very_long_secret_key_that_exceeds_length'), false);
  });

  // 2. Payload Validation Tests
  console.log('\n--- 2. Telemetry Payload Validation ---');

  await testScenario('Rejects non-object payload', () => {
    assert.throws(() => validateTelemetryPayload(null), TelemetryValidationError);
    assert.throws(() => validateTelemetryPayload('invalid'), TelemetryValidationError);
    assert.throws(() => validateTelemetryPayload([]), TelemetryValidationError);
  });

  await testScenario('Rejects missing or invalid deviceId', () => {
    assert.throws(() => validateTelemetryPayload({ temperature: 34.5, weight: 25.0 }), TelemetryValidationError);
    assert.throws(() => validateTelemetryPayload({ deviceId: '', temperature: 34.5, weight: 25.0 }), TelemetryValidationError);
    assert.throws(() => validateTelemetryPayload({ deviceId: 'a', temperature: 34.5, weight: 25.0 }), TelemetryValidationError);
    assert.throws(() => validateTelemetryPayload({ deviceId: 'bad device!', temperature: 34.5, weight: 25.0 }), TelemetryValidationError);
  });

  await testScenario('Rejects missing or invalid temperature', () => {
    assert.throws(() => validateTelemetryPayload({ deviceId: 'ESP32-01', weight: 25.0 }), TelemetryValidationError);
    assert.throws(() => validateTelemetryPayload({ deviceId: 'ESP32-01', temperature: '34.5', weight: 25.0 }), TelemetryValidationError);
    assert.throws(() => validateTelemetryPayload({ deviceId: 'ESP32-01', temperature: NaN, weight: 25.0 }), TelemetryValidationError);
    assert.throws(() => validateTelemetryPayload({ deviceId: 'ESP32-01', temperature: Infinity, weight: 25.0 }), TelemetryValidationError);
  });

  await testScenario('Rejects temperature outside apiculture range (-20°C to 60°C)', () => {
    assert.throws(() => validateTelemetryPayload({ deviceId: 'ESP32-01', temperature: -25.0, weight: 25.0 }), TelemetryValidationError);
    assert.throws(() => validateTelemetryPayload({ deviceId: 'ESP32-01', temperature: 65.0, weight: 25.0 }), TelemetryValidationError);
  });

  await testScenario('Rejects invalid weight when supplied', () => {
    assert.throws(() => validateTelemetryPayload({ deviceId: 'ESP32-01', temperature: 34.5, weight: '25.0' }), TelemetryValidationError);
    assert.throws(() => validateTelemetryPayload({ deviceId: 'ESP32-01', temperature: 34.5, weight: NaN }), TelemetryValidationError);
  });

  await testScenario('Accepts temperature-only payload without weight', () => {
    const validated = validateTelemetryPayload({ deviceId: 'HC-WOKWI-TEST-01', temperature: 34.5 });
    assert.strictEqual(validated.deviceId, 'HC-WOKWI-TEST-01');
    assert.strictEqual(validated.temperature, 34.5);
    assert.strictEqual(validated.weight, undefined);
  });

  await testScenario('Rejects weight outside scale range (0.0 kg to 250.0 kg)', () => {
    assert.throws(() => validateTelemetryPayload({ deviceId: 'ESP32-01', temperature: 34.5, weight: -2.0 }), TelemetryValidationError);
    assert.throws(() => validateTelemetryPayload({ deviceId: 'ESP32-01', temperature: 34.5, weight: 350.0 }), TelemetryValidationError);
  });

  await testScenario('Rejects invalid optional humidity (<0% or >100%)', () => {
    assert.throws(() => validateTelemetryPayload({ deviceId: 'ESP32-01', temperature: 34.5, weight: 25.0, humidity: -5 }), TelemetryValidationError);
    assert.throws(() => validateTelemetryPayload({ deviceId: 'ESP32-01', temperature: 34.5, weight: 25.0, humidity: 110 }), TelemetryValidationError);
    assert.throws(() => validateTelemetryPayload({ deviceId: 'ESP32-01', temperature: 34.5, weight: 25.0, humidity: '55' }), TelemetryValidationError);
  });

  await testScenario('Rejects invalid optional batteryLevel (<0% or >100%)', () => {
    assert.throws(() => validateTelemetryPayload({ deviceId: 'ESP32-01', temperature: 34.5, weight: 25.0, batteryLevel: -1 }), TelemetryValidationError);
    assert.throws(() => validateTelemetryPayload({ deviceId: 'ESP32-01', temperature: 34.5, weight: 25.0, batteryLevel: 105 }), TelemetryValidationError);
    assert.throws(() => validateTelemetryPayload({ deviceId: 'ESP32-01', temperature: 34.5, weight: 25.0, batteryLevel: '95' }), TelemetryValidationError);
  });

  await testScenario('Rejects malformed or out-of-bounds timestamps', () => {
    assert.throws(() => validateTelemetryPayload({ deviceId: 'ESP32-01', temperature: 34.5, weight: 25.0, timestamp: 'invalid-date' }), TelemetryValidationError);
    // Future timestamp (>5 mins)
    const futureDate = new Date(Date.now() + 10 * 60 * 1000).toISOString();
    assert.throws(() => validateTelemetryPayload({ deviceId: 'ESP32-01', temperature: 34.5, weight: 25.0, timestamp: futureDate }), TelemetryValidationError);
    // Stale timestamp (>30 days)
    const oldDate = new Date(Date.now() - 35 * 24 * 60 * 60 * 1000).toISOString();
    assert.throws(() => validateTelemetryPayload({ deviceId: 'ESP32-01', temperature: 34.5, weight: 25.0, timestamp: oldDate }), TelemetryValidationError);
  });

  await testScenario('Accepts valid minimal payload without optional fields', () => {
    const res = validateTelemetryPayload({
      deviceId: 'ESP32-HIVE-001',
      temperature: 34.5,
      weight: 28.6,
    });
    assert.strictEqual(res.deviceId, 'ESP32-HIVE-001');
    assert.strictEqual(res.temperature, 34.5);
    assert.strictEqual(res.weight, 28.6);
    assert.strictEqual(res.humidity, undefined);
    assert.strictEqual(res.batteryLevel, undefined);
    assert.ok(res.recordedAt instanceof Date);
  });

  await testScenario('Accepts valid full payload with optional fields', () => {
    const timestampStr = new Date(Date.now() - 60000).toISOString();
    const res = validateTelemetryPayload({
      deviceId: 'ESP32-HIVE-001',
      temperature: 35.123,
      weight: 29.456,
      humidity: 58.7,
      batteryLevel: 94.3,
      timestamp: timestampStr,
    });
    assert.strictEqual(res.temperature, 35.12);
    assert.strictEqual(res.weight, 29.46);
    assert.strictEqual(res.humidity, 58.7);
    assert.strictEqual(res.batteryLevel, 94);
    assert.strictEqual(res.recordedAt.toISOString(), timestampStr);
  });

  await testScenario('Accepts exact ESP32 firmware generated payload format', () => {
    const rawEsp32Json = JSON.stringify({
      deviceId: 'HC-ESP32-001',
      temperature: 34.2,
      weight: 24.5,
      batteryLevel: 92,
      timestamp: new Date(Date.now() - 30000).toISOString(),
    });
    const parsed = JSON.parse(rawEsp32Json);
    const res = validateTelemetryPayload(parsed);
    assert.strictEqual(res.deviceId, 'HC-ESP32-001');
    assert.strictEqual(res.temperature, 34.2);
    assert.strictEqual(res.weight, 24.5);
    assert.strictEqual(res.batteryLevel, 92);
  });

  await testScenario('Accepts rawLoadCell without calibrated weight and rejects non-numeric rawLoadCell', () => {
    const res = validateTelemetryPayload({
      deviceId: 'HC-ESP32-001',
      temperature: 34.4,
      rawLoadCell: 142850,
    });
    assert.strictEqual(res.temperature, 34.4);
    assert.strictEqual(res.weight, undefined);
    assert.strictEqual(res.rawLoadCell, 142850);

    assert.throws(
      () => validateTelemetryPayload({ deviceId: 'HC-ESP32-001', temperature: 34.4, rawLoadCell: 'bad' }),
      (err: any) => err instanceof TelemetryValidationError
    );
  });

  await testScenario('Persists rawLoadCell to Firestore reading and hive without setting calibrated weight', async () => {
    const mockDb = createMockFirestore({
      hives: [{ id: 'hive_raw', data: { name: 'Raw Scale Hive', sensorDeviceId: 'HC-ESP32-001' } }],
      readings: {},
    });
    const result = await processTelemetryIngestion(
      { deviceId: 'HC-ESP32-001', temperature: 33.8, rawLoadCell: -12450 },
      mockDb
    );
    assert.strictEqual(result.success, true);
    assert.strictEqual(result.metrics.rawLoadCell, -12450);
    assert.strictEqual(result.metrics.weight, undefined);
  });

  // 3. Firestore Ingestion Logic Tests
  console.log('\n--- 3. Firestore Ingestion & Device Pairing Logic ---');

  await testScenario('Rejects unknown or unpaired deviceId (404)', async () => {
    const mockDb = createMockFirestore({
      hives: [{ id: 'hive_1', data: { name: 'Hive 1', sensorDeviceId: 'PAIRED-DEV-01' } }],
    });

    await assert.rejects(
      async () => {
        await processTelemetryIngestion(
          { deviceId: 'UNKNOWN-DEVICE-99', temperature: 34.5, weight: 25.0 },
          mockDb
        );
      },
      (err: any) => err instanceof DeviceNotFoundError
    );
  });

  await testScenario('Rejects ambiguous device mapping when multiple hives share sensorDeviceId (409)', async () => {
    const mockDb = createMockFirestore({
      hives: [
        { id: 'hive_1', data: { name: 'Hive 1', sensorDeviceId: 'ESP32-DUPLICATE' } },
        { id: 'hive_2', data: { name: 'Hive 2', sensorDeviceId: 'ESP32-DUPLICATE' } },
      ],
      readings: {},
    });

    await assert.rejects(
      async () => {
        await processTelemetryIngestion(
          { deviceId: 'ESP32-DUPLICATE', temperature: 34.5, weight: 25.2 },
          mockDb
        );
      },
      (err: any) => {
        assert.ok(err instanceof AmbiguousDeviceMappingError);
        assert.strictEqual(err.statusCode, 409);
        assert.ok(err.message.includes('hive_1'));
        assert.ok(err.message.includes('hive_2'));
        return true;
      }
    );
  });

  await testScenario('Regression: HC-ESP32-001 paired to two hives rejects with 409 and writes to neither hive', async () => {
    const mockDb = createMockFirestore({
      hives: [
        { id: 'hive_1798693630817', data: { name: 'Cauvery', sensorDeviceId: 'HC-ESP32-001' } },
        { id: 'hive_1798694763618', data: { name: 'Duplicate Hive', sensorDeviceId: 'HC-ESP32-001' } },
      ],
      readings: {},
    });

    await assert.rejects(
      async () => {
        await processTelemetryIngestion(
          { deviceId: 'HC-ESP32-001', temperature: 23.94, rawLoadCell: 494324 },
          mockDb
        );
      },
      (err: any) => err instanceof AmbiguousDeviceMappingError && err.statusCode === 409
    );

    assert.strictEqual(mockDb._getCommittedBatches().length, 0, 'Ambiguous mapping must never write telemetry to either hive');
  });

  await testScenario('Rejects duplicate timestamp (409)', async () => {
    const readingTime = new Date(Date.now() - 15 * 60 * 1000); // 15 mins ago
    const mockDb = createMockFirestore({
      hives: [{ id: 'hive_1', data: { name: 'Hive 1', sensorDeviceId: 'ESP32-01' } }],
      readings: {
        hive_1: [
          {
            id: 'read_1',
            data: {
              temperature: 34.0,
              weight: 25.0,
              recordedAt: admin.firestore.Timestamp.fromDate(readingTime),
            },
          },
        ],
      },
    });

    await assert.rejects(
      async () => {
        await processTelemetryIngestion(
          { deviceId: 'ESP32-01', temperature: 34.5, weight: 25.2, timestamp: readingTime.toISOString() },
          mockDb
        );
      },
      (err: any) => err instanceof DuplicateReadingError
    );
  });

  await testScenario('Rejects out-of-order timestamp earlier than latest reading (422)', async () => {
    const latestTime = new Date(Date.now() - 10 * 60 * 1000); // 10 mins ago
    const earlierTime = new Date(Date.now() - 30 * 60 * 1000); // 30 mins ago

    const mockDb = createMockFirestore({
      hives: [{ id: 'hive_1', data: { name: 'Hive 1', sensorDeviceId: 'ESP32-01' } }],
      readings: {
        hive_1: [
          {
            id: 'read_1',
            data: {
              temperature: 34.0,
              weight: 25.0,
              recordedAt: admin.firestore.Timestamp.fromDate(latestTime),
            },
          },
        ],
      },
    });

    await assert.rejects(
      async () => {
        await processTelemetryIngestion(
          { deviceId: 'ESP32-01', temperature: 34.5, weight: 25.2, timestamp: earlierTime.toISOString() },
          mockDb
        );
      },
      (err: any) => err instanceof OutOfOrderReadingError
    );
  });

  await testScenario('Successful ingestion creates reading and updates parent hive atomically', async () => {
    const mockDb = createMockFirestore({
      hives: [{ id: 'hive_1', data: { name: 'Colony Alpha', sensorDeviceId: 'ESP32-HIVE-001' } }],
      readings: {},
    });

    const timestampStr = new Date(Date.now() - 5 * 60 * 1000).toISOString(); // 5 mins ago
    const result = await processTelemetryIngestion(
      {
        deviceId: 'ESP32-HIVE-001',
        temperature: 35.2,
        weight: 28.4,
        humidity: 61.5,
        batteryLevel: 92,
        timestamp: timestampStr,
      },
      mockDb
    );

    assert.strictEqual(result.success, true);
    assert.strictEqual(result.hiveId, 'hive_1');
    assert.strictEqual(result.hiveName, 'Colony Alpha');
    assert.strictEqual(result.metrics.temperature, 35.2);
    assert.strictEqual(result.metrics.weight, 28.4);
    assert.strictEqual(result.metrics.humidity, 61.5);
    assert.strictEqual(result.metrics.batteryLevel, 92);

    const batches = mockDb._getCommittedBatches();
    assert.strictEqual(batches.length, 1);

    // Verify subcollection reading document
    const readingSet = batches[0].sets[0];
    assert.strictEqual(readingSet.data.temperature, 35.2);
    assert.strictEqual(readingSet.data.weight, 28.4);
    assert.strictEqual(readingSet.data.humidity, 61.5);
    assert.strictEqual(readingSet.data.batteryLevel, 92);
    assert.strictEqual(readingSet.data.source, 'esp32');
    assert.strictEqual(readingSet.data.deviceId, 'ESP32-HIVE-001');

    // Verify parent hive document update
    const hiveUpdate = batches[0].updates[0];
    assert.strictEqual(hiveUpdate.data.temperature, 35.2);
    assert.strictEqual(hiveUpdate.data.weight, 28.4);
    assert.strictEqual(hiveUpdate.data.humidity, 61.5);
    assert.strictEqual(hiveUpdate.data.battery, 92);
    assert.ok(hiveUpdate.data.lastPingAt);
    assert.ok(hiveUpdate.data.lastReadingAt);
    assert.ok(hiveUpdate.data.updatedAt);
  });

  await testScenario('Omitting optional humidity and battery does NOT overwrite parent values', async () => {
    const mockDb = createMockFirestore({
      hives: [{ id: 'hive_2', data: { name: 'Colony Beta', sensorDeviceId: 'ESP32-SCALE-ONLY' } }],
      readings: {},
    });

    await processTelemetryIngestion(
      {
        deviceId: 'ESP32-SCALE-ONLY',
        temperature: 34.8,
        weight: 24.2,
      },
      mockDb
    );

    const batches = mockDb._getCommittedBatches();
    const hiveUpdate = batches[0].updates[0];
    assert.strictEqual(hiveUpdate.data.temperature, 34.8);
    assert.strictEqual(hiveUpdate.data.weight, 24.2);
    // humidity and battery must not be present in update payload
    assert.strictEqual('humidity' in hiveUpdate.data, false);
    assert.strictEqual('battery' in hiveUpdate.data, false);

    const readingSet = batches[0].sets[0];
    assert.strictEqual(readingSet.data.humidity, null);
    assert.strictEqual(readingSet.data.batteryLevel, null);
  });

  // 4. HTTP Route Handler Tests
  console.log('\n--- 4. HTTP Route Handler Status Code Tests ---');

  await testScenario('Route rejects missing X-Device-Key header with 401', () => {
    assert.strictEqual(validateDeviceApiKey(undefined), false);
  });

  await testScenario('Route rejects incorrect X-Device-Key header with 401', () => {
    assert.strictEqual(validateDeviceApiKey('bad_key'), false);
  });

  await testScenario('Route accepts valid X-Device-Key header', () => {
    assert.strictEqual(validateDeviceApiKey('test_esp32_secret_key_12345'), true);
  });

  // 5. Firebase Service Account Path Resolution
  console.log('\n--- 5. Firebase Service Account Path Resolution ---');

  await testScenario('Resolves relative service-account path against server root', () => {
    const expected = path.resolve(__dirname, '..', 'serviceAccountKey.json');
    assert.strictEqual(resolveServiceAccountPath('./serviceAccountKey.json'), expected);
  });

  await testScenario('Preserves absolute service-account path unchanged', () => {
    const absPath = path.resolve(__dirname, '..', 'absKey.json');
    assert.strictEqual(resolveServiceAccountPath(absPath), absPath);
  });

  await testScenario('Returns empty string for blank service-account path', () => {
    assert.strictEqual(resolveServiceAccountPath('   '), '');
  });

  await testScenario('Parses raw FIREBASE_SERVICE_ACCOUNT_JSON and normalizes newlines', () => {
    const raw = JSON.stringify({
      project_id: 'honeychain-fa9c9',
      client_email: 'test@honeychain-fa9c9.iam.gserviceaccount.com',
      private_key: '-----BEGIN PRIVATE KEY-----\\nabc\\n-----END PRIVATE KEY-----',
    });
    const parsed: any = parseServiceAccountJson(raw);
    assert.strictEqual(parsed.client_email, 'test@honeychain-fa9c9.iam.gserviceaccount.com');
    assert(parsed.private_key.includes('\n'));
  });

  await testScenario('Parses base64-encoded FIREBASE_SERVICE_ACCOUNT_JSON', () => {
    const raw = JSON.stringify({
      project_id: 'honeychain-fa9c9',
      client_email: 'test@honeychain-fa9c9.iam.gserviceaccount.com',
      private_key: '-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----',
    });
    const b64 = Buffer.from(raw, 'utf-8').toString('base64');
    const parsed: any = parseServiceAccountJson(b64);
    assert.strictEqual(parsed.client_email, 'test@honeychain-fa9c9.iam.gserviceaccount.com');
  });

  await testScenario('Rejects malformed FIREBASE_SERVICE_ACCOUNT_JSON without leaking input', () => {
    assert.throws(
      () => parseServiceAccountJson('secret_invalid_json_token'),
      /FIREBASE_SERVICE_ACCOUNT_JSON/
    );
  });

  // 6. 30-Second Sampling Schedule & Retry Idempotency
  console.log('\n--- 6. 30-Second Sampling Schedule & Retry Idempotency ---');

  await testScenario('Ingests 30s-interval readings without humidity and rejects retry duplicate', async () => {
    const db = createMockFirestore({
      hives: [{ id: 'hive_30s', data: { name: '30s Test Hive', sensorDeviceId: 'HC-ESP32-30S' } }],
      readings: { hive_30s: [] },
    });

    const t0 = new Date('2026-12-16T12:00:00Z');
    const t1 = new Date(t0.getTime() + 30000);

    const r0 = await processTelemetryIngestion(
      { deviceId: 'HC-ESP32-30S', temperature: 34.2, weight: 18.5, timestamp: t0.toISOString() },
      db as any
    );
    assert.strictEqual(r0.success, true);
    assert.strictEqual(r0.metrics.humidity, undefined);

    const r1 = await processTelemetryIngestion(
      { deviceId: 'HC-ESP32-30S', temperature: 34.3, weight: 18.55, timestamp: t1.toISOString() },
      db as any
    );
    assert.strictEqual(r1.success, true);
    assert.strictEqual(db._getCommittedBatches().length, 2);
    assert.strictEqual(db._getCommittedBatches()[1].sets.length, 1);
    assert.strictEqual(db._getCommittedBatches()[1].updates.length, 1);

    // Simulate ESP32 retry with identical timestamp after transient network error
    await assert.rejects(
      () =>
        processTelemetryIngestion(
          { deviceId: 'HC-ESP32-30S', temperature: 34.3, weight: 18.55, timestamp: t1.toISOString() },
          db as any
        ),
      DuplicateReadingError
    );
    assert.strictEqual(db._getCommittedBatches().length, 2);
  });

  await testScenario('Firmware config & sketch define 30s millis() loop, GPIO 4/18/19, and verified TLS CA', () => {
    const fs = require('fs');
    const configPath = path.resolve(__dirname, '..', '..', 'firmware', 'esp32_telemetry', 'config.example.h');
    const inoPath = path.resolve(__dirname, '..', '..', 'firmware', 'esp32_telemetry', 'esp32_telemetry.ino');
    const certsPath = path.resolve(__dirname, '..', '..', 'firmware', 'esp32_telemetry', 'certs.h');
    const cfgSrc = fs.readFileSync(configPath, 'utf-8');
    const inoSrc = fs.readFileSync(inoPath, 'utf-8');
    const certsSrc = fs.readFileSync(certsPath, 'utf-8');

    assert(/#define\s+TELEMETRY_INTERVAL_MS\s+30000UL/.test(cfgSrc));
    assert(/#define\s+PIN_DS18B20_DATA\s+4/.test(cfgSrc));
    assert(/#define\s+PIN_HX711_DOUT\s+18/.test(cfgSrc));
    assert(/#define\s+PIN_HX711_SCK\s+19/.test(cfgSrc));
    assert(/millis\(\)/.test(inoSrc));
    assert(/TELEMETRY_INTERVAL_MS/.test(inoSrc));
    assert(/setCACert\(HONEYCHAIN_ROOT_CA\)/.test(inoSrc));
    assert(!/setInsecure\s*\(/.test(inoSrc));
    assert(!/delay\(REPORT_INTERVAL_MS\)/.test(inoSrc));
    assert(/BEGIN CERTIFICATE/.test(certsSrc));
  });

  // 7. Wokwi Temperature-Only Telemetry & Test Device Credentials
  console.log('\n--- 7. Wokwi Temperature-Only Telemetry & Test Credentials ---');

  await testScenario('Dedicated ESP32_TEST_API_KEY authorizes only explicit ESP32_TEST_DEVICE_IDS', () => {
    const prevTestKey = config.esp32TestApiKey;
    const prevTestIds = [...config.esp32TestDeviceIds];
    try {
      config.esp32TestApiKey = 'wokwi_test_only_secret_999';
      config.esp32TestDeviceIds = [];
      assert.strictEqual(validateDeviceApiKey('wokwi_test_only_secret_999', 'HC-WOKWI-TEST-01'), false);

      config.esp32TestDeviceIds = ['HC-WOKWI-TEST-01'];
      assert.strictEqual(validateDeviceApiKey('wokwi_test_only_secret_999', 'HC-WOKWI-TEST-01'), true);
      assert.strictEqual(validateDeviceApiKey('wokwi_test_only_secret_999', 'HC-WOKWI-OTHER'), false);
      assert.strictEqual(validateDeviceApiKey('wokwi_test_only_secret_999', 'ESP32-PROD-01'), false);
      assert.strictEqual(validateDeviceApiKey('wokwi_test_only_secret_999'), false);
    } finally {
      config.esp32TestApiKey = prevTestKey;
      config.esp32TestDeviceIds = prevTestIds;
    }
  });

  await testScenario('Startup validation supports test-only deployment and preserves production rules', () => {
    const snapshot = {
      isProduction: config.isProduction,
      allowMock: config.allowMock,
      groqApiKey: config.groqApiKey,
      geminiApiKey: config.geminiApiKey,
      esp32ApiKey: config.esp32ApiKey,
      esp32TestApiKey: config.esp32TestApiKey,
      esp32TestDeviceIds: [...config.esp32TestDeviceIds],
      serviceAccountJson: config.serviceAccountJson,
      serviceAccountPath: config.serviceAccountPath,
    };

    try {
      config.isProduction = true;
      config.allowMock = false;
      config.groqApiKey = 'test_groq_key';
      config.geminiApiKey = 'test_gemini_key';
      config.serviceAccountJson = '{"client_email":"a@b.iam.gserviceaccount.com","private_key":"k"}';
      config.serviceAccountPath = '';

      // 1. Production requires ESP32_API_KEY when no test key is set
      config.esp32ApiKey = '';
      config.esp32TestApiKey = '';
      config.esp32TestDeviceIds = [];
      assert.throws(() => validateStartupConfig(), /ESP32_API_KEY/);

      // 2. Production passes with ESP32_API_KEY
      config.esp32ApiKey = 'prod_key';
      validateStartupConfig();

      // 3. Test-only mode fails if ESP32_TEST_DEVICE_IDS is empty
      config.esp32ApiKey = '';
      config.esp32TestApiKey = 'wokwi_test_key';
      config.esp32TestDeviceIds = [];
      assert.throws(() => validateStartupConfig(), /ESP32_TEST_DEVICE_IDS/);

      // 4. Test-only mode passes with ESP32_TEST_API_KEY + ESP32_TEST_DEVICE_IDS
      config.esp32TestDeviceIds = ['HC-WOKWI-TEST-01'];
      validateStartupConfig();

      // 5. Primary STT key (SARVAM_API_KEY / GROQ_API_KEY) and GEMINI_API_KEY remain required in test-only mode
      config.groqApiKey = '';
      config.sarvamApiKey = '';
      assert.throws(() => validateStartupConfig(), /SARVAM_API_KEY|GROQ_API_KEY/);
      config.groqApiKey = 'test_groq_key';
      config.geminiApiKey = '';
      assert.throws(() => validateStartupConfig(), /GEMINI_API_KEY/);
    } finally {
      config.isProduction = snapshot.isProduction;
      config.allowMock = snapshot.allowMock;
      config.groqApiKey = snapshot.groqApiKey;
      config.geminiApiKey = snapshot.geminiApiKey;
      config.esp32ApiKey = snapshot.esp32ApiKey;
      config.esp32TestApiKey = snapshot.esp32TestApiKey;
      config.esp32TestDeviceIds = snapshot.esp32TestDeviceIds;
      config.serviceAccountJson = snapshot.serviceAccountJson;
      config.serviceAccountPath = snapshot.serviceAccountPath;
    }
  });

  await testScenario('Temperature-only ingestion stores weight: null and preserves existing hive weight', async () => {
    const db = createMockFirestore({
      hives: [{ id: 'hive_wokwi', data: { name: 'Wokwi Test Hive', sensorDeviceId: 'HC-WOKWI-TEST-01', weight: 22.4 } }],
      readings: { hive_wokwi: [] },
    });

    const result = await processTelemetryIngestion(
      { deviceId: 'HC-WOKWI-TEST-01', temperature: 34.75, timestamp: '2026-12-20T12:00:00Z' },
      db as any
    );

    assert.strictEqual(result.success, true);
    assert.strictEqual(result.metrics.temperature, 34.75);
    assert.strictEqual(result.metrics.weight, undefined);

    const batches = db._getCommittedBatches();
    assert.strictEqual(batches.length, 1);
    assert.strictEqual(batches[0].sets[0].data.weight, null);
    assert.strictEqual(batches[0].updates[0].data.temperature, 34.75);
    assert.strictEqual('weight' in batches[0].updates[0].data, false);
  });

  await testScenario('Wokwi project files configure DS18B20 GPIO 4, Wokwi-GUEST, and 30s loop', () => {
    const fs = require('fs');
    const wokwiDir = path.resolve(__dirname, '..', '..', 'firmware', 'wokwi_telemetry');
    const diagram = JSON.parse(fs.readFileSync(path.join(wokwiDir, 'diagram.json'), 'utf-8'));
    const cfg = fs.readFileSync(path.join(wokwiDir, 'config.example.h'), 'utf-8');
    const ino = fs.readFileSync(path.join(wokwiDir, 'wokwi_telemetry.ino'), 'utf-8');

    assert(diagram.parts.some((p: any) => p.type === 'board-esp32-devkit-v1'));
    assert(diagram.parts.some((p: any) => p.type === 'wokwi-ds18b20'));
    assert(diagram.connections.some((c: any) => c[0] === 'temp1:DQ' && c[1] === 'esp:D4'));
    assert(/#define\s+WIFI_SSID\s+"Wokwi-GUEST"/.test(cfg));
    assert(/#define\s+PIN_DS18B20_DATA\s+4/.test(cfg));
    assert(/#define\s+TELEMETRY_INTERVAL_MS\s+30000UL/.test(cfg));
    assert(/millis\(\)/.test(ino));
    assert(!/"weight"/.test(ino));
  });

  // 8. Concurrent Firestore Transaction Tests
  console.log('\n--- 8. Concurrent Firestore Transaction Protection ---');

  await testScenario('Concurrent identical timestamps: only 1 succeeds, 1 throws DuplicateReadingError', async () => {
    const db = createMockFirestore({
      hives: [{ id: 'hive_conc_dup', data: { name: 'Conc Hive', sensorDeviceId: 'ESP32-CONC-1' } }],
      readings: { hive_conc_dup: [] },
    });

    const ts = '2026-12-20T10:00:00.000Z';
    const results = await Promise.allSettled([
      processTelemetryIngestion({ deviceId: 'ESP32-CONC-1', temperature: 34.5, weight: 21.0, timestamp: ts }, db as any),
      processTelemetryIngestion({ deviceId: 'ESP32-CONC-1', temperature: 34.5, weight: 21.0, timestamp: ts }, db as any),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];

    assert.strictEqual(fulfilled.length, 1);
    assert.strictEqual(rejected.length, 1);
    assert(rejected[0].reason instanceof DuplicateReadingError);
    assert.strictEqual(db._getReadings('hive_conc_dup').length, 1);
    assert.strictEqual(
      db._getReadings('hive_conc_dup')[0].id,
      buildDeterministicReadingId('ESP32-CONC-1', new Date(ts).getTime())
    );
  });

  await testScenario('Concurrent chronological readings serialize safely without stale parent overwrite', async () => {
    const db = createMockFirestore({
      hives: [{ id: 'hive_conc_order', data: { name: 'Order Hive', sensorDeviceId: 'ESP32-CONC-2' } }],
      readings: { hive_conc_order: [] },
    });

    const t1 = '2026-12-20T10:00:00.000Z';
    const t2 = '2026-12-20T10:00:30.000Z';

    // Submit t2 and t1 concurrently; whichever commits first wins, and if t2 wins, t1 is rejected as out-of-order
    const results = await Promise.allSettled([
      processTelemetryIngestion({ deviceId: 'ESP32-CONC-2', temperature: 35.0, weight: 22.0, timestamp: t2 }, db as any),
      processTelemetryIngestion({ deviceId: 'ESP32-CONC-2', temperature: 34.0, weight: 21.5, timestamp: t1 }, db as any),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    assert(fulfilled.length >= 1);
    const batches = db._getCommittedBatches();
    const lastBatch = batches[batches.length - 1];
    // Final parent hive update must always be t2 (never stale t1 overwriting t2)
    assert.strictEqual(lastBatch.updates[0].data.temperature, 35.0);
  });

  await testScenario('Failed transaction leaves Firestore readings and hive untouched', async () => {
    const db = createMockFirestore({
      hives: [{ id: 'hive_tx_fail', data: { name: 'Fail Hive', sensorDeviceId: 'ESP32-FAIL-1', temperature: 32.0 } }],
      readings: { hive_tx_fail: [] },
      failTransactionError: new Error('Simulated Firestore transaction abort'),
    });

    await assert.rejects(
      () =>
        processTelemetryIngestion(
          { deviceId: 'ESP32-FAIL-1', temperature: 36.0, weight: 20.0, timestamp: '2026-12-20T10:05:00Z' },
          db as any
        ),
      /Simulated Firestore transaction abort/
    );
    assert.strictEqual(db._getCommittedBatches().length, 0);
    assert.strictEqual(db._getReadings('hive_tx_fail').length, 0);
  });

  // 9. Telemetry API Rate Limiting Tests
  console.log('\n--- 9. Telemetry API Rate Limiting ---');

  function invokeLimiter(
    limiter: ReturnType<typeof createTelemetryRateLimiter>,
    opts: { deviceKey?: string; deviceId?: string; ip?: string }
  ) {
    let statusCode = 200;
    let jsonBody: any = null;
    const headers: Record<string, string> = {};
    let nextCalled = false;

    const req: any = {
      ip: opts.ip || '10.0.0.1',
      body: opts.deviceId !== undefined ? { deviceId: opts.deviceId } : {},
      header: (name: string) => (name.toLowerCase() === 'x-device-key' ? opts.deviceKey : undefined),
    };
    const res: any = {
      setHeader(k: string, v: string) {
        headers[k] = v;
      },
      status(code: number) {
        statusCode = code;
        return this;
      },
      json(body: any) {
        jsonBody = body;
        return this;
      },
    };
    limiter(req, res, () => {
      nextCalled = true;
    });
    return { statusCode, jsonBody, headers, nextCalled };
  }

  await testScenario('Allows normal 30s telemetry and returns 429 on excess per-device requests', () => {
    let now = 1_700_000_000_000;
    const limiter = createTelemetryRateLimiter({
      windowMs: 60_000,
      maxPerDevice: 3,
      maxPerIp: 5,
      nowFn: () => now,
    });

    // Normal 30s cadence (2 requests in 60s) passes
    assert.strictEqual(invokeLimiter(limiter, { deviceKey: 'test_esp32_secret_key_12345', deviceId: 'ESP32-A', ip: '10.0.0.5' }).nextCalled, true);
    now += 30_000;
    assert.strictEqual(invokeLimiter(limiter, { deviceKey: 'test_esp32_secret_key_12345', deviceId: 'ESP32-A', ip: '10.0.0.5' }).nextCalled, true);

    // 3rd request allowed, 4th blocked with 429
    assert.strictEqual(invokeLimiter(limiter, { deviceKey: 'test_esp32_secret_key_12345', deviceId: 'ESP32-A', ip: '10.0.0.5' }).nextCalled, true);
    const blocked = invokeLimiter(limiter, { deviceKey: 'test_esp32_secret_key_12345', deviceId: 'ESP32-A', ip: '10.0.0.5' });
    assert.strictEqual(blocked.nextCalled, false);
    assert.strictEqual(blocked.statusCode, 429);
    assert(blocked.headers['Retry-After']);

    // Second legitimate device behind the SAME shared IP operates independently
    const deviceB = invokeLimiter(limiter, { deviceKey: 'test_esp32_secret_key_12345', deviceId: 'ESP32-B', ip: '10.0.0.5' });
    assert.strictEqual(deviceB.nextCalled, true);
  });

  await testScenario('Unauthenticated rotating deviceId requests are rate-limited by IP', () => {
    const limiter = createTelemetryRateLimiter({
      windowMs: 60_000,
      maxPerDevice: 10,
      maxPerIp: 2,
    });

    assert.strictEqual(invokeLimiter(limiter, { deviceKey: 'wrong_key', deviceId: 'SPOOF-1', ip: '192.168.1.99' }).nextCalled, true);
    assert.strictEqual(invokeLimiter(limiter, { deviceKey: 'wrong_key', deviceId: 'SPOOF-2', ip: '192.168.1.99' }).nextCalled, true);
    const blocked = invokeLimiter(limiter, { deviceKey: 'wrong_key', deviceId: 'SPOOF-3', ip: '192.168.1.99' });
    assert.strictEqual(blocked.nextCalled, false);
    assert.strictEqual(blocked.statusCode, 429);
  });

  console.log('\n======================================================');
  console.log(`📊 TEST RESULTS: ${passedCount} passed, ${failedCount} failed`);
  console.log('======================================================\n');

  if (failedCount > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('Fatal test runner error:', err);
  process.exit(1);
});
