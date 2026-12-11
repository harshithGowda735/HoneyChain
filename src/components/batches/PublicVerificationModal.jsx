import React, { useEffect, useState } from 'react';
import {
  Modal,
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
  ActivityIndicator,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import colors from '../../constants/colors';
import { spacing, borderRadius, typography, shadows } from '../../constants/layout';
import AppButton from '../common/AppButton';
import { getPublicBatchVerification } from '../../services/batchService';
import { verifyBatchProvenance, VERIFICATION_STATES } from '../../services/blockchainService';
import { formatDate } from '../../utils/formatDate';
import { useLanguage } from '../../context/LanguageContext';
import { detectCurrentLocation } from '../../services/locationService';

export function PublicVerificationModal({ visible, batchCode, fallbackBatch = null, onClose, onScanAnother }) {
  const { t } = useLanguage();
  const [loading, setLoading] = useState(true);
  const [verifiedBatch, setVerifiedBatch] = useState(null);
  const [chainVerification, setChainVerification] = useState(null);
  const [error, setError] = useState(null);
  const [customerLocation, setCustomerLocation] = useState(null);
  const [detectingLocation, setDetectingLocation] = useState(false);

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
      setDetectingLocation(true);

      // Detect customer location in parallel
      detectCurrentLocation(true).then((loc) => {
        if (isMounted && loc) {
          setCustomerLocation(loc.formatted || `${loc.district ? `${loc.district}, ` : ''}${loc.state}`);
          setDetectingLocation(false);
        }
      }).catch(() => {
        if (isMounted) setDetectingLocation(false);
      });

      try {
        const publicData = await getPublicBatchVerification(batchCode);
        let resolvedBatch = null;
        if (publicData) {
          resolvedBatch = publicData;
        } else if (fallbackBatch && (fallbackBatch.batchCode === batchCode || fallbackBatch.id === batchCode)) {
          resolvedBatch = {
            batchCode: fallbackBatch.batchCode || batchCode,
            honeyType: fallbackBatch.honeyType || 'Verified Pure Honey',
            harvestDate: fallbackBatch.harvestDate,
            quantity: fallbackBatch.quantity,
            unit: fallbackBatch.unit || 'kg',
            hiveId: fallbackBatch.hiveId || '',
            originApiary: fallbackBatch.apiaryName || 'Verified Apiary Facility',
            originLocation: fallbackBatch.originLocation || 'Verified Apiary Yard',
            sourceHives: fallbackBatch.sourceHiveNames || [fallbackBatch.hiveName || 'Verified Colony'],
            status: fallbackBatch.status || 'Harvested',
            verified: true,
            verificationUrl: fallbackBatch.verificationUrl || `https://honeychain.app/verify/${batchCode}`,
            blockchainStatus: fallbackBatch.blockchainStatus || 'not_anchored',
          };
        }

        if (resolvedBatch) {
          const chainRes = await verifyBatchProvenance(resolvedBatch);
          if (isMounted) {
            setVerifiedBatch(resolvedBatch);
            setChainVerification(chainRes);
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
            setError(err?.message || 'Failed to connect to verification registry.');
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
  }, [visible, batchCode]);

  return (
    <Modal
      visible={visible}
      animationType="slide"
      transparent={true}
      onRequestClose={onClose}
    >
      <View style={styles.modalOverlay}>
        <View style={styles.modalContent}>
          {/* Header */}
          <View style={styles.header}>
            <View>
              <Text style={styles.headerTitle}>{t('publicVerifyTitle')}</Text>
              <Text style={styles.headerSub}>{t('publicVerifySub')}</Text>
            </View>
            <TouchableOpacity onPress={onClose} style={styles.closeBtn}>
              <Ionicons name="close" size={22} color={colors.textPrimary} />
            </TouchableOpacity>
          </View>

          {loading ? (
            <View style={styles.loadingBox}>
              <ActivityIndicator size="large" color={colors.primary} />
              <Text style={styles.loadingText}>{t('authenticatingRegistry')}</Text>
            </View>
          ) : verifiedBatch ? (
            <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.scrollBody}>
              {/* Authenticated Shield Banner */}
              <View style={styles.verifiedBanner}>
                <View style={styles.shieldCircle}>
                  <Ionicons
                    name={
                      chainVerification?.status === VERIFICATION_STATES.MISMATCH
                        ? 'warning'
                        : chainVerification?.status === VERIFICATION_STATES.VERIFIED
                        ? 'shield-checkmark'
                        : 'document-text-outline'
                    }
                    size={30}
                    color={
                      chainVerification?.status === VERIFICATION_STATES.MISMATCH
                        ? colors.status.critical.text
                        : colors.primary
                    }
                  />
                </View>
                <Text style={styles.verifiedTitle}>
                  {chainVerification?.status === VERIFICATION_STATES.VERIFIED
                    ? 'On-Chain Provenance Verified'
                    : chainVerification?.status === VERIFICATION_STATES.MISMATCH
                    ? 'Integrity Mismatch Detected'
                    : chainVerification?.status === VERIFICATION_STATES.ANCHOR_NOT_FOUND
                    ? 'Off-Chain Record (Unanchored)'
                    : 'Registry Record Loaded'}
                </Text>
                <Text style={styles.verifiedSub}>
                  {chainVerification?.status === VERIFICATION_STATES.VERIFIED
                    ? 'Recomputed SHA-256 digest matches the immutable smart contract anchor.'
                    : chainVerification?.status === VERIFICATION_STATES.MISMATCH
                    ? 'WARNING: Stored metadata does not match the on-chain SHA-256 provenance digest.'
                    : chainVerification?.status === VERIFICATION_STATES.ANCHOR_NOT_FOUND
                    ? 'Record exists in Firestore registry, but no on-chain anchor was found.'
                    : 'Blockchain RPC unavailable; showing unverified off-chain registry fields.'}
                </Text>
              </View>

              {/* Public Details Grid (Safe fields only) */}
              <View style={styles.card}>
                <View style={styles.cardRow}>
                  <Text style={styles.label}>{t('batchCodeLabel')}</Text>
                  <Text style={styles.valueHighlight}>{verifiedBatch.batchCode}</Text>
                </View>

                <View style={styles.cardRow}>
                  <Text style={styles.label}>{t('floralSourceLabel')}</Text>
                  <Text style={styles.value}>{verifiedBatch.honeyType}</Text>
                </View>

                <View style={styles.cardRow}>
                  <Text style={styles.label}>{t('harvestDateLabel')}</Text>
                  <Text style={styles.value}>{formatDate(verifiedBatch.harvestDate)}</Text>
                </View>

                <View style={styles.cardRow}>
                  <Text style={styles.label}>{t('harvestQuantityLabel')}</Text>
                  <Text style={styles.value}>
                    {verifiedBatch.quantity} {verifiedBatch.unit || 'kg'}
                  </Text>
                </View>

                <View style={styles.cardRow}>
                  <Text style={styles.label}>Origin Apiary</Text>
                  <Text style={styles.value}>{verifiedBatch.originApiary}</Text>
                </View>

                <View style={styles.cardRow}>
                  <Text style={styles.label}>Apiary Yard / Location</Text>
                  <Text style={styles.value}>{verifiedBatch.originLocation}</Text>
                </View>

                {/* Customer Verification Location */}
                <View style={styles.cardRow}>
                  <Text style={styles.label}>Customer Scan Location</Text>
                  <View style={styles.customerLocationPill}>
                    <Ionicons name="location-outline" size={13} color={colors.primary} />
                    <Text style={styles.customerLocationText}>
                      {detectingLocation ? 'Detecting GPS...' : customerLocation || 'Local Scan'}
                    </Text>
                  </View>
                </View>

                <View style={styles.cardRow}>
                  <Text style={styles.label}>{t('verificationStatus')}</Text>
                  <View style={styles.statusBadge}>
                    <Ionicons name="checkmark-circle" size={14} color={colors.status.healthy.indicator} />
                    <Text style={styles.statusText}>{verifiedBatch.status || 'Harvested'}</Text>
                  </View>
                </View>

                {/* Blockchain Status (Real On-Chain Verification Result) */}
                <View style={[styles.cardRow, { borderBottomWidth: 0 }]}>
                  <Text style={styles.label}>Blockchain Status</Text>
                  <View style={styles.blockchainPill}>
                    <Ionicons
                      name={
                        chainVerification?.status === VERIFICATION_STATES.VERIFIED
                          ? 'shield-checkmark-outline'
                          : chainVerification?.status === VERIFICATION_STATES.MISMATCH
                          ? 'alert-circle-outline'
                          : 'document-text-outline'
                      }
                      size={13}
                      color={
                        chainVerification?.status === VERIFICATION_STATES.MISMATCH
                          ? colors.status.critical.text
                          : colors.primaryMuted
                      }
                    />
                    <Text style={styles.blockchainText}>
                      {chainVerification?.status === VERIFICATION_STATES.VERIFIED
                        ? `Verified (Chain ${chainVerification.chainId || 'EVM'})`
                        : chainVerification?.status === VERIFICATION_STATES.MISMATCH
                        ? 'Data Modified / Mismatch'
                        : chainVerification?.status === VERIFICATION_STATES.ANCHOR_NOT_FOUND
                        ? 'Anchor Not Found'
                        : 'Verification Unavailable'}
                    </Text>
                  </View>
                </View>
              </View>

              {/* Verification Advisory Note */}
              <View style={styles.advisoryBox}>
                <Ionicons name="information-circle-outline" size={16} color={colors.textSecondary} />
                <Text style={styles.advisoryText}>
                  This QR code confirms authentic harvest records from registered colonies. Traceability proves source origin; official food-grade certification requires certified lab moisture testing.
                </Text>
              </View>

              <View style={styles.actions}>
                {onScanAnother && (
                  <AppButton
                    title={t('scanAnotherJar')}
                    iconName="camera-outline"
                    variant="primary"
                    size="md"
                    onPress={() => {
                      onClose();
                      onScanAnother();
                    }}
                    style={{ flex: 1 }}
                  />
                )}
                <AppButton
                  title={t('doneBtn')}
                  variant="outline"
                  size="md"
                  onPress={onClose}
                  style={{ flex: 1 }}
                />
              </View>
            </ScrollView>
          ) : (
            <View style={styles.invalidBox}>
              <View style={styles.invalidIconCircle}>
                <Ionicons name="alert-circle" size={44} color={colors.status.critical.text} />
              </View>
              <Text style={styles.invalidTitle}>{t('batchUnavailableTitle')}</Text>
              <Text style={styles.invalidSub}>
                {t('batchUnavailableDesc').replace('{code}', batchCode || '')}
              </Text>
              <Text style={styles.invalidDetails}>
                {t('batchUnavailableDetail')}
              </Text>

              <View style={styles.invalidActions}>
                {onScanAnother && (
                  <AppButton
                    title={t('tryAnotherCode')}
                    iconName="refresh-outline"
                    variant="primary"
                    size="md"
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
                  size="sm"
                  onPress={onClose}
                />
              </View>
            </View>
          )}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.6)',
    justifyContent: 'flex-end',
  },
  modalContent: {
    backgroundColor: colors.background,
    borderTopLeftRadius: borderRadius.xl,
    borderTopRightRadius: borderRadius.xl,
    maxHeight: '90%',
    minHeight: '55%',
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.surfaceBorder,
    backgroundColor: colors.surface,
    borderTopLeftRadius: borderRadius.xl,
    borderTopRightRadius: borderRadius.xl,
  },
  headerTitle: {
    fontSize: typography.size.md + 1,
    fontWeight: typography.weight.bold,
    color: colors.textPrimary,
  },
  headerSub: {
    fontSize: typography.size.xs,
    color: colors.textSecondary,
    marginTop: 2,
  },
  closeBtn: {
    padding: spacing.xs,
  },
  loadingBox: {
    padding: spacing.xxl,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
  },
  loadingText: {
    fontSize: typography.size.xs + 1,
    color: colors.textSecondary,
  },
  scrollBody: {
    padding: spacing.lg,
    paddingBottom: spacing.xxl,
  },
  verifiedBanner: {
    backgroundColor: colors.primarySoft,
    borderRadius: borderRadius.lg,
    borderWidth: 1,
    borderColor: colors.primary,
    padding: spacing.md,
    alignItems: 'center',
    marginBottom: spacing.md,
  },
  shieldCircle: {
    width: 52,
    height: 52,
    borderRadius: 26,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: spacing.xs,
  },
  verifiedTitle: {
    fontSize: typography.size.md,
    fontWeight: typography.weight.bold,
    color: colors.primary,
  },
  verifiedSub: {
    fontSize: typography.size.xs,
    color: colors.textSecondary,
    textAlign: 'center',
    marginTop: 2,
    lineHeight: 16,
  },
  card: {
    backgroundColor: colors.surface,
    borderRadius: borderRadius.lg,
    borderWidth: 1,
    borderColor: colors.surfaceBorder,
    padding: spacing.md,
    marginBottom: spacing.md,
  },
  cardRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: spacing.xs + 2,
    borderBottomWidth: 1,
    borderBottomColor: colors.surfaceBorder,
  },
  label: {
    fontSize: typography.size.xs,
    color: colors.textSecondary,
    flex: 1,
  },
  value: {
    fontSize: typography.size.xs + 1,
    fontWeight: typography.weight.semibold,
    color: colors.textPrimary,
    flex: 1.5,
    textAlign: 'right',
  },
  valueHighlight: {
    fontSize: typography.size.sm,
    fontWeight: typography.weight.bold,
    color: colors.primary,
    letterSpacing: 0.5,
  },
  statusBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.status.healthy.bg,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: borderRadius.sm,
    gap: 4,
  },
  statusText: {
    fontSize: typography.size.xs - 1,
    fontWeight: typography.weight.bold,
    color: colors.status.healthy.text,
  },
  blockchainPill: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surfaceSubtle,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: borderRadius.sm,
    gap: 4,
  },
  blockchainText: {
    fontSize: 10,
    fontWeight: typography.weight.medium,
    color: colors.textSecondary,
  },
  customerLocationPill: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.primarySoft,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: borderRadius.sm,
    gap: 4,
    borderWidth: 1,
    borderColor: colors.primaryLight,
  },
  customerLocationText: {
    fontSize: 11,
    fontWeight: typography.weight.semibold,
    color: colors.primary,
  },
  advisoryBox: {
    flexDirection: 'row',
    backgroundColor: colors.surfaceSubtle,
    padding: spacing.sm,
    borderRadius: borderRadius.md,
    borderWidth: 1,
    borderColor: colors.surfaceBorder,
    gap: spacing.xs,
    marginBottom: spacing.md,
  },
  advisoryText: {
    fontSize: typography.size.xs - 1,
    color: colors.textMuted,
    flex: 1,
    lineHeight: 15,
  },
  actions: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  invalidBox: {
    padding: spacing.xl,
    alignItems: 'center',
    justifyContent: 'center',
  },
  invalidIconCircle: {
    width: 72,
    height: 72,
    borderRadius: 36,
    backgroundColor: colors.status.critical.bg,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: spacing.md,
  },
  invalidTitle: {
    fontSize: typography.size.md + 1,
    fontWeight: typography.weight.bold,
    color: colors.textPrimary,
  },
  invalidSub: {
    fontSize: typography.size.xs + 1,
    color: colors.textSecondary,
    textAlign: 'center',
    marginTop: 4,
    marginBottom: spacing.sm,
    lineHeight: 18,
  },
  invalidDetails: {
    fontSize: typography.size.xs,
    color: colors.textMuted,
    textAlign: 'center',
    lineHeight: 16,
    marginBottom: spacing.lg,
  },
  invalidActions: {
    width: '100%',
    gap: spacing.xs,
  },
});

export default PublicVerificationModal;
