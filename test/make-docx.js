'use strict';
// Builds a small made-up .docx for the tests.
const fs = require('node:fs');
const zlib = require('node:zlib');

function zip(parts) {
  const files = []; const list = []; let at = 0;
  for (const [name, text] of Object.entries(parts)) {
    const n = Buffer.from(name); const raw = Buffer.from(text); const data = zlib.deflateRawSync(raw);
    const common = Buffer.alloc(22); // method, time, date, crc, sizes, name length, extra length
    common.writeUInt16LE(8, 0); common.writeUInt32LE(zlib.crc32(raw), 6);
    common.writeUInt32LE(data.length, 10); common.writeUInt32LE(raw.length, 14); common.writeUInt16LE(n.length, 18);
    const head = Buffer.from([0x50, 0x4b, 3, 4, 20, 0, 0, 0]);
    const tail = Buffer.alloc(14); tail.writeUInt32LE(at, 10);
    files.push(head, common, n, data);
    list.push(Buffer.from([0x50, 0x4b, 1, 2, 20, 0, 20, 0, 0, 0]), common, tail, n);
    at += head.length + common.length + n.length + data.length;
  }
  const dir = Buffer.concat(list); const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(parts).length, 8); end.writeUInt16LE(Object.keys(parts).length, 10);
  end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...files, dir, end]);
}

const xml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const run = (t) => `<w:r><w:t xml:space="preserve">${xml(t)}</w:t></w:r>`;
const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';

// paragraphs: raw strings of runs. links: { rId: url }
function docx(file, paragraphs, links = {}) {
  const rels = Object.entries(links).map(([id, url]) => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${xml(url)}" TargetMode="External"/>`).join('');
  fs.writeFileSync(file, zip({
    'word/document.xml': `<?xml version="1.0"?><w:document ${NS}><w:body>${paragraphs.map((p) => `<w:p>${p}</w:p>`).join('')}</w:body></w:document>`,
    'word/_rels/document.xml.rels': `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels}</Relationships>`,
  }));
  return file;
}
const link = (id, text) => `<w:hyperlink r:id="${id}">${run(text)}</w:hyperlink>`;

module.exports = { docx, run, link, zip };
