import { GoogleGenerativeAI } from '@google/generative-ai';
import { config } from '../config';
import { BeekeeperContext, KnowledgeChunk, LLMAnswer, SupportedLanguage } from '../types';

export interface LLMHistoryTurn {
  user: string;
  assistant: string;
  language?: string;
}

export interface ILLMProvider {
  name: string;
  generateAnswer(params: {
    question: string;
    language: SupportedLanguage;
    beekeeperContext: BeekeeperContext | null;
    retrievedKnowledge?: KnowledgeChunk[];
    history?: LLMHistoryTurn[];
    isCodeMixed?: boolean;
    languageUncertain?: boolean;
    onToken?: (delta: string) => void;
  }): Promise<LLMAnswer>;
}

export class GeminiLLMProvider implements ILLMProvider {
  name = 'Gemini-Grounded-LLM';
  private client: GoogleGenerativeAI | null = null;

  constructor() {
    if (config.geminiApiKey) {
      this.client = new GoogleGenerativeAI(config.geminiApiKey);
    }
  }

  async generateAnswer({
    question,
    language,
    beekeeperContext,
    retrievedKnowledge = [],
    history = [],
    isCodeMixed = false,
    languageUncertain = false,
    onToken,
  }: {
    question: string;
    language: SupportedLanguage;
    beekeeperContext: BeekeeperContext | null;
    retrievedKnowledge?: KnowledgeChunk[];
    history?: LLMHistoryTurn[];
    isCodeMixed?: boolean;
    languageUncertain?: boolean;
    onToken?: (delta: string) => void;
  }): Promise<LLMAnswer> {
    if (!this.client) {
      throw new Error('Gemini API key not configured for LLM answering. Add GEMINI_API_KEY in server/.env.');
    }

    const generationConfig: Record<string, any> = {
      temperature: 0.2,
      maxOutputTokens: 130,
    };
    if (config.geminiModel.includes('2.5')) {
      generationConfig.thinkingConfig = { thinkingBudget: 0 };
    }

    const model = this.client.getGenerativeModel({
      model: config.geminiModel,
      generationConfig: generationConfig as any,
    });

    // Format Retrieved RAG Knowledge context
    const knowledgeText = retrievedKnowledge.length > 0
      ? retrievedKnowledge
          .map((k, idx) => `[Doc ${idx + 1}: ${k.title}] (${k.id})\n${k.content}`)
          .join('\n\n')
      : 'No specific HoneyChain doc matched; use general apiculture knowledge if the question is general.';

    // Format compact Beekeeper Hive & Batch Context
    let userContextText = 'No personal hive/batch lookup needed for this general question.';
    if (beekeeperContext) {
      const hivesList = beekeeperContext.hives.length > 0
        ? beekeeperContext.hives.slice(0, 6).map(h =>
            `${h.name}: status=${h.status}, weight=${h.weight != null ? `${h.weight} kg` : 'N/A'}, temp=${h.temperature != null ? `${h.temperature}°C` : 'N/A'}, sensor=${h.sensorStatus || 'none'}`
          ).join(' | ')
        : '0 hives registered.';

      const batchesList = beekeeperContext.recentBatches.length > 0
        ? beekeeperContext.recentBatches.slice(0, 4).map(b => `${b.batchCode} (${b.honeyType}, ${b.quantity} kg)`).join(', ')
        : 'None';

      userContextText = `Beekeeper: ${beekeeperContext.displayName} (${beekeeperContext.state || 'Karnataka'}). Hives(${beekeeperContext.hivesCount}): ${hivesList}. Batches: ${batchesList}.`;
    }

    const historyText = history.length > 0
      ? history.slice(-3).map((t, i) => `Turn ${i + 1} (${t.language || 'unknown'}): User="${t.user}" -> Assistant="${t.assistant}"`).join('\n')
      : 'None';

    const langNameMap: Record<string, string> = {
      'kn-IN': 'Kannada (ಕನ್ನಡ)',
      kn: 'Kannada (ಕನ್ನಡ)',
      'hi-IN': 'Hindi (हिन्दी)',
      hi: 'Hindi (हिन्दी)',
      'en-IN': 'Indian English',
      en: 'English',
    };
    const targetLang = langNameMap[language] || 'the exact language spoken by the user';

    const systemPrompt = `You are "Talk to HoneyChain", an expert, friendly Indian apiculture voice assistant.

MULTILINGUAL RULES (STRICT):
1. Reply ONLY in ${targetLang}${isCodeMixed ? ' (keep natural mixed-language phrasing with English technical terms as spoken)' : ''}.
2. Kannada input MUST receive Kannada script (ಕನ್ನಡ). Hindi input MUST receive Devanagari (हिन्दी). English input MUST receive English.
3. NEVER switch to English because context labels or prior history turns are in English.
4. Preserve HoneyChain technical terms (HoneyChain, DS18B20, HX711, ESP32, °C, kg, batch codes) without translating them.
5. ${languageUncertain ? 'Language detection confidence was low: use conversation context or ask briefly in Kannada/Hindi/English which language they prefer.' : 'Keep the tone warm, concise, and practical.'}

KNOWLEDGE & DATA GROUNDING RULES:
1. GENERAL BEEKEEPING QUESTIONS: Use RETRIEVED KNOWLEDGE below when relevant, or your apiculture expertise when no doc matched. NEVER say "I don't have enough details" for general beekeeping questions.
2. PERSONAL DATA QUESTIONS (user's own hives, temperatures, weights, batches, sensors, alerts): Answer using ONLY HIVE DATA below. Never invent readings, weights, temperatures, or batch codes. If specific personal data is missing or unavailable, state clearly what specific record is unavailable.
3. MIXED QUESTIONS: Clearly separate what your HIVE DATA shows from your general beekeeping recommendation.
4. FOLLOW-UPS: Use RECENT HISTORY for references like "that hive", "yesterday", or "improve it".
5. SPOKEN FORMAT: 1 to 2 crisp sentences (under 45 words). NO markdown (*, #, _, \`, bullet points) and NO URLs.

RETRIEVED KNOWLEDGE:
${knowledgeText}

HIVE DATA: ${userContextText}
RECENT HISTORY (for follow-up context; never override current language):
${historyText}`;

    const userPrompt = `Question (${targetLang}): "${question}"
Answer in ${targetLang}:`;

    console.log(
      `[LLM] Streaming answer using ${config.geminiModel} in ${targetLang} (hasUserCtx=${Boolean(beekeeperContext)}, hives=${beekeeperContext?.hivesCount ?? 0}, history=${history.length})...`
    );
    const llmStart = Date.now();
    let firstTokenMs: number | undefined;
    let rawText = '';

    // True v1beta SSE streaming with thinkingBudget=0 for fast TTFT (~400-700ms)
    const sseEndpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      config.geminiModel
    )}:streamGenerateContent?alt=sse&key=${encodeURIComponent(config.geminiApiKey)}`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 14000);
    try {
      const res = await fetch(sseEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: `${systemPrompt}\n\n${userPrompt}` }] }],
          generationConfig,
        }),
        signal: controller.signal,
      });

      if (!res.ok || !res.body) {
        const errBody = await res.text().catch(() => '');
        throw new Error(`Gemini SSE HTTP ${res.status}: ${errBody.slice(0, 160)}`);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let sseBuffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        sseBuffer += decoder.decode(value, { stream: true });

        let newlineIdx = sseBuffer.indexOf('\n');
        while (newlineIdx !== -1) {
          const line = sseBuffer.slice(0, newlineIdx).trim();
          sseBuffer = sseBuffer.slice(newlineIdx + 1);
          if (line.startsWith('data:')) {
            const jsonStr = line.slice(5).trim();
            if (jsonStr && jsonStr !== '[DONE]') {
              try {
                const parsed = JSON.parse(jsonStr);
                const part = parsed?.candidates?.[0]?.content?.parts?.[0]?.text || '';
                if (part) {
                  if (firstTokenMs === undefined) {
                    firstTokenMs = Date.now() - llmStart;
                  }
                  rawText += part;
                  if (onToken) onToken(part);
                }
              } catch (_) {}
            }
          }
          newlineIdx = sseBuffer.indexOf('\n');
        }
      }
    } finally {
      clearTimeout(timer);
    }

    if (!rawText.trim()) {
      // Single clean fallback via SDK generateContent if SSE yielded empty
      const fallbackRes = await model.generateContent([{ text: systemPrompt }, { text: userPrompt }]);
      rawText = fallbackRes.response.text();
      if (firstTokenMs === undefined) firstTokenMs = Date.now() - llmStart;
    }

    let responseText = rawText.trim();
    if (!responseText) {
      throw new Error('Gemini returned an empty response.');
    }
    console.log(`[LLM] Gemini response status=OK, ttft=${firstTokenMs ?? 0}ms, chars=${responseText.length}`);
    const needsEscalation =
      responseText.includes('[NEEDS_ESCALATION]') ||
      responseText.toLowerCase().includes('not available in the current knowledge') ||
      responseText.includes('ಮಾಹಿತಿ ಲಭ್ಯವಿಲ್ಲ') ||
      responseText.includes('जानकारी उपलब्ध नहीं');

    // Clean any tags and ensure no markdown characters remain
    responseText = responseText
      .replace(/\[NEEDS_ESCALATION\]/g, '')
      .replace(/[*_#`~[\](){}<>|\\]/g, '')
      .replace(/https?:\/\/\S+/g, '')
      .replace(/\s+/g, ' ')
      .trim();

    const citations = retrievedKnowledge.map(k => `${k.title} (${k.id})`);

    return {
      text: responseText,
      isGrounded: true,
      needsEscalation,
      citations,
      provider: this.name,
      firstTokenMs,
      isMock: false,
    };
  }
}

/**
 * Local Fallback LLM Provider for offline / mock testing
 * Only active when ALLOW_MOCK=true
 */
export class LocalFallbackLLMProvider implements ILLMProvider {
  name = 'Local-Mock-LLM';

  async generateAnswer({
    question,
    language,
    beekeeperContext,
    retrievedKnowledge,
  }: {
    question: string;
    language: SupportedLanguage;
    beekeeperContext: BeekeeperContext | null;
    retrievedKnowledge: KnowledgeChunk[];
  }): Promise<LLMAnswer> {
    const isKn = language.startsWith('kn');
    const isHi = language.startsWith('hi');

    let text = '';
    const citations = retrievedKnowledge.slice(0, 2).map(k => `${k.title} (${k.id})`);

    if (question.toLowerCase().includes('weight') || question.includes('ತೂಕ') || question.includes('वजन')) {
      const hiveCount = beekeeperContext?.hivesCount ?? 0;
      const firstHive = beekeeperContext?.hives[0];
      const weightStr = firstHive?.weight ? `${firstHive.weight} kg` : 'unavailable';

      if (isKn) {
        text = `ನಿಮ್ಮ ಜೇನುತೋಟದಲ್ಲಿ ${hiveCount} ಪೆಟ್ಟಿಗೆಗಳು ನೋಂದಾಯಿತವಾಗಿವೆ. ಮೊದಲ ಪೆಟ್ಟಿಗೆಯ ತೂಕ ${weightStr} ಆಗಿದೆ.`;
      } else if (isHi) {
        text = `आपकी मधुमक्खीशाला में ${hiveCount} बक्से पंजीकृत हैं। पहले बक्से का वजन ${weightStr} है।`;
      } else {
        text = `You have ${hiveCount} registered hive. The latest measured weight for your primary hive is ${weightStr}.`;
      }
    } else {
      if (isKn) {
        text = `ಹನಿಚೈನ್ ಸಹಾಯವಾಣಿಗೆ ಸುಸ್ವಾಗತ. ಜೇನು ಪೆಟ್ಟಿಗೆ, ತೂಕದ ಸೆನ್ಸಾರ್, ಅಥವಾ ಸರ್ಕಾರಿ ಯೋಜನೆಗಳ ಕುರಿತು ನೀವು ಪ್ರಶ್ನೆ ಕೇಳಬಹುದು.`;
      } else if (isHi) {
        text = `हनीचेन वॉयस सपोर्ट में आपका स्वागत है। आप अपने बक्से, सेंसर, या योजनाओं के बारे में पूछ सकते हैं।`;
      } else {
        text = `Welcome to HoneyChain Voice Support. You can ask about your hive weights, harvest tracking, or government apiculture schemes.`;
      }
    }

    return {
      text,
      isGrounded: true,
      needsEscalation: false,
      citations,
      provider: this.name,
      isMock: true,
    };
  }
}

let cachedGeminiLLM: GeminiLLMProvider | null = null;

export function createLLMProvider(): ILLMProvider {
  if (config.geminiApiKey) {
    if (!cachedGeminiLLM) {
      cachedGeminiLLM = new GeminiLLMProvider();
    }
    return cachedGeminiLLM;
  }
  if (config.allowMock) {
    return new LocalFallbackLLMProvider();
  }
  throw new Error('LLM Provider unavailable: GEMINI_API_KEY is not set in server/.env.');
}
