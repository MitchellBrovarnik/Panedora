/**
 * Panedora - Audio Visualizer
 * Uses Web Audio API to create a live, reactive canvas background
 */

class AudioVisualizer {
  constructor() {
    this.audioContext = null;
    this.analyser = null;
    this.source = null;
    this.canvas = null;
    this.ctx = null;
    this.gainNode = null;
    this.normalizationGain = null;
    this.eqFrequencies = [60, 250, 1000, 4000, 12000];
    this.eqQ = .85;
    this.eqEnabled = false;
    this.eqNodes = null;
    this.eqGuard = null;
    this.eqGuardReady = null;
    this.eqGuardFailed = false;
    this.normalizationEnabled = false;
    this.normalizationTrack = null;
    this.normalizationEpoch = 0;
    this.normalizationMeter = null;
    this.normalizationModule = null;
    this.normalizationError = null;
    this.normalizationEstimateReady = false;
    this.normalizationSeekPending = false;
    this.isVisualizing = false;
    this.animationId = null;
    this.previousWaveHeights = null; // Used for ultra-smooth lerping on the wave visualizer

    // Use 128 bins for a clean, chunky visualizer
    this.fftSize = 256;

    // Bass tame (bars style): dB removed from the lowest bins, tapering
    // smoothly to 0 between the start and end frequencies below.
    // Raise bassAttenDb if the left bars still pin; lower it if they look timid.
    this.bassAttenDb = 14;
    this.bassTaperStartHz = 150;
    this.bassTaperEndHz = 700;
    this.floatArray = null;

    this.draw = this.draw.bind(this);
  }

  /**
   * Initializes the Web Audio API context.
   * Must be called AFTER the user has interacted with the page to bypass autoplay policies,
   * and MUST only be called once per `<audio>` element.
   */
  init(audioElement) {
    if (this.audioContext) return; // Already initialized

    try {
      this.audioContext = new (window.AudioContext || window.webkitAudioContext)();
      this.analyser = this.audioContext.createAnalyser();
      this.analyser.fftSize = this.fftSize;
      this.analyser.smoothingTimeConstant = 0.88; // Increased smoothing for less jumpiness

      // Important: Handle cross-origin audio data
      audioElement.crossOrigin = "anonymous";

      this.source = this.audioContext.createMediaElementSource(audioElement);
      this.gainNode = this.audioContext.createGain();
      this.normalizationGain = this.audioContext.createGain();

      // Set the gain to whatever volume the element is currently at
      this.gainNode.gain.value = audioElement.volume;

      // The meter sees original PCM, never the volume slider or normalized signal.
      // The optional gain stage remains at unity when normalization is disabled.
      this.source.connect(this.analyser);
      this.analyser.connect(this.normalizationGain);
      this.normalizationGain.connect(this.gainNode);
      this.gainNode.connect(this.audioContext.destination);
      if (this.eqEnabled) this.setEqualizer(true, this.eqBands, true);

      // Force internal element to max volume so the analyser gets the full signal range
      audioElement.volume = 1.0;
      if (this.normalizationEnabled) void this.startNormalizationMeter();

      console.log("[Visualizer] AudioContext initialized and connected.");
    } catch (error) {
      console.error("[Visualizer] Failed to initialize AudioContext:", error);
    }
  }

  // Switch the source only. The analyser, EQ, normalization and volume graph
  // stay connected, and a prefetched element is never routed before handoff.
  adoptAudio(element) {
    if (!this.audioContext || !this.source || !this.analyser) return false;
    let next;
    try {
      next = this.audioContext.createMediaElementSource(element);
      next.connect(this.analyser);
      if (this.normalizationMeter) next.connect(this.normalizationMeter);
      this.source.disconnect();
      this.source = next;
      return true;
    } catch {
      next?.disconnect();
      return false;
    }
  }

  // Match average power for an equal-energy-per-octave (pink noise) reference.
  // Estimate the complete curve, including overlap, once per edit. Using the
  // loudest frequency for every sample made Bass Boost drop the mix by 7 dB.
  equalizerTrim(bands) {
    if (!bands.some(gain => gain > 0)) return 1;
    const rate = this.audioContext.sampleRate;
    const coefficients = bands.map((gain, index) => {
      const omega = 2 * Math.PI * this.eqFrequencies[index] / rate;
      const alpha = Math.sin(omega) / (2 * this.eqQ);
      const a = 10 ** (gain / 40);
      return [Math.cos(omega), (alpha * a) ** 2, (alpha / a) ** 2];
    });
    let peak = 1, total = 0, count = 0;
    for (let i = 0; i <= 360; i++) {
      const frequency = 16 * (rate / 32) ** (i / 360);
      const w = 2 * Math.PI * frequency / rate;
      const x = Math.cos(w), y = Math.sin(w) ** 2;
      let power = 1;
      for (const [center, numerator, denominator] of coefficients) {
        const d = (x - center) ** 2;
        power *= (d + numerator * y) / (d + denominator * y);
      }
      peak = Math.max(peak, power);
      if (frequency >= 30 && frequency <= 16000) {
        total += power;
        count++;
      }
    }
    // If the optional output guard failed, fall back to conservative headroom.
    if (!this.eqGuard) return 10 ** (-1 / 20) / Math.sqrt(peak);
    return 1 / Math.sqrt(Math.max(1, total / count));
  }

  async prepareEqGuard() {
    const ctx = this.audioContext;
    try {
      await ctx.audioWorklet.addModule(new URL('eq-peak-worklet.js', document.baseURI));
      const guard = new AudioWorkletNode(ctx, 'panedora-eq-peak-guard', {
        channelCount: 2, channelCountMode: 'clamped-max'
      });
      guard.onprocessorerror = () => {
        if (guard !== this.eqGuard) return;
        this.eqGuardFailed = true;
        this.eqGuard = null;
        this.setEqualizer(this.eqEnabled, this.eqBands, true);
        this.gainNode.disconnect(guard);
        guard.disconnect();
        this.gainNode.connect(ctx.destination);
        console.warn('[Audio] EQ peak guard stopped, using fixed headroom.');
      };
      guard.connect(ctx.destination);
      this.gainNode.connect(guard);
      this.gainNode.disconnect(ctx.destination);
      this.eqGuard = guard;
    } catch (error) {
      this.eqGuardFailed = true;
      console.warn('[Audio] EQ peak guard unavailable, using fixed headroom.', error);
    }
    // The user may have moved another slider or switched EQ off while loading.
    this.setEqualizer(this.eqEnabled, this.eqBands);
  }

  setEqualizer(enabled, gains, initial = false) {
    if (!Array.isArray(gains) || gains.length !== 5 ||
        !gains.every(g => Number.isFinite(g) && Math.abs(g) <= 9)) return false;
    this.eqEnabled = enabled === true;
    this.eqBands = gains.slice();
    if (!this.audioContext || (!this.eqEnabled && !this.eqNodes)) return true;
    const ctx = this.audioContext;
    const boosting = this.eqEnabled && gains.some(gain => gain > 0);
    if (boosting && !this.eqGuard && !this.eqGuardFailed) {
      this.eqGuardReady ||= this.prepareEqGuard();
      return true;
    }
    try {
      if (!this.eqNodes) {
        const trim = ctx.createGain();
        const filters = this.eqFrequencies.map(frequency => {
          const filter = ctx.createBiquadFilter();
          filter.type = 'peaking';
          filter.frequency.value = frequency;
          filter.Q.value = this.eqQ;
          filter.gain.value = 0;
          return filter;
        });
        let previous = trim;
        for (const filter of filters) {
          previous.connect(filter);
          previous = filter;
        }
        previous.connect(this.gainNode);
        this.normalizationGain.disconnect(this.gainNode);
        try { this.normalizationGain.connect(trim); }
        catch (error) { this.normalizationGain.connect(this.gainNode); throw error; }
        this.eqNodes = { trim, filters };
      }
      const { trim, filters } = this.eqNodes;
      const values = this.eqEnabled ? this.eqBands : [0,0,0,0,0];
      const target = this.equalizerTrim(values);
      const now = ctx.currentTime;
      const active = this.eqGuard?.parameters.get('active');
      if (active) {
        active.cancelScheduledValues(now);
        // Leave the guard engaged until boosted filters have faded to flat.
        active.setValueAtTime(boosting ? 1 : 0, boosting ? now : now + 0.15);
      }
      const set = (param, value) => {
        param.cancelScheduledValues(now);
        if (initial) param.setValueAtTime(value, now);
        else param.setTargetAtTime(value, now, 0.025);
      };
      // Move trim and bands together so changing presets doesn't duck then rebound.
      set(trim.gain, target);
      filters.forEach((filter,i) => set(filter.gain, values[i]));
      return true;
    } catch (error) {
      if (this.eqNodes) {
        this.normalizationGain.disconnect(this.eqNodes.trim);
        this.normalizationGain.connect(this.gainNode);
        this.eqNodes = null;
      }
      this.eqEnabled = false;
      console.warn('[Audio] Equalizer unavailable', error);
      window.dispatchEvent(new Event('panedora-eq-error'));
      return false;
    }
  }

  // Optional meter is a silent sidechain, never in the audible signal path.
  // A failed module load cannot interrupt playback.
  async startNormalizationMeter() {
    const context = this.audioContext;
    if (!this.normalizationEnabled || !this.source || !this.normalizationGain || this.normalizationMeter) return;
    try {
      if (!context.audioWorklet || typeof AudioWorkletNode !== 'function') throw new Error('AudioWorklet unavailable');
      this.normalizationModule ||= context.audioWorklet.addModule(new URL('loudness-worklet.js', document.baseURI));
      await this.normalizationModule;
      if (!this.normalizationEnabled || this.normalizationMeter) return;
      const node = new AudioWorkletNode(context, 'panedora-loudness-meter', {
        numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1],
        channelCount: 2, channelCountMode: 'explicit', channelInterpretation: 'speakers'
      });
      this.normalizationMeter = node;
      node.port.onmessage = ({ data }) => {
        if (node !== this.normalizationMeter || !this.normalizationEnabled ||
            data?.epoch !== this.normalizationEpoch || this.normalizationTrack === null ||
            !Number.isFinite(data.gain) || data.gain < 0.125 || data.gain > 1) return;
        const provisional = data.provisional === true;
        if (!provisional) this.normalizationEstimateReady = true;
        this.normalizationGain.gain.setTargetAtTime(data.gain, context.currentTime, provisional ? 0.15 : 0.6);
      };
      node.onprocessorerror = () => {
        if (this.normalizationMeter === node) this.failNormalization(new Error('Loudness meter failed'));
      };
      node.port.postMessage({ type: 'reset', epoch: this.normalizationTrack === null ? null : this.normalizationEpoch });
      this.source.connect(node);
      node.connect(context.destination); // Worklet output is always zero.
      this.normalizationError = null;
      window.dispatchEvent(new Event('panedora-normalization-status'));
    } catch (error) {
      this.normalizationModule = null;
      if (this.normalizationEnabled) this.failNormalization(error);
    }
  }

  stopNormalizationMeter() {
    const node = this.normalizationMeter;
    this.normalizationMeter = null;
    this.normalizationEstimateReady = false;
    this.normalizationSeekPending = false;
    if (!node) return;
    node.port.onmessage = null;
    node.onprocessorerror = null;
    try { this.source.disconnect(node); } catch { /* Already disconnected */ }
    try { node.disconnect(); } catch { /* Already disconnected */ }
    node.port.close();
  }

  resetNormalizationGain(immediate) {
    if (!this.normalizationGain) return;
    const param = this.normalizationGain.gain;
    const now = this.audioContext.currentTime;
    param.cancelScheduledValues(now);
    if (immediate) param.setValueAtTime(1, now);
    else param.setTargetAtTime(1, now, 0.25);
  }

  failNormalization(error) {
    this.stopNormalizationMeter();
    this.resetNormalizationGain(false);
    this.normalizationError = 'Volume normalization is unavailable; original audio is playing.';
    console.warn('[Audio] Normalization unavailable:', error);
    window.dispatchEvent(new Event('panedora-normalization-status'));
  }

  setNormalizationEnabled(enabled) {
    if (this.normalizationEnabled === enabled) return;
    this.normalizationEnabled = enabled;
    this.normalizationEpoch++;
    this.normalizationError = null;
    if (enabled) void this.startNormalizationMeter();
    else {
      this.stopNormalizationMeter();
      this.resetNormalizationGain(false);
    }
  }

  setNormalizationTrack(token) {
    if (token === this.normalizationTrack) return; // Recovery of the same track preserves gain.
    this.normalizationTrack = token ?? null;
    this.normalizationEpoch++;
    this.normalizationEstimateReady = false;
    this.normalizationSeekPending = false;
    this.resetNormalizationGain(true);
    this.normalizationMeter?.port.postMessage({
      type: 'reset', epoch: this.normalizationTrack === null ? null : this.normalizationEpoch
    });
  }

  beginNormalizationSeek() {
    if (!this.normalizationMeter || this.normalizationTrack === null ||
        this.normalizationEstimateReady || this.normalizationSeekPending) return;
    this.normalizationSeekPending = true;
    this.normalizationEpoch++;
    this.normalizationMeter.port.postMessage({ type: 'reset', epoch: null });
    this.normalizationGain.gain.setTargetAtTime(10 ** (-6 / 20), this.audioContext.currentTime, 0.02);
  }

  finishNormalizationSeek() {
    if (!this.normalizationSeekPending) return;
    this.normalizationSeekPending = false;
    this.normalizationMeter.port.postMessage({ type: 'reset', epoch: this.normalizationEpoch, afterSeek: true });
  }

  start(canvasElement, style = 'bars') {
    if (!this.audioContext) {
      console.warn("[Visualizer] Cannot start, AudioContext not initialized yet.");
      return;
    }

    // Release the previous frame and resize listener before restarting.
    this.stop();

    this.canvas = canvasElement;
    this.ctx = this.canvas.getContext('2d');
    this.setStyle(style);
    this.isVisualizing = true;

    // Handle resizing
    this.resize();
    this._resizeHandler = () => this.resize();
    window.addEventListener('resize', this._resizeHandler);

    // Resume context if suspended (browser autoplay policy)
    if (this.audioContext.state === 'suspended') {
      this.audioContext.resume();
    }

    this.draw();
    console.log(`[Visualizer] Started rendering style: ${this.style}`);
  }

  setStyle(style) {
    this.style = style;

    // Optimize resolution based on style
    if (this.analyser) {
      if (style === 'wave') {
        this.analyser.fftSize = 512; // need more data points for smooth line
      } else if (style === 'circle') {
        this.analyser.fftSize = 256;
      } else {
        this.analyser.fftSize = 256; // bars
      }
    }
  }

  stop() {
    this.isVisualizing = false;
    if (this.animationId) {
      cancelAnimationFrame(this.animationId);
      this.animationId = null;
    }
    if (this.ctx && this.canvas) {
      this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    }
    if (this._resizeHandler) {
      window.removeEventListener('resize', this._resizeHandler);
      this._resizeHandler = null;
    }
  }

  setVolume(volume) {
    if (this.gainNode) {
      // Web Audio API expects volume from 0.0 to 1.0
      this.gainNode.gain.value = volume;
    }
  }

  resize() {
    if (!this.canvas) return;
    this.canvas.width = window.innerWidth;
    this.canvas.height = window.innerHeight;
    this.previousWaveHeights = null;
  }

  draw() {
    if (!this.isVisualizing || !this.analyser || !this.ctx || !this.canvas) return;

    this.animationId = requestAnimationFrame(this.draw);

    const width = this.canvas.width;
    const height = this.canvas.height;

    let bufferLength;

    // Wave needs Time Domain data (waveform). Bars use unclipped dB data so the
    // bass keeps its dynamics. Circle uses the standard byte frequency data.
    if (this.style === 'wave') {
      bufferLength = this.analyser.fftSize;
      this.dataArray = new Uint8Array(bufferLength);
      this.analyser.getByteTimeDomainData(this.dataArray);
    } else if (this.style === 'bars') {
      bufferLength = this.analyser.frequencyBinCount;
      if (!this.floatArray || this.floatArray.length !== bufferLength) {
        this.floatArray = new Float32Array(bufferLength);
      }
      this.analyser.getFloatFrequencyData(this.floatArray);
    } else {
      bufferLength = this.analyser.frequencyBinCount;
      this.dataArray = new Uint8Array(bufferLength);
      this.analyser.getByteFrequencyData(this.dataArray);
    }

    // Clear the canvas cleanly
    this.ctx.clearRect(0, 0, width, height);

    const computedStyle = getComputedStyle(document.documentElement);
    let accentColor = computedStyle.getPropertyValue('--accent').trim() || '#7c5bf5';
    const glowColor = computedStyle.getPropertyValue('--accent-glow').trim() || accentColor;

    const secondary = document.documentElement.classList?.contains('adaptive-plus')
      ? computedStyle.getPropertyValue('--palette-b').trim() : '';
    if (secondary) accentColor = computedStyle.getPropertyValue('--palette-a').trim() || accentColor;
    if (secondary && this.style !== 'bars') {
      const gradient = this.ctx.createLinearGradient(0, 0, width, height);
      gradient.addColorStop(0, accentColor);
      gradient.addColorStop(1, secondary);
      accentColor = gradient;
    }
    if (this.style === 'bars') {
      this.drawBars(bufferLength, width, height, accentColor, secondary);
    } else if (this.style === 'circle') {
      this.drawCircle(bufferLength, width, height, accentColor, glowColor);
    } else if (this.style === 'wave') {
      this.drawWave(bufferLength, width, height, accentColor, glowColor);
    }
  }

  drawBars(bufferLength, width, height, accentColor, secondary) {
    const barWidth = (width / bufferLength) * 2.5;
    let x = 0;

    const isMini = document.body.classList.contains('mini-mode');
    // Keep the fullscreen spectrum behind the controls and below most of the cover.
    const heightMultiplier = isMini ? 0.5 : document.body.dataset?.stage ? 0.34 : 0.6;

    const minDb = this.analyser.minDecibels;
    const maxDb = this.analyser.maxDecibels;
    const binHz = this.audioContext.sampleRate / this.analyser.fftSize;
    const taperSpan = Math.max(1, this.bassTaperEndHz - this.bassTaperStartHz);

    for (let i = 0; i < bufferLength; i++) {
      // Smoothstep taper: full attenuation at the lowest bins, none above the taper end
      const t = Math.min(1, Math.max(0, (i * binHz - this.bassTaperStartHz) / taperSpan));
      const attenDb = this.bassAttenDb * (1 - t * t * (3 - 2 * t));

      let db = this.floatArray[i];
      if (!isFinite(db)) db = minDb; // silence comes back as -Infinity

      // Normalize audio data (0.0 to 1.0) with the bass offset applied in dB
      const normalized = Math.min(1, Math.max(0, (db - attenDb - minDb) / (maxDb - minDb)));

      // Soft exponential curve for punchy but less chaotic reactivity
      const enhanced = Math.pow(normalized, 1.2);
      const barHeight = enhanced * (height * heightMultiplier);

      const gradient = this.ctx.createLinearGradient(0, height - barHeight, 0, height);
      gradient.addColorStop(0, accentColor);
      if (secondary) {
        gradient.addColorStop(.32, accentColor);
        gradient.addColorStop(.72, secondary);
      }
      gradient.addColorStop(1, 'rgba(0, 0, 0, 0)');

      this.ctx.fillStyle = gradient;
      this.ctx.fillRect(x, height - barHeight, barWidth - 1, barHeight);

      x += barWidth;
    }
  }

  drawCircle(bufferLength, width, height, accentColor, glowColor) {
    const centerX = width / 2;
    const centerY = height / 2;
    const isMini = document.body.classList.contains('mini-mode');
    const baseRadius = isMini ? Math.min(width, height) * 0.25 : Math.min(width, height) * 0.2;

    // Calculate average bass to pulse the entire circle's size
    let bassSum = 0;
    const bassCount = Math.min(10, bufferLength);
    for (let i = 0; i < bassCount; i++) {
      bassSum += this.dataArray[i];
    }
    const bassAvg = (bassSum / bassCount) / 255.0; // 0.0 to 1.0

    // Pulse base radius slightly based on bass
    const dynamicRadius = baseRadius + (Math.pow(bassAvg, 1.5) * baseRadius * 0.4);
    const maxRipple = isMini ? dynamicRadius * 0.8 : dynamicRadius * 0.6;

    this.ctx.lineWidth = isMini ? 2 : 3;
    this.ctx.strokeStyle = accentColor;
    this.ctx.shadowBlur = isMini ? 10 : 20;
    this.ctx.shadowColor = glowColor;

    const validDataLength = Math.floor(bufferLength * 0.7); // Discard the usually empty highest frequencies
    let peak = 0;
    for (let i = 0; i < validDataLength; i++) {
      peak = Math.max(peak, this.dataArray[i] / 255);
    }
    // Fit the whole outline, including its stroke and glow, on narrow windows.
    // Scale all ripples together so loud peaks keep their shape.
    const peakRadius = dynamicRadius + Math.pow(peak, 1.8) * maxRipple;
    const availableRadius = Math.max(0, Math.min(width, height) / 2 - this.ctx.lineWidth / 2 - this.ctx.shadowBlur);
    const radiusScale = peakRadius > 0 ? Math.min(1, availableRadius / peakRadius) : 1;

    // Optionally fill it with a soft glow
    this.ctx.fillStyle = glowColor.replace('0.3', '0.1').replace('0.4', '0.1');

    this.ctx.beginPath();

    // Draw symmetrically
    for (let i = 0; i < validDataLength; i++) {
      const normalized = this.dataArray[i] / 255;
      // Very soft curve for smooth ripples
      const ripple = Math.pow(normalized, 1.8) * maxRipple;
      const r = (dynamicRadius + ripple) * radiusScale;

      // 0 to PI (Right half)
      const angle = (i / (validDataLength - 1)) * Math.PI - (Math.PI / 2);

      const x = centerX + Math.cos(angle) * r;
      const y = centerY + Math.sin(angle) * r;

      if (i === 0) this.ctx.moveTo(x, y);
      else this.ctx.lineTo(x, y);
    }

    for (let i = validDataLength - 1; i >= 0; i--) {
      const normalized = this.dataArray[i] / 255;
      const ripple = Math.pow(normalized, 1.8) * maxRipple;
      const r = (dynamicRadius + ripple) * radiusScale;

      // PI to 2PI (Left half)
      const angle = Math.PI + ((validDataLength - 1 - i) / (validDataLength - 1)) * Math.PI - (Math.PI / 2);

      const x = centerX + Math.cos(angle) * r;
      const y = centerY + Math.sin(angle) * r;

      this.ctx.lineTo(x, y);
    }

    this.ctx.closePath();
    this.ctx.fill();
    this.ctx.stroke();
    this.ctx.shadowBlur = 0;
  }

  drawWave(bufferLength, width, height, accentColor, glowColor) {
    this.ctx.lineWidth = 4;
    this.ctx.strokeStyle = accentColor;
    this.ctx.shadowBlur = 15;
    this.ctx.shadowColor = glowColor;

    this.ctx.beginPath();

    const sliceWidth = width / (bufferLength - 1);
    let x = 0;

    const isMini = document.body.classList.contains('mini-mode');
    // Visually limit the wave bounce. Time-domain PCM data gets very loud and jarring.
    const swingSize = isMini ? Math.min(width, height) : height;
    const maxSwing = swingSize * (isMini ? 0.15 : 0.08);

    // Massive 25-point moving average to completely iron out all static noise
    const smoothedData = new Float32Array(bufferLength);
    const windowSize = 25;
    for (let i = 0; i < bufferLength; i++) {
      let sum = 0;
      let count = 0;
      let start = Math.max(0, i - Math.floor(windowSize / 2));
      let end = Math.min(bufferLength - 1, i + Math.floor(windowSize / 2));

      for (let j = start; j <= end; j++) {
        sum += this.dataArray[j];
        count++;
      }
      smoothedData[i] = sum / count;
    }

    // Resizing clears the previous positions so they start at the new center.
    if (!this.previousWaveHeights || this.previousWaveHeights.length !== bufferLength) {
      this.previousWaveHeights = new Float32Array(bufferLength);
      for (let i = 0; i < bufferLength; i++) this.previousWaveHeights[i] = height / 2;
    }

    for (let i = 0; i < bufferLength; i++) {
      // Time domain data is 0-255, centered at 128
      const rawV = (smoothedData[i] - 128) / 128.0; // -1.0 to 1.0

      // Soft curve to keep quiet parts flat, and only bounce on loud kicks
      const v = Math.sign(rawV) * Math.pow(Math.abs(rawV), 1.6);

      // Target Y on the screen
      const targetY = (height / 2) + (v * maxSwing);

      // Lerp (Linear Interpolate) from the previous frame's Y position to forcibly slow the line down
      // 0.85 means keep 85% of old position, only move 15% towards new position per frame
      const lerpedY = (this.previousWaveHeights[i] * 0.85) + (targetY * 0.15);
      this.previousWaveHeights[i] = lerpedY;

      if (i === 0) {
        this.ctx.moveTo(x, lerpedY);
      } else {
        this.ctx.lineTo(x, lerpedY);
      }

      x += sliceWidth;
    }

    this.ctx.stroke();
    this.ctx.shadowBlur = 0;
  }
}

// Export a singleton instance
window.visualizer = new AudioVisualizer();
