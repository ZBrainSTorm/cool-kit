# CCC, the Clickable Cool Kit

The CLICK Toolkit for Clickable's editors. A small Windows app that checks a video before it is sent for review.

## What it does today (step 1)

- **Pre-submit check.** Drop the exported video in. It checks the size, the frame rate, that there is sound on both sides, black frames, long silences, a picture that holds still, overall loudness and clipping.
- **A-roll clips placed** (Jar videos, part of the pre-submit check). Add the PRECUT.xml from the Grok Precut folder. CCC takes each A-roll clip's picture and looks for it in the export, then lists the clips that are missing, where in the script they go and about when they should play. It copes with zooming, cropping, flipping and recolouring. For slots the pre-cut left empty it looks in the editor's footage folder by season and episode number, and says so when it can't check one.
- **Export spec** (part of the pre-submit check). Tells Jar, cartoon and Ex Cop or Redtree apart by the file name and checks size, frame rate and bitrate. The numbers live in `src/engine/export-spec.js`. A value that is still null there is shown and never judged.
- **Render check** (part of the pre-submit check). Finds damaged files, missing frames, spots where the picture freezes while the sound cuts out, and sound that plays twice at least 20 seconds apart.
- **Premiere project check** (optional, part of the pre-submit check). Reads the saved .prproj and lists missing files, wrong sequence settings and leftover "Missing video" cards. It never changes a project.
- **Premiere preset.** Makes a "Clickable 1080p30" export preset from the H.264 preset in the editor's own copy of Premiere.
- **Compare versions.** Two exports in, a list of what changed in the picture and the sound level out.
- **Clip finder.** Type what you want to see and get the closest shots, from this video's footage or from the cartoon episodes.
- **Audio balance.** Drop the finished mix in for loudness against YouTube's level (about -14 LUFS) and peaks. Add the voice, the music and the clips as separate audio files and it says where the voice gets drowned and by how much to drop the other track.

- **VO cleaner.** Drop the voice over in. It shortens long gaps and takes out breaths, at three strengths (light, normal, tight), and saves a cleaned copy next to the original as a 24-bit WAV. Speech is found with the Silero VAD model, which runs on the editor's computer. Speech is copied across untouched, and the cleaner only works in the spaces between. After cleaning it finds the speech again in the new file and warns if any went missing.

- **Episode downloader.** Drop the script (.docx) in. It lists the Google Drive links, opens them in the editor's own browser and moves each finished file into the folder they picked. Press Download again after a stop and it carries on with what is missing.

The planned Whisper word-by-word check for the VO cleaner is not built either.

## The walls

- Everything runs on the editor's own computer. Files never leave it.
- CCC has no connection to CLICK: no database, no keys, no invoices, no rates.
- No Trello links and no Trello access.
- The app makes no network calls of its own. The episode downloader asks the editor's browser to open Drive links, and the browser downloads them with the access that editor already has. CCC never reads, stores or sends a password, cookie or token, and never gets around a Drive permission page. Self-update is built but switched off until `coolKit.updateUrl` in package.json is set.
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

- `src/engine/` the checks. Plain Node, no Electron. `settings.js` holds the thresholds, except the A-roll ones at the top of `aroll.js`.
- `src/main.js`, `src/preload.js`, `src/renderer/` the app window.
- `test/` tests. Every test file is made on the spot with ffmpeg.

## How the episode downloader matches files

Chrome, Edge and Firefox on Windows write the web address a file came from next to it (`file.mp4:Zone.Identifier`). For a Drive file that address holds the Drive id, so CCC matches each finished download to its link by id. A file with no matching id is never guessed at: the editor picks it with "Pick its files". Folders always work that way, because Drive's zips don't say which folder they came from.

Big files show Drive's "can't scan for viruses" page. The editor presses "Download anyway" themselves.

The save folder holds `download_manifest.json`, in the same shape as the Python script this came from, so a folder started with that script carries on.

`npx electron test/smoke-downloader.js <folder for pictures>` runs the real window and a throwaway Chrome against a fake Drive on the same computer.

## The clip finder

It needs the search model, which is not in the repo or the installer. The editor picks the folder that holds it: `text_model_quantized.onnx` (711 MB), `vision_model_q4.onnx` (280 MB) and `tokenizer.json` (34 MB), from onnx-community/siglip2-so400m-patch14-384-ONNX on Hugging Face. It is the model Grokbot's cartoon index was made with, and a different one can't search that index. Don't use `vision_model_quantized.onnx`: its numbers are too far from the original's to find the right shot.

Footage is indexed into a `CCC index` folder inside the footage folder, one pair of files per video. Stopping and starting again carries on.

The cartoon index is packed from Grokbot's finished episodes. Run it again when more are done:

```
node tools/pack-cartoon-index.js W:\Grokbot\broll\index cartoon-index
```

It only reads Grokbot's folder.

## Notes

- ffmpeg and ffprobe come from the `ffmpeg-static` and `ffprobe-static` packages and run as separate programs. The ffmpeg build is under the GPL. Its licence file ships with the app.
- The Silero VAD model (`models/silero_vad.onnx`, MIT licence, licence file beside it) runs through `onnxruntime-node`.
- The two VO cleaner tests that need a computer voice are skipped when ffmpeg has no `flite` voice, which is the case for the packed ffmpeg. Point `COOLKIT_FFMPEG` at a full ffmpeg to run them.
- The installer is not signed. Windows shows an "unknown publisher" warning the first time.
- The thresholds in `settings.js` are starting values. They need tuning against videos Kirill thinks are mixed well.
