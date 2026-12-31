import {
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
  deleteDoc,
  query,
  where,
  onSnapshot,
  serverTimestamp,
} from 'firebase/firestore';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { onAuthStateChanged } from 'firebase/auth';
import { db, auth } from './firebase';

const HIVES_STORAGE_KEY_PREFIX = '@honeychain_hives_';

function withTimeout(promise, ms = 2000) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error('Network timeout')), ms)),
  ]);
}

export async function getLocalHives(uid) {
  try {
    let raw = await AsyncStorage.getItem(`${HIVES_STORAGE_KEY_PREFIX}${uid}`);
    if (!raw && uid && uid !== 'beekeeper_demo') {
      // Check if demo fallback data exists and seamlessly migrate it
      const demoRaw = await AsyncStorage.getItem(`${HIVES_STORAGE_KEY_PREFIX}beekeeper_demo`);
      if (demoRaw) {
        try {
          const list = JSON.parse(demoRaw).map((h) => ({ ...h, ownerUid: uid }));
          await AsyncStorage.setItem(`${HIVES_STORAGE_KEY_PREFIX}${uid}`, JSON.stringify(list));
          return list;
        } catch (_) {}
      }
    }
    return raw ? JSON.parse(raw) : [];
  } catch (_) {
    return [];
  }
}

async function saveLocalHives(uid, hives) {
  try {
    await AsyncStorage.setItem(
      `${HIVES_STORAGE_KEY_PREFIX}${uid}`,
      JSON.stringify(hives)
    );
  } catch (_) {}
}

/**
 * Hive Service
 * Manages colony documents in `hives/{hiveId}` with local caching
 * and resilient permission fallbacks.
 */

export async function getUserHives(uid) {
  if (!uid) return [];

  const localHives = await getLocalHives(uid);
  if (!auth.currentUser || auth.currentUser.uid !== uid) {
    return localHives;
  }

  try {
    const hivesRef = collection(db, 'hives');
    const q = query(hivesRef, where('ownerUid', '==', uid));
    const snapshot = await withTimeout(getDocs(q), 2000);

    const hives = snapshot.docs.map((docSnap) => ({
      id: docSnap.id,
      ...docSnap.data(),
    }));

    // Sort descending by creation timestamp
    const sorted = hives.sort((a, b) => {
      const timeA = a.createdAt?.toMillis
        ? a.createdAt.toMillis()
        : (a.createdAt?.seconds ? a.createdAt.seconds * 1000 : new Date(a.createdAt || 0).getTime());
      const timeB = b.createdAt?.toMillis
        ? b.createdAt.toMillis()
        : (b.createdAt?.seconds ? b.createdAt.seconds * 1000 : new Date(b.createdAt || 0).getTime());
      return timeB - timeA;
    });

    await saveLocalHives(uid, sorted);
    return sorted;
  } catch (err) {
    // Cloud access failed or permissions pending — return local cache
    console.log('[HiveService] Firestore fetch notice, using local cache:', err?.message);
    if (localHives.length > 0) {
      return localHives;
    }
  }

  return localHives;
}

export async function getHiveById(hiveId, uid) {
  if (!hiveId) throw new Error('Hive ID is required.');

  // Check local cache first
  const localHives = await getLocalHives(uid);
  const foundLocal = localHives.find((h) => h.id === hiveId);

  try {
    const hiveDocRef = doc(db, 'hives', hiveId);
    const snap = await getDoc(hiveDocRef);

    if (snap.exists()) {
      const data = snap.data();
      if (data.ownerUid !== uid) {
        throw new Error('Unauthorized access to hive.');
      }
      return { id: snap.id, ...data };
    }
  } catch (err) {
    if (foundLocal) return foundLocal;
    throw err;
  }

  if (foundLocal) return foundLocal;
  throw new Error('Hive not found.');
}

export async function createHive(uid, hiveData) {
  if (!uid) throw new Error('User ID is required to create a hive.');
  if (!hiveData.name || !hiveData.name.trim()) {
    throw new Error('Hive name is required.');
  }
  if (!hiveData.location || !hiveData.location.trim()) {
    throw new Error('Hive yard/location is required.');
  }

  const normalizedDeviceId = hiveData.sensorDeviceId
    ? String(hiveData.sensorDeviceId).trim()
    : null;
  const localHives = await getLocalHives(uid);
  if (normalizedDeviceId) {
    const conflict = localHives.find(
      (h) => String(h.sensorDeviceId || h.deviceId || '').trim() === normalizedDeviceId
    );
    if (conflict) {
      throw new Error(
        `Device '${normalizedDeviceId}' is already paired with hive '${conflict.name || conflict.id}'. Unpair it first before pairing to another hive.`
      );
    }
  }

  const newId = `hive_${Date.now()}`;
  const newHive = {
    id: newId,
    ownerUid: uid,
    name: hiveData.name.trim(),
    location: hiveData.location.trim(),
    apiaryName: hiveData.apiaryName || 'Cauvery Honey Farm',
    status: hiveData.status || 'healthy',
    queenStatus: hiveData.queenStatus || 'Marked - Active',
    notes: hiveData.notes || '',
    framesCount: Number(hiveData.framesCount) || 10,
    honeySuperCount: Number(hiveData.honeySuperCount) || 1,
    sensorDeviceId: normalizedDeviceId,
    temperature: hiveData.temperature ?? null,
    humidity: hiveData.humidity ?? null,
    weight: hiveData.weight ?? null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  // 1. Save to local storage immediately
  const updatedLocal = [newHive, ...localHives];
  await saveLocalHives(uid, updatedLocal);

  // 2. Non-blocking cloud sync with fast timeout (only when authenticated)
  if (auth.currentUser && auth.currentUser.uid === uid) {
    withTimeout(
      setDoc(doc(db, 'hives', newId), {
        ...newHive,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      }),
      8000
    ).catch((err) => {
      console.log('[HiveService] Hive saved locally (cloud deferred):', err?.message);
    });
  }

  return newHive;
}

export async function updateHive(hiveId, uid, hiveData) {
  if (!hiveId || !uid) throw new Error('Hive ID and User ID are required.');

  // 1. Prevent duplicate sensorDeviceId pairing across hives
  const localHives = await getLocalHives(uid);
  if (hiveData.sensorDeviceId) {
    const normalizedDeviceId = String(hiveData.sensorDeviceId).trim();
    const conflict = localHives.find(
      (h) =>
        h.id !== hiveId &&
        String(h.sensorDeviceId || h.deviceId || '').trim() === normalizedDeviceId
    );
    if (conflict) {
      throw new Error(
        `Device '${normalizedDeviceId}' is already paired with hive '${conflict.name || conflict.id}'. Unpair it first before pairing to another hive.`
      );
    }
  }

  // 2. Update local cache immediately
  const updatedLocal = localHives.map((h) =>
    h.id === hiveId ? { ...h, ...hiveData, updatedAt: new Date().toISOString() } : h
  );
  await saveLocalHives(uid, updatedLocal);

  // 2. Non-blocking cloud sync with fast timeout
  const safeData = { ...hiveData };
  delete safeData.ownerUid;
  delete safeData.createdAt;
  delete safeData.id;
  safeData.updatedAt = serverTimestamp();

  if (auth.currentUser && auth.currentUser.uid === uid) {
    withTimeout(updateDoc(doc(db, 'hives', hiveId), safeData), 8000).catch((err) => {
      console.log('[HiveService] Hive updated locally (cloud deferred):', err?.message);
    });
  }

  return updatedLocal.find((h) => h.id === hiveId);
}

export async function deleteHive(hiveId, uid) {
  if (!hiveId || !uid) throw new Error('Hive ID and User ID are required.');

  // 1. Update local cache immediately
  const localHives = await getLocalHives(uid);
  const updatedLocal = localHives.filter((h) => h.id !== hiveId);
  await saveLocalHives(uid, updatedLocal);

  // 2. Non-blocking cloud delete with fast timeout
  if (auth.currentUser && auth.currentUser.uid === uid) {
    withTimeout(deleteDoc(doc(db, 'hives', hiveId)), 1200).catch((err) => {
      console.log('[HiveService] Hive deleted locally (cloud deferred):', err?.message);
    });
  }

  return { success: true, id: hiveId };
}

/**
 * Subscribes to live Firestore updates for all hives owned by `uid` (including ESP32 updates).
 * Waits for Firebase Auth initialization if cached user data hydrated before `auth.currentUser`.
 * Returns an unsubscribe function that cleans up both auth and Firestore listeners.
 */
export function subscribeToUserHives(uid, onUpdate, onError) {
  if (!uid) {
    return () => {};
  }

  let isDisposed = false;
  let unsubSnapshot = () => {};
  let unsubAuth = () => {};

  const attachSnapshot = () => {
    if (isDisposed) return;
    try {
      const hivesRef = collection(db, 'hives');
      const q = query(hivesRef, where('ownerUid', '==', uid));

      unsubSnapshot = onSnapshot(
        q,
        (snapshot) => {
          const hives = snapshot.docs.map((docSnap) => ({
            id: docSnap.id,
            ...docSnap.data(),
          }));
          const sorted = hives.sort((a, b) => {
            const timeA = a.createdAt?.toMillis
              ? a.createdAt.toMillis()
              : (a.createdAt?.seconds ? a.createdAt.seconds * 1000 : new Date(a.createdAt || 0).getTime());
            const timeB = b.createdAt?.toMillis
              ? b.createdAt.toMillis()
              : (b.createdAt?.seconds ? b.createdAt.seconds * 1000 : new Date(b.createdAt || 0).getTime());
            return timeB - timeA;
          });
          saveLocalHives(uid, sorted);
          if (onUpdate) onUpdate(sorted);
        },
        (err) => {
          console.log('[HiveService] Live hive listener notice:', err?.message);
          if (onError) onError(err);
        }
      );
    } catch (err) {
      console.log('[HiveService] Could not attach live hive listener:', err?.message);
    }
  };

  if (auth.currentUser && auth.currentUser.uid === uid) {
    attachSnapshot();
  } else {
    try {
      unsubAuth = onAuthStateChanged(auth, (firebaseUser) => {
        if (isDisposed) return;
        if (firebaseUser && firebaseUser.uid === uid) {
          if (typeof unsubAuth === 'function') {
            unsubAuth();
            unsubAuth = () => {};
          }
          attachSnapshot();
        }
      });
    } catch (err) {
      console.log('[HiveService] Could not attach auth listener for hives:', err?.message);
    }
  }

  return () => {
    isDisposed = true;
    if (typeof unsubAuth === 'function') unsubAuth();
    if (typeof unsubSnapshot === 'function') unsubSnapshot();
  };
}

export default {
  getUserHives,
  getHiveById,
  createHive,
  updateHive,
  deleteHive,
  subscribeToUserHives,
};
