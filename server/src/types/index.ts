export type SupportedLanguage = 'kn-IN' | 'hi-IN' | 'en-IN' | 'kn' | 'hi' | 'en' | 'auto' | 'unknown';

export interface STTResult {
  text: string;
  language: SupportedLanguage;
  confidence?: number;
  languageUncertain?: boolean;
  isCodeMixed?: boolean;
  provider: string;
  model?: string;
  mode?: 'transcribe' | 'codemix';
  audioBytes?: number;
  sarvamApiMs?: number;
  isMock?: boolean;
}

export interface KnowledgeChunk {
  id: string;
  docId: string;
  title: string;
  content: string;
  embedding?: number[];
}

export interface RetrievalResult {
  chunk: KnowledgeChunk;
  score: number;
}

export interface HiveSummary {
  id: string;
  name: string;
  status: string;
  species?: string;
  location?: string;
  framesCount?: number | null;
  weight?: number | null;
  temperature?: number | null;
  humidity?: number | null;
  battery?: number | null;
  sensorDeviceId?: string | null;
  sensorStatus?: string;
  lastInspected?: string | null;
  lastCleaned?: string | null;
  isInspectionDue?: boolean;
  latestReadingTimestamp?: string | null;
  updatedAt?: string;
}

export interface BeekeeperContext {
  uid: string;
  displayName: string;
  phoneNumber?: string;
  apiaryName?: string;
  state?: string;
  district?: string;
  hivesCount: number;
  hives: HiveSummary[];
  totalHarvestKg: number;
  recentBatches: Array<{
    batchCode: string;
    honeyType: string;
    quantity: number;
    harvestDate?: string;
  }>;
  dataSource?: 'firestore_admin' | 'firestore_rest' | 'unavailable';
}

export interface LLMAnswer {
  text: string;
  isGrounded: boolean;
  needsEscalation: boolean;
  citations: string[];
  provider: string;
  firstTokenMs?: number;
  isMock?: boolean;
}

export interface TTSResult {
  audioBase64: string;
  mimeType: string;
  provider: string;
  firstAudioMs?: number;
  onDeviceFallback?: boolean;
  isMock?: boolean;
}

export interface VoiceTurnMetrics {
  sttLatencyMs: number;
  sarvamApiMs?: number;
  sttAudioBytes?: number;
  sttModel?: string;
  sttMode?: string;
  userContextLatencyMs: number;
  ragLatencyMs: number;
  embeddingLatencyMs?: number;
  vectorSearchLatencyMs?: number;
  llmFirstTokenMs?: number;
  llmLatencyMs: number;
  ttsFirstAudioMs?: number;
  ttsLatencyMs: number;
  totalLatencyMs: number;
}

export interface VoiceSupportResponse {
  success: boolean;
  transcript: string;
  answerText: string;
  audioBase64?: string;
  audioMimeType?: string;
  onDeviceFallback?: boolean;
  citations: string[];
  language: SupportedLanguage;
  metrics: VoiceTurnMetrics;
  needsHumanSupport: boolean;
  providers?: {
    stt: string;
    llm: string;
    tts: string;
  };
  isMock?: boolean;
  mockReason?: string;
}

export interface SupportCallbackRequest {
  id?: string;
  uid: string;
  displayName?: string;
  phoneNumber?: string;
  transcript: string;
  preferredLanguage: string;
  timestamp: string;
  reason: string;
  status: 'open' | 'in_progress' | 'resolved';
}

export interface IngestTelemetryPayload {
  deviceId: string;
  temperature: number;
  weight?: number;
  rawLoadCell?: number;
  humidity?: number;
  batteryLevel?: number;
  timestamp?: string | number;
}

export interface IngestTelemetryResult {
  success: boolean;
  message: string;
  hiveId: string;
  hiveName: string;
  readingId: string;
  recordedAt: string;
  metrics: {
    temperature: number;
    weight?: number;
    rawLoadCell?: number;
    humidity?: number;
    batteryLevel?: number;
  };
}
