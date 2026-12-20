import admin from 'firebase-admin';
import { config } from '../config';
import { getAdminFirestore } from './firebase';

export interface BatchOwnershipCheckInput {
  uid: string;
  idToken?: string;
  batchId?: string;
  batchCode: string;
  hiveId?: string;
}

export interface BatchOwnershipCheckResult {
  authorized: boolean;
  statusCode: number;
  error?: string;
  batchData?: Record<string, any>;
  hiveData?: Record<string, any>;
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

async function fetchBatchAndHiveViaRest(
  idToken: string,
  batchId: string | undefined,
  batchCode: string
): Promise<{ batch: Record<string, any> | null; hive: Record<string, any> | null }> {
  const baseUrl = `https://firestore.googleapis.com/v1/projects/${config.firebaseProjectId}/databases/(default)/documents`;
  const headers = {
    Authorization: `Bearer ${idToken}`,
    'Content-Type': 'application/json',
  };

  let batchDoc: Record<string, any> | null = null;
  if (batchId) {
    const res = await fetch(`${baseUrl}/batches/${encodeURIComponent(batchId)}`, { headers });
    if (res.ok) {
      const json = await res.json();
      batchDoc = { id: batchId, ...parseFirestoreRestDoc(json).data };
    }
  } else {
    const res = await fetch(`${baseUrl}:runQuery`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        structuredQuery: {
          from: [{ collectionId: 'batches' }],
          where: {
            fieldFilter: {
              field: { fieldPath: 'batchCode' },
              op: 'EQUAL',
              value: { stringValue: batchCode },
            },
          },
          limit: 1,
        },
      }),
    });
    if (res.ok) {
      const rows = (await res.json()) as any[];
      const docEntry = rows.find((r) => r.document)?.document;
      if (docEntry) {
        const parsed = parseFirestoreRestDoc(docEntry);
        batchDoc = { id: parsed.id, ...parsed.data };
      }
    }
  }

  if (!batchDoc || !batchDoc.hiveId) {
    return { batch: batchDoc, hive: null };
  }

  const hiveRes = await fetch(
    `${baseUrl}/hives/${encodeURIComponent(String(batchDoc.hiveId))}`,
    { headers }
  );
  let hiveDoc: Record<string, any> | null = null;
  if (hiveRes.ok) {
    const json = await hiveRes.json();
    hiveDoc = { id: String(batchDoc.hiveId), ...parseFirestoreRestDoc(json).data };
  }

  return { batch: batchDoc, hive: hiveDoc };
}

/**
 * Verifies that the authenticated user owns both the target honey batch
 * and its associated hive, and that the batch actually belongs to that hive.
 * Supports injected Firestore instance for deterministic security testing.
 */
export async function authorizeBatchAnchor(
  input: BatchOwnershipCheckInput,
  firestoreInstance?: admin.firestore.Firestore
): Promise<BatchOwnershipCheckResult> {
  const uid = String(input.uid || '').trim();
  const batchCode = String(input.batchCode || '').trim().toUpperCase();
  const batchId = input.batchId ? String(input.batchId).trim() : undefined;

  if (!uid) {
    return { authorized: false, statusCode: 401, error: 'Authenticated user ID is required.' };
  }

  let batchData: Record<string, any> | null = null;
  let hiveData: Record<string, any> | null = null;

  if (firestoreInstance || config.serviceAccountJson || config.serviceAccountPath) {
    const db = firestoreInstance || getAdminFirestore();
    if (batchId) {
      const snap = await db.collection('batches').doc(batchId).get();
      if (snap.exists) {
        batchData = { id: snap.id, ...(snap.data() || {}) };
      }
    } else {
      const qSnap = await db
        .collection('batches')
        .where('batchCode', '==', batchCode)
        .limit(1)
        .get();
      if (!qSnap.empty) {
        const docSnap = qSnap.docs[0];
        batchData = { id: docSnap.id, ...(docSnap.data() || {}) };
      }
    }

    if (batchData && batchData.hiveId) {
      const hiveSnap = await db.collection('hives').doc(String(batchData.hiveId)).get();
      if (hiveSnap.exists) {
        hiveData = { id: hiveSnap.id, ...(hiveSnap.data() || {}) };
      }
    }
  } else if (input.idToken && input.idToken.includes('.')) {
    const restResult = await fetchBatchAndHiveViaRest(input.idToken, batchId, batchCode);
    batchData = restResult.batch;
    hiveData = restResult.hive;
  } else {
    return {
      authorized: false,
      statusCode: 503,
      error: 'Server-side Firestore authorization is not configured.',
    };
  }

  if (!batchData) {
    return {
      authorized: false,
      statusCode: 404,
      error: `Honey batch '${batchId || batchCode}' not found.`,
    };
  }

  if (batchData.ownerUid !== uid) {
    return {
      authorized: false,
      statusCode: 403,
      error: 'Forbidden: authenticated user does not own this honey batch.',
    };
  }

  if (!batchData.hiveId || (input.hiveId && String(input.hiveId).trim() !== String(batchData.hiveId))) {
    return {
      authorized: false,
      statusCode: 403,
      error: 'Forbidden: batch hive association mismatch.',
    };
  }

  if (!hiveData) {
    return {
      authorized: false,
      statusCode: 404,
      error: `Associated hive '${batchData.hiveId}' not found.`,
    };
  }

  if (hiveData.ownerUid !== uid) {
    return {
      authorized: false,
      statusCode: 403,
      error: 'Forbidden: authenticated user does not own the hive associated with this batch.',
    };
  }

  return {
    authorized: true,
    statusCode: 200,
    batchData,
    hiveData,
  };
}
