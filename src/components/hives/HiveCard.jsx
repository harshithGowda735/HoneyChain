import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import colors from '../../constants/colors';
import { spacing, borderRadius, typography, shadows } from '../../constants/layout';
import AppCard from '../common/AppCard';
import StatusBadge from '../common/StatusBadge';
import { formatTemperature, formatHumidity, formatWeight } from '../../utils/formatSensorValue';
import { getHiveMaintenanceStatus } from '../../services/maintenanceService';

export function HiveCard({ hive, onPress }) {
  if (!hive) return null;

  const hasPairedSensor = Boolean(String(hive.sensorDeviceId || hive.deviceId || '').trim());
  const hasTemp = hasPairedSensor && typeof hive.temperature === 'number';
  const hasHumidity = hasPairedSensor && typeof hive.humidity === 'number';
  const hasWeight = hasPairedSensor && typeof hive.weight === 'number';

  const isTempCritical = hasTemp && (hive.temperature >= 28.0 || hive.temperature <= 18.0);
  const maintenance = getHiveMaintenanceStatus(hive);

  return (
    <AppCard
      elevation="card"
      style={styles.card}
      onPress={() => onPress && onPress(hive)}
      activeOpacity={0.82}
    >
      {/* Top Header: Icon + Name + Location + Status */}
      <View style={styles.topRow}>
        <View style={styles.titleArea}>
          <View style={styles.hiveIconWrap}>
            <Ionicons name="cube" size={18} color={colors.primaryDark} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.nameText} numberOfLines={1}>
              {hive.name}
            </Text>
            <View style={styles.locationRow}>
              <Ionicons name="location-outline" size={12} color={colors.textSecondary} />
              <Text style={styles.yardText} numberOfLines={1}>
                {hive.location || hive.yard || 'Apiary Yard'}
              </Text>
            </View>
          </View>
        </View>

        <StatusBadge status={hive.status || 'healthy'} size="sm" />
      </View>

      {/* Routine Inspection Notice if Due */}
      {maintenance?.isInspectionDue && (
        <View style={styles.maintenanceNotice}>
          <Ionicons name="clipboard-outline" size={13} color={colors.primaryDark} />
          <Text style={styles.maintenanceNoticeText} numberOfLines={1}>
            Bi-weekly inspection recommended
          </Text>
        </View>
      )}

      {/* Sensor Readings Grid */}
      <View style={styles.telemetryContainer}>
        {/* Scale Weight (Primary Beekeeper Metric) */}
        <View style={styles.telemetryItem}>
          <View style={styles.telemetryLabelRow}>
            <Ionicons name="scale-outline" size={13} color={colors.sage} />
            <Text style={styles.telemetryLabel}>Weight</Text>
          </View>
          <Text style={[styles.telemetryValue, { color: colors.textPrimary }]}>
            {hasWeight ? formatWeight(hive.weight) : '--'}
          </Text>
        </View>

        <View style={styles.telemetryDivider} />

        {/* Brood Temperature */}
        <View style={[styles.telemetryItem, isTempCritical && styles.telemetryItemAlert]}>
          <View style={styles.telemetryLabelRow}>
            <Ionicons
              name={isTempCritical ? 'warning' : 'thermometer-outline'}
              size={13}
              color={isTempCritical ? colors.status.critical.text : colors.primaryDark}
            />
            <Text style={[styles.telemetryLabel, isTempCritical && { color: colors.status.critical.text, fontWeight: 'bold' }]}>
              {isTempCritical ? 'ALERT' : 'Temp'}
            </Text>
          </View>
          <Text style={[styles.telemetryValue, { color: isTempCritical ? colors.status.critical.text : colors.primaryDark }]}>
            {hasTemp ? formatTemperature(hive.temperature) : '--'}
          </Text>
        </View>

        <View style={styles.telemetryDivider} />

        {/* Humidity */}
        <View style={styles.telemetryItem}>
          <View style={styles.telemetryLabelRow}>
            <Ionicons name="water-outline" size={13} color={colors.sensor.humidity} />
            <Text style={styles.telemetryLabel}>Humidity</Text>
          </View>
          <Text style={[styles.telemetryValue, { color: colors.textSecondary }]}>
            {hasHumidity ? formatHumidity(hive.humidity) : '--'}
          </Text>
        </View>
      </View>

      {hasPairedSensor && typeof hive.rawLoadCell === 'number' && (
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: spacing.xs, paddingHorizontal: spacing.xs }}>
          <Text style={styles.telemetryLabel}>Load Cell Raw Reading</Text>
          <Text style={[styles.telemetryValue, { fontSize: typography.size.sm }]}>{Math.round(hive.rawLoadCell)}</Text>
        </View>
      )}
    </AppCard>
  );
}

const styles = StyleSheet.create({
  card: {
    padding: spacing.md + 2,
    marginBottom: spacing.md,
    borderRadius: borderRadius.xl,
    borderColor: colors.softAmber,
    backgroundColor: '#FFF3CC',
    ...shadows.card,
  },
  topRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    marginBottom: spacing.sm,
  },
  titleArea: {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 1,
    marginRight: spacing.sm,
    gap: spacing.sm,
  },
  hiveIconWrap: {
    width: 38,
    height: 38,
    borderRadius: borderRadius.md,
    backgroundColor: '#FFE8A3',
    borderWidth: 1,
    borderColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  nameText: {
    fontSize: typography.size.md + 1,
    fontWeight: typography.weight.bold,
    color: colors.textPrimary,
  },
  locationRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 2,
    gap: 3,
  },
  yardText: {
    fontSize: typography.size.xs - 1,
    color: colors.textSecondary,
    flexShrink: 1,
  },
  maintenanceNotice: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.accentSoft,
    borderRadius: borderRadius.sm,
    paddingVertical: 4,
    paddingHorizontal: spacing.sm,
    marginBottom: spacing.sm,
    gap: 5,
    borderWidth: 1,
    borderColor: colors.softAmber,
  },
  maintenanceNoticeText: {
    fontSize: typography.size.xs - 1,
    color: colors.primaryDark,
    fontWeight: typography.weight.medium,
    flex: 1,
  },
  telemetryContainer: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    backgroundColor: colors.surface,
    borderRadius: borderRadius.lg,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.md,
    borderWidth: 1,
    borderColor: '#F1D99A',
  },
  telemetryItem: {
    alignItems: 'center',
    flex: 1,
  },
  telemetryItemAlert: {
    backgroundColor: '#FDF2F2',
    borderRadius: borderRadius.sm,
    paddingVertical: 2,
  },
  telemetryDivider: {
    width: 1,
    height: 28,
    backgroundColor: colors.surfaceBorder,
  },
  telemetryLabelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    marginBottom: 2,
  },
  telemetryLabel: {
    fontSize: 10,
    color: colors.textSecondary,
    fontWeight: typography.weight.medium,
  },
  telemetryValue: {
    fontSize: typography.size.md,
    fontWeight: typography.weight.bold,
    color: colors.textPrimary,
  },
});

export default HiveCard;
