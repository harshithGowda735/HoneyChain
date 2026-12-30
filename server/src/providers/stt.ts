import { Groq, toFile } from 'groq-sdk';
import { GoogleGenerativeAI } from '@google/generative-ai';
import { config } from '../config';
import { STTResult, SupportedLanguage } from '../types';
import { SarvamSTTProvider, UnsupportedAudioFormatError } from './sarvamStt';

export { SarvamSTTProvider, UnsupportedAudioFormatError } from './sarvamStt';

export interface ISTTProvider {
  name: string;
  transcribe(
    audioBuffer: Buffer,
    mimeType: string,
    languageHint?: SupportedLanguage
  ): Promise<STTResult>;
}

/**
 * Groq Whisper STT Provider (Primary)
 * Uses Groq's high-speed, free-tier Whisper (whisper-large-v3).
 * Supports automatic language detection as well as ISO hints (kn, hi, en).
 */
export class GroqSTTProvider implements ISTTProvider {
  name = 'Groq-Whisper-large-v3';
  private client: Groq | null = null;

  constructor() {
    if (config.groqApiKey) {
      this.client = new Groq({ apiKey: config.groqApiKey });
    }
  }

  async transcribe(
    audioBuffer: Buffer,
    mimeType: string,
    languageHint?: SupportedLanguage
  ): Promise<STTResult> {
    if (!this.client) {
      throw new Error('Groq API key not configured for Speech-to-Text.');
    }
    if (!audioBuffer || audioBuffer.length < 1000) {
      return {
        text: '[unintelligible]',
        language: languageHint || 'en-IN',
        provider: this.name,
        isMock: false,
      };
    }

    // Clean mime type
    let cleanMime = mimeType || 'audio/m4a';
    if (cleanMime.includes(';')) cleanMime = cleanMime.split(';')[0].trim();
    if (cleanMime === 'audio/x-m4a') cleanMime = 'audio/m4a';

    const filename = cleanMime.includes('wav')
      ? 'audio.wav'
      : cleanMime.includes('mpeg') || cleanMime.includes('mp3')
      ? 'audio.mp3'
      : 'audio.m4a';
    const file = await toFile(audioBuffer, filename, { type: cleanMime });

    // Extract 2-letter ISO language code for Whisper hint
    let isoLang: string | undefined = undefined;
    if (languageHint) {
      if (languageHint.startsWith('kn')) isoLang = 'kn';
      else if (languageHint.startsWith('hi')) isoLang = 'hi';
      else if (languageHint.startsWith('en')) isoLang = 'en';
    }

    const transcription = await this.client.audio.transcriptions.create({
      file,
      model: 'whisper-large-v3',
      language: isoLang,
      prompt: 'HoneyChain beekeeping assistant: hive, apiary, temperature, weight, harvest, inspection, honey, ಜೇನು, मधुमक्खी',
      response_format: 'verbose_json',
      temperature: 0.0,
    });

    const rawText = transcription.text ? transcription.text.trim() : '';
    const detectedLang = (transcription as any).language || isoLang || 'en';
    const segments = Array.isArray((transcription as any).segments) ? (transcription as any).segments : [];

    // Guard against Whisper hallucinating short phrases on pure silence
    const isLikelySilenceHallucination =
      segments.length > 0 &&
      segments.every((seg: any) => typeof seg?.no_speech_prob === 'number' && seg.no_speech_prob > 0.85) &&
      rawText.length < 40;

    if (isLikelySilenceHallucination) {
      console.log(`[STT] Rejected probable silence hallucination (no_speech_prob > 0.85): "${rawText}"`);
      return {
        text: '[unintelligible]',
        language: languageHint || 'en-IN',
        provider: this.name,
        isMock: false,
      };
    }

    // Map detected code back to SupportedLanguage
    let finalLang: SupportedLanguage = 'en-IN';
    if (detectedLang.startsWith('kn')) finalLang = 'kn-IN';
    else if (detectedLang.startsWith('hi')) finalLang = 'hi-IN';
    else if (detectedLang.startsWith('en')) finalLang = 'en-IN';

    return {
      text: rawText || '[unintelligible]',
      language: finalLang,
      provider: this.name,
      isMock: false,
    };
  }
}

/**
 * Gemini Multimodal STT Provider (Fallback)
 * Uses Gemini's native audio comprehension to transcribe Kannada, Hindi, and English.
 */
export class GeminiSTTProvider implements ISTTProvider {
  name = 'Gemini-Multimodal-STT';
  private client: GoogleGenerativeAI | null = null;

  constructor() {
    if (config.geminiApiKey) {
      this.client = new GoogleGenerativeAI(config.geminiApiKey);
    }
  }

  async transcribe(
    audioBuffer: Buffer,
    mimeType: string,
    languageHint: SupportedLanguage = 'en-IN'
  ): Promise<STTResult> {
    if (!this.client) {
      throw new Error('Gemini API key not configured for Speech-to-Text.');
    }
    if (!audioBuffer || audioBuffer.length === 0) {
      throw new Error('Empty audio buffer received.');
    }

    const model = this.client.getGenerativeModel({ model: config.geminiModel });

    const langNameMap: Record<string, string> = {
      'kn-IN': 'Kannada (ಕನ್ನಡ)',
      kn: 'Kannada (ಕನ್ನಡ)',
      'hi-IN': 'Hindi (हिन्दी)',
      hi: 'Hindi (हिन्दी)',
      'en-IN': 'Indian English',
      en: 'English',
    };
    const targetLangName = langNameMap[languageHint] || 'the spoken language (Kannada, Hindi, or English)';

    let cleanMime = mimeType || 'audio/m4a';
    if (cleanMime.includes(';')) cleanMime = cleanMime.split(';')[0].trim();
    if (cleanMime === 'audio/x-m4a') cleanMime = 'audio/m4a';

    const base64Audio = audioBuffer.toString('base64');

    const prompt = `You are a high-precision Speech-to-Text transcription engine for Indian farmers and beekeepers.
The audio is spoken in ${targetLangName}.
Task: Transcribe the spoken speech verbatim into text.
Rules:
1. If spoken in Kannada, transcribe in authentic Kannada script (ಕನ್ನಡ ಲಿಪಿ).
2. If spoken in Hindi, transcribe in authentic Devanagari script (देवनागरी).
3. If spoken in English, transcribe in English.
4. Output strictly the transcribed spoken words.
5. Do NOT add preamble, commentary, translations, quotes, or notes.
6. If the audio is empty, silence, or unintelligible noise, output exactly: [unintelligible]`;

    const result = await model.generateContent([
      prompt,
      {
        inlineData: {
          mimeType: cleanMime,
          data: base64Audio,
        },
      },
    ]);

    const transcript = result.response.text().trim();
    return {
      text: transcript || '[unintelligible]',
      language: languageHint,
      provider: this.name,
      isMock: false,
    };
  }
}

/**
 * Local Fallback / Test STT Provider
 * Only active when ALLOW_MOCK=true and real providers fail
 */
export class LocalFallbackSTTProvider implements ISTTProvider {
  name = 'Local-Mock-STT';

  async transcribe(
    audioBuffer: Buffer,
    _mimeType: string,
    languageHint: SupportedLanguage = 'en-IN'
  ): Promise<STTResult> {
    if (!audioBuffer || audioBuffer.length < 50) {
      return { text: '[unintelligible]', language: languageHint, provider: this.name, isMock: true };
    }

    let text = 'What is the current weight and status of my hives?';
    if (languageHint.startsWith('kn')) {
      text = 'ನನ್ನ ಪೆಟ್ಟಿಗೆಯ ತೂಕ ಮತ್ತು ಸ್ಥಿತಿ ಹೇಗಿದೆ?';
    } else if (languageHint.startsWith('hi')) {
      text = 'मेरे बक्से का वर्तमान वजन और स्थिति क्या है?';
    }

    return {
      text,
      language: languageHint,
      provider: this.name,
      isMock: true,
    };
  }
}

/**
 * Resilient Factory with Configuration-Based Provider Switching:
 * - When STT_PROVIDER=sarvam (default):
 *   1. Primary: Sarvam AI Saaras v4 (if SARVAM_API_KEY configured)
 *   2. Optional Fallback: Groq Whisper (if GROQ_API_KEY configured)
 *   3. Fallback: Gemini Multimodal STT (if GEMINI_API_KEY configured)
 *   4. Mock fallback: Local STT (only if ALLOW_MOCK=true)
 * - When STT_PROVIDER=whisper|groq:
 *   1. Primary: Groq Whisper -> Sarvam -> Gemini -> Mock
 */
export class ResilientSTTProvider implements ISTTProvider {
  name = 'Resilient-STT';

  private sarvamProvider: SarvamSTTProvider | null = null;
  private groqProvider: GroqSTTProvider | null = null;
  private geminiProvider: GeminiSTTProvider | null = null;
  private mockProvider: LocalFallbackSTTProvider | null = null;

  constructor() {
    if (config.sarvamApiKey) this.sarvamProvider = new SarvamSTTProvider();
    if (config.groqApiKey) this.groqProvider = new GroqSTTProvider();
    if (config.geminiApiKey) this.geminiProvider = new GeminiSTTProvider();
    if (config.allowMock) this.mockProvider = new LocalFallbackSTTProvider();

    if (config.sttProvider === 'sarvam' && this.sarvamProvider) {
      this.name = this.sarvamProvider.name;
    } else if ((config.sttProvider === 'whisper' || config.sttProvider === 'groq') && this.groqProvider) {
      this.name = this.groqProvider.name;
    } else if (this.sarvamProvider) {
      this.name = this.sarvamProvider.name;
    } else if (this.groqProvider) {
      this.name = this.groqProvider.name;
    }
  }

  private getProviderOrder(): Array<{ label: string; provider: ISTTProvider }> {
    const order: Array<{ label: string; provider: ISTTProvider }> = [];
    const pref = config.sttProvider;

    if (pref === 'whisper' || pref === 'groq') {
      if (this.groqProvider) order.push({ label: 'Groq Whisper', provider: this.groqProvider });
      if (this.sarvamProvider) order.push({ label: 'Sarvam Saaras v4', provider: this.sarvamProvider });
      if (this.geminiProvider) order.push({ label: 'Gemini STT', provider: this.geminiProvider });
    } else if (pref === 'gemini') {
      if (this.geminiProvider) order.push({ label: 'Gemini STT', provider: this.geminiProvider });
      if (this.sarvamProvider) order.push({ label: 'Sarvam Saaras v4', provider: this.sarvamProvider });
      if (this.groqProvider) order.push({ label: 'Groq Whisper', provider: this.groqProvider });
    } else {
      // Default: Sarvam AI primary, with optional Whisper and Gemini fallbacks
      if (this.sarvamProvider) order.push({ label: 'Sarvam Saaras v4', provider: this.sarvamProvider });
      if (this.groqProvider) order.push({ label: 'Groq Whisper fallback', provider: this.groqProvider });
      if (this.geminiProvider) order.push({ label: 'Gemini STT fallback', provider: this.geminiProvider });
    }
    return order;
  }

  async transcribe(
    audioBuffer: Buffer,
    mimeType: string,
    languageHint?: SupportedLanguage
  ): Promise<STTResult> {
    const providers = this.getProviderOrder();

    for (const entry of providers) {
      try {
        console.log(`[STT] Transcribing audio with ${entry.label}...`);
        return await entry.provider.transcribe(audioBuffer, mimeType, languageHint);
      } catch (err: any) {
        if (err instanceof UnsupportedAudioFormatError) {
          throw err;
        }
        console.warn(`[STT] ${entry.label} error (${err?.message || err}). Trying next provider...`);
      }
    }

    // Mock fallback (only if enabled)
    if (this.mockProvider && config.allowMock) {
      console.warn('[STT] Configured STT providers failed/unconfigured. Using Local Mock STT (ALLOW_MOCK=true).');
      return await this.mockProvider.transcribe(audioBuffer, mimeType, languageHint);
    }

    throw new Error(
      'Speech-to-Text failed: No configured STT provider succeeded. Please check SARVAM_API_KEY (or GROQ_API_KEY / GEMINI_API_KEY) in server/.env.'
    );
  }
}

let cachedSTTProvider: ISTTProvider | null = null;

export function createSTTProvider(): ISTTProvider {
  if (!cachedSTTProvider) {
    cachedSTTProvider = new ResilientSTTProvider();
  }
  return cachedSTTProvider;
}
