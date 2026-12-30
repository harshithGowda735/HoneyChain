import assert from 'assert';
import http from 'http';
import {
  generateQrTraceabilityRecord,
  getPublicQrPhoto,
  QrValidationError,
} from '../src/services/qrTraceability';
import {
  getPublicBatchVerificationData,
  renderPublicVerificationHtml,
} from '../src/services/publicVerification';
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

function createInMemoryFirestore() {
  const store: Record<string, Record<string, Record<string, any>>> = {
    batches: {
      batch_101: {
        ownerUid: 'keeper_uid_1',
        batchCode: 'HC-2026-2026',
        hiveId: 'hive_alpha',
        hiveName: 'Colony Alpha',
        honeyType: 'Wildflower Honey',
        harvestDate: '2026-12-20',
        quantity: 14.5,
        unit: 'kg',
        originApiary: 'Cauvery Honey Farm',
        originLocation: 'Kodagu, Karnataka',
        status: 'Harvested',
      },
    },
    hives: {
      hive_alpha: {
        ownerUid: 'keeper_uid_1',
        name: 'Colony Alpha',
        apiaryName: 'Cauvery Honey Farm',
        location: 'Kodagu, Karnataka',
        sensorDeviceId: 'HC-ESP32-01',
        temperature: 34.2,
        lastReadingAt: '2026-12-30T10:00:00Z',
        lastInspectedAt: '2026-12-28T09:30:00Z',
        lastCleanedAt: '2026-12-25T11:00:00Z',
        lastMaintenanceNotes: 'Healthy brood pattern, no mites observed',
      },
    },
    users: {
      keeper_uid_1: {
        uid: 'keeper_uid_1',
        displayName: 'Ramesh Gowda',
        organizationName: 'Kodagu Apiary Collective',
        entityType: 'organization',
        apiaryName: 'Cauvery Honey Farm',
        phoneNumber: '+919999988888',
      },
    },
    public_batches: {},
    public_qr: {},
    public_qr_photos: {},
  };

  return {
    store,
    collection(colName: string) {
      if (!store[colName]) store[colName] = {};
      return {
        doc(docId: string) {
          return {
            async get() {
              const data = store[colName][docId];
              return {
                exists: Boolean(data),
                id: docId,
                data: () => (data ? { ...data } : undefined),
              };
            },
            async set(payload: Record<string, any>, opts?: { merge?: boolean }) {
              if (opts?.merge && store[colName][docId]) {
                store[colName][docId] = { ...store[colName][docId], ...payload };
              } else {
                store[colName][docId] = { ...payload };
              }
            },
          };
        },
        where(field: string, _op: string, value: any) {
          const filters: Array<[string, any]> = [[field, value]];
          const chain: any = {
            where(f2: string, _op2: string, v2: any) {
              filters.push([f2, v2]);
              return chain;
            },
            limit() {
              return chain;
            },
            async get() {
              const entries = Object.entries(store[colName]).filter(([, d]) =>
                filters.every(([k, v]) => d[k] === v)
              );
              return {
                empty: entries.length === 0,
                docs: entries.map(([id, d]) => ({ id, data: () => ({ ...d }) })),
              };
            },
          };
          return chain;
        },
      };
    },
  };
}

async function runTests() {
  console.log('\n======================================================');
  console.log('🐝 HoneyChain QR Traceability & Public Verification Tests');
  console.log('======================================================\n');

  const db = createInMemoryFirestore();
  // Valid minimal JPEG header + bytes (>32 base64 chars)
  const sampleJpegBytes = Buffer.from([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
    0x01, 0x01, 0x00, 0x48, 0x00, 0x48, 0x00, 0x00, 0xff, 0xdb, 0x00, 0x43,
    0x00, 0x08, 0x06, 0x06, 0x07, 0x06, 0x05, 0x08, 0xff, 0xd9,
  ]);
  const samplePhotoDataUri = `data:image/jpeg;base64,${sampleJpegBytes.toString('base64')}`;

  // 1. Missing photograph rejection
  let missingPhotoRejected = false;
  try {
    await generateQrTraceabilityRecord(
      {
        batchId: 'batch_101',
        batchCode: 'HC-2026-2026',
        hiveId: 'hive_alpha',
        boxNumber: 'BOX-01',
        keeperId: 'keeper_uid_1',
      },
      db as any
    );
  } catch (err: any) {
    missingPhotoRejected = err instanceof QrValidationError && err.statusCode === 400;
  }
  assert(missingPhotoRejected, 'Missing photograph must be rejected');
  console.log('✅ PASS: Missing photograph rejected');

  // 2. Missing box number rejection
  let missingBoxRejected = false;
  try {
    await generateQrTraceabilityRecord(
      {
        batchId: 'batch_101',
        batchCode: 'HC-2026-2026',
        hiveId: 'hive_alpha',
        boxNumber: '   ',
        boxPhotoBase64: samplePhotoDataUri,
        keeperId: 'keeper_uid_1',
      },
      db as any
    );
  } catch (err: any) {
    missingBoxRejected = err instanceof QrValidationError && err.statusCode === 400;
  }
  assert(missingBoxRejected, 'Missing box number must be rejected');
  console.log('✅ PASS: Missing box number rejected');

  // 3. Valid QR generation & persistence
  const generated = await generateQrTraceabilityRecord(
    {
      batchId: 'batch_101',
      batchCode: 'HC-2026-2026',
      hiveId: 'hive_alpha',
      boxNumber: 'box-07',
      boxPhotoBase64: samplePhotoDataUri,
      keeperId: 'keeper_uid_1',
      keeperPhotoUrl: samplePhotoDataUri,
      publicBaseUrl: 'https://honeychain-production.up.railway.app',
    },
    db as any
  );

  assert.strictEqual(generated.success, true);
  assert.strictEqual(generated.boxNumber, 'BOX-07');
  assert.strictEqual(generated.batchId, 'batch_101');
  assert.strictEqual(generated.batchCode, 'HC-2026-2026');
  assert.strictEqual(generated.hiveId, 'hive_alpha');
  assert.strictEqual(generated.keeperId, 'keeper_uid_1');
  assert.strictEqual(generated.keeperName, 'Ramesh Gowda');
  assert(generated.keeperPhotoUrl && generated.keeperPhotoUrl.includes(`_keeper/photo`));
  assert.strictEqual(generated.iotMonitored, true);
  assert.strictEqual(generated.hiveTemperature, 34.2);
  assert.strictEqual(generated.lastInspectedAt, '2026-12-28T09:30:00Z');
  assert.strictEqual(generated.ownerPublicName, 'Kodagu Apiary Collective');
  assert(generated.qrGeneratedAt && !Number.isNaN(Date.parse(generated.qrGeneratedAt)));
  assert(generated.verificationUrl.startsWith('https://honeychain-production.up.railway.app/verify/HC-2026-2026?qr='));
  assert(generated.boxPhotoUrl.includes(`/api/public/qr/${generated.qrId}/photo`));
  assert.strictEqual('ownerUid' in db.store.public_batches['HC-2026-2026'], false);
  assert.strictEqual('phoneNumber' in db.store.public_qr[generated.qrId], false);
  console.log('✅ PASS: Valid QR generation, batch/box association, keeper identity & server timestamp');

  // 4. HTTP endpoints (public unauthenticated session + photo loading + invalid QR)
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as any;

  try {
    app.locals.verifyAuthToken = async () => ({ uid: 'keeper_uid_1' });
    app.locals.generateQrTraceabilityRecord = (input: any) =>
      generateQrTraceabilityRecord(input, db as any);
    app.locals.getPublicBatchVerificationData = (code: string, qrId?: string) =>
      getPublicBatchVerificationData(code, db as any, undefined, qrId);
    app.locals.getPublicQrPhoto = (qrId: string) => getPublicQrPhoto(qrId, db as any);

    // Unauthenticated QR generation rejected with 401
    const unauthGen = await requestJson(address.port, 'POST', '/api/qr/generate', {
      batchId: 'batch_101',
      boxNumber: 'BOX-08',
      boxPhotoBase64: samplePhotoDataUri,
    });
    assert.strictEqual(unauthGen.status, 401);

    // Authenticated HTTP QR generation with missing photo rejected with 400
    const badHttpGen = await requestJson(
      address.port,
      'POST',
      '/api/qr/generate',
      { batchId: 'batch_101', boxNumber: 'BOX-08' },
      { Authorization: 'Bearer fake_token' }
    );
    assert.strictEqual(badHttpGen.status, 400);

    // Public unauthenticated JSON verification (valid QR)
    const pubValid = await requestJson(
      address.port,
      'GET',
      `/api/public/batches/HC-2026-2026?qr=${encodeURIComponent(generated.qrId)}`
    );
    assert.strictEqual(pubValid.status, 200);
    assert.strictEqual(pubValid.data.verified, true);
    assert.strictEqual(pubValid.data.verificationStatus, 'VERIFIED');
    assert.strictEqual(pubValid.data.boxNumber, 'BOX-07');
    assert.strictEqual(pubValid.data.keeperName, 'Ramesh Gowda');
    assert.strictEqual(pubValid.data.ownerPublicName, 'Kodagu Apiary Collective');
    assert.strictEqual('ownerUid' in pubValid.data, false);
    console.log('✅ PASS: Public unauthenticated verification returns VERIFIED + owner/keeper/box details');

    // Invalid QR ID -> NOT VERIFIED
    const pubInvalidQr = await requestJson(
      address.port,
      'GET',
      '/api/public/batches/HC-2026-2026?qr=HCQR-FAKE-9999'
    );
    assert.strictEqual(pubInvalidQr.status, 200);
    assert.strictEqual(pubInvalidQr.data.verified, false);
    assert.strictEqual(pubInvalidQr.data.verificationStatus, 'NOT VERIFIED');
    console.log('✅ PASS: Invalid QR identifier returns NOT VERIFIED');

    // Public HTML page verification + photo tag
    const htmlRes = await fetch(
      `http://127.0.0.1:${address.port}/verify/HC-2026-2026?qr=${encodeURIComponent(generated.qrId)}`
    );
    const html = await htmlRes.text();
    assert.strictEqual(htmlRes.status, 200);
    assert(html.includes('VERIFIED'));
    assert(html.includes('Kodagu Apiary Collective'));
    assert(html.includes('Ramesh Gowda'));
    assert(html.includes('BOX-07'));
    assert(html.includes(`/api/public/qr/${generated.qrId}/photo`));
    assert(html.includes(`/api/public/qr/${generated.qrId}_keeper/photo`));
    assert(html.includes('Monitored with IoT'));
    assert(html.includes('34.2 °C'));
    assert(html.includes('Healthy brood pattern, no mites observed'));
    assert(html.includes('href="tel:+919999988888"'));
    assert(html.includes('Contact Owner'));
    assert(!html.includes('honeychain://'));
    assert(!html.includes('Transaction Hash'));
    console.log('✅ PASS: Public HTML page renders VERIFIED, owner/keeper/box info, and photo without blockchain jargon');

    // Photo endpoint loads image bytes publicly
    const photoRes = await fetch(
      `http://127.0.0.1:${address.port}/api/public/qr/${encodeURIComponent(generated.qrId)}/photo`
    );
    assert.strictEqual(photoRes.status, 200);
    assert.strictEqual(photoRes.headers.get('content-type'), 'image/jpeg');
    const photoBuf = Buffer.from(await photoRes.arrayBuffer());
    assert.deepStrictEqual(photoBuf, sampleJpegBytes);
    console.log('✅ PASS: Box photograph loads publicly via /api/public/qr/:qrId/photo');

    // Tampered provenance -> NOT VERIFIED
    db.store.public_batches['HC-2026-2026'].quantity = 999;
    db.store.public_qr[generated.qrId].quantity = 999;
    const tampered = await getPublicBatchVerificationData(
      'HC-2026-2026',
      db as any,
      undefined,
      generated.qrId
    );
    assert(tampered);
    assert.strictEqual(tampered!.verified, false);
    assert.strictEqual(tampered!.verificationStatus, 'NOT VERIFIED');
    const tamperedHtml = renderPublicVerificationHtml('HC-2026-2026', tampered);
    assert(tamperedHtml.includes('NOT VERIFIED'));
    console.log('✅ PASS: Tampered provenance record returns NOT VERIFIED');
  } finally {
    delete app.locals.verifyAuthToken;
    delete app.locals.generateQrTraceabilityRecord;
    delete app.locals.getPublicBatchVerificationData;
    delete app.locals.getPublicQrPhoto;
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  console.log('\n🎉 All QR Traceability & Public Verification Tests Passed!');
}

runTests().catch((err) => {
  console.error('❌ Test failed:', err);
  process.exit(1);
});
