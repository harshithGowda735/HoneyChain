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
  serverTimestamp,
} from 'firebase/firestore';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { db, auth } from './firebase';
import { getHiveById } from './hiveService';
import { anchorBatchProvenance, ANCHOR_STATES } from './blockchainService';

const BATCHES_STORAGE_KEY_PREFIX = '@honeychain_batches_';
const PUBLIC_REGISTRY_COLLECTION = 'public_batches';

const PUBLIC_BATCH_ALLOWLIST = [
  'batchId',
  'batchCode',
  'honeyType',
  'harvestDate',
  'quantity',
  'unit',
  'originApiary',
  'originLocation',
  'sourceHiveNames',
  'hiveName',
  'apiaryName',
  'hiveId',
  'status',
  'verified',
  'verificationStatus',
  'verificationError',
  'publishedAt',
  'verificationUrl',
  'boxNumber',
  'boxPhotoUrl',
  'qrId',
  'qrGeneratedAt',
  'keeperName',
  'keeperPhotoUrl',
  'iotMonitored',
  'hiveTemperature',
  'lastInspectedAt',
  'lastCleanedAt',
  'lastInspectionNotes',
  'ownerPublicName',
  'ownerPublicDetails',
  'ownerContactPhone',
  'provenanceDigest',
  'boxes',
  'blockchainStatus',
  'blockchainAnchor',
];

export function getPublicVerificationUrl(batchCode, qrId = '') {
  const normalized = String(batchCode || '').trim().toUpperCase();
  const configured = (process.env.EXPO_PUBLIC_PUBLIC_VERIFY_BASE_URL || '').trim();
  const isLocalDevUrl = /^https?:\/\/(localhost|127\.0\.0\.1|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/i.test(configured);
  const baseUrl = (
    configured && !isLocalDevUrl
      ? configured
      : 'https://honeychain-production.up.railway.app'
  ).replace(/\/+$/, '');
  const cleanQr = String(qrId || '').trim();
  return cleanQr
    ? `${baseUrl}/verify/${encodeURIComponent(normalized)}?qr=${encodeURIComponent(cleanQr)}`
    : `${baseUrl}/verify/${encodeURIComponent(normalized)}`;
}

export function sanitizePublicBatchRecord(record) {
  if (!record || typeof record !== 'object') return null;
  const sanitized = {};
  for (const key of PUBLIC_BATCH_ALLOWLIST) {
    if (record[key] !== undefined) {
      sanitized[key] = record[key];
    }
  }
  return sanitized;
}

function withTimeout(promise, ms = 2000) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error('Network timeout')), ms)),
  ]);
}

export async function getLocalBatches(uid) {
  try {
    let raw = await AsyncStorage.getItem(`${BATCHES_STORAGE_KEY_PREFIX}${uid}`);
    if (!raw && uid && uid !== 'beekeeper_demo') {
      const demoRaw = await AsyncStorage.getItem(`${BATCHES_STORAGE_KEY_PREFIX}beekeeper_demo`);
      if (demoRaw) {
        try {
          const list = JSON.parse(demoRaw).map((b) => ({ ...b, ownerUid: uid }));
          await AsyncStorage.setItem(`${BATCHES_STORAGE_KEY_PREFIX}${uid}`, JSON.stringify(list));
          return list;
        } catch (_) {}
      }
    }
    return raw ? JSON.parse(raw) : [];
  } catch (_) {
    return [];
  }
}

async function saveLocalBatches(uid, batches) {
  try {
    await AsyncStorage.setItem(
      `${BATCHES_STORAGE_KEY_PREFIX}${uid}`,
      JSON.stringify(batches)
    );
  } catch (_) {}
}

/**
 * Honey Batch Service
 * Manages private batches in `batches/{batchId}` with local caching
 * and publishes safe public consumer verification records to `public_batches/{batchCode}`
 */

export async function getUserBatches(uid) {
  if (!uid) return [];

  const localBatches = await getLocalBatches(uid);
  if (!auth.currentUser || auth.currentUser.uid !== uid) {
    return localBatches;
  }

  try {
    const batchesRef = collection(db, 'batches');
    const q = query(batchesRef, where('ownerUid', '==', uid));
    const snapshot = await withTimeout(getDocs(q), 2000);

    if (!snapshot.empty) {
      const remoteBatches = snapshot.docs.map((docSnap) => ({
        id: docSnap.id,
        ...docSnap.data(),
      }));
      const remoteIds = new Set(remoteBatches.map((b) => b.id));
      const localOnly = localBatches.filter((b) => b?.id && !remoteIds.has(b.id));
      const merged = [...localOnly, ...remoteBatches];

      // Sort descending by creation timestamp
      const sorted = merged.sort((a, b) => {
        const timeA = a.createdAt?.toMillis
          ? a.createdAt.toMillis()
          : (a.createdAt?.seconds ? a.createdAt.seconds * 1000 : new Date(a.createdAt || 0).getTime());
        const timeB = b.createdAt?.toMillis
          ? b.createdAt.toMillis()
          : (b.createdAt?.seconds ? b.createdAt.seconds * 1000 : new Date(b.createdAt || 0).getTime());
        return timeB - timeA;
      });

      await saveLocalBatches(uid, sorted);
      return sorted;
    }
  } catch (err) {
    console.log('[BatchService] Firestore fetch notice, using local cache:', err?.message);
    if (localBatches.length > 0) {
      return localBatches;
    }
  }

  return localBatches;
}

export async function getBatchById(batchId, uid) {
  if (!batchId) throw new Error('Batch ID is required.');

  const localBatches = await getLocalBatches(uid);
  const foundLocal = localBatches.find((b) => b.id === batchId);

  try {
    const batchDocRef = doc(db, 'batches', batchId);
    const snap = await getDoc(batchDocRef);

    if (snap.exists()) {
      const data = snap.data();
      if (data.ownerUid !== uid) {
        throw new Error('Unauthorized access to honey batch.');
      }
      return { id: snap.id, ...data };
    }
  } catch (err) {
    if (foundLocal) return foundLocal;
    throw err;
  }

  if (foundLocal) return foundLocal;
  throw new Error('Honey batch not found.');
}

/**
 * Publish approved consumer fields to public registry
 */
export async function syncPublicBatchRecord(batchId, batchData, sourceHive) {
  const batchCode = batchData.batchCode;
  const resolvedBatchId = batchId || batchData.id || '';
  if (!batchCode) return;

  const publicRecord = {
    batchId: resolvedBatchId,
    batchCode,
    hiveId: batchData.hiveId || '',
    honeyType: batchData.honeyType,
    harvestDate: batchData.harvestDate,
    quantity: batchData.quantity,
    unit: batchData.unit || 'kg',
    originApiary: sourceHive?.apiaryName || batchData.apiaryName || 'Verified Apiary Facility',
    originLocation: sourceHive?.location || batchData.originLocation || 'Verified Apiary Yard',
    sourceHiveNames: batchData.sourceHiveNames || [sourceHive?.name || 'Verified Colony'],
    status: batchData.status || 'Harvested',
    verified: true,
    publishedAt: new Date().toISOString(),
    verificationUrl: getPublicVerificationUrl(batchCode),
    blockchainStatus: batchData.blockchainStatus || ANCHOR_STATES.NOT_ANCHORED,
    blockchainAnchor: batchData.blockchainAnchor || null,
  };

  try {
    const publicDocRef = doc(db, PUBLIC_REGISTRY_COLLECTION, batchCode);
    await setDoc(publicDocRef, publicRecord, { merge: true });
  } catch (err) {
    console.log('[BatchService] Public batch registry sync deferred:', err?.message);
  }
}

export async function createBatch(uid, batchData) {
  if (!uid) throw new Error('User ID is required to create a batch.');

  const primaryHiveId = batchData.hiveId;
  if (!primaryHiveId) {
    throw new Error('Source hive ID is required.');
  }

  if (!batchData.honeyType || !batchData.honeyType.trim()) {
    throw new Error('Honey floral source/type is required.');
  }

  const qty = Number(batchData.quantity);
  if (isNaN(qty) || qty <= 0) {
    throw new Error('Quantity must be a positive number.');
  }

  let sourceHive = null;
  try {
    sourceHive = await getHiveById(primaryHiveId, uid);
  } catch (_) {
    sourceHive = { name: batchData.hiveName || 'Colony #1', apiaryName: 'Cauvery Honey Farm', location: 'Kodagu, Karnataka' };
  }

  const randomSuffix = Math.floor(1000 + Math.random() * 9000);
  const batchCode = batchData.batchCode?.trim().toUpperCase() || `HC-${new Date().getFullYear()}-${randomSuffix}`;
  const verificationUrl = getPublicVerificationUrl(batchCode);

  const newId = `batch_${Date.now()}`;
  const newBatch = {
    id: newId,
    ownerUid: uid,
    hiveId: primaryHiveId,
    sourceHiveIds: batchData.sourceHiveIds || [primaryHiveId],
    sourceHiveNames: batchData.sourceHiveNames || [sourceHive?.name || 'Verified Colony'],
    hiveName: sourceHive?.name || 'Verified Colony',
    apiaryName: sourceHive?.apiaryName || 'Cauvery Honey Farm',
    originApiary: sourceHive?.apiaryName || 'Cauvery Honey Farm',
    originLocation: sourceHive?.location || 'Kodagu, Karnataka',
    batchCode,
    honeyType: batchData.honeyType.trim(),
    harvestDate: batchData.harvestDate || new Date().toISOString().split('T')[0],
    quantity: qty,
    unit: batchData.unit || 'kg',
    status: batchData.status || 'Harvested',
    moisture: batchData.moisture || '',
    notes: batchData.notes || '',
    verificationUrl,
    qrPayload: verificationUrl,
    blockchainStatus: ANCHOR_STATES.PENDING,
    blockchainAnchor: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  // 1. Save to local storage immediately
  const localBatches = await getLocalBatches(uid);
  const updatedLocal = [newBatch, ...localBatches];
  await saveLocalBatches(uid, updatedLocal);

  // 2. Non-blocking cloud sync with fast timeout
  withTimeout(
    setDoc(doc(db, 'batches', newId), {
      ...newBatch,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    }),
    1200
  ).catch((err) => {
    console.log('[BatchService] Batch saved locally (cloud deferred):', err?.message);
  });

  syncPublicBatchRecord(newId, newBatch, sourceHive).catch(() => {});

  // 3. Asynchronous on-chain provenance anchoring (never claims anchored until confirmed)
  anchorBatchProvenance(newBatch)
    .then(async (anchorResult) => {
      const anchorStatus = anchorResult?.status || ANCHOR_STATES.FAILED;
      const anchorMeta = {
        status: anchorStatus,
        txHash: anchorResult?.txHash || null,
        blockNumber: anchorResult?.blockNumber || null,
        chainId: anchorResult?.chainId || null,
        networkName: anchorResult?.networkName || null,
        contractAddress: anchorResult?.contractAddress || null,
        contentDigest: anchorResult?.contentDigest || null,
        anchoredAt: anchorResult?.anchoredAt || null,
        error: anchorResult?.error || null,
      };
      await updateBatch(newId, uid, {
        blockchainStatus: anchorStatus,
        blockchainAnchor: anchorMeta,
      });
      await syncPublicBatchRecord(
        newId,
        { ...newBatch, blockchainStatus: anchorStatus, blockchainAnchor: anchorMeta },
        sourceHive
      );
    })
    .catch(() => {});

  return newBatch;
}

export async function updateBatch(batchId, uid, batchData) {
  if (!batchId || !uid) throw new Error('Batch ID and User ID are required.');

  const localBatches = await getLocalBatches(uid);
  const updatedLocal = localBatches.map((b) =>
    b.id === batchId ? { ...b, ...batchData, updatedAt: new Date().toISOString() } : b
  );
  await saveLocalBatches(uid, updatedLocal);

  const safeData = { ...batchData };
  delete safeData.ownerUid;
  delete safeData.createdAt;
  delete safeData.id;
  safeData.updatedAt = serverTimestamp();

  withTimeout(updateDoc(doc(db, 'batches', batchId), safeData), 1200).catch((err) => {
    console.log('[BatchService] Batch updated locally (cloud deferred):', err?.message);
  });

  return updatedLocal.find((b) => b.id === batchId);
}

export async function deleteBatch(batchId, uid) {
  if (!batchId || !uid) throw new Error('Batch ID and User ID are required.');

  const localBatches = await getLocalBatches(uid);
  const updatedLocal = localBatches.filter((b) => b.id !== batchId);
  await saveLocalBatches(uid, updatedLocal);

  withTimeout(deleteDoc(doc(db, 'batches', batchId)), 1200).catch((err) => {
    console.log('[BatchService] Batch deleted locally (cloud deferred):', err?.message);
  });

  return { success: true, id: batchId };
}

export async function generateBatchQrTraceability(uid, batch, params) {
  if (!uid || !batch) {
    throw new Error('Authenticated user and batch are required.');
  }

  const boxNumber = String(params?.boxNumber || '').trim().toUpperCase();
  if (!boxNumber) {
    throw new Error('Box number is required before generating a QR code.');
  }
  if (!params?.boxPhotoBase64 && !params?.boxPhotoUrl) {
    throw new Error('A photograph of the honey box is required before generating a QR code.');
  }

  let idToken = '';
  try {
    if (auth.currentUser) {
      idToken = await auth.currentUser.getIdToken();
    }
  } catch (_) {}

  if (!idToken) {
    throw new Error('Please sign in with an active internet connection to generate a verified QR code.');
  }

  const apiBase = (
    process.env.EXPO_PUBLIC_API_URL ||
    process.env.EXPO_PUBLIC_VOICE_BACKEND_URL ||
    'https://honeychain-production.up.railway.app'
  ).replace(/\/+$/, '');

  const res = await fetch(`${apiBase}/api/qr/generate`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({
      batchId: batch.id,
      batchCode: batch.batchCode || batch.id,
      hiveId: batch.hiveId,
      boxNumber,
      boxPhotoBase64: params.boxPhotoBase64 || '',
      boxPhotoMimeType: params.boxPhotoMimeType || 'image/jpeg',
      boxPhotoUrl: params.boxPhotoUrl || '',
      keeperName: params.keeperName || '',
      keeperPhotoUrl: params.keeperPhotoUrl || '',
      ownerPublicName: params.ownerPublicName || '',
      ownerPublicDetails: params.ownerPublicDetails || '',
      ownerContactPhone: params.ownerContactPhone || '',
    }),
  });

  const data = await res.json();
  if (!res.ok || !data?.success) {
    throw new Error(data?.error || `Failed to generate QR code (${res.status}).`);
  }

  const existingBoxes = Array.isArray(batch.boxes) ? batch.boxes : [];
  const nextBoxes = [
    data,
    ...existingBoxes.filter((b) => b?.boxNumber !== data.boxNumber),
  ];

  await updateBatch(batch.id, uid, {
    boxNumber: data.boxNumber,
    boxPhotoUrl: data.boxPhotoUrl,
    qrId: data.qrId,
    qrGeneratedAt: data.qrGeneratedAt,
    verificationUrl: data.verificationUrl,
    qrPayload: data.verificationUrl,
    keeperId: data.keeperId,
    keeperName: data.keeperName,
    ownerPublicName: data.ownerPublicName,
    ownerPublicDetails: data.ownerPublicDetails,
    provenanceDigest: data.provenanceDigest,
    boxes: nextBoxes,
  });

  return data;
}

export async function getPublicBatchVerification(batchCode, qrId = '') {
  if (!batchCode) return null;
  const normalizedCode = batchCode.trim().toUpperCase();
  const cleanQr = String(qrId || '').trim();

  // 1. Prefer live backend verification endpoint (validates QR + provenance independently)
  try {
    const apiBase = (
      process.env.EXPO_PUBLIC_API_URL ||
      'https://honeychain-production.up.railway.app'
    ).replace(/\/+$/, '');
    const querySuffix = cleanQr ? `?qr=${encodeURIComponent(cleanQr)}` : '';
    const res = await fetch(
      `${apiBase}/api/public/batches/${encodeURIComponent(normalizedCode)}${querySuffix}`
    );
    if (res.ok) {
      const apiData = await res.json();
      if (apiData && apiData.found) {
        return sanitizePublicBatchRecord(apiData);
      }
    }
  } catch (_) {}

  // 2. Fallback to Firestore public_batches when offline/unreachable (never sets verificationStatus='VERIFIED')
  try {
    const docRef = doc(db, PUBLIC_REGISTRY_COLLECTION, normalizedCode);
    const snap = await getDoc(docRef);
    if (snap.exists()) {
      return sanitizePublicBatchRecord(snap.data());
    }
  } catch (err) {
    console.log('[BatchService] Public verification fallback:', err?.message);
  }

  return null;
}

export default {
  getUserBatches,
  getBatchById,
  createBatch,
  updateBatch,
  deleteBatch,
  generateBatchQrTraceability,
  getPublicBatchVerification,
};
