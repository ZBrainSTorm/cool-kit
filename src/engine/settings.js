'use strict';
// Every threshold in one place, so they can be tuned without hunting through code.
module.exports = {
  presubmit: {
    width: 1920,
    height: 1080,
    fps: 30,              // null = don't check the frame rate
    blackSeconds: 0.5,    // black frames shorter than this are ignored
    freezeSeconds: 5,     // a held frame shorter than this is ignored
    silenceSeconds: 2,    // silence shorter than this is ignored
    silenceDb: -50,
    oneSidedDb: 20,       // left and right this far apart = one side is missing
  },
  loudness: {
    target: -14,          // YouTube's level, in LUFS
    tooLoud: -13,
    tooQuiet: -16,
    peakWarn: -1,         // true peak, dBTP
    peakFail: 0,
    spotAbove: 6,         // a spot this much louder than the whole video is a spike
  },
  balance: {
    voiceActive: -40,     // the voice counts as talking above this (last 0.4 s)
    minGap: 10,           // music closer to the voice than this gets flagged
    targetGap: 14,        // the fix aims to put music this far under the voice
    clipSpike: 3,         // a clip this much louder than the voice's usual level gets flagged
    minSeconds: 2,        // shorter problems are ignored
    joinSeconds: 2,       // problems this close together are reported as one
  },
};
