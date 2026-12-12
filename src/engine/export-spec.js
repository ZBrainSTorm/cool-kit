'use strict';
// CLICKABLE'S EXPORT SPEC. Every value here is one Kirill can change.
//
// null means nobody has given the value yet. CCC then shows what the file has and does
// not judge it. Fill a value in only when Kirill has said what it is.
//
// From Kirill, 12 Dec 2026: 1920x1080, 30 frames a second, and at least 20 Mbps CBR or
// 12 Mbps VBR 1 pass, the same for every kind of video. A finished file doesn't reliably
// say which of the two was used, so anything from 12 Mbps up passes.
// From the render check he approved the same day: 29.97 counts as 30.
const BASE = {
  videoCodec: null,       // not given yet, for example 'h264'
  minVideoMbps: 12,
  justUnder: 0.9,         // a 12 Mbps VBR export can land a little under its target: down to this share is LOOK, below it is FIX
  maxVideoMbps: null,     // not given
  audioCodec: null,       // not given yet, for example 'aac'
  minAudioKbps: null,     // not given yet
  sampleRate: null,       // not given yet, for example 48000
  lengthGap: 0.5,         // seconds the sound and picture may differ in length
};

module.exports = {
  jar: { ...BASE, name: 'a Jar video', match: /jar[\s_-]*(toon|anime|games?|manga)|super[\s_-]*jar/i },
  cartoon: { ...BASE, name: 'a cartoon video', match: /scribbl|\bnvas\b|no[\s_-]*villains|tv[\s_-]*guy/i },
  bodycam: { ...BASE, name: 'an Ex Cop or Redtree video', match: /\be?x[\s_-]*cop|red[\s_-]*tree|\brtc\b/i },
};
