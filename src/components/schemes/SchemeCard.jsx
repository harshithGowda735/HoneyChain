import React from 'react';
import { View, Text, StyleSheet, TouchableOpacity } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import colors from '../../constants/colors';
import { spacing, borderRadius, typography, shadows } from '../../constants/layout';
import AppCard from '../common/AppCard';
import AppButton from '../common/AppButton';
import { useLanguage } from '../../context/LanguageContext';
import { RELEVANCE_STATUSES } from '../../utils/schemeRelevance';

export function SchemeCard({
  scheme,
  relevance,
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

  const isMatched = relevance?.status === RELEVANCE_STATUSES.POTENTIALLY_RELEVANT;

  return (
    <AppCard
      elevation="card"
      style={styles.card}
      onPress={() => onPressDetails && onPressDetails(scheme)}
      activeOpacity={0.85}
    >
      {/* Top Header Row: Authority + Eligible Pill + Bookmark */}
      <View style={styles.topRow}>
        <View style={styles.badgeGroup}>
          <View style={[styles.authorityBadge, isCentral ? styles.centralBadge : styles.stateBadge]}>
            <Ionicons
              name="business-outline"
              size={12}
              color={isCentral ? colors.primaryDark : colors.sageDark}
            />
            <Text style={[styles.authorityText, isCentral ? styles.centralText : styles.stateText]}>
              {isCentral ? t('filterCentral', 'Central Govt') : t('filterKarnataka', 'Karnataka State')}
            </Text>
          </View>

          {isMatched && (
            <View style={styles.eligiblePill}>
              <Ionicons name="checkmark-circle" size={12} color={colors.status.healthy.indicator} />
              <Text style={styles.eligibleText}>Eligible</Text>
            </View>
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

      {/* Scheme Name */}
      <Text style={styles.schemeTitle} numberOfLines={2}>
        {displayName}
      </Text>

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
    backgroundColor: '#FFF3CC',
    ...shadows.card,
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
    marginTop: 2,
    marginBottom: spacing.sm,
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
