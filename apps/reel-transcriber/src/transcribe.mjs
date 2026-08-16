import { readFile, stat } from "node:fs/promises";
import { basename } from "node:path";

const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

/**
 * Uploads audio to any OpenAI-compatible `/audio/transcriptions` endpoint.
 * Works unchanged against OpenAI Whisper, Groq (whisper-large-v3), and
 * self-hosted faster-whisper servers — only the base URL and model change.
 */
export async function transcribeAudio(audioPath, { baseUrl, apiKey, model, language, onLog }) {
  const { size } = await stat(audioPath);
  if (size > MAX_UPLOAD_BYTES) {
    throw Object.assign(
      new Error(
        `Audio is ${(size / 1024 / 1024).toFixed(1)} MB, above the 25 MB API limit. Install ffmpeg so the server can compress it.`,
      ),
      { status: 413 },
    );
  }
  if (size === 0) throw new Error("Downloaded audio file is empty.");

  const form = new FormData();
  form.set("file", new Blob([await readFile(audioPath)]), basename(audioPath));
  form.set("model", model);
  // Timestamped segments make the transcript usable for captioning and
  // clipping. Models that only speak plain `json` are handled by the retry.
  form.set("response_format", "verbose_json");
  if (language) form.set("language", language);

  let response = await post(`${baseUrl}/audio/transcriptions`, apiKey, form);
  if (!response.ok && (await isUnsupportedFormat(response))) {
    onLog?.(`${model} does not support verbose_json; retrying without timestamps.`);
    form.set("response_format", "json");
    response = await post(`${baseUrl}/audio/transcriptions`, apiKey, form);
  }

  if (!response.ok) {
    const body = await response.text();
    throw Object.assign(new Error(describeApiError(response.status, body)), { status: 502 });
  }

  const payload = await response.json();
  return {
    text: (payload.text || "").trim(),
    language: payload.language || language || null,
    segments: (payload.segments || []).map((s) => ({
      start: s.start,
      end: s.end,
      text: String(s.text || "").trim(),
    })),
  };
}

async function post(url, apiKey, form) {
  return fetch(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}` },
    body: form,
  });
}

async function isUnsupportedFormat(response) {
  if (response.status !== 400) return false;
  const body = await response.clone().text();
  return /response_format/i.test(body);
}

function describeApiError(status, body) {
  const detail = extractMessage(body);
  if (status === 401) return "Transcription API rejected the key (401). Check TRANSCRIBE_API_KEY.";
  if (status === 429) return "Transcription API rate limit hit (429). Wait a moment and retry.";
  return `Transcription API returned ${status}: ${detail}`;
}

function extractMessage(body) {
  try {
    return JSON.parse(body)?.error?.message ?? body.slice(0, 300);
  } catch {
    return body.slice(0, 300);
  }
}
