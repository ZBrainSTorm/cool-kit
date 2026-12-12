'use strict';
// The browsers on this computer, so an editor can use the one with their work login.
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const KNOWN = [
  ['Firefox', 'Mozilla Firefox\\firefox.exe'],
  ['Chrome', 'Google\\Chrome\\Application\\chrome.exe'],
  ['Edge', 'Microsoft\\Edge\\Application\\msedge.exe'],
  ['Brave', 'BraveSoftware\\Brave-Browser\\Application\\brave.exe'],
];

function browsers() {
  const roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA].filter(Boolean);
  const out = [];
  for (const [name, rel] of KNOWN) {
    const exe = roots.map((r) => path.join(r, rel)).find((p) => fs.existsSync(p));
    if (exe) out.push({ name, exe });
  }
  return out;
}

// Opens the address as a new tab in the browser the editor already has open.
function openWith(browser, url) {
  return new Promise((resolve, reject) => {
    const child = spawn(browser.exe, [url], { detached: true, stdio: 'ignore' });
    child.once('error', reject);
    child.once('spawn', () => { child.unref(); resolve(); });
  });
}

module.exports = { browsers, openWith };
