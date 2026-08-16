import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const SERVER = fileURLToPath(new URL("../src/server.mjs", import.meta.url));
const FAKE_YT_DLP = fileURLToPath(new URL("./fixtures/fake-yt-dlp.mjs", import.meta.url));

let app;
let stubApi;
let appPort;
const uploads = [];

before(async () => {
  stubApi = createServer(async (req, res) => {
    const form = await new Response(req, { headers: req.headers }).formData();
    uploads.push({ model: form.get("model"), format: form.get("response_format"), size: form.get("file").size });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        text: "Fold it in half. Then in half again.",
        language: "english",
        segments: [
          { start: 0, end: 1.5, text: " Fold it in half." },
          { start: 1.5, end: 3, text: " Then in half again." },
        ],
      }),
    );
  });
  await new Promise((resolve) => stubApi.listen(0, resolve));

  app = spawn(process.execPath, [SERVER], {
    env: {
      ...process.env,
      PORT: "0",
      TRANSCRIBE_API_KEY: "test-key",
      TRANSCRIBE_BASE_URL: `http://127.0.0.1:${stubApi.address().port}/v1`,
      TRANSCRIBE_MODEL: "whisper-1",
      YT_DLP_PATH: FAKE_YT_DLP,
      FFMPEG_PATH: "definitely-not-installed",
    },
    stdio: ["ignore", "pipe", "inherit"],
  });
  appPort = await new Promise((resolve, reject) => {
    app.stdout.on("data", (chunk) => {
      const match = /http:\/\/localhost:(\d+)/.exec(String(chunk));
      if (match) resolve(Number(match[1]));
    });
    app.on("exit", (code) => reject(new Error(`server exited early with code ${code}`)));
  });
});

after(() => {
  app?.kill();
  stubApi?.close();
});

async function transcribe(url) {
  const response = await fetch(`http://127.0.0.1:${appPort}/api/transcribe`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ url }),
  });
  const text = await response.text();
  return text
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

test("streams metadata then a transcript for a valid reel", async () => {
  const events = await transcribe("https://www.instagram.com/reel/Cx1y_Z2abc/?igsh=abc");

  const metadata = events.find((e) => e.type === "metadata");
  assert.equal(metadata.metadata.uploader, "test_account");
  assert.equal(metadata.metadata.durationSeconds, 42);

  const result = events.find((e) => e.type === "result");
  assert.equal(result.text, "Fold it in half. Then in half again.");
  assert.equal(result.segments.length, 2);
  assert.deepEqual(result.segments[0], { start: 0, end: 1.5, text: "Fold it in half." });
  assert.equal(events.some((e) => e.type === "error"), false);

  assert.deepEqual(uploads.at(-1), { model: "whisper-1", format: "verbose_json", size: 2048 });
});

test("survives a missing ffmpeg by uploading the original audio", async () => {
  const events = await transcribe("https://www.instagram.com/reel/Cx1y_Z2abc/");
  assert.ok(events.some((e) => e.type === "progress" && /ffmpeg unavailable/.test(e.message)));
  assert.ok(events.some((e) => e.type === "result"));
});

test("reports bad links without hitting the transcription API", async () => {
  const before = uploads.length;
  const events = await transcribe("https://youtube.com/watch?v=abc");
  assert.match(events.at(-1).message, /Only Instagram links/);
  assert.equal(uploads.length, before);
});

test("serves the frontend", async () => {
  const response = await fetch(`http://127.0.0.1:${appPort}/`);
  assert.equal(response.status, 200);
  assert.match(await response.text(), /Reel Transcriber/);
});
