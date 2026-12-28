import assert from 'assert';
import http from 'http';
import {
  canonicalizeBatchProvenance,
  computeBatchProvenanceDigest,
} from '../src/services/provenanceHash';
import {
  anchorBatchOnChain,
  verifyBatchOnChain,
} from '../src/services/blockchainAnchor';
import { authorizeBatchAnchor } from '../src/services/batchAuthorization';
import {
  getPublicBatchVerificationData,
  renderPublicVerificationHtml,
} from '../src/services/publicVerification';
import {
  validateTelemetryPayload,
  validateDeviceApiKey,
  processTelemetryIngestion,
  TelemetryValidationError,
  DeviceNotFoundError,
  DuplicateReadingError,
  OutOfOrderReadingError,
  AmbiguousDeviceMappingError,
} from '../src/services/telemetryIngest';
import { config } from '../src/config';
import { app } from '../src/index';

function requestJson(
  port: number,
  method: string,
  path: string,
  body?: any,
  headers: Record<string, string> = {}
): Promise<{ status: number; data: any }> {
  return new Promise((resolve, reject) => {
    const payload = body !== undefined ? JSON.stringify(body) : undefined;
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path,
        method,
        headers: {
          'Content-Type': 'application/json',
          ...(payload ? { 'Content-Length': Buffer.byteLength(payload) } : {}),
          ...headers,
        },
      },
      (res) => {
        let raw = '';
        res.on('data', (chunk) => (raw += chunk));
        res.on('end', () => {
          try {
            resolve({ status: res.statusCode || 0, data: JSON.parse(raw) });
          } catch {
            resolve({ status: res.statusCode || 0, data: raw });
          }
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function createMockFirestore(scenario: {
  hives?: Array<{ id: string; data: Record<string, any> }>;
  latestReadingMs?: number;
}) {
  const writes: any[] = [];
  const hives = scenario.hives || [];

  return {
    writes,
    collection(name: string) {
      if (name !== 'hives') throw new Error(`Unexpected collection ${name}`);
      return {
        where(field: string, _op: string, value: any) {
          return {
            limit() {
              return {
                async get() {
                  const matched = hives
                    .filter((h) => h.data[field] === value)
                    .map((h) => ({ id: h.id, data: () => h.data }));
                  return { empty: matched.length === 0, docs: matched };
                },
              };
            },
          };
        },
        doc(hiveId: string) {
          const foundHive = hives.find((h) => h.id === hiveId);
          return {
            id: hiveId,
            async get() {
              return {
                id: hiveId,
                exists: Boolean(foundHive),
                data: () => (foundHive ? foundHive.data : undefined),
              };
            },
            collection(sub: string) {
              if (sub !== 'readings') throw new Error(`Unexpected subcollection ${sub}`);
              return {
                doc(readingId?: string) {
                  return {
                    id: readingId || 'reading_mock_1',
                    async get() {
                      return { id: readingId || 'reading_mock_1', exists: false, data: () => undefined };
                    },
                  };
                },
                orderBy() {
                  return {
                    limit() {
                      return {
                        async get() {
                          if (!scenario.latestReadingMs) {
                            return { empty: true, docs: [] };
                          }
                          return {
                            empty: false,
                            docs: [
                              {
                                data: () => ({
                                  recordedAt: { toMillis: () => scenario.latestReadingMs },
                                }),
                              },
                            ],
                          };
                        },
                      };
                    },
                  };
                },
              };
            },
          };
        },
      };
    },
    async runTransaction(updateFn: (tx: any) => Promise<any>) {
      const tx = {
        async get(refOrQuery: any) {
          return refOrQuery.get();
        },
        set(ref: any, data: any) {
          writes.push({ op: 'set', ref, data });
        },
        update(ref: any, data: any) {
          writes.push({ op: 'update', ref, data });
        },
      };
      return updateFn(tx);
    },
    batch() {
      return {
        set(ref: any, data: any) {
          writes.push({ op: 'set', ref, data });
        },
        update(ref: any, data: any) {
          writes.push({ op: 'update', ref, data });
        },
        async commit() {
          return;
        },
      };
    },
  } as any;
}

async function runTests() {
  console.log('======================================================');
  console.log('🐝 HoneyChain Product Completion Integration Tests');
  console.log('======================================================\n');

  // 1. Canonicalization & SHA-256 determinism
  const sampleA = {
    batchCode: ' hc-2026-1001 ',
    honeyType: 'Multifloral',
    harvestDate: '2026-12-11',
    quantity: 12.5,
    unit: 'KG',
    hiveId: 'hive_1',
    originApiary: 'Cauvery Honey Farm',
    originLocation: 'Kodagu',
  };
  const sampleB = { ...sampleA, batchCode: 'HC-2026-1001', quantity: '12.500', unit: 'kg' };
  const digestA = computeBatchProvenanceDigest(sampleA);
  const digestB = computeBatchProvenanceDigest(sampleB);
  assert.strictEqual(digestA, digestB, 'Canonical SHA-256 digest must be deterministic');
  assert(/^0x[a-f0-9]{64}$/.test(digestA), 'Digest must be 32-byte 0x hex');
  const tamperedDigest = computeBatchProvenanceDigest({ ...sampleA, quantity: 14.0 });
  assert.notStrictEqual(digestA, tamperedDigest, 'Tampered quantity must alter SHA-256 digest');
  canonicalizeBatchProvenance(sampleA);
  console.log('✅ PASS: Canonical SHA-256 determinism & tamper sensitivity');

  // 2. Blockchain unconfigured/failed handling (never claims anchored falsely)
  const prevRpc = config.blockchainRpcUrl;
  const prevAddr = config.blockchainContractAddress;
  const prevKey = config.blockchainPrivateKey;

  config.blockchainRpcUrl = '';
  config.blockchainContractAddress = '';
  config.blockchainPrivateKey = '';
  const unconfiguredAnchor = await anchorBatchOnChain(sampleA);
  assert.strictEqual(unconfiguredAnchor.status, 'not_anchored');
  const unconfiguredVerify = await verifyBatchOnChain(sampleA);
  assert.strictEqual(unconfiguredVerify.status, 'verification_unavailable');
  assert.strictEqual(unconfiguredVerify.verified, false);

  config.blockchainRpcUrl = 'http://127.0.0.1:59999';
  config.blockchainContractAddress = '0x0000000000000000000000000000000000000001';
  config.blockchainPrivateKey = '0x0123456789012345678901234567890123456789012345678901234567890123';
  const failedAnchor = await anchorBatchOnChain(sampleA);
  assert.strictEqual(failedAnchor.status, 'failed');
  assert.strictEqual(failedAnchor.txHash, null);
  console.log('✅ PASS: Blockchain unconfigured & RPC failure states handled honestly');

  config.blockchainRpcUrl = prevRpc;
  config.blockchainContractAddress = prevAddr;
  config.blockchainPrivateKey = prevKey;

  // 3. IoT Payload & Device Key Validation
  const prevEspKey = config.esp32ApiKey;
  config.esp32ApiKey = 'test-esp32-secret-key';
  assert.strictEqual(validateDeviceApiKey('test-esp32-secret-key'), true);
  assert.strictEqual(validateDeviceApiKey('wrong-key'), false);
  assert.strictEqual(validateDeviceApiKey(undefined), false);

  const validTelemetry = validateTelemetryPayload({
    deviceId: 'HC-ESP32-001',
    temperature: 34.5,
    weight: 21.4,
  });
  assert.strictEqual(validTelemetry.deviceId, 'HC-ESP32-001');

  assert.throws(
    () => validateTelemetryPayload({ deviceId: 'HC-ESP32-001', temperature: 95, weight: 10 }),
    TelemetryValidationError
  );
  assert.throws(
    () => validateTelemetryPayload({ deviceId: 'bad id!', temperature: 34, weight: 10 }),
    TelemetryValidationError
  );
  console.log('✅ PASS: ESP32 device key timing-safe check & telemetry payload validation');

  // 4. IoT Ingestion (Hive association, 404 unpaired, 409 duplicate, 422 out-of-order)
  const nowMs = Date.now();
  const okDb = createMockFirestore({
    hives: [{ id: 'hive_101', data: { name: 'Colony Alpha', sensorDeviceId: 'HC-ESP32-001' } }],
    latestReadingMs: nowMs - 60_000,
  });
  const ingestOk = await processTelemetryIngestion(
    { deviceId: 'HC-ESP32-001', temperature: 34.8, weight: 22.1, timestamp: new Date(nowMs).toISOString() },
    okDb
  );
  assert.strictEqual(ingestOk.success, true);
  assert.strictEqual(ingestOk.hiveId, 'hive_101');
  assert.strictEqual(okDb.writes.length, 2);

  await assert.rejects(
    () =>
      processTelemetryIngestion(
        { deviceId: 'UNKNOWN-NODE', temperature: 34, weight: 20 },
        okDb
      ),
    DeviceNotFoundError
  );
  await assert.rejects(
    () =>
      processTelemetryIngestion(
        { deviceId: 'HC-ESP32-001', temperature: 34, weight: 20, timestamp: new Date(nowMs - 60_000).toISOString() },
        okDb
      ),
    DuplicateReadingError
  );
  await assert.rejects(
    () =>
      processTelemetryIngestion(
        { deviceId: 'HC-ESP32-001', temperature: 34, weight: 20, timestamp: new Date(nowMs - 120_000).toISOString() },
        okDb
      ),
    OutOfOrderReadingError
  );
  const ambDb = createMockFirestore({
    hives: [
      { id: 'h1', data: { sensorDeviceId: 'DUP-NODE' } },
      { id: 'h2', data: { sensorDeviceId: 'DUP-NODE' } },
    ],
  });
  await assert.rejects(
    () => processTelemetryIngestion({ deviceId: 'DUP-NODE', temperature: 34, weight: 20 }, ambDb),
    AmbiguousDeviceMappingError
  );
  console.log('✅ PASS: ESP32 Firestore ingestion, hive pairing & duplicate/out-of-order guards');

  // 5. HTTP Security & Endpoint Authorization Checks
  const server = app.listen(0);
  const address = server.address() as { port: number };
  try {
    const unauthAnchor = await requestJson(address.port, 'POST', '/api/blockchain/anchor', sampleA);
    assert.strictEqual(unauthAnchor.status, 401, 'Unauthenticated anchor request must return 401');

    const invalidVerify = await requestJson(address.port, 'POST', '/api/blockchain/verify', {});
    assert.strictEqual(invalidVerify.status, 400, 'Missing batchCode must return 400');

    const unauthTelemetry = await requestJson(
      address.port,
      'POST',
      '/api/telemetry/reading',
      { deviceId: 'HC-ESP32-001', temperature: 34, weight: 20 },
      { 'X-Device-Key': 'invalid-key' }
    );
    assert.strictEqual(unauthTelemetry.status, 401, 'Unauthorized ESP32 device must return 401');

    // 6. Blockchain Anchor Ownership Authorization Regression Tests
    const mockAuthDb = {
      collection(colName: string) {
        return {
          doc(docId: string) {
            return {
              async get() {
                if (colName === 'batches' && docId === 'batch_owner_1') {
                  return {
                    exists: true,
                    id: 'batch_owner_1',
                    data: () => ({
                      batchCode: 'HC-2026-1001',
                      ownerUid: 'beekeeper_A',
                      hiveId: 'hive_A',
                      honeyType: 'Multifloral',
                      harvestDate: '2026-12-11',
                      quantity: 12.5,
                    }),
                  };
                }
                if (colName === 'batches' && docId === 'batch_mismatched_hive') {
                  return {
                    exists: true,
                    id: 'batch_mismatched_hive',
                    data: () => ({
                      batchCode: 'HC-2026-1002',
                      ownerUid: 'beekeeper_A',
                      hiveId: 'hive_B',
                      honeyType: 'Acacia',
                      harvestDate: '2026-12-11',
                      quantity: 5.0,
                    }),
                  };
                }
                if (colName === 'hives' && docId === 'hive_A') {
                  return { exists: true, id: 'hive_A', data: () => ({ ownerUid: 'beekeeper_A', name: 'Colony A' }) };
                }
                if (colName === 'hives' && docId === 'hive_B') {
                  return { exists: true, id: 'hive_B', data: () => ({ ownerUid: 'beekeeper_B', name: 'Colony B' }) };
                }
                return { exists: false };
              },
            };
          },
        };
      },
    } as any;

    const ownerAuthz = await authorizeBatchAnchor(
      { uid: 'beekeeper_A', batchId: 'batch_owner_1', batchCode: 'HC-2026-1001', hiveId: 'hive_A' },
      mockAuthDb
    );
    assert.strictEqual(ownerAuthz.authorized, true, 'Owner should be authorized for own batch + hive');

    const crossUserAuthz = await authorizeBatchAnchor(
      { uid: 'beekeeper_B', batchId: 'batch_owner_1', batchCode: 'HC-2026-1001', hiveId: 'hive_A' },
      mockAuthDb
    );
    assert.strictEqual(crossUserAuthz.authorized, false);
    assert.strictEqual(crossUserAuthz.statusCode, 403, 'Cross-user anchor must return 403');

    const crossHiveAuthz = await authorizeBatchAnchor(
      { uid: 'beekeeper_A', batchId: 'batch_mismatched_hive', batchCode: 'HC-2026-1002', hiveId: 'hive_B' },
      mockAuthDb
    );
    assert.strictEqual(crossHiveAuthz.authorized, false);
    assert.strictEqual(crossHiveAuthz.statusCode, 403, 'Batch on another user hive must return 403');

    const missingBatchAuthz = await authorizeBatchAnchor(
      { uid: 'beekeeper_A', batchId: 'batch_missing', batchCode: 'HC-2026-9999' },
      mockAuthDb
    );
    assert.strictEqual(missingBatchAuthz.authorized, false);
    assert.strictEqual(missingBatchAuthz.statusCode, 404, 'Missing batch must return 404');

    // Fail-closed check when neither Admin credentials nor user idToken are configured
    const prevJson = config.serviceAccountJson;
    const prevPath = config.serviceAccountPath;
    try {
      config.serviceAccountJson = '';
      config.serviceAccountPath = '';
      const failClosedAuthz = await authorizeBatchAnchor({
        uid: 'beekeeper_A',
        batchId: 'batch_owner_1',
        batchCode: 'HC-2026-1001',
      });
      assert.strictEqual(failClosedAuthz.authorized, false);
      assert.strictEqual(failClosedAuthz.statusCode, 503);

      // JSON-based Admin config (Railway) enters Admin Firestore path instead of 503
      config.serviceAccountJson = 'invalid_json_for_admin_path_check';
      await assert.rejects(
        () =>
          authorizeBatchAnchor({
            uid: 'beekeeper_A',
            batchId: 'batch_owner_1',
            batchCode: 'HC-2026-1001',
          }),
        /FIREBASE_SERVICE_ACCOUNT_JSON/
      );
    } finally {
      config.serviceAccountJson = prevJson;
      config.serviceAccountPath = prevPath;
    }

    // HTTP end-to-end anchor authorization checks via Express route
    app.locals.verifyAuthToken = async (tok: string) => {
      if (tok === 'valid_token_A') return { uid: 'beekeeper_A' };
      if (tok === 'valid_token_B') return { uid: 'beekeeper_B' };
      throw new Error('Invalid token');
    };
    app.locals.authorizeBatchAnchor = (input: any) => authorizeBatchAnchor(input, mockAuthDb);

    const badTokenAnchor = await requestJson(
      address.port,
      'POST',
      '/api/blockchain/anchor',
      { ...sampleA, batchId: 'batch_owner_1' },
      { Authorization: 'Bearer bad_token' }
    );
    assert.strictEqual(badTokenAnchor.status, 401, 'Invalid Firebase token must return 401');

    const crossUserHttp = await requestJson(
      address.port,
      'POST',
      '/api/blockchain/anchor',
      { ...sampleA, batchId: 'batch_owner_1', hiveId: 'hive_A' },
      { Authorization: 'Bearer valid_token_B' }
    );
    assert.strictEqual(crossUserHttp.status, 403, 'Cross-user HTTP anchor must return 403');

    const ownerHttp = await requestJson(
      address.port,
      'POST',
      '/api/blockchain/anchor',
      { ...sampleA, batchId: 'batch_owner_1', hiveId: 'hive_A' },
      { Authorization: 'Bearer valid_token_A' }
    );
    assert.strictEqual(ownerHttp.status, 200, 'Owner HTTP anchor request must pass authorization');

    const publicVerifyHttp = await requestJson(
      address.port,
      'POST',
      '/api/blockchain/verify',
      sampleA
    );
    assert.strictEqual(publicVerifyHttp.status, 200);
    assert.strictEqual('ownerUid' in publicVerifyHttp.data, false, 'Public verify must not expose ownerUid');
    assert.strictEqual('phoneNumber' in publicVerifyHttp.data, false, 'Public verify must not expose phoneNumber');

    delete app.locals.verifyAuthToken;
    delete app.locals.authorizeBatchAnchor;

    // Public QR GET /api/public/batches/:batchCode & GET /verify/:batchId tests
    const mockPublicDb = {
      collection(col: string) {
        if (col === 'public_batches') {
          return {
            doc(id: string) {
              return {
                async get() {
                  if (id !== 'HC-2026-1001') return { exists: false, data: () => undefined };
                  return {
                    exists: true,
                    data: () => ({
                      batchCode: 'HC-2026-1001',
                      honeyType: 'Multifloral',
                      harvestDate: '2026-12-11',
                      quantity: 12.5,
                      unit: 'kg',
                      hiveId: 'hive_A',
                      originApiary: 'Cauvery Honey Farm',
                      originLocation: 'Kodagu',
                      ownerUid: 'private_owner_secret',
                      phoneNumber: '+919999999999',
                      blockchainStatus: 'anchored',
                      blockchainAnchor: { status: 'anchored', txHash: '0xabc123', networkName: 'Polygon Amoy' },
                    }),
                  };
                },
              };
            },
          };
        }
        if (col === 'hives') {
          return {
            doc(id: string) {
              return {
                async get() {
                  if (id !== 'hive_A') return { exists: false, data: () => undefined };
                  return {
                    exists: true,
                    data: () => ({ name: 'Colony Alpha', temperature: 34.6, lastReadingAt: '2026-12-27T12:00:00Z' }),
                  };
                },
              };
            },
          };
        }
        return {
          where() {
            return { limit() { return { async get() { return { empty: true, docs: [] }; } }; } };
          },
        };
      },
    } as any;

    const verifiedPublic = await getPublicBatchVerificationData(
      'HC-2026-1001',
      mockPublicDb,
      async () => ({
        status: 'verified',
        verified: true,
        batchCode: 'HC-2026-1001',
        recomputedDigest: '0x111',
        onChainDigest: '0x111',
        anchoredBy: '0xreg',
        anchoredAt: '2026-12-27T12:00:00Z',
        custodyStage: 0,
        chainId: 80002,
        networkName: 'Polygon Amoy',
        contractAddress: '0xcontract',
      })
    );
    assert(verifiedPublic);
    assert.strictEqual(verifiedPublic!.blockchainStatus, 'verified');
    assert.strictEqual(verifiedPublic!.hiveTemperature, 34.6);
    assert.strictEqual('ownerUid' in verifiedPublic!, false);
    assert.strictEqual('phoneNumber' in verifiedPublic!, false);

    app.locals.getPublicBatchVerificationData = async (code: string) =>
      code.toUpperCase() === 'HC-2026-1001' ? verifiedPublic : null;

    const publicJsonRes = await requestJson(address.port, 'GET', '/api/public/batches/HC-2026-1001');
    assert.strictEqual(publicJsonRes.status, 200);
    assert.strictEqual(publicJsonRes.data.batchCode, 'HC-2026-1001');
    assert.strictEqual(publicJsonRes.data.blockchainStatus, 'verified');

    const missingJsonRes = await requestJson(address.port, 'GET', '/api/public/batches/HC-MISSING');
    assert.strictEqual(missingJsonRes.status, 404);

    const htmlRes = await fetch(`http://127.0.0.1:${address.port}/verify/HC-2026-1001`);
    const htmlBody = await htmlRes.text();
    assert.strictEqual(htmlRes.status, 200);
    assert(htmlBody.includes('HC-2026-1001'));
    assert(htmlBody.includes('VERIFIED ON-CHAIN'));
    assert(htmlBody.includes('34.6 °C'));

    const missingHtml = renderPublicVerificationHtml('HC-MISSING', null);
    assert(missingHtml.includes('BATCH NOT FOUND'));

    delete app.locals.getPublicBatchVerificationData;

    console.log('✅ PASS: HTTP security enforcement, anchor ownership (403/404/401) & public QR PII isolation');
  } finally {
    config.esp32ApiKey = prevEspKey;
    server.close();
  }

  console.log('\n🎉 All Product Completion Integration Tests Passed!');
  process.exit(0);
}

runTests().catch((err) => {
  console.error('❌ Test failed:', err);
  process.exit(1);
});
