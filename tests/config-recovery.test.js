const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadModule } = require('./test-helpers');

function profile(t) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'panedora-recovery-'));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const file = path.join(directory, 'panedora-config.json');
    const electron = {
        app: { getPath: () => directory },
        safeStorage: { isAsyncEncryptionAvailable: async () => false }
    };
    function open(overrides = {}) {
        return loadModule(path.resolve(__dirname, '../config.js'), { electron, fs: { ...fs, ...overrides } });
    }
    return { file, open, backup: file + '.bak', read: () => fs.readFileSync(file, 'utf8') };
}

const email = 'demo@example.invalid';
const mix = { mode: 'custom', ids: ['A', 'B'], activePreset: 'Daily', presets: [{ name: 'Daily', ids: ['A', 'B'] }] };

test('a transient read error followed by a volume change preserves the saved mix and login', async t => {
    const { open } = profile(t);
    const first = open();
    await first.setCredentials(email, 'fixture-password');
    first.setLocalMix(mix);
    first.setTrayOptions({ close: true });
    let failed = false;
    const retry = open({
        readFileSync(...args) {
            if (failed) return fs.readFileSync(...args);
            failed = true;
            throw Object.assign(new Error('busy'), { code: 'EBUSY' });
        }
    });
    retry.getAuthToken();
    retry.setVolume(45);
    const saved = open();
    assert.equal(saved.getVolumeSettings().volume, 45);
    assert.equal(saved.getTrayOptions().close, true);
    assert.equal(saved.getLocalMix().activePreset, 'Daily');
    assert.equal((await saved.getCredentials()).email, email);
});

test('while the profile is unreadable, writes cannot overwrite it, even with a valid backup', async t => {
    const { open, read } = profile(t);
    const original = open();
    await original.setCredentials(email, 'fixture-password');
    original.setLocalMix(mix);
    const before = read();
    let locked = true;
    const config = open({
        readFileSync(...args) {
            if (!locked) return fs.readFileSync(...args);
            throw Object.assign(new Error('locked'), { code: 'EACCES' });
        }
    });
    config.setCsrfToken('session-only');
    assert.equal(config.setTrayOptions({ close: true }), false);
    config.clearAll();
    assert.equal(read(), before);
    locked = false;
    assert.equal(await config.getCredentials(), null, 'signing out must still take effect');
    config.setVolume(15);
    assert.equal(await open().getCredentials(), null);
    await config.setCredentials(email, 'fixture-password');
    assert.equal(open().getLocalMix().activePreset, 'Daily');
});

test('an interrupted replacement leaves the original profile and backup intact', t => {
    const { open, file, read, backup } = profile(t);
    open().setVolume(21);
    const before = read();
    const previous = fs.readFileSync(backup, 'utf8');
    const config = open({
        renameSync(source, destination) {
            assert.equal(path.dirname(source), path.dirname(file));
            assert.equal(destination, file);
            throw new Error('rename failed');
        }
    });
    assert.equal(config.setTrayOptions({ minimize: true }), false);
    assert.equal(config.getTrayOptions().minimize, false);
    assert.equal(read(), before);
    assert.equal(fs.readFileSync(backup, 'utf8'), previous);
    assert.equal(fs.readdirSync(path.dirname(file)).length, 2);
});

test('damaged JSON recovers mix preferences without restoring credentials or session data', async t => {
    const { open, file, backup } = profile(t);
    const first = open();
    await first.setCredentials(email, 'fixture-password');
    first.setAuthToken('auth-secret');
    first.setCsrfToken('csrf-secret');
    first.setListenerId('listener-secret');
    first.rememberShuffle({ stationId: 'id' });
    first.setShuffleReturnMode('A', 3);
    first.setLocalMix(mix);
    first.setVolume(36);
    const copy = fs.readFileSync(backup, 'utf8');
    assert.doesNotMatch(copy, /credentials|password|secret|@example|shuffleStation|shuffleReturnModes/i);
    if (process.platform !== 'win32') assert.equal(fs.statSync(backup).mode & 0o777, 0o600);
    // Even an older or unexpected backup containing login fields cannot sign a user back in.
    fs.writeFileSync(backup, JSON.stringify({ ...JSON.parse(copy), credentials: { email }, authToken: 'old' }));
    fs.writeFileSync(file, '{"volume":');
    const recovered = open();
    assert.equal(recovered.getVolumeSettings().volume, 36);
    assert.equal(await recovered.getCredentials(), null);
    assert.equal(recovered.getAuthToken(), null);
    await recovered.setCredentials('other@example.invalid', 'fixture-password');
    assert.equal(recovered.getLocalMix().mode, 'pandora');
    await recovered.setCredentials(email, 'fixture-password');
    assert.equal(open().getLocalMix().activePreset, 'Daily');
});

test('malformed profiles without a usable backup remain untouched', t => {
    const { file, open, backup, read } = profile(t);
    for (const input of ['{', '', 'null', '[]', '42', '"text"']) {
        fs.writeFileSync(file, input);
        fs.writeFileSync(backup, '{broken');
        const config = open();
        config.setVolume(40);
        assert.equal(config.setNormalizeVolume(true), false);
        assert.equal(read(), input);
    }
});

test('a failed backup refresh cannot undo a successful save or sign-out', async t => {
    const { open, backup } = profile(t);
    const config = open({
        renameSync(source, destination) {
            if (destination === backup) throw new Error('backup unavailable');
            fs.renameSync(source, destination);
        }
    });
    await config.setCredentials(email, 'fixture-password');
    assert.equal(config.setLocalMix(mix), true);
    assert.equal(open().getLocalMix().activePreset, 'Daily');
    config.clearAll();
    assert.equal(await open().getCredentials(), null);
    assert.equal(fs.existsSync(backup), false);
});
