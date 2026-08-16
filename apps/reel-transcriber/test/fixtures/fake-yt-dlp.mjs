#!/usr/bin/env node
// Stands in for yt-dlp so the end-to-end test never touches Instagram:
// writes a dummy audio file where the -o template points, then prints the
// same single-line JSON dump the real binary emits with --print-json.
import { writeFileSync } from "node:fs";

const args = process.argv.slice(2);
const template = args[args.indexOf("-o") + 1];
const path = template.replace("%(ext)s", "m4a");
writeFileSync(path, Buffer.alloc(2048, 7));

process.stdout.write(
  `${JSON.stringify({
    title: "How to fold a fitted sheet",
    uploader: "test_account",
    duration: 42,
    description: "a description",
    thumbnail: "https://example.com/thumb.jpg",
    webpage_url: args.at(-1),
  })}\n`,
);
