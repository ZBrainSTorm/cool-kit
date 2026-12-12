'use strict';
// Turns a search line into the numbers the text model reads (a byte-pair tokenizer,
// read from the model's own tokenizer.json).
const fs = require('node:fs');

class Tokenizer {
  constructor(file) {
    const t = JSON.parse(fs.readFileSync(file, 'utf8'));
    this.vocab = new Map(Object.entries(t.model.vocab));
    this.ranks = new Map(t.model.merges.map((m, i) => [Array.isArray(m) ? `${m[0]} ${m[1]}` : m, i]));
    this.unknown = this.vocab.get(t.model.unk_token);
    const id = (name) => t.added_tokens.find((x) => x.content === name).id;
    this.end = id('<eos>'); this.pad = id('<pad>');
  }

  // Always 64 numbers: the line, an end mark, then padding.
  encode(text, length = 64) {
    let parts = [...text.replace(/ /g, '\u2581')];
    for (;;) {
      let best = Infinity; let at = -1;
      for (let i = 0; i + 1 < parts.length; i++) {
        const r = this.ranks.get(`${parts[i]} ${parts[i + 1]}`);
        if (r !== undefined && r < best) { best = r; at = i; }
      }
      if (at < 0) break;
      parts = [...parts.slice(0, at), parts[at] + parts[at + 1], ...parts.slice(at + 2)];
    }
    const ids = parts.flatMap((p) => {
      if (this.vocab.has(p)) return [this.vocab.get(p)];
      return [...Buffer.from(p)].map((b) => this.vocab.get(`<0x${b.toString(16).toUpperCase().padStart(2, '0')}>`) ?? this.unknown);
    }).slice(0, length - 1);
    ids.push(this.end);
    while (ids.length < length) ids.push(this.pad);
    return ids;
  }
}

module.exports = { Tokenizer };
