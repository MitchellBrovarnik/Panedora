const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadModule } = require('./test-helpers');

function setup(t, files = fs) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'panedora-shuffle-config-'));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const electron = {
        app: { getPath: () => directory },
        safeStorage: { isAsyncEncryptionAvailable: async () => false }
    };
    const reopen = () => loadModule(path.join(__dirname, '..', 'config.js'), { electron, fs: files });
    reopen.file = path.join(directory, 'panedora-config.json');
    return reopen;
}

function roundProfile(completed) {
    const ids = ['C', 'A', 'B'];
    return { mode: 'custom', ids, activePreset: 'Travel', presets: [{ name: 'Travel', ids }],
        rounds: [{ name: 'Travel', completed: ids.slice(0, completed), remaining: ids.slice(completed),
            recent: ids.slice(0, completed).reverse().slice(0, 1), next: ['A', 'B', 'C'] }] };
}

test('round writes stay off the handoff, coalesce and flush on quit or account change', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const reopen = setup(t);
    const cfg = reopen();
    await cfg.setCredentials('one@example.invalid', 'fixture');
    assert.equal(cfg.setLocalMix(roundProfile(0), assert.fail), true);
    cfg.setLocalMix(roundProfile(1), assert.fail);
    assert.deepEqual(structuredClone(cfg.getLocalMix()), roundProfile(1));
    assert.equal(reopen().getLocalMix().rounds, undefined);
    assert.equal(cfg.hasUnsavedProfile(), false);
    t.mock.timers.tick(150);
    assert.deepEqual(structuredClone(reopen().getLocalMix()), roundProfile(1));
    cfg.setLocalMix(roundProfile(2), assert.fail);
    assert.equal(cfg.flushProfile(), true);
    assert.deepEqual(structuredClone(reopen().getLocalMix()), roundProfile(2));
    cfg.setLocalMix(roundProfile(0), assert.fail);
    cfg.clearAll();
    await cfg.setCredentials('two@example.invalid', 'fixture');
    t.mock.timers.tick(150);
    assert.equal(reopen().getLocalMix().rounds, undefined);
    await cfg.setCredentials('one@example.invalid', 'fixture');
    assert.deepEqual(structuredClone(reopen().getLocalMix()), roundProfile(0));
});

test('a failed round write reports once, keeps progress in memory and retries the latest state', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const files = Object.create(fs);
    const reopen = setup(t, files);
    const cfg = reopen();
    await cfg.setCredentials('one@example.invalid', 'fixture');
    cfg.setLocalMix(roundProfile(0));
    let failures = 0;
    files.renameSync = () => { throw new Error('locked'); };
    cfg.setLocalMix(roundProfile(1), () => failures++);
    t.mock.timers.tick(150);
    assert.equal(failures, 1);
    assert.equal(cfg.hasUnsavedProfile(), true);
    assert.deepEqual(structuredClone(cfg.getLocalMix()), roundProfile(1));
    assert.deepEqual(structuredClone(reopen().getLocalMix()), roundProfile(0));
    cfg.setLocalMix(roundProfile(2), assert.fail);
    delete files.renameSync;
    assert.equal(cfg.flushProfile(), true);
    assert.equal(cfg.hasUnsavedProfile(), false);
    assert.deepEqual(structuredClone(reopen().getLocalMix()), roundProfile(2));
});

test('the installed version survives restart and sign-out without marking an empty profile as an upgrade', async t => {
    const reopen = setup(t);
    const config = reopen();
    assert.equal(config.hasProfile(), false);
    config.setWhatsNewVersion('1.3.0');
    await config.setCredentials('listener@example.invalid', 'fixture-password');
    config.clearAll();
    assert.equal(reopen().hasProfile(), true);
    assert.equal(reopen().getWhatsNewVersion(), '1.3.0');
});

test('only new profiles start on New Home, even if the app restarts before first login', t => {
    const fresh = setup(t);
    const config = fresh();
    assert.equal(config.getDefaultHomeLayout(), 'radio');
    config.setWhatsNewVersion('2.0.0');
    assert.equal(fresh().getDefaultHomeLayout(), 'radio');
    fresh().clearAll();
    assert.equal(fresh().getDefaultHomeLayout(), 'radio');

    const upgraded = setup(t);
    fs.writeFileSync(upgraded.file, '{}');
    assert.equal(upgraded().getDefaultHomeLayout(), 'classic');
    upgraded().setWhatsNewVersion('2.0.0');
    assert.equal(upgraded().getDefaultHomeLayout(), 'classic');
});

test('update snooze survives app restart and account changes without storing account details', async t => {
    const reopen = setup(t);
    const first = reopen();
    assert.equal(first.getUpdateSnooze(), null);
    const snooze = { version: '1.2.0', until: 86400000 };
    first.setUpdateSnooze(snooze);
    await first.setCredentials('listener@example.invalid', 'fixture-password');
    first.clearAll();
    assert.deepEqual({ ...reopen().getUpdateSnooze() }, snooze);
});

test('Discord sharing is opt-in and its local preference persists across restarts and sign-out', t => {
    const reopen = setup(t);
    assert.equal(reopen().getDiscordEnabled(), false);
    const config = reopen();
    config.setDiscordEnabled(true);
    assert.equal(reopen().getDiscordEnabled(), true);
    config.clearAll();
    assert.equal(reopen().getDiscordEnabled(), true);
    config.setDiscordEnabled(false);
    assert.equal(reopen().getDiscordEnabled(), false);
    config.setDiscordEnabled('true');
    assert.equal(reopen().getDiscordEnabled(), false);
});

test('remembered Shuffle is restored from disk after the config module restarts', async t => {
    const reopen = setup(t);
    const first = reopen();
    await first.setCredentials('Listener@Example.invalid', 'fixture-password');
    first.rememberShuffle({ stationId: 'shuffle-123', lastPlayed: '2026-01-01T12:00:00.000Z' });
    const restarted = reopen();
    assert.equal(restarted.getRememberedShuffle().stationId, 'shuffle-123');
    assert.equal(restarted.getRememberedShuffle().isShuffle, true);
    assert.equal(restarted.getRememberedShuffle().lastPlayed, '2026-01-01T12:00:00.000Z');
    await restarted.setCredentials('listener@example.invalid', 'new-fixture-password');
    assert.equal(restarted.getRememberedShuffle().stationId, 'shuffle-123');
});

test('remembered Shuffle belongs to its account and is cleared on logout', async t => {
    const reopen = setup(t);
    const config = reopen();
    config.rememberShuffle({ stationId: 'no-account' });
    assert.equal(config.getRememberedShuffle(), null);
    await config.setCredentials('first@example.invalid', 'fixture-password');
    config.rememberShuffle({ stationId: 'first-shuffle' });
    await config.setCredentials('second@example.invalid', 'fixture-password');
    assert.equal(config.getRememberedShuffle(), null);
    config.rememberShuffle({ stationId: 'second-shuffle' });
    assert.equal(reopen().getRememberedShuffle().stationId, 'second-shuffle');
    config.clearAll();
    const afterLogout = reopen();
    await afterLogout.setCredentials('second@example.invalid', 'fixture-password');
    assert.equal(afterLogout.getRememberedShuffle(), null);
});

test('Jump back in keeps local picks and stable filler cards across refreshes, restarts and accounts', async t => {
    const reopen = setup(t);
    const first = reopen();
    await first.setCredentials('one@example.invalid', 'fixture');
    // Upgrade a profile with local choices older than the server's mix plays.
    first.rememberStationPlayed('b', '2025-01-01T00:00:00Z');
    first.rememberStationPlayed('c', '2025-01-02T00:00:00Z');
    const order = (cfg, ids) => Array.from(cfg.homeStationOrder(ids.map((id, i) => ({
        id, lastUpdated: new Date(Date.UTC(2026, 1, 20 - i)).toISOString()
    })))).join('');
    assert.equal(order(first, ['d', 'a', 'c', 'b']), 'cbda');
    assert.equal(order(reopen(), ['a', 'd', 'c', 'b']), 'cbda');
    const next = reopen();
    next.rememberStationPlayed('a', '2026-01-01T00:00:00Z');
    next.rememberStationPlayed('b', '2026-01-01T00:00:00Z');
    assert.equal(order(next, ['e', 'd', 'c', 'b', 'a']), 'bacde');
    next.clearAll();
    const other = reopen();
    await other.setCredentials('two@example.invalid', 'fixture');
    assert.equal(order(other, ['d', 'a', 'b', 'c', 'e']), 'dabce');
    await other.setCredentials('ONE@example.invalid', 'fixture');
    assert.equal(order(other, ['e', 'a', 'b', 'c', 'd']), 'bacde');
    other.forgetStationRecency('b');
    other.forgetStationRecency('d'); // A filler card with no manual play date.
    assert.equal(order(reopen(), ['d', 'a', 'e', 'c', 'b']), 'acedb');
});

test('station recency survives restart, stays account-specific and forgets removed stations', async t => {
    const reopen = setup(t);
    const first = reopen();
    await first.setCredentials('Listener@Example.invalid', 'fixture-password');
    first.rememberStationPlayed('station-1', '2026-10-07T20:00:00.000Z');
    first.rememberStationPlayed('station-2', '2026-10-07T21:00:00.000Z');
    const restarted = reopen();
    assert.equal(restarted.getStationRecency()['station-2'], '2026-10-07T21:00:00.000Z');
    await restarted.setCredentials('listener@example.invalid', 'changed-password');
    assert.equal(Object.keys(restarted.getStationRecency()).length, 2);
    restarted.forgetStationRecency('station-2');
    assert.equal(reopen().getStationRecency()['station-2'], undefined);
    assert.ok(reopen().getStationRecency()['station-1']);
    await restarted.setCredentials('other@example.invalid', 'fixture-password');
    assert.equal(Object.keys(restarted.getStationRecency()).length, 0);
    restarted.rememberStationPlayed('other-station', '2026-10-07T22:00:00.000Z');
    assert.deepEqual(Object.keys(reopen().getStationRecency()), ['other-station']);
    restarted.clearAll();
    assert.equal(Object.keys(reopen().getStationRecency()).length, 0);
    await restarted.setCredentials('other@example.invalid', 'fixture-password');
    assert.deepEqual(Object.keys(reopen().getStationRecency()), ['other-station']);
    await restarted.setCredentials('listener@example.invalid', 'fixture-password');
    assert.deepEqual(Object.keys(reopen().getStationRecency()), ['station-1']);
});

test('sign-out preserves station dates and playback preferences only for the same listener', async t => {
    const reopen = setup(t);
    const cfg = reopen();
    const morning = '2026-10-07T08:00:00.000Z';
    const night = '2026-10-07T22:00:00.000Z';
    await cfg.setCredentials('One@Example.invalid', 'fixture');
    assert.equal(cfg.setAfterPlayback('return'), true);
    cfg.rememberStationPlayed('shared', morning);
    assert.equal(cfg.setShuffleReturnMode('shared', 5), true);
    cfg.clearAll();
    const signedOut = reopen();
    assert.equal(signedOut.getAfterPlayback(), 'stop');
    assert.equal(signedOut.getShuffleReturnMode('shared'), null);
    assert.equal(signedOut.setShuffleReturnMode('shared', null), false);
    assert.equal(signedOut.setAfterPlayback('radio'), false);
    signedOut.rememberStationPlayed('shared', night);
    assert.deepEqual(Object.keys(signedOut.getStationRecency()), []);
    await signedOut.setCredentials('two@example.invalid', 'fixture');
    assert.equal(signedOut.getAfterPlayback(), 'stop');
    assert.equal(signedOut.getShuffleReturnMode('shared'), null);
    assert.equal(signedOut.setShuffleReturnMode('shared', 0), true);
    assert.deepEqual(Object.keys(signedOut.getStationRecency()), []);
    signedOut.rememberStationPlayed('shared', night);
    assert.equal(signedOut.setAfterPlayback('radio'), true);
    signedOut.clearAll();
    assert.doesNotMatch(fs.readFileSync(reopen.file, 'utf8'), /@example\.invalid|fixture/i);
    const again = reopen();
    await again.setCredentials(' one@example.invalid ', 'new-password');
    assert.equal(again.getAfterPlayback(), 'return');
    assert.equal(again.getStationRecency().shared, morning);
    assert.equal(again.getShuffleReturnMode('shared'), 5);
    assert.equal(again.setShuffleReturnMode('shared', null), true);
    assert.equal(again.setAfterPlayback('invalid'), false);
    assert.equal(again.getAfterPlayback(), 'return');
    assert.equal(again.setAfterPlayback('stop'), true);
    again.forgetStationRecency('shared');
    again.clearAll();
    await again.setCredentials('two@example.invalid', 'fixture');
    assert.equal(again.getAfterPlayback(), 'radio');
    assert.equal(again.getStationRecency().shared, night);
    assert.equal(again.getShuffleReturnMode('shared'), 0);
    await again.setCredentials('one@example.invalid', 'fixture');
    assert.equal(reopen().getAfterPlayback(), 'stop');
    assert.equal(reopen().getShuffleReturnMode('shared'), null);
    assert.deepEqual(Object.keys(reopen().getStationRecency()), []);
});

test('upgrade keeps legacy playback fields under their recorded owners even on first sign-out', async t => {
    const reopen = setup(t);
    const time = '2026-10-07T20:00:00.000Z';
    fs.writeFileSync(reopen.file, JSON.stringify({
        credentials: { email: 'new@example.invalid' },
        afterPlayback: { account: 'One@example.invalid', choice: 'radio' },
        stationRecency: { account: 'two@example.invalid', playedAt: { A: time, B: 'bad date' } },
        shuffleReturnModes: { account: ' Three@Example.invalid ', modes: { A: 0, B: 5, C: -1, D: '5', E: 1.5 } }
    }));
    const cfg = reopen();
    assert.equal(cfg.getAfterPlayback(), 'stop');
    assert.equal(cfg.getShuffleReturnMode('A'), null);
    assert.deepEqual(Object.keys(cfg.getStationRecency()), []);
    cfg.clearAll();
    for (const file of [reopen.file, reopen.file + '.bak']) {
        assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /@example\.invalid|shuffleReturnModes/i);
    }
    const next = reopen();
    await next.setCredentials('one@example.invalid', 'fixture');
    assert.equal(next.getAfterPlayback(), 'radio');
    assert.deepEqual(Object.keys(next.getStationRecency()), []);
    await next.setCredentials('two@example.invalid', 'fixture');
    assert.equal(next.getAfterPlayback(), 'stop');
    assert.deepEqual({ ...next.getStationRecency() }, { A: time });
    assert.equal(next.getShuffleReturnMode('B'), null);
    await next.setCredentials('three@example.invalid', 'fixture');
    assert.equal(next.getShuffleReturnMode('A'), 0);
    assert.equal(next.getShuffleReturnMode('B'), 5);
    for (const id of ['C', 'D', 'E']) assert.equal(next.getShuffleReturnMode(id), null);
    assert.deepEqual(Object.keys(next.getStationRecency()), []);
});

test('an upgrade merges original modes without replacing newer saved choices or other playback settings', async t => {
    const reopen = setup(t);
    const account = 'test@example.invalid';
    const current = reopen();
    await current.setCredentials(account, 'fixture');
    current.setAfterPlayback('return');
    current.setShuffleReturnMode('A', 0);
    const data = JSON.parse(fs.readFileSync(reopen.file, 'utf8'));
    data.shuffleReturnModes = { account, modes: { A: 5, B: 1091989 } };
    fs.writeFileSync(reopen.file, JSON.stringify(data));
    const config = reopen();
    assert.equal(config.getShuffleReturnMode('A'), 0);
    assert.equal(config.getShuffleReturnMode('B'), 1091989);
    assert.equal(config.setShuffleReturnMode('B', null), true);
    config.clearAll();
    const next = reopen();
    await next.setCredentials(account, 'fixture');
    assert.equal(next.getShuffleReturnMode('A'), 0);
    assert.equal(next.getShuffleReturnMode('B'), null);
    assert.equal(next.getAfterPlayback(), 'return');
});

test('both legacy playback fields migrate together without losing later edits', async t => {
    const reopen = setup(t);
    const account = 'test@example.invalid';
    const time = '2026-10-07T20:00:00.000Z';
    fs.writeFileSync(reopen.file, JSON.stringify({
        credentials: { email: account }, afterPlayback: { account, choice: 'return' },
        stationRecency: { account, playedAt: { A: time } }
    }));
    const cfg = reopen();
    assert.equal(cfg.getAfterPlayback(), 'return');
    assert.deepEqual({ ...cfg.getStationRecency() }, { A: time });
    cfg.rememberStationPlayed('B', time);
    cfg.clearAll();
    const next = reopen();
    await next.setCredentials(account, 'fixture');
    assert.equal(next.getAfterPlayback(), 'return');
    assert.deepEqual({ ...next.getStationRecency() }, { A: time, B: time });
});

test('sign-out keeps local mixes and the active preset but clears login data', async t => {
    const reopen = setup(t);
    const cfg = reopen();
    const mix = {
        mode: 'custom', ids: ['A', 'B'], activePreset: 'Study', lastShuffle: 'preset:Weekend',
        presets: [{ name: 'Study', ids: ['A', 'B'] }, { name: 'Weekend', ids: ['C'] }]
    };
    await cfg.setCredentials('One@Example.invalid', 'fixture');
    cfg.setAuthToken('fixture-auth');
    cfg.setCsrfToken('fixture-csrf');
    cfg.setListenerId('fixture-listener');
    assert.equal(cfg.setLocalMix(mix), true);
    assert.deepEqual(structuredClone(reopen().getLocalMix()), mix);
    cfg.clearAll();
    const signedOut = reopen();
    assert.deepEqual(structuredClone(signedOut.getLocalMix()), { mode: 'pandora', ids: [] });
    assert.equal(signedOut.setLocalMix(mix), false);
    const disk = fs.readFileSync(reopen.file, 'utf8');
    assert.doesNotMatch(disk, /one@example\.invalid/i);
    const stored = JSON.parse(disk);
    for (const key of ['credentials', 'authToken', 'csrfToken', 'listenerId']) {
        assert.equal(stored[key], null);
    }
    await signedOut.setCredentials(' one@example.invalid ', 'new-password');
    assert.deepEqual(structuredClone(signedOut.getLocalMix()), mix);
});

test('switching accounts preserves independent shuffle sources, selections and deletions', async t => {
    const reopen = setup(t);
    const cfg = reopen();
    const first = { mode: 'custom', ids: ['A'], presets: [], activePreset: null };
    const second = { mode: 'pandora', ids: ['B'], presets: [{ name: 'Study', ids: ['B'] }], activePreset: null };
    await cfg.setCredentials('one@example.invalid', 'fixture');
    cfg.setLocalMix({ ...first, presets: [{ name: 'Study', ids: ['A'] }], activePreset: 'Study' });
    cfg.setLocalMix(first);
    cfg.clearAll();
    await cfg.setCredentials('two@example.invalid', 'fixture');
    assert.deepEqual(structuredClone(cfg.getLocalMix()), { mode: 'pandora', ids: [] });
    cfg.setLocalMix(second);
    cfg.clearAll();
    const restarted = reopen();
    await restarted.setCredentials('one@example.invalid', 'fixture');
    assert.deepEqual(structuredClone(restarted.getLocalMix()), first);
    restarted.clearAll();
    await restarted.setCredentials('two@example.invalid', 'fixture');
    assert.deepEqual(structuredClone(restarted.getLocalMix()), second);
});

test('the first sign-out after upgrading preserves existing mixes without saving them again', async t => {
    const reopen = setup(t);
    const account = 'original@example.invalid';
    const mix = { mode: 'custom', ids: ['A'], presets: [{ name: 'Study', ids: ['A'] }], activePreset: 'Study' };
    fs.writeFileSync(reopen.file, JSON.stringify({ credentials: { email: account }, localMix: { account, ...mix } }));
    const cfg = reopen();
    assert.deepEqual(structuredClone(cfg.getLocalMix()), mix);
    cfg.clearAll();
    assert.doesNotMatch(fs.readFileSync(reopen.file, 'utf8'), /original@example\.invalid/);
    const next = reopen();
    await next.setCredentials('other@example.invalid', 'fixture');
    assert.equal(next.getLocalMix().mode, 'pandora');
    next.setLocalMix({ mode: 'custom', ids: ['B'], presets: [], activePreset: null });
    next.clearAll();
    await next.setCredentials(account, 'fixture');
    assert.deepEqual(structuredClone(next.getLocalMix()), mix);
});

test('upgrading never assigns a previous login’s mix to the current account', async t => {
    const reopen = setup(t);
    const localMix = { account: 'one@example.invalid', mode: 'custom', ids: ['A'] };
    fs.writeFileSync(reopen.file, JSON.stringify({ credentials: { email: 'two@example.invalid' }, localMix }));
    const cfg = reopen();
    assert.deepEqual(structuredClone(cfg.getLocalMix()), { mode: 'pandora', ids: [] });
    cfg.clearAll();
    const restored = reopen();
    await restored.setCredentials(localMix.account, 'fixture');
    assert.deepEqual(Array.from(restored.getLocalMix().ids), ['A']);
});

test('a tune retained for shuffle can be recovered after restart by the same account', async t => {
    const reopen = setup(t);
    const config = reopen();
    await config.setCredentials('first@example.invalid', 'fixture');
    assert.equal(config.setShuffleReturnMode('station-1', 5), true);
    const restarted = reopen();
    assert.equal(restarted.getShuffleReturnMode('station-1'), 5);
    await restarted.setCredentials('second@example.invalid', 'fixture');
    assert.equal(restarted.getShuffleReturnMode('station-1'), null);
    await restarted.setCredentials('first@example.invalid', 'fixture');
    assert.equal(restarted.getShuffleReturnMode('station-1'), 5);
    assert.equal(restarted.setShuffleReturnMode('station-1', null), true);
    assert.equal(reopen().getShuffleReturnMode('station-1'), null);
});

test('a listening mode and a return to My Station survive restart without crossing accounts', async t => {
    const reopen = setup(t);
    const config = reopen();
    await config.setCredentials('first@example.invalid', 'fixture');
    const preset = { name: 'Fresh', ids: ['a'], tuneMode: 'Discovery' };
    const mix = { mode: 'custom', ids: ['a'], presets: [preset], activePreset: 'Fresh', tuneMode: 'Discovery' };
    assert.equal(config.setLocalMix(mix), true);
    assert.equal(config.setShuffleReturnMode('a', 0), true);
    const restarted = reopen();
    assert.deepEqual(structuredClone(restarted.getLocalMix()), mix);
    assert.equal(restarted.getShuffleReturnMode('a'), 0);
    await restarted.setCredentials('second@example.invalid', 'fixture');
    assert.equal(restarted.getLocalMix().tuneMode, undefined);
    assert.equal(restarted.getShuffleReturnMode('a'), null);
    await restarted.setCredentials('first@example.invalid', 'fixture');
    assert.equal(restarted.getShuffleReturnMode('a'), 0);
    assert.equal(restarted.setShuffleReturnMode('a', null), true);
    assert.equal(reopen().getShuffleReturnMode('a'), null);
});

test('smart choices follow each login and mix across restarts without song data', async t => {
    const reopen = setup(t);
    const cfg = reopen();
    await cfg.setCredentials('local@example.invalid', 'fixture');
    const smart = { preload: true, preferUnrated: true };
    const mix = { mode: 'custom', ids: ['a'], activePreset: 'New', smart, presets: [
        { name: 'New', ids: ['a'], smart }, { name: 'Other', ids: ['a'], smart: { avoidRecent: true } }
    ] };
    assert.equal(cfg.setLocalMix(mix), true);
    assert.deepEqual(structuredClone(reopen().getLocalMix()), mix);
    await cfg.setCredentials('second@example.invalid', 'fixture');
    assert.equal(reopen().getLocalMix().smart, undefined);
    await cfg.setCredentials('local@example.invalid', 'fixture');
    cfg.setLocalMix({ ...mix, mode: 'pandora' });
    assert.equal(reopen().getLocalMix().smart, undefined);
    assert.deepEqual(structuredClone(reopen().getLocalMix().presets), mix.presets);
});
