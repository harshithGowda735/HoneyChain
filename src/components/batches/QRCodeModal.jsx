import React, { useState } from 'react';
import {
  Modal,
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
  Share,
  Alert,
  TextInput,
  Image,
} from 'react-native';
import QRCode from 'react-native-qrcode-svg';
import { Ionicons } from '@expo/vector-icons';
import colors from '../../constants/colors';
import { spacing, borderRadius, typography, shadows } from '../../constants/layout';
import AppButton from '../common/AppButton';
import { formatDate } from '../../utils/formatDate';
import { useAuth } from '../../context/AuthContext';
import { captureHoneyBoxPhoto } from '../../services/storageService';
import {
  generateBatchQrTraceability,
  getPublicVerificationUrl,
} from '../../services/batchService';

export function QRCodeModal({
  visible,
  batch,
  onClose,
  onPreviewVerification,
}) {
  if (!visible || !batch) return null;

  return (
    <QRCodeModalContent
      key={`${batch.id}-${batch.qrId || 'new'}`}
      visible={visible}
      batch={batch}
      onClose={onClose}
      onPreviewVerification={onPreviewVerification}
    />
  );
}

function QRCodeModalContent({
  visible,
  batch,
  onClose,
  onPreviewVerification,
}) {
  const { user, userProfile } = useAuth();
  const hasExistingQr = Boolean(
    batch.qrId && batch.boxNumber && batch.boxPhotoUrl && batch.verificationUrl
  );

  const [step, setStep] = useState(hasExistingQr ? 'generated' : 'capture'); // 'capture' | 'preview' | 'generated'
  const [boxNumber, setBoxNumber] = useState(batch.boxNumber || '');
  const [boxPhoto, setBoxPhoto] = useState(
    hasExistingQr ? { uri: batch.boxPhotoUrl, dataUri: batch.boxPhotoUrl } : null
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [generatedRecord, setGeneratedRecord] = useState(
    hasExistingQr
      ? {
          qrId: batch.qrId,
          batchId: batch.id,
          batchCode: batch.batchCode || batch.id,
          boxNumber: batch.boxNumber,
          hiveId: batch.hiveId,
          hiveName: batch.hiveName || batch.sourceHiveNames?.[0] || 'Registered Colony',
          originApiary: batch.originApiary || batch.apiaryName || 'Verified Apiary',
          originLocation: batch.originLocation || '',
          keeperName:
            batch.keeperName || userProfile?.displayName || user?.displayName || 'Beekeeper',
          ownerPublicName:
            batch.ownerPublicName ||
            userProfile?.organizationName ||
            userProfile?.displayName ||
            batch.originApiary ||
            'Verified Apiary',
          ownerPublicDetails: batch.ownerPublicDetails || '',
          boxPhotoUrl: batch.boxPhotoUrl,
          qrGeneratedAt: batch.qrGeneratedAt || batch.updatedAt || null,
          verificationUrl: batch.verificationUrl,
        }
      : null
  );

  const batchCode = batch.batchCode || batch.id;
  const keeperName =
    userProfile?.displayName ||
    user?.displayName ||
    'Registered Beekeeper';
  const ownerPublicName =
    userProfile?.organizationName ||
    userProfile?.displayName ||
    batch.originApiary ||
    batch.apiaryName ||
    'Verified Apiary';
  const ownerPublicDetails =
    userProfile?.entityType === 'organization' || userProfile?.entityType === 'fpo_shg'
      ? `Organization • ${batch.originApiary || userProfile?.apiaryName || 'HoneyChain Registry'}`
      : `Independent Beekeeper • ${batch.originApiary || userProfile?.apiaryName || 'HoneyChain Registry'}`;

  const hiveLabel =
    batch.sourceHiveNames?.join(', ') || batch.hiveName || 'Registered Colony';

  const handleCapturePhoto = async () => {
    setError('');
    try {
      const captured = await captureHoneyBoxPhoto();
      if (captured) {
        setBoxPhoto(captured);
      }
    } catch (err) {
      setError(err?.message || 'Unable to capture honey box photograph.');
    }
  };

  const handleGoToPreview = () => {
    const cleanBox = boxNumber.trim().toUpperCase();
    if (!boxPhoto || (!boxPhoto.base64 && !boxPhoto.uri)) {
      setError('Please capture a photograph of the honey box before continuing.');
      return;
    }
    if (!cleanBox) {
      setError('Please enter a box number (e.g., BOX-01) before continuing.');
      return;
    }
    if (!/^[A-Z0-9_-]{1,32}$/.test(cleanBox)) {
      setError('Box number must be 1–32 characters (letters, numbers, - or _).');
      return;
    }
    setError('');
    setBoxNumber(cleanBox);
    setStep('preview');
  };

  const handleGenerateQr = async () => {
    if (!user?.uid) {
      setError('You must be signed in to generate a traceability QR code.');
      return;
    }
    const cleanBox = boxNumber.trim().toUpperCase();
    if (!boxPhoto?.base64 && !boxPhoto?.uri) {
      setError('A photograph of the honey box is required.');
      return;
    }
    if (!cleanBox) {
      setError('Box number is required.');
      return;
    }

    setSubmitting(true);
    setError('');
    try {
      const saved = await generateBatchQrTraceability(user.uid, batch, {
        boxNumber: cleanBox,
        boxPhotoBase64: boxPhoto.base64 || '',
        boxPhotoMimeType: boxPhoto.mimeType || 'image/jpeg',
        boxPhotoUrl: !boxPhoto.base64 ? boxPhoto.uri : '',
        keeperName,
        keeperPhotoUrl: userProfile?.photoUrl || '',
        ownerPublicName,
        ownerPublicDetails,
        ownerContactPhone: userProfile?.phoneNumber || user?.phoneNumber || '',
      });
      setGeneratedRecord(saved);
      setStep('generated');
    } catch (err) {
      setError(err?.message || 'Unable to generate QR code. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const activeUrl =
    generatedRecord?.verificationUrl ||
    getPublicVerificationUrl(batchCode, generatedRecord?.qrId || '');

  const handleShare = async () => {
    try {
      await Share.share({
        title: `HoneyChain Batch ${batchCode} • Box ${generatedRecord?.boxNumber || boxNumber}`,
        message: `HoneyChain Certified Harvest\nBatch: ${batchCode}\nBox: ${generatedRecord?.boxNumber || boxNumber}\nFloral Source: ${batch.honeyType}\nHarvest Date: ${formatDate(batch.harvestDate)}\nVerify Purity: ${activeUrl}`,
        url: activeUrl,
      });
    } catch (err) {
      Alert.alert('Share Notice', err?.message || 'Failed to share batch label.');
    }
  };

  const canProceed = Boolean(boxPhoto?.uri && boxNumber.trim().length > 0);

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
              <Text style={styles.title}>
                {step === 'capture'
                  ? 'Generate Box QR'
                  : step === 'preview'
                  ? 'Preview Traceability Label'
                  : 'Honey Jar QR Label'}
              </Text>
              <Text style={styles.subtitle}>
                Batch: {batchCode} • {hiveLabel}
              </Text>
            </View>
            <TouchableOpacity onPress={onClose} style={styles.closeBtn}>
              <Ionicons name="close" size={20} color={colors.textPrimary} />
            </TouchableOpacity>
          </View>

          <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.scrollBody}>
            {error ? (
              <View style={styles.errorBanner}>
                <Ionicons name="alert-circle" size={16} color={colors.status.critical.text} />
                <Text style={styles.errorBannerText}>{error}</Text>
              </View>
            ) : null}

            {step === 'capture' && (
              <View style={styles.workflowBox}>
                <Text style={styles.stepLabel}>1. Capture Honey Box Photograph (Required)</Text>
                <Text style={styles.stepHint}>
                  Take a clear photo of the physical honey box or container before generating the QR label.
                </Text>

                {boxPhoto?.uri ? (
                  <View style={styles.photoPreviewWrap}>
                    <Image source={{ uri: boxPhoto.uri }} style={styles.photoPreview} resizeMode="cover" />
                    <AppButton
                      title="Retake Photo"
                      iconName="camera-reverse-outline"
                      variant="outline"
                      size="sm"
                      onPress={handleCapturePhoto}
                      style={{ marginTop: spacing.sm }}
                    />
                  </View>
                ) : (
                  <TouchableOpacity
                    style={styles.cameraBox}
                    onPress={handleCapturePhoto}
                    activeOpacity={0.8}
                  >
                    <Ionicons name="camera" size={34} color={colors.primaryDark} />
                    <Text style={styles.cameraBoxTitle}>Capture Honey Box Photo</Text>
                    <Text style={styles.cameraBoxSub}>Opens device camera</Text>
                  </TouchableOpacity>
                )}

                <Text style={[styles.stepLabel, { marginTop: spacing.md }]}>
                  2. Enter Box Number (Required)
                </Text>
                <TextInput
                  style={styles.input}
                  value={boxNumber}
                  onChangeText={setBoxNumber}
                  placeholder="e.g. BOX-01"
                  placeholderTextColor={colors.textMuted}
                  autoCapitalize="characters"
                  maxLength={32}
                />

                <View style={styles.metaCard}>
                  <View style={styles.metaRow}>
                    <Text style={styles.metaLabel}>Batch</Text>
                    <Text style={styles.metaValue}>{batchCode}</Text>
                  </View>
                  <View style={styles.metaRow}>
                    <Text style={styles.metaLabel}>Hive</Text>
                    <Text style={styles.metaValue}>{hiveLabel}</Text>
                  </View>
                  <View style={styles.metaRow}>
                    <Text style={styles.metaLabel}>Keeper</Text>
                    <Text style={styles.metaValue}>{keeperName}</Text>
                  </View>
                  <View style={[styles.metaRow, { borderBottomWidth: 0 }]}>
                    <Text style={styles.metaLabel}>Honey Owner</Text>
                    <Text style={styles.metaValue}>{ownerPublicName}</Text>
                  </View>
                </View>

                <AppButton
                  title="Preview Before Generating QR"
                  iconName="eye-outline"
                  variant="primary"
                  size="md"
                  disabled={!canProceed}
                  onPress={handleGoToPreview}
                  style={{ width: '100%' }}
                />
              </View>
            )}

            {step === 'preview' && (
              <View style={styles.workflowBox}>
                <Text style={styles.stepLabel}>Confirm Box Photograph & Details</Text>
                {boxPhoto?.uri ? (
                  <View style={styles.photoPreviewWrap}>
                    <Image source={{ uri: boxPhoto.uri }} style={styles.photoPreview} resizeMode="cover" />
                  </View>
                ) : null}

                <View style={[styles.metaCard, { marginTop: spacing.md }]}>
                  <View style={styles.metaRow}>
                    <Text style={styles.metaLabel}>Box Number</Text>
                    <Text style={styles.metaValue}>{boxNumber}</Text>
                  </View>
                  <View style={styles.metaRow}>
                    <Text style={styles.metaLabel}>Batch ID</Text>
                    <Text style={styles.metaValue}>{batchCode}</Text>
                  </View>
                  <View style={styles.metaRow}>
                    <Text style={styles.metaLabel}>Associated Hive</Text>
                    <Text style={styles.metaValue}>{hiveLabel}</Text>
                  </View>
                  <View style={styles.metaRow}>
                    <Text style={styles.metaLabel}>Floral Source</Text>
                    <Text style={styles.metaValue}>{batch.honeyType || 'Raw Honey'}</Text>
                  </View>
                  <View style={styles.metaRow}>
                    <Text style={styles.metaLabel}>Keeper Name</Text>
                    <Text style={styles.metaValue}>{keeperName}</Text>
                  </View>
                  <View style={[styles.metaRow, { borderBottomWidth: 0 }]}>
                    <Text style={styles.metaLabel}>Owner</Text>
                    <Text style={styles.metaValue}>{ownerPublicName}</Text>
                  </View>
                </View>

                <View style={styles.previewActions}>
                  <AppButton
                    title="Retake / Edit"
                    iconName="arrow-back"
                    variant="outline"
                    size="md"
                    disabled={submitting}
                    onPress={() => setStep('capture')}
                    style={{ flex: 1 }}
                  />
                  <AppButton
                    title="Generate QR"
                    iconName="qr-code"
                    variant="primary"
                    size="md"
                    loading={submitting}
                    onPress={handleGenerateQr}
                    style={{ flex: 1 }}
                  />
                </View>
              </View>
            )}

            {step === 'generated' && generatedRecord && (
              <>
                <View style={styles.qrContainer}>
                  <View style={styles.qrCard}>
                    <QRCode
                      value={activeUrl}
                      size={190}
                      color={colors.textPrimary}
                      backgroundColor="#FFFFFF"
                    />
                  </View>

                  <View style={styles.codePill}>
                    <Ionicons name="shield-checkmark" size={14} color={colors.primaryDark} />
                    <Text style={styles.codeText}>
                      {batchCode} • {generatedRecord.boxNumber}
                    </Text>
                  </View>

                  <Text style={styles.urlText} numberOfLines={1} ellipsizeMode="middle">
                    {activeUrl}
                  </Text>
                </View>

                {generatedRecord.boxPhotoUrl ? (
                  <View style={styles.photoPreviewWrap}>
                    <Image
                      source={{ uri: generatedRecord.boxPhotoUrl }}
                      style={styles.photoThumb}
                      resizeMode="cover"
                    />
                  </View>
                ) : null}

                <View style={styles.metaCard}>
                  <View style={styles.metaRow}>
                    <Text style={styles.metaLabel}>Box Number</Text>
                    <Text style={styles.metaValue}>{generatedRecord.boxNumber}</Text>
                  </View>
                  <View style={styles.metaRow}>
                    <Text style={styles.metaLabel}>Honey Owner</Text>
                    <Text style={styles.metaValue}>{generatedRecord.ownerPublicName}</Text>
                  </View>
                  <View style={styles.metaRow}>
                    <Text style={styles.metaLabel}>Keeper</Text>
                    <Text style={styles.metaValue}>{generatedRecord.keeperName}</Text>
                  </View>
                  <View style={styles.metaRow}>
                    <Text style={styles.metaLabel}>Source Hive</Text>
                    <Text style={styles.metaValue} numberOfLines={2}>
                      {generatedRecord.hiveName || hiveLabel}
                    </Text>
                  </View>
                  <View style={[styles.metaRow, { borderBottomWidth: 0 }]}>
                    <Text style={styles.metaLabel}>QR Generated</Text>
                    <Text style={styles.metaValue}>
                      {generatedRecord.qrGeneratedAt
                        ? formatDate(generatedRecord.qrGeneratedAt)
                        : 'Recorded'}
                    </Text>
                  </View>
                </View>

                <View style={styles.actions}>
                  {onPreviewVerification && (
                    <AppButton
                      title="Open Public Verification"
                      iconName="shield-checkmark-outline"
                      variant="primary"
                      size="md"
                      onPress={() => {
                        onClose();
                        onPreviewVerification(batchCode, generatedRecord.qrId);
                      }}
                      style={{ width: '100%', marginBottom: spacing.sm }}
                    />
                  )}

                  <AppButton
                    title="Share Verification Link"
                    iconName="share-social-outline"
                    variant="outline"
                    size="md"
                    onPress={handleShare}
                    style={{ width: '100%', marginBottom: spacing.sm }}
                  />

                  <AppButton
                    title="Label Another Box"
                    iconName="camera-outline"
                    variant="ghost"
                    size="sm"
                    onPress={() => {
                      setBoxNumber('');
                      setBoxPhoto(null);
                      setError('');
                      setStep('capture');
                    }}
                    style={{ marginBottom: spacing.xs }}
                  />
                </View>
              </>
            )}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(73, 61, 50, 0.45)',
    justifyContent: 'flex-end',
  },
  modalContent: {
    backgroundColor: colors.background,
    borderTopLeftRadius: borderRadius.xxl,
    borderTopRightRadius: borderRadius.xxl,
    maxHeight: '92%',
    borderTopWidth: 1,
    borderColor: colors.surfaceBorder,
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
    borderTopLeftRadius: borderRadius.xxl,
    borderTopRightRadius: borderRadius.xxl,
  },
  title: {
    fontSize: typography.size.md + 1,
    fontWeight: typography.weight.bold,
    color: colors.textPrimary,
  },
  subtitle: {
    fontSize: typography.size.xs,
    color: colors.textSecondary,
    marginTop: 2,
  },
  closeBtn: {
    padding: spacing.xs,
    borderRadius: borderRadius.full,
    backgroundColor: colors.background,
    borderWidth: 1,
    borderColor: colors.surfaceBorder,
  },
  scrollBody: {
    padding: spacing.lg,
    paddingBottom: spacing.xxl,
    alignItems: 'center',
  },
  workflowBox: {
    width: '100%',
  },
  stepLabel: {
    fontSize: typography.size.sm,
    fontWeight: typography.weight.bold,
    color: colors.textPrimary,
    marginBottom: 4,
  },
  stepHint: {
    fontSize: typography.size.xs,
    color: colors.textSecondary,
    marginBottom: spacing.sm,
    lineHeight: 17,
  },
  cameraBox: {
    width: '100%',
    height: 160,
    borderRadius: borderRadius.lg,
    borderWidth: 1.5,
    borderStyle: 'dashed',
    borderColor: colors.primary,
    backgroundColor: colors.backgroundSecondary,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  cameraBoxTitle: {
    fontSize: typography.size.sm,
    fontWeight: typography.weight.bold,
    color: colors.primaryDark,
  },
  cameraBoxSub: {
    fontSize: typography.size.xs,
    color: colors.textSecondary,
  },
  photoPreviewWrap: {
    width: '100%',
    marginBottom: spacing.sm,
    alignItems: 'center',
  },
  photoPreview: {
    width: '100%',
    height: 180,
    borderRadius: borderRadius.lg,
    borderWidth: 1,
    borderColor: colors.surfaceBorder,
  },
  photoThumb: {
    width: '100%',
    height: 130,
    borderRadius: borderRadius.lg,
    borderWidth: 1,
    borderColor: colors.surfaceBorder,
  },
  input: {
    width: '100%',
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.surfaceBorder,
    borderRadius: borderRadius.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm + 2,
    fontSize: typography.size.md,
    fontWeight: typography.weight.semibold,
    color: colors.textPrimary,
    marginBottom: spacing.md,
  },
  errorBanner: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    backgroundColor: colors.status.critical.bg,
    padding: spacing.sm + 2,
    borderRadius: borderRadius.md,
    marginBottom: spacing.md,
  },
  errorBannerText: {
    flex: 1,
    fontSize: typography.size.xs,
    color: colors.status.critical.text,
    fontWeight: typography.weight.semibold,
  },
  previewActions: {
    flexDirection: 'row',
    gap: spacing.sm,
    width: '100%',
  },
  qrContainer: {
    alignItems: 'center',
    marginBottom: spacing.md,
  },
  qrCard: {
    padding: spacing.md + 2,
    backgroundColor: '#FFFFFF',
    borderRadius: borderRadius.lg,
    borderWidth: 1,
    borderColor: colors.surfaceBorder,
    ...shadows.card,
    marginBottom: spacing.sm,
  },
  codePill: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.backgroundSecondary,
    paddingHorizontal: spacing.md,
    paddingVertical: 5,
    borderRadius: borderRadius.full,
    borderWidth: 1,
    borderColor: colors.softAmber,
    gap: 6,
    marginBottom: 4,
  },
  codeText: {
    fontSize: typography.size.sm,
    fontWeight: typography.weight.bold,
    color: colors.primaryDark,
    letterSpacing: 0.8,
  },
  urlText: {
    fontSize: typography.size.xs - 1,
    color: colors.textSecondary,
    maxWidth: 280,
  },
  metaCard: {
    width: '100%',
    backgroundColor: colors.surface,
    borderRadius: borderRadius.lg,
    borderWidth: 1,
    borderColor: colors.surfaceBorder,
    padding: spacing.md,
    marginBottom: spacing.md,
    ...shadows.sm,
  },
  metaRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: spacing.xs + 2,
    borderBottomWidth: 1,
    borderBottomColor: colors.borderLight,
  },
  metaLabel: {
    fontSize: typography.size.xs,
    color: colors.textSecondary,
  },
  metaValue: {
    fontSize: typography.size.xs + 1,
    fontWeight: typography.weight.semibold,
    color: colors.textPrimary,
    maxWidth: '60%',
    textAlign: 'right',
  },
  actions: {
    width: '100%',
    alignItems: 'center',
  },
});

export default QRCodeModal;
