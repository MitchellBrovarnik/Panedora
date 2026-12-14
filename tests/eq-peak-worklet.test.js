const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

function peakGuard(rate) {
    let Guard;
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'eq-peak-worklet.js'), 'utf8'), {
        AudioWorkletProcessor: class {},
        sampleRate: rate,
        registerProcessor(name, ctor) {
            assert.equal(name, 'panedora-eq-peak-guard');
            Guard = ctor;
        }
    });
    const node = new Guard();
    return (channels, active = 1) => {
        const output = channels.map(channel => new Float32Array(channel.length));
        assert.equal(node.process([channels], [output], { active: [active] }), true);
        return output;
    };
}

test('peak guard passes ordinary audio unchanged, including mono and silence', () => {
    const process = peakGuard(48000);
    const tone = Float32Array.from({ length: 128 }, (_, i) => 0.8 * Math.sin(i));
    const silence = new Float32Array(128);
    assert.deepEqual(process([tone, silence]), [tone, silence]);
    assert.deepEqual(process([tone]), [tone]);
    assert.deepEqual(process([]), []);
    assert.deepEqual(process([silence]), [silence]);
});

test('peak guard uses one stereo gain, bounds peaks even at block edges and recovers smoothly', () => {
    for (const rate of [44100, 48000, 96000]) {
        const process = peakGuard(rate);
        const samples = new Float32Array(128).fill(0.4);
        const loud = samples.slice();
        loud[0] = -1.5;
        loud[96] = 2.5;
        loud[127] = -3;
        const [left, right] = process([samples, loud]);
        for (let i = 0; i < samples.length; i++) {
            assert.ok(Math.abs(right[i]) <= 1.000001);
            assert.ok(Math.abs(left[i] / samples[i] - right[i] / loud[i]) < 1e-6);
        }
        let last = left.at(-1);
        for (let j = 0; j < rate / 128; j++) {
            const [block] = process([samples]);
            for (const sample of block) {
                assert.ok(sample >= last && sample - last < 0.001);
                last = sample;
            }
        }
        assert.ok(last > 0.3999 && last <= samples[0]);
        process([loud]);
        assert.deepEqual(process([loud], 0), [loud], 'bypass clears earlier gain reduction');
    }
});
