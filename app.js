// Story Reader — front-end logic
// Comic mode: PDF → Gemini vision → story → warm TTS
// Anything mode: text / file / Google Sheet → optional Gemini summary → warm TTS

import * as pdfjsLib from "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.7.76/pdf.min.mjs";
pdfjsLib.GlobalWorkerOptions.workerSrc =
  "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.7.76/pdf.worker.min.mjs";

const $ = (id) => document.getElementById(id);
const KEY_STORE = "gemini_api_key";
const GEMINI_MODEL = "gemini-2.5-flash";
const MIN_REQUEST_INTERVAL_MS = 6500;
const VOICE_STORE = "tts_voice_name";
const RATE_STORE = "tts_rate";
const PITCH_STORE = "tts_pitch";

const NARRATOR_PROMPT = `You are a warm, expressive storyteller reading a
comic book aloud to a friend. Look at this comic page and narrate what is
happening as a single flowing story passage. Describe the scene, the
characters, and their emotions, and weave any dialogue naturally into the
narration as quoted speech. Do NOT list panels or use labels like
"Panel 1" — tell the story smoothly in 3 to 6 sentences, as if reading a
bedtime tale. If the page is a cover or has almost no content, give one
short atmospheric sentence.`;

const SUMMARY_PROMPT = `You are a warm, witty friend catching someone up
on what they missed. The user is about to share content — it could be an
email, an article, a long message, or a spreadsheet. Tell them what it
says in a cool, friendly, conversational style — like you're explaining
it over coffee. Keep it punchy: 4 to 8 sentences. Highlight what's
interesting or important, mention key numbers naturally if it's tabular
data, and skip the boring filler. Do NOT start with "Here's a summary"
or "This document" — just dive in like you're telling a friend.

Content to summarize:
"""
{TEXT}
"""`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- API key ----------
const apiKeyInput = $("apiKey");
const keyStatus = $("keyStatus");
if (localStorage.getItem(KEY_STORE)) {
  apiKeyInput.value = "•".repeat(12);
  keyStatus.textContent = "✅ Key saved on this device.";
}
$("saveKey").onclick = () => {
  const v = apiKeyInput.value.trim();
  if (!v || v.startsWith("•")) {
    keyStatus.textContent = "Paste a real key first.";
    return;
  }
  localStorage.setItem(KEY_STORE, v);
  apiKeyInput.value = "•".repeat(12);
  keyStatus.textContent = "✅ Saved.";
};

// ---------- Voice picker ----------
const voiceSelect = $("voiceSelect");
const rateInput = $("rate");
const pitchInput = $("pitch");

rateInput.value = localStorage.getItem(RATE_STORE) || "0.95";
pitchInput.value = localStorage.getItem(PITCH_STORE) || "0.95";
rateInput.oninput = () => localStorage.setItem(RATE_STORE, rateInput.value);
pitchInput.oninput = () => localStorage.setItem(PITCH_STORE, pitchInput.value);

const WARM_HINTS = [
  "Aria", "Jenny", "Davis", "Guy", "Ryan", "Samantha", "Daniel",
  "Karen", "Moira", "Tessa", "Serena", "Google UK English Female",
  "Google US English", "Microsoft Aria", "Microsoft Guy",
];

function loadVoices() {
  const all = speechSynthesis.getVoices();
  const englishVoices = all.filter((v) => v.lang.toLowerCase().startsWith("en"));
  englishVoices.sort((a, b) => {
    const wa = WARM_HINTS.findIndex((h) => a.name.includes(h));
    const wb = WARM_HINTS.findIndex((h) => b.name.includes(h));
    const sa = wa === -1 ? 999 : wa;
    const sb = wb === -1 ? 999 : wb;
    return sa - sb || a.name.localeCompare(b.name);
  });
  voiceSelect.innerHTML = "";
  for (const v of englishVoices) {
    const opt = document.createElement("option");
    opt.value = v.name;
    opt.textContent = `${v.name} — ${v.lang}`;
    voiceSelect.appendChild(opt);
  }
  const saved = localStorage.getItem(VOICE_STORE);
  if (saved && englishVoices.find((v) => v.name === saved)) {
    voiceSelect.value = saved;
  }
}
speechSynthesis.onvoiceschanged = loadVoices;
loadVoices();

voiceSelect.onchange = () =>
  localStorage.setItem(VOICE_STORE, voiceSelect.value);

$("testVoice").onclick = () =>
  speak("This is how I will read your story. Cosy and clear.");

// ---------- Speech ----------
let stopRequested = false;

function speakOne(text) {
  return new Promise((resolve) => {
    if (!text) return resolve();
    const u = new SpeechSynthesisUtterance(text);
    const voices = speechSynthesis.getVoices();
    const chosen = voices.find((v) => v.name === voiceSelect.value);
    if (chosen) u.voice = chosen;
    u.rate = parseFloat(rateInput.value);
    u.pitch = parseFloat(pitchInput.value);
    u.onend = resolve;
    u.onerror = resolve;
    speechSynthesis.cancel();
    speechSynthesis.speak(u);
  });
}

// Chunk long text by sentence so the browser TTS doesn't truncate it,
// and so the user can stop more responsively.
function chunkForSpeech(text, maxLen = 220) {
  const sentences = text.replace(/\s+/g, " ").trim().match(/[^.!?…]+[.!?…]*\s*/g) || [text];
  const chunks = [];
  let buf = "";
  for (const s of sentences) {
    if ((buf + s).length > maxLen && buf) {
      chunks.push(buf.trim());
      buf = s;
    } else {
      buf += s;
    }
  }
  if (buf.trim()) chunks.push(buf.trim());
  return chunks;
}

async function speak(text) {
  const chunks = chunkForSpeech(text);
  for (const c of chunks) {
    if (stopRequested) return;
    await speakOne(c);
  }
}

// ---------- Mode tabs ----------
const modeTabs = document.querySelectorAll(".mode-tab");
const panes = {
  comic: document.querySelector('[data-pane="comic"]'),
  any: document.querySelector('[data-pane="any"]'),
};
modeTabs.forEach((btn) => {
  btn.onclick = () => {
    modeTabs.forEach((b) => b.classList.toggle("active", b === btn));
    const m = btn.dataset.mode;
    panes.comic.hidden = m !== "comic";
    panes.any.hidden = m !== "any";
  };
});

// ---------- Sub-tabs (Anything mode) ----------
const subTabs = document.querySelectorAll(".sub-tab");
const inputPanes = {
  paste: document.querySelector('[data-input="paste"]'),
  file: document.querySelector('[data-input="file"]'),
  sheet: document.querySelector('[data-input="sheet"]'),
};
let currentSrc = "paste";
subTabs.forEach((btn) => {
  btn.onclick = () => {
    subTabs.forEach((b) => b.classList.toggle("active", b === btn));
    currentSrc = btn.dataset.src;
    Object.entries(inputPanes).forEach(([k, el]) => (el.hidden = k !== currentSrc));
  };
});

// ---------- Comic mode ----------
const pdfInput = $("pdfInput");
const status = $("status");
const stories = $("stories");
const stopBtn = $("stopBtn");

pdfInput.onchange = async () => {
  const file = pdfInput.files?.[0];
  pdfInput.value = "";
  if (!file) return;
  const key = localStorage.getItem(KEY_STORE);
  if (!key) {
    status.textContent = "Paste your Gemini API key first ↑";
    return;
  }

  stories.innerHTML = "";
  stopRequested = false;
  stopBtn.disabled = false;

  try {
    const buf = await file.arrayBuffer();
    const pdf = await pdfjsLib.getDocument({ data: buf }).promise;

    let lastRequestAt = 0;
    for (let i = 1; i <= pdf.numPages; i++) {
      if (stopRequested) break;

      const wait = MIN_REQUEST_INTERVAL_MS - (Date.now() - lastRequestAt);
      if (i > 1 && wait > 0) {
        for (let s = Math.ceil(wait / 1000); s > 0 && !stopRequested; s--) {
          status.textContent = `Pacing requests (${s}s)…`;
          await sleep(1000);
        }
      }
      if (stopRequested) break;

      status.textContent = `Reading page ${i} of ${pdf.numPages}…`;
      const png = await renderPageToPng(pdf, i);
      lastRequestAt = Date.now();
      const story = await callGeminiWithRetry(
        () => narratePage(png, key),
        (m) => (status.textContent = m)
      );
      if (!story) continue;
      addStoryCard(`Page ${i}`, story);
      if (stopRequested) break;
      status.textContent = `Narrating page ${i}…`;
      await speak(story);
    }
    if (!stopRequested) status.textContent = "The end. 📖";
  } catch (e) {
    console.error(e);
    status.textContent = `Error: ${e.message}`;
  } finally {
    stopBtn.disabled = true;
  }
};

stopBtn.onclick = () => stopAll(status);

async function renderPageToPng(pdf, pageNum) {
  const page = await pdf.getPage(pageNum);
  const viewport = page.getViewport({ scale: 1.6 });
  const canvas = document.createElement("canvas");
  canvas.width = viewport.width;
  canvas.height = viewport.height;
  const ctx = canvas.getContext("2d");
  await page.render({ canvasContext: ctx, viewport }).promise;
  const blob = await new Promise((res) =>
    canvas.toBlob(res, "image/png", 0.92)
  );
  return await blobToBase64(blob);
}

function blobToBase64(blob) {
  return new Promise((res, rej) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const s = reader.result;
      res(typeof s === "string" ? s.split(",")[1] : "");
    };
    reader.onerror = rej;
    reader.readAsDataURL(blob);
  });
}

// ---------- Anything mode ----------
const anyText = $("anyText");
const anyFile = $("anyFile");
const anyFileName = $("anyFileName");
const anySheet = $("anySheet");
const status2 = $("status2");
const stopBtn2 = $("stopBtn2");

anyFile.onchange = () => {
  const f = anyFile.files?.[0];
  anyFileName.textContent = f ? `Selected: ${f.name}` : "";
};

$("readAsIs").onclick = () => runAnything(false);
$("summarize").onclick = () => runAnything(true);
stopBtn2.onclick = () => stopAll(status2);

async function runAnything(doSummarize) {
  if (doSummarize && !localStorage.getItem(KEY_STORE)) {
    status2.textContent = "Paste your Gemini API key first ↑";
    return;
  }

  stopRequested = false;
  stopBtn2.disabled = false;
  status2.textContent = "Gathering content…";

  try {
    let text = "";
    let label = "Reading";

    if (currentSrc === "paste") {
      text = anyText.value.trim();
      label = "Pasted text";
      if (!text) throw new Error("Paste some text first.");
    } else if (currentSrc === "file") {
      const f = anyFile.files?.[0];
      if (!f) throw new Error("Choose a file first.");
      label = f.name;
      text = await extractTextFromFile(f);
    } else if (currentSrc === "sheet") {
      const url = anySheet.value.trim();
      if (!url) throw new Error("Paste a Google Sheet URL first.");
      label = "Google Sheet";
      text = await fetchGoogleSheet(url);
    }

    if (!text || !text.trim()) throw new Error("No readable text found.");

    let toSpeak = text;
    if (doSummarize) {
      status2.textContent = "Crafting a cool summary…";
      const key = localStorage.getItem(KEY_STORE);
      const truncated = text.length > 60_000 ? text.slice(0, 60_000) + "\n…(truncated)" : text;
      toSpeak = await callGeminiWithRetry(
        () => summarizeText(truncated, key),
        (m) => (status2.textContent = m)
      );
      if (!toSpeak) throw new Error("Summary came back empty.");
    }

    addStoryCard(doSummarize ? `✨ Summary — ${label}` : `🔊 ${label}`, toSpeak);
    status2.textContent = "Narrating…";
    await speak(toSpeak);
    if (!stopRequested) status2.textContent = "Done. 📖";
  } catch (e) {
    console.error(e);
    status2.textContent = `Error: ${e.message}`;
  } finally {
    stopBtn2.disabled = true;
  }
}

// File → text
async function extractTextFromFile(file) {
  const name = file.name.toLowerCase();
  const ext = name.slice(name.lastIndexOf("."));

  if ([".xlsx", ".xls", ".csv", ".tsv"].includes(ext)) {
    const buf = await file.arrayBuffer();
    const wb = XLSX.read(buf, { type: "array" });
    const parts = [];
    for (const sheetName of wb.SheetNames) {
      const sheet = wb.Sheets[sheetName];
      const csv = XLSX.utils.sheet_to_csv(sheet, { blankrows: false });
      if (csv.trim()) parts.push(`# Sheet: ${sheetName}\n${csv}`);
    }
    return parts.join("\n\n");
  }
  // .txt, .md, .json, .log, anything else text-ish
  return await file.text();
}

// Google Sheet URL → CSV text
async function fetchGoogleSheet(url) {
  const m = url.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  if (!m) throw new Error("That doesn't look like a Google Sheets URL.");
  const id = m[1];
  const gidMatch = url.match(/[#&?]gid=([0-9]+)/);
  const gid = gidMatch ? gidMatch[1] : "0";
  const csvUrl = `https://docs.google.com/spreadsheets/d/${id}/export?format=csv&gid=${gid}`;
  const res = await fetch(csvUrl);
  if (!res.ok) {
    throw new Error(
      `Couldn't fetch the sheet (HTTP ${res.status}). Make sure it's shared as "Anyone with the link can view".`
    );
  }
  const text = await res.text();
  if (text.trim().startsWith("<!DOCTYPE")) {
    throw new Error('Sheet is not public. Share it as "Anyone with the link can view".');
  }
  return text;
}

// ---------- Gemini calls ----------
async function geminiGenerate(parts, apiKey, opts = {}) {
  const url =
    `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=` +
    encodeURIComponent(apiKey);
  const body = {
    contents: [{ role: "user", parts }],
    generationConfig: {
      temperature: opts.temperature ?? 0.8,
      maxOutputTokens: opts.maxOutputTokens ?? 800,
      thinkingConfig: { thinkingBudget: 0 },
    },
  };
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const t = await res.text();
    const err = new Error(`Gemini ${res.status}: ${t.slice(0, 200)}`);
    err.status = res.status;
    throw err;
  }
  const data = await res.json();
  const out = data?.candidates?.[0]?.content?.parts || [];
  return out.map((p) => p.text || "").join(" ").trim();
}

function narratePage(pngBase64, apiKey) {
  return geminiGenerate(
    [
      { text: NARRATOR_PROMPT },
      { inline_data: { mime_type: "image/png", data: pngBase64 } },
    ],
    apiKey
  );
}

function summarizeText(text, apiKey) {
  return geminiGenerate(
    [{ text: SUMMARY_PROMPT.replace("{TEXT}", text) }],
    apiKey,
    { temperature: 0.85, maxOutputTokens: 600 }
  );
}

// Generic retry wrapper for Gemini calls.
async function callGeminiWithRetry(fn, onStatus) {
  const delays = [10000, 20000, 40000, 60000];
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (e) {
      const transient = e.status === 429 || e.status === 503 || e.status === 500;
      if (!transient || attempt >= delays.length || stopRequested) throw e;
      const wait = delays[attempt];
      const label = e.status === 429 ? "Rate limited" : "Gemini busy";
      for (let s = Math.ceil(wait / 1000); s > 0 && !stopRequested; s--) {
        onStatus?.(`${label} — retrying in ${s}s…`);
        await sleep(1000);
      }
    }
  }
}

// ---------- Shared UI ----------
function addStoryCard(label, body) {
  const div = document.createElement("div");
  div.className = "story-card";
  const lab = document.createElement("span");
  lab.className = "label";
  lab.textContent = label;
  const txt = document.createElement("div");
  txt.textContent = body;
  div.appendChild(lab);
  div.appendChild(txt);
  stories.appendChild(div);
  div.scrollIntoView({ behavior: "smooth", block: "end" });
}

function stopAll(statusEl) {
  stopRequested = true;
  speechSynthesis.cancel();
  if (statusEl) statusEl.textContent = "Stopped.";
  stopBtn.disabled = true;
  stopBtn2.disabled = true;
}

// ---------- PWA ----------
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js").catch(() => {});
}
