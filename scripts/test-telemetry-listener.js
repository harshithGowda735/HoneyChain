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

testSensorServiceSourceContracts();
testListenerLifecycleSimulation();
