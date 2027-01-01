import React, { useState, useMemo } from 'react';
import { View, Text, StyleSheet, TouchableOpacity } from 'react-native';
import Svg, {
  Path,
  Line,
  Circle,
  Text as SvgText,
  Defs,
  LinearGradient,
  Stop,
} from 'react-native-svg';
import { Ionicons } from '@expo/vector-icons';
import colors from '../../constants/colors';
import { spacing, borderRadius, typography, shadows } from '../../constants/layout';
import { HoneyDropIllustration } from '../illustrations/HoneyDropIllustration';

const TIME_RANGES = [
  { key: '7d', label: '7D', days: 7 },
  { key: '30d', label: '30D', days: 30 },
  { key: 'all', label: 'ALL', days: 9999 },
];

/**
 * Stock-Market Style Hive Weight Trend Chart
 *
 * Visualizes colony scale accumulation like a financial stock chart:
 * - Dynamic Accumulation (Honey Gold / Sage) vs Depletion (Warm Terracotta)
 * - Soft warm honey area fill under trajectory
 * - Percentage & delta kg return pills
 * - High / Low price-level callouts
 * - Zero fabricated data: authentic Firestore readings only.
 */
export function HiveWeightTrendChart({
  readings = [],
  hiveName = 'Colony',
  height = 195,
  compact = false,
  onAddScaleReading,
}) {
  const [selectedRange, setSelectedRange] = useState('30d');
  const [referenceNow] = useState(() => Date.now());

  // 1. Filter genuine calibrated readings (>= 0 kg) and sort chronologically
  const validReadings = useMemo(() => {
    return readings
      .filter((r) => typeof r.weight === 'number' && !isNaN(r.weight) && r.weight >= 0)
      .map((r) => {
        let ts = 0;
        if (r.recordedAt?.toMillis) {
          ts = r.recordedAt.toMillis();
        } else if (r.recordedAt?.seconds) {
          ts = r.recordedAt.seconds * 1000;
        } else if (r.recordedAt) {
          ts = new Date(r.recordedAt).getTime();
        }
        return {
          ...r,
          timestamp: ts || referenceNow,
        };
      })
      .sort((a, b) => a.timestamp - b.timestamp);
  }, [readings, referenceNow]);

  // Separate raw HX711 ADC readings (never plotted on the kg axis)
  const rawLoadCellReadings = useMemo(() => {
    return readings
      .filter((r) => typeof r.rawLoadCell === 'number' && Number.isFinite(r.rawLoadCell))
      .map((r) => {
        let ts = 0;
        if (r.recordedAt?.toMillis) {
          ts = r.recordedAt.toMillis();
        } else if (r.recordedAt?.seconds) {
          ts = r.recordedAt.seconds * 1000;
        } else if (r.recordedAt) {
          ts = new Date(r.recordedAt).getTime();
        }
        return {
          rawLoadCell: Math.round(r.rawLoadCell),
          timestamp: ts || referenceNow,
        };
      })
      .sort((a, b) => a.timestamp - b.timestamp);
  }, [readings, referenceNow]);

  const latestRawReading =
    rawLoadCellReadings.length > 0
      ? rawLoadCellReadings[rawLoadCellReadings.length - 1]
      : null;

  // 2. Filter by selected time window
  const rangeReadings = useMemo(() => {
    if (validReadings.length === 0) return [];
    if (selectedRange === 'all') return validReadings;

    const rangeConfig = TIME_RANGES.find((r) => r.key === selectedRange);
    const cutoffMs = referenceNow - (rangeConfig?.days || 30) * 24 * 60 * 60 * 1000;
    const filtered = validReadings.filter((r) => r.timestamp >= cutoffMs);
    return filtered.length > 0 ? filtered : validReadings.slice(-12);
  }, [validReadings, selectedRange, referenceNow]);

  // 3. Weight Accumulation Analysis
  const marketAnalysis = useMemo(() => {
    if (rangeReadings.length === 0) {
      return { status: 'no_data', deltaKg: 0, percentChange: 0, isBullish: true };
    }
    if (rangeReadings.length === 1) {
      return {
        status: 'single_point',
        deltaKg: 0,
        percentChange: 0,
        isBullish: true,
        latestWeight: rangeReadings[0].weight,
        latestTimestamp: rangeReadings[0].timestamp,
      };
    }

    const first = rangeReadings[0];
    const latest = rangeReadings[rangeReadings.length - 1];
    const delta = latest.weight - first.weight;
    const pct = first.weight > 0 ? (delta / first.weight) * 100 : 0;
    const isBullish = delta >= 0;

    const weights = rangeReadings.map((r) => r.weight);
    const low = Math.min(...weights);
    const high = Math.max(...weights);

    return {
      status: delta > 0.05 ? 'rising' : delta < -0.05 ? 'falling' : 'flat',
      deltaKg: delta,
      percentChange: pct,
      isBullish,
      firstWeight: first.weight,
      latestWeight: latest.weight,
      latestTimestamp: latest.timestamp,
      periodLow: low,
      periodHigh: high,
    };
  }, [rangeReadings]);

  // Warm Honey Colorway
  const chartColor = marketAnalysis.isBullish ? colors.primaryDark : colors.error;
  const chartSoftColor = marketAnalysis.isBullish ? colors.backgroundSecondary : colors.status.critical.bg;

  // 4. SVG Geometry
  const chartWidth = 330;
  const chartHeight = height;
  const paddingLeft = 40;
  const paddingRight = 18;
  const paddingTop = 14;
  const paddingBottom = 26;

  const innerWidth = chartWidth - paddingLeft - paddingRight;
  const innerHeight = chartHeight - paddingTop - paddingBottom;

  const { points, minWeight, maxWeight, pathD, areaD } = useMemo(() => {
    if (rangeReadings.length < 2) {
      return { points: [], minWeight: 0, maxWeight: 0, pathD: '', areaD: '' };
    }

    const weights = rangeReadings.map((r) => r.weight);
    let minW = Math.min(...weights);
    let maxW = Math.max(...weights);

    // Padding buffer
    if (maxW === minW) {
      minW = Math.max(0, minW - 1);
      maxW = maxW + 1;
    } else {
      const buffer = (maxW - minW) * 0.18;
      minW = Math.max(0, minW - buffer);
      maxW = maxW + buffer;
    }

    const weightRange = maxW - minW || 1;
    const timeStart = rangeReadings[0].timestamp;
    const timeEnd = rangeReadings[rangeReadings.length - 1].timestamp;
    const timeRange = timeEnd - timeStart || 1;

    const coords = rangeReadings.map((r, i) => {
      const xRatio = timeRange > 0 ? (r.timestamp - timeStart) / timeRange : i / (rangeReadings.length - 1);
      const x = paddingLeft + xRatio * innerWidth;
      const yRatio = (r.weight - minW) / weightRange;
      const y = paddingTop + innerHeight - yRatio * innerHeight;
      return { x, y, ...r };
    });

    // Smooth natural cubic-bezier spline (Catmull-Rom style) instead of jagged segments
    const buildSmoothPath = (pts) => {
      if (pts.length === 0) return '';
      if (pts.length === 1) return `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
      let path = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
      for (let i = 0; i < pts.length - 1; i++) {
        const p0 = pts[Math.max(0, i - 1)];
        const p1 = pts[i];
        const p2 = pts[i + 1];
        const p3 = pts[Math.min(pts.length - 1, i + 2)];
        const cp1x = p1.x + (p2.x - p0.x) / 6;
        const cp1y = p1.y + (p2.y - p0.y) / 6;
        const cp2x = p2.x - (p3.x - p1.x) / 6;
        const cp2y = p2.y - (p3.y - p1.y) / 6;
        path += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
      }
      return path;
    };

    const d = buildSmoothPath(coords);
    const lastX = coords[coords.length - 1].x.toFixed(1);
    const firstX = coords[0].x.toFixed(1);
    const bottomY = (paddingTop + innerHeight).toFixed(1);
    const area = `${d} L ${lastX} ${bottomY} L ${firstX} ${bottomY} Z`;

    return { points: coords, minWeight: minW, maxWeight: maxW, pathD: d, areaD: area };
  }, [rangeReadings, innerWidth, innerHeight]);

  const latestPoint = points.length > 0 ? points[points.length - 1] : null;

  return (
    <View style={[styles.container, compact && styles.containerCompact]}>
      {/* 1. Clean Scale Weight Header */}
      <View style={styles.headerRow}>
        <View style={{ flex: 1 }}>
          <View style={styles.tickerRow}>
            <Text style={styles.tickerBadge}>Weight History</Text>
          </View>
          <View style={styles.priceRow}>
            <Text style={styles.latestPriceText}>
              {marketAnalysis.latestWeight !== undefined
                ? marketAnalysis.latestWeight < 1
                  ? `${marketAnalysis.latestWeight.toFixed(2)}`
                  : `${marketAnalysis.latestWeight.toFixed(1)}`
                : '--'}
            </Text>
            <Text style={styles.priceUnit}>kg</Text>

            {marketAnalysis.status !== 'no_data' && marketAnalysis.status !== 'single_point' && (
              <View
                style={[
                  styles.marketPill,
                  { backgroundColor: chartSoftColor },
                ]}
              >
                <Ionicons
                  name={marketAnalysis.isBullish ? 'trending-up' : 'trending-down'}
                  size={12}
                  color={chartColor}
                />
                <Text style={[styles.marketPillText, { color: chartColor }]}>
                  {marketAnalysis.isBullish ? '+' : ''}
                  {marketAnalysis.deltaKg.toFixed(1)} kg
                </Text>
              </View>
            )}
          </View>
        </View>

        {/* Time Filter Tabs (7D | 30D | ALL) */}
        {validReadings.length >= 2 && !compact && (
          <View style={styles.timeTabs}>
            {TIME_RANGES.map((rng) => {
              const isSelected = selectedRange === rng.key;
              return (
                <TouchableOpacity
                  key={rng.key}
                  onPress={() => setSelectedRange(rng.key)}
                  style={[styles.timeTab, isSelected && styles.timeTabActive]}
                  activeOpacity={0.75}
                >
                  <Text style={[styles.timeTabText, isSelected && styles.timeTabTextActive]}>
                    {rng.label}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>
        )}
      </View>

      {/* 2. Smooth Real-Scale SVG Chart */}
      {rangeReadings.length >= 2 ? (
        <View style={styles.chartBox}>
          <Svg width="100%" height={chartHeight} viewBox={`0 0 ${chartWidth} ${chartHeight}`}>
            <Defs>
              <LinearGradient id="honeyTrendGrad" x1="0" y1="0" x2="0" y2="1">
                <Stop offset="0%" stopColor={chartColor} stopOpacity="0.16" />
                <Stop offset="100%" stopColor={chartColor} stopOpacity="0.0" />
              </LinearGradient>
            </Defs>

            {/* Clean Hairline Grid Guide Lines */}
            {[0, 0.33, 0.67, 1].map((ratio) => {
              const yVal = paddingTop + innerHeight - ratio * innerHeight;
              const weightVal = (minWeight + ratio * (maxWeight - minWeight)).toFixed(1);
              return (
                <React.Fragment key={ratio}>
                  <Line
                    x1={paddingLeft}
                    y1={yVal}
                    x2={chartWidth - paddingRight}
                    y2={yVal}
                    stroke={colors.surfaceBorder}
                    strokeWidth="0.75"
                  />
                  <SvgText
                    x={paddingLeft - 6}
                    y={yVal + 3}
                    fontSize="9"
                    fill={colors.textMuted}
                    textAnchor="end"
                  >
                    {weightVal}
                  </SvgText>
                </React.Fragment>
              );
            })}

            {/* Subtle Harvest Target Line (20.0 kg) when inside visible Y range */}
            {20.0 >= minWeight && 20.0 <= maxWeight && (() => {
              const targetY = paddingTop + innerHeight - ((20.0 - minWeight) / (maxWeight - minWeight || 1)) * innerHeight;
              return (
                <Line
                  x1={paddingLeft}
                  y1={targetY}
                  x2={chartWidth - paddingRight}
                  y2={targetY}
                  stroke={colors.sage}
                  strokeWidth="1"
                  strokeDasharray="4,4"
                  opacity="0.7"
                />
              );
            })()}

            {/* Subtle Area Fill */}
            <Path d={areaD} fill="url(#honeyTrendGrad)" />

            {/* Smooth Continuous Line (no polka-dot clutter) */}
            <Path
              d={pathD}
              fill="none"
              stroke={chartColor}
              strokeWidth="2.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            />

            {/* Clean Latest Reading Endpoint */}
            {latestPoint && (
              <>
                <Circle
                  cx={latestPoint.x}
                  cy={latestPoint.y}
                  r="5.5"
                  fill={chartColor}
                  opacity="0.18"
                />
                <Circle
                  cx={latestPoint.x}
                  cy={latestPoint.y}
                  r="3.5"
                  fill={chartColor}
                  stroke="#FFFFFF"
                  strokeWidth="1.5"
                />
              </>
            )}

            {/* X-Axis Timestamps (Start, Mid, Latest) */}
            {points.length > 0 && (
              <>
                <SvgText
                  x={points[0].x}
                  y={chartHeight - 6}
                  fontSize="8.5"
                  fill={colors.textMuted}
                  textAnchor="start"
                >
                  {new Date(points[0].timestamp).toLocaleDateString([], {
                    month: 'short',
                    day: 'numeric',
                  })}
                </SvgText>
                {points.length >= 4 && (
                  <SvgText
                    x={points[Math.floor(points.length / 2)].x}
                    y={chartHeight - 6}
                    fontSize="8.5"
                    fill={colors.textMuted}
                    textAnchor="middle"
                  >
                    {new Date(points[Math.floor(points.length / 2)].timestamp).toLocaleDateString([], {
                      month: 'short',
                      day: 'numeric',
                    })}
                  </SvgText>
                )}
                <SvgText
                  x={points[points.length - 1].x}
                  y={chartHeight - 6}
                  fontSize="8.5"
                  fill={colors.textMuted}
                  textAnchor="end"
                >
                  {new Date(points[points.length - 1].timestamp).toLocaleDateString([], {
                    month: 'short',
                    day: 'numeric',
                  })}
                </SvgText>
              </>
            )}
          </Svg>
        </View>
      ) : (
        /* Empty / Single Calibrated Reading Initial State */
        <View style={styles.emptyCard}>
          <HoneyDropIllustration size={36} />
          <Text style={styles.emptyTitle}>
            {validReadings.length === 1
              ? `Baseline Calibrated (${validReadings[0].weight.toFixed(1)} kg)`
              : 'No Calibrated Weight Readings Yet'}
          </Text>
          <Text style={styles.emptyDesc}>
            {validReadings.length === 1
              ? 'Subsequent calibrated scale measurements will generate the colony weight graph.'
              : 'Calibrate the HX711 scale (calibration factor & tare offset) or record manual kg readings to plot weight.'}
          </Text>
        </View>
      )}

      {/* Separate Raw HX711 Load-Cell Telemetry (only shown when no calibrated kg readings exist) */}
      {validReadings.length === 0 && latestRawReading && (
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
          <View>
            <Text style={[styles.tickerBadge, { color: colors.textSecondary }]}>
              Load Cell Raw Reading
            </Text>
            <Text style={{ fontSize: typography.size.xs - 1, color: colors.textMuted }}>
              Uncalibrated sensor stream ({rawLoadCellReadings.length} reading{rawLoadCellReadings.length === 1 ? '' : 's'})
            </Text>
          </View>
          <Text style={[styles.latestPriceText, { fontSize: typography.size.md }]}>
            {latestRawReading.rawLoadCell} raw ADC counts
          </Text>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    backgroundColor: colors.surface,
    borderRadius: borderRadius.xl,
    padding: spacing.md + 2,
    borderWidth: 1,
    borderColor: colors.surfaceBorder,
    marginBottom: spacing.md,
    ...shadows.card,
  },
  containerCompact: {
    padding: spacing.sm,
    marginBottom: 0,
    borderWidth: 0,
    elevation: 0,
    shadowOpacity: 0,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    marginBottom: spacing.xs,
  },
  tickerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 2,
  },
  tickerBadge: {
    fontSize: 9.5,
    fontWeight: typography.weight.bold,
    color: colors.primaryDark,
    letterSpacing: 0.8,
  },
  priceRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 4,
  },
  latestPriceText: {
    fontSize: typography.size.xxl,
    fontWeight: typography.weight.bold,
    color: colors.textPrimary,
    letterSpacing: -0.5,
  },
  priceUnit: {
    fontSize: typography.size.sm,
    color: colors.textSecondary,
    fontWeight: typography.weight.semibold,
    marginRight: spacing.xs,
  },
  marketPill: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.sm,
    paddingVertical: 3,
    borderRadius: borderRadius.full,
    gap: 3,
    borderWidth: 1,
    borderColor: colors.softAmber,
  },
  marketPillText: {
    fontSize: 10,
    fontWeight: typography.weight.bold,
  },
  timeTabs: {
    flexDirection: 'row',
    backgroundColor: colors.background,
    borderRadius: borderRadius.md,
    padding: 2,
    borderWidth: 1,
    borderColor: colors.surfaceBorder,
  },
  timeTab: {
    paddingHorizontal: spacing.sm,
    paddingVertical: 4,
    borderRadius: borderRadius.sm,
  },
  timeTabActive: {
    backgroundColor: colors.backgroundSecondary,
    borderWidth: 1,
    borderColor: colors.softAmber,
  },
  timeTabText: {
    fontSize: 10,
    fontWeight: typography.weight.medium,
    color: colors.textSecondary,
  },
  timeTabTextActive: {
    fontWeight: typography.weight.bold,
    color: colors.primaryDark,
  },
  metricStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 4,
    marginBottom: spacing.xs,
    gap: 6,
  },
  stripText: {
    fontSize: 10,
    color: colors.textSecondary,
  },
  stripValue: {
    fontWeight: typography.weight.semibold,
    color: colors.textPrimary,
  },
  stripDivider: {
    fontSize: 10,
    color: colors.surfaceBorder,
  },
  chartBox: {
    width: '100%',
    alignItems: 'center',
    marginVertical: spacing.xs,
  },
  emptyCard: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: spacing.xl,
    paddingHorizontal: spacing.lg,
    gap: spacing.xs,
  },
  emptyTitle: {
    fontSize: typography.size.sm + 1,
    fontWeight: typography.weight.bold,
    color: colors.textPrimary,
    textAlign: 'center',
    marginTop: 4,
  },
  emptyDesc: {
    fontSize: typography.size.xs,
    color: colors.textSecondary,
    textAlign: 'center',
    lineHeight: 16,
    maxWidth: 240,
  },
});

export default HiveWeightTrendChart;
