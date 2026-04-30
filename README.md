# Comic Story Reader — Web App (PWA)

A browser app that reads PDF comics aloud in a warm voice. Works on
desktop and phone. Installable to your home screen — no Play Store needed.

## How it works

- **PDF.js** renders each page to a PNG in your browser
- **Gemini 2.0 Flash** reads the page and writes a flowing story passage
- **Web Speech API** speaks it in a warm voice you choose
- **Service worker** caches the UI so it loads offline (narration still
  needs internet)

## Run it locally

```bash
cd web
npx http-server -p 8080 -c-1
```

Then open <http://127.0.0.1:8080>.

## Get a free Gemini API key

1. Go to <https://aistudio.google.com/app/apikey>
2. Sign in with any Google account → **Create API key**
3. Paste it into the app once. It's stored only in your browser.

The free tier covers many comics per day. No credit card required.

## Use it on your phone

While the local server is running and your phone is on the same Wi-Fi:

1. Open <http://YOUR_PC_LAN_IP:8080> on your phone (e.g.
   `http://192.168.1.2:8080`).
2. iOS Safari: Share → **Add to Home Screen**.
   Android Chrome: ⋮ menu → **Install app** / **Add to Home Screen**.
3. Launch from your home screen — runs full-screen like a native app.

## Deploy publicly (free)

Any static host works because there's no backend. Easiest options:

### Netlify Drop (no account, drag-and-drop)
<https://app.netlify.com/drop> — drag the `web/` folder; you get a public
URL in seconds.

### GitHub Pages
1. Push the `web/` folder to a repo's root.
2. Repo → Settings → Pages → Source = main branch → root.

### Firebase Hosting
```bash
npm install -g firebase-tools
firebase login
firebase init hosting    # public dir = web
firebase deploy
```

## Security note

The Gemini key is stored in your browser's `localStorage`. That's fine
for personal use. **Don't** ship a public version with your key
embedded — anyone could read it from DevTools. For public release,
move the API call behind a Cloud Function (see `../backend/`).

## Voice tips

- On Android, install **Google Text-to-Speech** voices (Settings →
  Accessibility → TTS → Google) for the highest quality.
- iOS: Settings → Accessibility → Spoken Content → Voices → English →
  download an "Enhanced" or "Premium" voice (e.g. Ava, Evan, Samantha).
- The Pace and Pitch sliders let you fine-tune warmth.
