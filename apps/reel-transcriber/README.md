# Reel Transcriber

Paste or drag an Instagram reel link onto a web page, get the spoken words back as
plain text, timestamped lines, or an `.srt` subtitle file.

![The app with a finished transcript](../../screenshots/reel-transcriber.png)

## How it works

```
browser  ──POST /api/transcribe──▶  yt-dlp        (download the audio track)
                                 ──▶  ffmpeg        (16 kHz mono Opus, ~1 MB/min)
                                 ──▶  Whisper API   (speech → text + timestamps)
   ◀── newline-delimited JSON progress + result ───┘
```

The server streams NDJSON back as each stage completes, so the page shows real
progress instead of a spinner that hangs for a minute. Temporary audio is written
to a per-request temp directory and deleted in a `finally` block — nothing is
stored on disk after a request finishes.

## Setup

Two external binaries are required:

```bash
# macOS
brew install yt-dlp ffmpeg
# Debian/Ubuntu
pipx install yt-dlp && sudo apt install ffmpeg
```

Then:

```bash
cd apps/reel-transcriber
cp .env.example .env      # set TRANSCRIBE_API_KEY
npm start                 # http://localhost:4321
```

No npm dependencies — it runs on Node's built-in HTTP server, `fetch`, and
`FormData`. Node 20.12+.

## Configuration

| Variable | Default | Notes |
| --- | --- | --- |
| `TRANSCRIBE_API_KEY` | — | Required. Falls back to `OPENAI_API_KEY`. |
| `TRANSCRIBE_BASE_URL` | `https://api.openai.com/v1` | Any OpenAI-compatible endpoint. |
| `TRANSCRIBE_MODEL` | `whisper-1` | e.g. `whisper-large-v3-turbo` on Groq. |
| `TRANSCRIBE_LANGUAGE` | auto-detect | ISO-639-1 code. Setting it improves accuracy. |
| `IG_COOKIES_FILE` | — | Netscape-format cookie file; see caveats. |
| `MAX_DURATION_SECONDS` | `900` | Reels longer than this are rejected before download. |
| `PORT` | `4321` | |
| `YT_DLP_PATH` / `FFMPEG_PATH` | `yt-dlp` / `ffmpeg` | Override if not on `PATH`. |

Because the transcription call is a plain OpenAI-compatible request, swapping
providers is a two-line `.env` change:

- **OpenAI** — `whisper-1`, ~$0.006/minute of audio.
- **Groq** — `https://api.groq.com/openai/v1` + `whisper-large-v3-turbo`, roughly
  20× cheaper and noticeably faster.
- **Local** — point `TRANSCRIBE_BASE_URL` at a `faster-whisper-server` container
  and leave the key as any non-empty string. Zero marginal cost, no data leaves
  the machine.

## Caveats worth knowing before you deploy this

- **Instagram rate-limits anonymous downloads**, and does so aggressively from
  datacenter IP ranges. Running this on your laptop generally works; running it on
  a cloud VM often returns "empty media response" until you supply
  `IG_COOKIES_FILE` with cookies exported from a logged-in session. Using an
  account's cookies for automated downloading is against Instagram's terms — use
  a throwaway account, and expect it to eventually get flagged.
- **Only public reels.** Private, follower-only, and age-gated posts need
  authentication and are refused with a clear message.
- **`yt-dlp` needs regular updates.** Instagram changes its internals often; a
  version more than a few months old will start failing. Pin it in CI and update
  on a schedule.
- **Reels with no speech** (music-only) come back empty; the UI says so rather
  than showing a blank box.
- Transcripts of other people's content are fine for personal use, research, and
  accessibility. Republishing them is a different question — that's on you.

## Tests

```bash
npm test
```

Covers URL normalization across the link shapes people actually paste, plus an
end-to-end pass through the server with a stub `yt-dlp` and a stub transcription
API — including the missing-ffmpeg fallback and the reject-bad-links path. No
network access required.
