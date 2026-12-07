# Cool Kit

The CLICK Toolkit for Clickable's editors. A small Windows app that checks a video before it is sent for review.

## What it does today (step 1)

- **Pre-submit check.** Drop the exported video in. It checks the size, the frame rate, that there is sound on both sides, black frames, long silences, a picture that holds still, overall loudness and clipping.
- **Audio balance.** Drop the finished mix in for loudness against YouTube's level (about -14 LUFS) and peaks. Add the voice, the music and the clips as separate audio files and it says where the voice gets drowned and by how much to drop the other track.

VO cleaner and Clip finder are planned and not built.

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
- The installer is not signed. Windows shows an "unknown publisher" warning the first time.
- The thresholds in `settings.js` are starting values. They need tuning against videos Kirill thinks are mixed well.
