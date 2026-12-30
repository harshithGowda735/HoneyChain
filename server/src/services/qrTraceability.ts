import crypto from 'crypto';
import admin from 'firebase-admin';
import { getAdminFirestore } from './firebase';
import { computeBatchProvenanceDigest } from './provenanceHash';

export interface GenerateQrInput {
  batchId?: string;
  batchCode?: string;
  hiveId?: string;
  boxNumber?: string;
  boxPhotoBase64?: string;
  boxPhotoMimeType?: string;
  boxPhotoUrl?: string;
  keeperId: string;
  keeperName?: string;
  keeperPhotoUrl?: string;
  ownerPublicName?: string;
  ownerPublicDetails?: string;
  ownerContactPhone?: string;
  publicBaseUrl?: string;
}

export interface GenerateQrResult {
  success: boolean;
  qrId: string;
  batchId: string;
  batchCode: string;
  boxNumber: string;
  hiveId: string;
  hiveName: string;
  originApiary: string;
  originLocation: string;
  keeperId: string;
  keeperName: string;
  keeperPhotoUrl: string | null;
  ownerPublicName: string;
  ownerPublicDetails: string;
  ownerContactPhone: string | null;
  boxPhotoUrl: string;
  iotMonitored: boolean;
  hiveTemperature: number | null;
  lastInspectedAt: string | null;
  lastCleanedAt: string | null;
  lastInspectionNotes: string | null;
  qrGeneratedAt: string;
  verificationUrl: string;
  provenanceDigest: string;
}

export class QrValidationError extends Error {
  statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'QrValidationError';
    this.statusCode = statusCode;
  }
}

const MAX_PHOTO_BYTES = 2 * 1024 * 1024; // 2MB compressed JPEG/PNG/WebP

export function normalizeBoxNumber(raw: unknown): string {
  return String(raw || '').trim().toUpperCase();
}

export function validateBoxNumber(raw: unknown): string {
  const normalized = normalizeBoxNumber(raw);
  if (!normalized) {
    throw new QrValidationError('Box number is required before generating a QR code.', 400);
  }
  if (!/^[A-Z0-9_-]{1,32}$/.test(normalized)) {
    throw new QrValidationError(
      'Box number must be 1-32 characters using letters, numbers, hyphens, or underscores.',
      400
    );
  }
  return normalized;
}

export function parsePhotoBase64(
  rawInput: unknown,
  fallbackMimeType = 'image/jpeg'
): { base64: string; mimeType: string; byteLength: number } | null {
  const raw = String(rawInput || '').trim();
  if (!raw) return null;

  let mimeType = fallbackMimeType;
  let base64Payload = raw;

  const dataUriMatch = raw.match(/^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=\s]+)$/i);
  if (dataUriMatch) {
    mimeType = dataUriMatch[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : dataUriMatch[1].toLowerCase();
    base64Payload = dataUriMatch[2].replace(/\s+/g, '');
  } else {
    base64Payload = raw.replace(/\s+/g, '');
  }

  if (!/^[A-Za-z0-9+/=]+$/.test(base64Payload) || base64Payload.length < 32) {
    throw new QrValidationError('Invalid box photograph data. Please retake the photo.', 400);
  }

  const buffer = Buffer.from(base64Payload, 'base64');
  if (buffer.length === 0) {
    throw new QrValidationError('Box photograph is empty. Please retake the photo.', 400);
  }
  if (buffer.length > MAX_PHOTO_BYTES) {
    throw new QrValidationError('Box photograph exceeds 2MB limit. Please capture a smaller image.', 400);
  }

  return {
    base64: buffer.toString('base64'),
    mimeType,
    byteLength: buffer.length,
  };
}

export function buildPublicVerificationUrl(
  baseUrl: string,
  batchCode: string,
  qrId: string
): string {
  const cleanBase = String(
    baseUrl || process.env.PUBLIC_VERIFY_BASE_URL || 'https://honeychain-production.up.railway.app'
  ).replace(/\/+$/, '');
  return `${cleanBase}/verify/${encodeURIComponent(batchCode)}?qr=${encodeURIComponent(qrId)}`;
}

export async function generateQrTraceabilityRecord(
  input: GenerateQrInput,
  firestoreInstance?: admin.firestore.Firestore
): Promise<GenerateQrResult> {
  const boxNumber = validateBoxNumber(input.boxNumber);
  const parsedPhoto = parsePhotoBase64(input.boxPhotoBase64, input.boxPhotoMimeType);
  const externalPhotoUrl = String(input.boxPhotoUrl || '').trim();

  if (!parsedPhoto && !/^https:\/\/.+/i.test(externalPhotoUrl)) {
    throw new QrValidationError(
      'A photograph of the honey box is required before generating a QR code.',
      400
    );
  }

  const db = firestoreInstance || getAdminFirestore();

  // 1. Locate and verify batch ownership
  const batchIdInput = String(input.batchId || '').trim();
  const batchCodeInput = String(input.batchCode || '').trim().toUpperCase();
  if (!batchIdInput && !batchCodeInput) {
    throw new QrValidationError('Batch ID or batch code is required.', 400);
  }

  let resolvedBatchId = batchIdInput;
  let batchData: Record<string, any> | null = null;

  if (batchIdInput) {
    const snap = await db.collection('batches').doc(batchIdInput).get();
    if (snap.exists) {
      batchData = snap.data() || null;
      resolvedBatchId = snap.id;
    }
  }

  if (!batchData && batchCodeInput) {
    const qSnap = await db
      .collection('batches')
      .where('batchCode', '==', batchCodeInput)
      .where('ownerUid', '==', input.keeperId)
      .limit(1)
      .get();
    if (!qSnap.empty) {
      resolvedBatchId = qSnap.docs[0].id;
      batchData = qSnap.docs[0].data() || null;
    }
  }

  if (!batchData) {
    throw new QrValidationError('Honey batch not found for QR generation.', 404);
  }

  if (batchData.ownerUid !== input.keeperId) {
    throw new QrValidationError('Forbidden: you do not own this honey batch.', 403);
  }

  const batchCode = String(batchData.batchCode || batchCodeInput).trim().toUpperCase();
  const hiveId = String(batchData.hiveId || input.hiveId || '').trim();
  if (!hiveId) {
    throw new QrValidationError('Batch is missing an associated hive ID.', 400);
  }

  // 2. Load hive & public owner/keeper details
  let hiveData: Record<string, any> = {};
  try {
    const hiveSnap = await db.collection('hives').doc(hiveId).get();
    if (hiveSnap.exists) {
      hiveData = hiveSnap.data() || {};
    }
  } catch (_) {}

  let userData: Record<string, any> = {};
  try {
    const userSnap = await db.collection('users').doc(input.keeperId).get();
    if (userSnap.exists) {
      userData = userSnap.data() || {};
    }
  } catch (_) {}

  const hiveName = String(
    batchData.hiveName ||
      (Array.isArray(batchData.sourceHiveNames) && batchData.sourceHiveNames[0]) ||
      hiveData.name ||
      'Registered Colony'
  ).trim();
  const originApiary = String(
    batchData.originApiary || batchData.apiaryName || hiveData.apiaryName || userData.apiaryName || 'Verified Apiary'
  ).trim();
  const originLocation = String(
    batchData.originLocation ||
      hiveData.location ||
      [userData.district, userData.state].filter(Boolean).join(', ') ||
      'Verified Apiary Yard'
  ).trim();

  const keeperName = String(
    input.keeperName || userData.displayName || 'Registered Beekeeper'
  ).trim();
  const ownerPublicName = String(
    input.ownerPublicName ||
      userData.organizationName ||
      userData.displayName ||
      originApiary
  ).trim();
  const ownerPublicDetails = String(
    input.ownerPublicDetails ||
      (userData.entityType === 'organization' || userData.entityType === 'fpo_shg'
        ? `Organization • ${originApiary}`
        : `Independent Beekeeper • ${originApiary}`)
  ).trim();
  const rawContactPhone = String(input.ownerContactPhone || userData.phoneNumber || '').trim();
  const cleanedPhone = rawContactPhone.replace(/[^\d+]/g, '');
  const ownerContactPhone = cleanedPhone.replace(/\D/g, '').length >= 7 ? cleanedPhone : null;

  // 3. Generate QR ID, server timestamp, public URL, and provenance digest
  const suffix = crypto.randomBytes(4).toString('hex').toUpperCase();
  const qrId = `HCQR-${batchCode}-${boxNumber}-${suffix}`;
  const qrGeneratedAt = new Date().toISOString();
  const baseUrl = String(
    input.publicBaseUrl || process.env.PUBLIC_VERIFY_BASE_URL || 'https://honeychain-production.up.railway.app'
  ).replace(/\/+$/, '');
  const verificationUrl = buildPublicVerificationUrl(baseUrl, batchCode, qrId);

  const provenanceDigest = computeBatchProvenanceDigest({
    batchCode,
    honeyType: String(batchData.honeyType || 'Raw Honey'),
    harvestDate: String(batchData.harvestDate || ''),
    quantity: batchData.quantity ?? 0,
    unit: String(batchData.unit || 'kg'),
    hiveId,
    originApiary,
    originLocation,
  });

  // 4. Persist box photo and optional keeper photo, resolving public HTTPS URLs
  let boxPhotoUrl = externalPhotoUrl;
  if (parsedPhoto) {
    await db.collection('public_qr_photos').doc(qrId).set({
      qrId,
      batchId: resolvedBatchId,
      batchCode,
      boxNumber,
      mimeType: parsedPhoto.mimeType,
      dataBase64: parsedPhoto.base64,
      byteLength: parsedPhoto.byteLength,
      createdAt: qrGeneratedAt,
    });
    boxPhotoUrl = `${baseUrl}/api/public/qr/${encodeURIComponent(qrId)}/photo`;
  }

  let keeperPhotoUrl: string | null = null;
  const rawKeeperPhoto = String(input.keeperPhotoUrl || userData.photoUrl || '').trim();
  if (rawKeeperPhoto) {
    if (/^https:\/\/.+/i.test(rawKeeperPhoto)) {
      keeperPhotoUrl = rawKeeperPhoto;
    } else if (rawKeeperPhoto.startsWith('data:image/')) {
      try {
        const parsedKeeperPhoto = parsePhotoBase64(rawKeeperPhoto);
        if (parsedKeeperPhoto) {
          const keeperPhotoDocId = `${qrId}_keeper`;
          await db.collection('public_qr_photos').doc(keeperPhotoDocId).set({
            qrId: keeperPhotoDocId,
            batchId: resolvedBatchId,
            batchCode,
            mimeType: parsedKeeperPhoto.mimeType,
            dataBase64: parsedKeeperPhoto.base64,
            byteLength: parsedKeeperPhoto.byteLength,
            createdAt: qrGeneratedAt,
          });
          keeperPhotoUrl = `${baseUrl}/api/public/qr/${encodeURIComponent(keeperPhotoDocId)}/photo`;
        }
      } catch (_) {}
    }
  }

  const iotMonitored = Boolean(
    String(hiveData.sensorDeviceId || hiveData.deviceId || '').trim() ||
      (typeof hiveData.temperature === 'number' && Number.isFinite(hiveData.temperature))
  );
  const hiveTemperature =
    typeof hiveData.temperature === 'number' && Number.isFinite(hiveData.temperature)
      ? hiveData.temperature
      : null;
  const lastInspectedAt = hiveData.lastInspectedAt ? String(hiveData.lastInspectedAt) : null;
  const lastCleanedAt = hiveData.lastCleanedAt ? String(hiveData.lastCleanedAt) : null;
  const lastInspectionNotes = hiveData.lastMaintenanceNotes
    ? String(hiveData.lastMaintenanceNotes)
    : null;

  const boxEntry = {
    qrId,
    batchId: resolvedBatchId,
    batchCode,
    boxNumber,
    hiveId,
    hiveName,
    originApiary,
    originLocation,
    keeperId: input.keeperId,
    keeperName,
    keeperPhotoUrl,
    ownerPublicName,
    ownerPublicDetails,
    ownerContactPhone,
    boxPhotoUrl,
    iotMonitored,
    hiveTemperature,
    lastInspectedAt,
    lastCleanedAt,
    lastInspectionNotes,
    qrGeneratedAt,
    verificationUrl,
    provenanceDigest,
  };

  // 5. Persist across batches/{batchId}, public_batches/{batchCode}, and public_qr/{qrId}
  const existingBoxes = Array.isArray(batchData.boxes) ? batchData.boxes : [];
  const filteredBoxes = existingBoxes.filter((b: any) => b?.boxNumber !== boxNumber);
  const updatedBoxes = [boxEntry, ...filteredBoxes];

  await db.collection('batches').doc(resolvedBatchId).set(
    {
      boxNumber,
      boxPhotoUrl,
      qrId,
      qrGeneratedAt,
      verificationUrl,
      qrPayload: verificationUrl,
      keeperId: input.keeperId,
      keeperName,
      keeperPhotoUrl,
      ownerPublicName,
      ownerPublicDetails,
      ownerContactPhone,
      provenanceDigest,
      boxes: updatedBoxes,
      updatedAt: qrGeneratedAt,
    },
    { merge: true }
  );

  // Public records strictly exclude ownerUid and private PII
  const publicBatchPayload = {
    batchId: resolvedBatchId,
    batchCode,
    hiveId,
    hiveName,
    honeyType: String(batchData.honeyType || 'Raw Honey'),
    harvestDate: String(batchData.harvestDate || ''),
    quantity: Number(batchData.quantity ?? 0),
    unit: String(batchData.unit || 'kg'),
    originApiary,
    originLocation,
    sourceHiveNames: Array.isArray(batchData.sourceHiveNames) && batchData.sourceHiveNames.length > 0
      ? batchData.sourceHiveNames
      : [hiveName],
    status: String(batchData.status || 'Harvested'),
    verified: true,
    boxNumber,
    boxPhotoUrl,
    qrId,
    qrGeneratedAt,
    verificationUrl,
    keeperName,
    keeperPhotoUrl,
    ownerPublicName,
    ownerPublicDetails,
    ownerContactPhone,
    iotMonitored,
    hiveTemperature,
    lastInspectedAt,
    lastCleanedAt,
    lastInspectionNotes,
    provenanceDigest,
    publishedAt: qrGeneratedAt,
  };

  await db.collection('public_batches').doc(batchCode).set(publicBatchPayload, { merge: true });
  await db.collection('public_qr').doc(qrId).set({
    ...publicBatchPayload,
    publishedAt: qrGeneratedAt,
  });

  return {
    success: true,
    ...boxEntry,
  };
}

export async function getPublicQrPhoto(
  rawQrId: string,
  firestoreInstance?: admin.firestore.Firestore
): Promise<{ buffer: Buffer; mimeType: string } | null> {
  const qrId = String(rawQrId || '').trim();
  if (!qrId || !/^[A-Za-z0-9_-]{4,96}$/.test(qrId)) {
    return null;
  }

  const db = firestoreInstance || getAdminFirestore();
  const snap = await db.collection('public_qr_photos').doc(qrId).get();
  if (!snap.exists) {
    return null;
  }

  const data = snap.data() || {};
  if (!data.dataBase64 || typeof data.dataBase64 !== 'string') {
    return null;
  }

  return {
    buffer: Buffer.from(data.dataBase64, 'base64'),
    mimeType: String(data.mimeType || 'image/jpeg'),
  };
}
