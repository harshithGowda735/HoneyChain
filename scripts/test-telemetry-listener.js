/**
 * Standalone Unit Tests for HoneyChain Sensor Listener & Bounded Query Behaviour
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

function testSensorServiceSourceContracts() {
  const sensorServicePath = path.resolve(process.cwd(), 'src', 'services', 'sensorService.js');
  const apairyPagePath = path.resolve(process.cwd(), 'src', 'pages', 'ApiaryPage.jsx');
  const sensorSrc = fs.readFileSync(sensorServicePath, 'utf-8');
  const apiarySrc = fs.readFileSync(apairyPagePath, 'utf-8');

  // 1. Bounded historical query (limitCount = 50)
  assert(
    /subscribeToHiveReadings\(hiveId,\s*uid,\s*limitCount\s*=\s*50/.test(sensorSrc),
    'subscribeToHiveReadings should default to bounded limitCount = 50'
  );
  assert(
    /limit\(limitCount\)/.test(sensorSrc),
    'Firestore queries must enforce limit(limitCount)'
  );

  // 2. Empty snapshot clears stale local cache in both subscribeToHiveReadings and getRecentHiveReadings
  assert(
    !/if\s*\(!snapshot\.empty\)/.test(sensorSrc),
    'getRecentHiveReadings must not skip updating local cache when snapshot is empty'
  );

  // 3. ApiaryPage cleans up onSnapshot listener on unmount / hive change
  assert(
    /subscribeToHiveReadings\(selectedHive\.id,\s*user\.uid,\s*50/.test(apiarySrc),
    'ApiaryPage should pass bounded limit 50 to subscribeToHiveReadings'
  );
  assert(
    /if\s*\(typeof unsubscribe === 'function'\)\s*unsubscribe\(\)/.test(apiarySrc),
    'ApiaryPage must clean up live readings listener on unmount'
  );

  console.log('✅ testSensorServiceSourceContracts passed');
}

function testListenerLifecycleSimulation() {
  let activeUnsubscribes = 0;
  let capturedReadings = [{ id: 'stale_1', weight: 10 }];

  function mockSubscribe(hiveId, uid, limitCount, onUpdate) {
    assert.strictEqual(limitCount, 50);
    activeUnsubscribes++;
    // Simulate empty snapshot arriving
    onUpdate([]);
    return () => {
      activeUnsubscribes--;
    };
  }

  const unsub = mockSubscribe('hive_1', 'user_1', 50, (liveList) => {
    capturedReadings = liveList;
  });

  assert.deepStrictEqual(capturedReadings, [], 'Empty snapshot must clear stale readings');
  assert.strictEqual(activeUnsubscribes, 1);
  unsub();
  assert.strictEqual(activeUnsubscribes, 0, 'Unsubscribe must release listener');

  console.log('✅ testListenerLifecycleSimulation passed');
}

function testPublicQrAllowlistSanitization() {
  const batchServicePath = path.resolve(process.cwd(), 'src', 'services', 'batchService.js');
  const batchSrc = fs.readFileSync(batchServicePath, 'utf-8');

  assert(
    /getPublicVerificationUrl/.test(batchSrc) && /\/verify\/\$\{encodeURIComponent/.test(batchSrc),
    'batchService.js must generate unique /verify/<BATCH_CODE> URLs'
  );
  assert(
    !/https:\/\/honeychain\.app\/verify\//.test(batchSrc),
    'batchService.js must not hardcode unhosted honeychain.app domain'
  );
  assert(
    /return sanitizePublicBatchRecord\(snap\.data\(\)\)/.test(batchSrc),
    'getPublicBatchVerification must sanitize returned Firestore documents'
  );

  // Verify sensitive fields like ownerUid, uid, phoneNumber, email, apiKey are stripped
  const allowlistMatch = batchSrc.match(/const PUBLIC_BATCH_ALLOWLIST = \[([\s\S]*?)\];/);
  assert(allowlistMatch, 'PUBLIC_BATCH_ALLOWLIST array must exist');
  const allowlist = allowlistMatch[1]
    .split(',')
    .map((s) => s.replace(/['"\s]/g, ''))
    .filter(Boolean);

  const legacyPublicDoc = {
    batchId: 'batch_1',
    batchCode: 'HC-2026-1001',
    honeyType: 'Multifloral',
    harvestDate: '2026-12-20',
    quantity: 12.5,
    unit: 'kg',
    originApiary: 'Cauvery Farm',
    originLocation: 'Kodagu',
    verified: true,
    blockchainStatus: 'anchored',
    ownerUid: 'secret_uid_123',
    uid: 'secret_uid_123',
    phoneNumber: '+919999999999',
    email: 'private@example.com',
    privateKey: '0xdeadbeef',
    apiKey: 'secret_key',
  };

  const sanitized = {};
  for (const k of allowlist) {
    if (legacyPublicDoc[k] !== undefined) sanitized[k] = legacyPublicDoc[k];
  }

  assert.strictEqual(sanitized.batchCode, 'HC-2026-1001');
  assert.strictEqual('ownerUid' in sanitized, false);
  assert.strictEqual('uid' in sanitized, false);
  assert.strictEqual('phoneNumber' in sanitized, false);
  assert.strictEqual('email' in sanitized, false);
  assert.strictEqual('privateKey' in sanitized, false);
  assert.strictEqual('apiKey' in sanitized, false);

  console.log('✅ testPublicQrAllowlistSanitization passed');
}

function testWeightChartRealDataContracts() {
  const apiarySrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src', 'pages', 'ApiaryPage.jsx'),
    'utf-8'
  );
  const chartSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src', 'components', 'telemetry', 'HiveWeightTrendChart.jsx'),
    'utf-8'
  );

  assert(
    !/DEMO_GROWING_READINGS/.test(apiarySrc),
    'ApiaryPage.jsx must not inject hardcoded DEMO_GROWING_READINGS into the weight graph'
  );
  assert(
    /subscribeToHiveReadings/.test(apiarySrc),
    'ApiaryPage.jsx must subscribe to real-time Firestore hive readings'
  );
  assert(
    /typeof r\.weight === 'number' && !isNaN\(r\.weight\) && r\.weight >= 0/.test(chartSrc),
    'HiveWeightTrendChart.jsx must only plot calibrated non-negative kg weights on the kg axis'
  );
  assert(
    /raw ADC counts/.test(chartSrc),
    'HiveWeightTrendChart.jsx must label uncalibrated rawLoadCell readings as raw ADC counts'
  );

  console.log('✅ testWeightChartRealDataContracts passed');
}

testSensorServiceSourceContracts();
testListenerLifecycleSimulation();
testPublicQrAllowlistSanitization();
testWeightChartRealDataContracts();
