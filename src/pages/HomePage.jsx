import React from 'react';
import {
  ScrollView,
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  RefreshControl,
  Image,
  Modal,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import colors from '../constants/colors';
import { spacing, borderRadius, typography, shadows } from '../constants/layout';
import { globalStyles } from '../styles/globalStyles';
import AppButton from '../components/common/AppButton';
import AppCard from '../components/common/AppCard';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../context/LanguageContext';
import { evaluateHivesTelemetry } from '../services/temperatureAlertService';
import { evaluateHarvestSuggestions, notifyHarvestSuggestion } from '../services/harvestSuggestionService';
import { playEmergencyBuzzer, stopEmergencyBuzzer } from '../services/nativeAudioBridge';
import { getHiveMaintenanceStatus } from '../services/maintenanceService';
import { isHiveSensorLive } from '../services/sensorService';
import { FriendlyBee } from '../components/illustrations/FriendlyBee';
import { HoneyJarIllustration } from '../components/illustrations/HoneyJarIllustration';
import { BeehiveIllustration } from '../components/illustrations/BeehiveIllustration';
import { HoneycombPattern } from '../components/illustrations/HoneycombPattern';

// Module-level set so switching tabs (Home <-> Apiary) never re-triggers an acknowledged alarm
const acknowledgedCriticalHiveIds = new Set();

export function HomePage({
  stats,
  hives = [],
  batches = [],
  loading = false,
  error = null,
  onRefresh,
  onNavigateToTab,
  onOpenRecordHarvest,
}) {
  const { user, currentUser } = useAuth();
  const { t } = useLanguage();
  const [refreshing, setRefreshing] = React.useState(false);

  // In-app Emergency Temperature Alert state (for immediate visibility when temp >= 28°C)
  const [emergencyAlert, setEmergencyAlert] = React.useState(null);
  const alertedHiveTempsRef = React.useRef({});

  // 1. Evaluate Temperature State Transitions & Trigger Phone + In-App Emergency Alerts (live paired sensor hives only)
  React.useEffect(() => {
    const realHives = hives.filter((h) => isHiveSensorLive(h));
    if (user?.uid && realHives.length > 0) {
      // Clear acknowledgement once a hive returns to the normal brood nest band (33.0°C - 33.8°C)
      for (const h of realHives) {
        if (typeof h.temperature === 'number' && h.temperature >= 33.0 && h.temperature <= 33.8) {
          acknowledgedCriticalHiveIds.delete(h.id);
        }
      }

      const unacknowledgedHives = realHives.filter(
        (h) => !acknowledgedCriticalHiveIds.has(h.id)
      );

      if (unacknowledgedHives.length > 0) {
        evaluateHivesTelemetry(user.uid, unacknowledgedHives)
          .then((alerts) => {
            const critical = Array.isArray(alerts)
              ? alerts.find((a) => a.type === 'temp_high' || a.type === 'temp_low' || a.severity === 'critical')
              : null;
            if (critical && !acknowledgedCriticalHiveIds.has(critical.hiveId)) {
              const isLow = critical.type === 'temp_low';
              playEmergencyBuzzer();
              setEmergencyAlert({
                hiveId: critical.hiveId || null,
                hiveName: critical.hiveName || 'Hive Colony',
                temperature: critical.temperature,
                isLow,
                message: critical.message,
              });
            }
          })
          .catch((err) =>
            console.log('[HomePage] Telemetry evaluation notice:', err?.message)
          );
      }

      // Also pop up immediate in-app emergency alert + buzzer if an unacknowledged live hive goes > 35.0°C or < 32.0°C
      for (const h of unacknowledgedHives) {
        if (typeof h.temperature === 'number' && (h.temperature > 35.0 || h.temperature < 32.0)) {
          const prevTemp = alertedHiveTempsRef.current[h.id];
          const wasNormal = prevTemp === undefined || (prevTemp >= 32.0 && prevTemp <= 35.0);
          if (wasNormal) {
            const isLow = h.temperature < 32.0;
            alertedHiveTempsRef.current[h.id] = h.temperature;
            playEmergencyBuzzer();
            setEmergencyAlert({
              hiveId: h.id,
              hiveName: h.name || 'Hive Colony',
              temperature: h.temperature,
              isLow,
              message: isLow
                ? `Internal temperature dropped below 32.0°C to ${h.temperature.toFixed(1)}°C. Check cluster strength and reduce entrance.`
                : `Internal temperature rose above 35.0°C to ${h.temperature.toFixed(1)}°C. Inspect shade & ventilation immediately.`,
            });
            break;
          }
          alertedHiveTempsRef.current[h.id] = h.temperature;
        } else if (typeof h.temperature === 'number' && h.temperature >= 33.0 && h.temperature <= 33.8) {
          alertedHiveTempsRef.current[h.id] = h.temperature;
        }
      }
    } else {
      alertedHiveTempsRef.current = {};
      stopEmergencyBuzzer();
      Promise.resolve().then(() => setEmergencyAlert(null));
    }
  }, [user?.uid, hives, stats?.hasSensorReadings]);

  const harvestedHiveIds = React.useMemo(() => {
    const ids = new Set();
    batches.forEach((b) => {
      if (b.hiveId) ids.add(b.hiveId);
      if (Array.isArray(b.sourceHiveIds)) {
        b.sourceHiveIds.forEach((id) => {
          if (id) ids.add(id);
        });
      }
    });
    return ids;
  }, [batches]);

  const activeColonies = React.useMemo(
    () => hives.filter((h) => !harvestedHiveIds.has(h.id)),
    [hives, harvestedHiveIds]
  );

  const realActiveColonies = React.useMemo(
    () => activeColonies.filter((h) => !h.isDemo),
    [activeColonies]
  );

  const pairedSensorColonies = React.useMemo(
    () => realActiveColonies.filter((h) => isHiveSensorLive(h)),
    [realActiveColonies]
  );

  // 2. Evaluate Harvest Suggestions for Specific Real Active Hive Boxes
  const harvestSuggestions = React.useMemo(() => {
    return evaluateHarvestSuggestions(realActiveColonies, batches);
  }, [realActiveColonies, batches]);

  // Track notified suggestions to prevent repeated phone buzzes
  const notifiedSuggestionsRef = React.useRef(new Set());
  React.useEffect(() => {
    harvestSuggestions.forEach((sugg) => {
      if (!notifiedSuggestionsRef.current.has(sugg.hiveId)) {
        notifiedSuggestionsRef.current.add(sugg.hiveId);
        notifyHarvestSuggestion(sugg);
      }
    });
  }, [harvestSuggestions]);

  // 3. Detect any Paired Sensor Hives in Active Alert or Needing Inspection
  const criticalTempHive = React.useMemo(() => {
    return pairedSensorColonies.find(
      (h) => typeof h.temperature === 'number' && (h.temperature > 35.0 || h.temperature < 32.0)
    );
  }, [pairedSensorColonies]);

  const dueInspectionHive = React.useMemo(() => {
    for (const h of realActiveColonies) {
      const status = getHiveMaintenanceStatus(h);
      if (status?.isInspectionDue) return h;
    }
    return null;
  }, [realActiveColonies]);

  // Compute healthy vs attention counts across active colonies
  const { healthyCount, attentionCount } = React.useMemo(() => {
    let healthy = 0;
    let attention = 0;
    activeColonies.forEach((h) => {
      const st = (h.status || 'healthy').toLowerCase();
      if (st === 'attention' || st === 'warning' || st === 'critical') {
        attention++;
      } else {
        healthy++;
      }
    });
    return { healthyCount: healthy, attentionCount: attention };
  }, [activeColonies]);

  const handleRefresh = React.useCallback(async () => {
    setRefreshing(true);
    if (onRefresh) {
      await onRefresh();
    }
    setRefreshing(false);
  }, [onRefresh]);

  const beekeeperName = currentUser?.name || 'Beekeeper';
  const apiaryName = currentUser?.apiaryName || 'Cauvery Honey Farm';
  const hasHives = (stats?.totalHives || 0) > 0;

  return (
    <ScrollView
      style={globalStyles.screenContainer}
      contentContainerStyle={styles.contentContainer}
      showsVerticalScrollIndicator={false}
      refreshControl={
        <RefreshControl
          refreshing={refreshing || loading}
          onRefresh={handleRefresh}
          tintColor={colors.primaryDark}
          colors={[colors.primaryDark]}
        />
      }
    >
      {/* 1. Warm Hero Welcome Section with Friendly Bee Illustration */}
      <View style={styles.heroBanner}>
        {/* Decorative subtle honeycomb pattern in background */}
        <View style={styles.heroPatternWrapper} pointerEvents="none">
          <HoneycombPattern width={160} height={100} opacity={0.35} />
        </View>

        <View style={styles.heroTopRow}>
          <View style={styles.heroIdentity}>
            <View style={styles.apiaryTag}>
              <Ionicons name="leaf" size={11} color={colors.sage} />
              <Text style={styles.apiaryTagText} numberOfLines={1}>
                {apiaryName} • {currentUser?.district || currentUser?.state || 'Karnataka'}
              </Text>
            </View>
            <Text style={styles.greetingTitle}>
              {t('welcome')}, {beekeeperName}
            </Text>
            <Text style={styles.greetingSub}>
              {hasHives ? `${activeColonies.length} active colonies producing raw honey` : 'Welcome to your digital apiary'}
            </Text>
          </View>

          <View style={styles.heroRightArt}>
            <FriendlyBee size={52} showFlightPath={true} />
            <TouchableOpacity
              style={styles.profileAvatarBtn}
              activeOpacity={0.8}
              onPress={() => onNavigateToTab && onNavigateToTab('profile')}
              accessibilityLabel="View Beekeeper Profile"
            >
              {currentUser?.photoUrl ? (
                <Image
                  source={{ uri: currentUser.photoUrl }}
                  style={styles.profileAvatarImg}
                />
              ) : (
                <View style={styles.profileAvatarPlaceholder}>
                  <Text style={styles.profileAvatarInitials}>
                    {(beekeeperName || 'BK').slice(0, 2).toUpperCase()}
                  </Text>
                </View>
              )}
            </TouchableOpacity>
          </View>
        </View>
      </View>

      {/* Network / Firestore Error Alert */}
      {error ? (
        <View style={styles.errorAlert}>
          <Ionicons name="alert-circle-outline" size={20} color={colors.status.critical.text} />
          <Text style={styles.errorAlertText}>{error}</Text>
          <TouchableOpacity onPress={handleRefresh} style={styles.retryBtn}>
            <Text style={styles.retryText}>{t('retry')}</Text>
          </TouchableOpacity>
        </View>
      ) : null}

      {/* Critical Temperature Alert Banner */}
      {criticalTempHive && (
        <TouchableOpacity
          style={styles.criticalTempAlertBanner}
          activeOpacity={0.85}
          onPress={() => onNavigateToTab && onNavigateToTab('apiary')}
        >
          <View style={styles.criticalIconBox}>
            <Ionicons name="warning" size={18} color="#FFFFFF" />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.criticalAlertTitle}>
              {criticalTempHive.temperature > 35.0 ? '🚨 High Temperature Emergency' : '❄️ Low Temperature Alert'} — {criticalTempHive.name}
            </Text>
            <Text style={styles.criticalAlertDesc}>
              Internal temp is {criticalTempHive.temperature.toFixed(1)}°C. Check ventilation and shade.
            </Text>
          </View>
          <Ionicons name="chevron-forward" size={16} color={colors.status.critical.text} />
        </TouchableOpacity>
      )}

      {/* Routine Inspection Due Callout */}
      {dueInspectionHive && (
        <TouchableOpacity
          style={styles.inspectionDuePill}
          activeOpacity={0.85}
          onPress={() => onNavigateToTab && onNavigateToTab('apiary')}
        >
          <Ionicons name="clipboard-outline" size={16} color={colors.primaryDark} />
          <Text style={styles.inspectionDueText} numberOfLines={1}>
            Bi-weekly inspection due: <Text style={{ fontWeight: typography.weight.bold }}>{dueInspectionHive.name}</Text>
          </Text>
          <Ionicons name="chevron-forward" size={14} color={colors.textSecondary} />
        </TouchableOpacity>
      )}

      {/* 2. Onboarding Guidance when 0 Hives registered */}
      {!hasHives && !loading && (
        <View style={styles.onboardingCard}>
          <BeehiveIllustration size={70} />
          <Text style={styles.onboardingTitle}>{t('onboardingTitle')}</Text>
          <Text style={styles.onboardingDesc}>{t('onboardingDesc')}</Text>
          <AppButton
            title={t('registerFirstHiveBtn')}
            iconName="add-circle-outline"
            variant="primary"
            size="md"
            onPress={() => onNavigateToTab && onNavigateToTab('apiary')}
            style={styles.onboardingBtn}
          />
        </View>
      )}

      {/* 3. Apiary Overview & Primary Metrics */}
      <View style={styles.statsRow}>
        <AppCard
          elevation="card"
          style={[styles.statCard, styles.statCardSage]}
          onPress={() => onNavigateToTab && onNavigateToTab('apiary')}
        >
          <View style={styles.statHeaderRow}>
            <View style={[styles.statIconBox, { backgroundColor: '#D4E6C9' }]}>
              <Ionicons name="grid" size={18} color={colors.sageDark} />
            </View>
            <View style={styles.statusPillsRow}>
              <View style={styles.healthyPill}>
                <View style={styles.greenDot} />
                <Text style={styles.healthyPillText}>{healthyCount}</Text>
              </View>
              {attentionCount > 0 && (
                <View style={styles.attentionPill}>
                  <View style={styles.amberDot} />
                  <Text style={styles.attentionPillText}>{attentionCount}</Text>
                </View>
              )}
            </View>
          </View>
          <Text style={styles.statValue}>{activeColonies.length}</Text>
          <Text style={styles.statLabel}>{t('registeredHives')}</Text>
          <Text style={styles.statSub}>
            {activeColonies.length === 1 ? '1 active colony' : `${activeColonies.length} active colonies`}
          </Text>
        </AppCard>

        <AppCard
          elevation="card"
          style={[styles.statCard, styles.statCardGold]}
          onPress={() => onNavigateToTab && onNavigateToTab('apiary')}
        >
          <View style={styles.statHeaderRow}>
            <View style={[styles.statIconBox, { backgroundColor: '#FFE8A3' }]}>
              <Ionicons name="cube" size={18} color={colors.primaryDark} />
            </View>
            <View style={styles.trendPill}>
              <Ionicons name="trending-up" size={12} color={colors.sage} />
              <Text style={styles.trendPillText}>Accumulating</Text>
            </View>
          </View>
          <Text style={[styles.statValue, { color: colors.primaryDark }]}>
            {stats?.totalHarvestedKg || '0.0'} <Text style={styles.unitText}>kg</Text>
          </Text>
          <Text style={styles.statLabel}>{t('totalHarvested')}</Text>
          <Text style={styles.statSub}>
            {stats?.activeBatchesCount || 0} certified lots recorded
          </Text>
        </AppCard>
      </View>

      {/* 5. Harvest Inspection Suggestion for Specific Hive Box */}
      {harvestSuggestions.length > 0 && (
        <AppCard
          elevation="card"
          style={styles.harvestSuggestionCard}
          onPress={() => onNavigateToTab && onNavigateToTab('apiary')}
        >
          <View style={styles.suggestionHeaderRow}>
            <View style={styles.suggestionArtWrapper}>
              <HoneyJarIllustration size={42} />
            </View>
            <View style={{ flex: 1 }}>
              <View style={styles.boxTag}>
                <Text style={styles.boxTagText}>
                  BOX {harvestSuggestions[0].hiveName.toUpperCase()}
                </Text>
              </View>
              <Text style={styles.suggestionTitle}>
                Harvest Inspection Recommended
              </Text>
            </View>
            <View style={styles.gainBadge}>
              <Text style={styles.gainBadgeText}>+{harvestSuggestions[0].netGainKg} kg</Text>
            </View>
          </View>

          <Text style={styles.suggestionDesc}>
            {harvestSuggestions[0].hiveName} ({harvestSuggestions[0].yardLocation}) reached {harvestSuggestions[0].currentWeightKg} kg with steady +{harvestSuggestions[0].netGainKg} kg accumulation. Check honey supers for 80%+ capped comb.
          </Text>

          <View style={styles.suggestionFooterRow}>
            <Text style={styles.cautionHint}>
              *Verify frames before extraction
            </Text>
            <TouchableOpacity
              style={styles.suggestionActionBtn}
              onPress={() => {
                if (onOpenRecordHarvest) onOpenRecordHarvest();
                else if (onNavigateToTab) onNavigateToTab('apiary');
              }}
            >
              <Text style={styles.suggestionActionText}>Log Extraction</Text>
              <Ionicons name="arrow-forward" size={13} color={colors.primaryDark} />
            </TouchableOpacity>
          </View>
        </AppCard>
      )}

      {/* 6. Prominent Action Banner: Record Honey Harvest */}
      <TouchableOpacity
        style={styles.recordHarvestBigBtn}
        activeOpacity={0.88}
        onPress={() => {
          if (onOpenRecordHarvest) {
            onOpenRecordHarvest();
          } else if (onNavigateToTab) {
            onNavigateToTab('apiary');
          }
        }}
      >
        <View style={styles.recordHarvestIconCircle}>
          <Ionicons name="cube" size={24} color="#FFFFFF" />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={styles.recordHarvestBtnTitle}>{t('recordHarvestBtn')}</Text>
          <Text style={styles.recordHarvestBtnSub}>
            Log honey extracted from your hives to generate verifiable QR tags
          </Text>
        </View>
        <Ionicons name="arrow-forward" size={20} color="#FFFFFF" />
      </TouchableOpacity>

      {/* 7. Smart Hive IoT Telemetry & Weight Summary (Zero fake data) */}
      <View style={styles.sensorSection}>
        <View style={styles.sectionHeaderRow}>
          <Text style={styles.sectionHeader}>{t('sensorStatus')}</Text>
          <View style={styles.liveIndicatorBadge}>
            <View
              style={[
                styles.liveDot,
                { backgroundColor: stats?.hasSensorReadings ? colors.status.healthy.indicator : colors.textMuted },
              ]}
            />
            <Text style={styles.liveIndicatorText}>
              {stats?.hasSensorReadings ? t('liveTelemetry') : t('sensorNotConnected')}
            </Text>
          </View>
        </View>

        {stats?.hasSensorReadings ? (
          <View style={styles.sensorCard}>
            <View style={styles.sensorMetricRow}>
              {/* Colony Biomass / Scale Weight */}
              <View style={styles.sensorMetric}>
                <View style={[styles.metricIconWrap, { backgroundColor: colors.sageLight }]}>
                  <Ionicons name="speedometer-outline" size={18} color={colors.sage} />
                </View>
                <View>
                  <Text style={styles.sensorMetricValue}>
                    {stats?.avgWeight ? `${stats.avgWeight} kg` : '-- kg'}
                  </Text>
                  <Text style={styles.sensorMetricLabel}>Scale Weight</Text>
                </View>
              </View>

              <View style={styles.sensorMetricDivider} />

              {/* Brood Temperature */}
              <View style={styles.sensorMetric}>
                <View style={[styles.metricIconWrap, { backgroundColor: colors.accentSoft }]}>
                  <Ionicons name="thermometer-outline" size={18} color={colors.primaryDark} />
                </View>
                <View>
                  <Text style={styles.sensorMetricValue}>
                    {stats?.avgTemperature ? `${stats.avgTemperature} °C` : '-- °C'}
                  </Text>
                  <Text style={styles.sensorMetricLabel}>{t('avgTemperature')}</Text>
                </View>
              </View>
            </View>

            {!stats?.avgWeight && typeof stats?.latestRawLoadCell === 'number' && (
              <View
                style={{
                  marginTop: spacing.sm,
                  paddingTop: spacing.sm,
                  borderTopWidth: 1,
                  borderTopColor: colors.surfaceBorder,
                  flexDirection: 'row',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                }}
              >
                <Text style={styles.sensorMetricLabel}>Load Cell Raw Reading</Text>
                <Text style={styles.sensorMetricValue}>{stats.latestRawLoadCell} raw ADC counts</Text>
              </View>
            )}
          </View>
        ) : (
          <View style={styles.sensorNoticeCard}>
            <View style={styles.sensorNoticeHeader}>
              <Ionicons name="hardware-chip-outline" size={20} color={colors.primaryDark} />
              <Text style={styles.sensorNoticeTitle}>{t('sensorNotConnected')}</Text>
            </View>
            <Text style={styles.sensorNoticeText}>
              Pair an ESP32 + HX711 scale to stream live colony weight and brood telemetry.
            </Text>
          </View>
        )}
      </View>

      {/* 8. Honey Traceability & QR Verification Banner */}
      <AppCard
        elevation="card"
        style={styles.traceabilityCard}
        onPress={() => onNavigateToTab && onNavigateToTab('apiary')}
      >
        <View style={styles.traceabilityHeader}>
          <View style={styles.traceabilityIconBox}>
            <Ionicons name="qr-code-outline" size={22} color={colors.primaryDark} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.traceabilityTitle}>Honey Traceability & QR Tags</Text>
            <Text style={styles.traceabilitySub}>Consumer-verifiable harvest certificates</Text>
          </View>
          <Ionicons name="chevron-forward" size={18} color={colors.textSecondary} />
        </View>
      </AppCard>

      {/* In-App Emergency Temperature Alert Modal */}
      <Modal
        visible={Boolean(emergencyAlert)}
        transparent={true}
        animationType="fade"
        onRequestClose={() => {
          stopEmergencyBuzzer();
          setEmergencyAlert(null);
        }}
      >
        <View style={styles.emergencyOverlay}>
          <View style={styles.emergencyModalCard}>
            <View style={styles.emergencyHeaderBand}>
              <View style={styles.emergencyLivePill}>
                <View style={styles.emergencyLiveDot} />
                <Text style={styles.emergencyLiveText}>ALARM ACTIVE</Text>
              </View>
              <Ionicons name="thermometer" size={20} color="#FFFFFF" />
            </View>

            <View style={styles.emergencyBody}>
              <View style={styles.emergencyIconCircle}>
                <Ionicons name="warning" size={32} color="#DC2626" />
              </View>

              <Text style={styles.emergencyBadgeText}>
                {emergencyAlert?.isLow ? 'LOW HIVE TEMPERATURE' : 'HIGH HIVE TEMPERATURE'}
              </Text>
              <Text style={styles.emergencyHiveTitle}>{emergencyAlert?.hiveName}</Text>

              {typeof emergencyAlert?.temperature === 'number' && (
                <View style={styles.emergencyTempBox}>
                  <Text style={styles.emergencyTempValue}>
                    {emergencyAlert.temperature.toFixed(1)}°C
                  </Text>
                  <Text style={styles.emergencyTempLimit}>
                    {emergencyAlert?.isLow ? 'Minimum Threshold: 32.0°C' : 'Maximum Threshold: 35.0°C'}
                  </Text>
                </View>
              )}

              <Text style={styles.emergencyMessage}>{emergencyAlert?.message}</Text>

              <View style={styles.emergencyActionsCol}>
                <TouchableOpacity
                  style={styles.emergencyInspectBtn}
                  onPress={() => {
                    if (emergencyAlert?.hiveId) {
                      acknowledgedCriticalHiveIds.add(emergencyAlert.hiveId);
                    }
                    hives.forEach((h) => {
                      if (typeof h.temperature === 'number' && (h.temperature > 35.0 || h.temperature < 32.0)) {
                        acknowledgedCriticalHiveIds.add(h.id);
                      }
                    });
                    stopEmergencyBuzzer();
                    setEmergencyAlert(null);
                    if (onNavigateToTab) onNavigateToTab('apiary');
                  }}
                  activeOpacity={0.85}
                >
                  <Ionicons name="checkmark-circle-outline" size={18} color="#FFFFFF" />
                  <Text style={styles.emergencyInspectText}>Inspect Colony</Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={styles.emergencyDismissBtn}
                  onPress={() => {
                    if (emergencyAlert?.hiveId) {
                      acknowledgedCriticalHiveIds.add(emergencyAlert.hiveId);
                    }
                    hives.forEach((h) => {
                      if (typeof h.temperature === 'number' && (h.temperature > 35.0 || h.temperature < 32.0)) {
                        acknowledgedCriticalHiveIds.add(h.id);
                      }
                    });
                    stopEmergencyBuzzer();
                    setEmergencyAlert(null);
                  }}
                  activeOpacity={0.8}
                >
                  <Text style={styles.emergencyDismissText}>Silence Alarm</Text>
                </TouchableOpacity>
              </View>
            </View>
          </View>
        </View>
      </Modal>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  contentContainer: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    paddingBottom: spacing.xxxl + 24,
  },
  heroBanner: {
    backgroundColor: colors.backgroundSecondary,
    borderRadius: borderRadius.xl,
    padding: spacing.lg,
    marginBottom: spacing.lg,
    borderWidth: 1,
    borderColor: colors.softAmber,
    overflow: 'hidden',
    position: 'relative',
    ...shadows.card,
  },
  heroPatternWrapper: {
    position: 'absolute',
    right: -20,
    top: -10,
    opacity: 0.4,
  },
  heroTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  heroIdentity: {
    flex: 1,
    paddingRight: spacing.sm,
  },
  apiaryTag: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surface,
    paddingHorizontal: spacing.sm,
    paddingVertical: 3,
    borderRadius: borderRadius.sm,
    alignSelf: 'flex-start',
    marginBottom: spacing.xs,
    gap: 4,
    borderWidth: 1,
    borderColor: colors.surfaceBorder,
  },
  apiaryTagText: {
    fontSize: typography.size.xs - 1,
    fontWeight: typography.weight.bold,
    color: colors.textSecondary,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  greetingTitle: {
    fontSize: typography.size.xxl,
    fontWeight: typography.weight.bold,
    color: colors.textPrimary,
    letterSpacing: -0.5,
  },
  greetingSub: {
    fontSize: typography.size.xs + 1,
    color: colors.textSecondary,
    marginTop: 2,
  },
  heroRightArt: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xs,
  },
  profileAvatarBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: colors.surface,
    borderWidth: 1.5,
    borderColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
    ...shadows.sm,
  },
  profileAvatarImg: {
    width: '100%',
    height: '100%',
    resizeMode: 'cover',
  },
  profileAvatarPlaceholder: {
    width: '100%',
    height: '100%',
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  profileAvatarInitials: {
    fontSize: typography.size.sm,
    fontWeight: typography.weight.bold,
    color: '#FFFDF7',
  },
  errorAlert: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.status.critical.bg,
    borderColor: colors.status.critical.border,
    borderWidth: 1,
    borderRadius: borderRadius.md,
    padding: spacing.sm,
    marginBottom: spacing.md,
    gap: spacing.xs,
  },
  errorAlertText: {
    fontSize: typography.size.xs,
    color: colors.status.critical.text,
    flex: 1,
  },
  retryBtn: {
    paddingHorizontal: spacing.sm,
    paddingVertical: 2,
  },
  retryText: {
    fontSize: typography.size.xs,
    fontWeight: typography.weight.bold,
    color: colors.status.critical.text,
  },
  criticalTempAlertBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.status.critical.bg,
    borderColor: colors.status.critical.border,
    borderWidth: 1.5,
    borderRadius: borderRadius.lg,
    padding: spacing.md,
    marginBottom: spacing.md,
    gap: spacing.sm,
    ...shadows.sm,
  },
  criticalIconBox: {
    width: 32,
    height: 32,
    borderRadius: borderRadius.sm,
    backgroundColor: colors.status.critical.text,
    alignItems: 'center',
    justifyContent: 'center',
  },
  criticalAlertTitle: {
    fontSize: typography.size.xs + 1,
    fontWeight: typography.weight.bold,
    color: colors.status.critical.text,
  },
  criticalAlertDesc: {
    fontSize: typography.size.xs,
    color: colors.textSecondary,
    marginTop: 2,
  },
  inspectionDuePill: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.accentSoft,
    borderColor: colors.softAmber,
    borderWidth: 1,
    borderRadius: borderRadius.md,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.md,
    marginBottom: spacing.md,
    gap: spacing.sm,
  },
  inspectionDueText: {
    fontSize: typography.size.xs,
    color: colors.textPrimary,
    flex: 1,
  },
  harvestSuggestionCard: {
    backgroundColor: colors.surface,
    borderColor: colors.softAmber,
    borderWidth: 1.5,
    borderRadius: borderRadius.lg,
    padding: spacing.md,
    marginBottom: spacing.md,
    ...shadows.card,
  },
  suggestionHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: spacing.xs,
    gap: spacing.sm,
  },
  suggestionArtWrapper: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  boxTag: {
    alignSelf: 'flex-start',
    backgroundColor: colors.accentSoft,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
    marginBottom: 2,
    borderWidth: 1,
    borderColor: colors.softAmber,
  },
  boxTagText: {
    fontSize: 9,
    fontWeight: typography.weight.bold,
    color: colors.primaryDark,
    letterSpacing: 0.5,
  },
  suggestionTitle: {
    fontSize: typography.size.sm,
    fontWeight: typography.weight.bold,
    color: colors.textPrimary,
  },
  gainBadge: {
    backgroundColor: colors.primaryDark,
    paddingHorizontal: spacing.sm,
    paddingVertical: 4,
    borderRadius: borderRadius.sm,
  },
  gainBadgeText: {
    fontSize: typography.size.xs,
    fontWeight: typography.weight.bold,
    color: '#FFFFFF',
  },
  suggestionDesc: {
    fontSize: typography.size.xs,
    color: colors.textSecondary,
    lineHeight: 18,
    marginVertical: spacing.xs,
  },
  suggestionFooterRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: spacing.xs,
    paddingTop: spacing.xs,
    borderTopWidth: 1,
    borderTopColor: colors.surfaceBorder,
  },
  cautionHint: {
    fontSize: 10,
    color: colors.sage,
    fontStyle: 'italic',
    flex: 1,
  },
  suggestionActionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingVertical: 4,
    paddingHorizontal: spacing.sm,
    backgroundColor: colors.accentSoft,
    borderRadius: borderRadius.sm,
    borderWidth: 1,
    borderColor: colors.softAmber,
  },
  suggestionActionText: {
    fontSize: typography.size.xs,
    fontWeight: typography.weight.bold,
    color: colors.primaryDark,
  },
  onboardingCard: {
    backgroundColor: colors.surface,
    borderRadius: borderRadius.xl,
    padding: spacing.lg,
    borderWidth: 1,
    borderColor: colors.softAmber,
    marginBottom: spacing.lg,
    alignItems: 'center',
    ...shadows.card,
  },
  onboardingTitle: {
    fontSize: typography.size.md,
    fontWeight: typography.weight.bold,
    color: colors.textPrimary,
    textAlign: 'center',
    marginTop: spacing.sm,
  },
  onboardingDesc: {
    fontSize: typography.size.xs + 1,
    color: colors.textSecondary,
    textAlign: 'center',
    marginTop: 4,
    marginBottom: spacing.md,
    lineHeight: 18,
  },
  onboardingBtn: {
    width: '100%',
  },
  statsRow: {
    flexDirection: 'row',
    gap: spacing.md,
    marginBottom: spacing.md,
  },
  statCard: {
    flex: 1,
    padding: spacing.md,
  },
  statCardSage: {
    backgroundColor: '#EBF4E5',
    borderColor: '#C5DAB8',
  },
  statCardGold: {
    backgroundColor: '#FFF3CC',
    borderColor: colors.softAmber,
  },
  statHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: spacing.sm,
  },
  statIconBox: {
    width: 34,
    height: 34,
    borderRadius: borderRadius.md,
    backgroundColor: colors.backgroundSecondary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  statusPillsRow: {
    flexDirection: 'row',
    gap: 4,
  },
  healthyPill: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.status.healthy.bg,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: borderRadius.full,
    gap: 3,
  },
  greenDot: {
    width: 5,
    height: 5,
    borderRadius: 3,
    backgroundColor: colors.status.healthy.indicator,
  },
  healthyPillText: {
    fontSize: 10,
    fontWeight: typography.weight.bold,
    color: colors.status.healthy.text,
  },
  attentionPill: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.status.attention.bg,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: borderRadius.full,
    gap: 3,
  },
  amberDot: {
    width: 5,
    height: 5,
    borderRadius: 3,
    backgroundColor: colors.status.attention.indicator,
  },
  attentionPillText: {
    fontSize: 10,
    fontWeight: typography.weight.bold,
    color: colors.status.attention.text,
  },
  trendPill: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.sageLight,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: borderRadius.full,
    gap: 3,
  },
  trendPillText: {
    fontSize: 9,
    fontWeight: typography.weight.bold,
    color: colors.sage,
  },
  statValue: {
    fontSize: typography.size.xxl,
    fontWeight: typography.weight.bold,
    color: colors.textPrimary,
  },
  unitText: {
    fontSize: typography.size.sm,
    color: colors.textSecondary,
    fontWeight: typography.weight.medium,
  },
  statLabel: {
    fontSize: typography.size.xs + 1,
    fontWeight: typography.weight.semibold,
    color: colors.textPrimary,
    marginTop: 2,
  },
  statSub: {
    fontSize: typography.size.xs - 1,
    color: colors.textSecondary,
    marginTop: 2,
  },
  recordHarvestBigBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.primary,
    borderRadius: borderRadius.xl,
    padding: spacing.md + 2,
    gap: spacing.md,
    marginBottom: spacing.lg,
    ...shadows.card,
  },
  recordHarvestIconCircle: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: 'rgba(255, 255, 255, 0.25)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  recordHarvestBtnTitle: {
    fontSize: typography.size.md,
    fontWeight: typography.weight.bold,
    color: '#FFFFFF',
  },
  recordHarvestBtnSub: {
    fontSize: typography.size.xs,
    color: 'rgba(255, 255, 255, 0.9)',
    marginTop: 2,
    lineHeight: 15,
  },
  sensorSection: {
    marginBottom: spacing.lg,
  },
  sectionHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: spacing.xs + 2,
  },
  sectionHeader: {
    fontSize: typography.size.sm + 1,
    fontWeight: typography.weight.bold,
    color: colors.textPrimary,
  },
  liveIndicatorBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  liveDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  liveIndicatorText: {
    fontSize: typography.size.xs - 1,
    color: colors.textSecondary,
    fontWeight: typography.weight.medium,
  },
  sensorCard: {
    backgroundColor: colors.surface,
    borderRadius: borderRadius.lg,
    borderWidth: 1,
    borderColor: colors.surfaceBorder,
    padding: spacing.md,
    ...shadows.card,
  },
  sensorMetricRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  sensorMetric: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs + 2,
  },
  metricIconWrap: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sensorMetricDivider: {
    width: 1,
    height: 36,
    backgroundColor: colors.surfaceBorder,
    marginHorizontal: spacing.xs,
  },
  sensorMetricValue: {
    fontSize: typography.size.xl,
    fontWeight: typography.weight.bold,
    color: colors.textPrimary,
  },
  sensorMetricLabel: {
    fontSize: typography.size.xs - 2,
    color: colors.textSecondary,
  },
  sensorNoticeCard: {
    backgroundColor: '#FDF1EA',
    borderRadius: borderRadius.lg,
    borderWidth: 1,
    borderColor: '#F3D3C1',
    padding: spacing.md,
  },
  sensorNoticeHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    marginBottom: 4,
  },
  sensorNoticeTitle: {
    fontSize: typography.size.sm,
    fontWeight: typography.weight.bold,
    color: colors.textPrimary,
  },
  sensorNoticeText: {
    fontSize: typography.size.xs,
    color: colors.textSecondary,
    lineHeight: 16,
  },
  traceabilityCard: {
    marginBottom: spacing.md,
    padding: spacing.md,
    backgroundColor: '#FFF6DC',
    borderColor: colors.softAmber,
  },
  traceabilityHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  traceabilityIconBox: {
    width: 40,
    height: 40,
    borderRadius: borderRadius.md,
    backgroundColor: '#FFE8A3',
    alignItems: 'center',
    justifyContent: 'center',
  },
  traceabilityTitle: {
    fontSize: typography.size.sm + 1,
    fontWeight: typography.weight.bold,
    color: colors.textPrimary,
  },
  traceabilitySub: {
    fontSize: typography.size.xs,
    color: colors.textSecondary,
    marginTop: 2,
  },
  emergencyOverlay: {
    flex: 1,
    backgroundColor: 'rgba(30, 15, 10, 0.65)',
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: spacing.lg,
  },
  emergencyModalCard: {
    width: '100%',
    maxWidth: 360,
    backgroundColor: '#FFFEF8',
    borderRadius: borderRadius.xxl,
    overflow: 'hidden',
    borderWidth: 1.5,
    borderColor: '#FCA5A5',
    ...shadows.lg,
  },
  emergencyHeaderBand: {
    backgroundColor: '#DC2626',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  emergencyLivePill: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(255,255,255,0.2)',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: borderRadius.full,
    gap: 6,
  },
  emergencyLiveDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: '#FFFFFF',
  },
  emergencyLiveText: {
    fontSize: 10,
    fontWeight: typography.weight.bold,
    color: '#FFFFFF',
    letterSpacing: 0.8,
  },
  emergencyBody: {
    padding: spacing.xl,
    alignItems: 'center',
  },
  emergencyIconCircle: {
    width: 58,
    height: 58,
    borderRadius: 29,
    backgroundColor: '#FEE2E2',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: spacing.sm,
  },
  emergencyBadgeText: {
    fontSize: 11,
    fontWeight: typography.weight.bold,
    color: '#B91C1C',
    letterSpacing: 0.8,
    marginBottom: 4,
  },
  emergencyHiveTitle: {
    fontSize: typography.size.xl,
    fontWeight: typography.weight.bold,
    color: colors.textPrimary,
    textAlign: 'center',
  },
  emergencyTempBox: {
    backgroundColor: '#FEF2F2',
    borderWidth: 1,
    borderColor: '#FECACA',
    borderRadius: borderRadius.xl,
    paddingHorizontal: spacing.xl,
    paddingVertical: spacing.sm + 2,
    alignItems: 'center',
    marginVertical: spacing.md,
  },
  emergencyTempValue: {
    fontSize: 36,
    fontWeight: typography.weight.bold,
    color: '#DC2626',
  },
  emergencyTempLimit: {
    fontSize: typography.size.xs,
    color: '#991B1B',
    fontWeight: typography.weight.semibold,
    marginTop: 2,
  },
  emergencyMessage: {
    fontSize: typography.size.sm,
    color: colors.textSecondary,
    textAlign: 'center',
    lineHeight: 20,
    marginBottom: spacing.lg,
  },
  emergencyActionsCol: {
    gap: spacing.sm,
    width: '100%',
  },
  emergencyInspectBtn: {
    width: '100%',
    paddingVertical: 14,
    borderRadius: borderRadius.lg,
    backgroundColor: '#DC2626',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  emergencyInspectText: {
    fontSize: typography.size.md,
    fontWeight: typography.weight.bold,
    color: '#FFFFFF',
  },
  emergencyDismissBtn: {
    width: '100%',
    paddingVertical: 10,
    borderRadius: borderRadius.lg,
    alignItems: 'center',
  },
  emergencyDismissText: {
    fontSize: typography.size.sm,
    fontWeight: typography.weight.semibold,
    color: colors.textSecondary,
  },
});

export default HomePage;
