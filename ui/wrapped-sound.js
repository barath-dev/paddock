'use strict';

// The film's sound, made live with Web Audio: nothing is downloaded. A 108 bpm track in D
// that builds with the story (pad and riser for the title, then the groove, then the finale),
// and effects timed to the picture. Music and effects go through their own buses, a little
// shared reverb, a glue compressor and a limiter, so nothing clips.
window.Sound = (() => {
  const BPM = 108;
  const BEAT = 60 / BPM;
  const BAR = BEAT * 4;
  // Dmaj9, Bm9, Gmaj7(#11), A6/9: one chord a bar.
  const CHORDS = [
    [50, 57, 62, 66, 69, 76], [47, 54, 59, 62, 66, 73], [43, 50, 55, 59, 62, 73], [45, 52, 57, 61, 66, 71],
  ];
  const hz = (midi) => 440 * 2 ** ((midi - 69) / 12);
  let ctx = null;
  let out, music, sfx, send, duck, noise;
  let muted = false;
  let level = 0;         // 0 title, 1 light groove, 2 full groove, 3 finale, -1 silent
  let nextBeat = 0;
  let beatIndex = 0;
  let timer = 0;
  let lastTick = 0;
  let lastPop = 0;

  function start() {
    if (ctx) return ctx.resume();
    ctx = new AudioContext({ latencyHint: 'playback' });
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -3; limiter.knee.value = 0; limiter.ratio.value = 20; limiter.attack.value = 0.002; limiter.release.value = 0.12;
    const glue = ctx.createDynamicsCompressor();
    glue.threshold.value = -18; glue.knee.value = 8; glue.ratio.value = 3; glue.attack.value = 0.01; glue.release.value = 0.25;
    out = ctx.createGain();
    out.gain.value = 0;
    out.gain.setTargetAtTime(muted ? 0 : 0.85, ctx.currentTime, 0.4);
    glue.connect(limiter).connect(out).connect(ctx.destination);
    // Music sits under the effects: it dips a little when one plays.
    duck = ctx.createGain();
    duck.gain.value = 1;
    music = ctx.createGain();
    music.gain.value = 0.5;
    music.connect(duck).connect(glue);
    sfx = ctx.createGain();
    sfx.gain.value = 0.75;
    sfx.connect(glue);
    // One reverb, fed by both.
    const verb = ctx.createConvolver();
    verb.buffer = impulse(2.8, 2.4);
    send = ctx.createGain();
    send.gain.value = 1;
    const wet = ctx.createGain();
    wet.gain.value = 0.18;
    send.connect(verb).connect(wet).connect(glue);
    noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const data = noise.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    nextBeat = ctx.currentTime + 0.1;
    beatIndex = 0;
    timer = setInterval(schedule, 25);
    return Promise.resolve();
  }

  function impulse(seconds, decay) {
    const len = Math.floor(ctx.sampleRate * seconds);
    const buf = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len) ** decay;
    }
    return buf;
  }

  const env = (param, t, peak, attack, release, floor = 0.0001) => {
    param.cancelScheduledValues(t);
    param.setValueAtTime(floor, t);
    param.linearRampToValueAtTime(peak, t + attack);
    param.exponentialRampToValueAtTime(floor, t + attack + release);
  };
  const noiseSource = (t, dur) => {
    const src = ctx.createBufferSource();
    src.buffer = noise;
    src.loop = true;
    src.start(t, Math.random());
    src.stop(t + dur);
    return src;
  };
  const toBus = (node, bus, verb = 0) => {
    node.connect(bus);
    if (verb) { const g = ctx.createGain(); g.gain.value = verb; node.connect(g).connect(send); }
  };

  // ------------------------------------------------------------- instruments

  function kick(t, vol = 1) {
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.frequency.setValueAtTime(160, t);
    o.frequency.exponentialRampToValueAtTime(42, t + 0.14);
    env(g.gain, t, 0.9 * vol, 0.002, 0.38);
    o.connect(g);
    toBus(g, music);
    o.start(t); o.stop(t + 0.45);
  }
  function hat(t, open = false, vol = 1) {
    const src = noiseSource(t, open ? 0.3 : 0.06);
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass'; hp.frequency.value = 7500;
    const g = ctx.createGain();
    env(g.gain, t, 0.12 * vol, 0.001, open ? 0.26 : 0.045);
    const pan = ctx.createStereoPanner();
    pan.pan.value = 0.25;
    src.connect(hp).connect(g).connect(pan);
    toBus(pan, music);
  }
  function clap(t, vol = 1) {
    for (let k = 0; k < 3; k++) {
      const at = t + k * 0.011;
      const src = noiseSource(at, 0.25);
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass'; bp.frequency.value = 1600; bp.Q.value = 1.2;
      const g = ctx.createGain();
      env(g.gain, at, (k === 2 ? 0.32 : 0.18) * vol, 0.001, k === 2 ? 0.2 : 0.02);
      src.connect(bp).connect(g);
      toBus(g, music, 0.35);
    }
  }
  function bass(t, midi, dur, vol = 1) {
    const o = ctx.createOscillator();
    const sub = ctx.createOscillator();
    o.type = 'sawtooth'; sub.type = 'sine';
    o.frequency.value = hz(midi); sub.frequency.value = hz(midi);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass'; lp.Q.value = 6;
    lp.frequency.setValueAtTime(900, t);
    lp.frequency.exponentialRampToValueAtTime(180, t + dur);
    const g = ctx.createGain();
    env(g.gain, t, 0.22 * vol, 0.006, dur);
    o.connect(lp); sub.connect(lp); lp.connect(g);
    toBus(g, music);
    o.start(t); sub.start(t); o.stop(t + dur + 0.05); sub.stop(t + dur + 0.05);
  }
  function pad(t, chord, dur, vol = 1, bright = 1400) {
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.05 * vol, t + Math.min(0.9, dur * 0.4));
    g.gain.setValueAtTime(0.05 * vol, t + dur * 0.75);
    g.gain.linearRampToValueAtTime(0.0001, t + dur + 0.6);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass'; lp.frequency.value = bright; lp.Q.value = 0.7;
    lp.connect(g);
    toBus(g, music, 0.6);
    for (const note of chord.slice(1, 5)) {
      for (const detune of [-8, 8]) {
        const o = ctx.createOscillator();
        o.type = 'sawtooth';
        o.frequency.value = hz(note);
        o.detune.value = detune;
        const pan = ctx.createStereoPanner();
        pan.pan.value = detune / 16;
        o.connect(pan).connect(lp);
        o.start(t); o.stop(t + dur + 0.7);
      }
    }
  }
  function pluck(t, midi, vol = 1) {
    const o = ctx.createOscillator();
    o.type = 'triangle';
    o.frequency.value = hz(midi);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(4200, t);
    lp.frequency.exponentialRampToValueAtTime(500, t + 0.25);
    const g = ctx.createGain();
    env(g.gain, t, 0.09 * vol, 0.003, 0.28);
    const pan = ctx.createStereoPanner();
    pan.pan.value = (midi % 5) / 5 - 0.4;
    o.connect(lp).connect(g).connect(pan);
    toBus(pan, music, 0.5);
    o.start(t); o.stop(t + 0.35);
  }
  function bell(t, midi, vol = 1) {
    // Two partials a little out of tune with each other: a soft glassy bell.
    for (const [ratio, amp] of [[1, 1], [2.76, 0.35], [5.4, 0.12]]) {
      const o = ctx.createOscillator();
      o.frequency.value = hz(midi) * ratio;
      const g = ctx.createGain();
      env(g.gain, t, 0.07 * vol * amp, 0.004, 1.6 / ratio);
      o.connect(g);
      toBus(g, sfx, 0.7);
      o.start(t); o.stop(t + 1.8);
    }
  }

  // ------------------------------------------------------------------ effects

  function dip(t, amount = 0.6, hold = 0.25) {
    duck.gain.cancelScheduledValues(t);
    duck.gain.setTargetAtTime(amount, t, 0.02);
    duck.gain.setTargetAtTime(1, t + hold, 0.25);
  }
  function whoosh(dir = 1) {
    if (!ctx) return;
    const t = ctx.currentTime;
    const src = noiseSource(t, 0.7);
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass'; bp.Q.value = 1.4;
    bp.frequency.setValueAtTime(500, t);
    bp.frequency.exponentialRampToValueAtTime(4200, t + 0.28);
    bp.frequency.exponentialRampToValueAtTime(900, t + 0.6);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.32, t + 0.22);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.62);
    const pan = ctx.createStereoPanner();
    pan.pan.setValueAtTime(-0.8 * dir, t);
    pan.pan.linearRampToValueAtTime(0.8 * dir, t + 0.6);
    src.connect(bp).connect(g).connect(pan);
    toBus(pan, sfx, 0.4);
    dip(t, 0.7, 0.3);
  }
  function impact(vol = 1) {
    if (!ctx) return;
    const t = ctx.currentTime;
    const o = ctx.createOscillator();
    o.frequency.setValueAtTime(110, t);
    o.frequency.exponentialRampToValueAtTime(38, t + 0.4);
    const g = ctx.createGain();
    env(g.gain, t, 0.55 * vol, 0.003, 0.6);
    o.connect(g);
    toBus(g, sfx, 0.3);
    o.start(t); o.stop(t + 0.7);
    const src = noiseSource(t, 0.3);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass'; lp.frequency.value = 1800;
    const ng = ctx.createGain();
    env(ng.gain, t, 0.22 * vol, 0.001, 0.2);
    src.connect(lp).connect(ng);
    toBus(ng, sfx, 0.5);
    dip(t, 0.45, 0.35);
  }
  function riser(dur) {
    if (!ctx) return;
    const t = ctx.currentTime;
    const src = noiseSource(t, dur + 0.1);
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass'; bp.Q.value = 2;
    bp.frequency.setValueAtTime(300, t);
    bp.frequency.exponentialRampToValueAtTime(7000, t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.28, t + dur);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur + 0.08);
    src.connect(bp).connect(g);
    toBus(g, sfx, 0.5);
    const o = ctx.createOscillator();
    o.type = 'sawtooth';
    o.frequency.setValueAtTime(hz(50), t);
    o.frequency.exponentialRampToValueAtTime(hz(74), t + dur);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(400, t);
    lp.frequency.exponentialRampToValueAtTime(5000, t + dur);
    const og = ctx.createGain();
    og.gain.setValueAtTime(0.0001, t);
    og.gain.exponentialRampToValueAtTime(0.06, t + dur);
    og.gain.exponentialRampToValueAtTime(0.0001, t + dur + 0.05);
    o.connect(lp).connect(og);
    toBus(og, sfx, 0.4);
    o.start(t); o.stop(t + dur + 0.1);
  }
  // A counter going up: soft ticks, rising, never more than one every 55 ms.
  function tick(progress) {
    if (!ctx) return;
    const t = ctx.currentTime;
    if (t - lastTick < 0.055) return;
    lastTick = t;
    const o = ctx.createOscillator();
    o.frequency.value = 1300 + progress * 900;
    const g = ctx.createGain();
    env(g.gain, t, 0.035, 0.001, 0.03);
    o.connect(g);
    toBus(g, sfx);
    o.start(t); o.stop(t + 0.05);
  }
  function pop(index) {
    if (!ctx) return;
    const t = ctx.currentTime;
    if (t - lastPop < 0.03) return;
    lastPop = t;
    const chord = CHORDS[0];
    pluck(t, chord[index % chord.length] + 12, 0.5);
  }
  function shimmer() {
    if (!ctx) return;
    const t = ctx.currentTime;
    [74, 78, 81, 85, 86, 90].forEach((m, i) => bell(t + i * 0.07, m, 0.8));
  }
  function chime() {
    if (!ctx) return;
    const t = ctx.currentTime;
    for (const m of [62, 69, 74, 78]) bell(t, m, 1);
  }

  // ----------------------------------------------------------------- the track

  function schedule() {
    if (!ctx || ctx.state !== 'running') return;
    while (nextBeat < ctx.currentTime + 0.12) {
      play(beatIndex, nextBeat);
      beatIndex++;
      nextBeat += BEAT;
    }
  }
  function play(b, t) {
    if (level < 0) return;
    const beat = b % 4;
    const bar = Math.floor(b / 4);
    const chord = CHORDS[bar % CHORDS.length];
    if (beat === 0) pad(t, chord, BAR, level === 0 ? 0.8 : 1, level === 0 ? 700 : level >= 3 ? 2600 : 1500);
    if (level === 0) return;
    // The groove.
    kick(t, 0.95);
    if (level >= 2 || beat % 2 === 0) hat(t + BEAT / 2, beat === 3 && bar % 2 === 1, 0.9);
    if (level >= 2) { hat(t, false, 0.5); hat(t + BEAT * 0.25, false, 0.35); hat(t + BEAT * 0.75, false, 0.35); }
    if (beat === 1 || beat === 3) clap(t, level >= 2 ? 1 : 0.7);
    if (beat === 0) bass(t, chord[0] - 12, BEAT * 1.4);
    if (beat === 2) bass(t + BEAT * 0.5, chord[0] - 12, BEAT * 0.4, 0.8);
    if (level >= 2) {
      const notes = chord.slice(2);
      for (let k = 0; k < 4; k++) pluck(t + (k * BEAT) / 4, notes[(b * 4 + k) % notes.length] + (level >= 3 ? 12 : 0), 0.8);
    }
    if (level >= 3 && beat === 0) bell(t, chord[3] + 12, 0.6);
  }

  // The film tells it which slide is on, and what happens in it.
  function slide(index, total) {
    if (!ctx) return;
    const next = index === 0 ? 0 : index === total - 1 ? 3 : index >= 3 ? 2 : 1;
    if (next !== level) level = next;
    if (index > 0) whoosh(1);
  }
  function stop() { level = -1; }
  function pause(on) { if (ctx) (on ? ctx.suspend() : ctx.resume()); }
  function setMuted(on) {
    muted = on;
    if (ctx) out.gain.setTargetAtTime(on ? 0 : 0.85, ctx.currentTime, 0.08);
  }
  function fadeOut(seconds = 2.5) {
    if (!ctx) return;
    out.gain.setTargetAtTime(0, ctx.currentTime, seconds / 4);
    setTimeout(() => { level = -1; }, seconds * 1000);
  }
  function fadeIn() { if (ctx && !muted) out.gain.setTargetAtTime(0.85, ctx.currentTime, 0.3); }

  return { start, slide, stop, pause, setMuted, fadeOut, fadeIn, whoosh, impact, riser, tick, pop, shimmer, chime, get on() { return Boolean(ctx); }, get muted() { return muted; } };
})();
