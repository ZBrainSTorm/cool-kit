# Cool Kit

The CLICK Toolkit for Clickable's editors. A small Windows app that checks a video before it is sent for review.

## What it does today (step 1)

- **Pre-submit check.** Drop the exported video in. It checks the size, the frame rate, that there is sound on both sides, black frames, long silences, a picture that holds still, overall loudness and clipping.
- **Audio balance.** Drop the finished mix in for loudness against YouTube's level (about -14 LUFS) and peaks. Add the voice, the music and the clips as separate audio files and it says where the voice gets drowned and by how much to drop the other track.

- **VO cleaner.** Drop the voice over in. It shortens long gaps and takes out breaths, at three strengths (light, normal, tight), and saves a cleaned copy next to the original as a 24-bit WAV. Speech is found with the Silero VAD model, which runs on the editor's computer. Speech is copied across untouched, and the cleaner only works in the spaces between. After cleaning it finds the speech again in the new file and warns if any went missing.

Clip finder is planned and not built. The planned Whisper word-by-word check for the VO cleaner is not built either.

## The walls

- Everything runs on the editor's own computer. Files never leave it.
- Cool Kit has no connection to CLICK: no database, no keys, no invoices, no rates.
- No Trello links and no Trello access.
- The app makes no network calls. Self-update is built but switched off until `coolKit.updateUrl` in package.json is set.
- Never commit a `.env` file or any key to this repo. It needs none.

## Working on it

```
npm install
npm test        # checks the engine on made-up files, no real videos
npm start       # opens the app
npm run dist    # builds the Windows installer into dist/
```

Try a check from the command line:

```
node src/cli.js presubmit video.mp4
node src/cli.js balance --mix mix.wav --voice vo.wav --music music.wav --clips clips.wav
```

## Where things are

- `src/engine/` the checks. Plain Node, no Electron. `settings.js` holds every threshold.
- `src/main.js`, `src/preload.js`, `src/renderer/` the app window.
- `test/` tests. Every test file is made on the spot with ffmpeg.

## Notes

- ffmpeg and ffprobe come from the `ffmpeg-static` and `ffprobe-static` packages and run as separate programs. The ffmpeg build is under the GPL. Its licence file ships with the app.
- The Silero VAD model (`models/silero_vad.onnx`, MIT licence, licence file beside it) runs through `onnxruntime-node`.
- The two VO cleaner tests that need a computer voice are skipped when ffmpeg has no `flite` voice, which is the case for the packed ffmpeg. Point `COOLKIT_FFMPEG` at a full ffmpeg to run them.
- The installer is not signed. Windows shows an "unknown publisher" warning the first time.
- The thresholds in `settings.js` are starting values. They need tuning against videos Kirill thinks are mixed well.
