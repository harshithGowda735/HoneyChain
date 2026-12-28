import React, { useState } from 'react';
import {
  Modal,
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  TextInput,
  Alert,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import colors from '../../constants/colors';
import { spacing, borderRadius, typography } from '../../constants/layout';
import AppButton from '../common/AppButton';
import { useLanguage } from '../../context/LanguageContext';

export function QRScannerModal({ visible, onClose, onScanSuccess }) {
  const { t } = useLanguage();
  const [manualCode, setManualCode] = useState('');

  const extractBatchCode = (rawData) => {
    if (!rawData) return '';
    const trimmed = rawData.trim();

    // Check for URL: https://honeychain.app/verify/HC-2026-1234
    if (trimmed.includes('/verify/')) {
      const parts = trimmed.split('/verify/');
      if (parts[1]) {
        return parts[1].split('?')[0].split('#')[0].trim();
      }
    }

    // Check for custom URI scheme: honeychain://verify/HC-2026-1234
    if (trimmed.startsWith('honeychain://verify/')) {
      const parts = trimmed.replace('honeychain://verify/', '').split('?');
      return parts[0].trim();
    }

    return trimmed;
  };

  const handleManualSubmit = () => {
    const code = extractBatchCode(manualCode);
    if (!code) {
      Alert.alert(t('required'), 'Please enter a valid batch code.');
      return;
    }

    setManualCode('');
    onScanSuccess(code);
  };

  return (
    <Modal
      visible={visible}
      animationType="slide"
      transparent={false}
      onRequestClose={onClose}
    >
      <View style={styles.container}>
        {/* Top Header */}
        <View style={styles.header}>
          <TouchableOpacity onPress={onClose} style={styles.headerBackBtn}>
            <Ionicons name="arrow-back" size={24} color={colors.textPrimary} />
          </TouchableOpacity>
          <View style={{ flex: 1 }}>
            <Text style={styles.headerTitle}>{t('publicVerifyTitle')}</Text>
            <Text style={styles.headerSub}>Enter batch code to verify honey provenance without logging in.</Text>
          </View>
        </View>

        {/* Batch Code Entry */}
        <View style={styles.manualContainer}>
          <View style={styles.manualCard}>
            <View style={styles.manualIconCircle}>
              <Ionicons name="document-text-outline" size={32} color={colors.primary} />
            </View>
            <Text style={styles.manualTitle}>{t('manualEntryTitle')}</Text>
            <Text style={styles.manualSub}>
              Enter the batch code printed on the jar label (e.g. HC-2026-1042)
            </Text>

            <View style={styles.inputWrapper}>
              <Ionicons name="barcode-outline" size={20} color={colors.textMuted} style={styles.inputIcon} />
              <TextInput
                style={styles.textInput}
                placeholder="HC-2026-XXXX"
                placeholderTextColor={colors.textMuted}
                value={manualCode}
                onChangeText={(val) => setManualCode(val.toUpperCase())}
                autoCapitalize="characters"
                autoCorrect={false}
                autoFocus
              />
            </View>

            <AppButton
              title="Verify Batch Record"
              iconName="search-outline"
              variant="primary"
              size="lg"
              disabled={!manualCode.trim()}
              onPress={handleManualSubmit}
              style={styles.submitBtn}
            />
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.background,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingTop: spacing.xl + 16,
    paddingBottom: spacing.md,
    paddingHorizontal: spacing.lg,
    backgroundColor: colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: colors.surfaceBorder,
    gap: spacing.sm,
  },
  headerBackBtn: {
    padding: spacing.xs,
    marginLeft: -spacing.xs,
  },
  headerTitle: {
    fontSize: typography.size.md + 1,
    fontWeight: typography.weight.bold,
    color: colors.textPrimary,
  },
  headerSub: {
    fontSize: typography.size.xs,
    color: colors.textSecondary,
    marginTop: 1,
  },
  manualContainer: {
    flex: 1,
    padding: spacing.lg,
    justifyContent: 'center',
  },
  manualCard: {
    backgroundColor: colors.surface,
    padding: spacing.xl,
    borderRadius: borderRadius.xl,
    borderWidth: 1,
    borderColor: colors.surfaceBorder,
    alignItems: 'center',
  },
  manualIconCircle: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: colors.primarySoft,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: spacing.md,
  },
  manualTitle: {
    fontSize: typography.size.md + 1,
    fontWeight: typography.weight.bold,
    color: colors.textPrimary,
    textAlign: 'center',
  },
  manualSub: {
    fontSize: typography.size.xs,
    color: colors.textSecondary,
    textAlign: 'center',
    marginTop: 4,
    marginBottom: spacing.lg,
    lineHeight: 16,
  },
  inputWrapper: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surfaceSubtle,
    borderWidth: 1,
    borderColor: colors.surfaceBorder,
    borderRadius: borderRadius.md,
    paddingHorizontal: spacing.md,
    width: '100%',
    marginBottom: spacing.md,
  },
  inputIcon: {
    marginRight: spacing.sm,
  },
  textInput: {
    flex: 1,
    height: 50,
    fontSize: typography.size.md,
    fontWeight: typography.weight.bold,
    color: colors.textPrimary,
    letterSpacing: 1.5,
  },
  submitBtn: {
    width: '100%',
  },
});

export default QRScannerModal;
