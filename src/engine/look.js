'use strict';
// The search model: SigLIP 2, the same one Grokbot's cartoon index was made with. It turns
// a picture or a line of text into a list of numbers, and things that mean the same land
// close together. It runs on this computer. Nothing is sent anywhere.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Tokenizer } = require('./tokenizer');

const MODEL = 'siglip2-so400m-patch14-384';
const SIDE = 384; const DIM = 1152;
const FILES = ['text_model_quantized.onnx', 'vision_model_q4.onnx', 'tokenizer.json'];

const hasModel = (dir) => Boolean(dir) && FILES.every((f) => fs.existsSync(path.join(dir, f)));

function unit(v) { let s = 0; for (const x of v) s += x * x; s = Math.sqrt(s) || 1; return Float32Array.from(v, (x) => x / s); }

class Looker {
  constructor(dir) { this.dir = dir; }

  session(file) {
    const ort = require('onnxruntime-node');
    // Half the processor, so the editor can keep working.
    return ort.InferenceSession.create(path.join(this.dir, file), { intraOpNumThreads: Math.max(1, Math.floor(os.cpus().length / 2)) });
  }

  async text(line) {
    const ort = require('onnxruntime-node');
    this.words ||= new Tokenizer(path.join(this.dir, 'tokenizer.json'));
    this.reader ||= this.session('text_model_quantized.onnx');
    const ids = this.words.encode(line.toLowerCase().trim());
    const r = await (await this.reader).run({ input_ids: new ort.Tensor('int64', BigInt64Array.from(ids, BigInt), [1, ids.length]) });
    return unit(r.pooler_output.data);
  }

  // rgb: one 384 x 384 picture, three bytes a dot.
  async picture(rgb) {
    const ort = require('onnxruntime-node');
    this.eyes ||= this.session('vision_model_q4.onnx');
    const n = SIDE * SIDE; const x = new Float32Array(3 * n);
    for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) x[c * n + i] = rgb[i * 3 + c] / 127.5 - 1;
    const r = await (await this.eyes).run({ pixel_values: new ort.Tensor('float32', x, [1, 3, SIDE, SIDE]) });
    return unit(r.pooler_output.data);
  }
}

module.exports = { Looker, hasModel, unit, MODEL, SIDE, DIM, FILES };
