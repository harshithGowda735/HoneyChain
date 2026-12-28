/**
 * Demo Showcase Data
 * Provides one active colony with a 14-day growing weight trajectory
 * and one harvested honey batch for demonstrating the weight trend graph
 * and harvest details without writing fake records to Firestore.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

function daysAgoIso(days) {
  return new Date(Date.now() - days * DAY_MS).toISOString();
}

export const DEMO_GROWING_HIVE = {
  id: 'demo_hive_growing_01',
  isDemo: true,
  name: 'Sahyadri Gold (Demo)',
  location: 'Coorg Valley Yard',
  yard: 'Coorg Valley Yard',
  beeSpecies: 'Apis cerana indica',
  framesCount: 8,
  honeySuperCount: 2,
  status: 'healthy',
  temperature: 34.6,
  humidity: 61,
  weight: 24.8,
  latestWeight: 24.8,
  sensorDeviceId: 'HC-DEMO-SCALE-01',
  notes: 'Demo colony showcasing 14-day nectar flow weight accumulation.',
  createdAt: daysAgoIso(21),
  updatedAt: daysAgoIso(0),
};

export const DEMO_GROWING_READINGS = [
  { id: 'demo_r12', hiveId: 'demo_hive_growing_01', weight: 24.8, temperature: 34.6, humidity: 61, source: 'esp32', recordedAt: daysAgoIso(0) },
  { id: 'demo_r11', hiveId: 'demo_hive_growing_01', weight: 24.2, temperature: 34.5, humidity: 62, source: 'esp32', recordedAt: daysAgoIso(1) },
  { id: 'demo_r10', hiveId: 'demo_hive_growing_01', weight: 23.6, temperature: 34.7, humidity: 60, source: 'esp32', recordedAt: daysAgoIso(2) },
  { id: 'demo_r09', hiveId: 'demo_hive_growing_01', weight: 22.9, temperature: 34.4, humidity: 63, source: 'esp32', recordedAt: daysAgoIso(3) },
  { id: 'demo_r08', hiveId: 'demo_hive_growing_01', weight: 22.3, temperature: 34.3, humidity: 61, source: 'esp32', recordedAt: daysAgoIso(5) },
  { id: 'demo_r07', hiveId: 'demo_hive_growing_01', weight: 21.7, temperature: 34.5, humidity: 59, source: 'esp32', recordedAt: daysAgoIso(6) },
  { id: 'demo_r06', hiveId: 'demo_hive_growing_01', weight: 21.0, temperature: 34.2, humidity: 60, source: 'esp32', recordedAt: daysAgoIso(8) },
  { id: 'demo_r05', hiveId: 'demo_hive_growing_01', weight: 20.4, temperature: 34.4, humidity: 62, source: 'esp32', recordedAt: daysAgoIso(9) },
  { id: 'demo_r04', hiveId: 'demo_hive_growing_01', weight: 19.8, temperature: 34.1, humidity: 64, source: 'esp32', recordedAt: daysAgoIso(11) },
  { id: 'demo_r03', hiveId: 'demo_hive_growing_01', weight: 19.1, temperature: 34.3, humidity: 61, source: 'esp32', recordedAt: daysAgoIso(12) },
  { id: 'demo_r02', hiveId: 'demo_hive_growing_01', weight: 18.6, temperature: 34.2, humidity: 60, source: 'esp32', recordedAt: daysAgoIso(13) },
  { id: 'demo_r01', hiveId: 'demo_hive_growing_01', weight: 18.2, temperature: 34.0, humidity: 62, source: 'esp32', recordedAt: daysAgoIso(14) },
];

export const DEMO_HARVESTED_BATCH = {
  id: 'demo_batch_01',
  isDemo: true,
  batchCode: 'HC-2026-DEMO',
  hiveId: 'demo_hive_harvested_01',
  hiveName: 'Nandi Ridge Colony',
  sourceHiveIds: ['demo_hive_harvested_01'],
  sourceHives: [
    {
      id: 'demo_hive_harvested_01',
      name: 'Nandi Ridge Colony',
      location: 'Nandi Hills Yard',
    },
  ],
  honeyType: 'Multifloral Forest',
  quantity: 14.5,
  unit: 'kg',
  moistureContent: 17.8,
  stage: 'Lab Certified',
  status: 'Harvested',
  harvestDate: daysAgoIso(4).split('T')[0],
  originApiary: 'Nandi Ridge Apiary',
  originLocation: 'Karnataka, India',
  notes: 'Demo harvest batch from sealed spring frames (17.8% moisture).',
  blockchainStatus: 'not_anchored',
  createdAt: daysAgoIso(4),
  updatedAt: daysAgoIso(4),
};
