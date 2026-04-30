// Comic Story Reader — front-end logic
// Uses Gemini 2.0 Flash for vision + the browser's built-in speech synth
// for warm narration. PWA-ready: installable on Android & iOS.

import * as pdfjsLib from "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.7.76/pdf.min.mjs";
pdfjsLib.GlobalWorkerOptions.workerSrc =
  "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.7.76/pdf.worker.min.mjs";

const $ = (id) => document.getElementById(id);
const KEY_STORE = "gemini_api_key";
// gemini-2.5-flash has a more generous free tier than 2.0-flash and is
// still excellent at vision. If you upgrade to a paid plan you can switch
// back to gemini-2.0-flash or gemini-2.5-pro for higher quality.
const GEMINI_MODEL = "gemini-2.5-flash";
// Min seconds between page requests to stay under free-tier RPM limits.
// Gemini 2.5 Flash free tier ≈ 10 RPM → 6.5s gives a small safety margin.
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

// "Warm" voices we prefer when available — these sound best for narration.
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
  speak("This is how I will read your comic. Cosy and clear.");

// ---------- Speech ----------
let stopRequested = false;

function speak(text) {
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

// ---------- PDF → narration ----------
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

      // Throttle: stay under Gemini free-tier RPM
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
      const story = await narrateWithRetry(png, key);
      if (!story) continue;
      addStoryCard(i, story);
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

stopBtn.onclick = () => {
  stopRequested = true;
  speechSynthesis.cancel();
  status.textContent = "Stopped.";
  stopBtn.disabled = true;
};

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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function narrate(pngBase64, apiKey) {
  const url =
    `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=` +
    encodeURIComponent(apiKey);
  const body = {
    contents: [
      {
        role: "user",
        parts: [
          { text: NARRATOR_PROMPT },
          { inline_data: { mime_type: "image/png", data: pngBase64 } },
        ],
      },
    ],
    generationConfig: {
      temperature: 0.8,
      maxOutputTokens: 800,
      // Disable "thinking" on 2.5 models — otherwise the model burns the
      // whole output budget on hidden reasoning and the story comes back
      // truncated to a few words.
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
  const parts = data?.candidates?.[0]?.content?.parts || [];
  return parts.map((p) => p.text || "").join(" ").trim();
}

// Auto-retry on 429 (rate limit), 503 (overloaded), 500 with backoff.
async function narrateWithRetry(pngBase64, apiKey) {
  const delays = [10000, 20000, 40000, 60000]; // 10s, 20s, 40s, 60s
  for (let attempt = 0; ; attempt++) {
    try {
      return await narrate(pngBase64, apiKey);
    } catch (e) {
      const transient = e.status === 429 || e.status === 503 || e.status === 500;
      if (!transient || attempt >= delays.length || stopRequested) throw e;
      const wait = delays[attempt];
      const label = e.status === 429 ? "Rate limited" : "Gemini busy";
      for (let s = Math.ceil(wait / 1000); s > 0 && !stopRequested; s--) {
        status.textContent = `${label} — retrying in ${s}s…`;
        await sleep(1000);
      }
    }
  }
}

function addStoryCard(pageNum, story) {
  const div = document.createElement("div");
  div.className = "story-card";
  const label = document.createElement("span");
  label.className = "label";
  label.textContent = `Page ${pageNum}`;
  const body = document.createElement("div");
  body.textContent = story;
  div.appendChild(label);
  div.appendChild(body);
  stories.appendChild(div);
  div.scrollIntoView({ behavior: "smooth", block: "end" });
}

// ---------- PWA ----------
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js").catch(() => {});
}
