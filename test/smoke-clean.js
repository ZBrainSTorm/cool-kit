'use strict';
// Opens the real app window, cleans one made-up voice file and saves a picture.
// Run: npx electron test/smoke-clean.js <voice.wav> <out.png>
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const [voice, out] = process.argv.slice(-2);
require('../src/main.js');
app.whenReady().then(async () => {
  await new Promise((r) => setTimeout(r, 1500));
  const win = BrowserWindow.getAllWindows()[0];
  const js = (code) => win.webContents.executeJavaScript(code);
  await js(`document.querySelector('[data-tab=cleaner]').click(); slots.vo = ${JSON.stringify(voice)}; refresh(); document.querySelector('#runCleaner').click();`);
  for (let i = 0; i < 120; i++) {
    await new Promise((r) => setTimeout(r, 500));
    if (await js(`Boolean(document.querySelector('#outCleaner .headline, #outCleaner .error'))`)) break;
  }
  console.log(await js(`document.querySelector('#outCleaner').innerText`));
  fs.writeFileSync(out, (await win.webContents.capturePage()).toPNG());
  app.exit(0);
});
