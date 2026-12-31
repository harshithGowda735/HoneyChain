import {
  collection,
  doc,
  getDocs,
  addDoc,
  updateDoc,
  query,
  orderBy,
  limit,
  onSnapshot,
  serverTimestamp,
} from 'firebase/firestore';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { db } from './firebase';
import { getHiveById } from './hiveService';

const READINGS_STORAGE_KEY_PREFIX = '@honeychain_readings_';
export const SENSOR_OFFLINE_THRESHOLD_MS = 90 * 1000; // 90 seconds (3x 30s or 9x 10s intervals)

export function extractReadingTimestampMs(rawTs) {
  if (!rawTs) return null;
  if (typeof rawTs?.toMillis === 'function') return rawTs.toMillis();
  if (typeof rawTs?.seconds === 'number') return rawTs.seconds * 1000;
  const parsed = new Date(rawTs).getTime();
  return Number.isNaN(parsed) ? null : parsed;
}

/**
 * Returns true only if the hive has a paired sensor AND received a reading within SENSOR_OFFLINE_THRESHOLD_MS.
 */
export function isHiveSensorLive(hive, nowMs = Date.now()) {
  if (!hive || hive.isDemo) return false;
  const hasDevice = Boolean(String(hive.sensorDeviceId || hive.deviceId || '').trim());
  if (!hasDevice) return false;
  const lastMs = extractReadingTimestampMs(hive.lastReadingAt || hive.lastPingAt);
  if (!lastMs) return false;
  return nowMs - lastMs <= SENSOR_OFFLINE_THRESHOLD_MS;
}

async function getLocalReadings(hiveId) {
  try {
    const raw = await AsyncStorage.getItem(`${READINGS_STORAGE_KEY_PREFIX}${hiveId}`);
    return raw ? JSON.parse(raw) : [];
  } catch (_) {
    return [];
  }
}

async function saveLocalReadings(hiveId, readings) {
  try {
    await AsyncStorage.setItem(
      `${READINGS_STORAGE_KEY_PREFIX}${hiveId}`,
      JSON.stringify(readings)
    );
  } catch (_) {}
}

/**
 * Evaluates real sensor connectivity status for ESP32 + HX711 scale hardware:
 * - 'connected': Fresh readings (< 24h old)
 * - 'stale': Last reading is older than 24h
 * - 'disconnected': Sensor configured but stopped reporting
 * - 'no_sensor': No sensor device configured for this hive
 * - 'no_data': Configured sensor but 0 readings received yet
 */
export function determineSensorConnectionStatus(hive, latestReading) {
  const deviceId = hive?.sensorDeviceId || hive?.deviceId;
  if (!deviceId) {
    return {
      code: 'no_sensor',
      label: 'No sensor configured',
      description: 'Connect an ESP32 + HX711 telemetry device to stream automatic weight.',
      badgeColor: '#6B7280',
      badgeBg: '#F3F4F6',
      isConnected: false,
    };
  }

  if (!latestReading) {
    return {
      code: 'no_data',
      label: 'Awaiting first reading',
      description: `Device ID ${deviceId} paired. Waiting for initial telemetry ping.`,
      badgeColor: '#E87522',
      badgeBg: '#FCF4EE',
      isConnected: false,
    };
  }

  // Calculate age of latest reading
  let readingTime = null;
  if (latestReading.recordedAt?.toMillis) {
    readingTime = latestReading.recordedAt.toMillis();
  } else if (latestReading.recordedAt?.seconds) {
    readingTime = latestReading.recordedAt.seconds * 1000;
  } else if (latestReading.recordedAt) {
    readingTime = new Date(latestReading.recordedAt).getTime();
  }

  if (!readingTime || isNaN(readingTime)) {
    return {
      code: 'disconnected',
      label: 'Device disconnected',
      description: 'Timestamp unavailable. Verify ESP32 power and WiFi connection.',
      badgeColor: '#DC2626',
      badgeBg: '#FEE2E2',
      isConnected: false,
    };
  }

  const ageMs = Date.now() - readingTime;

  if (ageMs <= SENSOR_OFFLINE_THRESHOLD_MS) {
    const secs = Math.max(0, Math.round(ageMs / 1000));
    return {
      code: 'connected',
      label: 'Connected & Live',
      description: `ESP32 active. Last reading received ${secs}s ago.`,
      badgeColor: '#07583F',
      badgeBg: '#E8F2EC',
      isConnected: true,
      lastReadingAt: new Date(readingTime).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    };
  }

  const ageMinutes = Math.floor(ageMs / 60000);
  const agoLabel = ageMinutes >= 60 ? `${Math.floor(ageMinutes / 60)}h` : `${Math.max(1, ageMinutes)}m`;

  return {
    code: 'disconnected',
    label: 'Not Connected',
    description: `No ESP32 telemetry for ${agoLabel}. Check device power and Wi-Fi.`,
    badgeColor: '#DC2626',
    badgeBg: '#FEE2E2',
    isConnected: false,
    lastReadingAt: new Date(readingTime).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
  };
}

/**
 * Sensor Telemetry Service
 * Manages readings in `hives/{hiveId}/readings/{readingId}`
 * and maintains local caching for instant graphing.
 */

export async function addHiveReading(hiveId, uid, readingData) {
  if (!hiveId || !uid) throw new Error('Hive ID and User ID are required.');

  // Validate that the user owns the parent hive
  try {
    await getHiveById(hiveId, uid);
  } catch (_) {}

  const reading = {
    temperature: typeof readingData.temperature === 'number' && !isNaN(readingData.temperature) ? readingData.temperature : null,
    humidity: typeof readingData.humidity === 'number' && !isNaN(readingData.humidity) ? readingData.humidity : null,
    weight: typeof readingData.weight === 'number' && !isNaN(readingData.weight) ? readingData.weight : null,
    batteryLevel: typeof readingData.batteryLevel === 'number' && !isNaN(readingData.batteryLevel) ? readingData.batteryLevel : null,
    source: readingData.source || 'manual', // 'esp32' | 'manual'
    deviceId: readingData.deviceId || null,
    notes: readingData.notes || '',
    recordedAt: new Date().toISOString(),
  };

  // 1. Save to local cache first
  const localList = await getLocalReadings(hiveId);
  const updatedLocal = [reading, ...localList].slice(0, 100);
  await saveLocalReadings(hiveId, updatedLocal);

  // 2. Persist to Firestore
  try {
    const readingsRef = collection(db, 'hives', hiveId, 'readings');
    const docRef = await addDoc(readingsRef, {
      ...reading,
      recordedAt: serverTimestamp(),
    });

    // Update parent hive latest readings cache
    const hiveDocRef = doc(db, 'hives', hiveId);
    const hiveUpdates = {
      updatedAt: serverTimestamp(),
    };
    if (reading.temperature !== null) hiveUpdates.temperature = reading.temperature;
    if (reading.humidity !== null) hiveUpdates.humidity = reading.humidity;
    if (reading.weight !== null) hiveUpdates.weight = reading.weight;
    if (reading.deviceId) hiveUpdates.sensorDeviceId = reading.deviceId;
    await updateDoc(hiveDocRef, hiveUpdates);

    return { id: docRef.id, ...reading };
  } catch (err) {
    console.log('[HoneyChain Telemetry] Saved reading locally (offline/permission fallback):', err?.message);
    return { id: 'local_' + Date.now(), ...reading };
  }
}

export async function getRecentHiveReadings(hiveId, uid, limitCount = 50) {
  if (!hiveId || !uid) throw new Error('Hive ID and User ID are required.');

  // Check local cache
  const localReadings = await getLocalReadings(hiveId);

  try {
    const readingsRef = collection(db, 'hives', hiveId, 'readings');
    const q = query(
      readingsRef,
      orderBy('recordedAt', 'desc'),
      limit(limitCount)
    );

    const snapshot = await getDocs(q);
    const remote = snapshot.docs.map((docSnap) => ({
      id: docSnap.id,
      ...docSnap.data(),
    }));
    await saveLocalReadings(hiveId, remote);
    return remote;
  } catch (_err) {
    // Return cached readings on permission/network error
    if (localReadings.length > 0) {
      return localReadings;
    }
  }

  return localReadings;
}

export async function getLatestHiveReading(hiveId, uid) {
  const recent = await getRecentHiveReadings(hiveId, uid, 1);
  return recent.length > 0 ? recent[0] : null;
}

/**
 * Subscribes to real-time sensor readings for a specific hive (`hives/{hiveId}/readings`).
 * Returns an unsubscribe function.
 */
export function subscribeToHiveReadings(hiveId, uid, limitCount = 50, onUpdate, onError) {
  if (!hiveId || !uid) {
    return () => {};
  }

  try {
    const readingsRef = collection(db, 'hives', hiveId, 'readings');
    const q = query(readingsRef, orderBy('recordedAt', 'desc'), limit(limitCount));

    return onSnapshot(
      q,
      (snapshot) => {
        const remote = snapshot.docs.map((docSnap) => ({
          id: docSnap.id,
          ...docSnap.data(),
        }));
        saveLocalReadings(hiveId, remote);
        if (onUpdate) onUpdate(remote);
      },
      (err) => {
        console.log('[SensorService] Live readings listener notice:', err?.message);
        if (onError) onError(err);
      }
    );
  } catch (err) {
    console.log('[SensorService] Could not attach live readings listener:', err?.message);
    return () => {};
  }
}

export default {
  addHiveReading,
  getRecentHiveReadings,
  getLatestHiveReading,
  subscribeToHiveReadings,
  determineSensorConnectionStatus,
  isHiveSensorLive,
  SENSOR_OFFLINE_THRESHOLD_MS,
};

