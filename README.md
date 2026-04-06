# Anthropic Learn Extension

Chrome extension + local backend for adding Vietnamese subtitles to Skilljar/JW Player lessons. The current UX has:

- a bilingual subtitle panel inside the player
- a compact playback control panel injected onto the lesson page

## Structure

- `apps/backend`: Express API for provider management and subtitle translation
- `apps/extension`: Chrome extension (Manifest V3) that injects subtitle UI and page controls

## Quick Start

1. Install dependencies:

```bash
npm install
```

2. Create backend config:

```bash
cp apps/backend/.env.example apps/backend/.env
```

Recommended `.env` extras:

```env
OPENROUTER_HTTP_REFERER=http://localhost:8787
OPENROUTER_APP_TITLE=Anthropic Learn Extension
DEBUG_LOGS=true
```

3. Start the backend:

```bash
npm run dev:backend
```

4. Open backend admin at `http://localhost:8787`

- Enter `ADMIN_TOKEN` from `apps/backend/.env`
- Configure `Gemini` or `OpenRouter`
- Save `model`, `apiKey`, and enable the provider

5. Load the extension:

- Open `chrome://extensions`
- Enable `Developer mode`
- Click `Load unpacked`
- Select `apps/extension`

6. Open a Skilljar lesson and refresh the page after loading or reloading the extension.

## How It Works

On a supported lesson page, the extension injects:

- `subtitle panel`: bilingual English + Vietnamese subtitles inside the player
- `playback control panel`: page-level controls for backend URL, provider, overlay toggle, bilingual toggle, save, and refresh

The popup extension still exists as a fallback control surface, but the page-level control panel is the primary UI.

### Translation flow

- The backend fetches the original English subtitle file
- It groups subtitle cues into semantic `segments`
- Each segment is translated as one unit for better meaning
- The translated Vietnamese text is split back onto the original cue timeline

This is better than translating each cue independently when one sentence is split across multiple subtitle cues.

### Caching

- Backend cache key: `subtitleUrl + provider + model`
- Extension local cache key: `videoId + subtitleUrl + provider`

## Troubleshooting

- `EADDRINUSE: 8787`
  Another process is already using the backend port. Kill it or change `PORT` in `apps/backend/.env`.

- `Failed to fetch`
  Usually means the backend is not running, the backend URL is wrong, or the extension was not reloaded after changes.

- `Content script is not available on this tab`
  Open the extension on a supported Skilljar lesson tab, then refresh that tab.

- Translation looks inaccurate across split subtitle lines
  Use `Refresh` after changing provider/model. The current segment-based translation pipeline is designed to improve this specific issue.

## Notes

- Provider API keys are stored on the backend, not in the extension.
- Current target page family: `https://anthropic.skilljar.com/*`
- Current player support: `JW Player`
