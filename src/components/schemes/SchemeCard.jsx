import React from 'react';
import { View, Text, StyleSheet, TouchableOpacity, Image } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import colors from '../../constants/colors';
import { spacing, borderRadius, typography, shadows } from '../../constants/layout';
import AppCard from '../common/AppCard';
import AppButton from '../common/AppButton';
import { useLanguage } from '../../context/LanguageContext';
import {
  BeehiveIllustration,
  HoneyJarIllustration,
  HoneyBearIllustration,
  HoneyDropIllustration,
} from '../illustrations';

const FARMER_SCHEME_THUMB = require('../../../assets/images/schemes-hero-modi-farmer.jpg');

export function SchemeCard({
  scheme,
  index = 0,
  isBookmarked = false,
  onToggleBookmark,
  onPressDetails,
}) {
  const { language, t } = useLanguage();
  const isCentral = scheme.level === 'Central';

  // Localized title & benefit
  const displayName = language === 'kn' && scheme.nameKn
    ? scheme.nameKn
    : language === 'hi' && scheme.nameHi
    ? scheme.nameHi
    : scheme.name;

  const displayBenefit = language === 'kn' && scheme.simpleBenefitKn
    ? scheme.simpleBenefitKn
    : language === 'hi' && scheme.simpleBenefitHi
    ? scheme.simpleBenefitHi
    : scheme.simpleBenefit || scheme.benefits;

  const visualSlot = index % 5;

  const renderCardVisual = () => {
    if (visualSlot === 0) {
      return <Image source={FARMER_SCHEME_THUMB} style={styles.schemeThumb} resizeMode="cover" />;
    }
    if (visualSlot === 1) {
      return (
        <View style={[styles.schemeThumb, styles.schemeIconThumb, { backgroundColor: '#FFF0C2' }]}>
          <BeehiveIllustration size={48} />
        </View>
      );
    }
    if (visualSlot === 2) {
      return (
        <View style={[styles.schemeThumb, styles.schemeIconThumb, { backgroundColor: '#E8F2EC' }]}>
          <HoneyJarIllustration size={46} />
        </View>
      );
    }
    if (visualSlot === 3) {
      return (
        <View style={[styles.schemeThumb, styles.schemeIconThumb, { backgroundColor: '#FDE8CC' }]}>
          <HoneyBearIllustration size={52} />
        </View>
      );
    }
    return (
      <View style={[styles.schemeThumb, styles.schemeIconThumb, { backgroundColor: '#FFF5D6' }]}>
        <HoneyDropIllustration size={44} />
      </View>
    );
  };

  return (
    <AppCard
      elevation="card"
      style={styles.card}
      onPress={() => onPressDetails && onPressDetails(scheme)}
      activeOpacity={0.85}
    >
      {/* Top Accent Bar */}
      <View
        style={[
          styles.accentBar,
          { backgroundColor: isCentral ? colors.primary : colors.sage },
        ]}
      />

      {/* Scheme Hero Row with Distinct Visual & Bookmark */}
      <View style={styles.heroRow}>
        {renderCardVisual()}
        <View style={{ flex: 1 }}>
          <Text style={styles.schemeTitle} numberOfLines={2}>
            {displayName}
          </Text>
          {Boolean(scheme.ministry || scheme.department) && (
            <Text style={styles.ministrySub} numberOfLines={1}>
              {scheme.ministry || scheme.department}
            </Text>
          )}
        </View>
        <TouchableOpacity
          onPress={() => onToggleBookmark && onToggleBookmark(scheme.id)}
          style={styles.bookmarkBtn}
          activeOpacity={0.7}
          hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
        >
          <Ionicons
            name={isBookmarked ? 'bookmark' : 'bookmark-outline'}
            size={20}
            color={isBookmarked ? colors.primaryDark : colors.textMuted}
          />
        </TouchableOpacity>
      </View>

      {/* Subsidy / Benefit Highlight */}
      <View style={styles.subsidyBanner}>
        <View style={styles.subsidyIconCircle}>
          <Text style={styles.rupeeIcon}>₹</Text>
        </View>
        <Text style={styles.subsidyText} numberOfLines={2}>
          {displayBenefit}
        </Text>
      </View>

      {/* Action Button */}
      <AppButton
        title={t('viewDetails', 'View Details')}
        iconName="arrow-forward"
        variant="primary"
        size="sm"
        onPress={() => onPressDetails && onPressDetails(scheme)}
        style={styles.detailsBtn}
      />
    </AppCard>
  );
}

const styles = StyleSheet.create({
  card: {
    marginBottom: spacing.md,
    padding: spacing.md,
    borderRadius: borderRadius.xl,
    borderColor: colors.softAmber,
    backgroundColor: '#FFF8E3',
    overflow: 'hidden',
    ...shadows.md,
  },
  accentBar: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: 4,
  },
  heroRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm + 2,
    marginTop: 2,
    marginBottom: spacing.sm,
  },
  schemeThumb: {
    width: 64,
    height: 64,
    borderRadius: borderRadius.lg,
    borderWidth: 1.5,
    borderColor: colors.softAmber,
    backgroundColor: '#FFF3CC',
  },
  schemeIconThumb: {
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  ministrySub: {
    fontSize: 11,
    color: colors.textSecondary,
    fontWeight: typography.weight.medium,
  },
  topRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: spacing.xs,
  },
  badgeGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    flexShrink: 1,
  },
  authorityBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: borderRadius.sm,
    borderWidth: 1,
  },
  centralBadge: {
    backgroundColor: '#FFE8A3',
    borderColor: colors.primary,
  },
  centralText: {
    color: colors.primaryDark,
    fontWeight: typography.weight.bold,
    fontSize: 11,
  },
  stateBadge: {
    backgroundColor: colors.sageLight,
    borderColor: colors.sage,
  },
  stateText: {
    color: colors.sageDark,
    fontWeight: typography.weight.bold,
    fontSize: 11,
  },
  authorityText: {
    fontSize: 11,
    fontWeight: typography.weight.bold,
  },
  eligiblePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: borderRadius.sm,
    backgroundColor: colors.status.healthy.bg,
  },
  eligibleText: {
    fontSize: 10,
    fontWeight: typography.weight.bold,
    color: colors.status.healthy.text,
  },
  bookmarkBtn: {
    padding: 2,
  },
  schemeTitle: {
    fontSize: typography.size.md,
    fontWeight: typography.weight.bold,
    color: colors.textPrimary,
    marginBottom: 3,
    lineHeight: 21,
  },
  subsidyBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surface,
    borderRadius: borderRadius.lg,
    padding: spacing.sm,
    borderWidth: 1,
    borderColor: '#F1D99A',
    marginBottom: spacing.sm + 2,
    gap: spacing.sm,
  },
  subsidyIconCircle: {
    width: 26,
    height: 26,
    borderRadius: 13,
    backgroundColor: '#FFF3CC',
    borderWidth: 1,
    borderColor: colors.softAmber,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rupeeIcon: {
    fontSize: 13,
    fontWeight: typography.weight.bold,
    color: colors.primaryDark,
  },
  subsidyText: {
    flex: 1,
    fontSize: typography.size.xs,
    color: colors.textPrimary,
    fontWeight: typography.weight.medium,
    lineHeight: 17,
  },
  detailsBtn: {
    width: '100%',
  },
});

export default SchemeCard;
