/* eslint-disable react-hooks/set-state-in-effect */
import React, { useState, useEffect, useCallback } from 'react';
import {
  View,
  Text,
  TextInput,
  StyleSheet,
  ScrollView,
  KeyboardAvoidingView,
  Platform,
  TouchableOpacity,
  ActivityIndicator,
  Alert,
  Image,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import colors from '../constants/colors';
import { spacing, borderRadius, typography, shadows } from '../constants/layout';
import AppButton from '../components/common/AppButton';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../context/LanguageContext';
import { pickProfileImage, captureProfileImage } from '../services/storageService';
import { detectCurrentLocation, INDIAN_STATES as STATES } from '../services/locationService';
import { FriendlyBee, BeehiveIllustration, HoneycombPattern, HoneyBearIllustration } from '../components/illustrations';

const ENTITY_CATEGORIES = [
  {
    value: 'farmer',
    label: 'Individual Farmer',
    labelKn: 'ವೈಯಕ್ತಿಕ ಕೃಷಿಕ',
    labelHi: 'व्यक्तिगत किसान',
    sub: 'Independent beekeeper or family apiary',
    icon: 'person-outline',
  },
  {
    value: 'fpo_shg',
    label: 'Organization',
    labelKn: 'ಸಂಸ್ಥೆ / FPO / ಸಂಘ',
    labelHi: 'संगठन / एफपीओ / उद्यम',
    sub: 'FPO, SHG, cooperative, or enterprise',
    icon: 'business-outline',
  },
];

export function FirstTimeSetupPage({ onComplete }) {
  const { currentUser, updateProfile } = useAuth();
  const { language, t } = useLanguage();

  const [setupStep, setSetupStep] = useState(1); // 1: Individual/Org, 2: Name & Location, 3: Photo

  const [displayName, setDisplayName] = useState(currentUser?.name !== 'Beekeeper' ? currentUser?.name || '' : '');
  const [apiaryName, setApiaryName] = useState(currentUser?.apiaryName !== 'Cauvery Honey Farm' ? currentUser?.apiaryName || '' : '');
  const [selectedState, setSelectedState] = useState('Karnataka');
  const [district, setDistrict] = useState(currentUser?.district || '');
  const [entityType, setEntityType] = useState('farmer');
  const [photoUrl, setPhotoUrl] = useState(currentUser?.photoUrl || null);
  const [isPickingPhoto, setIsPickingPhoto] = useState(false);
  const [isDetectingLocation, setIsDetectingLocation] = useState(false);
  const [locationDetectedNotice, setLocationDetectedNotice] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const handleDetectLocation = useCallback(async (isAuto = false) => {
    setIsDetectingLocation(true);
    try {
      const detected = await detectCurrentLocation(isAuto);
      if (detected && detected.state) {
        setSelectedState(detected.state);
        if (detected.district && !district) {
          setDistrict(detected.district);
        }
        setLocationDetectedNotice(`${detected.district ? `${detected.district}, ` : ''}${detected.state}`);
        if (!isAuto) {
          Alert.alert(
            'Location Detected',
            `Detected location: ${detected.formatted || detected.state}`
          );
        }
      }
    } catch (_err) {
      if (!isAuto) {
        Alert.alert('Location Notice', 'Could not fetch GPS coordinates. Please select your state manually.');
      }
    } finally {
      setIsDetectingLocation(false);
    }
  }, [district]);

  // Automatically detect beekeeper location upon loading
  useEffect(() => {
    handleDetectLocation(true);
  }, [handleDetectLocation]);

  const handlePickPhoto = async (useCamera = false) => {
    setIsPickingPhoto(true);
    try {
      const picked = useCamera ? await captureProfileImage() : await pickProfileImage();
      if (picked && picked.persistentUrl) {
        setPhotoUrl(picked.persistentUrl);
      }
    } catch (err) {
      Alert.alert('Profile Photo', err?.message || 'Could not select photo.');
    } finally {
      setIsPickingPhoto(false);
    }
  };

  const handleContinueStep1 = () => {
    if (entityType === 'fpo_shg' && !apiaryName.trim()) {
      setErrorMsg('Please enter your organization name.');
      return;
    }
    setErrorMsg('');
    setSetupStep(2);
  };

  const handleContinueStep2 = () => {
    if (!displayName.trim()) {
      setErrorMsg(t('nameRequired', 'Please enter your name.'));
      return;
    }
    setErrorMsg('');
    setSetupStep(3);
  };

  const handleSubmit = async () => {
    if (!displayName.trim()) {
      setErrorMsg(t('nameRequired', 'Please enter your name.'));
      setSetupStep(2);
      return;
    }

    const resolvedApiaryName = apiaryName.trim() || `${displayName.trim()}'s Apiary`;

    setErrorMsg('');
    setIsSubmitting(true);

    try {
      await updateProfile({
        displayName: displayName.trim(),
        apiaryName: resolvedApiaryName,
        state: selectedState,
        district: district.trim(),
        entityType,
        photoUrl: photoUrl || currentUser?.photoUrl || null,
        isProfileComplete: true,
      });

      if (onComplete) {
        onComplete();
      }
    } catch (err) {
      setErrorMsg(err?.message || 'Failed to save profile. Please check network.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <KeyboardAvoidingView
      style={styles.container}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      {setupStep === 1 && (
        <View style={styles.bearBackdrop} pointerEvents="none">
          <HoneyBearIllustration size={280} />
        </View>
      )}
      <ScrollView
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {/* Hero Banner with FriendlyBee & Beehive */}
        <View style={styles.heroCard}>
          <View style={styles.patternOverlay} pointerEvents="none">
            <HoneycombPattern size={110} opacity={0.14} />
          </View>
          <View style={styles.heroArtRow}>
            <FriendlyBee size={52} />
            <BeehiveIllustration size={64} style={{ marginLeft: -12 }} />
          </View>

          <View style={styles.stepBadge}>
            <Ionicons name="sparkles" size={12} color={colors.primaryDark} />
            <Text style={styles.stepBadgeText}>
              {setupStep === 1
                ? 'Account Type • Step 1 of 3'
                : setupStep === 2
                ? 'Name & Location • Step 2 of 3'
                : 'Profile Photo • Step 3 of 3'}
            </Text>
          </View>

          <Text style={styles.title}>
            {setupStep === 1
              ? 'Individual or Organization'
              : setupStep === 2
              ? 'Your Name & Location'
              : 'Add Beekeeper Photo'}
          </Text>
          <Text style={styles.subtitle}>
            {setupStep === 1
              ? 'Select whether you are an Individual Farmer or an Organization.'
              : setupStep === 2
              ? 'Tell us your name and where your apiary is located.'
              : 'Capture or upload a photo for your beekeeper profile.'}
          </Text>
        </View>

        {/* Error Banner */}
        {errorMsg ? (
          <View style={styles.errorBanner}>
            <Ionicons name="alert-circle" size={18} color={colors.status.critical.text} />
            <Text style={styles.errorText}>{errorMsg}</Text>
          </View>
        ) : null}

        {/* Main Form Card */}
        <View style={styles.formCard}>
          {setupStep === 1 ? (
            <>
              {/* Step 1: Individual Farmer or Organization (+ Organization Name) */}
              <View style={[styles.inputGroup, { marginTop: spacing.md }]}>
                <Text style={[styles.label, { textAlign: 'center', marginBottom: spacing.sm }]}>
                  Select Account Type
                </Text>
                <View style={styles.categoryContainer}>
                  {ENTITY_CATEGORIES.map((cat) => {
                    const isSelected = entityType === cat.value;
                    const labelText =
                      language === 'kn'
                        ? cat.labelKn
                        : language === 'hi'
                        ? cat.labelHi
                        : cat.label;
                    return (
                      <TouchableOpacity
                        key={cat.value}
                        activeOpacity={0.75}
                        onPress={() => setEntityType(cat.value)}
                        style={[
                          styles.categoryOption,
                          isSelected && styles.categoryOptionSelected,
                        ]}
                      >
                        <Ionicons
                          name={cat.icon}
                          size={22}
                          color={isSelected ? colors.primaryDark : colors.textSecondary}
                        />
                        <View style={{ flex: 1 }}>
                          <Text
                            style={[
                              styles.categoryText,
                              isSelected && styles.categoryTextSelected,
                            ]}
                          >
                            {labelText}
                          </Text>
                          <Text style={{ fontSize: 12, color: colors.textSecondary, marginTop: 2 }}>
                            {cat.sub}
                          </Text>
                        </View>
                        <Ionicons
                          name={isSelected ? 'checkmark-circle' : 'ellipse-outline'}
                          size={20}
                          color={isSelected ? colors.primaryDark : colors.textMuted}
                        />
                      </TouchableOpacity>
                    );
                  })}
                </View>
              </View>

              {entityType === 'fpo_shg' && (
                <View style={styles.inputGroup}>
                  <Text style={styles.label}>Organization Name</Text>
                  <View style={styles.inputRow}>
                    <Ionicons name="business-outline" size={18} color={colors.primaryDark} style={styles.inputIcon} />
                    <TextInput
                      style={styles.input}
                      placeholder="Enter organization / FPO name"
                      placeholderTextColor={colors.textMuted}
                      value={apiaryName}
                      onChangeText={setApiaryName}
                      editable={!isSubmitting}
                    />
                  </View>
                </View>
              )}

              <AppButton
                title="Continue"
                iconName="arrow-forward"
                iconPosition="right"
                variant="primary"
                size="lg"
                onPress={handleContinueStep1}
                style={styles.submitBtn}
              />
            </>
          ) : setupStep === 2 ? (
            <>
              {/* Step 2: Name & Location */}
              <View style={styles.inputGroup}>
                <Text style={styles.label}>{t('nameLabel', 'Beekeeper / Farmer Name')}</Text>
                <View style={styles.inputRow}>
                  <Ionicons name="person-outline" size={18} color={colors.primaryDark} style={styles.inputIcon} />
                  <TextInput
                    style={styles.input}
                    placeholder={t('namePlaceholder', 'Enter your name')}
                    placeholderTextColor={colors.textMuted}
                    value={displayName}
                    onChangeText={setDisplayName}
                    editable={!isSubmitting}
                  />
                </View>
              </View>

              {entityType === 'farmer' && (
                <View style={styles.inputGroup}>
                  <Text style={styles.label}>{t('apiaryNameLabel', 'Apiary / Farm Name (Optional)')}</Text>
                  <View style={styles.inputRow}>
                    <Ionicons name="home-outline" size={18} color={colors.primaryDark} style={styles.inputIcon} />
                    <TextInput
                      style={styles.input}
                      placeholder={t('apiaryNamePlaceholder', 'e.g. Cauvery Honey Farm')}
                      placeholderTextColor={colors.textMuted}
                      value={apiaryName}
                      onChangeText={setApiaryName}
                      editable={!isSubmitting}
                    />
                  </View>
                </View>
              )}

              <View style={styles.inputGroup}>
                <View style={styles.labelRow}>
                  <Text style={styles.label}>{t('stateLabel', 'State')}</Text>
                  <TouchableOpacity
                    onPress={() => handleDetectLocation(false)}
                    style={styles.detectLocationBtn}
                    activeOpacity={0.7}
                    disabled={isDetectingLocation}
                  >
                    {isDetectingLocation ? (
                      <ActivityIndicator size="small" color={colors.primaryDark} />
                    ) : (
                      <>
                        <Ionicons name="locate" size={13} color={colors.primaryDark} />
                        <Text style={styles.detectLocationText}>
                          {locationDetectedNotice ? `📍 ${locationDetectedNotice}` : 'GPS Auto-Detect'}
                        </Text>
                      </>
                    )}
                  </TouchableOpacity>
                </View>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.chipScroll} contentContainerStyle={{ paddingRight: 10 }}>
                  {STATES.map((st) => {
                    const isSelected = selectedState === st;
                    return (
                      <TouchableOpacity
                        key={st}
                        activeOpacity={0.75}
                        onPress={() => setSelectedState(st)}
                        style={[
                          styles.stateChip,
                          isSelected && styles.stateChipActive,
                        ]}
                      >
                        <Text
                          style={[
                            styles.stateChipText,
                            isSelected && styles.stateChipTextActive,
                          ]}
                        >
                          {st}
                        </Text>
                        {isSelected && (
                          <Ionicons name="checkmark-circle" size={12} color={colors.primaryDark} style={{ marginLeft: 3 }} />
                        )}
                      </TouchableOpacity>
                    );
                  })}
                </ScrollView>
              </View>

              <View style={styles.inputGroup}>
                <Text style={styles.label}>{t('districtLabel', 'District / Location')}</Text>
                <View style={styles.inputRow}>
                  <Ionicons name="location-outline" size={18} color={colors.primaryDark} style={styles.inputIcon} />
                  <TextInput
                    style={styles.input}
                    placeholder="e.g. Kodagu / Mysuru / Shimoga"
                    placeholderTextColor={colors.textMuted}
                    value={district}
                    onChangeText={setDistrict}
                    editable={!isSubmitting}
                  />
                </View>
              </View>

              <View style={{ flexDirection: 'row', gap: 10, marginTop: 8 }}>
                <AppButton
                  title="Back"
                  iconName="arrow-back"
                  variant="outline"
                  size="lg"
                  onPress={() => setSetupStep(1)}
                  style={{ flex: 1 }}
                />
                <AppButton
                  title="Continue"
                  iconName="arrow-forward"
                  iconPosition="right"
                  variant="primary"
                  size="lg"
                  onPress={handleContinueStep2}
                  style={{ flex: 2 }}
                />
              </View>
            </>
          ) : (
            <>
              {/* Step 3: Capture or Upload Photo */}
              <View style={{ alignItems: 'center', paddingVertical: spacing.md, gap: spacing.md }}>
                <View style={styles.photoPickerBtn}>
                  {photoUrl ? (
                    <Image source={{ uri: photoUrl }} style={styles.photoImage} />
                  ) : (
                    <View style={styles.photoPlaceholder}>
                      <Ionicons name="person" size={34} color={colors.primaryDark} />
                    </View>
                  )}
                </View>
                <Text style={styles.photoTitle}>
                  {photoUrl ? 'Photo Added' : 'Beekeeper / Farmer Photo'}
                </Text>
                <Text style={[styles.photoSub, { textAlign: 'center' }]}>
                  Capture a photo with your camera or upload one from your gallery.
                </Text>

                <View style={{ flexDirection: 'row', gap: 10, width: '100%' }}>
                  <AppButton
                    title="Take Photo"
                    iconName="camera-outline"
                    variant="outline"
                    size="md"
                    loading={isPickingPhoto}
                    onPress={() => handlePickPhoto(true)}
                    style={{ flex: 1 }}
                  />
                  <AppButton
                    title="Upload Photo"
                    iconName="images-outline"
                    variant="outline"
                    size="md"
                    loading={isPickingPhoto}
                    onPress={() => handlePickPhoto(false)}
                    style={{ flex: 1 }}
                  />
                </View>
              </View>

              <View style={{ flexDirection: 'row', gap: 10, marginTop: 8 }}>
                <AppButton
                  title="Back"
                  iconName="arrow-back"
                  variant="outline"
                  size="lg"
                  onPress={() => setSetupStep(2)}
                  style={{ flex: 1 }}
                />
                <AppButton
                  title="Enter Dashboard"
                  iconName="arrow-forward"
                  iconPosition="right"
                  variant="primary"
                  size="lg"
                  loading={isSubmitting}
                  onPress={handleSubmit}
                  style={{ flex: 2 }}
                />
              </View>
            </>
          )}
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.background,
  },
  scrollContent: {
    flexGrow: 1,
    justifyContent: 'center',
    paddingHorizontal: spacing.lg,
    paddingTop: Platform.OS === 'ios' ? spacing.xxl : spacing.xl,
    paddingBottom: spacing.xxxl,
  },
  heroCard: {
    backgroundColor: 'transparent',
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.sm,
    marginBottom: spacing.sm,
    alignItems: 'center',
    position: 'relative',
  },
  bearBackdrop: {
    position: 'absolute',
    bottom: 12,
    right: -24,
    opacity: 0.25,
  },
  patternOverlay: {
    position: 'absolute',
    top: -10,
    right: -10,
  },
  heroArtRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: spacing.sm,
  },
  stepBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surfaceSecondary,
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: borderRadius.full,
    gap: 4,
    marginBottom: spacing.xs,
    borderWidth: 1,
    borderColor: colors.softAmber,
  },
  stepBadgeText: {
    fontSize: 10,
    fontWeight: typography.weight.bold,
    color: colors.primaryDark,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  title: {
    fontSize: typography.size.xl,
    fontWeight: typography.weight.bold,
    color: colors.textPrimary,
    marginBottom: 4,
    textAlign: 'center',
  },
  subtitle: {
    fontSize: typography.size.xs + 1,
    color: colors.textSecondary,
    textAlign: 'center',
    paddingHorizontal: spacing.sm,
    lineHeight: 18,
  },
  errorBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.status.critical.bg,
    borderWidth: 1,
    borderColor: colors.status.critical.border,
    borderRadius: borderRadius.md,
    padding: spacing.md,
    marginBottom: spacing.md,
    gap: spacing.sm,
  },
  errorText: {
    flex: 1,
    fontSize: typography.size.sm,
    color: colors.status.critical.text,
  },
  formCard: {
    backgroundColor: 'rgba(255, 254, 248, 0.86)',
    borderRadius: borderRadius.xl,
    padding: spacing.md,
  },
  photoSection: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    marginBottom: spacing.lg,
    paddingBottom: spacing.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.surfaceBorder,
  },
  photoPickerBtn: {
    width: 68,
    height: 68,
    borderRadius: 34,
    backgroundColor: colors.surfaceSecondary,
    borderWidth: 2,
    borderColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  photoPlaceholder: {
    width: '100%',
    height: '100%',
    borderRadius: 34,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surfaceSecondary,
  },
  photoImage: {
    width: '100%',
    height: '100%',
    borderRadius: 34,
  },
  photoBadge: {
    position: 'absolute',
    bottom: -2,
    right: -2,
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: colors.primaryDark,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
    borderColor: colors.cardSurface,
  },
  photoInfo: {
    flex: 1,
  },
  photoTitle: {
    fontSize: typography.size.sm + 1,
    fontWeight: typography.weight.bold,
    color: colors.textPrimary,
  },
  photoSub: {
    fontSize: typography.size.xs,
    color: colors.textSecondary,
    marginTop: 2,
    lineHeight: 16,
  },
  labelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: spacing.xs,
  },
  detectLocationBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: colors.surfaceSecondary,
    paddingHorizontal: spacing.sm,
    paddingVertical: 3,
    borderRadius: borderRadius.sm,
    borderWidth: 1,
    borderColor: colors.softAmber,
  },
  detectLocationText: {
    fontSize: typography.size.xs - 1,
    fontWeight: typography.weight.bold,
    color: colors.primaryDark,
  },
  inputGroup: {
    marginBottom: spacing.md + 2,
  },
  label: {
    fontSize: typography.size.xs,
    fontWeight: typography.weight.bold,
    color: colors.textPrimary,
    marginBottom: spacing.xs,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  inputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.background,
    borderWidth: 1.5,
    borderColor: colors.surfaceBorder,
    borderRadius: borderRadius.md,
    height: 48,
    paddingHorizontal: spacing.md,
  },
  inputIcon: {
    marginRight: spacing.sm,
  },
  input: {
    flex: 1,
    fontSize: typography.size.sm + 1,
    color: colors.textPrimary,
  },
  chipScroll: {
    flexDirection: 'row',
    marginTop: spacing.xs,
  },
  stateChip: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs + 2,
    borderRadius: borderRadius.md,
    borderWidth: 1,
    borderColor: colors.surfaceBorder,
    backgroundColor: colors.background,
    marginRight: spacing.xs + 2,
  },
  stateChipActive: {
    backgroundColor: colors.surfaceSecondary,
    borderColor: colors.primary,
    borderWidth: 1.5,
  },
  stateChipText: {
    fontSize: typography.size.xs + 1,
    color: colors.textSecondary,
    fontWeight: typography.weight.medium,
  },
  stateChipTextActive: {
    color: colors.primaryDark,
    fontWeight: typography.weight.bold,
  },
  categoryContainer: {
    marginTop: spacing.xs,
    gap: spacing.xs + 2,
  },
  categoryOption: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.md,
    borderRadius: borderRadius.lg,
    backgroundColor: colors.surface,
    gap: spacing.sm,
  },
  categoryOptionSelected: {
    backgroundColor: colors.surfaceSecondary,
  },
  categoryText: {
    fontSize: typography.size.sm,
    color: colors.textPrimary,
  },
  categoryTextSelected: {
    color: colors.primaryDark,
    fontWeight: typography.weight.bold,
  },
  submitBtn: {
    marginTop: spacing.md,
    backgroundColor: colors.primary,
    borderRadius: borderRadius.lg,
    shadowColor: colors.primaryDark,
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.25,
    shadowRadius: 5,
    elevation: 3,
  },
});

export default FirstTimeSetupPage;
