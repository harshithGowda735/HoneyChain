import admin from 'firebase-admin';
import { config } from '../config';
import { getAdminFirestore } from './firebase';
import { verifyBatchOnChain, VerifyBatchResult } from './blockchainAnchor';
import { computeBatchProvenanceDigest } from './provenanceHash';

export interface PublicBatchVerificationResponse {
  found: boolean;
  verified: boolean;
  verificationStatus: 'VERIFIED' | 'NOT VERIFIED';
  batchId: string | null;
  batchCode: string;
  honeyType: string;
  harvestDate: string | null;
  quantity: number | null;
  unit: string;
  originApiary: string | null;
  originLocation: string | null;
  sourceHiveNames: string[];
  hiveTemperature: number | null;
  hiveLastReadingAt: string | null;
  iotMonitored: boolean;
  lastInspectedAt: string | null;
  lastCleanedAt: string | null;
  lastInspectionNotes: string | null;
  status: string;
  boxNumber: string | null;
  boxPhotoUrl: string | null;
  qrId: string | null;
  qrGeneratedAt: string | null;
  keeperName: string | null;
  keeperPhotoUrl: string | null;
  ownerPublicName: string | null;
  ownerPublicDetails: string | null;
  ownerContactPhone: string | null;
  blockchainStatus: 'verified' | 'pending' | 'not_anchored' | 'verification_unavailable' | 'mismatch';
  txHash: string | null;
  networkName: string | null;
  chainId: number | null;
  contractAddress: string | null;
  contentDigest: string | null;
  anchoredAt: string | null;
  verifiedAt: string;
  verificationError?: string;
}

const PUBLIC_ALLOWLIST_KEYS = [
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
] as const;

export function sanitizePublicRecord(raw: Record<string, any> | null | undefined): Record<string, any> | null {
  if (!raw || typeof raw !== 'object') return null;
  const out: Record<string, any> = {};
  for (const key of PUBLIC_ALLOWLIST_KEYS) {
    if (raw[key] !== undefined) {
      out[key] = raw[key];
    }
  }
  return out;
}

function toIsoString(val: any): string | null {
  if (!val) return null;
  if (typeof val?.toDate === 'function') return val.toDate().toISOString();
  if (typeof val?.seconds === 'number') return new Date(val.seconds * 1000).toISOString();
  const parsed = new Date(val);
  return Number.isNaN(parsed.getTime()) ? String(val) : parsed.toISOString();
}

export async function getPublicBatchVerificationData(
  rawBatchCode: string,
  firestoreInstance?: admin.firestore.Firestore,
  chainVerifier: (input: any) => Promise<VerifyBatchResult> = verifyBatchOnChain,
  rawQrId?: string
): Promise<PublicBatchVerificationResponse | null> {
  const batchCode = String(rawBatchCode || '').trim().toUpperCase();
  if (!batchCode || !/^[A-Z0-9_-]{3,64}$/.test(batchCode)) {
    return null;
  }
  const requestedQrId = String(rawQrId || '').trim();

  let db: admin.firestore.Firestore;
  if (firestoreInstance) {
    db = firestoreInstance;
  } else if (config.serviceAccountJson || config.serviceAccountPath) {
    db = getAdminFirestore();
  } else {
    return null;
  }

  // 1. Read public_batches/{batchCode} (or fallback to batches where batchCode == batchCode)
  let rawBatch: Record<string, any> | null = null;
  let resolvedBatchId: string | null = null;
  const publicSnap = await db.collection('public_batches').doc(batchCode).get();
  if (publicSnap.exists) {
    rawBatch = sanitizePublicRecord(publicSnap.data());
    resolvedBatchId = rawBatch?.batchId ? String(rawBatch.batchId) : null;
  } else {
    const privateSnap = await db
      .collection('batches')
      .where('batchCode', '==', batchCode)
      .limit(1)
      .get();
    if (!privateSnap.empty) {
      resolvedBatchId = privateSnap.docs[0].id;
      rawBatch = sanitizePublicRecord(privateSnap.docs[0].data());
    }
  }

  if (!rawBatch) {
    return null;
  }

  // 1b. If a QR identifier is provided, verify it against public_qr/{qrId} or batch box records
  let matchedQrRecord: Record<string, any> | null = null;
  let qrMismatchReason: string | null = null;

  if (requestedQrId) {
    if (!/^[A-Za-z0-9_-]{4,96}$/.test(requestedQrId)) {
      qrMismatchReason = 'Invalid QR identifier format.';
    } else {
      try {
        const qrSnap = await db.collection('public_qr').doc(requestedQrId).get();
        if (qrSnap.exists) {
          const qrData = sanitizePublicRecord(qrSnap.data());
          if (qrData && String(qrData.batchCode || '').toUpperCase() === batchCode) {
            matchedQrRecord = qrData;
          } else {
            qrMismatchReason = 'QR identifier does not belong to this honey batch.';
          }
        }
      } catch (_) {}

      if (!matchedQrRecord && !qrMismatchReason) {
        const boxes = Array.isArray(rawBatch.boxes) ? rawBatch.boxes : [];
        const matchedBox = boxes.find((b: any) => String(b?.qrId || '').trim() === requestedQrId);
        if (matchedBox) {
          matchedQrRecord = sanitizePublicRecord(matchedBox);
        } else if (String(rawBatch.qrId || '').trim() === requestedQrId) {
          matchedQrRecord = rawBatch;
        } else {
          qrMismatchReason = 'QR identifier was not found for this honey batch.';
        }
      }
    }
  }

  const effectiveRecord = matchedQrRecord ? { ...rawBatch, ...matchedQrRecord } : rawBatch;

  // 2. Fetch non-PII hive telemetry summary (temperature, IoT status, inspection logs) if hiveId is present
  let hiveTemperature: number | null =
    typeof effectiveRecord.hiveTemperature === 'number' && Number.isFinite(effectiveRecord.hiveTemperature)
      ? effectiveRecord.hiveTemperature
      : null;
  let hiveLastReadingAt: string | null = null;
  let hiveNameFallback: string | null = null;
  let iotMonitored = Boolean(effectiveRecord.iotMonitored);
  let lastInspectedAt: string | null = effectiveRecord.lastInspectedAt
    ? toIsoString(effectiveRecord.lastInspectedAt)
    : null;
  let lastCleanedAt: string | null = effectiveRecord.lastCleanedAt
    ? toIsoString(effectiveRecord.lastCleanedAt)
    : null;
  let lastInspectionNotes: string | null = effectiveRecord.lastInspectionNotes
    ? String(effectiveRecord.lastInspectionNotes)
    : null;

  if (effectiveRecord.hiveId) {
    try {
      const hiveSnap = await db.collection('hives').doc(String(effectiveRecord.hiveId)).get();
      if (hiveSnap.exists) {
        const hiveData = hiveSnap.data() || {};
        if (typeof hiveData.temperature === 'number' && Number.isFinite(hiveData.temperature)) {
          hiveTemperature = hiveData.temperature;
        }
        hiveLastReadingAt = toIsoString(hiveData.lastReadingAt || hiveData.updatedAt);
        hiveNameFallback = hiveData.name || null;
        if (String(hiveData.sensorDeviceId || hiveData.deviceId || '').trim() || hiveTemperature !== null) {
          iotMonitored = true;
        }
        if (hiveData.lastInspectedAt) {
          lastInspectedAt = toIsoString(hiveData.lastInspectedAt);
        }
        if (hiveData.lastCleanedAt) {
          lastCleanedAt = toIsoString(hiveData.lastCleanedAt);
        }
        if (hiveData.lastMaintenanceNotes) {
          lastInspectionNotes = String(hiveData.lastMaintenanceNotes);
        }
      }
    } catch (_) {}
  }

  // 3. Recompute canonical provenance digest and verify consistency independently of blockchain
  const recomputedDigest = computeBatchProvenanceDigest({
    batchCode,
    honeyType: effectiveRecord.honeyType || '',
    harvestDate: effectiveRecord.harvestDate || '',
    quantity: effectiveRecord.quantity ?? 0,
    unit: effectiveRecord.unit || 'kg',
    hiveId: effectiveRecord.hiveId || '',
    originApiary: effectiveRecord.originApiary || effectiveRecord.apiaryName || '',
    originLocation: effectiveRecord.originLocation || '',
  });

  const storedDigest =
    effectiveRecord.provenanceDigest ||
    effectiveRecord.blockchainAnchor?.contentDigest ||
    null;

  const provenanceMatches = storedDigest ? storedDigest === recomputedDigest : true;
  const hasRequiredTraceabilityFields = Boolean(
    effectiveRecord.honeyType &&
      effectiveRecord.harvestDate &&
      typeof effectiveRecord.quantity === 'number' &&
      effectiveRecord.quantity > 0
  );

  // Optional on-chain check (if configured/mocked in tests), never required for database verification
  let chainResult: VerifyBatchResult = {
    status: 'verification_unavailable',
    verified: false,
    batchCode,
    recomputedDigest,
    onChainDigest: null,
    anchoredBy: null,
    anchoredAt: null,
    custodyStage: null,
    chainId: null,
    networkName: 'Registry',
    contractAddress: null,
  };
  try {
    chainResult = await chainVerifier({
      batchCode,
      honeyType: effectiveRecord.honeyType || '',
      harvestDate: effectiveRecord.harvestDate || '',
      quantity: effectiveRecord.quantity ?? 0,
      unit: effectiveRecord.unit || 'kg',
      hiveId: effectiveRecord.hiveId || '',
      originApiary: effectiveRecord.originApiary || effectiveRecord.apiaryName || '',
      originLocation: effectiveRecord.originLocation || '',
    });
  } catch (_) {}

  const storedAnchor = effectiveRecord.blockchainAnchor || {};
  const storedStatus = String(effectiveRecord.blockchainStatus || storedAnchor.status || 'not_anchored');

  let blockchainStatus: PublicBatchVerificationResponse['blockchainStatus'];
  if (chainResult.status === 'verified') {
    blockchainStatus = 'verified';
  } else if (chainResult.status === 'mismatch') {
    blockchainStatus = 'mismatch';
  } else if (chainResult.status === 'anchor_not_found') {
    blockchainStatus = storedStatus === 'pending' ? 'pending' : 'not_anchored';
  } else {
    blockchainStatus = storedStatus === 'pending' ? 'pending' : 'verification_unavailable';
  }

  let verificationError: string | undefined;
  if (qrMismatchReason) {
    verificationError = qrMismatchReason;
  } else if (!provenanceMatches || chainResult.status === 'mismatch') {
    verificationError = 'Stored provenance record does not match the batch details.';
  } else if (!hasRequiredTraceabilityFields) {
    verificationError = 'Batch provenance record is incomplete.';
  }

  const isVerified = !verificationError;

  const sourceHives = Array.isArray(effectiveRecord.sourceHiveNames) && effectiveRecord.sourceHiveNames.length > 0
    ? effectiveRecord.sourceHiveNames.map(String)
    : effectiveRecord.hiveName
    ? [String(effectiveRecord.hiveName)]
    : hiveNameFallback
    ? [String(hiveNameFallback)]
    : [];

  return {
    found: true,
    verified: isVerified,
    verificationStatus: isVerified ? 'VERIFIED' : 'NOT VERIFIED',
    batchId: resolvedBatchId || (effectiveRecord.batchId ? String(effectiveRecord.batchId) : null),
    batchCode,
    honeyType: String(effectiveRecord.honeyType || 'Raw Honey'),
    harvestDate: effectiveRecord.harvestDate ? String(effectiveRecord.harvestDate) : null,
    quantity: typeof effectiveRecord.quantity === 'number' ? effectiveRecord.quantity : null,
    unit: String(effectiveRecord.unit || 'kg'),
    originApiary: effectiveRecord.originApiary || effectiveRecord.apiaryName || null,
    originLocation: effectiveRecord.originLocation || null,
    sourceHiveNames: sourceHives,
    hiveTemperature,
    hiveLastReadingAt,
    iotMonitored,
    lastInspectedAt,
    lastCleanedAt,
    lastInspectionNotes,
    status: String(effectiveRecord.status || 'Harvested'),
    boxNumber: effectiveRecord.boxNumber ? String(effectiveRecord.boxNumber) : null,
    boxPhotoUrl: effectiveRecord.boxPhotoUrl ? String(effectiveRecord.boxPhotoUrl) : null,
    qrId: effectiveRecord.qrId ? String(effectiveRecord.qrId) : null,
    qrGeneratedAt: effectiveRecord.qrGeneratedAt ? String(effectiveRecord.qrGeneratedAt) : null,
    keeperName: effectiveRecord.keeperName ? String(effectiveRecord.keeperName) : null,
    keeperPhotoUrl: effectiveRecord.keeperPhotoUrl ? String(effectiveRecord.keeperPhotoUrl) : null,
    ownerPublicName: effectiveRecord.ownerPublicName
      ? String(effectiveRecord.ownerPublicName)
      : effectiveRecord.originApiary || effectiveRecord.apiaryName || null,
    ownerPublicDetails: effectiveRecord.ownerPublicDetails ? String(effectiveRecord.ownerPublicDetails) : null,
    ownerContactPhone: effectiveRecord.ownerContactPhone ? String(effectiveRecord.ownerContactPhone) : null,
    blockchainStatus,
    txHash: storedAnchor.txHash || null,
    networkName: chainResult.networkName || storedAnchor.networkName || null,
    chainId: chainResult.chainId ?? storedAnchor.chainId ?? null,
    contractAddress: chainResult.contractAddress || storedAnchor.contractAddress || null,
    contentDigest: storedDigest || chainResult.recomputedDigest || null,
    anchoredAt: chainResult.anchoredAt || storedAnchor.anchoredAt || null,
    verifiedAt: new Date().toISOString(),
    ...(verificationError ? { verificationError } : {}),
  };
}

function escapeHtml(input: unknown): string {
  return String(input ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderPublicVerificationHtml(
  batchCode: string,
  data: PublicBatchVerificationResponse | null
): string {
  const safeCode = escapeHtml(batchCode.toUpperCase());

  if (!data) {
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Batch Not Found — HoneyChain</title>
  <style>
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #FFF8E7; color: #493D32; display: flex; justify-content: center; padding: 24px 16px; }
    .card { max-width: 460px; width: 100%; background: #FFFEF8; border: 1.5px solid #EFE3C9; border-radius: 20px; padding: 28px 22px; text-align: center; box-shadow: 0 6px 20px rgba(73,61,50,0.08); }
    .badge { display: inline-block; background: #FEE2E2; color: #991B1B; font-weight: 700; font-size: 12px; padding: 6px 12px; border-radius: 999px; margin-bottom: 12px; }
    h1 { font-size: 22px; margin: 6px 0 8px; }
    p { color: #817565; font-size: 14px; line-height: 1.5; }
  </style>
</head>
<body>
  <div class="card">
    <div style="font-size:32px;margin-bottom:6px;">🍯</div>
    <div class="badge">BATCH NOT FOUND</div>
    <h1>HoneyChain Traceability</h1>
    <p>No verified harvest record was found for batch <strong>${safeCode}</strong>. Check the code printed on your honey jar label and try again.</p>
  </div>
</body>
</html>`;
  }

  const isVerified = Boolean(data.verified);
  const badge = isVerified
    ? {
        label: 'VERIFIED',
        bg: '#E8F2EC',
        fg: '#07583F',
        note: 'This honey batch record and its provenance information have been verified.',
      }
    : {
        label: 'NOT VERIFIED',
        bg: '#FEE2E2',
        fg: '#991B1B',
        note: data.verificationError || 'This batch record could not be verified.',
      };

  const formatShortDate = (iso: string | null) =>
    iso
      ? escapeHtml(new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }))
      : null;

  const formattedQrDate = formatShortDate(data.qrGeneratedAt);
  const formattedInspectedDate = formatShortDate(data.lastInspectedAt);
  const formattedCleanedDate = formatShortDate(data.lastCleanedAt);

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Batch ${escapeHtml(data.batchCode)} — HoneyChain</title>
  <style>
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #FFF8E7; color: #493D32; display: flex; justify-content: center; padding: 24px 16px; }
    .wrap { max-width: 480px; width: 100%; }
    .brand { display: flex; align-items: center; gap: 10px; margin-bottom: 14px; }
    .brand-title { font-size: 20px; font-weight: 800; color: #493D32; }
    .brand-sub { font-size: 12px; color: #817565; }
    .card { background: #FFFEF8; border: 1.5px solid #EFE3C9; border-radius: 20px; padding: 22px; margin-bottom: 14px; box-shadow: 0 6px 20px rgba(73,61,50,0.06); }
    .status-pill { display: inline-block; padding: 6px 14px; border-radius: 999px; font-size: 12px; font-weight: 800; letter-spacing: 0.5px; background: ${badge.bg}; color: ${badge.fg}; }
    .iot-pill { display: inline-block; padding: 4px 10px; border-radius: 999px; font-size: 11px; font-weight: 700; background: #E8F2EC; color: #07583F; }
    .batch-code { font-size: 24px; font-weight: 800; margin: 10px 0 4px; color: #493D32; }
    .note { font-size: 13px; color: #817565; line-height: 1.45; margin: 4px 0 0; }
    .photo-wrap { margin-top: 14px; border-radius: 14px; overflow: hidden; border: 1px solid #EFE3C9; background: #FAF3E3; }
    .box-photo { width: 100%; max-height: 280px; object-fit: cover; display: block; }
    .keeper-header { display: flex; align-items: center; gap: 12px; padding: 8px 0 12px; border-bottom: 1px solid #EFE3C9; margin-bottom: 4px; }
    .keeper-avatar { width: 52px; height: 52px; border-radius: 50%; object-fit: cover; border: 2px solid #F5AC19; background: #FAF3E3; flex-shrink: 0; }
    .keeper-meta-title { font-size: 15px; font-weight: 800; color: #493D32; }
    .keeper-meta-sub { font-size: 12px; color: #817565; margin-top: 2px; }
    .section-heading { font-size: 13px; font-weight: 800; color: #817565; text-transform: uppercase; letter-spacing: 0.6px; margin-bottom: 6px; }
    .row { display: flex; justify-content: space-between; gap: 12px; padding: 10px 0; border-bottom: 1px solid #EFE3C9; font-size: 14px; }
    .row:last-child { border-bottom: none; }
    .label { color: #817565; }
    .val { font-weight: 700; text-align: right; word-break: break-word; }
    .app-btn { display: block; text-align: center; background: #F5AC19; color: #493D32; font-weight: 800; text-decoration: none; padding: 14px; border-radius: 14px; margin-top: 8px; }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="brand">
      <div style="font-size:28px;">🍯</div>
      <div>
        <div class="brand-title">HoneyChain</div>
        <div class="brand-sub">Public Honey Traceability &amp; Verification</div>
      </div>
    </div>

    <div class="card">
      <span class="status-pill">${escapeHtml(badge.label)}</span>
      <div class="batch-code">${escapeHtml(data.batchCode)}</div>
      <p class="note">${escapeHtml(badge.note)}</p>
      ${
        data.boxPhotoUrl
          ? `<div class="photo-wrap"><img class="box-photo" src="${escapeHtml(data.boxPhotoUrl)}" alt="Honey Box ${escapeHtml(data.boxNumber || data.batchCode)}" onerror="this.parentElement.style.display='none'" /></div>`
          : ''
      }
    </div>

    <div class="card">
      <div class="section-heading">Owner &amp; Beekeeper</div>
      ${
        data.keeperPhotoUrl || data.keeperName
          ? `<div class="keeper-header">
              ${
                data.keeperPhotoUrl
                  ? `<img class="keeper-avatar" src="${escapeHtml(data.keeperPhotoUrl)}" alt="Beekeeper ${escapeHtml(data.keeperName || '')}" onerror="this.style.display='none'" />`
                  : ''
              }
              <div>
                <div class="keeper-meta-title">${escapeHtml(data.keeperName || data.ownerPublicName || 'Registered Beekeeper')}</div>
                <div class="keeper-meta-sub">${escapeHtml(data.ownerPublicDetails || 'Verified HoneyChain Beekeeper')}</div>
              </div>
            </div>`
          : ''
      }
      ${data.ownerPublicName ? `<div class="row"><span class="label">Honey Owner</span><span class="val">${escapeHtml(data.ownerPublicName)}</span></div>` : ''}
      ${data.keeperName ? `<div class="row"><span class="label">Verified By Keeper</span><span class="val">${escapeHtml(data.keeperName)}</span></div>` : ''}
      ${data.boxNumber ? `<div class="row"><span class="label">Box Number</span><span class="val">${escapeHtml(data.boxNumber)}</span></div>` : ''}
      ${formattedQrDate ? `<div class="row"><span class="label">QR Generated</span><span class="val">${formattedQrDate}</span></div>` : ''}
    </div>

    <div class="card">
      <div class="section-heading">IoT Monitoring &amp; Inspection Proof</div>
      <div class="row">
        <span class="label">Hive Monitoring</span>
        <span class="val">${data.iotMonitored ? '<span class="iot-pill">Monitored with IoT</span>' : 'Apiary Managed'}</span>
      </div>
      ${data.hiveTemperature !== null ? `<div class="row"><span class="label">Maintained Temperature</span><span class="val">${escapeHtml(data.hiveTemperature.toFixed(1))} °C</span></div>` : ''}
      <div class="row"><span class="label">Inspection Log</span><span class="val">${formattedInspectedDate ? `Completed (${formattedInspectedDate})` : 'Logged in Apiary'}</span></div>
      ${formattedCleanedDate ? `<div class="row"><span class="label">Hive Cleaning</span><span class="val">${formattedCleanedDate}</span></div>` : ''}
      ${data.lastInspectionNotes ? `<div class="row"><span class="label">Inspection Notes</span><span class="val">${escapeHtml(data.lastInspectionNotes)}</span></div>` : ''}
    </div>

    <div class="card">
      <div class="section-heading">Harvest &amp; Apiary Provenance</div>
      <div class="row"><span class="label">Batch ID</span><span class="val">${escapeHtml(data.batchId || data.batchCode)}</span></div>
      <div class="row"><span class="label">Floral / Honey Type</span><span class="val">${escapeHtml(data.honeyType)}</span></div>
      ${data.harvestDate ? `<div class="row"><span class="label">Harvest Date</span><span class="val">${escapeHtml(data.harvestDate)}</span></div>` : ''}
      ${data.quantity !== null ? `<div class="row"><span class="label">Batch Quantity</span><span class="val">${escapeHtml(data.quantity)} ${escapeHtml(data.unit)}</span></div>` : ''}
      ${data.sourceHiveNames.length > 0 ? `<div class="row"><span class="label">Associated Hive</span><span class="val">${escapeHtml(data.sourceHiveNames.join(', '))}</span></div>` : ''}
      ${data.originApiary ? `<div class="row"><span class="label">Origin Apiary</span><span class="val">${escapeHtml(data.originApiary)}</span></div>` : ''}
      ${data.originLocation ? `<div class="row"><span class="label">Origin Region</span><span class="val">${escapeHtml(data.originLocation)}</span></div>` : ''}
      <div class="row"><span class="label">Status</span><span class="val">${escapeHtml(data.status)}</span></div>
    </div>

    ${
      data.ownerContactPhone
        ? `<a class="app-btn" href="tel:${escapeHtml(data.ownerContactPhone)}">📞 Contact Owner</a>`
        : ''
    }
  </div>
</body>
</html>`;
}
