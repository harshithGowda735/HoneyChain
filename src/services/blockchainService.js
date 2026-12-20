import { Platform } from 'react-native';
import { auth } from './firebase';

const DEFAULT_SERVER_URL = Platform.select({
  android: 'http://10.81.13.190:3001',
  ios: 'http://10.81.13.190:3001',
  default: 'http://localhost:3001',
});

const BACKEND_URL =
  process.env.EXPO_PUBLIC_API_URL ||
  process.env.EXPO_PUBLIC_VOICE_BACKEND_URL ||
  DEFAULT_SERVER_URL;

export const ANCHOR_STATES = {
  NOT_ANCHORED: 'not_anchored',
  PENDING: 'pending',
  ANCHORED: 'anchored',
  FAILED: 'failed',
  MISMATCH: 'mismatch',
};

export const VERIFICATION_STATES = {
  VERIFIED: 'verified',
  MISMATCH: 'mismatch',
  ANCHOR_NOT_FOUND: 'anchor_not_found',
  UNAVAILABLE: 'verification_unavailable',
};

/**
 * Produces the canonical JSON payload matching server/src/services/provenanceHash.ts.
 */
export function canonicalizeBatchProvenance(batch) {
  if (!batch) return null;
  const qtyNum = Number(batch.quantity);
  const normalizedQty = Number.isFinite(qtyNum) ? qtyNum.toFixed(3) : String(batch.quantity || '0.000');

  return {
    schemaVersion: '1.0',
    batchCode: String(batch.batchCode || '').trim().toUpperCase(),
    honeyType: String(batch.honeyType || '').trim(),
    harvestDate: String(batch.harvestDate || '').trim(),
    quantity: normalizedQty,
    unit: String(batch.unit || 'kg').trim().toLowerCase(),
    hiveId: String(batch.hiveId || '').trim(),
    originApiary: String(batch.originApiary || batch.apiaryName || '').trim(),
    originLocation: String(batch.originLocation || '').trim(),
  };
}

/**
 * Anchors a honey batch's canonical SHA-256 provenance digest on-chain via the HoneyChain backend.
 * Never reports 'anchored' unless a real transaction is confirmed.
 */
export async function anchorBatchProvenance(batch, timeoutMs = 15000) {
  const canonical = canonicalizeBatchProvenance(batch);
  if (!canonical || !canonical.batchCode) {
    return {
      status: ANCHOR_STATES.FAILED,
      error: 'Valid batch provenance data is required.',
    };
  }

  let idToken = '';
  try {
    if (auth.currentUser) {
      idToken = await auth.currentUser.getIdToken();
    }
  } catch (_) {}

  if (!idToken) {
    return {
      status: ANCHOR_STATES.NOT_ANCHORED,
      error: 'Authenticated Firebase session required to anchor on-chain.',
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(`${BACKEND_URL}/api/blockchain/anchor`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({
        ...canonical,
        batchId: batch.id || '',
      }),
      signal: controller.signal,
    });
    clearTimeout(timer);

    const data = await res.json();
    return {
      status: data.status || (res.ok ? ANCHOR_STATES.ANCHORED : ANCHOR_STATES.FAILED),
      txHash: data.txHash || null,
      blockNumber: data.blockNumber || null,
      chainId: data.chainId || null,
      networkName: data.networkName || null,
      contractAddress: data.contractAddress || null,
      contentDigest: data.contentDigest || null,
      anchoredAt: data.anchoredAt || null,
      alreadyExisted: Boolean(data.alreadyExisted),
      error: data.error || null,
    };
  } catch (err) {
    clearTimeout(timer);
    return {
      status: ANCHOR_STATES.FAILED,
      txHash: null,
      contentDigest: null,
      error: err?.message || 'Unable to reach HoneyChain blockchain anchoring service.',
    };
  }
}

/**
 * Verifies a batch's provenance by recomputing its canonical SHA-256 digest on the backend
 * and comparing against the on-chain HoneyChainProvenance smart contract.
 */
export async function verifyBatchProvenance(batch, timeoutMs = 10000) {
  const canonical = canonicalizeBatchProvenance(batch);
  if (!canonical || !canonical.batchCode) {
    return {
      status: VERIFICATION_STATES.UNAVAILABLE,
      verified: false,
      error: 'Invalid batch code.',
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(`${BACKEND_URL}/api/blockchain/verify`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        ...canonical,
        batchId: batch.id || '',
      }),
      signal: controller.signal,
    });
    clearTimeout(timer);

    if (!res.ok) {
      return {
        status: VERIFICATION_STATES.UNAVAILABLE,
        verified: false,
        error: `Verification server returned ${res.status}`,
      };
    }

    return await res.json();
  } catch (err) {
    clearTimeout(timer);
    return {
      status: VERIFICATION_STATES.UNAVAILABLE,
      verified: false,
      error: err?.message || 'Blockchain verification service unreachable.',
    };
  }
}

export function verifyBlockchainAnchor(batch) {
  if (batch?.blockchainAnchor?.status === ANCHOR_STATES.ANCHORED && batch?.blockchainAnchor?.txHash) {
    return {
      isAnchored: true,
      status: ANCHOR_STATES.ANCHORED,
      network: batch.blockchainAnchor.networkName || 'EVM Ledger',
      txHash: batch.blockchainAnchor.txHash,
      chainId: batch.blockchainAnchor.chainId || null,
      contractAddress: batch.blockchainAnchor.contractAddress || null,
      contentDigest: batch.blockchainAnchor.contentDigest || null,
      statusMessage: 'Cryptographically anchored on EVM ledger',
    };
  }

  return {
    isAnchored: false,
    status: batch?.blockchainStatus || ANCHOR_STATES.NOT_ANCHORED,
    network: 'Off-Chain Firestore Registry',
    txHash: null,
    statusMessage: 'Not yet anchored on EVM ledger',
  };
}

export default {
  ANCHOR_STATES,
  VERIFICATION_STATES,
  canonicalizeBatchProvenance,
  anchorBatchProvenance,
  verifyBatchProvenance,
  verifyBlockchainAnchor,
};
