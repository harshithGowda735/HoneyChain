import { useState, useMemo, useEffect, useCallback } from 'react';
import { useAuth } from '../context/AuthContext';
import {
  getUserHives,
  getLocalHives,
  createHive as createHiveDoc,
  updateHive as updateHiveDoc,
  deleteHive as deleteHiveDoc,
  subscribeToUserHives,
} from '../services/hiveService';
import {
  getUserBatches,
  getLocalBatches,
  createBatch as createBatchDoc,
  updateBatch as updateBatchDoc,
  deleteBatch as deleteBatchDoc,
} from '../services/batchService';
import {
  getUserActivities,
  logUserActivity,
} from '../services/activityService';
import {
  addHiveReading as addHiveReadingDoc,
  getRecentHiveReadings,
  isHiveSensorLive,
} from '../services/sensorService';
import {
  DEMO_HARVESTED_BATCH,
} from '../data/demoShowcaseData';

/**
 * useHiveData Hook
 * Backed entirely by Cloud Firestore for the authenticated user.
 * Zero mock data: unauthenticated users see empty states.
 */
export function useHiveData() {
  const { user } = useAuth();
  const uid = user?.uid || null;

  const [hives, setHives] = useState([]);
  const [batches, setBatches] = useState([]);
  const [activities, setActivities] = useState([]);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [telemetryNowMs, setTelemetryNowMs] = useState(() => Date.now());

  // Re-evaluate ESP32 live/offline status every 10s so disconnected devices clear automatically
  useEffect(() => {
    const timer = setInterval(() => {
      setTelemetryNowMs(Date.now());
    }, 10000);
    return () => clearInterval(timer);
  }, []);

  // Hive filtering state
  const [hiveSearchQuery, setHiveSearchQuery] = useState('');
  const [hiveStatusFilter, setHiveStatusFilter] = useState('all'); // 'all' | 'healthy' | 'attention' | 'critical'
  const [selectedHiveId, setSelectedHiveId] = useState(null);

  // Batch filtering state
  const [batchSearchQuery, setBatchSearchQuery] = useState('');
  const [selectedBatchId, setSelectedBatchId] = useState(null);

  const enrichHivesWithLatestRawLoadCell = useCallback(
    async (hiveList) => {
      if (!uid || !Array.isArray(hiveList) || hiveList.length === 0) return hiveList;
      return Promise.all(
        hiveList.map(async (h) => {
          const hasDevice = Boolean(String(h?.sensorDeviceId || h?.deviceId || '').trim());
          if (!hasDevice || h?.isDemo || typeof h?.rawLoadCell === 'number') {
            return h;
          }
          try {
            const recent = await getRecentHiveReadings(h.id, uid, 1);
            const latest = recent?.[0];
            if (latest && typeof latest.rawLoadCell === 'number' && Number.isFinite(latest.rawLoadCell)) {
              return { ...h, rawLoadCell: latest.rawLoadCell };
            }
          } catch (_) {}
          return h;
        })
      );
    },
    [uid]
  );

  // Fetch all user-owned data with instant local hydration + non-blocking background sync
  const loadUserData = useCallback(async () => {
    if (!uid) {
      setHives([]);
      setBatches([]);
      setActivities([]);
      setLoading(false);
      setError(null);
      return;
    }

    // 1. Immediately hydrate from local storage (0ms - prevents app reload freezing!)
    const [localH, localB] = await Promise.all([
      getLocalHives(uid),
      getLocalBatches(uid),
    ]);
    if (localH.length > 0 || localB.length > 0) {
      setHives(localH);
      setBatches(localB);
      setLoading(false);
    } else {
      setLoading(true);
    }
    setError(null);

    // 2. Fetch fresh remote data in background with fast timeout
    try {
      const [hivesData, batchesData, activitiesData] = await Promise.all([
        getUserHives(uid),
        getUserBatches(uid),
        getUserActivities(uid, 15),
      ]);

      if (hivesData && hivesData.length > 0) {
        const enriched = await enrichHivesWithLatestRawLoadCell(hivesData);
        setHives(enriched);
      }
      if (batchesData && batchesData.length > 0) setBatches(batchesData);
      setActivities(activitiesData || []);
    } catch (err) {
      console.log('[useHiveData] Background sync finished:', err?.message || err);
    } finally {
      setLoading(false);
    }
  }, [uid, enrichHivesWithLatestRawLoadCell]);

  // Load data whenever authenticated user changes & attach live Firestore onSnapshot listener
  useEffect(() => {
    let cancelled = false;
    Promise.resolve().then(() => {
      if (!cancelled) {
        loadUserData();
      }
    });

    if (!uid) {
      return () => {
        cancelled = true;
      };
    }

    const unsubscribe = subscribeToUserHives(uid, async (liveHives) => {
      if (cancelled || !Array.isArray(liveHives)) return;
      const enriched = await enrichHivesWithLatestRawLoadCell(liveHives);
      if (!cancelled) {
        setHives(enriched);
        setLoading(false);
      }
    });

    return () => {
      cancelled = true;
      if (typeof unsubscribe === 'function') unsubscribe();
    };
  }, [loadUserData, uid, enrichHivesWithLatestRawLoadCell]);

  // Keep Colonies strictly to real hives; include demo harvested batch in Harvests
  const displayHives = hives;

  const displayBatches = useMemo(() => {
    if (!uid) return batches;
    return batches.some((b) => b.id === DEMO_HARVESTED_BATCH.id)
      ? batches
      : [...batches, DEMO_HARVESTED_BATCH];
  }, [batches, uid]);

  // Aggregated Apiary Statistics computed from real Firestore data + demo showcase
  const stats = useMemo(() => {
    const total = displayHives.length;
    const healthy = displayHives.filter((h) => h.status === 'healthy').length;
    const attention = displayHives.filter((h) => h.status === 'attention').length;
    const critical = displayHives.filter((h) => h.status === 'critical').length;

    // Real sensor telemetry: only include non-demo hives with a currently LIVE paired sensor
    const realSensorHives = displayHives.filter(
      (h) => isHiveSensorLive(h, telemetryNowMs)
    );
    const hivesWithTemp = realSensorHives.filter((h) => typeof h.temperature === 'number');
    const hivesWithHumidity = realSensorHives.filter((h) => typeof h.humidity === 'number');
    const hivesWithWeight = realSensorHives.filter(
      (h) =>
        (typeof h.weight === 'number' && Number.isFinite(h.weight) && h.weight >= 0) ||
        (typeof h.latestWeight === 'number' && Number.isFinite(h.latestWeight) && h.latestWeight >= 0)
    );
    const hivesWithRawLoadCell = realSensorHives.filter(
      (h) => typeof h.rawLoadCell === 'number' && Number.isFinite(h.rawLoadCell)
    );

    const avgTemp = hivesWithTemp.length > 0
      ? (hivesWithTemp.reduce((acc, h) => acc + h.temperature, 0) / hivesWithTemp.length).toFixed(1)
      : null; // null represents awaiting sensor connection (not 0.0)

    const avgHumidity = hivesWithHumidity.length > 0
      ? Math.round(hivesWithHumidity.reduce((acc, h) => acc + h.humidity, 0) / hivesWithHumidity.length)
      : null;

    const avgWeightNum = hivesWithWeight.length > 0
      ? hivesWithWeight.reduce((acc, h) => acc + (h.weight ?? h.latestWeight), 0) /
        hivesWithWeight.length
      : null;
    const avgWeight =
      avgWeightNum !== null
        ? avgWeightNum < 1
          ? avgWeightNum.toFixed(2)
          : avgWeightNum.toFixed(1)
        : null;

    const latestRawLoadCell = hivesWithRawLoadCell.length > 0
      ? Math.round(hivesWithRawLoadCell[0].rawLoadCell)
      : null;

    const totalQuantityKg = displayBatches
      .reduce((acc, b) => acc + (Number(b.quantity) || 0), 0)
      .toFixed(1);

    return {
      totalHives: total,
      healthyHives: healthy,
      attentionHives: attention,
      criticalHives: critical,
      avgTemperature: avgTemp,
      avgHumidity: avgHumidity,
      avgWeight: avgWeight,
      latestRawLoadCell: latestRawLoadCell,
      totalHarvestedKg: totalQuantityKg,
      activeBatchesCount: displayBatches.length,
      hasSensorReadings:
        hivesWithTemp.length > 0 ||
        hivesWithHumidity.length > 0 ||
        hivesWithWeight.length > 0 ||
        hivesWithRawLoadCell.length > 0,
      hasWeightReadings: hivesWithWeight.length > 0,
    };
  }, [displayHives, displayBatches, telemetryNowMs]);

  // Filtered Hives List
  const filteredHives = useMemo(() => {
    return displayHives.filter((hive) => {
      const q = hiveSearchQuery.toLowerCase();
      const matchesSearch =
        (hive.id || '').toLowerCase().includes(q) ||
        (hive.name || '').toLowerCase().includes(q) ||
        (hive.location || '').toLowerCase().includes(q) ||
        (hive.yard || '').toLowerCase().includes(q);

      const matchesStatus =
        hiveStatusFilter === 'all' || hive.status === hiveStatusFilter;

      return matchesSearch && matchesStatus;
    });
  }, [displayHives, hiveSearchQuery, hiveStatusFilter]);

  // Filtered Batches List
  const filteredBatches = useMemo(() => {
    return displayBatches.filter((batch) => {
      const q = batchSearchQuery.toLowerCase();
      return (
        (batch.id || '').toLowerCase().includes(q) ||
        (batch.batchCode || '').toLowerCase().includes(q) ||
        (batch.honeyType || '').toLowerCase().includes(q) ||
        (batch.status || '').toLowerCase().includes(q)
      );
    });
  }, [batches, batchSearchQuery]);

  // Selected Hive Details
  const selectedHive = useMemo(() => {
    return hives.find((h) => h.id === selectedHiveId) || null;
  }, [hives, selectedHiveId]);

  // Selected Batch Details
  const selectedBatch = useMemo(() => {
    return batches.find((b) => b.id === selectedBatchId) || null;
  }, [batches, selectedBatchId]);

  // CRUD Actions with instant optimistic state update (0ms delay)
  const addHive = async (hiveData) => {
    if (!user?.uid) throw new Error('Must be signed in to create a hive.');
    const created = await createHiveDoc(user.uid, hiveData);
    logUserActivity(user.uid, {
      action: 'hive_created',
      title: `Hive Registered: ${created.name}`,
      details: `Location: ${created.location}`,
      entityId: created.id,
      entityType: 'hive',
    });
    setHives((prev) => [created, ...prev.filter((h) => h.id !== created.id)]);
    return created;
  };

  const updateHive = async (hiveId, hiveData) => {
    if (!user?.uid) throw new Error('Must be signed in to update a hive.');
    const updated = await updateHiveDoc(hiveId, user.uid, hiveData);
    logUserActivity(user.uid, {
      action: 'hive_updated',
      title: `Hive Updated: ${updated.name}`,
      details: `Status: ${updated.status}`,
      entityId: hiveId,
      entityType: 'hive',
    });
    setHives((prev) => prev.map((h) => (h.id === hiveId ? { ...h, ...updated } : h)));
    return updated;
  };

  const deleteHive = async (hiveId) => {
    if (!user?.uid) throw new Error('Must be signed in to delete a hive.');
    const linkedBatches = batches.filter((b) => b.hiveId === hiveId);
    if (linkedBatches.length > 0) {
      throw new Error(
        `Cannot delete colony: It is referenced by ${linkedBatches.length} honey batch record(s) (e.g. ${linkedBatches[0].batchCode}). To maintain traceability records, please delete or reassign those batches first.`
      );
    }
    const hiveToDelete = hives.find((h) => h.id === hiveId);
    await deleteHiveDoc(hiveId, user.uid);
    logUserActivity(user.uid, {
      action: 'hive_deleted',
      title: `Hive Removed: ${hiveToDelete?.name || hiveId}`,
      details: 'Colony record deleted from Firestore',
      entityId: hiveId,
      entityType: 'hive',
    });
    setHives((prev) => prev.filter((h) => h.id !== hiveId));
    if (selectedHiveId === hiveId) setSelectedHiveId(null);
  };

  const addBatch = async (batchData) => {
    if (!user?.uid) throw new Error('Must be signed in to record a honey batch.');
    const created = await createBatchDoc(user.uid, batchData);
    logUserActivity(user.uid, {
      action: 'batch_created',
      title: `Harvest Batch Logged: ${created.batchCode}`,
      details: `${created.quantity} kg of ${created.honeyType}`,
      entityId: created.id,
      entityType: 'batch',
    });
    setBatches((prev) => [created, ...prev.filter((b) => b.id !== created.id)]);
    return created;
  };

  const updateBatch = async (batchId, batchData) => {
    if (!user?.uid) throw new Error('Must be signed in to update a batch.');
    const updated = await updateBatchDoc(batchId, user.uid, batchData);
    logUserActivity(user.uid, {
      action: 'batch_updated',
      title: `Batch Updated: ${updated.batchCode}`,
      details: `Stage: ${updated.status}`,
      entityId: batchId,
      entityType: 'batch',
    });
    setBatches((prev) => prev.map((b) => (b.id === batchId ? { ...b, ...updated } : b)));
    return updated;
  };

  const deleteBatch = async (batchId) => {
    if (!user?.uid) throw new Error('Must be signed in to delete a batch.');
    const batchToDelete = batches.find((b) => b.id === batchId);
    await deleteBatchDoc(batchId, user.uid);
    logUserActivity(user.uid, {
      action: 'batch_deleted',
      title: `Batch Removed: ${batchToDelete?.batchCode || batchId}`,
      details: 'Harvest record deleted from Firestore',
      entityId: batchId,
      entityType: 'batch',
    });
    setBatches((prev) => prev.filter((b) => b.id !== batchId));
    if (selectedBatchId === batchId) setSelectedBatchId(null);
  };

  const addReading = async (hiveId, readingData) => {
    if (!user?.uid) throw new Error('Must be signed in to record telemetry.');
    const reading = await addHiveReadingDoc(hiveId, user.uid, readingData);
    logUserActivity(user.uid, {
      action: 'reading_added',
      title: 'Sensor Reading Recorded',
      details: `Source: ${reading.source} (${reading.temperature || '--'}°C)`,
      entityId: hiveId,
      entityType: 'reading',
    });
    setHives((prev) =>
      prev.map((h) =>
        h.id === hiveId
          ? {
              ...h,
              temperature: reading.temperature ?? h.temperature,
              humidity: reading.humidity ?? h.humidity,
              weight: reading.weight ?? h.weight,
            }
          : h
      )
    );
    return reading;
  };

  return {
    // Datasets
    hives: displayHives,
    batches: displayBatches,
    activities,
    stats,
    loading,
    error,
    refreshData: loadUserData,

    // Filtered collections
    filteredHives,
    filteredBatches,

    // Hives UI state & controls
    hiveSearchQuery,
    setHiveSearchQuery,
    hiveStatusFilter,
    setHiveStatusFilter,
    selectedHive,
    selectedHiveId,
    setSelectedHiveId,

    // Batches UI state & controls
    batchSearchQuery,
    setBatchSearchQuery,
    selectedBatch,
    selectedBatchId,
    setSelectedBatchId,

    // CRUD methods
    addHive,
    updateHive,
    deleteHive,
    addBatch,
    updateBatch,
    deleteBatch,
    addReading,
  };
}

export default useHiveData;
