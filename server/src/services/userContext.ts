import { config } from '../config';
import { getAdminFirestore } from './firebase';
import { BeekeeperContext, HiveSummary } from '../types';

const INSPECTION_DUE_DAYS = 14;

function withTimeout<T>(promise: Promise<T>, ms = 2500, fallback: T): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((resolve) => setTimeout(() => resolve(fallback), ms)),
  ]);
}

function computeIsInspectionDue(lastInspected?: string | null): boolean {
  if (!lastInspected) return true;
  const ts = Date.parse(lastInspected);
  if (Number.isNaN(ts)) return true;
  const ageDays = (Date.now() - ts) / (1000 * 60 * 60 * 24);
  return ageDays >= INSPECTION_DUE_DAYS;
}

function parseFirestoreRestValue(val: any): any {
  if (!val || typeof val !== 'object') return undefined;
  if ('stringValue' in val) return val.stringValue;
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('booleanValue' in val) return Boolean(val.booleanValue);
  if ('timestampValue' in val) return val.timestampValue;
  if ('nullValue' in val) return null;
  if ('arrayValue' in val) {
    return Array.isArray(val.arrayValue?.values)
      ? val.arrayValue.values.map(parseFirestoreRestValue)
      : [];
  }
  if ('mapValue' in val) {
    const out: Record<string, any> = {};
    const fields = val.mapValue?.fields || {};
    for (const [k, v] of Object.entries(fields)) {
      out[k] = parseFirestoreRestValue(v);
    }
    return out;
  }
  return undefined;
}

function parseFirestoreRestDoc(doc: any): { id: string; data: Record<string, any> } {
  const name: string = doc?.name || '';
  const id = name.split('/').pop() || '';
  const fields = doc?.fields || {};
  const data: Record<string, any> = {};
  for (const [k, v] of Object.entries(fields)) {
    data[k] = parseFirestoreRestValue(v);
  }
  return { id, data };
}

function toHiveSummary(id: string, data: Record<string, any>): HiveSummary {
  const weight =
    typeof data.weight === 'number'
      ? data.weight
      : typeof data.latestWeight === 'number'
      ? data.latestWeight
      : null;
  const temperature = typeof data.temperature === 'number' ? data.temperature : null;
  const humidity = typeof data.humidity === 'number' ? data.humidity : null;
  const battery = typeof data.battery === 'number' ? data.battery : null;
  const lastInspected = data.lastInspected
    ? data.lastInspected.toDate
      ? data.lastInspected.toDate().toISOString()
      : String(data.lastInspected)
    : null;
  const lastCleaned = data.lastCleaned
    ? data.lastCleaned.toDate
      ? data.lastCleaned.toDate().toISOString()
      : String(data.lastCleaned)
    : null;
  const updatedAt = data.updatedAt
    ? data.updatedAt.toDate
      ? data.updatedAt.toDate().toISOString()
      : String(data.updatedAt)
    : undefined;
  const latestReadingTimestamp = data.lastReadingAt
    ? data.lastReadingAt.toDate
      ? data.lastReadingAt.toDate().toISOString()
      : String(data.lastReadingAt)
    : updatedAt || null;

  return {
    id,
    name: data.name || 'Hive Box',
    status: data.status || 'healthy',
    species: data.species || undefined,
    location: data.location || undefined,
    framesCount: typeof data.framesCount === 'number' ? data.framesCount : null,
    weight,
    temperature,
    humidity,
    battery,
    sensorDeviceId: data.sensorDeviceId || null,
    sensorStatus: data.sensorDeviceId
      ? weight !== null || temperature !== null
        ? 'Connected (Live)'
        : 'Configured (No data yet)'
      : 'No sensor',
    lastInspected,
    lastCleaned,
    isInspectionDue: computeIsInspectionDue(lastInspected),
    latestReadingTimestamp,
    updatedAt,
  };
}

async function fetchViaFirestoreRest(uid: string, idToken: string): Promise<BeekeeperContext | null> {
  const baseUrl = `https://firestore.googleapis.com/v1/projects/${config.firebaseProjectId}/databases/(default)/documents`;
  const headers = {
    Authorization: `Bearer ${idToken}`,
    'Content-Type': 'application/json',
  };

  const fetchProfile = async (): Promise<Record<string, any>> => {
    const res = await fetch(`${baseUrl}/users/${encodeURIComponent(uid)}`, { headers });
    if (!res.ok) return {};
    const json = await res.json();
    return parseFirestoreRestDoc(json).data;
  };

  const runOwnerQuery = async (collectionId: string): Promise<Array<{ id: string; data: Record<string, any> }>> => {
    const res = await fetch(`${baseUrl}:runQuery`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        structuredQuery: {
          from: [{ collectionId }],
          where: {
            fieldFilter: {
              field: { fieldPath: 'ownerUid' },
              op: 'EQUAL',
              value: { stringValue: uid },
            },
          },
        },
      }),
    });
    if (!res.ok) return [];
    const rows = (await res.json()) as any[];
    if (!Array.isArray(rows)) return [];
    return rows.filter((r) => r.document).map((r) => parseFirestoreRestDoc(r.document));
  };

  const [profileData, hiveDocs, batchDocs] = await Promise.all([
    withTimeout<Record<string, any>>(fetchProfile().catch(() => ({})), 2500, {}),
    withTimeout(runOwnerQuery('hives').catch(() => []), 2500, []),
    withTimeout(runOwnerQuery('batches').catch(() => []), 2500, []),
  ]);

  const hives = hiveDocs.map((d) => toHiveSummary(d.id, d.data));
  let totalHarvestKg = 0;
  const recentBatches: BeekeeperContext['recentBatches'] = [];
  for (const b of batchDocs) {
    const qty = typeof b.data.quantity === 'number' ? b.data.quantity : 0;
    totalHarvestKg += qty;
    recentBatches.push({
      batchCode: b.data.batchCode || b.id,
      honeyType: b.data.honeyType || 'Raw Honey',
      quantity: qty,
      harvestDate: b.data.harvestDate,
    });
  }

  return {
    uid,
    displayName: profileData.displayName || profileData.name || 'Beekeeper',
    phoneNumber: profileData.phoneNumber || '',
    apiaryName: profileData.apiaryName || 'Cauvery Honey Farm',
    state: profileData.state || 'Karnataka',
    district: profileData.district || 'General',
    hivesCount: hives.length,
    hives,
    totalHarvestKg: Math.round(totalHarvestKg * 10) / 10,
    recentBatches: recentBatches.slice(0, 5),
    dataSource: 'firestore_rest',
  };
}

export async function fetchBeekeeperContext(
  uid: string,
  idToken?: string
): Promise<BeekeeperContext | null> {
  if (!uid || uid === 'anonymous_beekeeper') {
    return null;
  }

  // Prefer Firestore REST API with the user's verified ID token when no Admin Service Account is configured
  if (!config.serviceAccountPath && idToken && idToken.includes('.')) {
    try {
      const restCtx = await fetchViaFirestoreRest(uid, idToken);
      if (restCtx) return restCtx;
    } catch (err: any) {
      console.warn(`[UserContext] Firestore REST notice for ${uid}: ${err.message}`);
    }
  }

  if (!config.serviceAccountPath) {
    return null;
  }

  const db = getAdminFirestore();

  const [profileData, hivesSnap, batchesSnap] = await Promise.all([
    withTimeout<Record<string, any>>(
      db
        .collection('users')
        .doc(uid)
        .get()
        .then((snap): Record<string, any> => (snap.exists ? (snap.data() as Record<string, any>) || {} : {}))
        .catch(() => ({})),
      2000,
      {}
    ),
    withTimeout(
      db
        .collection('hives')
        .where('ownerUid', '==', uid)
        .get()
        .catch(() => null),
      2000,
      null
    ),
    withTimeout(
      db
        .collection('batches')
        .where('ownerUid', '==', uid)
        .get()
        .catch(() => null),
      2000,
      null
    ),
  ]);

  const hivesList: HiveSummary[] = [];
  if (hivesSnap && !hivesSnap.empty) {
    for (const doc of hivesSnap.docs) {
      hivesList.push(toHiveSummary(doc.id, doc.data()));
    }
  }

  const recentBatches: BeekeeperContext['recentBatches'] = [];
  let totalHarvestKg = 0;
  if (batchesSnap && !batchesSnap.empty) {
    for (const doc of batchesSnap.docs) {
      const bData = doc.data();
      const qty = typeof bData.quantity === 'number' ? bData.quantity : 0;
      totalHarvestKg += qty;
      recentBatches.push({
        batchCode: bData.batchCode || doc.id,
        honeyType: bData.honeyType || 'Raw Honey',
        quantity: qty,
        harvestDate: bData.harvestDate,
      });
    }
  }

  return {
    uid,
    displayName: profileData.displayName || profileData.name || 'Beekeeper',
    phoneNumber: profileData.phoneNumber || '',
    apiaryName: profileData.apiaryName || 'Cauvery Honey Farm',
    state: profileData.state || 'Karnataka',
    district: profileData.district || 'General',
    hivesCount: hivesList.length,
    hives: hivesList,
    totalHarvestKg: Math.round(totalHarvestKg * 10) / 10,
    recentBatches: recentBatches.slice(0, 5),
    dataSource: 'firestore_admin',
  };
}
