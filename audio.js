// audio.js: every sound in the game, synthesized live with WebAudio (no recordings, so nothing to license):
// an engine whose pitch follows speed, a boost roar, supersonic wind, hits scaled by impulse, a crowd bed that
// swells on shots, a goal horn, countdown beeps, demolition booms and pad chimes.
export class GameAudio {
  constructor() { this.ctx = null; this.volume = 0.7; this.muted = false; this.ok = false; }
  // browsers allow sound only after a click or key press: call this from one
  unlock() {
    try {
      if (!this.ctx) { const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return false; this.ctx = new AC(); this.build(); }
      if (this.ctx.state === 'suspended') this.ctx.resume();
      this.ok = true;
    } catch (e) { this.ok = false; }
    return this.ok;
  }
  build() {
    const c = this.ctx, now = c.currentTime;
    this.master = c.createGain(); this.master.gain.value = this.muted ? 0 : this.volume;
    const comp = c.createDynamicsCompressor(); comp.threshold.value = -14; comp.ratio.value = 4;
    this.master.connect(comp); comp.connect(c.destination);
    const noise = (seconds, brown) => { const b = c.createBuffer(1, c.sampleRate * seconds, c.sampleRate), d = b.getChannelData(0); let last = 0; for (let i = 0; i < d.length; i++) { const w = Math.random() * 2 - 1; if (brown) { last = (last + 0.02 * w) / 1.02; d[i] = last * 3.5; } else d[i] = w; } return b; };
    this.white = noise(2, false); this.brown = noise(4, true);
    const loop = (buf) => { const s = c.createBufferSource(); s.buffer = buf; s.loop = true; s.start(now); return s; };
    // engine: two detuned saws through a lowpass
    this.eng = { a: c.createOscillator(), b: c.createOscillator(), f: c.createBiquadFilter(), g: c.createGain() };
    this.eng.a.type = 'sawtooth'; this.eng.b.type = 'square'; this.eng.f.type = 'lowpass'; this.eng.f.Q.value = 2; this.eng.g.gain.value = 0;
    this.eng.a.connect(this.eng.f); const half = c.createGain(); half.gain.value = 0.45; this.eng.b.connect(half); half.connect(this.eng.f);
    this.eng.f.connect(this.eng.g); this.eng.g.connect(this.master); this.eng.a.start(now); this.eng.b.start(now);
    // boost: band-passed noise plus a low rumble
    this.bst = { s: loop(this.white), f: c.createBiquadFilter(), g: c.createGain(), o: c.createOscillator(), og: c.createGain() };
    this.bst.f.type = 'bandpass'; this.bst.f.frequency.value = 900; this.bst.f.Q.value = 0.9; this.bst.g.gain.value = 0;
    this.bst.s.connect(this.bst.f); this.bst.f.connect(this.bst.g); this.bst.g.connect(this.master);
    this.bst.o.type = 'triangle'; this.bst.o.frequency.value = 52; this.bst.og.gain.value = 0; this.bst.o.connect(this.bst.og); this.bst.og.connect(this.master); this.bst.o.start(now);
    // supersonic wind
    this.wind = { s: loop(this.white), f: c.createBiquadFilter(), g: c.createGain() };
    this.wind.f.type = 'highpass'; this.wind.f.frequency.value = 2600; this.wind.g.gain.value = 0; this.wind.s.connect(this.wind.f); this.wind.f.connect(this.wind.g); this.wind.g.connect(this.master);
    // crowd: brown noise, lowpassed, breathing slowly
    this.crowd = { s: loop(this.brown), f: c.createBiquadFilter(), g: c.createGain(), lfo: c.createOscillator(), lg: c.createGain() };
    this.crowd.f.type = 'lowpass'; this.crowd.f.frequency.value = 900; this.crowd.g.gain.value = 0;
    this.crowd.lfo.frequency.value = 0.13; this.crowd.lg.gain.value = 0.02; this.crowd.lfo.connect(this.crowd.lg); this.crowd.lg.connect(this.crowd.g.gain); this.crowd.lfo.start(now);
    this.crowd.s.connect(this.crowd.f); this.crowd.f.connect(this.crowd.g); this.crowd.g.connect(this.master);
    this.crowdBase = 0.07;
  }
  setVolume(v) { this.volume = v; if (this.master) this.master.gain.setTargetAtTime(this.muted ? 0 : v, this.ctx.currentTime, 0.05); }
  setMuted(m) { this.muted = m; this.setVolume(this.volume); }
  // per frame: the player's car and whether the match is running
  update(s) {
    if (!this.ctx || !this.ok) return; const t = this.ctx.currentTime, k = 0.06;
    const on = s.active ? 1 : 0, sp = Math.min(1, s.speed / 69);
    this.eng.a.frequency.setTargetAtTime(48 + 150 * sp + 18 * Math.abs(s.throttle), t, k);
    this.eng.b.frequency.setTargetAtTime((48 + 150 * sp) * 0.502, t, k);
    this.eng.f.frequency.setTargetAtTime(280 + 1700 * sp + 400 * Math.abs(s.throttle), t, k);
    this.eng.g.gain.setTargetAtTime(on * (0.05 + 0.06 * Math.abs(s.throttle) + 0.04 * sp), t, k);
    this.bst.g.gain.setTargetAtTime(on * (s.boosting ? 0.22 : 0), t, 0.04); this.bst.og.gain.setTargetAtTime(on * (s.boosting ? 0.12 : 0), t, 0.04);
    this.wind.g.gain.setTargetAtTime(on * (s.supersonic ? 0.08 : 0), t, 0.15);
    if (s.crowd !== this.crowdOn) { this.crowdOn = s.crowd; this.crowd.g.gain.setTargetAtTime(s.crowd ? this.crowdBase : 0, t, 0.6); }
  }
  env(node, peak, attack, decay, at = this.ctx.currentTime) { node.gain.setValueAtTime(0.0001, at); node.gain.exponentialRampToValueAtTime(peak, at + attack); node.gain.exponentialRampToValueAtTime(0.0001, at + attack + decay); }
  shot(buf, filterType, freq, q, peak, decay) {
    const c = this.ctx, s = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain(); s.buffer = buf; f.type = filterType; f.frequency.value = freq; f.Q.value = q;
    s.connect(f); f.connect(g); g.connect(this.master); this.env(g, peak, 0.004, decay); s.start(); s.stop(c.currentTime + decay + 0.05);
  }
  tone(type, f0, f1, peak, decay, delay = 0) {
    const c = this.ctx, o = c.createOscillator(), g = c.createGain(), at = c.currentTime + delay; o.type = type; o.frequency.setValueAtTime(f0, at); o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), at + decay);
    o.connect(g); g.connect(this.master); this.env(g, peak, 0.005, decay, at); o.start(at); o.stop(at + decay + 0.05);
  }
  hit(strength) { if (!this.ok) return; const s = Math.max(0.05, Math.min(1, strength)); this.shot(this.white, 'bandpass', 1400 + 1800 * s, 1.2, 0.12 + 0.4 * s, 0.09 + 0.1 * s); this.tone('sine', 150 + 60 * s, 45, 0.2 + 0.5 * s, 0.18); if (s > 0.5) this.swell(0.06 * s, 1.2); }
  thud(strength) { if (!this.ok) return; this.tone('sine', 90, 35, Math.min(0.4, 0.1 + strength * 0.3), 0.15); }
  boom() { if (!this.ok) return; this.shot(this.brown, 'lowpass', 500, 0.7, 0.9, 0.9); this.tone('sine', 80, 26, 0.7, 0.7); }
  chime(big) { if (!this.ok) return; this.tone('sine', big ? 880 : 1320, big ? 1320 : 1760, big ? 0.16 : 0.08, big ? 0.35 : 0.15); }
  beep(go) { if (!this.ok) return; this.tone('square', go ? 880 : 520, go ? 880 : 520, 0.09, go ? 0.45 : 0.18); }
  horn() {
    if (!this.ok) return; const c = this.ctx, at = c.currentTime;
    for (const f of [196, 247, 294]) { const o = c.createOscillator(), g = c.createGain(), lp = c.createBiquadFilter(); o.type = 'sawtooth'; o.frequency.value = f; lp.type = 'lowpass'; lp.frequency.value = 1600; o.connect(lp); lp.connect(g); g.connect(this.master); g.gain.setValueAtTime(0.0001, at); g.gain.exponentialRampToValueAtTime(0.09, at + 0.05); g.gain.setValueAtTime(0.09, at + 1.3); g.gain.exponentialRampToValueAtTime(0.0001, at + 1.8); o.start(at); o.stop(at + 1.9); }
    this.swell(0.3, 4);
  }
  swell(extra, seconds) { if (!this.ok) return; const t = this.ctx.currentTime, g = this.crowd.g.gain; g.cancelScheduledValues(t); g.setValueAtTime(g.value, t); g.linearRampToValueAtTime(this.crowdBase + extra, t + 0.25); g.linearRampToValueAtTime(this.crowdBase, t + seconds); }
}
