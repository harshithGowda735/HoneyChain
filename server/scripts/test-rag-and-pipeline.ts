import assert from 'assert';
import { retrieveRelevantChunks, clearRetrievalCache } from '../src/rag/retrieve';
import { processVoiceSupportTurn } from '../src/pipeline';
import { fetchBeekeeperContext } from '../src/services/userContext';
import { createTTSProvider } from '../src/providers/tts';
import { config } from '../src/config';

async function runTests() {
  console.log('======================================================');
  console.log('🐝 HoneyChain Voice AI & RAG Integration Tests');
  console.log('======================================================\n');

  clearRetrievalCache();

  // 1. RAG retrieval in English
  const tEn0 = Date.now();
  const enResults = await retrieveRelevantChunks('How should I troubleshoot my hive temperature sensor?');
  const tEnCold = Date.now() - tEn0;
  assert(enResults.length > 0, 'Expected English RAG query to return relevant chunks');
  assert(
    enResults[0].chunk.embedding && enResults[0].chunk.embedding.length === 3072,
    `Expected 3072-dim Gemini embeddings, got ${enResults[0].chunk.embedding?.length}`
  );
  console.log(`✅ PASS: English RAG retrieved ${enResults.length} chunks in ${tEnCold}ms (top: ${enResults[0].chunk.id}, score=${enResults[0].score.toFixed(3)})`);

  // 2. RAG cache hit latency
  const tEnCache0 = Date.now();
  const enCached = await retrieveRelevantChunks('How should I troubleshoot my hive temperature sensor?');
  const tEnCache = Date.now() - tEnCache0;
  assert.strictEqual(enCached.length, enResults.length);
  console.log(`✅ PASS: English RAG cached hit took ${tEnCache}ms (vs ${tEnCold}ms cold)`);

  // 3. RAG retrieval in Kannada
  const knResults = await retrieveRelevantChunks('ಜೇನು ಪೆಟ್ಟಿಗೆಯ ತಾಪಮಾನ ಮತ್ತು ಆರೋಗ್ಯ ಹೇಗೆ ಕಾಪಾಡಬೇಕು?');
  assert(knResults.length > 0, 'Expected Kannada RAG query to return relevant chunks');
  console.log(`✅ PASS: Kannada RAG retrieved ${knResults.length} chunks (top: ${knResults[0].chunk.id}, score=${knResults[0].score.toFixed(3)})`);

  // 4. RAG retrieval in Hindi
  const hiResults = await retrieveRelevantChunks('शहद की कटाई और सरकारी योजना के बारे में बताएं');
  assert(hiResults.length > 0, 'Expected Hindi RAG query to return relevant chunks');
  console.log(`✅ PASS: Hindi RAG retrieved ${hiResults.length} chunks (top: ${hiResults[0].chunk.id}, score=${hiResults[0].score.toFixed(3)})`);

  // 5. Security: anonymous / unauthenticated user must not receive private hive data
  const anonCtx = await fetchBeekeeperContext('anonymous_beekeeper');
  assert.strictEqual(anonCtx, null, 'Anonymous user must receive null beekeeperContext');
  console.log('✅ PASS: Unauthenticated beekeeper context returns null (no unauthorized data)');

  // 6. Empty/tiny audio buffer handling
  const emptyAudioTurn = await processVoiceSupportTurn({
    audioBuffer: Buffer.from('tiny'),
    mimeType: 'audio/m4a',
    language: 'en-IN',
    uid: 'anonymous_beekeeper',
  });
  assert.strictEqual(emptyAudioTurn.success, true);
  assert.strictEqual(emptyAudioTurn.transcript, '[unintelligible]');
  assert(emptyAudioTurn.answerText.length > 0);
  console.log(`✅ PASS: Tiny/empty audio gracefully returned [unintelligible] in ${emptyAudioTurn.metrics.totalLatencyMs}ms`);

  // 7. End-to-end turn (RAG + Gemini 2.5 Flash + Edge Neural TTS) in English
  const turnEn = await processVoiceSupportTurn({
    textQuery: 'When should I harvest honey from my hive?',
    language: 'en-IN',
    uid: 'anonymous_beekeeper',
  });
  assert.strictEqual(turnEn.success, true);
  assert(turnEn.answerText.length > 10, 'Expected non-empty grounded LLM answer');
  assert(turnEn.citations.length > 0, 'Expected RAG citations in response');
  assert(
    (turnEn.audioBase64 && turnEn.audioBase64.length > 200) || turnEn.onDeviceFallback === true,
    'Expected playable audioBase64 or explicit onDeviceFallback'
  );
  console.log(
    `✅ PASS: E2E English turn (${turnEn.metrics.totalLatencyMs}ms | RAG=${turnEn.metrics.ragLatencyMs}ms, LLM=${turnEn.metrics.llmLatencyMs}ms, TTS=${turnEn.metrics.ttsLatencyMs}ms, audio=${turnEn.audioBase64?.length || 0} b64 chars)`
  );

  // 8. End-to-end turn in Kannada
  const turnKn = await processVoiceSupportTurn({
    textQuery: 'ಸರ್ಕಾರದ ಜೇನು ಸಾಕಣೆ ಸಬ್ಸಿಡಿ ಯೋಜನೆಗಳ ಬಗ್ಗೆ ತಿಳಿಸಿ',
    language: 'kn-IN',
    uid: 'anonymous_beekeeper',
  });
  assert.strictEqual(turnKn.success, true);
  assert(turnKn.answerText.length > 5);
  console.log(
    `✅ PASS: E2E Kannada turn (${turnKn.metrics.totalLatencyMs}ms | RAG=${turnKn.metrics.ragLatencyMs}ms, LLM=${turnKn.metrics.llmLatencyMs}ms, TTS=${turnKn.metrics.ttsLatencyMs}ms)`
  );

  // 9. End-to-end turn in Hindi
  const turnHi = await processVoiceSupportTurn({
    textQuery: 'शहद की कटाई कब करनी चाहिए?',
    language: 'hi-IN',
    uid: 'anonymous_beekeeper',
  });
  assert.strictEqual(turnHi.success, true);
  assert(turnHi.answerText.length > 5);
  console.log(
    `✅ PASS: E2E Hindi turn (${turnHi.metrics.totalLatencyMs}ms | RAG=${turnHi.metrics.ragLatencyMs}ms, LLM=${turnHi.metrics.llmLatencyMs}ms, TTS=${turnHi.metrics.ttsLatencyMs}ms)`
  );

  // 10. Real Audio STT -> RAG -> Gemini -> TTS roundtrip
  const ttsForSample = createTTSProvider();
  const sampleSpeech = await ttsForSample.synthesize('When should I harvest honey from my hive?', 'en-IN');
  assert(sampleSpeech.audioBase64 && sampleSpeech.audioBase64.length > 1000, 'Expected valid TTS sample audio for STT test');
  const sampleBuffer = Buffer.from(sampleSpeech.audioBase64, 'base64');

  const audioTurn = await processVoiceSupportTurn({
    audioBuffer: sampleBuffer,
    mimeType: sampleSpeech.mimeType || 'audio/wav',
    language: 'en-IN',
    uid: 'anonymous_beekeeper',
  });
  assert.strictEqual(audioTurn.success, true);
  assert(audioTurn.transcript.toLowerCase().includes('harvest') || audioTurn.transcript.toLowerCase().includes('honey'), `Expected Whisper to transcribe harvest/honey, got "${audioTurn.transcript}"`);
  assert(audioTurn.citations.length > 0, 'Expected RAG citations for audio turn');
  assert(audioTurn.audioBase64 && audioTurn.audioBase64.length > 200, 'Expected audioBase64 in audio turn response');
  console.log(
    `✅ PASS: Real Audio E2E roundtrip (${audioTurn.metrics.totalLatencyMs}ms | STT=${audioTurn.metrics.sttLatencyMs}ms, RAG=${audioTurn.metrics.ragLatencyMs}ms (embed=${audioTurn.metrics.embeddingLatencyMs}ms), TTFT=${audioTurn.metrics.llmFirstTokenMs}ms, LLM=${audioTurn.metrics.llmLatencyMs}ms, TTS=${audioTurn.metrics.ttsLatencyMs}ms, provider=${audioTurn.providers?.tts})`
  );

  // 11. Progressive text-first turn (skipTts=true)
  const textFirstTurn = await processVoiceSupportTurn({
    textQuery: 'When should I harvest honey from my hive?',
    language: 'en-IN',
    uid: 'anonymous_beekeeper',
    skipTts: true,
  });
  assert.strictEqual(textFirstTurn.success, true);
  assert(textFirstTurn.answerText.length > 10);
  assert.strictEqual(textFirstTurn.metrics.ttsLatencyMs, 0);
  console.log(
    `✅ PASS: Progressive text-first turn (${textFirstTurn.metrics.totalLatencyMs}ms | TTFT=${textFirstTurn.metrics.llmFirstTokenMs}ms, LLM=${textFirstTurn.metrics.llmLatencyMs}ms, TTS skipped)`
  );

  // 12. Gemini TTS failure -> Edge TTS fallback
  const prevTtsModel = config.geminiTtsModel;
  config.geminiTtsModel = 'non-existent-gemini-tts-model';
  const fallbackTts = createTTSProvider();
  const fbRes = await fallbackTts.synthesize('Hive temperature is normal.', 'en-IN');
  config.geminiTtsModel = prevTtsModel;
  assert.strictEqual(fbRes.provider, 'Microsoft-Edge-TTS', 'Expected Edge TTS fallback when Gemini TTS fails');
  console.log(`✅ PASS: Gemini TTS failure gracefully fell back to ${fbRes.provider} (b64=${fbRes.audioBase64.length})`);

  console.log('\n🎉 All Voice AI & RAG integration checks passed!');
  process.exit(0);
}

runTests().catch((err) => {
  console.error('❌ Test failed:', err);
  process.exit(1);
});
