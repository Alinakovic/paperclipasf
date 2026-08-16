import { spawn } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const REEL_PATH = /^\/(?:reels?|p|tv)\/([A-Za-z0-9_-]+)\/?$/;

/**
 * Accepts anything a user can realistically paste or drag onto the page:
 * share links with tracking params, `share/reel/...` redirects, `instagr.am`
 * short host, or a bare shortcode.
 *
 * Returns a canonical `https://www.instagram.com/reel/<code>/` URL.
 * Throws with a user-facing message when the input is not an Instagram post.
 */
export function normalizeReelUrl(input) {
  const raw = String(input ?? "").trim();
  if (!raw) throw new BadRequest("Paste an Instagram reel link first.");

  if (/^[A-Za-z0-9_-]{5,}$/.test(raw)) {
    return `https://www.instagram.com/reel/${raw}/`;
  }

  let url;
  try {
    url = new URL(raw.includes("://") ? raw : `https://${raw}`);
  } catch {
    throw new BadRequest("That does not look like a link.");
  }

  const host = url.hostname.replace(/^www\./, "").toLowerCase();
  if (host !== "instagram.com" && host !== "instagr.am" && host !== "ddinstagram.com") {
    throw new BadRequest(`Only Instagram links are supported (got ${host}).`);
  }

  // `/share/reel/<id>` and `/share/<id>` are redirect stubs. yt-dlp follows
  // them itself, so hand them over untouched rather than guessing the target.
  if (url.pathname.startsWith("/share/")) {
    return `https://www.instagram.com${url.pathname.replace(/\/?$/, "/")}`;
  }

  const match = REEL_PATH.exec(url.pathname.replace(/\/{2,}/g, "/"));
  if (!match) {
    throw new BadRequest("That is an Instagram link, but not a reel or post link.");
  }
  return `https://www.instagram.com/reel/${match[1]}/`;
}

export class BadRequest extends Error {
  constructor(message) {
    super(message);
    this.name = "BadRequest";
    this.status = 400;
  }
}

/**
 * Downloads the audio track of a reel into a fresh temp directory.
 * Caller owns the returned directory and must call `cleanup()`.
 */
export async function downloadReelAudio(url, { ytDlp, cookiesFile, maxDurationSeconds, onLog }) {
  const dir = await mkdtemp(join(tmpdir(), "reel-"));
  const cleanup = () => rm(dir, { recursive: true, force: true }).catch(() => {});

  const args = [
    "--no-playlist",
    "--no-warnings",
    "--no-progress",
    "--print-json",
    "--no-simulate",
    "-f",
    "bestaudio/best",
    "-o",
    join(dir, "media.%(ext)s"),
  ];
  if (maxDurationSeconds) args.push("--match-filter", `duration < ${maxDurationSeconds}`);
  if (cookiesFile) args.push("--cookies", cookiesFile);
  args.push(url);

  try {
    // yt-dlp exits non-zero for private/removed/rate-limited reels and exits
    // zero-but-silent when a `--match-filter` rejects the video, so both paths
    // funnel into the same explainer.
    const { stdout, stderr } = await run(ytDlp, args, { onLog }).catch((err) => {
      if (err.stderr === undefined) throw err; // spawn failure: yt-dlp missing
      throw new BadRequest(explainDownloadFailure(err.stderr || err.message, maxDurationSeconds));
    });
    const line = stdout.split("\n").find((l) => l.startsWith("{"));
    if (!line) {
      throw new BadRequest(explainDownloadFailure(stderr || stdout, maxDurationSeconds));
    }
    const info = JSON.parse(line);

    const files = await readdir(dir);
    const media = files.find((f) => f.startsWith("media."));
    if (!media) throw new BadRequest("Instagram returned no downloadable media for that link.");

    return {
      path: join(dir, media),
      cleanup,
      metadata: {
        title: info.title || info.description?.slice(0, 80) || "Instagram reel",
        uploader: info.uploader || info.channel || info.uploader_id || null,
        durationSeconds: typeof info.duration === "number" ? info.duration : null,
        description: info.description || null,
        thumbnail: info.thumbnail || null,
        webpageUrl: info.webpage_url || url,
      },
    };
  } catch (err) {
    await cleanup();
    throw err;
  }
}

function explainDownloadFailure(output, maxDurationSeconds) {
  const text = output.toLowerCase();
  if (text.includes("does not pass filter")) {
    return `That reel is longer than the ${maxDurationSeconds}s limit configured for this server.`;
  }
  if (text.includes("login required") || text.includes("rate-limit") || text.includes("empty media response")) {
    return "Instagram refused the request. It is either a private/age-gated reel, or Instagram is rate-limiting this server's IP. Set IG_COOKIES_FILE to authenticate.";
  }
  if (text.includes("unable to extract") || text.includes("http error 404")) {
    return "Instagram returned nothing for that link. Check that the reel is public and still online.";
  }
  return `yt-dlp could not download that reel:\n${output.trim().split("\n").slice(-4).join("\n")}`;
}

/**
 * Re-encodes to 16 kHz mono Opus so a 90-second reel lands well under the
 * 25 MB upload ceiling most transcription APIs enforce. Returns the original
 * path untouched when ffmpeg is unavailable.
 */
export async function compressAudio(inputPath, { ffmpeg, onLog }) {
  const outputPath = `${inputPath}.compressed.ogg`;
  try {
    await run(ffmpeg, [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-i",
      inputPath,
      "-vn",
      "-ac",
      "1",
      "-ar",
      "16000",
      "-c:a",
      "libopus",
      "-b:a",
      "24k",
      outputPath,
    ]);
    return outputPath;
  } catch (err) {
    onLog?.(`ffmpeg unavailable (${err.message}); uploading the original audio instead.`);
    return inputPath;
  }
}

export function run(command, args, { onLog } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    } catch (err) {
      reject(err);
      return;
    }

    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
      onLog?.(String(chunk).trim());
    });
    child.on("error", (err) => {
      reject(
        err.code === "ENOENT"
          ? new Error(`\`${command}\` is not installed or not on PATH.`)
          : err,
      );
    });
    child.on("close", (code) => {
      if (code === 0) resolve({ stdout, stderr });
      else reject(Object.assign(new Error(stderr.trim() || `${command} exited with code ${code}`), { stdout, stderr }));
    });
  });
}
