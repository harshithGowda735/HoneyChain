import express, { Request, Response, NextFunction } from 'express';
import cors from 'cors';
import multer from 'multer';
import rateLimit from 'express-rate-limit';
import { config, validateStartupConfig } from './config';
import { getFirebaseAdmin, verifyAuthToken } from './services/firebase';
import { processVoiceSupportTurn } from './pipeline';
import { createTTSProvider } from './providers/tts';
import { recordSupportCallback } from './services/supportLogger';
import { loadKnowledgeIndex } from './rag/retrieve';
import { SupportedLanguage } from './types';
import {
  anchorBatchOnChain,
  getBlockchainStatus,
  verifyBatchOnChain,
} from './services/blockchainAnchor';
import {
  getPublicBatchVerificationData,
  renderPublicVerificationHtml,
} from './services/publicVerification';
import {
  generateQrTraceabilityRecord,
  getPublicQrPhoto,
  QrValidationError,
} from './services/qrTraceability';
import { authorizeBatchAnchor } from './services/batchAuthorization';
import {
  validateDeviceApiKey,
  processTelemetryIngestion,
  TelemetryValidationError,
  DeviceNotFoundError,
  DuplicateReadingError,
  OutOfOrderReadingError,
  AmbiguousDeviceMappingError,
} from './services/telemetryIngest';
import { createTelemetryRateLimiter } from './middleware/telemetryRateLimit';
import { UnsupportedAudioFormatError } from './providers/sarvamStt';

// Fail loudly at startup if required keys are missing (unless ALLOW_MOCK=true)
validateStartupConfig();
if (config.isProduction && !config.allowMock) {
  getFirebaseAdmin();
}

export const app = express();
const upload = multer({
  limits: { fileSize: config.maxAudioSizeBytes },
  storage: multer.memoryStorage(),
});

const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 120,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => req.path === '/telemetry/reading',
  message: { success: false, error: 'Too many requests, please try again shortly.' },
});

app.use(
  cors({
    origin: (origin, callback) => {
      // Mobile apps (React Native), ESP32 HTTPClient, and Railway healthcheck send no Origin header
      if (!origin) {
        callback(null, true);
        return;
      }
      if (config.corsOrigins.includes(origin)) {
        callback(null, true);
        return;
      }
      if (!config.isProduction && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) {
        callback(null, true);
        return;
      }
      if (!config.isProduction && config.corsOrigins.length === 0) {
        callback(null, true);
        return;
      }
      callback(new Error(`Origin ${origin} not allowed by CORS`));
    },
  })
);
app.use(express.json({ limit: '25mb' }));
app.use(express.urlencoded({ extended: true, limit: '25mb' }));
app.use('/api/', apiLimiter);

// 1. Healthcheck Endpoints (/health and /api/health)
const handleHealth = async (_req: Request, res: Response): Promise<void> => {
  try {
    const index = await loadKnowledgeIndex();
    res.status(200).json({
      status: 'healthy',
      environment: config.isProduction ? 'production' : process.env.NODE_ENV || 'development',
      service: 'HoneyChain AI Voice & IoT Backend',
      knowledgeChunksIndexed: index.length,
      sttProvider: config.sttProvider,
      sarvamConfigured: Boolean(config.sarvamApiKey),
      sarvamSttModel: config.sarvamSttModel,
      groqConfigured: Boolean(config.groqApiKey),
      geminiConfigured: Boolean(config.geminiApiKey),
      geminiModel: config.geminiModel,
      ttsEngine: `Gemini-TTS (${config.geminiTtsModel}) -> Microsoft-Edge-TTS fallback`,
      iotTelemetryConfigured: Boolean(config.esp32ApiKey || (config.esp32TestApiKey && config.esp32TestDeviceIds.length > 0)),
      firebaseAdminConfigured: Boolean(config.serviceAccountJson || config.serviceAccountPath),
      timestamp: new Date().toISOString(),
    });
  } catch (err: any) {
    res.status(500).json({ status: 'unhealthy', error: err?.message || 'Knowledge index error' });
  }
};

app.get('/health', handleHealth);
app.get('/api/health', handleHealth);

// 1b. Public QR Batch Verification Endpoints (No authentication required)
app.get('/api/public/batches/:batchCode', async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const batchCode = String(req.params.batchCode || '').trim();
    const qrId = typeof req.query.qr === 'string' ? req.query.qr.trim() : undefined;
    const loader = app.locals.getPublicBatchVerificationData;
    const data = loader
      ? await loader(batchCode, qrId)
      : await getPublicBatchVerificationData(batchCode, undefined, undefined, qrId);
    if (!data) {
      res.status(404).json({
        found: false,
        verified: false,
        verificationStatus: 'NOT VERIFIED',
        error: `Honey batch '${batchCode}' not found.`,
      });
      return;
    }
    res.json(data);
  } catch (err: any) {
    next(err);
  }
});

app.get('/api/public/qr/:qrId/photo', async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const qrId = String(req.params.qrId || '').trim();
    const photoLoader = app.locals.getPublicQrPhoto || getPublicQrPhoto;
    const photo = await photoLoader(qrId);
    if (!photo) {
      res.status(404).json({ error: 'Box photograph not found.' });
      return;
    }
    res.setHeader('Content-Type', photo.mimeType);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.send(photo.buffer);
  } catch (err: any) {
    next(err);
  }
});

app.get('/verify/:batchId', async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const batchId = String(req.params.batchId || '').trim();
    const qrId = typeof req.query.qr === 'string' ? req.query.qr.trim() : undefined;
    const loader = app.locals.getPublicBatchVerificationData;
    const data = loader
      ? await loader(batchId, qrId)
      : await getPublicBatchVerificationData(batchId, undefined, undefined, qrId);
    res.status(data ? 200 : 404).type('html').send(renderPublicVerificationHtml(batchId, data));
  } catch (err: any) {
    next(err);
  }
});

// 1c. Authenticated Keeper QR Traceability Generation Endpoint
app.post('/api/qr/generate', async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const authHeader = req.headers.authorization || '';
    const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.substring(7) : '';
    const token = bearerToken || (req.body?.token as string) || '';

    if (!token) {
      res.status(401).json({
        success: false,
        error: 'Authentication required to generate a traceability QR code.',
      });
      return;
    }

    let verifiedUid = '';
    try {
      const tokenVerifier = app.locals.verifyAuthToken || verifyAuthToken;
      const verified = await tokenVerifier(token);
      verifiedUid = verified.uid;
    } catch (authErr: any) {
      res.status(401).json({
        success: false,
        error: `Invalid authentication token: ${authErr?.message || 'unauthorized'}`,
      });
      return;
    }

    const body = req.body || {};
    const requestBaseUrl = `${req.protocol}://${req.get('host')}`;
    const publicBaseUrl =
      process.env.PUBLIC_VERIFY_BASE_URL ||
      (req.get('host') && !req.get('host')?.includes('localhost') && !req.get('host')?.includes('127.0.0.1')
        ? requestBaseUrl
        : 'https://honeychain-production.up.railway.app');

    const generator = app.locals.generateQrTraceabilityRecord || generateQrTraceabilityRecord;
    const result = await generator({
      batchId: body.batchId,
      batchCode: body.batchCode,
      hiveId: body.hiveId,
      boxNumber: body.boxNumber,
      boxPhotoBase64: body.boxPhotoBase64,
      boxPhotoMimeType: body.boxPhotoMimeType,
      boxPhotoUrl: body.boxPhotoUrl,
      keeperId: verifiedUid,
      keeperName: body.keeperName,
      keeperPhotoUrl: body.keeperPhotoUrl,
      ownerPublicName: body.ownerPublicName,
      ownerPublicDetails: body.ownerPublicDetails,
      ownerContactPhone: body.ownerContactPhone,
      publicBaseUrl,
    });

    res.status(201).json(result);
  } catch (err: any) {
    if (err instanceof QrValidationError) {
      res.status(err.statusCode).json({
        success: false,
        error: err.message,
      });
      return;
    }
    next(err);
  }
});

// 2. Direct TTS Endpoint for Instant Greeting Voice Synthesis
app.post(
  '/api/voice-support/tts',
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const text = String(req.body.text || '').trim();
      const language = (req.body.language || 'en-IN') as SupportedLanguage;
      if (!text) {
        res.status(400).json({ error: 'Text parameter is required for TTS synthesis.' });
        return;
      }
      const ttsProvider = createTTSProvider();
      const result = await ttsProvider.synthesize(text, language);
      res.json(result);
    } catch (err: any) {
      next(err);
    }
  }
);

// 3. Main Voice Support Audio Turn Endpoint
app.post(
  '/api/voice-support/process',
  upload.single('audio'),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      // Extract authentication token
      const authHeader = req.headers.authorization || '';
      const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.substring(7) : '';
      const token = bearerToken || (req.body.token as string) || '';

      let uid = 'anonymous_beekeeper';
      let verifiedToken = '';
      if (token) {
        try {
          const verified = await verifyAuthToken(token);
          uid = verified.uid;
          verifiedToken = token;
        } catch (authErr: any) {
          console.warn(`[API] Auth verification failed (${authErr.message}); treating request as unauthenticated.`);
        }
      }

      const language = (req.body.language || 'en-IN') as SupportedLanguage;
      const textQuery = req.body.textQuery ? String(req.body.textQuery) : undefined;
      const skipTts = req.body.skipTts === true || req.body.skipTts === 'true';
      let history: any[] | undefined;
      if (Array.isArray(req.body.history)) {
        history = req.body.history.slice(-4);
      } else if (typeof req.body.history === 'string' && req.body.history.trim().startsWith('[')) {
        try {
          const parsedHist = JSON.parse(req.body.history);
          if (Array.isArray(parsedHist)) history = parsedHist.slice(-4);
        } catch (_) {}
      }
      const file = req.file;

      let audioBuffer = file ? file.buffer : undefined;
      let mimeType = file ? file.mimetype : 'audio/m4a';

      if (!audioBuffer && req.body.audioBase64) {
        audioBuffer = Buffer.from(String(req.body.audioBase64), 'base64');
        mimeType = req.body.audioMimeType || req.body.mimeType || 'audio/m4a';
      }

      if (!audioBuffer && !textQuery) {
        res.status(400).json({
          success: false,
          error: 'Either audio (file/audioBase64) or textQuery parameter is required.',
        });
        return;
      }

      const result = await processVoiceSupportTurn({
        audioBuffer,
        mimeType,
        language,
        uid,
        idToken: verifiedToken,
        textQuery,
        history,
        skipTts,
      });

      res.json(result);
    } catch (err: any) {
      next(err);
    }
  }
);

// 4. Human Callback Request Endpoint
app.post(
  '/api/voice-support/callback',
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const authHeader = req.headers.authorization || '';
      const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.substring(7) : '';
      const token = bearerToken || (req.body.token as string) || '';

      let uid = req.body.uid || 'anonymous_beekeeper';
      if (token) {
        try {
          const verified = await verifyAuthToken(token);
          uid = verified.uid;
        } catch (_) {}
      }

      const result = await recordSupportCallback({
        uid,
        displayName: req.body.displayName,
        phoneNumber: req.body.phoneNumber,
        transcript: req.body.transcript || 'Beekeeper requested human callback from voice support screen',
        preferredLanguage: req.body.preferredLanguage || 'en-IN',
        reason: req.body.reason || 'Requested expert intervention',
        status: 'open',
        timestamp: new Date().toISOString(),
      });

      res.json({
        success: true,
        message: 'Your human callback request has been recorded. An agricultural officer will contact you.',
        requestId: result.id,
      });
    } catch (err: any) {
      next(err);
    }
  }
);

// 5. Blockchain Provenance Endpoints
app.get('/api/blockchain/status', async (_req: Request, res: Response): Promise<void> => {
  const status = await getBlockchainStatus();
  res.json(status);
});

app.post(
  '/api/blockchain/anchor',
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const authHeader = req.headers.authorization || '';
      const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.substring(7) : '';
      const token = bearerToken || (req.body.token as string) || '';

      if (!token) {
        res.status(401).json({
          success: false,
          error: 'Authentication required to anchor a honey batch on-chain.',
        });
        return;
      }

      let verifiedUid = '';
      try {
        const tokenVerifier = app.locals.verifyAuthToken || verifyAuthToken;
        const verified = await tokenVerifier(token);
        verifiedUid = verified.uid;
      } catch (authErr: any) {
        res.status(401).json({
          success: false,
          error: `Invalid authentication token: ${authErr?.message || 'unauthorized'}`,
        });
        return;
      }

      const {
        batchId,
        batchCode,
        honeyType,
        harvestDate,
        quantity,
        unit,
        hiveId,
        originApiary,
        originLocation,
      } = req.body || {};

      if (!batchCode || !honeyType || !harvestDate || quantity === undefined) {
        res.status(400).json({
          success: false,
          error: 'Missing required provenance fields: batchCode, honeyType, harvestDate, quantity.',
        });
        return;
      }

      const authorizer = app.locals.authorizeBatchAnchor || authorizeBatchAnchor;
      const authz = await authorizer({
        uid: verifiedUid,
        idToken: token,
        batchId,
        batchCode,
        hiveId,
      });

      if (!authz.authorized) {
        res.status(authz.statusCode || 403).json({
          success: false,
          error: authz.error || 'Forbidden: batch ownership verification failed.',
        });
        return;
      }

      const trustedBatch = authz.batchData || {};
      const trustedHive = authz.hiveData || {};
      const result = await anchorBatchOnChain({
        batchCode: trustedBatch.batchCode || batchCode,
        honeyType: trustedBatch.honeyType || honeyType,
        harvestDate: trustedBatch.harvestDate || harvestDate,
        quantity: trustedBatch.quantity ?? quantity,
        unit: trustedBatch.unit || unit,
        hiveId: trustedBatch.hiveId || hiveId,
        originApiary: trustedBatch.originApiary || trustedHive.apiaryName || originApiary,
        originLocation: trustedBatch.originLocation || trustedHive.location || originLocation,
      });

      const httpStatus = result.status === 'failed' ? 502 : result.status === 'mismatch' ? 409 : 200;
      res.status(httpStatus).json({ success: result.status === 'anchored', ...result });
    } catch (err: any) {
      next(err);
    }
  }
);

app.post(
  '/api/blockchain/verify',
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const {
        batchCode,
        honeyType,
        harvestDate,
        quantity,
        unit,
        hiveId,
        originApiary,
        originLocation,
      } = req.body || {};

      if (!batchCode || typeof batchCode !== 'string') {
        res.status(400).json({
          success: false,
          status: 'verification_unavailable',
          error: 'batchCode is required for provenance verification.',
        });
        return;
      }

      const result = await verifyBatchOnChain({
        batchCode,
        honeyType: honeyType || '',
        harvestDate: harvestDate || '',
        quantity: quantity ?? 0,
        unit,
        hiveId,
        originApiary,
        originLocation,
      });

      res.json({ success: result.verified, ...result });
    } catch (err: any) {
      next(err);
    }
  }
);

// 6. Secure ESP32 Hardware Telemetry Ingestion Endpoint (with per-device/IP rate limiting)
const telemetryRateLimiter = createTelemetryRateLimiter();

app.post(
  '/api/telemetry/reading',
  telemetryRateLimiter,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const deviceKey = (req.header('X-Device-Key') || req.header('x-device-key'))?.trim();
      if (!validateDeviceApiKey(deviceKey, req.body?.deviceId)) {
        res.status(401).json({
          success: false,
          error: 'Unauthorized hardware device: missing or invalid X-Device-Key.',
        });
        return;
      }

      const result = await processTelemetryIngestion(req.body);
      res.status(201).json(result);
    } catch (err: any) {
      if (err instanceof TelemetryValidationError) {
        res.status(400).json({ success: false, error: err.message });
        return;
      }
      if (err instanceof DeviceNotFoundError) {
        res.status(404).json({ success: false, error: err.message });
        return;
      }
      if (err instanceof DuplicateReadingError || err instanceof AmbiguousDeviceMappingError) {
        res.status(409).json({ success: false, error: err.message });
        return;
      }
      if (err instanceof OutOfOrderReadingError) {
        res.status(422).json({ success: false, error: err.message });
        return;
      }

      console.error('[Telemetry Ingest Error]', err?.message || err);
      res.status(500).json({
        success: false,
        error: 'Internal server error while processing telemetry reading.',
      });
    }
  }
);

// Global Error Handler
app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
  console.error('[API Server Error]', err?.message || err);
  const status = err instanceof UnsupportedAudioFormatError ? 400 : err.status || 500;
  res.status(status).json({
    success: false,
    error: err.message || 'Internal voice assistant server error',
  });
});

// Start listening when executed directly (bind 0.0.0.0 for Railway / container routing)
let server: ReturnType<typeof app.listen> | undefined;
if (require.main === module) {
  server = app.listen(config.port, '0.0.0.0', async () => {
    console.log(`🐝 HoneyChain Backend listening on 0.0.0.0:${config.port}`);
    try {
      const index = await loadKnowledgeIndex();
      console.log(`📚 RAG Knowledge Base ready: ${index.length} chunks indexed.`);
    } catch (err: any) {
      console.warn('⚠️ Could not load RAG index on startup:', err.message);
    }
  });
}

export { server };
