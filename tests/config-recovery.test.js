const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { SystemTray } = require('../system-tray');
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

test('failed preference writes keep pending changes retryable without enabling Discord', t => {
    const { open, file } = profile(t);
    let locked = false;
    const config = open({
        renameSync(source, target) {
            if (locked && target === file) throw Object.assign(new Error('locked'), { code: 'EBUSY' });
            fs.renameSync(source, target);
        }
    });
    config.setVolume(27);
    locked = true;
    assert.equal(config.setDiscordEnabled(true), false);
    assert.equal(config.getDiscordEnabled(), false);
    assert.equal(config.setLegacyMiniplayer(true), false);
    assert.equal(config.setVolume(38), false);
    assert.equal(config.getLegacyMiniplayer(), true);
    assert.equal(open().getLegacyMiniplayer(), false);
    assert.equal(open().getVolumeSettings().volume, 27);
    locked = false;
    assert.equal(config.flushProfile(), true);
    assert.equal(open().getLegacyMiniplayer(), true);
    assert.equal(open().getVolumeSettings().volume, 38);
    assert.equal(open().getDiscordEnabled(), false);
    assert.equal(config.setDiscordEnabled(true), true);
    locked = true;
    assert.equal(config.setDiscordEnabled(false), false);
    assert.equal(config.getDiscordEnabled(), false, 'stop sharing immediately');
    assert.equal(config.hasUnsavedProfile(), true);
    locked = false;
    assert.equal(config.flushProfile(), true);
    assert.equal(open().getDiscordEnabled(), false);
});

test('tray settings recover from a failed startup read even when a toggle is the first successful access', t => {
    const { open, file } = profile(t);
    const saved = { close: true, minimize: false, startHidden: true };
    for (const readFirst of [true, false]) {
        assert.equal(open().setTrayOptions(saved), true);
        let locked = true;
        const config = open({
            readFileSync(name, ...args) {
                if (locked && name === file) throw Object.assign(new Error('locked'), { code: 'EACCES' });
                return fs.readFileSync(name, ...args);
            }
        });
        const tray = new SystemTray({ window: new EventEmitter(), electron: { app: {} }, config });
        assert.equal(tray.change('minimize', true), null);
        locked = false;
        if (readFirst) {
            assert.equal(tray.status().close, true);
            assert.equal(tray.status().startHidden, true);
        }
        assert.equal(tray.change('minimize', true).minimize, true);
        assert.deepEqual({ ...open().getTrayOptions() }, { ...saved, minimize: true });
    }
});

test('sign-out retries a failed profile write before an immediate restart', async t => {
    const { open, read } = profile(t);
    let failNext = false;
    const config = open({
        writeFileSync(...args) {
            if (!failNext) return fs.writeFileSync(...args);
            failNext = false;
            throw Object.assign(new Error('busy'), { code: 'EBUSY' });
        }
    });
    await config.setCredentials(email, 'fixture-password');
    config.setAuthToken('old-token');
    config.setCsrfToken('old-csrf');
    config.setListenerId('old-listener');
    config.rememberShuffle({ stationId: 'shuffle' });
    config.setShuffleReturnMode('A', 3);
    config.setLocalMix(mix);
    failNext = true;
    const saved = config.clearAll();
    const restarted = open();
    assert.equal(await restarted.getCredentials(), null);
    assert.doesNotMatch(read(), /@example|old-token|old-csrf|old-listener/);
    assert.equal(saved, true);
    await restarted.setCredentials(email, 'new-password');
    assert.equal(restarted.getLocalMix().activePreset, 'Daily');
    assert.equal(restarted.getRememberedShuffle(), null);
    assert.equal(restarted.getShuffleReturnMode('A'), 3);
});

test('a failed save cannot authorize a mode change, but consumed modes stay cleared through sign-out', async t => {
    const { file, open } = profile(t);
    const config = open();
    await config.setCredentials(email, 'fixture-password');
    assert.equal(config.setShuffleReturnMode('A', 0), true);
    assert.equal(config.setShuffleReturnMode('C', 5), true);
    let busy = true;
    const locked = open({
        renameSync(source, target) {
            if (busy && target === file) throw Object.assign(new Error('locked'), { code: 'EBUSY' });
            fs.renameSync(source, target);
        }
    });
    assert.equal(locked.setShuffleReturnMode('B', 5), false);
    for (const profile of [locked, open()]) {
        assert.equal(profile.getShuffleReturnMode('A'), 0);
        assert.equal(profile.getShuffleReturnMode('B'), null);
    }
    assert.equal(locked.setShuffleReturnMode('A', null), false);
    assert.equal(open().getShuffleReturnMode('A'), 0);
    assert.equal(locked.getShuffleReturnMode('A'), null);
    assert.equal(locked.hasUnsavedProfile(), true);
    busy = false;
    assert.equal(locked.clearAll(), true);
    const restarted = open();
    assert.equal(await restarted.getCredentials(), null);
    await restarted.setCredentials(email, 'fixture-password');
    assert.equal(restarted.getShuffleReturnMode('A'), null);
    assert.equal(restarted.getShuffleReturnMode('B'), null);
    assert.equal(restarted.getShuffleReturnMode('C'), 5);
});

test('a locked profile cannot sign the old account back in after restarting', async t => {
    const { open, file, read } = profile(t);
    const first = open();
    await first.setCredentials(email, 'fixture-password');
    first.setAuthToken('old-token');
    first.setVolume(42);
    first.setLocalMix(mix);
    first.setShuffleReturnMode('A', 5);
    const before = read();
    const locked = {
        renameSync(source, destination) {
            if (destination === file) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
            fs.renameSync(source, destination);
        }
    };
    const config = open(locked);
    const saved = config.clearAll();
    assert.equal(await config.getCredentials(), null);
    assert.equal(read(), before);
    const restarted = open(locked);
    assert.equal(restarted.getAuthToken(), null);
    assert.equal(await restarted.getCredentials(), null);
    assert.equal(restarted.getShuffleReturnMode('A'), null);
    assert.equal(saved, false);
    const recovered = open();
    assert.equal(await recovered.getCredentials(), null);
    assert.doesNotMatch(read(), /@example|old-token/);
    assert.equal(recovered.getVolumeSettings().volume, 42);
    await recovered.setCredentials(email, 'new-password');
    assert.equal((await open().getCredentials()).password, 'new-password');
    assert.equal(open().getLocalMix().activePreset, 'Daily');
    assert.equal(open().getShuffleReturnMode('A'), 5);
});

test('a manual sign-in during recovery supersedes the pending sign-out', async t => {
    const { open, read } = profile(t);
    const first = open();
    await first.setCredentials(email, 'fixture-password');
    first.setLocalMix(mix);
    const before = read();
    let locked = true;
    const config = open({
        readFileSync(...args) {
            if (locked) throw Object.assign(new Error('locked'), { code: 'EACCES' });
            return fs.readFileSync(...args);
        }
    });
    assert.equal(config.clearAll(), false);
    await config.setCredentials('next@example.invalid', 'new-password');
    config.setAuthToken('new-token');
    assert.equal(read(), before);
    locked = false;
    assert.equal(config.getAuthToken(), 'new-token');
    const restarted = open();
    assert.equal((await restarted.getCredentials()).email, 'next@example.invalid');
    assert.equal(restarted.getLocalMix().mode, 'pandora');
    await restarted.setCredentials(email, 'fixture-password');
    assert.equal(restarted.getLocalMix().activePreset, 'Daily');
});

test('when the whole directory is read-only, report failure and allow retry', async t => {
    const { open, read } = profile(t);
    await open().setCredentials(email, 'fixture-password');
    const before = read();
    let readOnly = true;
    const config = open({
        writeFileSync(...args) {
            if (readOnly) throw Object.assign(new Error('read-only'), { code: 'EROFS' });
            fs.writeFileSync(...args);
        }
    });
    assert.equal(config.clearAll(), false);
    assert.equal(await config.getCredentials(), null);
    assert.equal(read(), before);
    readOnly = false;
    assert.equal(config.clearAll(), true);
    assert.equal(await open().getCredentials(), null);
});

test('a marker locked against deletion applies to just its own sign-out', async t => {
    const { open, file } = profile(t);
    await open().setCredentials(email, 'first');
    const marker = file + '.signed-out';
    let locked = true;
    const blocked = {
        renameSync(source, destination) {
            if (destination === file && locked) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
            fs.renameSync(source, destination);
        },
        rmSync(target, options) {
            if (target === marker) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
            fs.rmSync(target, options);
        }
    };
    const config = open(blocked);
    assert.equal(config.clearAll(), false);
    const firstMarker = fs.readFileSync(marker, 'utf8');
    locked = false;
    assert.equal(config.clearAll(), true);
    await config.setCredentials('new@example.invalid', 'second');
    const restarted = open(blocked);
    assert.equal((await restarted.getCredentials()).email, 'new@example.invalid');
    assert.equal(fs.readFileSync(marker, 'utf8'), firstMarker);
    locked = true;
    assert.equal(restarted.clearAll(), false);
    assert.notEqual(fs.readFileSync(marker, 'utf8'), firstMarker);
    assert.equal(await open().getCredentials(), null);
    assert.equal(fs.existsSync(marker), false);
});

test('empty markers written by earlier versions still prevent automatic login', async t => {
    const { open, file } = profile(t);
    await open().setCredentials(email, 'first');
    fs.writeFileSync(file + '.signed-out', '');
    assert.equal(await open().getCredentials(), null);
    assert.equal(await open().getCredentials(), null);
});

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
    assert.equal(recovered.getShuffleReturnMode('A'), null);
    await recovered.setCredentials('other@example.invalid', 'fixture-password');
    assert.equal(recovered.getLocalMix().mode, 'pandora');
    assert.equal(recovered.getShuffleReturnMode('A'), null);
    await recovered.setCredentials(email, 'fixture-password');
    assert.equal(open().getLocalMix().activePreset, 'Daily');
    assert.equal(open().getShuffleReturnMode('A'), 3);
});

test('startup restores a missing profile from the settings backup before the first session write', async t => {
    const { open, file, backup } = profile(t);
    const first = open();
    await first.setCredentials(email, 'first');
    first.setVolume(23);
    first.setLocalMix(mix);
    fs.unlinkSync(file);
    const before = fs.readFileSync(backup, 'utf8');
    const unavailable = open({
        readFileSync(target, ...args) {
            if (target === backup) throw Object.assign(new Error('locked'), { code: 'EACCES' });
            return fs.readFileSync(target, ...args);
        }
    });
    unavailable.setCsrfToken('session');
    assert.equal(fs.existsSync(file), false);
    assert.equal(fs.readFileSync(backup, 'utf8'), before);
    const recovered = open();
    assert.equal(recovered.hasProfile(), true);
    recovered.setCsrfToken('session');
    assert.equal(recovered.getVolumeSettings().volume, 23);
    assert.equal(await recovered.getCredentials(), null);
    assert.equal(recovered.getLocalMix().mode, 'pandora');
    await recovered.setCredentials(email, 'next');
    assert.equal(open().getLocalMix().activePreset, 'Daily');
    assert.equal(fs.readFileSync(backup, 'utf8'), before);
});

test('a manual sign-in can recover an unusable profile only after saving its damaged files', async t => {
    const { file, open, backup, read } = profile(t);
    fs.writeFileSync(file, '{damaged-profile');
    fs.writeFileSync(backup, '{damaged-backup');
    let locked = true;
    const config = open({
        renameSync(source, destination) {
            if (locked) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
            fs.renameSync(source, destination);
        }
    });
    config.setCsrfToken('startup');
    assert.equal(config.profileDamaged(), true);
    assert.equal(config.flushProfile(), false);
    await config.setCredentials(email, 'new');
    config.setLegacyMiniplayer(true);
    assert.equal(config.hasUnsavedProfile(), true);
    assert.equal(read(), '{damaged-profile');
    assert.equal(fs.readFileSync(backup, 'utf8'), '{damaged-backup');
    locked = false;
    assert.equal(config.flushProfile(), true);
    assert.equal(config.hasUnsavedProfile(), false);
    assert.equal(config.profileDamaged(), false);
    const directory = path.dirname(file);
    const recovered = fs.readdirSync(directory).filter(name => name.includes('.damaged-'))
        .map(name => fs.readFileSync(path.join(directory, name), 'utf8')).sort();
    assert.deepEqual(recovered, ['{damaged-backup', '{damaged-profile']);
    const restarted = open();
    assert.equal((await restarted.getCredentials()).email, email);
    assert.equal(restarted.getLegacyMiniplayer(), true);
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

test('library reads skip unchanged token writes and retry failed changes', t => {
    const { file, open } = profile(t);
    let writes = 0;
    let locked = false;
    const config = open({
        renameSync(from, to) {
            if (to === file) {
                if (locked) throw Object.assign(new Error('locked'), { code: 'EBUSY' });
                writes++;
            }
            fs.renameSync(from, to);
        }
    });
    assert.equal(config.setCsrfToken('first'), true);
    for (let page = 0; page < 255; page++) assert.equal(config.setCsrfToken('first'), true);
    assert.equal(writes, 1);
    locked = true;
    assert.equal(config.setCsrfToken('second'), false);
    locked = false;
    assert.equal(config.setCsrfToken('second'), true);
    assert.equal(writes, 2);
    assert.equal(open().getCsrfToken(), 'second');
});
