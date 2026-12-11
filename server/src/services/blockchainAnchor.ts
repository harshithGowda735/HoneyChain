import { ethers } from 'ethers';
import { config } from '../config';
import { BatchProvenanceInput, computeBatchProvenanceDigest } from './provenanceHash';

const PROVENANCE_ABI = [
  'function anchorBatch(string batchCode, bytes32 contentDigest) external',
  'function verifyBatch(string batchCode, bytes32 expectedDigest) external view returns (bool exists, bool matches, bytes32 storedDigest, address anchoredBy, uint256 anchoredAt, uint8 custodyStage)',
  'function updateCustodyStage(string batchCode, uint8 newStage, string note) external',
  'function totalAnchoredBatches() external view returns (uint256)',
];

export type AnchorStatus = 'not_anchored' | 'pending' | 'anchored' | 'failed' | 'mismatch';

export type VerificationStatus =
  | 'verified'
  | 'mismatch'
  | 'anchor_not_found'
  | 'verification_unavailable';

export interface AnchorBatchResult {
  status: AnchorStatus;
  batchCode: string;
  contentDigest: string;
  txHash: string | null;
  blockNumber: number | null;
  chainId: number | null;
  networkName: string;
  contractAddress: string | null;
  anchoredAt: string | null;
  alreadyExisted?: boolean;
  error?: string;
}

export interface VerifyBatchResult {
  status: VerificationStatus;
  verified: boolean;
  batchCode: string;
  recomputedDigest: string;
  onChainDigest: string | null;
  anchoredBy: string | null;
  anchoredAt: string | null;
  custodyStage: number | null;
  chainId: number | null;
  networkName: string;
  contractAddress: string | null;
  error?: string;
}

function getProviderAndContract(requireSigner = false): {
  provider: ethers.JsonRpcProvider;
  contract: ethers.Contract;
} | null {
  if (!config.blockchainRpcUrl || !config.blockchainContractAddress) {
    return null;
  }

  const provider = new ethers.JsonRpcProvider(config.blockchainRpcUrl);
  if (requireSigner) {
    if (!config.blockchainPrivateKey) {
      return null;
    }
    const wallet = new ethers.Wallet(config.blockchainPrivateKey, provider);
    const contract = new ethers.Contract(config.blockchainContractAddress, PROVENANCE_ABI, wallet);
    return { provider, contract };
  }

  const contract = new ethers.Contract(config.blockchainContractAddress, PROVENANCE_ABI, provider);
  return { provider, contract };
}

export async function getBlockchainStatus(): Promise<{
  configured: boolean;
  reachable: boolean;
  networkName: string;
  chainId: number | null;
  contractAddress: string | null;
  totalAnchoredBatches: number | null;
  error?: string;
}> {
  if (!config.blockchainRpcUrl || !config.blockchainContractAddress) {
    return {
      configured: false,
      reachable: false,
      networkName: config.blockchainNetworkName,
      chainId: config.blockchainChainId || null,
      contractAddress: config.blockchainContractAddress || null,
      totalAnchoredBatches: null,
      error: 'Blockchain RPC URL or contract address is not configured.',
    };
  }

  try {
    const conn = getProviderAndContract(false);
    if (!conn) throw new Error('Provider unavailable');
    const [network, total] = await Promise.all([
      conn.provider.getNetwork(),
      conn.contract.totalAnchoredBatches(),
    ]);
    return {
      configured: true,
      reachable: true,
      networkName: config.blockchainNetworkName || network.name,
      chainId: Number(network.chainId),
      contractAddress: config.blockchainContractAddress,
      totalAnchoredBatches: Number(total),
    };
  } catch (err: any) {
    return {
      configured: true,
      reachable: false,
      networkName: config.blockchainNetworkName,
      chainId: config.blockchainChainId || null,
      contractAddress: config.blockchainContractAddress,
      totalAnchoredBatches: null,
      error: err?.message || 'Unable to reach blockchain RPC.',
    };
  }
}

/**
 * Anchors a honey batch's canonical SHA-256 digest on-chain.
 * Idempotent: if the exact same batchCode + digest is already anchored, returns 'anchored'
 * without submitting a duplicate transaction.
 */
export async function anchorBatchOnChain(
  input: BatchProvenanceInput
): Promise<AnchorBatchResult> {
  const batchCode = String(input.batchCode || '').trim().toUpperCase();
  const contentDigest = computeBatchProvenanceDigest(input);

  if (!batchCode) {
    return {
      status: 'failed',
      batchCode: '',
      contentDigest,
      txHash: null,
      blockNumber: null,
      chainId: config.blockchainChainId || null,
      networkName: config.blockchainNetworkName,
      contractAddress: config.blockchainContractAddress || null,
      anchoredAt: null,
      error: 'Batch code is required for anchoring.',
    };
  }

  const conn = getProviderAndContract(true);
  if (!conn) {
    return {
      status: 'not_anchored',
      batchCode,
      contentDigest,
      txHash: null,
      blockNumber: null,
      chainId: config.blockchainChainId || null,
      networkName: config.blockchainNetworkName,
      contractAddress: config.blockchainContractAddress || null,
      anchoredAt: null,
      error: 'Blockchain signer/RPC/contract not configured in server environment.',
    };
  }

  try {
    const network = await conn.provider.getNetwork();
    const chainId = Number(network.chainId);

    // Idempotency check before sending transaction
    const [exists, matches, storedDigest, , anchoredAtRaw] = await conn.contract.verifyBatch(
      batchCode,
      contentDigest
    );
    if (exists) {
      const anchoredAtIso = new Date(Number(anchoredAtRaw) * 1000).toISOString();
      if (matches) {
        return {
          status: 'anchored',
          batchCode,
          contentDigest,
          txHash: null,
          blockNumber: null,
          chainId,
          networkName: config.blockchainNetworkName,
          contractAddress: config.blockchainContractAddress,
          anchoredAt: anchoredAtIso,
          alreadyExisted: true,
        };
      }
      return {
        status: 'mismatch',
        batchCode,
        contentDigest,
        txHash: null,
        blockNumber: null,
        chainId,
        networkName: config.blockchainNetworkName,
        contractAddress: config.blockchainContractAddress,
        anchoredAt: anchoredAtIso,
        error: `Batch ${batchCode} is already anchored with a different digest (${storedDigest}).`,
      };
    }

    const tx = await conn.contract.anchorBatch(batchCode, contentDigest);
    const receipt = await tx.wait(1);

    if (!receipt || receipt.status !== 1) {
      return {
        status: 'failed',
        batchCode,
        contentDigest,
        txHash: tx.hash || null,
        blockNumber: receipt?.blockNumber || null,
        chainId,
        networkName: config.blockchainNetworkName,
        contractAddress: config.blockchainContractAddress,
        anchoredAt: null,
        error: 'Blockchain transaction reverted or failed confirmation.',
      };
    }

    return {
      status: 'anchored',
      batchCode,
      contentDigest,
      txHash: receipt.hash,
      blockNumber: Number(receipt.blockNumber),
      chainId,
      networkName: config.blockchainNetworkName,
      contractAddress: config.blockchainContractAddress,
      anchoredAt: new Date().toISOString(),
      alreadyExisted: false,
    };
  } catch (err: any) {
    return {
      status: 'failed',
      batchCode,
      contentDigest,
      txHash: null,
      blockNumber: null,
      chainId: config.blockchainChainId || null,
      networkName: config.blockchainNetworkName,
      contractAddress: config.blockchainContractAddress || null,
      anchoredAt: null,
      error: err?.shortMessage || err?.message || 'Blockchain transaction failed.',
    };
  }
}

/**
 * Recomputes canonical SHA-256 from provenance fields and compares against the on-chain digest.
 */
export async function verifyBatchOnChain(
  input: BatchProvenanceInput
): Promise<VerifyBatchResult> {
  const batchCode = String(input.batchCode || '').trim().toUpperCase();
  const recomputedDigest = computeBatchProvenanceDigest(input);

  const conn = getProviderAndContract(false);
  if (!conn) {
    return {
      status: 'verification_unavailable',
      verified: false,
      batchCode,
      recomputedDigest,
      onChainDigest: null,
      anchoredBy: null,
      anchoredAt: null,
      custodyStage: null,
      chainId: config.blockchainChainId || null,
      networkName: config.blockchainNetworkName,
      contractAddress: config.blockchainContractAddress || null,
      error: 'Blockchain RPC or contract address is not configured.',
    };
  }

  try {
    const network = await conn.provider.getNetwork();
    const chainId = Number(network.chainId);
    const [exists, matches, storedDigest, anchoredBy, anchoredAtRaw, custodyStage] =
      await conn.contract.verifyBatch(batchCode, recomputedDigest);

    if (!exists) {
      return {
        status: 'anchor_not_found',
        verified: false,
        batchCode,
        recomputedDigest,
        onChainDigest: null,
        anchoredBy: null,
        anchoredAt: null,
        custodyStage: null,
        chainId,
        networkName: config.blockchainNetworkName,
        contractAddress: config.blockchainContractAddress,
      };
    }

    return {
      status: matches ? 'verified' : 'mismatch',
      verified: Boolean(matches),
      batchCode,
      recomputedDigest,
      onChainDigest: storedDigest,
      anchoredBy,
      anchoredAt: new Date(Number(anchoredAtRaw) * 1000).toISOString(),
      custodyStage: Number(custodyStage),
      chainId,
      networkName: config.blockchainNetworkName,
      contractAddress: config.blockchainContractAddress,
    };
  } catch (err: any) {
    return {
      status: 'verification_unavailable',
      verified: false,
      batchCode,
      recomputedDigest,
      onChainDigest: null,
      anchoredBy: null,
      anchoredAt: null,
      custodyStage: null,
      chainId: config.blockchainChainId || null,
      networkName: config.blockchainNetworkName,
      contractAddress: config.blockchainContractAddress,
      error: err?.shortMessage || err?.message || 'Unable to verify batch on-chain.',
    };
  }
}
