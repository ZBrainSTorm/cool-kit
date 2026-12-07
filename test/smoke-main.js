'use strict';
// Opens the real app window, runs one check on a made-up file and saves a picture.
// Run: npx electron test/smoke-main.js <video> <out.png>
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const [video, out] = process.argv.slice(-2);
require('../src/main.js');
app.whenReady().then(async () => {
  await new Promise((r) => setTimeout(r, 1500));
  const win = BrowserWindow.getAllWindows()[0];
  const js = (code) => win.webContents.executeJavaScript(code);
  await js(`slots.video = ${JSON.stringify(video)}; refresh(); document.querySelector('#runPresubmit').click();`);
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 500));
    if (await js(`Boolean(document.querySelector('#outPresubmit .headline, #outPresubmit .error'))`)) break;
  }
  const text = await js(`document.querySelector('#outPresubmit').innerText`);
  console.log(text);
  fs.writeFileSync(out, (await win.webContents.capturePage()).toPNG());
  app.exit(0);
});
