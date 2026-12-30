import { createSTTProvider } from './providers/stt';
import { createLLMProvider } from './providers/llm';
import { createTTSProvider } from './providers/tts';
import { retrieveRelevantChunksWithDiagnostics, RetrievalDiagnostics } from './rag/retrieve';
import { fetchBeekeeperContext } from './services/userContext';
import { logVoiceTurn } from './services/supportLogger';
import { SupportedLanguage, VoiceSupportResponse, VoiceTurnMetrics } from './types';

export interface ConversationTurn {
  user?: string;
  assistant?: string;
  language?: string;
}

const PERSONAL_POSSESSIVE_PATTERN =
  /\b(my|mine|our|this hive|that hive|that colony|this batch|that batch|yesterday|today|latest|current|registered|alert|alerts|notification)\b|HC-\d{4}-[A-Z0-9]+|(?:ನನ್ನ|ನಮ್ಮ|ಈ ಪೆಟ್ಟಿಗೆ|ಆ ಪೆಟ್ಟಿಗೆ|ನಿನ್ನೆ|ಇಂದು|ಪ್ರಸ್ತುತ|मेरा|मेरे|मेरी|हमारा|इस बक्से|उस बक्से|कल|आज|अभी)/i;

const PERSONAL_ENTITY_PATTERN =
  /\b(hive|hives|colony|colonies|box|boxes|temp|temperature|weight|kg|humidity|battery|batch|batches|harvest|harvested|inspect|inspection|device|sensor|esp32|hx711|ds18b20|status|reading|readings|apiary)\b|(?:ಪೆಟ್ಟಿಗೆ|ತೂಕ|ತಾಪಮಾನ|ಬ್ಯಾಚ್|ಸೆನ್ಸಾರ್|ಸ್ಥಿತಿ|ಕೊಯ್ಲು|बक्सा|बक्से|वजन|तापमान|बैच|सेंसर|स्थिति|कटाई)/i;

const FOLLOWUP_REFERENCE_PATTERN =
  /\b(it|its|that|this|yesterday|improve it|for that|how about)\b|(?:ಅದರ|ಅದು|ನಿನ್ನೆ|उसका|उसकी|वह|कल)/i;

export function needsHoneyChainDataLookup(
  transcript: string,
  history: ConversationTurn[] = []
): boolean {
  const clean = String(transcript || '').trim();
  if (!clean) return false;

  const hasPersonalPossessive = PERSONAL_POSSESSIVE_PATTERN.test(clean);
  const hasEntity = PERSONAL_ENTITY_PATTERN.test(clean);
  if (hasPersonalPossessive && hasEntity) return true;

  // Follow-up referencing previous personal hive/batch turn (e.g. "how can I improve it?", "what about yesterday?")
  if (FOLLOWUP_REFERENCE_PATTERN.test(clean) && history.length > 0) {
    const prevCombined = history.map((h) => `${h.user || ''} ${h.assistant || ''}`).join(' ');
    if (PERSONAL_ENTITY_PATTERN.test(prevCombined) || PERSONAL_POSSESSIVE_PATTERN.test(prevCombined)) {
      return true;
    }
  }

  return false;
}

const ROMANIZED_KANNADA_HINT =
  /\b(jenu|pettige|petige|tuka|thuka|eshtu|yenu|enu|madabeku|madbeku|hegide|hege|baralu|koylu|nanna|namma|ide|illa)\b/i;
const ROMANIZED_HINDI_HINT =
  /\b(shahad|madhumakkhi|baksa|bakse|vajan|wajan|tapman|kaise|kitna|kitni|mera|mere|hamara|kab|nikalne|chahiye)\b/i;

export async function processVoiceSupportTurn({
  audioBuffer,
  mimeType,
  language,
  uid,
  idToken,
  textQuery,
  history,
  skipTts = false,
}: {
  audioBuffer?: Buffer;
  mimeType?: string;
  language: SupportedLanguage;
  uid: string;
  idToken?: string;
  textQuery?: string;
  history?: ConversationTurn[];
  skipTts?: boolean;
}): Promise<VoiceSupportResponse> {
  const startTime = Date.now();
  const metrics: VoiceTurnMetrics = {
    sttLatencyMs: 0,
    userContextLatencyMs: 0,
    ragLatencyMs: 0,
    embeddingLatencyMs: 0,
    vectorSearchLatencyMs: 0,
    llmFirstTokenMs: 0,
    llmLatencyMs: 0,
    ttsFirstAudioMs: 0,
    ttsLatencyMs: 0,
    totalLatencyMs: 0,
  };

  const sttProvider = createSTTProvider();
  const llmProvider = createLLMProvider();
  const ttsProvider = createTTSProvider();

  console.log(`\n--- [Pipeline] New Turn for ${uid} (language: ${language}) ---`);
  console.log(`Providers: STT=${sttProvider.name} | LLM=${llmProvider.name} | TTS=${ttsProvider.name}`);

  let transcript = (textQuery || '').trim();
  let detectedLang = language;
  let sttUsedName = sttProvider.name;
  let isMockResponse = false;
  let isCodeMixed = false;
  let languageUncertain = false;

  // 1. Speech-to-Text
  if (!transcript && audioBuffer && audioBuffer.length > 0) {
    const sttStart = Date.now();
    const sttRes = await sttProvider.transcribe(audioBuffer, mimeType || 'audio/m4a', language);
    metrics.sttLatencyMs = Date.now() - sttStart;
    metrics.sarvamApiMs = sttRes.sarvamApiMs;
    metrics.sttAudioBytes = sttRes.audioBytes ?? audioBuffer.length;
    metrics.sttModel = sttRes.model;
    metrics.sttMode = sttRes.mode;
    transcript = sttRes.text.trim();
    isCodeMixed = Boolean(sttRes.isCodeMixed);
    languageUncertain = Boolean(sttRes.languageUncertain);
    if (/[\u0C80-\u0CFF]/.test(transcript) || ROMANIZED_KANNADA_HINT.test(transcript)) {
      detectedLang = 'kn-IN';
    } else if (/[\u0900-\u097F]/.test(transcript) || ROMANIZED_HINDI_HINT.test(transcript)) {
      detectedLang = 'hi-IN';
    } else if (language.startsWith('kn') || language.startsWith('hi')) {
      detectedLang = language;
    } else if (sttRes.language) {
      detectedLang = sttRes.language;
    }
    sttUsedName = sttRes.provider || sttProvider.name;
    if (sttRes.isMock) isMockResponse = true;
    console.log(`[Pipeline] Transcribed in ${metrics.sttLatencyMs}ms: "${transcript}" (language: ${detectedLang})`);
  } else {
    if (/[\u0C80-\u0CFF]/.test(transcript) || ROMANIZED_KANNADA_HINT.test(transcript)) {
      detectedLang = 'kn-IN';
    } else if (/[\u0900-\u097F]/.test(transcript) || ROMANIZED_HINDI_HINT.test(transcript)) {
      detectedLang = 'hi-IN';
    }
    const hasIndic = /[\u0C80-\u0CFF\u0900-\u097F]/.test(transcript);
    const hasLatin = /[A-Za-z]{2,}/.test(transcript);
    isCodeMixed = hasIndic && hasLatin;
  }

  // Handle empty or unintelligible speech
  if (!transcript || transcript === '[unintelligible]') {
    const errorAnswers: Record<string, string> = {
      'kn-IN': 'ಧ್ವನಿ ಸ್ಪಷ್ಟವಾಗಿ ಕೇಳಿಸಲಿಲ್ಲ. ದಯವಿಟ್ಟು ಮೈಕ್ರೊಫೋನ್ ಬಟನ್ ಒತ್ತಿ ಹಿಡಿದು ಮತ್ತೆ ಮಾತನಾಡಿ.',
      kn: 'ಧ್ವನಿ ಸ್ಪಷ್ಟವಾಗಿ ಕೇಳಿಸಲಿಲ್ಲ. ದಯವಿಟ್ಟು ಮೈಕ್ರೊಫೋನ್ ಬಟನ್ ಒತ್ತಿ ಹಿಡಿದು ಮತ್ತೆ ಮಾತನಾಡಿ.',
      'hi-IN': 'आवाज साफ सुनाई नहीं दी। कृपया माइक्रोफोन दबाकर फिर से बोलें।',
      hi: 'आवाज साफ सुनाई नहीं दी। कृपया माइक्रोफोन दबाकर फिर से बोलें।',
      'en-IN': 'Could not clearly detect speech. Please press and hold the microphone to ask your question again.',
      en: 'Could not clearly detect speech. Please press and hold the microphone to ask your question again.',
    };
    const answerText = errorAnswers[detectedLang] || errorAnswers['en-IN'];

    const ttsStart = Date.now();
    const ttsRes = await ttsProvider.synthesize(answerText, detectedLang);
    metrics.ttsLatencyMs = Date.now() - ttsStart;
    metrics.totalLatencyMs = Date.now() - startTime;

    return {
      success: true,
      transcript: '[unintelligible]',
      answerText,
      audioBase64: ttsRes.audioBase64,
      audioMimeType: ttsRes.mimeType,
      onDeviceFallback: ttsRes.onDeviceFallback,
      citations: [],
      language: detectedLang,
      metrics,
      needsHumanSupport: false,
      providers: {
        stt: sttUsedName,
        llm: llmProvider.name,
        tts: ttsProvider.name,
      },
      isMock: isMockResponse,
    };
  }

  // Bound recent conversation history (last 3 turns, <=160 chars each)
  const boundedHistory = Array.isArray(history)
    ? history.slice(-3).map((h) => ({
        user: String(h?.user || '').slice(0, 160),
        assistant: String(h?.assistant || '').slice(0, 160),
        language: h?.language ? String(h.language) : undefined,
      }))
    : [];

  // 2. Fetch Beekeeper Context (Parallelized with RAG)
  const ctxStart = Date.now();
  const ragStart = Date.now();

  const [beekeeperContext, ragDiag] = await Promise.all([
    fetchBeekeeperContext(uid, idToken).catch((err) => {
      console.warn(`[Pipeline] Context fetch non-fatal notice: ${err.message}`);
      return null;
    }),
    retrieveRelevantChunksWithDiagnostics(transcript).catch((err): RetrievalDiagnostics => {
      console.warn(`[Pipeline] RAG retrieval non-fatal notice: ${err.message}`);
      return {
        results: [],
        embeddingLatencyMs: 0,
        vectorSearchLatencyMs: 0,
        embeddingProvider: 'error',
        embeddingDimensions: 0,
        cacheHit: false,
      };
    }),
  ]);

  const relevantChunks = ragDiag.results;
  metrics.userContextLatencyMs = Date.now() - ctxStart;
  metrics.ragLatencyMs = Date.now() - ragStart;
  metrics.embeddingLatencyMs = ragDiag.embeddingLatencyMs;
  metrics.vectorSearchLatencyMs = ragDiag.vectorSearchLatencyMs;
  console.log(
    `[Pipeline] Context fetched (${metrics.userContextLatencyMs}ms, hives=${beekeeperContext?.hivesCount ?? 0}, source=${beekeeperContext?.dataSource || 'none'}) & RAG retrieved ${relevantChunks.length} chunks (${metrics.ragLatencyMs}ms, embed=${metrics.embeddingLatencyMs}ms, search=${metrics.vectorSearchLatencyMs}ms)`
  );

  // 3. Grounded LLM Answering in the Detected Language
  const llmStart = Date.now();
  const llmAnswer = await llmProvider.generateAnswer({
    question: transcript,
    language: detectedLang,
    beekeeperContext,
    retrievedKnowledge: relevantChunks.map((r) => r.chunk),
    history: boundedHistory,
    isCodeMixed,
    languageUncertain,
  });
  metrics.llmLatencyMs = Date.now() - llmStart;
  metrics.llmFirstTokenMs = llmAnswer.firstTokenMs ?? metrics.llmLatencyMs;
  if (llmAnswer.isMock) isMockResponse = true;
  console.log(`[Pipeline] LLM answered in ${metrics.llmLatencyMs}ms (ttft=${metrics.llmFirstTokenMs}ms): "${llmAnswer.text}"`);

  // 4. Text-to-Speech Synthesis (skipped in progressive mode so text renders immediately)
  let ttsRes = {
    audioBase64: '',
    mimeType: 'audio/wav',
    provider: ttsProvider.name,
    firstAudioMs: 0,
    onDeviceFallback: false,
    isMock: false,
  };
  if (!skipTts) {
    const ttsStart = Date.now();
    const synth = await ttsProvider.synthesize(llmAnswer.text, detectedLang);
    metrics.ttsLatencyMs = Date.now() - ttsStart;
    metrics.ttsFirstAudioMs = synth.firstAudioMs ?? metrics.ttsLatencyMs;
    ttsRes = {
      audioBase64: synth.audioBase64,
      mimeType: synth.mimeType,
      provider: synth.provider || ttsProvider.name,
      firstAudioMs: synth.firstAudioMs ?? metrics.ttsLatencyMs,
      onDeviceFallback: Boolean(synth.onDeviceFallback),
      isMock: Boolean(synth.isMock),
    };
    if (ttsRes.isMock) isMockResponse = true;
    console.log(`[Pipeline] TTS generated ${ttsRes.audioBase64 ? `${ttsRes.audioBase64.length} base64 chars (${ttsRes.mimeType})` : 'fallback mode'} in ${metrics.ttsLatencyMs}ms`);
  } else {
    console.log('[Pipeline] Progressive mode: returning text immediately (skipTts=true).');
  }

  metrics.totalLatencyMs = Date.now() - startTime;
  console.log(`--- [Pipeline] Turn completed in ${metrics.totalLatencyMs}ms ---\n`);

  // 5. Asynchronous Turn Logging to Firestore
  logVoiceTurn({
    uid,
    transcript,
    answerText: llmAnswer.text,
    language: detectedLang,
    citations: llmAnswer.citations,
    metrics,
    success: true,
    needsHumanSupport: llmAnswer.needsEscalation,
  }).catch((err) => console.warn('[Pipeline] Logger notice:', err.message));

  return {
    success: true,
    transcript,
    answerText: llmAnswer.text,
    audioBase64: ttsRes.audioBase64,
    audioMimeType: ttsRes.mimeType,
    onDeviceFallback: ttsRes.onDeviceFallback,
    citations: llmAnswer.citations,
    language: detectedLang,
    metrics,
    needsHumanSupport: llmAnswer.needsEscalation,
    providers: {
      stt: sttUsedName,
      llm: llmAnswer.provider || llmProvider.name,
      tts: ttsRes.provider || ttsProvider.name,
    },
    isMock: isMockResponse,
    mockReason: isMockResponse ? 'ALLOW_MOCK was active or API keys unconfigured' : undefined,
  };
}
