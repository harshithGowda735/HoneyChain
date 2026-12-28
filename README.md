

> Decentralized Beekeeping Management, Honey Traceability & Smart Hive Monitoring System.



## Voice Support Architecture (Sarvam AI STT + Gemini + RAG)

- **Primary STT:** Sarvam AI `saaras:v4` (`POST https://api.sarvam.ai/speech-to-text`, `multipart/form-data`, `api-subscription-key` header).
- **Optional Fallbacks:** Groq Whisper (`whisper-large-v3`, when `GROQ_API_KEY` is configured) → Gemini Multimodal STT (`GEMINI_API_KEY`).
- **Pipeline:** Microphone (`expo-audio`, `.m4a`, 30s max) → `POST /api/voice-support/process` → Sarvam `saaras:v4` → Gemini Flash + HoneyChain RAG → Gemini/Edge/Expo TTS.
- **Supported Languages:** Kannada (`kn-IN`), Hindi (`hi-IN`), English (`en-IN`), plus automatic language detection (`unknown`/`auto`) and code-mixed speech (`codemix` mode).
- **Audio Duration Limits:** Sarvam REST supports up to 30 seconds per request. The mobile recorder caps push-to-talk at 30 seconds, and PCM WAV inputs longer than 30 seconds are safely split into ≤28-second WAV chunks on the backend without truncating speech.

### Environment Variables (`server/.env`)

```ini
STT_PROVIDER=sarvam
SARVAM_API_KEY=<your-sarvam-api-key>
SARVAM_STT_MODEL=saaras:v4
SARVAM_STT_TIMEOUT_MS=15000
# Optional Whisper fallback:
GROQ_API_KEY=
```

### Testing

```powershell
cd server
npm run build
npx ts-node scripts/test-sarvam-stt.ts
npx ts-node scripts/test-product-completion.ts
npx ts-node scripts/test-telemetry.ts
```
