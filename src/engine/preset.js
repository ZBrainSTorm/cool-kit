'use strict';
// Makes Clickable's export preset from the H.264 preset that came with the editor's own
// Premiere or Media Encoder, so it always fits the version they have. Nothing of Adobe's
// is shipped with CCC, and nothing in Adobe's folders is changed.
const fs = require('node:fs');
const path = require('node:path');
const { plainError } = require('./docx-links');

const PRESET_NAME = 'Clickable 1080p30';
const BASE = ['High Quality 1080 HD.epr', 'YouTube 1080p HD.epr'];
// VBR 1 pass, 1920x1080 at 30. Kirill's minimum is a 12 Mbps target. A VBR export can land
// under its target, so this aims at 16 to stay clear of it.
const VALUES = { ADBEVideoWidth: '1920', ADBEVideoHeight: '1080', ADBEVideoFPS: '8467200000', ADBEVideoTargetBitrate: '16.', ADBEVideoMaxBitrate: '20.' };

function findBase(root = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Adobe')) {
  let apps = [];
  try { apps = fs.readdirSync(root).filter((n) => /^Adobe (Media Encoder|Premiere Pro)/.test(n)).sort().reverse(); } catch { /* no Adobe folder */ }
  for (const a of apps) {
    const dir = path.join(root, a, 'MediaIO', 'systempresets');
    let kinds = [];
    try { kinds = fs.readdirSync(dir).filter((k) => /_48323634$/i.test(k)); } catch { continue; } // 48323634 is "H264"
    for (const k of kinds) for (const b of BASE) { const f = path.join(dir, k, b); if (fs.existsSync(f)) return f; }
  }
  return null;
}

function fill(xml) {
  let out = xml;
  for (const [id, value] of Object.entries(VALUES)) {
    const at = out.indexOf(`<ParamIdentifier>${id}</ParamIdentifier>`);
    const from = out.lastIndexOf('<ExporterParam ', at); const to = out.indexOf('</ExporterParam>', at);
    if (at < 0 || from < 0 || to < 0) throw new Error(`no ${id}`);
    const block = out.slice(from, to); const next = block.replace(/<ParamValue>[^<]*<\/ParamValue>/, `<ParamValue>${value}</ParamValue>`);
    if (!/<ParamValue>/.test(block)) throw new Error(`no value for ${id}`);
    out = out.slice(0, from) + next + out.slice(to);
  }
  const set = (tag, v) => { const re = new RegExp(`<${tag}>[^<]*</${tag}>`); if (!re.test(out)) throw new Error(`no ${tag}`); out = out.replace(re, `<${tag}>${v}</${tag}>`); };
  set('PresetName', PRESET_NAME);
  set('PresetComments', 'Clickable: 1920x1080, 30 fps, VBR 1 pass, 16 Mbps target');
  set('PresetID', '6f0c2b5e-3a7d-4d0e-9a41-c11c4ab1e030');
  set('FolderDisplayPath', '');
  return out;
}

function makePreset(root) {
  const base = findBase(root);
  if (!base) throw plainError('CCC could not find Premiere or Media Encoder on this computer.');
  try { return fill(fs.readFileSync(base, 'utf8')); } catch { throw plainError('CCC does not know how this version of Premiere writes its presets.'); }
}

module.exports = { makePreset, findBase, fill, PRESET_NAME };
