'use strict';
// The whole downloader in the real app window with a real Chrome, against a fake Google
// Drive on this computer. Chrome gets a throwaway profile and every web address is sent
// to the fake, so nothing reaches Google and no real account is used.
// Needs openssl on the PATH. Run: npx electron test/smoke-downloader.js <folder for pictures>
const { app, BrowserWindow, shell } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const https = require('node:https');
const { spawn, execFileSync } = require('node:child_process');
const assert = require('node:assert');
const { docx, run, link } = require('./make-docx');

const shots = process.argv.at(-1);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'coolkit-smoke-'));
const dir = (n) => { const p = path.join(tmp, n); fs.mkdirSync(p, { recursive: true }); return p; };
const downloads = dir('browser-downloads');
// Keep drawing when the window is covered or the screen is locked, or the pictures come out empty.
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.setPath('userData', dir('app'));
app.setPath('downloads', downloads);

const SMALL = 'fakeSmallEpisode00000001'; const BIG = 'fakeBigEpisode0000000002'; const BLOCKED = 'fakeBlocked000000000003'; const FOLDER = 'fakeFolder0000000000004';
const asked = [];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function fakeDrive() {
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=fake', '-keyout', path.join(tmp, 'k.pem'), '-out', path.join(tmp, 'c.pem')], { stdio: 'ignore', env: { ...process.env, MSYS_NO_PATHCONV: '1' } });
  const s = https.createServer({ key: fs.readFileSync(path.join(tmp, 'k.pem')), cert: fs.readFileSync(path.join(tmp, 'c.pem')) }, (req, res) => {
    const u = new URL(req.url, `https://${req.headers.host}`);
    const id = u.searchParams.get('id');
    asked.push(u.href);
    const page = (t) => { res.setHeader('content-type', 'text/html'); res.end(t); };
    if (u.hostname === 'drive.google.com' && u.pathname === '/uc' && id !== BLOCKED) {
      res.writeHead(303, { location: `https://drive.usercontent.google.com/download?id=${id}&export=download` }); return res.end();
    }
    if (u.hostname === 'drive.usercontent.google.com' && u.pathname === '/download') {
      // Stands in for the editor pressing "Download anyway".
      if (id === BIG && !u.searchParams.get('confirm')) return page(`<form id="f" action="/download"><input name="id" value="${id}"><input name="export" value="download"><input name="confirm" value="t"><input name="uuid" value="u1"></form><script>setTimeout(()=>f.submit(),500)</script>`);
      const body = Buffer.alloc(id === BIG ? 30e6 : 2e6, 1);
      res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': body.length, 'content-disposition': `attachment; filename="${id === BIG ? 'Episode 2' : 'Episode 1'}.mp4"` });
      return res.end(body);
    }
    return page('<h1>You need access</h1>');
  });
  return new Promise((ok) => s.listen(0, '127.0.0.1', () => ok(s)));
}

(async () => {
  let chrome = null; let code = 1;
  try {
    const server = await fakeDrive();
    const profile = dir('chrome');
    fs.mkdirSync(path.join(profile, 'Default'));
    fs.writeFileSync(path.join(profile, 'Default', 'Preferences'), JSON.stringify({ download: { default_directory: downloads, prompt_for_download: false } }));
    const exe = path.join(process.env.ProgramFiles, 'Google/Chrome/Application/chrome.exe');
    const args = [`--user-data-dir=${profile}`, `--host-resolver-rules=MAP * 127.0.0.1:${server.address().port}`, '--ignore-certificate-errors', '--no-first-run', '--no-default-browser-check', '--window-position=-3000,-3000'];
    chrome = spawn(exe, [...args, 'about:blank'], { stdio: 'ignore' });
    await wait(3000);

    // Only the throwaway Chrome can be opened from here on.
    const b = require('../src/browsers');
    b.browsers = () => [{ name: 'Test Chrome', exe }];
    b.openWith = async (_x, url) => { spawn(exe, [...args, url], { stdio: 'ignore' }); };
    shell.openExternal = async () => { throw new Error('the real browser must not open in a test'); };
    require('../src/main.js');

    const script = docx(path.join(tmp, 'Script.docx'), [
      run('Intro over ') + link('r1', 'Episode 1, opening scene'), run('Then ') + link('r2', 'Episode 2, the fight'),
      link('r3', 'Episode 3 (no access)'), link('r4', 'Season 2 folder'),
    ], { r1: `https://drive.google.com/file/d/${SMALL}/view`, r2: `https://drive.google.com/open?id=${BIG}`, r3: `https://drive.google.com/file/d/${BLOCKED}/view`, r4: `https://drive.google.com/drive/folders/${FOLDER}` });
    await app.whenReady(); await wait(1500);
    const win = BrowserWindow.getAllWindows()[0];
    const errors = [];
    win.webContents.on('console-message', (_e, level, m) => { if (level >= 2) errors.push(m); });
    const js = (c) => win.webContents.executeJavaScript(c);
    const shot = async (n) => fs.writeFileSync(path.join(shots, n), (await win.webContents.capturePage()).toPNG());
    await js(`document.querySelector('[data-tab=downloader]').click(); slots.script = ${JSON.stringify(script)}; refresh(); picked('script');`);
    await wait(800);
    assert.match(await js(`document.querySelector('#outDownloader').innerText`), /Found 4 Drive links/);
    await shot('downloader-links.png');
    await js(`document.querySelector('#dlBrowser').value = 'Test Chrome'; document.querySelector('#dlStart').click();`);
    const out = path.join(tmp, 'Footages');
    const there = (f) => fs.existsSync(path.join(out, f));
    for (let i = 0; i < 60 && !(there('Episode 1.mp4') && there('Episode 2.mp4')); i++) await wait(1000);
    await wait(1200);
    console.log(await js(`document.querySelector('#downloader').innerText`));
    console.log('left in downloads:', fs.readdirSync(downloads));
    assert.equal(fs.statSync(path.join(out, 'Episode 1.mp4')).size, 2e6);
    assert.equal(fs.statSync(path.join(out, 'Episode 2.mp4')).size, 30e6);
    await shot('downloader-running.png');
    // Checks on another tab must not stop the download; Skip must work from the window.
    await js(`api.stop()`);
    await js(`[...document.querySelectorAll('#dlList button')].filter((b) => b.textContent === 'Skip').forEach((b) => b.click())`);
    await wait(1500);
    assert.match(await js(`document.querySelector('#outDownloader').innerText`), /2 of 4 saved/);
    assert.equal(await js(`document.querySelector('#dlStop').hidden`), true);
    assert.deepEqual(errors, []);
    console.log('SMOKE OK');
    code = 0;
  } catch (e) { console.error('SMOKE FAILED', e, asked.filter((a) => a.includes('drive'))); console.log(fs.readdirSync(downloads)); } finally {
    if (chrome) { try { execFileSync('taskkill', ['/PID', String(chrome.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* already gone */ } }
    await wait(1500);
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* temp folder */ }
    app.exit(code);
  }
})();
