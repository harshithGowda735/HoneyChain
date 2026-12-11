import crypto from 'crypto';

export interface BatchProvenanceInput {
  batchCode: string;
  honeyType: string;
  harvestDate: string;
  quantity: number | string;
  unit?: string;
  hiveId?: string;
  originApiary?: string;
  originLocation?: string;
}

export interface CanonicalBatchProvenance {
  schemaVersion: '1.0';
  batchCode: string;
  honeyType: string;
  harvestDate: string;
  quantity: string;
  unit: string;
  hiveId: string;
  originApiary: string;
  originLocation: string;
}

/**
 * Normalizes and serializes honey batch provenance fields into a deterministic
 * canonical JSON string with fixed key ordering so any field mutation changes the digest.
 */
export function canonicalizeBatchProvenance(input: BatchProvenanceInput): CanonicalBatchProvenance {
  const qtyNum = Number(input.quantity);
  const normalizedQty = Number.isFinite(qtyNum) ? qtyNum.toFixed(3) : String(input.quantity || '0.000');

  return {
    schemaVersion: '1.0',
    batchCode: String(input.batchCode || '').trim().toUpperCase(),
    honeyType: String(input.honeyType || '').trim(),
    harvestDate: String(input.harvestDate || '').trim(),
    quantity: normalizedQty,
    unit: String(input.unit || 'kg').trim().toLowerCase(),
    hiveId: String(input.hiveId || '').trim(),
    originApiary: String(input.originApiary || '').trim(),
    originLocation: String(input.originLocation || '').trim(),
  };
}

/**
 * Computes a deterministic SHA-256 digest (`0x` + 64 hex chars, EVM bytes32)
 * from the canonical provenance JSON.
 */
export function computeBatchProvenanceDigest(input: BatchProvenanceInput): string {
  const canonical = canonicalizeBatchProvenance(input);
  const serialized = JSON.stringify(canonical);
  const hex = crypto.createHash('sha256').update(serialized, 'utf8').digest('hex');
  return `0x${hex}`;
}
