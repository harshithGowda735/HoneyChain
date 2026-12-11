import { GoogleGenerativeAI } from '@google/generative-ai';
import { config } from '../config';
import { BeekeeperContext, KnowledgeChunk, LLMAnswer, SupportedLanguage } from '../types';

export interface ILLMProvider {
  name: string;
  generateAnswer(params: {
    question: string;
    language: SupportedLanguage;
    beekeeperContext: BeekeeperContext | null;
    retrievedKnowledge: KnowledgeChunk[];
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
    retrievedKnowledge,
  }: {
    question: string;
    language: SupportedLanguage;
    beekeeperContext: BeekeeperContext | null;
    retrievedKnowledge: KnowledgeChunk[];
  }): Promise<LLMAnswer> {
    if (!this.client) {
      throw new Error('Gemini API key not configured for LLM answering. Add GEMINI_API_KEY in server/.env.');
    }

    const generationConfig: Record<string, any> = {
      temperature: 0.25,
      maxOutputTokens: 220,
    };
    if (config.geminiModel.includes('2.5')) {
      // Disable Gemini 2.5 thinking tokens so voice responses return in ~1s instead of 7-12s
      generationConfig.thinkingConfig = { thinkingBudget: 0 };
    }

    const model = this.client.getGenerativeModel({
      model: config.geminiModel,
      generationConfig: generationConfig as any,
    });

    // Format Knowledge context
    const knowledgeText = retrievedKnowledge.length > 0
      ? retrievedKnowledge
          .map((k, idx) => `[Doc ${idx + 1}: ${k.title}] (${k.id})\n${k.content}`)
          .join('\n\n')
      : 'NO RETRIEVED KNOWLEDGE BASE ARTICLES AVAILABLE.';

    // Format Beekeeper Hive Context
    let userContextText = 'Beekeeper hive data is unavailable (not signed in or cloud sync unavailable).';
    if (beekeeperContext) {
      const hivesWithTemp = beekeeperContext.hives.filter((h) => h.temperature != null);
      const highestTempHive = hivesWithTemp.sort((a, b) => (b.temperature ?? 0) - (a.temperature ?? 0))[0];
      const dueInspectionHives = beekeeperContext.hives.filter((h) => h.isInspectionDue).map((h) => h.name);

      const hivesList = beekeeperContext.hives.length > 0
        ? beekeeperContext.hives.map(h =>
            `- Hive "${h.name}" (ID: ${h.id}): Status=${h.status}, Weight=${h.weight != null ? `${h.weight} kg` : 'Unavailable'}, Temp=${h.temperature != null ? `${h.temperature}°C` : 'Unavailable'}, Humidity=${h.humidity != null ? `${h.humidity}%` : 'Unavailable'}, LastInspected=${h.lastInspected || 'Never'}, InspectionDue=${h.isInspectionDue ? 'YES' : 'NO'}, LastReadingAt=${h.latestReadingTimestamp || 'Unknown'}, Sensor=${h.sensorStatus || 'Not linked'}`
          ).join('\n')
        : 'Zero hives registered yet.';

      userContextText = `
Beekeeper Name: ${beekeeperContext.displayName}
Apiary: ${beekeeperContext.apiaryName || 'Cauvery Honey Farm'}
Region: ${beekeeperContext.district ? `${beekeeperContext.district}, ` : ''}${beekeeperContext.state || 'Karnataka'}
Registered Hives Count: ${beekeeperContext.hivesCount}
Highest Temperature Hive: ${highestTempHive ? `${highestTempHive.name} at ${highestTempHive.temperature}°C (recorded ${highestTempHive.latestReadingTimestamp || 'recently'})` : 'No temperature readings recorded'}
Hives Due For Inspection (>=14 days): ${dueInspectionHives.length > 0 ? dueInspectionHives.join(', ') : 'None'}
Hives Details:
${hivesList}
Total Honey Harvested: ${beekeeperContext.totalHarvestKg} kg
Recent Batches: ${beekeeperContext.recentBatches.length > 0 ? beekeeperContext.recentBatches.map(b => `${b.batchCode} (${b.honeyType}, ${b.quantity} kg)`).join(', ') : 'None'}`;
    }

    const langNameMap: Record<string, string> = {
      'kn-IN': 'Kannada (ಕನ್ನಡ)',
      kn: 'Kannada (ಕನ್ನಡ)',
      'hi-IN': 'Hindi (हिन्दी)',
      hi: 'Hindi (हिन्दी)',
      'en-IN': 'Indian English',
      en: 'English',
    };
    const targetLang = langNameMap[language] || 'the language of the user question';

    const systemPrompt = `You are "Talk to HoneyChain", an experienced, practical beekeeping assistant helping Indian beekeepers manage their apiaries.

LANGUAGE REQUIREMENT:
- Respond in the EXACT language requested/spoken by the user: ${targetLang}.
- If Kannada, respond in natural spoken Kannada (ಕನ್ನಡ ಲಿಪಿ).
- If Hindi, respond in polite, clear Hindi (देवनागरी लिपि).
- If English, respond in simple, natural Indian English.

SPOKEN-STYLE RULES (CRITICAL FOR VOICE PLAYBACK):
1. Be concise and actionable (2 to 3 crisp sentences, under 55 words total). Avoid generic chatbot greetings or filler.
2. DO NOT use ANY markdown formatting (NO *, #, _, \`, •, -, or numbered lists).
3. DO NOT include URLs or citation IDs inside the spoken answer.
4. Clearly distinguish observed facts/readings from your recommended next step.

STRICT GROUNDING & ANTI-HALLUCINATION RULES:
1. For general beekeeping, disease, harvest, scheme, or sensor questions, rely ONLY on RETRIEVED KNOWLEDGE below. If RETRIEVED KNOWLEDGE says no articles matched and the question requires domain guidance you don't have, clearly say you do not have enough verified information in HoneyChain records and mark [NEEDS_ESCALATION].
2. For personal apiary/hive questions, rely ONLY on BEEKEEPER HIVE DATA below. Always include actual hive names, actual values, and timestamps when available.
3. NEVER invent missing sensor values, temperatures, weights, dates, or claim an action was performed. If hive data is unavailable, say so clearly.
4. For chemical pesticides or severe disease, advise consulting a local KVK or apicultural officer.

RETRIEVED KNOWLEDGE:
${knowledgeText}

BEEKEEPER HIVE DATA:
${userContextText}
`;

    const userPrompt = `Beekeeper Question: "${question}"

Generate the grounded spoken answer in ${targetLang}:`;

    console.log(
      `[LLM] Streaming answer using ${config.geminiModel} in ${targetLang} (ragChunks=${retrievedKnowledge.length}, hasUserCtx=${Boolean(beekeeperContext)}, hives=${beekeeperContext?.hivesCount ?? 0})...`
    );
    const llmStart = Date.now();
    let firstTokenMs: number | undefined;
    const streamResult = await model.generateContentStream([
      { text: systemPrompt },
      { text: userPrompt },
    ]);

    let rawText = '';
    for await (const chunk of streamResult.stream) {
      const part = chunk.text();
      if (part) {
        if (firstTokenMs === undefined) {
          firstTokenMs = Date.now() - llmStart;
        }
        rawText += part;
      }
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

export function createLLMProvider(): ILLMProvider {
  if (config.geminiApiKey) {
    return new GeminiLLMProvider();
  }
  if (config.allowMock) {
    return new LocalFallbackLLMProvider();
  }
  throw new Error('LLM Provider unavailable: GEMINI_API_KEY is not set in server/.env.');
}
