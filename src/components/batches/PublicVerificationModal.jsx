import React, { useEffect, useState } from 'react';
import {
  Modal,
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
  ActivityIndicator,
  Platform,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import colors from '../../constants/colors';
import { spacing, borderRadius, typography } from '../../constants/layout';
import AppButton from '../common/AppButton';
import { getPublicBatchVerification } from '../../services/batchService';
import { verifyBatchProvenance, VERIFICATION_STATES } from '../../services/blockchainService';
import { formatDate } from '../../utils/formatDate';
import { useLanguage } from '../../context/LanguageContext';
import { HoneyJarIllustration } from '../illustrations/HoneyJarIllustration';

export function PublicVerificationModal({
  visible,
  batchCode,
  fallbackBatch = null,
  onClose,
  onScanAnother,
  onVerified,
}) {
  const { t } = useLanguage();
  const [loading, setLoading] = useState(true);
  const [verifiedBatch, setVerifiedBatch] = useState(null);
  const [chainVerification, setChainVerification] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!visible || !batchCode) {
      return;
    }

    let isMounted = true;
    const fetchVerification = async () => {
      setVerifiedBatch(null);
      setChainVerification(null);
      setLoading(true);
      setError(null);

      try {
        const publicData = await getPublicBatchVerification(batchCode);
        let resolvedBatch = null;
        if (publicData) {
          resolvedBatch = publicData;
        } else if (fallbackBatch && (fallbackBatch.batchCode === batchCode || fallbackBatch.id === batchCode)) {
          resolvedBatch = {
            batchCode: fallbackBatch.batchCode || batchCode,
            honeyType: fallbackBatch.honeyType || 'Raw Honey',
            harvestDate: fallbackBatch.harvestDate,
            quantity: fallbackBatch.quantity,
            unit: fallbackBatch.unit || 'kg',
            hiveId: fallbackBatch.hiveId || '',
            originApiary: fallbackBatch.originApiary || fallbackBatch.apiaryName || 'Registered Apiary',
            originLocation: fallbackBatch.originLocation || '',
            sourceHiveNames: fallbackBatch.sourceHiveNames || [fallbackBatch.hiveName || 'Registered Colony'],
            status: fallbackBatch.status || 'Harvested',
            verified: true,
            blockchainStatus: fallbackBatch.blockchainStatus || 'not_anchored',
            blockchainAnchor: fallbackBatch.blockchainAnchor || null,
          };
        }

        if (resolvedBatch) {
          const chainRes = await verifyBatchProvenance(resolvedBatch);
          if (isMounted) {
            setVerifiedBatch(resolvedBatch);
            setChainVerification(chainRes);
            if (onVerified && chainRes?.status !== VERIFICATION_STATES.MISMATCH) {
              onVerified(resolvedBatch.batchCode || batchCode, chainRes?.status || 'checked');
            }
          }
        } else if (isMounted) {
          setVerifiedBatch(null);
          setChainVerification(null);
        }
      } catch (err) {
        if (isMounted) {
          if (fallbackBatch) {
            setVerifiedBatch(fallbackBatch);
          } else {
            setError(err?.message || 'Unable to load certificate.');
          }
        }
      } finally {
        if (isMounted) setLoading(false);
      }
    };

    fetchVerification();
    return () => {
      isMounted = false;
    };
  }, [visible, batchCode, fallbackBatch, onVerified]);

  const [verifyingChain, setVerifyingChain] = useState(false);

  const handleVerifyIntegrity = async () => {
    if (!verifiedBatch) return;
    setVerifyingChain(true);
    try {
      const chainRes = await verifyBatchProvenance(verifiedBatch);
      setChainVerification(chainRes);
      if (onVerified && chainRes?.status !== VERIFICATION_STATES.MISMATCH) {
        onVerified(verifiedBatch.batchCode || batchCode, chainRes?.status || 'checked');
      }
    } finally {
      setVerifyingChain(false);
    }
  };

  const statusInfo = (() => {
    const chainStatus = chainVerification?.status;
    const storedStatus = verifiedBatch?.blockchainStatus || verifiedBatch?.blockchainAnchor?.status;

    if (chainStatus === VERIFICATION_STATES.VERIFIED) {
      return {
        label: 'Verified On-Chain',
        icon: 'shield-checkmark',
        bg: colors.status.healthy.bg,
        fg: colors.status.healthy.text,
      };
    }
    if (chainStatus === VERIFICATION_STATES.MISMATCH || storedStatus === 'mismatch') {
      return {
        label: 'Integrity Mismatch',
        icon: 'warning',
        bg: colors.status.critical.bg,
        fg: colors.status.critical.text,
      };
    }
    if (storedStatus === 'pending') {
      return {
        label: 'Anchoring Pending',
        icon: 'time-outline',
        bg: colors.surfaceSecondary,
        fg: colors.primaryDark,
      };
    }
    if (storedStatus === 'failed') {
      return {
        label: 'Anchoring Failed',
        icon: 'close-circle-outline',
        bg: colors.status.critical.bg,
        fg: colors.status.critical.text,
      };
    }
    if (chainStatus === VERIFICATION_STATES.ANCHOR_NOT_FOUND || storedStatus === 'not_anchored') {
      return {
        label: 'Not Anchored',
        icon: 'document-text-outline',
        bg: '#F3F4F6',
        fg: colors.textSecondary,
      };
    }
    return {
      label: 'Verification Unavailable',
      icon: 'cloud-offline-outline',
      bg: colors.surfaceSecondary,
      fg: colors.primaryDark,
    };
  })();

  const anchorMeta = verifiedBatch?.blockchainAnchor || {};
  const txHash = chainVerification?.txHash || anchorMeta.txHash || null;
  const provenanceHash =
    chainVerification?.onChainDigest ||
    chainVerification?.recomputedDigest ||
    anchorMeta.contentDigest ||
    null;
  const networkLabel =
    chainVerification?.networkName ||
    anchorMeta.networkName ||
    (chainVerification?.chainId ? `EVM Chain ${chainVerification.chainId}` : 'Not configured');
  const anchoredAt = chainVerification?.anchoredAt || anchorMeta.anchoredAt || null;

  return (
    <Modal
      visible={visible}
      animationType="slide"
      transparent={false}
      onRequestClose={onClose}
    >
      <View style={styles.screen}>
        {/* Full-screen Top Bar */}
        <View style={styles.header}>
          <TouchableOpacity onPress={onClose} style={styles.backBtn} activeOpacity={0.7}>
            <Ionicons name="arrow-back" size={22} color={colors.textPrimary} />
          </TouchableOpacity>
          <Text style={styles.headerTitle}>Harvest Certificate</Text>
          <View style={{ width: 36 }} />
        </View>

        {loading ? (
          <View style={styles.centerBox}>
            <ActivityIndicator size="large" color={colors.primary} />
            <Text style={styles.loadingText}>{t('authenticatingRegistry')}</Text>
          </View>
        ) : verifiedBatch ? (
          <ScrollView
            showsVerticalScrollIndicator={false}
            contentContainerStyle={styles.scrollBody}
          >
            {/* Clean Hero */}
            <View style={styles.hero}>
              <HoneyJarIllustration size={84} />
              <View style={[styles.statusPill, { backgroundColor: statusInfo.bg }]}>
                <Ionicons name={statusInfo.icon} size={14} color={statusInfo.fg} />
                <Text style={[styles.statusPillText, { color: statusInfo.fg }]}>
                  {statusInfo.label}
                </Text>
              </View>
              <Text style={styles.batchTitle}>{verifiedBatch.batchCode}</Text>
              <Text style={styles.honeySubtitle}>{verifiedBatch.honeyType || 'Raw Honey'}</Text>
            </View>

            {/* Clean Batch Details */}
            <View style={styles.detailsCard}>
              <View style={styles.detailRow}>
                <Text style={styles.detailLabel}>Harvest Date</Text>
                <Text style={styles.detailValue}>{formatDate(verifiedBatch.harvestDate)}</Text>
              </View>

              <View style={styles.detailRow}>
                <Text style={styles.detailLabel}>Quantity</Text>
                <Text style={styles.detailValue}>
                  {verifiedBatch.quantity} {verifiedBatch.unit || 'kg'}
                </Text>
              </View>

              {verifiedBatch.originApiary ? (
                <View style={styles.detailRow}>
                  <Text style={styles.detailLabel}>Origin Apiary</Text>
                  <Text style={styles.detailValue}>{verifiedBatch.originApiary}</Text>
                </View>
              ) : null}

              {verifiedBatch.originLocation ? (
                <View style={styles.detailRow}>
                  <Text style={styles.detailLabel}>Location</Text>
                  <Text style={styles.detailValue}>{verifiedBatch.originLocation}</Text>
                </View>
              ) : null}

              <View style={[styles.detailRow, { borderBottomWidth: 0 }]}>
                <Text style={styles.detailLabel}>Status</Text>
                <Text style={styles.detailValue}>{verifiedBatch.status || 'Harvested'}</Text>
              </View>
            </View>

            {/* Blockchain Verification Section */}
            <View style={styles.detailsCard}>
              <Text style={styles.sectionTitle}>Blockchain Verification</Text>

              <View style={styles.detailRow}>
                <Text style={styles.detailLabel}>Anchoring Status</Text>
                <Text style={[styles.detailValue, { color: statusInfo.fg }]}>
                  {statusInfo.label}
                </Text>
              </View>

              <View style={styles.detailRow}>
                <Text style={styles.detailLabel}>Provenance Hash</Text>
                <Text style={styles.detailMono} numberOfLines={1} ellipsizeMode="middle">
                  {provenanceHash || 'Unavailable'}
                </Text>
              </View>

              <View style={styles.detailRow}>
                <Text style={styles.detailLabel}>Network</Text>
                <Text style={styles.detailValue}>
                  {networkLabel}
                  {chainVerification?.chainId ? ` (${chainVerification.chainId})` : ''}
                </Text>
              </View>

              <View style={styles.detailRow}>
                <Text style={styles.detailLabel}>Transaction Hash</Text>
                <Text style={styles.detailMono} numberOfLines={1} ellipsizeMode="middle">
                  {txHash || 'Not anchored yet'}
                </Text>
              </View>

              <View style={styles.detailRow}>
                <Text style={styles.detailLabel}>Anchor Timestamp</Text>
                <Text style={styles.detailValue}>
                  {anchoredAt ? formatDate(anchoredAt) : '—'}
                </Text>
              </View>

              <View style={[styles.detailRow, { borderBottomWidth: 0 }]}>
                <Text style={styles.detailLabel}>Verification Result</Text>
                <Text style={[styles.detailValue, { color: statusInfo.fg }]}>
                  {chainVerification?.verified
                    ? 'Hash Match Confirmed'
                    : chainVerification?.error || statusInfo.label}
                </Text>
              </View>

              <AppButton
                title="Verify Integrity"
                iconName="shield-checkmark-outline"
                variant="outline"
                size="md"
                loading={verifyingChain}
                onPress={handleVerifyIntegrity}
                style={{ marginTop: spacing.sm, marginBottom: spacing.xs }}
              />
            </View>

            <View style={styles.actions}>
              {onScanAnother && (
                <AppButton
                  title="Verify Another"
                  iconName="search-outline"
                  variant="outline"
                  size="lg"
                  onPress={() => {
                    onClose();
                    onScanAnother();
                  }}
                  style={{ flex: 1 }}
                />
              )}
              <AppButton
                title={t('doneBtn')}
                variant="primary"
                size="lg"
                onPress={onClose}
                style={{ flex: 1 }}
              />
            </View>
          </ScrollView>
        ) : (
          <View style={styles.centerBox}>
            <View style={styles.errorIconCircle}>
              <Ionicons name="alert-circle-outline" size={38} color={colors.status.critical.text} />
            </View>
            <Text style={styles.errorTitle}>{t('batchUnavailableTitle')}</Text>
            <Text style={styles.errorSub}>
              {error || t('batchUnavailableDesc').replace('{code}', batchCode || '')}
            </Text>
            <View style={styles.errorActions}>
              {onScanAnother && (
                <AppButton
                  title={t('tryAnotherCode')}
                  variant="primary"
                  size="lg"
                  onPress={() => {
                    onClose();
                    onScanAnother();
                  }}
                  style={{ width: '100%' }}
                />
              )}
              <AppButton
                title={t('close')}
                variant="ghost"
                size="md"
                onPress={onClose}
              />
            </View>
          </View>
        )}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: colors.background,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: Platform.OS === 'ios' ? spacing.xxl + 8 : spacing.xl + 6,
    paddingBottom: spacing.md,
    paddingHorizontal: spacing.lg,
    backgroundColor: colors.background,
  },
  backBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitle: {
    fontSize: typography.size.lg,
    fontWeight: typography.weight.bold,
    color: colors.textPrimary,
  },
  centerBox: {
    flex: 1,
    padding: spacing.xl,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
  },
  loadingText: {
    fontSize: typography.size.sm,
    color: colors.textSecondary,
    marginTop: spacing.xs,
  },
  scrollBody: {
    flexGrow: 1,
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.xxxl,
    justifyContent: 'space-between',
  },
  hero: {
    alignItems: 'center',
    paddingVertical: spacing.lg,
    gap: spacing.xs,
  },
  statusPill: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: borderRadius.full,
    gap: 5,
    marginTop: spacing.xs,
  },
  statusPillText: {
    fontSize: typography.size.xs,
    fontWeight: typography.weight.bold,
  },
  batchTitle: {
    fontSize: typography.size.xxl,
    fontWeight: typography.weight.bold,
    color: colors.textPrimary,
    marginTop: spacing.xs,
  },
  honeySubtitle: {
    fontSize: typography.size.md,
    color: colors.textSecondary,
    fontWeight: typography.weight.medium,
  },
  detailsCard: {
    backgroundColor: colors.surface,
    borderRadius: borderRadius.xl,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    marginVertical: spacing.md,
  },
  detailRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: spacing.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.surfaceBorder,
    gap: spacing.md,
  },
  detailLabel: {
    fontSize: typography.size.sm,
    color: colors.textSecondary,
  },
  detailValue: {
    fontSize: typography.size.sm,
    fontWeight: typography.weight.bold,
    color: colors.textPrimary,
    textAlign: 'right',
    flex: 1,
  },
  detailMono: {
    fontSize: typography.size.xs,
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
    color: colors.primaryDark,
    flex: 1,
    textAlign: 'right',
  },
  sectionTitle: {
    fontSize: typography.size.sm,
    fontWeight: typography.weight.bold,
    color: colors.textPrimary,
    paddingTop: spacing.xs,
    paddingBottom: spacing.xs,
  },
  actions: {
    flexDirection: 'row',
    gap: spacing.sm,
    marginTop: spacing.lg,
  },
  errorIconCircle: {
    width: 68,
    height: 68,
    borderRadius: 34,
    backgroundColor: colors.status.critical.bg,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: spacing.xs,
  },
  errorTitle: {
    fontSize: typography.size.lg,
    fontWeight: typography.weight.bold,
    color: colors.textPrimary,
    textAlign: 'center',
  },
  errorSub: {
    fontSize: typography.size.sm,
    color: colors.textSecondary,
    textAlign: 'center',
    lineHeight: 20,
    marginBottom: spacing.md,
  },
  errorActions: {
    width: '100%',
    gap: spacing.sm,
    alignItems: 'center',
  },
});

export default PublicVerificationModal;
