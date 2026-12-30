# YouTube Caption & Logo Studio

Upload a video, add a corner logo and word-highlighted YouTube captions, and export a polished MP4 & `.srt` — **100% ephemeral, privacy-first, and zero-storage**.

## Privacy & Security Guarantees

- **No scripts or captions saved:** Nothing is stored in `localStorage` or any database. Every session starts completely blank.
- **No API keys stored:** If you use Gemini AI for auto-captions, your key stays only in browser memory for the active session and is wiped when you close or refresh the tab.
- **Immediate cleanup after render:** Uploaded source videos and custom logos are deleted from Vercel Blob immediately after rendering finishes.
- **Session wipe on exit:** Rendered MP4 and `.srt` files are automatically deleted via `/api/cleanup` (`navigator.sendBeacon`) when the session ends.
- **Zero persistent packets/logs:** No user media, transcripts, or output files are retained after your session.

## Features

- **Corner Logo Overlay:** Pre-loaded default logo or upload any custom PNG/JPG with configurable corner position and width.
- **Word-Highlighted Bottom Captions:** Active-word purple/blue/red/gold glow or classic dark pill box, plus instant `.srt` download without waiting for rendering.
- **YouTube Format & Polish:** `1080×1920` (YouTube Shorts 9:16), `1920×1080` (16:9), or original aspect ratio with color grading and `-16 LUFS` audio normalization.

## Local Development

```bash
npm install
npm run build
npm start
```

Open `http://localhost:3456`.

## Deploy to Vercel

```bash
vercel link
vercel blob create-store yt-caption-blob --access public --yes
vercel --prod
```
