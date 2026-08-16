const form = document.getElementById("form");
const dropzone = document.getElementById("dropzone");
const input = document.getElementById("url");
const submit = document.getElementById("submit");
const statusEl = document.getElementById("status");
const statusText = document.getElementById("status-text");
const logEl = document.getElementById("log");
const errorEl = document.getElementById("error");
const resultEl = document.getElementById("result");
const metaEl = document.getElementById("meta");
const transcriptEl = document.getElementById("transcript");

let current = null;
let view = "plain";

form.addEventListener("submit", (event) => {
  event.preventDefault();
  start(input.value);
});

// Drag-and-drop: browsers hand over dragged links as `text/uri-list`, while
// dragging highlighted text gives `text/plain`. Accept either.
for (const type of ["dragenter", "dragover"]) {
  dropzone.addEventListener(type, (event) => {
    event.preventDefault();
    dropzone.classList.add("is-dragging");
  });
}
for (const type of ["dragleave", "drop"]) {
  dropzone.addEventListener(type, () => dropzone.classList.remove("is-dragging"));
}
dropzone.addEventListener("drop", (event) => {
  event.preventDefault();
  const dropped = (event.dataTransfer.getData("text/uri-list") || event.dataTransfer.getData("text/plain") || "")
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line && !line.startsWith("#"));
  if (!dropped) return;
  input.value = dropped;
  start(dropped);
});

async function start(url) {
  if (!url.trim() || submit.disabled) return;

  submit.disabled = true;
  errorEl.hidden = true;
  resultEl.hidden = true;
  metaEl.replaceChildren();
  logEl.textContent = "";
  statusEl.hidden = false;
  statusText.textContent = "Starting…";

  try {
    const response = await fetch("/api/transcribe", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url }),
    });
    if (!response.body) throw new Error("Streaming is not supported by this browser.");

    for await (const event of readNdjson(response.body)) {
      handleEvent(event);
    }
  } catch (err) {
    showError(err.message || "Request failed.");
  } finally {
    statusEl.hidden = true;
    submit.disabled = false;
  }
}

async function* readNdjson(stream) {
  const reader = stream.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      if (line.trim()) yield JSON.parse(line);
    }
  }
  if (buffer.trim()) yield JSON.parse(buffer);
}

function handleEvent(event) {
  if (event.type === "progress") {
    statusText.textContent = event.message;
    logEl.textContent += `${event.message}\n`;
  } else if (event.type === "metadata") {
    renderMeta(event.metadata);
    resultEl.hidden = false;
  } else if (event.type === "result") {
    current = event;
    render();
    resultEl.hidden = false;
    statusEl.hidden = true;
  } else if (event.type === "error") {
    showError(event.message);
  }
}

function renderMeta(metadata) {
  metaEl.replaceChildren();
  if (metadata.thumbnail) {
    // Instagram CDN thumbnail URLs are signed and expire, so reveal the frame
    // only once it actually loads instead of leaving an empty placeholder box.
    const img = document.createElement("img");
    img.hidden = true;
    img.alt = "";
    img.addEventListener("load", () => {
      img.hidden = false;
    });
    img.addEventListener("error", () => img.remove());
    img.src = metadata.thumbnail;
    metaEl.append(img);
  }
  const text = document.createElement("div");
  const title = document.createElement("strong");
  title.textContent = metadata.title || "Instagram reel";
  text.append(title);
  const bits = [metadata.uploader && `@${metadata.uploader}`, formatDuration(metadata.durationSeconds)].filter(Boolean);
  if (bits.length) text.append(document.createTextNode(bits.join(" · ")));
  metaEl.append(text);
}

function render() {
  transcriptEl.replaceChildren();
  const hasSegments = current?.segments?.length > 0;
  document.querySelectorAll(".tab").forEach((tab) => {
    tab.classList.toggle("is-active", tab.dataset.view === view);
    tab.disabled = tab.dataset.view === "timestamps" && !hasSegments;
  });

  if (view === "timestamps" && hasSegments) {
    for (const segment of current.segments) {
      const line = document.createElement("div");
      line.className = "line";
      const stamp = document.createElement("span");
      stamp.className = "stamp";
      stamp.textContent = formatTimestamp(segment.start);
      const body = document.createElement("span");
      body.textContent = segment.text;
      line.append(stamp, body);
      transcriptEl.append(line);
    }
  } else {
    transcriptEl.textContent = current?.text ?? "";
  }
}

document.querySelectorAll(".tab").forEach((tab) => {
  tab.addEventListener("click", () => {
    view = tab.dataset.view;
    render();
  });
});

document.getElementById("copy").addEventListener("click", async (event) => {
  if (!current) return;
  await navigator.clipboard.writeText(view === "timestamps" ? toTimestampedText() : current.text);
  const button = event.currentTarget;
  button.textContent = "Copied";
  setTimeout(() => {
    button.textContent = "Copy";
  }, 1500);
});

document.getElementById("download").addEventListener("click", () => {
  if (current) save(`${slug()}.txt`, view === "timestamps" ? toTimestampedText() : current.text);
});

document.getElementById("download-srt").addEventListener("click", () => {
  if (!current) return;
  if (!current.segments?.length) {
    showError("This transcript has no timestamps, so it cannot be exported as .srt.");
    return;
  }
  save(`${slug()}.srt`, toSrt());
});

function toTimestampedText() {
  return current.segments.map((s) => `[${formatTimestamp(s.start)}] ${s.text}`).join("\n");
}

function toSrt() {
  return current.segments
    .map((s, i) => `${i + 1}\n${srtTime(s.start)} --> ${srtTime(s.end)}\n${s.text}\n`)
    .join("\n");
}

function save(filename, contents) {
  const url = URL.createObjectURL(new Blob([contents], { type: "text/plain;charset=utf-8" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

function slug() {
  const title = current?.metadata?.title || "reel";
  return title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 50) || "reel";
}

function formatTimestamp(seconds = 0) {
  const total = Math.floor(seconds);
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

function srtTime(seconds = 0) {
  const ms = Math.floor((seconds % 1) * 1000);
  const total = Math.floor(seconds);
  const hh = String(Math.floor(total / 3600)).padStart(2, "0");
  const mm = String(Math.floor((total % 3600) / 60)).padStart(2, "0");
  const ss = String(total % 60).padStart(2, "0");
  return `${hh}:${mm}:${ss},${String(ms).padStart(3, "0")}`;
}

function formatDuration(seconds) {
  return seconds ? `${formatTimestamp(seconds)} long` : null;
}

function showError(message) {
  errorEl.textContent = message;
  errorEl.hidden = false;
}
