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
  Image,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import colors from '../../constants/colors';
import { spacing, borderRadius, typography } from '../../constants/layout';
import AppButton from '../common/AppButton';
import { getPublicBatchVerification } from '../../services/batchService';
import { formatDate } from '../../utils/formatDate';
import { useLanguage } from '../../context/LanguageContext';
import { HoneyJarIllustration } from '../illustrations/HoneyJarIllustration';

export function PublicVerificationModal({
  visible,
  batchCode,
  qrId = '',
  fallbackBatch = null,
  onClose,
  onScanAnother,
  onVerified,
}) {
  const { t } = useLanguage();
  const [loading, setLoading] = useState(true);
  const [verifiedBatch, setVerifiedBatch] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!visible || !batchCode) {
      return;
    }

    let isMounted = true;
    const fetchVerification = async () => {
      setVerifiedBatch(null);
      setLoading(true);
      setError(null);

      try {
        const publicData = await getPublicBatchVerification(batchCode, qrId);
        let resolvedBatch = null;
        if (publicData) {
          resolvedBatch = publicData;
        } else if (
          fallbackBatch &&
          (fallbackBatch.batchCode === batchCode || fallbackBatch.id === batchCode)
        ) {
          resolvedBatch = {
            batchId: fallbackBatch.id || '',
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
            boxNumber: fallbackBatch.boxNumber || null,
            boxPhotoUrl: fallbackBatch.boxPhotoUrl || null,
            qrId: fallbackBatch.qrId || null,
            qrGeneratedAt: fallbackBatch.qrGeneratedAt || null,
            keeperName: fallbackBatch.keeperName || null,
            ownerPublicName: fallbackBatch.ownerPublicName || null,
            ownerPublicDetails: fallbackBatch.ownerPublicDetails || null,
            verified: false,
            verificationStatus: 'NOT VERIFIED',
            verificationError: 'Unable to validate batch record against the verification server.',
          };
        }

        if (isMounted) {
          setVerifiedBatch(resolvedBatch);
          if (
            onVerified &&
            resolvedBatch?.verified === true &&
            resolvedBatch?.verificationStatus === 'VERIFIED'
          ) {
            onVerified(resolvedBatch.batchCode || batchCode, 'verified');
          }
        }
      } catch (err) {
        if (isMounted) {
          setError(err?.message || 'Unable to load certificate.');
        }
      } finally {
        if (isMounted) setLoading(false);
      }
    };

    fetchVerification();
    return () => {
      isMounted = false;
    };
  }, [visible, batchCode, qrId, fallbackBatch, onVerified]);

  const isVerified =
    verifiedBatch?.verified === true &&
    verifiedBatch?.verificationStatus === 'VERIFIED';

  const statusInfo = isVerified
    ? {
        label: 'Verified',
        description: 'Batch record, box traceability, and provenance hash are verified.',
        icon: 'shield-checkmark',
        bg: colors.status.healthy.bg,
        fg: colors.status.healthy.text,
      }
    : {
        label: 'Not Verified',
        description:
          verifiedBatch?.verificationError ||
          'This batch could not be verified against the stored registry record.',
        icon: 'alert-circle-outline',
        bg: colors.status.critical.bg,
        fg: colors.status.critical.text,
      };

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
            {/* Hero */}
            <View style={styles.hero}>
              {verifiedBatch.boxPhotoUrl ? (
                <Image
                  source={{ uri: verifiedBatch.boxPhotoUrl }}
                  style={styles.heroPhoto}
                  resizeMode="cover"
                />
              ) : (
                <HoneyJarIllustration size={84} />
              )}

              <View style={[styles.statusPill, { backgroundColor: statusInfo.bg }]}>
                <Ionicons name={statusInfo.icon} size={14} color={statusInfo.fg} />
                <Text style={[styles.statusPillText, { color: statusInfo.fg }]}>
                  {statusInfo.label}
                </Text>
              </View>
              <Text style={styles.batchTitle}>{verifiedBatch.batchCode}</Text>
              <Text style={styles.honeySubtitle}>{verifiedBatch.honeyType || 'Raw Honey'}</Text>
              <Text style={styles.statusDescription}>{statusInfo.description}</Text>
            </View>

            {/* Owner & Box Traceability */}
            {(verifiedBatch.ownerPublicName ||
              verifiedBatch.keeperName ||
              verifiedBatch.boxNumber ||
              verifiedBatch.qrGeneratedAt) ? (
              <View style={styles.detailsCard}>
                {verifiedBatch.ownerPublicName ? (
                  <View style={styles.detailRow}>
                    <Text style={styles.detailLabel}>Honey Owner</Text>
                    <Text style={styles.detailValue}>{verifiedBatch.ownerPublicName}</Text>
                  </View>
                ) : null}

                {verifiedBatch.ownerPublicDetails ? (
                  <View style={styles.detailRow}>
                    <Text style={styles.detailLabel}>Producer</Text>
                    <Text style={styles.detailValue}>{verifiedBatch.ownerPublicDetails}</Text>
                  </View>
                ) : null}

                {verifiedBatch.keeperName ? (
                  <View style={styles.detailRow}>
                    <Text style={styles.detailLabel}>Keeper</Text>
                    <Text style={styles.detailValue}>{verifiedBatch.keeperName}</Text>
                  </View>
                ) : null}

                {verifiedBatch.boxNumber ? (
                  <View style={styles.detailRow}>
                    <Text style={styles.detailLabel}>Box Number</Text>
                    <Text style={styles.detailValue}>{verifiedBatch.boxNumber}</Text>
                  </View>
                ) : null}

                {verifiedBatch.qrGeneratedAt ? (
                  <View style={[styles.detailRow, { borderBottomWidth: 0 }]}>
                    <Text style={styles.detailLabel}>QR Generated</Text>
                    <Text style={styles.detailValue}>{formatDate(verifiedBatch.qrGeneratedAt)}</Text>
                  </View>
                ) : null}
              </View>
            ) : null}

            {/* Harvest & Apiary Details */}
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

              {verifiedBatch.sourceHiveNames?.length > 0 ? (
                <View style={styles.detailRow}>
                  <Text style={styles.detailLabel}>Source Hive</Text>
                  <Text style={styles.detailValue}>{verifiedBatch.sourceHiveNames.join(', ')}</Text>
                </View>
              ) : null}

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
  heroPhoto: {
    width: '100%',
    height: 190,
    borderRadius: borderRadius.xl,
    marginBottom: spacing.sm,
    borderWidth: 1,
    borderColor: colors.surfaceBorder,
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
  statusDescription: {
    fontSize: typography.size.xs,
    color: colors.textSecondary,
    textAlign: 'center',
    marginTop: spacing.xs,
    paddingHorizontal: spacing.md,
    lineHeight: 18,
  },
  detailsCard: {
    backgroundColor: colors.surface,
    borderRadius: borderRadius.xl,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    marginVertical: spacing.sm,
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
