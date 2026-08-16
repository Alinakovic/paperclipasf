import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

import { BadRequest, compressAudio, downloadReelAudio, normalizeReelUrl } from "./instagram.mjs";
import { transcribeAudio } from "./transcribe.mjs";

const PUBLIC_DIR = fileURLToPath(new URL("../public/", import.meta.url));

export const config = {
  port: Number(process.env.PORT || 4321),
  ytDlp: process.env.YT_DLP_PATH || "yt-dlp",
  ffmpeg: process.env.FFMPEG_PATH || "ffmpeg",
  cookiesFile: process.env.IG_COOKIES_FILE || null,
  maxDurationSeconds: Number(process.env.MAX_DURATION_SECONDS || 900),
  baseUrl: (process.env.TRANSCRIBE_BASE_URL || "https://api.openai.com/v1").replace(/\/+$/, ""),
  apiKey: process.env.TRANSCRIBE_API_KEY || process.env.OPENAI_API_KEY || "",
  model: process.env.TRANSCRIBE_MODEL || "whisper-1",
  language: process.env.TRANSCRIBE_LANGUAGE || "",
};

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

const server = createServer((req, res) => {
  handle(req, res).catch((err) => {
    console.error(err);
    if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" });
    res.end(JSON.stringify({ type: "error", message: "Internal server error." }));
  });
});

async function handle(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);

  if (req.method === "GET" && url.pathname === "/api/health") {
    return json(res, 200, { ok: true, model: config.model, hasApiKey: Boolean(config.apiKey) });
  }
  if (req.method === "POST" && url.pathname === "/api/transcribe") {
    return transcribeRoute(req, res);
  }
  if (req.method === "GET" || req.method === "HEAD") {
    return serveStatic(url.pathname, res);
  }
  return json(res, 405, { type: "error", message: "Method not allowed." });
}

/**
 * Streams newline-delimited JSON so the browser can show each stage
 * (download → compress → transcribe) as it happens; a 60-second wait with no
 * feedback reads as a hang.
 */
async function transcribeRoute(req, res) {
  const body = await readJsonBody(req).catch(() => null);
  res.writeHead(200, {
    "content-type": "application/x-ndjson; charset=utf-8",
    "cache-control": "no-store",
    "x-accel-buffering": "no",
  });
  const send = (event) => res.write(`${JSON.stringify(event)}\n`);
  const progress = (message) => send({ type: "progress", message });

  let download;
  try {
    if (!config.apiKey) {
      throw new BadRequest("Server is missing TRANSCRIBE_API_KEY. Copy .env.example to .env and set it.");
    }

    const reelUrl = normalizeReelUrl(body?.url);
    progress(`Fetching ${reelUrl}`);

    download = await downloadReelAudio(reelUrl, {
      ytDlp: config.ytDlp,
      cookiesFile: config.cookiesFile,
      maxDurationSeconds: config.maxDurationSeconds,
      onLog: (line) => line && progress(line.slice(0, 200)),
    });
    send({ type: "metadata", metadata: download.metadata });

    progress("Extracting audio");
    const audioPath = await compressAudio(download.path, { ffmpeg: config.ffmpeg, onLog: progress });

    progress(`Transcribing with ${config.model}`);
    const result = await transcribeAudio(audioPath, {
      baseUrl: config.baseUrl,
      apiKey: config.apiKey,
      model: config.model,
      language: config.language,
      onLog: progress,
    });

    if (!result.text) {
      send({ type: "error", message: "The transcription came back empty — this reel probably has no speech." });
    } else {
      send({ type: "result", ...result, metadata: download.metadata });
    }
  } catch (err) {
    send({ type: "error", message: err.message || "Something went wrong." });
  } finally {
    await download?.cleanup();
    res.end();
  }
}

async function serveStatic(pathname, res) {
  const relative = pathname === "/" ? "index.html" : normalize(pathname).replace(/^(\.\.[/\\])+/, "").replace(/^\/+/, "");
  const filePath = join(PUBLIC_DIR, relative);
  if (!filePath.startsWith(PUBLIC_DIR)) return json(res, 403, { message: "Forbidden" });

  try {
    const file = await readFile(filePath);
    res.writeHead(200, { "content-type": MIME[extname(filePath)] || "application/octet-stream" });
    res.end(file);
  } catch {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("Not found");
  }
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
      if (raw.length > 10_000) reject(new Error("Request body too large."));
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(raw || "{}"));
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

function json(res, status, payload) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload));
}

server.listen(config.port, () => {
  console.log(`reel-transcriber listening on http://localhost:${server.address().port}`);
  if (!config.apiKey) console.warn("! TRANSCRIBE_API_KEY is not set — transcription requests will fail.");
});
