import admin from 'firebase-admin';
import { config } from '../config';
import { getAdminFirestore } from './firebase';
import { verifyBatchOnChain, VerifyBatchResult } from './blockchainAnchor';

export interface PublicBatchVerificationResponse {
  found: boolean;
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
  status: string;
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
  chainVerifier: (input: any) => Promise<VerifyBatchResult> = verifyBatchOnChain
): Promise<PublicBatchVerificationResponse | null> {
  const batchCode = String(rawBatchCode || '').trim().toUpperCase();
  if (!batchCode || !/^[A-Z0-9_-]{3,64}$/.test(batchCode)) {
    return null;
  }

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
  const publicSnap = await db.collection('public_batches').doc(batchCode).get();
  if (publicSnap.exists) {
    rawBatch = sanitizePublicRecord(publicSnap.data());
  } else {
    const privateSnap = await db
      .collection('batches')
      .where('batchCode', '==', batchCode)
      .limit(1)
      .get();
    if (!privateSnap.empty) {
      rawBatch = sanitizePublicRecord(privateSnap.docs[0].data());
    }
  }

  if (!rawBatch) {
    return null;
  }

  // 2. Fetch non-PII hive telemetry summary (temperature + timestamp) if hiveId is present
  let hiveTemperature: number | null = null;
  let hiveLastReadingAt: string | null = null;
  let hiveNameFallback: string | null = null;

  if (rawBatch.hiveId) {
    try {
      const hiveSnap = await db.collection('hives').doc(String(rawBatch.hiveId)).get();
      if (hiveSnap.exists) {
        const hiveData = hiveSnap.data() || {};
        if (typeof hiveData.temperature === 'number' && Number.isFinite(hiveData.temperature)) {
          hiveTemperature = hiveData.temperature;
        }
        hiveLastReadingAt = toIsoString(hiveData.lastReadingAt || hiveData.updatedAt);
        hiveNameFallback = hiveData.name || null;
      }
    } catch (_) {}
  }

  // 3. Verify against on-chain HoneyChainProvenance contract
  const chainResult = await chainVerifier({
    batchCode,
    honeyType: rawBatch.honeyType || '',
    harvestDate: rawBatch.harvestDate || '',
    quantity: rawBatch.quantity ?? 0,
    unit: rawBatch.unit || 'kg',
    hiveId: rawBatch.hiveId || '',
    originApiary: rawBatch.originApiary || rawBatch.apiaryName || '',
    originLocation: rawBatch.originLocation || '',
  });

  const storedAnchor = rawBatch.blockchainAnchor || {};
  const storedStatus = String(rawBatch.blockchainStatus || storedAnchor.status || 'not_anchored');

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

  const sourceHives = Array.isArray(rawBatch.sourceHiveNames) && rawBatch.sourceHiveNames.length > 0
    ? rawBatch.sourceHiveNames.map(String)
    : rawBatch.hiveName
    ? [String(rawBatch.hiveName)]
    : hiveNameFallback
    ? [String(hiveNameFallback)]
    : [];

  return {
    found: true,
    batchCode,
    honeyType: String(rawBatch.honeyType || 'Raw Honey'),
    harvestDate: rawBatch.harvestDate ? String(rawBatch.harvestDate) : null,
    quantity: typeof rawBatch.quantity === 'number' ? rawBatch.quantity : null,
    unit: String(rawBatch.unit || 'kg'),
    originApiary: rawBatch.originApiary || rawBatch.apiaryName || null,
    originLocation: rawBatch.originLocation || null,
    sourceHiveNames: sourceHives,
    hiveTemperature,
    hiveLastReadingAt,
    status: String(rawBatch.status || 'Harvested'),
    blockchainStatus,
    txHash: storedAnchor.txHash || null,
    networkName: chainResult.networkName || storedAnchor.networkName || null,
    chainId: chainResult.chainId ?? storedAnchor.chainId ?? null,
    contractAddress: chainResult.contractAddress || storedAnchor.contractAddress || null,
    contentDigest: chainResult.onChainDigest || chainResult.recomputedDigest || storedAnchor.contentDigest || null,
    anchoredAt: chainResult.anchoredAt || storedAnchor.anchoredAt || null,
    verifiedAt: new Date().toISOString(),
    ...(chainResult.error ? { verificationError: chainResult.error } : {}),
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

  const badgeMap: Record<PublicBatchVerificationResponse['blockchainStatus'], { label: string; bg: string; fg: string; note: string }> = {
    verified: {
      label: 'VERIFIED ON-CHAIN',
      bg: '#E8F2EC',
      fg: '#07583F',
      note: 'Provenance SHA-256 hash matches the anchored blockchain record.',
    },
    pending: {
      label: 'ANCHORING PENDING',
      bg: '#FFF1C5',
      fg: '#92400E',
      note: 'Blockchain anchoring is currently in progress.',
    },
    not_anchored: {
      label: 'NOT ANCHORED',
      bg: '#F3F4F6',
      fg: '#4B5563',
      note: 'Batch is recorded in HoneyChain registry, with no on-chain anchor yet.',
    },
    verification_unavailable: {
      label: 'VERIFICATION UNAVAILABLE',
      bg: '#FEF3C7',
      fg: '#92400E',
      note: data.verificationError || 'Blockchain verification service cannot currently be reached.',
    },
    mismatch: {
      label: 'INTEGRITY MISMATCH',
      bg: '#FEE2E2',
      fg: '#991B1B',
      note: 'Warning: Batch provenance digest does not match the anchored record.',
    },
  };

  const badge = badgeMap[data.blockchainStatus];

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
    .status-pill { display: inline-block; padding: 6px 12px; border-radius: 999px; font-size: 12px; font-weight: 800; letter-spacing: 0.4px; background: ${badge.bg}; color: ${badge.fg}; }
    .batch-code { font-size: 24px; font-weight: 800; margin: 10px 0 4px; color: #493D32; }
    .note { font-size: 13px; color: #817565; line-height: 1.45; margin: 4px 0 0; }
    .row { display: flex; justify-content: space-between; gap: 12px; padding: 10px 0; border-bottom: 1px solid #EFE3C9; font-size: 14px; }
    .row:last-child { border-bottom: none; }
    .label { color: #817565; }
    .val { font-weight: 700; text-align: right; word-break: break-word; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; }
    .app-btn { display: block; text-align: center; background: #F5AC19; color: #493D32; font-weight: 800; text-decoration: none; padding: 14px; border-radius: 14px; margin-top: 8px; }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="brand">
      <div style="font-size:28px;">🍯</div>
      <div>
        <div class="brand-title">HoneyChain</div>
        <div class="brand-sub">Public Honey Traceability &amp; Provenance</div>
      </div>
    </div>

    <div class="card">
      <span class="status-pill">${escapeHtml(badge.label)}</span>
      <div class="batch-code">${escapeHtml(data.batchCode)}</div>
      <p class="note">${escapeHtml(badge.note)}</p>
    </div>

    <div class="card">
      <div class="row"><span class="label">Floral / Honey Type</span><span class="val">${escapeHtml(data.honeyType)}</span></div>
      ${data.harvestDate ? `<div class="row"><span class="label">Harvest Date</span><span class="val">${escapeHtml(data.harvestDate)}</span></div>` : ''}
      ${data.quantity !== null ? `<div class="row"><span class="label">Batch Quantity</span><span class="val">${escapeHtml(data.quantity)} ${escapeHtml(data.unit)}</span></div>` : ''}
      ${data.sourceHiveNames.length > 0 ? `<div class="row"><span class="label">Associated Hive</span><span class="val">${escapeHtml(data.sourceHiveNames.join(', '))}</span></div>` : ''}
      ${data.originApiary ? `<div class="row"><span class="label">Origin Apiary</span><span class="val">${escapeHtml(data.originApiary)}</span></div>` : ''}
      ${data.originLocation ? `<div class="row"><span class="label">Origin Region</span><span class="val">${escapeHtml(data.originLocation)}</span></div>` : ''}
      ${data.hiveTemperature !== null ? `<div class="row"><span class="label">Recorded Hive Temp</span><span class="val">${escapeHtml(data.hiveTemperature.toFixed(1))} °C</span></div>` : ''}
    </div>

    <div class="card">
      <div class="row"><span class="label">Network</span><span class="val">${escapeHtml(data.networkName || 'Off-Chain Registry')}</span></div>
      ${data.txHash ? `<div class="row"><span class="label">Transaction Hash</span><span class="val mono">${escapeHtml(data.txHash)}</span></div>` : ''}
      ${data.contentDigest ? `<div class="row"><span class="label">Provenance Hash</span><span class="val mono">${escapeHtml(data.contentDigest)}</span></div>` : ''}
      ${data.contractAddress ? `<div class="row"><span class="label">Contract</span><span class="val mono">${escapeHtml(data.contractAddress)}</span></div>` : ''}
      ${data.anchoredAt ? `<div class="row"><span class="label">Anchored At</span><span class="val">${escapeHtml(data.anchoredAt)}</span></div>` : ''}
      <div class="row"><span class="label">Verified At</span><span class="val">${escapeHtml(data.verifiedAt)}</span></div>
    </div>

    <a class="app-btn" href="honeychain://verify/${encodeURIComponent(data.batchCode)}">Open in HoneyChain App</a>
  </div>
</body>
</html>`;
}
