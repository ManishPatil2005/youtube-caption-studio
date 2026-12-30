const fs = require('fs');

/**
 * Transcribe & optionally translate an audio file into timestamped caption segments
 * using the Gemini REST API (gemini-2.5-flash).
 */
async function transcribeWithGemini({ audioPath, apiKey, targetLanguage = 'English' }) {
  if (!apiKey) {
    throw new Error('Gemini API key is required for automatic transcription.');
  }

  const audioBytes = fs.readFileSync(audioPath);
  const base64Audio = audioBytes.toString('base64');

  const prompt = `Listen carefully to this audio and produce accurate, natural, short YouTube caption segments in ${targetLanguage}.
Return ONLY a valid JSON array (no markdown fences, no extra text) where each item has:
- "start": number (seconds, e.g. 0.2)
- "end": number (seconds, e.g. 2.45)
- "text": string (concise caption phrase, 3-8 words max per segment)

Ensure timestamps are strictly increasing and match when each phrase is spoken.`;

  const modelsToTry = ['gemini-3.5-flash-lite', 'gemini-3.5-flash', 'gemini-2.5-flash'];
  let data = null;
  let lastErr = '';

  for (const model of modelsToTry) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [
          {
            parts: [
              { text: prompt },
              {
                inline_data: {
                  mime_type: 'audio/mp3',
                  data: base64Audio,
                },
              },
            ],
          },
        ],
        generationConfig: {
          temperature: 0.2,
          responseMimeType: 'application/json',
        },
      }),
    });

    if (res.ok) {
      data = await res.json();
      break;
    }
    const errText = await res.text();
    lastErr = `Gemini API error (${res.status}): ${errText.slice(0, 300)}`;
    if (res.status !== 404) {
      throw new Error(lastErr);
    }
  }

  if (!data) {
    throw new Error(lastErr || 'Gemini API request failed.');
  }
  const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!rawText) {
    throw new Error('Gemini returned an empty response.');
  }

  const cleaned = rawText.replace(/```json\s*/gi, '').replace(/```/g, '').trim();
  const parsed = JSON.parse(cleaned);
  if (!Array.isArray(parsed)) {
    throw new Error('Expected JSON array of caption segments.');
  }

  return parsed
    .filter((s) => s && typeof s.text === 'string' && s.text.trim())
    .map((s) => ({
      start: Number(s.start) || 0,
      end: Number(s.end) || (Number(s.start) || 0) + 2,
      text: s.text.trim(),
    }));
}

module.exports = { transcribeWithGemini };
