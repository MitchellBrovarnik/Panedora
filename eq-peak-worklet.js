'use strict';

// Limit only samples that would overload the output after the volume slider.
// Both stereo channels follow the same envelope. No make-up gain or delay.
class PanedoraEqPeakGuard extends AudioWorkletProcessor {
    static get parameterDescriptors() {
        return [{ name: 'active', defaultValue: 0, automationRate: 'k-rate' }];
    }

    constructor() {
        super();
        this.gain = 1;
        this.release = 1 - Math.exp(-1 / (sampleRate * 0.1));
        this.attackStep = 1 / (sampleRate * 0.002);
    }

    process([input], [output], { active }) {
        if (!input.length) {
            this.gain = 1;
            return true;
        }
        if (!active[0]) {
            this.gain = 1;
            for (let c = 0; c < input.length; c++) output[c].set(input[c]);
            return true;
        }

        // Look ahead within this render block. Use the first output channel
        // as scratch space so the audio thread needs no per-block buffers.
        const left = input[0], right = input[1] || left;
        const envelope = output[0];
        let allowed = 1;
        for (let i = left.length - 1; i >= 0; i--) {
            const peak = Math.max(Math.abs(left[i]), Math.abs(right[i]));
            allowed = Math.min(allowed + this.attackStep, peak > 1 ? 1 / peak : 1);
            envelope[i] = allowed;
        }
        let gain = this.gain;
        for (let i = 0; i < left.length; i++) {
            gain = Math.min(envelope[i], gain + (1 - gain) * this.release);
            output[0][i] = left[i] * gain;
            if (output[1]) output[1][i] = right[i] * gain;
        }
        this.gain = gain;
        return true;
    }
}

registerProcessor('panedora-eq-peak-guard', PanedoraEqPeakGuard);
