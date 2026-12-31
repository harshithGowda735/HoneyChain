import dotenv from 'dotenv';
import path from 'path';
import fs from 'fs';

dotenv.config();
// Also attempt loading parent .env if available
dotenv.config({ path: path.resolve(__dirname, '../../.env') });

function resolveKnowledgePath(): { dir: string; index: string } {
  const localDir = path.resolve(__dirname, 'knowledge');
  if (fs.existsSync(localDir)) {
    return {
      dir: localDir,
      index: path.resolve(__dirname, 'knowledge-index.json'),
    };
  }
  const srcDir = path.resolve(__dirname, '../src/knowledge');
  if (fs.existsSync(srcDir)) {
    return {
      dir: srcDir,
      index: path.resolve(__dirname, '../src/knowledge-index.json'),
    };
  }
  return {
    dir: localDir,
    index: path.resolve(__dirname, 'knowledge-index.json'),
  };
}

const resolvedPaths = resolveKnowledgePath();

export const config = {
  port: parseInt(process.env.PORT || '3001', 10),
  sttProvider: (process.env.STT_PROVIDER || 'sarvam').trim().toLowerCase(),
  ttsProvider: (process.env.TTS_PROVIDER || 'sarvam').trim().toLowerCase(),
  sarvamApiKey: process.env.SARVAM_API_KEY || '',
  sarvamSttModel: process.env.SARVAM_STT_MODEL || 'saaras:v4',
  sarvamTtsModel: process.env.SARVAM_TTS_MODEL || 'bulbul:v3',
  sarvamTtsSpeaker: process.env.SARVAM_TTS_SPEAKER || 'shubh',
  sarvamSttTimeoutMs: parseInt(process.env.SARVAM_STT_TIMEOUT_MS || '15000', 10),
  groqApiKey: process.env.GROQ_API_KEY || '',
  geminiApiKey: process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '',
  geminiModel: process.env.GEMINI_MODEL || 'gemini-2.5-flash',
  geminiTtsModel: process.env.GEMINI_TTS_MODEL || 'gemini-3.8-flash-lite-tts',
  geminiEmbeddingModel:
    process.env.GEMINI_EMBEDDING_MODEL && process.env.GEMINI_EMBEDDING_MODEL !== 'text-embedding-004'
      ? process.env.GEMINI_EMBEDDING_MODEL
      : 'gemini-embedding-001',
  firebaseProjectId: process.env.FIREBASE_PROJECT_ID || process.env.EXPO_PUBLIC_FIREBASE_PROJECT_ID || 'honeychain-fa9c9',
  serviceAccountPath: process.env.FIREBASE_SERVICE_ACCOUNT_KEY || '',
  serviceAccountJson: process.env.FIREBASE_SERVICE_ACCOUNT_JSON || '',
  corsOrigins: (process.env.CORS_ORIGINS || '')
    .split(',')
    .map((s: string) => s.trim())
    .filter(Boolean),
  knowledgeDir: resolvedPaths.dir,
  vectorIndexPath: resolvedPaths.index,
  maxAudioSizeBytes: 15 * 1024 * 1024, // 15MB
  topKRetrieval: 4,
  allowMock: process.env.ALLOW_MOCK === 'true',
  isProduction: process.env.NODE_ENV === 'production',
  esp32ApiKey: process.env.ESP32_API_KEY || '',
  esp32TestApiKey: process.env.ESP32_TEST_API_KEY || '',
  esp32TestDeviceIds: (process.env.ESP32_TEST_DEVICE_IDS || '')
    .split(',')
    .map((s: string) => s.trim())
    .filter(Boolean),
  telemetryRateLimitWindowMs: parseInt(process.env.TELEMETRY_RATE_LIMIT_WINDOW_MS || '60000', 10),
  telemetryRateLimitMax: parseInt(process.env.TELEMETRY_RATE_LIMIT_MAX || '20', 10),
  telemetryUnauthRateLimitMax: parseInt(process.env.TELEMETRY_UNAUTH_RATE_LIMIT_MAX || '30', 10),
  blockchainRpcUrl: process.env.BLOCKCHAIN_RPC_URL || '',
  blockchainPrivateKey: process.env.BLOCKCHAIN_PRIVATE_KEY || '',
  blockchainContractAddress: process.env.BLOCKCHAIN_CONTRACT_ADDRESS || '',
  blockchainChainId: parseInt(process.env.BLOCKCHAIN_CHAIN_ID || '31337', 10),
  blockchainNetworkName: process.env.BLOCKCHAIN_NETWORK_NAME || 'Local Hardhat EVM',
};

export function validateStartupConfig(): void {
  const missingKeys: string[] = [];
  if (config.sttProvider === 'sarvam') {
    if (!config.sarvamApiKey && !config.groqApiKey) {
      missingKeys.push('SARVAM_API_KEY');
    } else if (!config.sarvamApiKey && config.groqApiKey) {
      console.warn('[WARNING] SARVAM_API_KEY is not set; using Whisper (GROQ_API_KEY) fallback until SARVAM_API_KEY is configured.');
    }
  } else if (config.sttProvider === 'whisper' || config.sttProvider === 'groq') {
    if (!config.groqApiKey) missingKeys.push('GROQ_API_KEY');
  }
  if (!config.geminiApiKey) missingKeys.push('GEMINI_API_KEY');
  if (config.isProduction && !config.allowMock) {
    const hasProdKey = Boolean(config.esp32ApiKey);
    const hasTestKey = Boolean(config.esp32TestApiKey);
    const hasTestDevices = config.esp32TestDeviceIds.length > 0;

    if (!hasProdKey && !hasTestKey) {
      missingKeys.push('ESP32_API_KEY');
    } else if (!hasProdKey && hasTestKey && !hasTestDevices) {
      missingKeys.push('ESP32_TEST_DEVICE_IDS');
    }

    if (!config.serviceAccountJson && !config.serviceAccountPath) {
      missingKeys.push('FIREBASE_SERVICE_ACCOUNT_JSON (or FIREBASE_SERVICE_ACCOUNT_KEY)');
    }
  }

  console.log('\n======================================================');
  console.log('🐝 HoneyChain Backend Service Configuration');
  console.log('======================================================');
  console.log(`Environment:          ${config.isProduction ? 'production' : process.env.NODE_ENV || 'development'}`);
  console.log(`Port:                 ${config.port}`);
  console.log(`STT Provider:         ${config.sttProvider}`);
  console.log(`Sarvam STT Key:       ${config.sarvamApiKey ? 'configured (' + config.sarvamSttModel + ')' : 'MISSING'}`);
  console.log(`Groq STT Key:         ${config.groqApiKey ? 'configured (whisper-large-v3)' : 'not set'}`);
  console.log(`Gemini LLM Key:       ${config.geminiApiKey ? 'configured (' + config.geminiModel + ')' : 'MISSING'}`);
  console.log(`ESP32 Telemetry Key:  ${config.esp32ApiKey ? 'configured' : 'MISSING'}`);
  console.log(
    `ESP32 Test Key:       ${config.esp32TestApiKey
      ? `configured (${config.esp32TestDeviceIds.length} test device ID(s))`
      : 'not set'
    }`
  );
  console.log(`Firebase Admin Creds: ${config.serviceAccountJson ? 'configured (JSON env)' : config.serviceAccountPath ? 'configured (file path)' : 'MISSING'}`);
  console.log(`CORS Allowlist:       ${config.corsOrigins.length > 0 ? config.corsOrigins.join(', ') : config.isProduction ? 'strict (non-browser / native only)' : 'dev permissive'}`);
  console.log(`Knowledge Base:       ${config.knowledgeDir}`);
  console.log(`Allow Mock Fallback:  ${config.allowMock}`);
  console.log('======================================================\n');

  if (missingKeys.length > 0) {
    if (!config.allowMock) {
      const errorMsg =
        `[FATAL STARTUP ERROR] Missing required environment variable(s): ${missingKeys.join(', ')}.\n` +
        `Please set them in server/.env (obtain free keys at https://console.groq.com and https://aistudio.google.com),\n` +
        `or explicitly set ALLOW_MOCK=true in server/.env for offline development testing.`;
      console.error(errorMsg);
      throw new Error(errorMsg);
    } else {
      console.warn(
        `[WARNING] Starting with ALLOW_MOCK=true because ${missingKeys.join(', ')} are not set. Responses will be flagged with isMock=true.`
      );
    }
  }
}
