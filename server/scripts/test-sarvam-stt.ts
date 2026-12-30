import assert from 'assert';
import { config } from '../src/config';
import {
  SarvamSTTProvider,
  UnsupportedAudioFormatError,
  SarvamTimeoutError,
  SarvamAuthError,
  splitWavBufferIfNeeded,
} from '../src/providers/sarvamStt';
import { ResilientSTTProvider } from '../src/providers/stt';
import { createTTSProvider } from '../src/providers/tts';
import { processVoiceSupportTurn, needsHoneyChainDataLookup } from '../src/pipeline';

function createSyntheticWav(durationSeconds: number, sampleRate = 8000): Buffer {
  const numSamples = Math.floor(durationSeconds * sampleRate);
  const dataSize = numSamples * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16); // PCM
  buf.writeUInt16LE(1, 20);  // Linear PCM
  buf.writeUInt16LE(1, 22);  // Mono
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28); // ByteRate
  buf.writeUInt16LE(2, 32);  // BlockAlign
  buf.writeUInt16LE(16, 34); // BitsPerSample
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataSize, 40);
  return buf;
}

async function runMockedSarvamTests() {
  console.log('\n======================================================');
  console.log('🐝 HoneyChain Sarvam AI STT & Pipeline Tests (MOCKED)');
  console.log('======================================================\n');

  let passed = 0;
  const test = async (name: string, fn: () => Promise<void>) => {
    await fn();
    passed++;
    console.log(`✅ PASS [MOCKED]: ${name}`);
  };

  // 1. Kannada, Hindi, English, Code-mix & Auto-detect
  await test('Kannada (kn-IN) uses saaras:v4 transcribe mode & preserves script', async () => {
    let capturedForm: FormData | null = null;
    const provider = new SarvamSTTProvider({
      apiKey: 'test_key',
      fetchImpl: (async (_url: any, init: any) => {
        capturedForm = init.body as FormData;
        return new Response(
          JSON.stringify({
            request_id: 'req_kn',
            transcript: 'ನನ್ನ ಜೇನು ಪೆಟ್ಟಿಗೆಯ ತೂಕ ಎಷ್ಟು?',
            language_code: 'kn-IN',
            language_probability: 0.98,
          }),
          { status: 200 }
        );
      }) as any,
    });

    const res = await provider.transcribe(Buffer.alloc(2048, 1), 'audio/m4a', 'kn-IN');
    assert.strictEqual(res.text, 'ನನ್ನ ಜೇನು ಪೆಟ್ಟಿಗೆಯ ತೂಕ ಎಷ್ಟು?');
    assert.strictEqual(res.language, 'kn-IN');
    assert.strictEqual(res.provider, 'Sarvam-Saaras-v4');
    assert.strictEqual(capturedForm!.get('model'), 'saaras:v4');
    assert.strictEqual(capturedForm!.get('mode'), 'transcribe');
    assert.strictEqual(capturedForm!.get('language_code'), 'kn-IN');
  });

  await test('Hindi (hi-IN) transcription preserves Devanagari transcript', async () => {
    const provider = new SarvamSTTProvider({
      apiKey: 'test_key',
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            request_id: 'req_hi',
            transcript: 'मेरे बक्से का तापमान कितना है?',
            language_code: 'hi-IN',
            language_probability: 0.96,
          }),
          { status: 200 }
        )) as any,
    });

    const res = await provider.transcribe(Buffer.alloc(2048, 1), 'audio/m4a', 'hi-IN');
    assert.strictEqual(res.text, 'मेरे बक्से का तापमान कितना है?');
    assert.strictEqual(res.language, 'hi-IN');
  });

  await test('English (en-IN) transcription works with keyterms', async () => {
    let capturedKeyterms = '';
    const provider = new SarvamSTTProvider({
      apiKey: 'test_key',
      fetchImpl: (async (_url: any, init: any) => {
        capturedKeyterms = String((init.body as FormData).get('keyterms') || '');
        return new Response(
          JSON.stringify({
            request_id: 'req_en',
            transcript: 'Check HoneyChain moisture for batch HC-2026-DEMO',
            language_code: 'en-IN',
            language_probability: 0.99,
          }),
          { status: 200 }
        );
      }) as any,
    });

    const res = await provider.transcribe(Buffer.alloc(2048, 1), 'audio/wav', 'en-IN');
    assert.strictEqual(res.text, 'Check HoneyChain moisture for batch HC-2026-DEMO');
    assert.strictEqual(res.language, 'en-IN');
    assert(capturedKeyterms.includes('HoneyChain'));
  });

  await test('Automatic language detection + codemix mode for unknown/auto', async () => {
    let capturedForm: FormData | null = null;
    const provider = new SarvamSTTProvider({
      apiKey: 'test_key',
      fetchImpl: (async (_url: any, init: any) => {
        capturedForm = init.body as FormData;
        return new Response(
          JSON.stringify({
            request_id: 'req_auto',
            transcript: 'Nanna hive temperature 35 degrees ide',
            language_code: 'kn-IN',
            language_probability: 0.89,
          }),
          { status: 200 }
        );
      }) as any,
    });

    const res = await provider.transcribe(Buffer.alloc(2048, 1), 'audio/m4a', 'auto', 'codemix');
    assert.strictEqual(capturedForm!.get('language_code'), 'unknown');
    assert.strictEqual(capturedForm!.get('mode'), 'codemix');
    assert.strictEqual(res.language, 'kn-IN');
    assert.strictEqual(res.text, 'Nanna hive temperature 35 degrees ide');
  });

  // 2. Empty audio & invalid audio format
  await test('Empty audio returns [unintelligible] without calling Sarvam API', async () => {
    let called = false;
    const provider = new SarvamSTTProvider({
      apiKey: 'test_key',
      fetchImpl: (async () => {
        called = true;
        return new Response('{}', { status: 200 });
      }) as any,
    });
    const res = await provider.transcribe(Buffer.alloc(0), 'audio/m4a', 'kn-IN');
    assert.strictEqual(res.text, '[unintelligible]');
    assert.strictEqual(called, false);
  });

  await test('Invalid audio format throws UnsupportedAudioFormatError', async () => {
    const provider = new SarvamSTTProvider({ apiKey: 'test_key' });
    await assert.rejects(
      () => provider.transcribe(Buffer.alloc(2048, 1), 'application/pdf', 'en-IN'),
      (err: any) => err instanceof UnsupportedAudioFormatError
    );
  });

  // 3. >30s WAV chunking
  await test('WAV audio exceeding 30s is split safely into <=28s chunks without truncation', async () => {
    const longWav = createSyntheticWav(35, 8000);
    const chunks = splitWavBufferIfNeeded(longWav);
    assert(chunks && chunks.length === 2, 'Expected 35s WAV to split into 2 chunks');

    let callCount = 0;
    const provider = new SarvamSTTProvider({
      apiKey: 'test_key',
      fetchImpl: (async () => {
        callCount++;
        return new Response(
          JSON.stringify({
            transcript: callCount === 1 ? 'First half of hive check' : 'second half of hive check',
            language_code: 'en-IN',
            language_probability: 0.95,
          }),
          { status: 200 }
        );
      }) as any,
    });

    const res = await provider.transcribe(longWav, 'audio/wav', 'en-IN');
    assert.strictEqual(callCount, 2);
    assert.strictEqual(res.text, 'First half of hive check second half of hive check');
  });

  // 4. Timeout & Authentication errors
  await test('Sarvam timeout throws SarvamTimeoutError', async () => {
    const provider = new SarvamSTTProvider({
      apiKey: 'test_key',
      timeoutMs: 30,
      fetchImpl: ((_url: any, init: any) =>
        new Promise((_resolve, reject) => {
          init.signal.addEventListener('abort', () => {
            const err = new Error('The operation was aborted');
            err.name = 'AbortError';
            reject(err);
          });
        })) as any,
    });

    await assert.rejects(
      () => provider.transcribe(Buffer.alloc(2048, 1), 'audio/m4a', 'en-IN'),
      (err: any) => err instanceof SarvamTimeoutError
    );
  });

  await test('Sarvam 401/403 authentication failure throws SarvamAuthError without leaking key', async () => {
    const secret = 'sk_sarvam_secret_never_leak';
    const provider = new SarvamSTTProvider({
      apiKey: secret,
      fetchImpl: (async () => new Response('Unauthorized', { status: 401 })) as any,
    });

    await assert.rejects(
      () => provider.transcribe(Buffer.alloc(2048, 1), 'audio/m4a', 'en-IN'),
      (err: any) => err instanceof SarvamAuthError && !String(err.message).includes(secret)
    );
  });

  // 5. Provider fallback & pipeline integration (MOCKED mode)
  await test('ResilientSTTProvider uses Sarvam first and falls back cleanly when configured', async () => {
    const prevProvider = config.sttProvider;
    const prevSarvamKey = config.sarvamApiKey;
    const prevAllowMock = config.allowMock;

    try {
      config.sttProvider = 'sarvam';
      config.sarvamApiKey = '';
      config.allowMock = true;

      const resilient = new ResilientSTTProvider();
      const res = await resilient.transcribe(Buffer.alloc(2048, 1), 'audio/m4a', 'kn-IN');
      assert.strictEqual(res.isMock, true);
      assert(res.text.length > 0);
    } finally {
      config.sttProvider = prevProvider;
      config.sarvamApiKey = prevSarvamKey;
      config.allowMock = prevAllowMock;
    }
  });

  await test('Full pipeline (textQuery + RAG + bounded context) works in offline mock mode', async () => {
    const prevAllowMock = config.allowMock;
    const prevGemini = config.geminiApiKey;
    try {
      config.allowMock = true;
      config.geminiApiKey = '';
      const turn = await processVoiceSupportTurn({
        textQuery: 'How do I check moisture before harvesting honey?',
        language: 'en-IN',
        uid: 'test_user_isolation_1',
        history: [{ user: 'Hello', assistant: 'Hi!', language: 'en-IN' }],
        skipTts: true,
      });
      assert.strictEqual(turn.success, true);
      assert(turn.metrics.ragLatencyMs >= 0);
      assert.strictEqual(turn.transcript, 'How do I check moisture before harvesting honey?');
      assert(turn.answerText.length > 0);
    } finally {
      config.allowMock = prevAllowMock;
      config.geminiApiKey = prevGemini;
    }
  });

  await test('Intent gate skips data lookup for general questions and enables it for hive/batch questions', async () => {
    assert.strictEqual(needsHoneyChainDataLookup('When should I harvest honey?'), false);
    assert.strictEqual(needsHoneyChainDataLookup('ನಮಸ್ಕಾರ, ಹೇಗಿದ್ದೀರಿ?'), false);
    assert.strictEqual(needsHoneyChainDataLookup('What is my hive temperature and weight?'), true);
    assert.strictEqual(needsHoneyChainDataLookup('ನನ್ನ ಪೆಟ್ಟಿಗೆಯ ತೂಕ ಎಷ್ಟು?'), true);
    assert.strictEqual(needsHoneyChainDataLookup('मेरे बक्से का तापमान कितना है?'), true);
    assert.strictEqual(needsHoneyChainDataLookup('Show my batch status'), true);
  });

  await test('English conversation history does not override current Kannada input language', async () => {
    const prevAllowMock = config.allowMock;
    const prevGemini = config.geminiApiKey;
    try {
      config.allowMock = true;
      config.geminiApiKey = '';
      const turn = await processVoiceSupportTurn({
        textQuery: 'ನನ್ನ ಪೆಟ್ಟಿಗೆಯ ತೂಕ ಎಷ್ಟು?',
        language: 'en-IN',
        uid: 'test_user_isolation_1',
        history: [{ user: 'Hello', assistant: 'Welcome to HoneyChain.', language: 'en-IN' }],
        skipTts: true,
      });
      assert.strictEqual(turn.language, 'kn-IN');
      assert(/[\u0C80-\u0CFF]/.test(turn.answerText));
    } finally {
      config.allowMock = prevAllowMock;
      config.geminiApiKey = prevGemini;
    }
  });

  console.log(`\n📊 Sarvam STT & Pipeline Test Results: ${passed} passed, 0 failed\n`);
}

async function runLiveSarvamVerification() {
  if (!config.sarvamApiKey) {
    throw new Error('SARVAM_API_KEY is not set in server/.env.');
  }

  console.log('\n======================================================');
  console.log('🎙️  HoneyChain Sarvam AI LIVE API Verification');
  console.log('======================================================\n');

  const tts = createTTSProvider();
  const sarvam = new SarvamSTTProvider();

  // 1. Live English STT test using synthesized speech
  const enAudio = await tts.synthesize('What is the ideal moisture for raw honey harvest?', 'en-IN');
  const enBuf = Buffer.from(enAudio.audioBase64, 'base64');
  const tEn = Date.now();
  const enStt = await sarvam.transcribe(enBuf, enAudio.mimeType, 'en-IN');
  const enMs = Date.now() - tEn;
  console.log(`✅ LIVE [en-IN] (${enMs}ms): "${enStt.text}" (detected=${enStt.language}, provider=${enStt.provider})`);
  assert(enStt.text && enStt.text !== '[unintelligible]', 'Expected non-empty English live transcript');

  // 2. Live Kannada STT test
  const knAudio = await tts.synthesize('ಜೇನುತುಪ್ಪ ಕೊಯ್ಲು ಮಾಡಲು ಸರಿಯಾದ ಸಮಯ ಯಾವುದು?', 'kn-IN');
  const knBuf = Buffer.from(knAudio.audioBase64, 'base64');
  const tKn = Date.now();
  const knStt = await sarvam.transcribe(knBuf, knAudio.mimeType, 'kn-IN');
  const knMs = Date.now() - tKn;
  console.log(`✅ LIVE [kn-IN] (${knMs}ms): "${knStt.text}" (detected=${knStt.language}, provider=${knStt.provider})`);
  assert(knStt.text && knStt.text !== '[unintelligible]', 'Expected non-empty Kannada live transcript');

  // 3. Live End-to-End Pipeline (Sarvam STT -> RAG -> Gemini -> TTS)
  const turn = await processVoiceSupportTurn({
    audioBuffer: enBuf,
    mimeType: enAudio.mimeType,
    language: 'en-IN',
    uid: 'live_sarvam_test_user',
  });
  console.log('\n✅ LIVE FULL PIPELINE:');
  console.log(`   Providers:  STT=${turn.providers?.stt} | LLM=${turn.providers?.llm} | TTS=${turn.providers?.tts}`);
  console.log(`   Transcript: "${turn.transcript}"`);
  console.log(`   Answer:     "${turn.answerText.slice(0, 140)}..."`);
  console.log(`   Citations:  ${turn.citations.length}`);
  console.log(`   Metrics:    STT=${turn.metrics.sttLatencyMs}ms | RAG=${turn.metrics.ragLatencyMs}ms | LLM=${turn.metrics.llmLatencyMs}ms | TTS=${turn.metrics.ttsLatencyMs}ms | Total=${turn.metrics.totalLatencyMs}ms`);
  assert.strictEqual(turn.success, true);
  assert.strictEqual(turn.providers?.stt, 'Sarvam-Saaras-v4');
  assert(turn.answerText.length > 0);
}

(async () => {
  await runMockedSarvamTests();
  if (process.argv.includes('--live')) {
    await runLiveSarvamVerification();
  }
})().catch((err) => {
  console.error('❌ Test failure:', err?.message || err);
  process.exit(1);
});
