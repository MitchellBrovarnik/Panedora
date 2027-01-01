const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const tick = () => new Promise(resolve => setImmediate(resolve));
function modes(currentModeId = 0, extra = {}) {
    return { status: 'ready', available: true, currentModeId, changing: false, modes: [
        { id: 0, name: 'My Station', description: 'Your station.', available: true },
        { id: 1091989, name: 'Energy Boost', description: 'More energy <without markup>.', available: true },
        { id: 5, name: 'Artist Only', available: false, premiumOnly: true },
        { id: 987654, name: 'Curated <Mix>', available: true }
    ], ...extra };
}

function setup(t, { keyboard = false, updates } = {}) {
    const root = path.join(__dirname, '..');
    const dom = new JSDOM(fs.readFileSync(path.join(root, 'index.html'), 'utf8'), {
        url: 'https://panedora.test/', runScripts: 'outside-only', pretendToBeVisual: true
    });
    const { window } = dom;
    const images = [];
    window.Image = function () {
        const image = window.document.createElement('img');
        images.push(image);
        return image;
    };
    window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    window.HTMLDialogElement.prototype.close = function () { this.open = false; };
    const calls = [];
    const player = {
        getStationModes: async stationId => {
            calls.push(['get', stationId]);
            window.testUI.update({ stationModes: modes() });
            return { success: true };
        },
        resolveStreamConflict: async (id, takeOver) => {
            calls.push(['takeover', id, takeOver]);
            window.testUI.update({ streamPrompt: null });
            return { success: true };
        },
        setStationMode: async (stationId, modeId) => {
            calls.push(['set', stationId, modeId]);
            window.testUI.update({ stationModes: modes(modeId) });
            return { success: true };
        }
    };
    const events = {};
    window.api = { player, window: {}, content: {}, updates };
    let shortcuts;
    if (keyboard) {
        const { KeyboardShortcuts } = require('../keyboard-shortcuts');
        shortcuts = new KeyboardShortcuts({
            saved: null, save: () => true, execute() {},
            update: value => events.ShortcutSettings?.(value),
            globalShortcut: { register: () => true, unregister() {} }
        });
        window.api.platform = 'win32';
        window.api.shortcuts = {
            get: async () => shortcuts.status(),
            record: async action => shortcuts.record(action),
            capture: async (action, input) => shortcuts.capture(action, input),
            clear: async action => shortcuts.clear(action),
            setBackground: async value => shortcuts.setBackground(value),
            onSettings: listener => { events.ShortcutSettings = listener; },
            onAction() {}
        };
    }
    window.api.discord = {
        onStatus: listener => { events.DiscordStatus = listener; },
        getStatus: async () => ({ enabled: false, configured: true, status: 'disabled' }),
        setEnabled: async enabled => ({ enabled, configured: true, status: enabled ? 'idle' : 'disabled' }),
        reportPlayback() {}
    };
    for (const name of ['State', 'Collection', 'SearchResults', 'LoginStatus', 'MiniMode', 'Error', 'UpdateNotice']) {
        window.api['on' + name] = listener => { events[name] = listener; };
    }
    window.eval(fs.readFileSync(path.join(root, 'components.js'), 'utf8') + '\n' +
        fs.readFileSync(path.join(root, 'radio-home.js'), 'utf8') + '\n' +
        fs.readFileSync(path.join(root, 'renderer.js'), 'utf8') + `
        document.removeEventListener('DOMContentLoaded', init);
        window.testUI = { state: AppState, syncLyrics, update: updatePlayerUI, render: renderPage, renderStations: renderStationsList,
            checkUpdates: checkForUpdateNotice, openRemoval: openStationRemoval, closeRemoval: closeStationRemoval };
        initEventListeners();
        initAPIListeners();
    `);
    const ui = window.testUI;
    ui.state.isLoggedIn = true;
    ui.state.isLoading = false;
    ui.update({
        playbackGeneration: 1,
        stationId: 'station-1', stationName: 'Fixture Radio', track: 'Current Song',
        trackToken: 'current', feedback: 'thumbUp', isPlaying: true,
        stationModes: { status: 'idle' }
    });
    ui.render('home');
    t.after(() => window.close());
    const node = id => window.document.getElementById(id);
    const open = () => node('now-playing-art').click();
    const select = value => {
        node('np-mode-select').click();
        node('np-mode-option-' + value).click();
    };
    return { window, ui, player, calls, node, open, select, events, images, shortcuts };
}

test('a failed sign-out shows a persistent warning and lets the listener retry from the login page', async t => {
    const { window, events, node, ui } = setup(t);
    let attempts = 0;
    window.api.auth = { logout: async () => {
        events.LoginStatus({ isLoggedIn: false, signOutUnsaved: ++attempts === 1 });
        return { success: attempts > 1 };
    } };
    node('logout-btn').click();
    await tick();
    assert.match(node('page-content').querySelector('[role="alert"]').textContent, /saved login.*restart/s);
    ui.render('home');
    node('retry-sign-out').click();
    await tick();
    assert.equal(attempts, 2);
    assert.ok(!node('retry-sign-out'));
    assert.ok(node('login-form'));
});

test('unsaved setting changes offer Retry Save without replacing a more urgent login warning', async t => {
    const { events, node, window, ui } = setup(t);
    const warning = node('profile-warning');
    const initial = warning.querySelector('p').textContent;
    const pending = { preferenceUnsaved: true, message: 'Could not save the volume.' };
    events.Error(pending);
    ui.render('settings');
    assert.equal(warning.hidden, false);
    assert.match(warning.querySelector('p').textContent, /settings/);
    window.api.auth = { retrySave: async () => true };
    node('retry-profile-save').click();
    await tick();
    assert.equal(warning.hidden, true);
    events.LoginStatus({ isLoggedIn: true, profileUnsaved: true });
    events.Error(pending);
    assert.equal(warning.querySelector('p').textContent, initial);
    events.LoginStatus({ isLoggedIn: false });
    events.Error(pending);
    assert.equal(warning.hidden, true);
});

test('profile recovery is explained before login and unsaved sign-ins offer a persistent retry', async t => {
    const { events, node, window, ui } = setup(t);
    events.LoginStatus({ isLoggedIn: false, profileDamaged: true });
    assert.match(node('page-content').querySelector('[role=alert]').textContent, /damaged.*fresh profile/);
    events.LoginStatus({ isLoggedIn: true, profileUnsaved: true });
    assert.equal(node('profile-warning').hidden, false);
    let attempts = 0;
    window.api.auth = { retrySave: async () => ++attempts === 2 };
    node('retry-profile-save').click();
    await tick();
    ui.render('home');
    assert.equal(node('profile-warning').hidden, false);
    node('retry-profile-save').click();
    await tick();
    assert.equal(node('profile-warning').hidden, true);
    assert.equal(ui.state.isLoggedIn, true);
});

test('shortcut settings show media defaults and record DOM keys with feedback beside the active control', async t => {
    const s = setup(t, { keyboard: true });
    await tick();
    s.ui.render('settings');
    const button = action => s.window.document.querySelector(`[data-record-shortcut="${action}"]`);
    const help = action => s.window.document.querySelector(`[data-shortcut-recording="${action}"]`);
    const key = (type, options) => s.window.document.dispatchEvent(new s.window.KeyboardEvent(type,
        { key: 'k', code: 'KeyK', bubbles: true, cancelable: true, ...options }));
    assert.match(s.window.document.querySelector('[data-default-shortcut="toggle"]').textContent, /Media Play\/Pause.*Default/);
    assert.match(s.window.document.querySelector('[data-default-shortcut="next"]').textContent, /Media Next Track.*Default/);
    assert.match(s.window.document.querySelector('[data-default-shortcut="prev"]').textContent, /Media Previous Track.*Default/);
    assert.deepEqual(s.shortcuts.status().bindings, {});
    assert.equal(button('thumbUp').textContent, 'Add custom shortcut');
    button('thumbUp').click(); await tick();
    key('keydown'); await tick();
    assert.equal(help('thumbUp').hidden, false);
    assert.match(help('thumbUp').textContent, /function key|Ctrl/);
    key('keydown', { ctrlKey: true, altKey: true }); await tick();
    assert.deepEqual(s.shortcuts.status().bindings, {}, 'Recording must wait for the key release');
    assert.match(help('thumbUp').textContent, /Release/);
    key('keyup', { ctrlKey: true, altKey: true }); await tick();
    key('keyup', { key: 'Control', code: 'ControlLeft' }); await tick();
    assert.equal(s.shortcuts.status().bindings.thumbUp, 'Ctrl+Alt+K');
    assert.equal(button('thumbUp').textContent, 'Ctrl + Alt + K');
    assert.equal(s.window.document.querySelector('.error-toast'), null);
    button('next').click(); await tick();
    key('keydown', { key: 'Escape', code: 'Escape' }); await tick();
    assert.equal(s.shortcuts.status().recording, null);
    assert.match(s.window.document.querySelector('[data-default-shortcut="next"]').textContent, /Default/);
});

test('Discord setting is opt-in, accessible, reflects live status, and handles unavailable builds', async t => {
    const s = setup(t);
    await tick(); s.ui.render('settings');
    const toggle = s.node('discord-sharing-toggle');
    assert.equal(toggle.checked, false);
    assert.equal(toggle.disabled, false);
    assert.equal(toggle.getAttribute('role'), 'switch');
    toggle.click(); await tick();
    assert.equal(toggle.checked, true);
    assert.match(s.node('discord-sharing-status').textContent, /Ready/);
    s.events.DiscordStatus({ enabled: true, configured: true, status: 'connected' });
    assert.match(s.node('discord-sharing-status').textContent, /Connected/);
    assert.equal(s.node('discord-sharing-toggle'), toggle, 'Status updates preserve the focused control');
    s.events.DiscordStatus({ enabled: false, configured: false, status: 'unconfigured' });
    assert.equal(toggle.disabled, true);
    assert.match(s.node('discord-sharing-status').textContent, /not configured/);
});

test('Discord setting recovers from a failed save without changing the saved choice', async t => {
    const s = setup(t); await tick(); s.ui.render('settings');
    s.window.api.discord.setEnabled = async () => { throw new Error('IPC failed'); };
    s.node('discord-sharing-toggle').click(); await tick();
    assert.equal(s.node('discord-sharing-toggle').checked, false);
    assert.equal(s.node('discord-sharing-toggle').disabled, false);
    assert.match(s.window.document.querySelector('.error-toast').textContent, /Could not save Discord/);
});

test('player artwork loads directly without a probe or placeholder between valid covers', t => {
    const s = setup(t);
    s.ui.update({ coverArt: 'https://fixture.invalid/large.jpg', coverArtSources: ['https://fixture.invalid/small.jpg'] });
    s.open();
    for (const id of ['now-playing-art', 'np-large-art']) assert.equal(s.node(id).src, 'https://fixture.invalid/large.jpg');
    assert.equal(s.images.length, 0, 'The visible images load the cover without waiting for invisible probes');
    const changes = [];
    const observer = new s.window.MutationObserver(() => {});
    for (const id of ['now-playing-art', 'np-large-art']) {
        observer.observe(s.node(id), { attributes: true, attributeFilter: ['src'], attributeOldValue: true });
    }
    s.ui.update({ trackToken: 'next', coverArt: 'https://fixture.invalid/next.jpg', coverArtSources: [] });
    changes.push(...observer.takeRecords());
    assert.equal(changes.length, 2, 'Only one source assignment per visible player');
    assert.ok(changes.every(change => change.oldValue === 'https://fixture.invalid/large.jpg'));
    for (const id of ['now-playing-art', 'np-large-art']) assert.equal(s.node(id).src, 'https://fixture.invalid/next.jpg');
    s.ui.update({ isPlaying: false, feedback: 'thumbUp' });
    s.ui.update({ trackToken: 'same-album', playbackGeneration: 2, coverArt: 'https://fixture.invalid/next.jpg', coverArtSources: [] });
    assert.equal(observer.takeRecords().length, 0, 'Partial updates and another song with the same cover preserve the image');
    s.ui.update({ trackToken: 'no-art', coverArt: null, coverArtSources: [] });
    for (const id of ['now-playing-art', 'np-large-art']) assert.match(s.node(id).src, /^data:image\/svg/);
    observer.disconnect();
});

test('failed covers try supplied sizes and late failures cannot replace a newer cover', t => {
    const s = setup(t);
    s.ui.update({ coverArt: 'https://fixture.invalid/large.jpg', coverArtSources: ['https://fixture.invalid/small.jpg'] });
    const image = s.node('now-playing-art');
    Object.defineProperty(image, 'complete', { configurable: true, value: true });
    Object.defineProperty(image, 'naturalWidth', { configurable: true, value: 0 });
    const failedLarge = image.onerror;
    failedLarge();
    assert.equal(image.src, 'https://fixture.invalid/small.jpg');
    const failedSmall = image.onerror;
    failedLarge();
    assert.equal(image.src, 'https://fixture.invalid/small.jpg', 'An old attempt cannot fail the next size');
    Object.defineProperty(image, 'naturalWidth', { configurable: true, value: 500 });
    s.open();
    assert.equal(s.node('np-large-art').src, image.src, 'Expanding the player reuses the working cover');
    s.ui.update({ trackToken: 'next', coverArt: 'https://fixture.invalid/next.jpg', coverArtSources: [] });
    failedSmall();
    for (const id of ['now-playing-art', 'np-large-art']) assert.equal(s.node(id).src, 'https://fixture.invalid/next.jpg');
    image.onerror();
    assert.equal(image.src, 'https://fixture.invalid/next.jpg', 'A delayed error cannot replace a successfully loaded image');
});

test('a transient artwork failure retries once and repeated failures do not loop', t => {
    const s = setup(t);
    const retries = [];
    const setTimer = s.window.setTimeout.bind(s.window);
    s.window.setTimeout = (callback, delay) => {
        if (delay === 1000) { retries.push(callback); return 12345; }
        return setTimer(callback, delay);
    };
    s.ui.update({ coverArt: 'https://fixture.invalid/transient.jpg' });
    const image = s.node('now-playing-art');
    Object.defineProperty(image, 'complete', { configurable: true, value: true });
    Object.defineProperty(image, 'naturalWidth', { configurable: true, value: 0 });
    image.onerror();
    assert.equal(retries.length, 1);
    assert.match(image.src, /^data:image\/svg/);
    retries[0]();
    assert.equal(image.src, 'https://fixture.invalid/transient.jpg');
    image.onerror();
    s.ui.update({ isPlaying: false });
    assert.equal(retries.length, 1);
    assert.match(image.src, /^data:image\/svg/);
    s.ui.update({ trackToken: 'same-cover', coverArt: 'https://fixture.invalid/transient.jpg', coverArtSources: [] });
    assert.equal(image.src, 'https://fixture.invalid/transient.jpg', 'A new song can retry the same cover after a complete failure');
    image.onerror();
    assert.equal(retries.length, 2);
    s.ui.update({ trackToken: 'new-song', coverArt: 'https://fixture.invalid/new.jpg', coverArtSources: [] });
    retries.forEach(callback => callback());
    assert.equal(image.src, 'https://fixture.invalid/new.jpg', 'An old retry cannot restore a skipped cover');
});

function artworkClock(s) {
    let now = 0;
    let id = 100000;
    const timers = new Map();
    const setTimer = s.window.setTimeout.bind(s.window);
    const clearTimer = s.window.clearTimeout.bind(s.window);
    s.window.setTimeout = (callback, delay) => {
        if (![1000, 5000].includes(delay)) return setTimer(callback, delay);
        const next = ++id;
        timers.set(next, { callback, at: now + delay });
        return next;
    };
    s.window.clearTimeout = timer => timers.delete(timer) || clearTimer(timer);
    return {
        timers,
        advance(ms) {
            const end = now + ms;
            for (let guard = 0; guard < 100; guard++) {
                const due = [...timers].filter(([, timer]) => timer.at <= end)
                    .sort((a, b) => a[1].at - b[1].at)[0];
                if (!due) { now = end; return; }
                timers.delete(due[0]);
                now = due[1].at;
                due[1].callback();
            }
            assert.fail('Artwork recovery must be bounded');
        }
    };
}

function artworkStatus(s, image, complete, width) {
    Object.defineProperty(image, 'complete', { configurable: true, value: complete });
    Object.defineProperty(image, 'naturalWidth', { configurable: true, value: width });
    if (complete && width) image.dispatchEvent(new s.window.Event('load'));
}

test('history reuses a cover recovered during playback in both initial and live renders', t => {
    for (const alreadyOpen of [false, true]) {
        const s = setup(t);
        const sources = ['https://fixture.invalid/missing.jpg', 'https://fixture.invalid/working.jpg'];
        const previous = { trackToken: 'previous', songTitle: 'Previous song', coverArt: sources[0], coverArtSources: sources };
        s.ui.update({ ...previous, track: previous.songTitle });
        const playing = s.node('now-playing-art');
        artworkStatus(s, playing, true, 0);
        playing.dispatchEvent(new s.window.Event('error'));
        assert.equal(playing.src, sources[1]);
        artworkStatus(s, playing, true, 500);
        if (alreadyOpen) s.open();
        const history = [previous, { trackToken: 'next', songTitle: 'Next song' }];
        s.ui.update({ trackToken: 'next', track: 'Next song', coverArt: null, coverArtSources: [], history });
        if (!alreadyOpen) s.open();
        const thumbnail = () => s.window.document.querySelector('.history-art');
        assert.equal(thumbnail().src, sources[1], 'History starts with the size that actually loaded, not the failed original');
        assert.equal(s.window.document.querySelectorAll('.history-art').length, 1, 'The current song stays out of history');
        s.ui.update({ history });
        assert.equal(thumbnail().src, sources[1], 'Subsequent history refreshes keep the working URL');
        s.ui.render('home');
        s.open();
        assert.equal(thumbnail().src, sources[1], 'Leaving and reopening the page preserves the recovered source');
    }
});

test('history recovers stalled and failed artwork without a previously loaded player image', t => {
    for (const failure of ['error', 'timeout']) {
        const s = setup(t);
        const clock = artworkClock(s);
        const sources = ['https://fixture.invalid/large.jpg', 'https://fixture.invalid/small.jpg'];
        const history = [{ trackToken: 'previous', songTitle: 'Previous song', coverArt: sources[0], coverArtSources: sources }];
        s.ui.update({ history });
        s.open();
        const image = s.window.document.querySelector('.history-art');
        assert.equal(image.src, sources[0]);
        if (failure === 'error') {
            artworkStatus(s, image, true, 0);
            image.dispatchEvent(new s.window.Event('error'));
        } else clock.advance(5000);
        assert.equal(image.src, sources[1], 'History tries another supplied size instead of staying blank');
        artworkStatus(s, image, true, 500);
        clock.advance(60000);
        assert.equal(clock.timers.size, 0);
        s.ui.update({ history });
        assert.equal(s.window.document.querySelector('.history-art').src, sources[1]);
    }
});

test('history uses a placeholder for absent art and bounds retries for unavailable covers', t => {
    const s = setup(t);
    const clock = artworkClock(s);
    const history = [
        { trackToken: 'missing', coverArt: null },
        { trackToken: 'unavailable', coverArt: 'https://fixture.invalid/unavailable.jpg' }
    ];
    s.ui.update({ history });
    s.open();
    const images = [...s.window.document.querySelectorAll('.history-art')];
    clock.advance(60000);
    assert.ok(images.every(image => image.src.startsWith('data:image/svg')));
    assert.equal(clock.timers.size, 0, 'Unavailable history images stop retrying');
});

test('a previously working history size can fail without skipping the other supplied sizes', t => {
    const s = setup(t);
    const sources = ['https://fixture.invalid/large.jpg', 'https://fixture.invalid/medium.jpg', 'https://fixture.invalid/small.jpg'];
    const previous = { trackToken: 'previous', coverArt: sources[0], coverArtSources: sources };
    s.ui.update(previous);
    const playing = s.node('now-playing-art');
    artworkStatus(s, playing, true, 0);
    playing.dispatchEvent(new s.window.Event('error'));
    playing.dispatchEvent(new s.window.Event('error'));
    artworkStatus(s, playing, true, 150);
    s.ui.update({ trackToken: 'next', history: [previous] });
    s.open();
    const image = s.window.document.querySelector('.history-art');
    assert.equal(image.src, sources[2]);
    artworkStatus(s, image, true, 0);
    image.dispatchEvent(new s.window.Event('error'));
    assert.equal(image.src, sources[0]);
    image.dispatchEvent(new s.window.Event('error'));
    assert.equal(image.src, sources[1]);
    artworkStatus(s, image, true, 300);
    s.ui.update({ history: [previous] });
    assert.equal(s.window.document.querySelector('.history-art').src, sources[1]);
});

test('stalled covers fall back in both players without a network error event', t => {
    const s = setup(t);
    const clock = artworkClock(s);
    s.ui.update({ coverArt: 'https://fixture.invalid/old.jpg' });
    s.open();
    const images = ['now-playing-art', 'np-large-art'].map(s.node);
    images.forEach(image => artworkStatus(s, image, true, 500));
    s.ui.update({ trackToken: 'next', coverArt: 'https://fixture.invalid/stalled.jpg',
        coverArtSources: ['https://fixture.invalid/working.jpg'] });
    // A browser can still expose the previous bitmap's width while its new
    // image request is pending. Width alone must not cancel the deadline.
    images.forEach(image => artworkStatus(s, image, false, 500));
    clock.advance(4999);
    for (const image of images) assert.equal(image.src, 'https://fixture.invalid/stalled.jpg');
    clock.advance(1);
    for (const image of images) assert.equal(image.src, 'https://fixture.invalid/working.jpg');
    images.forEach(image => artworkStatus(s, image, true, 500));
    clock.advance(60000);
    for (const image of images) assert.equal(image.src, 'https://fixture.invalid/working.jpg');
    assert.equal(clock.timers.size, 0, 'Successful images cancel their load deadlines');
});

test('stalled artwork retries once, clears obsolete art, and cannot loop', t => {
    const s = setup(t);
    const clock = artworkClock(s);
    s.ui.update({ coverArt: 'https://fixture.invalid/stalled.jpg' });
    const image = s.node('now-playing-art');
    clock.advance(5000);
    assert.match(image.src, /^data:image\/svg/, 'An expired request clears the previous song bitmap');
    clock.advance(1000);
    assert.equal(image.src, 'https://fixture.invalid/stalled.jpg');
    clock.advance(5000);
    assert.match(image.src, /^data:image\/svg/);
    clock.advance(60000);
    assert.equal(clock.timers.size, 0);
    s.ui.update({ isPlaying: false });
    assert.match(image.src, /^data:image\/svg/);
    s.ui.update({ trackToken: 'later-song', coverArt: 'https://fixture.invalid/stalled.jpg' });
    assert.equal(image.src, 'https://fixture.invalid/stalled.jpg', 'A later song may retry an exhausted cover');
});

test('late artwork deadlines cannot replace a skipped song or clear a loaded cover', t => {
    const s = setup(t);
    const clock = artworkClock(s);
    s.ui.update({ coverArt: 'https://fixture.invalid/stalled.jpg' });
    const deadlines = [...clock.timers.values()].map(timer => timer.callback);
    assert.equal(deadlines.length, 1);
    s.ui.update({ trackToken: 'next', coverArt: 'https://fixture.invalid/new.jpg' });
    const image = s.node('now-playing-art');
    artworkStatus(s, image, true, 500);
    deadlines.forEach(callback => callback());
    clock.advance(60000);
    assert.equal(image.src, 'https://fixture.invalid/new.jpg');
    assert.equal(clock.timers.size, 0);
});

test('queued artwork warms at most two distinct upcoming covers without blocking the current cover', t => {
    const s = setup(t);
    const upcoming = ['https://fixture.invalid/next.jpg', 'https://fixture.invalid/third.jpg', 'https://fixture.invalid/fourth.jpg'];
    s.ui.update({ coverArt: 'https://fixture.invalid/current.jpg', upcomingArtwork: [upcoming[0], upcoming[0], upcoming[1], upcoming[2]] });
    assert.equal(s.node('now-playing-art').src, 'https://fixture.invalid/current.jpg');
    assert.deepEqual(s.images.map(image => image.src), upcoming.slice(0, 2));
    assert.ok(s.images.every(image => image.fetchPriority === 'low'));
    s.ui.update({ isPlaying: false });
    assert.equal(s.images.length, 2, 'Ordinary state updates reuse the existing warm requests');
    const first = s.images[0];
    s.ui.update({ trackToken: 'next', coverArt: upcoming[0], upcomingArtwork: upcoming.slice(1) });
    assert.equal(first.src, upcoming[0], 'Promotion to the current song must not abort its in-flight cover');
    assert.equal(s.images.length, 3);
    s.ui.update({ trackToken: null, coverArt: null, upcomingArtwork: [] });
    assert.ok(s.images.every(image => image.getAttribute('src') === ''), 'Clearing playback cancels retained background covers');
});

test('a stalled queued cover loads its fallback before promotion in mini mode', t => {
    const s = setup(t);
    const clock = artworkClock(s);
    const sources = ['https://fixture.invalid/queued-large.jpg', 'https://fixture.invalid/queued-small.jpg'];
    s.events.MiniMode({ isMini: true });
    s.ui.update({ coverArt: 'https://fixture.invalid/current.jpg', upcomingArtwork: [sources] });
    artworkStatus(s, s.node('now-playing-art'), true, 500);
    const queued = s.images[0];
    assert.ok(queued, 'The next cover starts while the current song is playing');
    const lateError = queued.onerror;
    clock.advance(5000);
    assert.equal(queued.src, sources[1], 'A stalled preload falls back before the song transition');
    artworkStatus(s, queued, true, 500);
    s.ui.update({ trackToken: 'next', coverArt: sources[0], coverArtSources: sources, upcomingArtwork: [] });
    assert.equal(s.node('now-playing-art'), queued, 'Reuse the loaded image itself, including non-cacheable responses');
    assert.equal(queued.src, sources[1]);
    assert.equal(queued.className, 'now-playing-art');
    assert.equal(queued.alt, 'Album art');
    lateError();
    clock.advance(60000);
    assert.equal(queued.src, sources[1], 'A late callback cannot undo the prepared fallback');
    s.events.MiniMode({ isMini: false });
    s.open();
    assert.equal(s.ui.state.currentPage, 'nowplaying', 'Clicking a promoted cover still opens the full player');
    assert.equal(s.node('np-large-art').src, sources[1]);
});

test('queued errors recover early and obsolete preload callbacks cannot restore old art', t => {
    const s = setup(t);
    const clock = artworkClock(s);
    const sources = ['https://fixture.invalid/missing.jpg', 'https://fixture.invalid/ready.jpg'];
    s.ui.update({ upcomingArtwork: [sources] });
    const queued = s.images[0];
    assert.ok(queued);
    artworkStatus(s, queued, true, 0);
    queued.onerror();
    assert.equal(queued.src, sources[1]);
    const lateLoad = queued.onload;
    s.ui.update({ playbackGeneration: 2, trackToken: 'other', coverArt: 'https://fixture.invalid/other.jpg', upcomingArtwork: [] });
    artworkStatus(s, s.node('now-playing-art'), true, 500);
    artworkStatus(s, queued, true, 500);
    lateLoad();
    clock.advance(60000);
    assert.equal(s.node('now-playing-art').src, 'https://fixture.invalid/other.jpg');
    assert.equal(queued.getAttribute('src'), '');
    assert.equal(clock.timers.size, 0);
});

test('a preload finishing after the song changes replaces the pending mini cover immediately', t => {
    const s = setup(t);
    const clock = artworkClock(s);
    const url = 'https://fixture.invalid/late-ready.jpg';
    s.ui.update({ upcomingArtwork: [url] });
    const queued = s.images[0];
    s.events.MiniMode({ isMini: true });
    s.ui.update({ trackToken: 'next', coverArt: url, upcomingArtwork: [] });
    const pending = s.node('now-playing-art');
    const lateDeadline = [...clock.timers.values()].map(timer => timer.callback);
    artworkStatus(s, queued, true, 500);
    assert.equal(s.node('now-playing-art'), queued);
    assert.equal(pending.isConnected, false);
    lateDeadline.forEach(callback => callback());
    clock.advance(60000);
    assert.equal(queued.src, url);
    assert.equal(clock.timers.size, 0);
});

test('What’s new defers in mini mode and behind other dialogs, then shows once without a Settings replay', async t => {
    let shown = 0;
    const s = setup(t, { updates: { whatsNewShown: async () => shown++, releaseNotes: async () => false } });
    const dialog = s.node('whats-new');
    s.events.MiniMode({ isMini: true });
    s.events.LoginStatus({ isLoggedIn: true, whatsNew: { version: '2.1.0', pending: true } });
    assert.equal(dialog.open, false);
    s.ui.update({ streamPrompt: { id: 1, pending: false } });
    s.events.MiniMode({ isMini: false });
    assert.equal(dialog.open, false);
    assert.equal(shown, 0);
    s.ui.update({ streamPrompt: null });
    s.node('stream-conflict-dialog').dispatchEvent(new s.window.Event('close'));
    assert.equal(dialog.open, true);
    assert.equal(dialog.querySelector('.release-version').textContent, 'v2.1.0');
    const highlights = dialog.querySelector('.release-body');
    assert.match(highlights.querySelector('li').textContent, /Preload next station/);
    for (const text of ['Edit mix', 'Weighted', '1×', '2×', '3×', 'Snooze', 'Remember progress', 'AppImage']) {
        assert.ok(highlights.textContent.includes(text), text);
    }
    assert.equal(highlights.querySelector('details').open, false);
    assert.equal(shown, 0);
    dialog.querySelector('.release-notes').click();
    await tick();
    assert.equal(dialog.querySelector('.release-error').hidden, false);
    dialog.querySelector('.release-done').click();
    assert.equal(dialog.open, false);
    s.events.LoginStatus({ isLoggedIn: true, appVersion: '2.1.0', whatsNew: { version: '2.1.0', pending: false } });
    s.ui.render('settings');
    assert.equal(s.node('show-whats-new'), null);
    assert.equal(dialog.open, false);
    assert.equal(shown, 1);
    assert.equal(s.ui.state.playerState.isPlaying, true);
    assert.equal(s.ui.state.currentPage, 'settings');
});

function upgradeHome(t, savedLayout) {
    const s = setup(t, { updates: { whatsNewShown: async () => {} } });
    if (savedLayout) s.window.localStorage.setItem('panedora-home-layout', savedLayout);
    s.events.LoginStatus({ isLoggedIn: true, appVersion: '2.1.0', historyKey: 'listener',
        whatsNew: { version: '2.1.0', pending: true } });
    assert.ok(s.node('whats-new').open);
    return s;
}

test('Exit preview returns to What’s new without changing playback or the saved layout', t => {
    const { window, node, ui, events } = upgradeHome(t);
    const layout = () => window.localStorage.getItem('panedora-home-layout');
    assert.equal(node('try-new-home').hidden, false);
    node('try-new-home').click();
    assert.equal(node('whats-new').open, false);
    assert.equal(layout(), null);
    assert.equal(window.document.activeElement, node('exit-home-preview'));
    events.Collection([{ id: 'station-1', name: 'Fixture Radio' }]);
    assert.equal(node('radio-home').querySelector('h1').textContent, 'Fixture Radio');
    node('radio-home').querySelector('.radio-sleeve').click();
    assert.ok(window.document.querySelector('.radio-player'));
    node('np-back-btn').click();
    assert.ok(node('exit-home-preview'));
    node('exit-home-preview').click();
    assert.ok(node('home-recent'));
    assert.equal(node('radio-home'), null);
    assert.equal(layout(), null);
    assert.equal(ui.state.playerState.trackToken, 'current');
    assert.equal(ui.state.playerState.isPlaying, true);
    assert.equal(node('whats-new').open, true);
    assert.equal(node('try-new-home').hidden, false);
});

test('fresh profiles start on New Home and remember an explicit Classic choice across logins', async t => {
    const { node, events, ui, window } = setup(t);
    const login = () => events.LoginStatus({ isLoggedIn: true, defaultHomeLayout: 'radio', historyKey: 'listener' });
    login();
    assert.ok(node('radio-home'));
    assert.equal(node('use-new-home'), null);
    assert.equal(node('whats-new').open, false);
    ui.render('settings');
    assert.equal(node('home-layout').value, 'radio');
    node('home-layout').click();
    node('home-layout-menu').querySelector('[value=classic]').click();
    events.LoginStatus({ isLoggedIn: false });
    login();
    assert.ok(node('home-recent'));
    assert.equal(window.localStorage.getItem('panedora-home-layout'), 'classic');
    window.Element.prototype.getAnimations = () => [];
    window.visualizer = { stop() {} };
    ui.render('settings');
    node('settings-appearance').querySelector('.settings-reset').click();
    assert.match(node('settings-confirm').textContent, /Restore New Home/);
    node('settings-restore').click();
    await tick();
    assert.equal(node('home-layout').value, 'radio');
    ui.render('home');
    assert.ok(node('radio-home'));
});

test('Use New Home saves the preview in place and acknowledges the update once', t => {
    let shown = 0;
    const { node, events, window, ui } = setup(t, { updates: { whatsNewShown: async () => shown++ } });
    const login = () => events.LoginStatus({ isLoggedIn: true, defaultHomeLayout: 'classic',
        whatsNew: { version: '2.1.0', pending: !shown } });
    login();
    node('try-new-home').click();
    const home = node('radio-home');
    assert.equal(shown, 0);
    node('use-new-home').click();
    assert.equal(node('radio-home'), home);
    assert.equal(node('exit-home-preview'), null);
    assert.equal(node('use-new-home'), null);
    assert.equal(window.localStorage.getItem('panedora-home-layout'), 'radio');
    assert.equal(ui.state.playerState.trackToken, 'current');
    assert.equal(shown, 1);
    events.LoginStatus({ isLoggedIn: false });
    login();
    assert.ok(node('radio-home'));
    assert.equal(node('whats-new').open, false);
    assert.equal(node('exit-home-preview'), null);
});

test('Got it acknowledges the update after repeated previews and mini mode', t => {
    let acknowledgements = 0;
    const { node, events, window } = setup(t, { updates: { whatsNewShown: async () => acknowledgements++ } });
    const dialog = node('whats-new');
    const login = () => events.LoginStatus({ isLoggedIn: true, whatsNew: { version: '2.1.0', pending: !acknowledgements } });
    login();
    dialog.querySelector('.release-body').scrollTop = 12;
    for (let i = 0; i < 2; i++) {
        node('try-new-home').click();
        dialog.dispatchEvent(new window.Event('close'));
        window.document.dispatchEvent(new window.Event('visibilitychange'));
        assert.equal(dialog.open, false);
        node('exit-home-preview').click();
        assert.equal(dialog.open, true);
        assert.equal(dialog.querySelector('.release-body').scrollTop, 12);
    }
    events.MiniMode({ isMini: true });
    assert.equal(dialog.open, false);
    events.MiniMode({ isMini: false });
    assert.equal(dialog.open, true);
    assert.equal(acknowledgements, 0);
    dialog.querySelector('.release-done').click();
    assert.equal(acknowledgements, 1);
    assert.equal(dialog.open, false);
    dialog.dispatchEvent(new window.Event('close'));
    window.document.dispatchEvent(new window.Event('visibilitychange'));
    login();
    assert.equal(dialog.open, false);
});

test('Escape dismisses menus first and does not exit a preview behind the mini player', async t => {
    const { window, node, events } = upgradeHome(t);
    const escape = () => window.document.activeElement.dispatchEvent(
        new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    window.api.content.getMix = async () => ({ mode: 'pandora', ids: [], presets: [] });
    events.Collection([{ id: 'station-1', name: 'Fixture Radio' }]);
    node('try-new-home').click();
    await tick();
    node('radio-mix').click();
    assert.equal(node('radio-mix-menu').hidden, false);
    escape();
    assert.equal(node('radio-mix-menu').hidden, true);
    events.MiniMode({ isMini: true });
    escape();
    events.MiniMode({ isMini: false });
    assert.ok(node('exit-home-preview'));
    assert.equal(node('whats-new').open, false);
    assert.equal(escape(), false, 'Esc must not cancel the reopened dialog');
    assert.ok(node('home-recent'));
    assert.equal(node('whats-new').open, true);
});

test('preview leaves Classic selected in Settings until the user chooses New Home', t => {
    const { window, node, ui } = upgradeHome(t, 'classic');
    node('try-new-home').click();
    ui.render('settings');
    assert.equal(node('home-layout').value, 'classic');
    assert.equal(window.localStorage.getItem('panedora-home-layout'), 'classic');
    node('home-layout').click();
    node('home-layout-menu').querySelector('[value=radio]').click();
    ui.render('home');
    assert.ok(node('radio-home'));
    assert.equal(node('exit-home-preview'), null);
    assert.equal(window.localStorage.getItem('panedora-home-layout'), 'radio');
});

test('choosing Classic again or resetting Appearance ends the temporary preview', async t => {
    for (const reset of [false, true]) {
        const { window, node, ui } = upgradeHome(t);
        window.Element.prototype.getAnimations = () => [];
        window.visualizer = { stop() {} };
        node('try-new-home').click();
        ui.render('settings');
        if (reset) {
            node('settings-appearance').querySelector('.settings-reset').click();
            node('settings-restore').click();
            await tick();
        } else {
            node('home-layout').click();
            node('home-layout-menu').querySelector('[value=classic]').click();
        }
        ui.render('home');
        assert.ok(node('home-recent'));
        assert.equal(window.localStorage.getItem('panedora-home-layout'), null);
    }
});

test('preview ends at sign-out and never replaces a saved New Home layout', t => {
    const s = upgradeHome(t);
    s.node('try-new-home').click();
    s.events.LoginStatus({ isLoggedIn: false });
    s.events.LoginStatus({ isLoggedIn: true, historyKey: 'other' });
    assert.ok(s.node('home-recent'));
    const saved = upgradeHome(t, 'radio');
    assert.equal(saved.node('try-new-home').hidden, true);
    saved.node('try-new-home').click();
    assert.ok(saved.node('radio-home'));
    assert.equal(saved.node('exit-home-preview'), null);
    assert.equal(saved.window.localStorage.getItem('panedora-home-layout'), 'radio');
});

test('What’s new waits for a minimized window to become visible', t => {
    let shown = 0;
    const s = setup(t, { updates: { whatsNewShown: async () => shown++ } });
    const d = s.window.document;
    Object.defineProperty(d, 'hidden', { value: true, configurable: true });
    s.events.LoginStatus({ isLoggedIn: true, whatsNew: { version: null, pending: true } });
    assert.equal(shown, 0);
    Object.defineProperty(d, 'hidden', { value: false });
    d.dispatchEvent(new s.window.Event('visibilitychange'));
    assert.equal(shown, 0);
    assert.equal(s.node('whats-new').querySelector('.release-version').textContent, 'Preview');
    s.node('whats-new').querySelector('.release-done').click();
    assert.equal(shown, 1);
    d.dispatchEvent(new s.window.Event('visibilitychange'));
    assert.equal(s.node('whats-new').open, false);
});

test('update banner escapes versions and leaves focus, navigation and playback alone', async t => {
    const s = setup(t);
    const responses = [];
    s.window.api.updates = {
        check: async () => ({ version: '<b>1.2.0</b>', currentVersion: '<i>1.1.3</i>' }),
        respond: async (...args) => { responses.push(args); return { success: true }; }
    };
    const previous = s.node('play-pause-btn');
    previous.focus();
    assert.equal(s.node('main-header').hidden, true, 'Home has no empty update row');
    await s.ui.checkUpdates();
    assert.equal(s.node('update-banner').hidden, false);
    assert.equal(s.node('main-header').hidden, false);
    assert.equal(s.node('update-current-version').textContent, '<i>1.1.3</i>');
    assert.equal(s.node('update-current-version').children.length, 0);
    assert.equal(s.node('update-available-version').textContent, '<b>1.2.0</b>');
    assert.equal(s.node('update-available-version').children.length, 0);
    assert.equal(s.node('update-version-range').textContent, '<i>1.1.3</i> → <b>1.2.0</b>');
    assert.equal(s.window.document.activeElement, previous);
    assert.equal(s.window.document.querySelector('dialog[open]'), null);
    s.ui.render('search');
    s.node('search-input').focus();
    assert.equal(s.window.document.activeElement, s.node('search-input'));
    assert.equal(s.node('update-banner').hidden, false);
    s.ui.render('home');
    previous.focus();
    s.node('update-download').click();
    s.node('update-download').click();
    await tick();
    assert.deepEqual(responses, [['<b>1.2.0</b>', 'download']]);
    assert.equal(s.node('update-banner').hidden, true);
    assert.equal(s.node('main-header').hidden, true, 'Dismissing the pill removes its empty row');
    assert.equal(s.window.document.activeElement, previous);
    assert.equal(s.ui.state.playerState.isPlaying, true);
    assert.deepEqual(s.calls, []);
    s.ui.render('search');
    assert.equal(s.node('main-header').hidden, false, 'Search keeps its input after update dismissal');
    assert.equal(s.node('search-container').style.display, 'block');
    s.ui.render('home');
    assert.equal(s.node('main-header').hidden, true);
});

test('update banner waits for mini mode and higher priority dialogs without taking focus', async t => {
    const s = setup(t);
    s.window.api.updates = { check: async () => ({ version: '1.2.0', currentVersion: '1.1.3' }),
        respond: async () => ({ success: true }) };
    s.events.MiniMode({ isMini: true });
    await s.ui.checkUpdates();
    assert.equal(s.node('update-banner').hidden, true);
    s.events.MiniMode({ isMini: false });
    assert.equal(s.node('update-banner').hidden, false);
    s.ui.update({ streamPrompt: { id: 1, pending: false } });
    assert.equal(s.node('update-banner').hidden, true);
    assert.equal(s.node('stream-conflict-dialog').open, true);
    s.ui.update({ streamPrompt: null });
    assert.equal(s.node('stream-conflict-dialog').open, false);
    assert.equal(s.node('update-banner').hidden, false);
    s.ui.openRemoval({ id: 'station-1', name: 'Fixture Station' });
    assert.equal(s.node('update-banner').hidden, true);
    assert.equal(s.node('station-remove-dialog').open, true);
    s.ui.closeRemoval();
    assert.equal(s.node('station-remove-dialog').open, false);
    assert.equal(s.node('update-banner').hidden, false);
    s.ui.render('search');
    s.events.MiniMode({ isMini: true });
    s.node('search-input').focus();
    s.events.MiniMode({ isMini: false });
    assert.equal(s.window.document.activeElement, s.node('search-input'));
    s.node('update-later').click();
    await tick();
    assert.equal(s.node('update-banner').hidden, true);
    assert.equal(s.ui.state.playerState.isPlaying, true);
});

test('update banner errors are retryable, disable only its buttons and leave Escape alone', async t => {
    const s = setup(t);
    const responses = [];
    let fail = true;
    s.window.api.updates = { check: async () => ({ version: '1.2.0', currentVersion: '1.1.3' }),
        respond: async (...args) => { responses.push(args); if (fail) throw new Error('IPC disconnected'); return { success: true }; } };
    await s.ui.checkUpdates();
    s.node('update-download').click();
    assert.equal(s.node('update-later').disabled, true);
    assert.equal(s.node('update-version-range').hidden, true);
    assert.equal(s.node('play-pause-btn').disabled, false);
    await tick();
    assert.equal(s.node('update-banner').hidden, false);
    assert.equal(s.node('update-download').disabled, false);
    assert.equal(s.node('update-version-range').hidden, false);
    assert.equal(s.node('update-version-range').textContent, '1.1.3 → 1.2.0');
    assert.match(s.node('update-error').textContent, /Please try again/);
    fail = false;
    const escape = new s.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    s.window.document.dispatchEvent(escape);
    assert.equal(escape.defaultPrevented, false);
    assert.equal(s.node('update-banner').hidden, false);
    assert.equal(responses.length, 1);
    s.node('update-later').click();
    await tick();
    assert.deepEqual(responses, [['1.2.0', 'download'], ['1.2.0', 'later']]);
    assert.equal(s.node('update-banner').hidden, true);
});

test('failed and empty background update checks keep the banner hidden and playback unchanged', async t => {
    const s = setup(t);
    s.window.api.updates = { check: async () => { throw new Error('Offline'); } };
    await s.ui.checkUpdates();
    s.window.api.updates.check = async () => null;
    await s.ui.checkUpdates();
    assert.equal(s.node('update-banner').hidden, true);
    assert.equal(s.ui.state.playerState.isPlaying, true);
    assert.deepEqual(s.calls, []);
});

test('a background update notice preserves an open station mode menu and its focus', async t => {
    const s = setup(t);
    s.open();
    await tick();
    s.node('np-mode-select').click();
    const focusedOption = s.window.document.activeElement;
    assert.equal(s.node('np-mode-menu').hidden, false);
    s.window.api.updates = { check: async () => ({ version: '1.2.0', currentVersion: '1.1.3' }) };
    await s.ui.checkUpdates();
    assert.equal(s.node('update-banner').hidden, false);
    assert.equal(s.node('np-mode-menu').hidden, false);
    assert.equal(s.window.document.activeElement, focusedOption);
    assert.equal(s.ui.state.playerState.isPlaying, true);
});

test('scheduled notices wait in mini mode and behind station dialogs without taking focus', t => {
    const s = setup(t);
    s.node('play-pause-btn').focus();
    const focused = s.window.document.activeElement;
    s.events.MiniMode({ isMini: true });
    s.events.UpdateNotice({ version: '1.2.0', currentVersion: '1.1.3' });
    assert.equal(s.node('update-banner').hidden, true);
    s.events.MiniMode({ isMini: false });
    assert.equal(s.node('update-banner').hidden, false);
    assert.equal(s.window.document.activeElement, focused);
    assert.equal(s.window.document.querySelector('dialog[open]'), null);
    s.ui.openRemoval({ id: 'station-1', name: 'Fixture Station' });
    s.events.UpdateNotice({ version: '1.3.0', currentVersion: '1.1.3' });
    assert.equal(s.node('update-banner').hidden, true);
    s.ui.closeRemoval();
    assert.equal(s.node('update-available-version').textContent, '1.3.0');
    assert.equal(s.ui.state.playerState.isPlaying, true);
    assert.deepEqual(s.calls, []);
});

test('delayed startup checks cannot overwrite a newer pushed notice or reopen a dismissal', async t => {
    const s = setup(t);
    let finish;
    s.window.api.updates = { check: () => new Promise(resolve => { finish = resolve; }) };
    const pending = s.ui.checkUpdates();
    s.events.UpdateNotice({ version: '1.3.0', currentVersion: '1.1.3' });
    finish({ version: '1.2.0', currentVersion: '1.1.3' });
    await pending;
    assert.equal(s.node('update-available-version').textContent, '1.3.0');
    const oldNotice = s.ui.checkUpdates();
    s.events.UpdateNotice(null);
    finish({ version: '1.3.0', currentVersion: '1.1.3' });
    await oldNotice;
    assert.equal(s.node('update-banner').hidden, true);
    assert.equal(s.node('main-header').hidden, true);
});

test('footer thumbs follow the visible player through expanded view, mini mode and navigation', async t => {
    const s = setup(t);
    const thumbs = s.node('mini-thumbs');
    assert.notEqual(thumbs.style.display, 'none');
    s.open();
    await tick();
    assert.equal(thumbs.style.display, 'none');
    for (let i = 0; i < 2; i++) {
        s.events.MiniMode({ isMini: true });
        assert.notEqual(thumbs.style.display, 'none', 'Mini player keeps its only thumb controls');
        assert.equal(s.node('mini-thumb-up').classList.contains('liked'), true);
        s.events.MiniMode({ isMini: false });
        assert.equal(thumbs.style.display, 'none', 'Returning to expanded view must hide duplicate controls again');
        assert.equal(s.node('np-thumbup').classList.contains('liked'), true);
    }
    s.ui.update({ isPlaying: false });
    assert.equal(thumbs.style.display, 'none');
    s.node('np-back-btn').click();
    assert.notEqual(thumbs.style.display, 'none', 'Home restores the bottom-bar controls');
    s.ui.render('search');
    s.events.MiniMode({ isMini: true });
    s.events.MiniMode({ isMini: false });
    assert.notEqual(thumbs.style.display, 'none');
});

test('Home reconciles collection changes immediately and preserves unchanged cards, focus and scroll', t => {
    const s = setup(t);
    const stations = Array.from({ length: 8 }, (_, index) => ({
        id: 'home-' + index, name: 'Radio ' + index, type: 'station',
        lastUpdated: new Date(2025, 0, 8 - index).toISOString()
    }));
    const ids = container => Array.from(container.querySelectorAll('.card'), card => card.dataset.id);
    s.events.Collection(stations);
    const recent = s.node('home-recent');
    const more = s.node('home-more');
    const firstCard = recent.firstElementChild;
    firstCard.focus();
    s.node('main-scroll').scrollTop = 120;
    s.events.Collection(structuredClone(stations));
    assert.equal(s.node('home-recent'), recent);
    assert.equal(recent.firstElementChild, firstCard);
    assert.equal(recent.children.length, 6, 'An unchanged refresh must not detach the cards');
    assert.equal(more.children.length, 2);
    assert.equal(s.window.document.activeElement, firstCard);
    assert.equal(s.node('main-scroll').scrollTop, 120);

    const promotedCard = more.firstElementChild;
    s.events.Collection(stations.filter(station => station.id !== 'home-1'));
    assert.deepEqual(ids(recent), ['home-0', 'home-2', 'home-3', 'home-4', 'home-5', 'home-6']);
    assert.equal(recent.lastElementChild, promotedCard, 'Reuse a card promoted from the second grid');
    assert.deepEqual(ids(more), ['home-7']);
    s.events.Collection(stations.slice(0, 2));
    assert.equal(more.children.length, 0);
    assert.equal(s.node('home-more-section').style.display, 'none');
    s.events.Collection([]);
    assert.equal(recent.querySelector('.card'), null);
    assert.match(recent.textContent, /No stations found/);

    s.ui.render('search');
    const searchView = s.node('page-content').firstElementChild;
    s.events.Collection(stations);
    assert.equal(s.node('page-content').firstElementChild, searchView);
    s.ui.render('home');
    assert.equal(s.node('home-recent').children.length, 6);
});

test('playing a Home or sidebar station immediately reorders recent cards and survives a stale collection refresh', t => {
    const s = setup(t);
    let now = Date.UTC(2026, 0, 1);
    const NativeDate = s.window.Date;
    s.window.Date = class extends NativeDate {
        constructor(...args) { super(...(args.length ? args : [now])); }
    };
    const stations = Array.from({ length: 8 }, (_, index) => ({
        id: 'home-' + index, name: 'Radio ' + index, type: 'station',
        lastUpdated: new Date(2025, 0, 8 - index).toISOString()
    }));
    s.window.api.content.playItem = station => s.calls.push(['play', station.id]);
    s.events.Collection(structuredClone(stations));
    const recent = s.node('home-recent');
    const more = s.node('home-more');
    const selected = more.lastElementChild;
    const displaced = recent.lastElementChild;
    selected.focus();
    s.node('main-scroll').scrollTop = 120;
    selected.click();
    assert.deepEqual(s.calls, [['play', 'home-7']]);
    assert.equal(recent.firstElementChild, selected);
    assert.equal(s.node('stations-list').querySelector('.station-item[data-id]').dataset.id, 'home-7');
    assert.equal(more.firstElementChild, displaced);
    assert.equal(s.window.document.activeElement, selected);
    assert.equal(s.node('main-scroll').scrollTop, 120);
    assert.equal(recent.children.length + more.children.length, 8);
    s.events.Collection(structuredClone(stations));
    assert.equal(recent.firstElementChild, selected, 'Delayed server dates must not undo the selection');
    assert.equal(s.node('stations-list').querySelector('.station-item[data-id]').dataset.id, 'home-7');
    selected.click();
    assert.equal(recent.children.length, 6, 'Replaying the newest card must leave the grid intact');

    now += 1000;
    s.node('stations-list').querySelector('[data-id="home-2"]').click();
    assert.equal(recent.firstElementChild.dataset.id, 'home-2');
    assert.equal(s.node('stations-list').querySelector('.station-item[data-id]').dataset.id, 'home-2');
    assert.deepEqual(s.calls.at(-1), ['play', 'home-2']);
    assert.equal(s.node('home-recent'), recent, 'Keep the Home view mounted');
});

test('artwork opens tuning above history with only available API options and escaped names', async t => {
    const s = setup(t);
    assert.equal(s.node('np-mode-select'), null);
    assert.equal(s.calls.length, 0);
    s.open();
    await tick();
    assert.deepEqual(s.calls, [['get', 'station-1']]);
    assert.equal(s.node('np-mode-select').value, '0');
    assert.deepEqual(Array.from(s.node('np-mode-menu').children, option => option.dataset.modeId), ['0', '1091989', '987654']);
    assert.match(s.node('np-mode-option-987654').textContent, /Curated <Mix>/);
    assert.match(s.node('np-mode-status').textContent, /starts a new song/);
    assert.equal(s.window.document.querySelector('#np-station-tuning mix'), null);
    assert.equal(s.node('np-station-tuning').nextElementSibling.className, 'np-history');
    assert.equal(s.node('np-thumbup').classList.contains('liked'), true);
    const selector = s.node('np-mode-select');
    selector.focus();
    s.ui.update({ isPlaying: false });
    assert.equal(s.node('np-mode-select'), selector, 'Partial playback updates must preserve the selector and its focus');
    assert.equal(s.window.document.activeElement, selector);
    s.node('np-back-btn').click();
    assert.equal(s.node('np-mode-select'), null);
});

test('the selector keeps the confirmed value while waiting and submits the returned ID', async t => {
    const s = setup(t);
    s.open();
    await tick();
    let finish;
    s.player.setStationMode = async (stationId, modeId) => {
        s.calls.push(['set', stationId, modeId]);
        s.ui.update({ stationModes: modes(0, { changing: true }) });
        return new Promise(resolve => { finish = resolve; });
    };
    s.select(1091989);
    assert.deepEqual(s.calls[1], ['set', 'station-1', 1091989]);
    assert.equal(s.node('np-mode-select').value, '0');
    assert.equal(s.node('np-mode-select').disabled, true);
    assert.match(s.node('np-mode-status').textContent, /Changing/);
    s.ui.update({ stationModes: modes(1091989) });
    finish({ success: true });
    await tick();
    assert.equal(s.node('np-mode-select').value, '1091989');
    assert.equal(s.node('np-mode-select').disabled, false);
    assert.equal(s.node('np-mode-description').textContent, 'More energy <without markup>.');
    assert.equal(s.node('np-mode-description').childElementCount, 0);
    assert.equal(s.ui.state.playerState.trackToken, 'current');
    assert.equal(s.ui.state.playerState.feedback, 'thumbUp');
});

test('silent rejection retains the actual mode and IPC failure restores an enabled selector', async t => {
    const s = setup(t);
    s.open();
    await tick();
    s.player.setStationMode = async () => {
        s.ui.update({ stationModes: modes(0, { error: 'Pandora did not enable that mode.' }) });
        return { success: false };
    };
    s.select(1091989);
    await tick();
    assert.equal(s.node('np-mode-select').value, '0');
    assert.match(s.node('np-mode-status').textContent, /did not enable/);
    assert.equal(s.node('np-mode-select').disabled, false);
    s.player.setStationMode = async () => { throw new Error('IPC closed'); };
    s.select(1091989);
    await tick();
    assert.equal(s.node('np-mode-select').disabled, false);
    assert.equal(s.node('np-mode-select').value, '0');
});

test('mode loading errors can be retried and stations without modes get no invented choices', async t => {
    const s = setup(t);
    s.player.getStationModes = async () => {
        s.ui.update({ stationModes: { status: 'error', error: 'Could not load modes.' } });
    };
    s.open();
    await tick();
    assert.equal(s.node('np-mode-select').disabled, true);
    s.player.getStationModes = async () => s.ui.update({ stationModes: modes() });
    s.node('np-mode-retry').click();
    await tick();
    assert.equal(s.node('np-mode-select').disabled, false);
    assert.equal(s.node('np-mode-retry'), null);
    s.ui.update({ stationModes: modes(null, { available: false, modes: [] }) });
    assert.equal(s.node('np-station-tuning').hidden, true);
    assert.equal(s.node('np-mode-select'), null);
});

test('Artist Only appears only when the API confirms station and account eligibility', async t => {
    const s = setup(t);
    s.open();
    await tick();
    assert.equal(s.window.document.querySelector('#np-mode-option-5'), null);
    const eligible = modes();
    eligible.modes.find(mode => mode.id === 5).available = true;
    s.ui.update({ stationModes: eligible });
    assert.equal(s.window.document.querySelector('#np-mode-option-5').disabled, false);
    s.select(5);
    await tick();
    assert.deepEqual(s.calls.at(-1), ['set', 'station-1', 5]);
    s.ui.update({ stationModes: modes(0, { modes: eligible.modes.filter(mode => mode.id !== 5) }) });
    assert.equal(s.window.document.querySelector('#np-mode-option-5'), null);
});

test('Shuffle hides tuning and sends no mode requests; switching back restores eligible options', async t => {
    const s = setup(t);
    s.ui.update({ isShuffle: true });
    s.open();
    await tick();
    assert.equal(s.node('np-station-tuning').hidden, true);
    assert.equal(s.node('np-mode-select'), null);
    assert.equal(s.calls.length, 0);
    s.ui.update({ isShuffle: false, stationId: 'station-2', stationModes: { status: 'idle' } });
    await tick();
    assert.deepEqual(s.calls, [['get', 'station-2']]);
    assert.equal(s.node('np-station-tuning').hidden, false);
    assert.equal(s.node('np-mode-select').value, '0');
    s.ui.update({ isShuffle: true, stationId: 'shuffle', stationModes: { status: 'idle' } });
    assert.equal(s.node('np-mode-select'), null, 'Previously rendered controls are removed');
    assert.equal(s.calls.length, 1);
});

test('a station whose modes are all unavailable hides the tuning panel', async t => {
    const s = setup(t);
    s.player.getStationModes = async () => s.ui.update({ stationModes: modes(null, {
        modes: [{ id: 5, name: 'Artist Only', available: false, premiumOnly: true }]
    }) });
    s.open();
    await tick();
    assert.equal(s.node('np-station-tuning').hidden, true);
    assert.equal(s.node('np-mode-select'), null);
});

test('a stale request failure cannot replace another station’s modes; conflicts disable tuning', async t => {
    const s = setup(t);
    let reject;
    s.player.getStationModes = async () => new Promise((resolve, fail) => { reject = fail; });
    s.open();
    s.player.getStationModes = async () => s.ui.update({ stationModes: modes(1091989) });
    s.ui.update({ stationId: 'station-2', stationName: 'Other Radio', stationModes: { status: 'idle' } });
    await tick();
    reject(new Error('Old station request'));
    await tick();
    assert.equal(s.node('np-mode-select').value, '1091989');
    assert.equal(s.window.document.querySelector('.station-tuning-name').textContent, 'Other Radio');
    s.ui.update({ streamBlocked: true });
    assert.equal(s.node('np-mode-select').disabled, true);
    assert.match(s.node('np-mode-status').textContent, /Resume playback here/);
});

test('restarting the same station loads fresh modes without waiting for an old request', async t => {
    const s = setup(t);
    let rejectOld;
    let reads = 0;
    s.player.getStationModes = async () => {
        reads++;
        if (reads === 1) return new Promise((resolve, reject) => { rejectOld = reject; });
        s.ui.update({ stationModes: modes(1091989) });
    };
    s.open();
    s.ui.update({ playbackGeneration: 2, stationModes: { status: 'idle' } });
    await tick();
    const readsBeforeOldFinished = reads;
    rejectOld(new Error('Obsolete station session'));
    await tick();
    assert.equal(readsBeforeOldFinished, 2, 'The new station session must not be blocked by an old mode request');
    assert.equal(s.node('np-mode-select').value, '1091989');
    assert.equal(s.node('np-mode-select').disabled, false);
    assert.equal(s.node('np-mode-retry'), null);
});

test('the custom mode menu supports keyboard navigation, dismissal and stable focus', async t => {
    const s = setup(t);
    s.open();
    await tick();
    const key = name => s.window.document.activeElement.dispatchEvent(new s.window.KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));
    s.node('np-mode-select').focus();
    key('ArrowDown');
    assert.equal(s.node('np-mode-select').getAttribute('aria-expanded'), 'true');
    assert.equal(s.window.document.activeElement.id, 'np-mode-option-0');
    key('ArrowDown');
    assert.equal(s.window.document.activeElement.id, 'np-mode-option-1091989');
    s.ui.update({ isPlaying: false });
    assert.equal(s.window.document.activeElement.id, 'np-mode-option-1091989');
    key('End');
    assert.equal(s.window.document.activeElement.id, 'np-mode-option-987654');
    key('Home');
    key('Escape');
    assert.equal(s.node('np-mode-menu').hidden, true);
    assert.equal(s.window.document.activeElement.id, 'np-mode-select');
    assert.equal(s.calls.some(call => call[0] === 'set'), false, 'Browsing or dismissing never changes the mode');
    s.node('np-mode-select').click();
    s.window.document.body.dispatchEvent(new s.window.Event('pointerdown', { bubbles: true }));
    assert.equal(s.node('np-mode-menu').hidden, true);
    s.node('np-mode-select').click();
    s.node('np-back-btn').focus();
    assert.equal(s.node('np-mode-menu').hidden, true, 'Tabbing out dismisses the menu');
});

test('sidebar follows station IDs and Shuffle across song changes and collection rerenders', t => {
    const s = setup(t);
    s.ui.state.stations = [
        { id: 'station-1', name: 'First Radio', type: 'station' },
        { id: 'station-2', name: 'The Current Artist Radio', type: 'station' }
    ];
    s.ui.renderStations();
    const active = () => Array.from(s.window.document.querySelectorAll('#stations-list .active'), item => item.id || item.dataset.id);
    assert.deepEqual(active(), ['station-1']);
    s.ui.update({ artist: 'The Current Artist' });
    assert.deepEqual(active(), ['station-1'], 'The song artist must not determine the station');
    s.ui.update({ stationId: 'shuffle-id', isShuffle: true });
    assert.deepEqual(active(), ['shuffle-stations-btn']);
    s.ui.renderStations();
    assert.deepEqual(active(), ['shuffle-stations-btn']);
    assert.equal(s.node('shuffle-stations-btn').getAttribute('aria-current'), 'true');
    s.ui.update({ stationId: 'station-2', isShuffle: false, track: null, stationLoading: true });
    assert.deepEqual(active(), ['station-2'], 'Station selection updates even while the first song loads');
    assert.equal(s.node('shuffle-stations-btn').hasAttribute('aria-current'), false);
    s.ui.update({ stationId: null });
    assert.deepEqual(active(), []);
});

test('the in-app listening dialog defaults to keeping playback paused and only submits explicit choices', async t => {
    const s = setup(t);
    s.ui.update({ streamBlocked: true, streamPrompt: { id: 7, pending: false } });
    assert.equal(s.node('stream-conflict-dialog').open, true);
    assert.equal(s.window.document.activeElement.id, 'stream-keep-listening');
    assert.equal(s.calls.length, 0);
    s.node('stream-conflict-dialog').dispatchEvent(new s.window.Event('cancel', { cancelable: true }));
    await tick();
    assert.deepEqual(s.calls, [['takeover', 7, false]]);
    assert.equal(s.node('stream-conflict-dialog').open, false);
    s.ui.update({ streamPrompt: { id: 8, pending: false } });
    s.node('stream-dialog-close').click();
    await tick();
    assert.deepEqual(s.calls.at(-1), ['takeover', 8, false]);
    let finish;
    s.player.resolveStreamConflict = async (id, takeOver) => {
        s.calls.push(['takeover', id, takeOver]);
        return new Promise(resolve => { finish = resolve; });
    };
    s.ui.update({ streamPrompt: { id: 9, pending: false } });
    s.node('stream-take-over').click();
    s.node('stream-take-over').click();
    s.node('stream-conflict-dialog').dispatchEvent(new s.window.Event('cancel', { cancelable: true }));
    assert.equal(s.calls.filter(call => call[1] === 9).length, 1);
    assert.deepEqual(s.calls.at(-1), ['takeover', 9, true]);
    assert.equal(s.node('stream-keep-listening').disabled, true);
    assert.equal(s.node('stream-dialog-status').hidden, false);
    s.ui.update({ streamPrompt: null });
    finish({ success: true });
    await tick();
    assert.equal(s.node('stream-conflict-dialog').open, false);
});

test('sidebar and Library removal use confirmation; Cancel, close and Escape never remove or play a station', async t => {
    const s = setup(t);
    s.ui.state.stations = [{ id: 'station-1', name: 'Thunder <Live> "Radio"', type: 'station' }];
    s.ui.renderStations();
    s.window.api.content.playItem = () => s.calls.push(['play']);
    s.window.api.content.removeStation = async id => { s.calls.push(['remove', id]); return true; };
    s.ui.render('library');
    for (const selector of ['.delete-btn', '#library-cards .card-remove-button']) {
        for (const action of ['station-remove-cancel', 'station-remove-close', 'Escape']) {
            s.window.document.querySelector(selector).click();
            assert.equal(s.node('station-remove-dialog').open, true);
            assert.equal(s.window.document.activeElement.id, 'station-remove-cancel');
            assert.equal(s.node('station-remove-name').textContent, 'Thunder <Live> "Radio"');
            assert.equal(s.node('station-remove-name').childElementCount, 0);
            if (action === 'Escape') s.node('station-remove-dialog').dispatchEvent(new s.window.Event('cancel', { cancelable: true }));
            else s.node(action).click();
            await tick();
            assert.equal(s.node('station-remove-dialog').open, false);
        }
    }
    assert.deepEqual(s.calls, []);
});

test('Library activates focused cards once without hijacking buttons or shortcut combinations', t => {
    const { window, node, ui, choose } = radioHome(t);
    const plays = [];
    window.api.content.playItem = async station => plays.push(station.id);
    window.api.content.playShuffle = async () => plays.push('shuffle');
    ui.render('library');
    const press = (target, key, extra) => {
        target.focus();
        assert.equal(window.document.activeElement, target);
        return !target.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...extra }));
    };
    const station = choose('#library-cards [data-id="station-2"]');
    const shuffle = node('library-shuffle-card');
    for (const card of [station, shuffle]) {
        assert.equal(press(card, 'Enter'), true);
        assert.equal(press(card, ' '), true);
        assert.equal(press(card, ' ', { repeat: true }), true);
        assert.equal(press(card, 'Enter', { ctrlKey: true }), false);
        assert.equal(press(card, ' ', { altKey: true }), false);
        for (const button of card.querySelectorAll('button')) assert.equal(press(button, 'Enter'), false);
        card.querySelector('.card-play-button').click();
    }
    assert.deepEqual(plays, ['station-2', 'station-2', 'station-2', 'shuffle', 'shuffle', 'shuffle']);
});

test('Home and Library can edit a local shuffle without starting playback', async t => {
    const s = setup(t);
    const { document, Event } = s.window;
    s.window.api.content.getMix = async () => ({
        mode: 'custom', ids: ['station-1'], presets: [{ name: 'Evening', ids: ['station-1'] }], activePreset: null
    });
    s.window.api.content.playItem = () => s.calls.push(['play']);
    s.window.api.content.playShuffle = () => s.calls.push(['shuffle']);
    s.events.Collection([
        { id: 'shuffle', name: 'Shuffle', isShuffle: true, lastPlayed: '2026-01-01T00:00:00Z' },
        { id: 'station-1', stationId: 'station-1', name: 'First Radio' }
    ]);

    for (const page of ['home', 'library']) {
        s.ui.render(page);
        document.querySelector('.mix-edit').click();
        await tick();
        const dialog = s.node('mix-editor');
        const source = dialog.querySelector('[aria-label="Shuffle source"]');
        const picker = dialog.querySelector('[aria-label="Saved mixes"]');
        assert.equal(dialog.open, true);
        assert.equal(source.value, 'custom');
        assert.equal(s.node('mix-delete').disabled, true);
        assert.equal(s.node('mix-delete').hidden, true);
        assert.equal(dialog.querySelector('.mix-options input').checked, true);
        assert.equal(s.node('mix-save').disabled, true, 'legacy station selections need a name on the next save');

        picker.value = 'Evening';
        picker.dispatchEvent(new Event('change', { bubbles: true }));
        assert.equal(s.node('mix-delete').disabled, false);
        assert.equal(s.node('mix-delete').hidden, false);
        s.node('mix-delete').click();
        assert.equal(s.node('mix-delete').disabled, true);
        assert.equal(s.node('mix-delete').hidden, true);
        assert.equal(source.value, 'pandora');
        assert.equal(s.node('mix-save').disabled, false);

        source.value = 'pandora';
        source.dispatchEvent(new Event('change', { bubbles: true }));
        assert.match(s.node('mix-source-description').textContent, /account’s Shuffle station/);
        assert.equal(dialog.querySelector('section').hidden, true);
        s.node('mix-cancel').click();
        assert.equal(dialog.open, false);
        dialog.dispatchEvent(new Event('close'));
    }
    assert.deepEqual(s.calls, []);
});

test('new custom mixes need a name and stations, and removing the last mix never needs a new name', async t => {
    const { window, choose, node } = radioHome(t);
    let saved = { mode: 'pandora', ids: [], presets: [] };
    window.api.content.getMix = async () => structuredClone(saved);
    window.api.content.saveMix = async draft => { saved = structuredClone(draft); return true; };
    const open = async () => {
        choose('.radio-edit').click();
        await tick();
        return choose('.mix-presets input');
    };
    const name = await open();
    const source = choose('#mix-editor select');
    const actions = disabled => {
        assert.equal(node('mix-save').disabled, disabled);
        assert.equal(node('mix-play').disabled, disabled);
    };
    actions(true);
    source.value = 'custom';
    source.dispatchEvent(new window.Event('change'));
    assert.equal(name.required, true);
    assert.equal(node('mix-delete').hidden, true);
    const type = value => {
        name.value = value;
        name.dispatchEvent(new window.Event('input'));
    };
    actions(true);
    type('Morning');
    actions(true);
    type('   ');
    node('mix-all').click();
    actions(true);
    node('mix-play').click();
    assert.equal(saved.mode, 'pandora');
    type('  Morning  ');
    actions(false);
    type('');
    actions(true);
    type('  Morning  ');
    node('mix-save').click();
    await tick();
    assert.equal(saved.activePreset, 'Morning');
    assert.equal(saved.presets.length, 1);
    node('mix-editor').dispatchEvent(new window.Event('close'));
    assert.equal((await open()).value, 'Morning');
    node('mix-delete').click();
    assert.equal(saved.presets.length, 1, 'removal is pending until Save');
    actions(false);
    node('mix-save').click();
    await tick();
    assert.equal(saved.mode, 'pandora');
    assert.equal(saved.presets.length, 0);
});

test('removing consecutive mixes keeps Custom open and stages the whole batch until Save', async t => {
    const { window, choose, node } = radioHome(t);
    const presets = [
        { name: 'Morning', ids: ['station-1'] },
        { name: 'Work', ids: ['station-2'] },
        { name: 'Evening', ids: ['station-3'], tuneMode: 'Discovery', smart: { avoidRecent: true } }
    ];
    const saved = { mode: 'custom', ids: presets[1].ids, activePreset: 'Work', presets };
    const saves = [];
    window.api.content.getMix = async () => structuredClone(saved);
    window.api.content.saveMix = async draft => { saves.push(structuredClone(draft)); return true; };
    const open = async () => {
        choose('.radio-edit').click();
        await tick();
        assert.equal(choose('.mix-presets select').value, 'Work');
    };
    const remove = expected => {
        node('mix-delete').click();
        assert.equal(choose('#mix-editor select').value, 'custom');
        assert.equal(choose('#mix-editor section').hidden, false);
        assert.equal(choose('.mix-presets select').value, expected.name);
        assert.equal(choose('.mix-presets input').value, expected.name);
        assert.equal(choose('.mix-options input:checked').value, expected.ids[0]);
        assert.equal(node('mix-tune').value, expected.tuneMode || '');
        assert.equal(node('mix-recent').checked, !!expected.smart?.avoidRecent);
        assert.equal(node('mix-delete').disabled, false);
        assert.equal(node('mix-save').disabled, false);
    };
    await open();
    remove(presets[2]);
    remove(presets[0]);
    assert.match(choose('#mix-editor [role=status]').textContent, /remove 2 mixes and use “Morning”/);
    node('mix-cancel').click();
    node('mix-editor').dispatchEvent(new window.Event('close'));
    assert.equal(saves.length, 0);
    await open();
    remove(presets[2]);
    remove(presets[0]);
    node('mix-save').click();
    await tick();
    assert.equal(saves.length, 1);
    assert.deepEqual(saves[0].removedPresets, ['Work', 'Evening']);
    assert.equal(saves[0].activePreset, 'Morning');
    assert.deepEqual(saves[0].presets.map(item => item.name), ['Morning']);
});

test('deleting from Pandora Shuffle keeps the picker available through the last local mix', async t => {
    const { window, choose, node } = radioHome(t);
    const presets = [
        { name: 'First', ids: ['station-1'] },
        { name: 'Missing', ids: ['unavailable'] },
        { name: 'Last', ids: ['station-2'] }
    ];
    window.api.content.getMix = async () => ({ mode: 'pandora', ids: [], presets });
    choose('.radio-edit').click();
    await tick();
    const source = choose('#mix-editor select');
    const picker = choose('.mix-presets select');
    source.value = 'custom';
    source.dispatchEvent(new window.Event('change'));
    picker.value = 'First';
    picker.dispatchEvent(new window.Event('change'));
    node('mix-delete').click();
    assert.equal(source.value, 'custom');
    assert.equal(picker.value, 'Last', 'prefer a mix with playable stations');
    assert.equal(node('mix-save').disabled, false);
    node('mix-delete').click();
    assert.equal(source.value, 'custom');
    assert.equal(picker.value, 'Missing');
    assert.equal(node('mix-save').disabled, true);
    assert.match(choose('#mix-editor [role=status]').textContent, /Select at least one station/);
    node('mix-delete').click();
    assert.equal(source.value, 'pandora');
    assert.equal(node('mix-save').disabled, false);
    assert.match(choose('#mix-editor [role=status]').textContent, /use Pandora Shuffle/);
});

test('a pending mix save resists Cancel and Escape, then refreshes the picker after a rename', async t => {
    const { window, choose, node } = radioHome(t);
    const daily = { name: 'Daily', ids: ['station-1'] };
    const other = { name: 'Other', ids: ['station-2'] };
    let saved = { mode: 'custom', ids: daily.ids, activePreset: daily.name, presets: [daily, other] };
    window.api.content.getMix = async () => structuredClone(saved);
    const pending = Promise.withResolvers();
    window.api.content.saveMix = async draft => { saved = structuredClone(draft); return pending.promise; };
    await window.RadioHome.refreshMix();
    choose('.radio-edit').click();
    await tick();
    choose('.mix-presets input').value = 'Renamed';
    node('mix-preload').click();
    node('mix-save').click();
    assert.equal(saved.activePreset, 'Renamed');
    const editor = node('mix-editor');
    for (const control of editor.querySelectorAll('input, select, .mix-selection-actions button')) {
        assert.equal(control.disabled, true, control.id || control.getAttribute('aria-label'));
    }
    node('mix-preload').click();
    assert.equal(node('mix-preload').checked, true);
    node('mix-cancel').click();
    assert.equal(editor.open, true);
    assert.equal(editor.dispatchEvent(new window.Event('cancel', { cancelable: true })), false);
    pending.resolve(true);
    await tick();
    assert.equal(editor.open, false);
    assert.equal(node('radio-mix').value, 'preset:Renamed');
    node('radio-mix').click();
    choose('#radio-mix-menu [value="preset:Other"]').click();
    await tick();
    assert.equal(saved.selectOnly, true);
    assert.equal(saved.activePreset, 'Other');
    assert.equal(saved.presets.find(preset => preset.name === 'Renamed').smart.preload, true);
});

test('a rename saved while switching to mini mode updates the active mix and its shortcuts without restarting', async t => {
    const { window, choose, node, ui, events } = radioHome(t);
    const presets = ['Daily', 'B', 'C', 'D', 'E'].map((name, i) => ({ name, ids: ['station-' + (i + 1)] }));
    let saved = { mode: 'custom', ids: presets[0].ids, activePreset: 'Daily', presets };
    const key = 'panedora-mix-shortcuts-first';
    window.localStorage.setItem(key, JSON.stringify(['Daily', 'B']));
    const pending = Promise.withResolvers();
    let starts = 0;
    window.api.content.getMix = async () => structuredClone(saved);
    window.api.content.saveMix = async draft => { saved = structuredClone(draft); return pending.promise; };
    window.api.content.playShuffle = async () => { starts++; };
    ui.update({ isShuffle: true, shuffleMix: presets[0] });
    await window.RadioHome.refreshMix();
    choose('.radio-edit').click();
    await tick();
    choose('.mix-presets input').value = 'Renamed';
    choose('.mix-presets input').dispatchEvent(new window.Event('input'));
    node('mix-play').click();
    events.MiniMode({ isMini: true });
    assert.equal(node('mix-editor').open, false);
    pending.resolve(true);
    await tick();
    events.MiniMode({ isMini: false });
    assert.equal(starts, 0);
    assert.equal(ui.state.playerState.shuffleMix.name, 'Renamed');
    assert.equal(choose('.radio-feature h1').textContent, 'Renamed');
    assert.equal(node('radio-mix').value, 'preset:Renamed');
    assert.deepEqual(JSON.parse(window.localStorage.getItem(key)), ['Renamed', 'B']);
});

test('a late save cannot rename a different account’s active mix or shortcuts', async t => {
    const { window, choose, node, ui, events, stations } = radioHome(t);
    const daily = { name: 'Daily', ids: ['station-1'] };
    const key = 'panedora-mix-shortcuts-second';
    window.localStorage.setItem(key, JSON.stringify(['Daily']));
    const pending = Promise.withResolvers();
    window.api.content.getMix = async () => ({ mode: 'custom', ids: daily.ids, activePreset: 'Daily', presets: [daily] });
    window.api.content.saveMix = () => pending.promise;
    ui.update({ isShuffle: true, shuffleMix: daily });
    choose('.radio-edit').click();
    await tick();
    choose('.mix-presets input').value = 'Renamed';
    choose('.mix-presets input').dispatchEvent(new window.Event('input'));
    node('mix-save').click();
    events.LoginStatus({ isLoggedIn: false });
    events.LoginStatus({ isLoggedIn: true, historyKey: 'second' });
    events.Collection(stations);
    ui.update({ isShuffle: true, shuffleMix: daily });
    pending.resolve(true);
    await tick();
    assert.equal(ui.state.playerState.shuffleMix.name, 'Daily');
    assert.deepEqual(JSON.parse(window.localStorage.getItem(key)), ['Daily']);
});

test('failed mix saves restore the option to cancel or retry', async t => {
    const { window, choose, node } = radioHome(t);
    window.api.content.saveMix = async () => false;
    choose('.radio-edit').click();
    await tick();
    const source = choose('#mix-editor select');
    source.value = 'custom';
    source.dispatchEvent(new window.Event('change'));
    const picker = choose('.mix-presets select');
    picker.value = 'Focus';
    picker.dispatchEvent(new window.Event('change'));
    node('mix-save').click();
    await tick();
    assert.match(choose('#mix-editor [role=status]').textContent, /Could not save/);
    assert.equal(node('mix-save').disabled, false);
    assert.equal(node('mix-preload').disabled, false);
    assert.equal(choose('.mix-presets input').disabled, false);
    node('mix-cancel').click();
    assert.equal(node('mix-editor').open, false);
});

test('the editor distinguishes a returning Shuffle mix from a different saved one', async t => {
    const { window, choose, node, ui } = radioHome(t);
    const returning = { name: 'Daily', ids: ['station-1'], tuneMode: 'Discovery' };
    const other = { name: 'Other', ids: ['station-2'] };
    window.api.content.getMix = async () => ({ mode: 'custom', activePreset: other.name, ids: other.ids,
        presets: [returning, other], returnMix: returning });
    ui.update({ onDemand: true, shuffleMix: null });
    choose('.radio-edit').click();
    await tick();
    const hint = () => choose('#mix-editor [role=status]').textContent;
    const change = (select, value) => {
        select.value = value;
        select.dispatchEvent(new window.Event('change'));
    };
    change(node('mix-tune'), 'Energy Boost');
    assert.match(hint(), /next time/);
    change(choose('.mix-presets select'), 'Daily');
    change(node('mix-tune'), 'Energy Boost');
    assert.match(hint(), /when this mix resumes/);
    assert.doesNotMatch(hint(), /next time/);
    node('mix-preload').click();
    assert.match(hint(), /Listening mode and preloading change when this mix resumes/);
    assert.doesNotMatch(hint(), /next time/);
    node('mix-recent').click();
    assert.match(hint(), /resumes.*song preference edits apply next time/);
});

test('renaming replaces the selected mix and keeps its chosen Home shortcut', async t => {
    const { window, choose, node } = radioHome(t);
    const ids = ['station-1'];
    const presets = ['Morning', 'B', 'C', 'D', 'E'].map((name, index) => ({ name, ids: ['station-' + (index + 1)] }));
    let saved = { mode: 'custom', ids, activePreset: 'Morning', presets };
    window.api.content.getMix = async () => structuredClone(saved);
    window.api.content.saveMix = async draft => { saved = structuredClone(draft); return true; };
    await window.RadioHome.refreshMix();
    node('radio-mix').click();
    choose('#radio-mix-menu [value=choose]').click();
    const shortcuts = node('mix-shortcuts');
    for (const box of shortcuts.querySelectorAll('input:checked')) box.click();
    shortcuts.querySelector('[value=Morning]').click();
    shortcuts.querySelector('.save').click();
    shortcuts.dispatchEvent(new window.Event('close'));
    choose('.radio-edit').click();
    await tick();
    const field = choose('.mix-presets input');
    field.value = ' b ';
    field.dispatchEvent(new window.Event('input'));
    assert.equal(node('mix-save').disabled, true);
    assert.match(choose('#mix-editor [role=status]').textContent, /name is taken/);
    field.value = '  Commute  ';
    field.dispatchEvent(new window.Event('input'));
    node('mix-save').click();
    await tick();
    assert.equal(saved.activePreset, 'Commute');
    assert.equal(saved.renamedFrom, 'Morning');
    assert.deepEqual(saved.presets.map(p => p.name), ['B', 'C', 'D', 'E', 'Commute']);
    assert.ok(choose('#radio-mix-menu [value="preset:Commute"]'));
    assert.equal(choose('#radio-mix-menu [value="preset:E"]'), null);
});

test('the mix limit blocks only new entries and a removed name can be reused in one edit', async t => {
    const { window, ui, choose, node } = radioHome(t);
    const presets = Array.from({ length: 50 }, (_, i) => ({ name: 'Mix ' + i, ids: ['station-' + i] }));
    let saved = { mode: 'custom', ids: presets[0].ids, activePreset: 'Mix 0', presets };
    window.api.content.getMix = async () => structuredClone(saved);
    window.api.content.saveMix = async draft => { saved = structuredClone(draft); return true; };
    ui.update({ isShuffle: true, shuffleMix: { name: 'Mix 1', ids: ['station-1'], all: false } });
    await window.RadioHome.refreshMix();
    window.localStorage.setItem('panedora-mix-shortcuts-first', JSON.stringify(['Mix 0', 'Mix 1', 'Mix 2']));
    choose('.radio-edit').click();
    await tick();
    const pick = choose('.mix-presets select');
    const title = choose('.mix-presets input');
    const select = value => { pick.value = value; pick.dispatchEvent(new window.Event('change')); };
    assert.equal(node('mix-save').disabled, true);
    node('mix-preload').click();
    assert.equal(node('mix-save').disabled, false, 'an existing mix can still be edited at the limit');
    select('');
    title.value = 'One too many';
    node('mix-all').click();
    assert.equal(node('mix-save').disabled, true);
    assert.equal(node('mix-play').disabled, true);
    assert.match(choose('#mix-editor [role=status]').textContent, /50 saved mixes/);
    select('Mix 1');
    node('mix-delete').click();
    assert.equal(pick.value, 'Mix 0');
    title.value = 'Mix 1';
    title.dispatchEvent(new window.Event('input'));
    assert.equal(node('mix-save').disabled, false);
    node('mix-save').click();
    await tick();
    assert.equal(saved.activePreset, 'Mix 1');
    assert.equal(saved.renamedFrom, 'Mix 0');
    assert.deepEqual(saved.removedPresets, ['Mix 1']);
    assert.deepEqual(saved.ids, ['station-0']);
    assert.equal(ui.state.playerState.shuffleMix.name, null);
    assert.deepEqual(JSON.parse(window.localStorage.getItem('panedora-mix-shortcuts-first')), ['Mix 1', 'Mix 2']);
});

test('an open editor follows weighted turns without replacing the draft or accepting a late count', async t => {
    const { window, choose, node, events } = radioHome(t);
    const day = { name: 'Day', ids: ['station-1', 'station-2'], weights: { 'station-1': 2 } };
    const night = { name: 'Night', ids: ['station-3'] };
    const snapshot = (completed, stationId) => ({
        mode: 'custom', ids: day.ids, activePreset: day.name,
        presets: [{ ...day, progress: { completed, total: 3, stationId } }, night]
    });
    const play = (trackToken, stationId) => events.State({ trackToken, stationId, isShuffle: true, shuffleMix: day });
    play('one', 'station-1');
    window.api.content.getMix = async () => snapshot(0, 'station-1');
    choose('.radio-edit').click();
    await tick();
    const name = choose('.mix-presets input');
    name.value = 'Commute';
    name.dispatchEvent(new window.Event('input'));
    window.api.content.getMix = async () => snapshot(1, 'station-2');
    play('two', 'station-2');
    await tick();
    assert.equal(node('mix-round-count').textContent, '1 of 3 turns completed');
    assert.match(node('mix-round-help').textContent, /Station 2/);
    assert.equal(name.value, 'Commute');
    assert.equal(node('mix-save').disabled, false);

    const picker = choose('.mix-presets select');
    const pick = value => { picker.value = value; picker.dispatchEvent(new window.Event('change')); };
    pick('Night');
    const pending = Promise.withResolvers();
    window.api.content.getMix = () => pending.promise;
    play('three', 'station-1');
    window.api.content.getMix = async () => snapshot(0, 'station-1');
    play('four', 'station-1');
    await tick();
    pending.resolve(snapshot(2, 'station-1'));
    await tick();
    assert.equal(node('mix-round-count').textContent, 'New round');
    pick('Day');
    assert.equal(node('mix-round-count').textContent, '0 of 3 turns completed');
    assert.equal(node('mix-play').disabled, true);
    assert.equal(node('mix-save').disabled, true);
});

test('Edit mix keeps round progress per preset and sends only a confirmed reset for the renamed mix', async t => {
    const { window, choose, node } = radioHome(t);
    const presets = [
        { name: 'Morning', ids: ['station-1', 'station-2'], progress: { completed: 1, total: 2, stationId: 'station-2' } },
        { name: 'Night', ids: ['station-3'], rememberProgress: false, progress: { completed: 0, total: 1, stationId: 'station-3' } }
    ];
    const saved = { mode: 'custom', activePreset: 'Morning', ids: presets[0].ids, presets };
    window.api.content.getMix = async () => structuredClone(saved);
    const drafts = [];
    let starts = 0;
    window.api.content.playShuffle = async () => { starts++; };
    window.api.content.saveMix = async draft => { drafts.push(structuredClone(draft)); return drafts.length > 1; };
    const open = async () => {
        choose('.radio-edit').click();
        await tick();
        choose('.mix-round summary').click();
    };
    await open();
    const pick = value => {
        const picker = choose('.mix-presets select');
        picker.value = value;
        picker.dispatchEvent(new window.Event('change'));
    };
    assert.equal(node('mix-remember').checked, true);
    assert.equal(choose('.mix-round progress').position, 0.5);
    assert.match(node('mix-round-count').textContent, /1 of 2 completed/);
    assert.match(node('mix-round-help').textContent, /Station 2/);
    node('mix-restart').click();
    assert.equal(node('mix-restart').textContent, 'Confirm restart');
    assert.match(node('mix-round-help').textContent, /saves your edits.*immediately/);
    assert.equal(choose('.mix-round progress').hidden, false);
    node('mix-keep').click();
    assert.equal(node('mix-restart').textContent, 'Restart round');
    node('mix-restart').click();
    node('mix-cancel').click();
    node('mix-editor').dispatchEvent(new window.Event('close'));
    assert.deepEqual(drafts, []);
    await open();
    node('mix-restart').click();
    pick('Night');
    assert.equal(node('mix-remember').checked, false);
    assert.equal(node('mix-keep').hidden, true);
    assert.equal(node('mix-restart').hidden, true);
    assert.match(node('mix-round-count').textContent, /0 of 1 completed/);
    pick('');
    assert.equal(node('mix-remember').checked, true);
    assert.equal(node('mix-restart').hidden, true);
    assert.equal(choose('.mix-round progress').hidden, true);
    pick('Morning');
    choose('.mix-presets input').value = 'Sunrise';
    node('mix-restart').click();
    node('mix-restart').click();
    assert.equal(node('mix-restart').disabled, true);
    assert.equal(node('mix-play').disabled, true);
    assert.equal(node('mix-save').disabled, true);
    await tick();
    assert.equal(drafts.length, 1);
    assert.equal(starts, 0);
    assert.equal(node('mix-restart').disabled, false);
    assert.equal(node('mix-restart').textContent, 'Confirm restart');
    assert.equal(choose('.mix-round progress').position, 0.5);
    assert.match(node('mix-editor').textContent, /Could not save/);
    node('mix-restart').click();
    await tick();
    assert.equal(starts, 0, 'the confirmed save starts playback without a separate play request');
    assert.equal(drafts.length, 2);
    assert.deepEqual(drafts[1], drafts[0]);
    assert.equal(drafts[0].renamedFrom, 'Morning');
    assert.equal(drafts[0].presets.some(preset => 'progress' in preset), false);
    assert.deepEqual(drafts[0].presets.find(p => p.name === 'Night'),
        { name: 'Night', ids: ['station-3'], rememberProgress: false });
    assert.equal(drafts[0].presets.find(p => p.name === 'Sunrise').resetRound, true);
});

test('an unconfirmed restart cannot clear a round and Remember progress is opt-out per mix', async t => {
    const { window, choose, node } = radioHome(t);
    const mix = { name: 'Evening', ids: ['station-4'], progress: { completed: 0, total: 1, stationId: 'station-4' } };
    window.api.content.getMix = async () => ({ mode: 'custom', ids: mix.ids, activePreset: mix.name, presets: [mix] });
    let draft, starts = 0;
    window.api.content.saveMix = async options => { draft = options; return true; };
    window.api.content.playShuffle = async () => { starts++; };
    choose('.radio-edit').click();
    await tick();
    choose('.mix-round summary').click();
    node('mix-restart').click();
    assert.equal(node('mix-save').disabled, true);
    assert.equal(node('mix-play').disabled, true);
    node('mix-preload').click();
    node('mix-save').click();
    await tick();
    assert.equal(draft.presets[0].resetRound, undefined);
    assert.equal(draft.presets[0].rememberProgress, undefined);
    node('mix-editor').dispatchEvent(new window.Event('close'));
    choose('.radio-edit').click();
    await tick();
    choose('.mix-round summary').click();
    node('mix-remember').click();
    assert.match(node('mix-round-help').textContent, /clears any saved progress/);
    assert.equal(node('mix-restart').hidden, true);
    node('mix-play').click();
    await tick();
    assert.equal(starts, 1);
    assert.equal(draft.presets[0].rememberProgress, false);
    assert.equal(draft.presets[0].resetRound, undefined);
});

test('New mix rejects reordered duplicates but allows different modes or smart preferences', async t => {
    const { window, choose, node } = radioHome(t);
    const original = { name: 'Focus', ids: ['station-2', 'station-1'], smart: { preload: false } };
    window.api.content.getMix = async () => ({ mode: 'pandora', ids: [], presets: [original] });
    choose('.radio-edit').click();
    await tick();
    const source = choose('#mix-editor select');
    source.value = 'custom';
    source.dispatchEvent(new window.Event('change'));
    choose('.mix-presets input').value = 'Second';
    choose('.mix-options input[value="station-1"]').click();
    choose('.mix-options input[value="station-2"]').click();
    assert.equal(node('mix-save').disabled, true);
    assert.equal(node('mix-play').disabled, true);
    assert.match(choose('#mix-editor [role=status]').textContent, /already saved as “Focus”/i);
    for (const id of ['mix-preload', 'mix-unrated', 'mix-recent', 'mix-remember']) {
        node(id).click();
        assert.equal(node('mix-save').disabled, false);
        node(id).click();
        assert.equal(node('mix-save').disabled, true);
    }
    node('mix-tune').value = 'Discovery';
    node('mix-tune').dispatchEvent(new window.Event('change'));
    assert.equal(node('mix-play').disabled, false);
});

test('Custom Local explains the mode fallback and restores tuning per preset on Home and Library', async t => {
    const { window, events, node, ui } = setup(t);
    const station = { id: 'station-1', stationId: 'station-1', name: 'First Radio' };
    const ids = [station.id];
    let saved = { mode: 'pandora', ids: [], presets: [
        { name: 'Original', ids }, { name: 'Fresh', ids, tuneMode: 'Discovery' }
    ] };
    let starts = 0;
    window.api.content.getMix = async () => structuredClone(saved);
    window.api.content.saveMix = async draft => { saved = draft; return true; };
    window.api.content.playShuffle = async () => { starts++; };
    const choose = (select, value) => {
        select.value = value;
        select.dispatchEvent(new window.Event('change', { bubbles: true }));
    };
    const open = async page => {
        ui.render(page);
        window.document.querySelector('.mix-edit').click();
        await tick();
        return node('mix-editor');
    };
    events.LoginStatus({ isLoggedIn: true, premium: true });
    events.Collection([{ id: 'shuffle', isShuffle: true, name: 'Shuffle', lastPlayed: '2026-01-01T00:00:00Z' }, station]);
    const editor = await open('library');
    assert.equal(node('mix-tune-field').hidden, true);
    choose(editor.querySelector('[aria-label="Shuffle source"]'), 'custom');
    assert.equal(node('mix-tune-field').hidden, false);
    assert.equal(node('mix-mode-help').hidden, false);
    assert.match(node('mix-mode-help').textContent, /doesn’t offer.*My Station/);
    const picker = editor.querySelector('[aria-label="Saved mixes"]');
    const tune = node('mix-tune');
    assert.deepEqual(Array.from(tune.options, o => o.textContent),
        ['My Station', 'Discovery', 'Deep Cuts', 'Newly Released', 'Crowd Faves', 'Artist Only', 'Energy Boost', 'Relax']);
    choose(picker, 'Fresh');
    assert.equal(tune.value, 'Discovery');
    choose(picker, 'Original');
    assert.equal(tune.value, '');
    choose(tune, 'Deep Cuts');
    assert.equal(editor.querySelector('.mix-smart summary span').textContent, 'Off');
    const smart = editor.querySelector('.mix-smart');
    assert.equal(smart.open, false);
    smart.querySelector('summary').click();
    assert.equal(smart.open, true);
    for (const [id, name, scope, explanation] of [
        ['mix-recent', 'Avoid recent repeats', 'This session', /12 hours/],
        ['mix-unrated', 'Prefer unthumbed songs', 'Per station', /unrated.*thumbed up.*still play/i],
        ['mix-preload', 'Preload next station', 'Experimental', /buffers.*skips.*transitions/i]
    ]) {
        const box = node(id);
        const label = box.closest('label');
        const help = label.querySelector('.mix-help');
        assert.equal(node(box.getAttribute('aria-labelledby')).textContent, name);
        assert.equal(label.querySelector('small').textContent, scope);
        assert.match(help.textContent, explanation);
        if (id === 'mix-preload') assert.match(help.textContent, /mode.*Pandora|Pandora.*mode/i);
        assert.doesNotMatch(help.textContent, /favorites/i);
        assert.deepEqual(box.getAttribute('aria-describedby').split(' ').map(node), [label.querySelector('small'), help]);
        help.click();
        assert.equal(box.checked, true);
        assert.equal(smart.querySelector('summary span').textContent, '1 on');
        help.click();
        assert.equal(box.checked, false);
    }
    node('mix-recent').click();
    node('mix-preload').click();
    assert.equal(editor.querySelector('.mix-smart summary span').textContent, '2 on');
    node('mix-save').click();
    await tick();
    assert.equal(starts, 0);
    assert.equal(saved.tuneMode, 'Deep Cuts');
    assert.deepEqual(structuredClone(saved.smart), { avoidRecent: true, preload: true });
    assert.equal(saved.presets.find(item => item.name === 'Fresh').smart, undefined);
    assert.equal(saved.presets.find(item => item.name === 'Fresh').tuneMode, 'Discovery');
    editor.dispatchEvent(new window.Event('close'));
    const reopened = await open('home');
    assert.equal(node('mix-tune').value, 'Deep Cuts');
    assert.equal(node('mix-preload').checked, true);
    choose(reopened.querySelector('[aria-label="Saved mixes"]'), '');
    assert.equal(node('mix-tune').value, '');
    assert.equal(node('mix-preload').checked, false);
    node('mix-unrated').click();
    node('mix-all').click();
    choose(node('mix-tune'), 'Newly Released');
    const name = reopened.querySelector('[aria-label="Mix name"]');
    name.value = 'Releases';
    name.dispatchEvent(new window.Event('input'));
    node('mix-play').click();
    await tick();
    assert.equal(saved.activePreset, 'Releases');
    assert.equal(saved.tuneMode, 'Newly Released');
    assert.deepEqual(structuredClone(saved.smart), { preferUnrated: true });
    assert.equal(starts, 1);
    reopened.dispatchEvent(new window.Event('close'));
    events.LoginStatus({ isLoggedIn: true, premium: false });
    events.Collection([{ id: 'shuffle', isShuffle: true, name: 'Shuffle', lastPlayed: '2026-01-01T00:00:00Z' }, station]);
    await open('library');
    assert.equal(node('mix-tune').querySelector('[value="Artist Only"]'), null);
    for (const mode of ['Energy Boost', 'Relax']) {
        choose(node('mix-tune'), mode);
        assert.equal(node('mix-tune').value, mode);
        assert.match(node('mix-mode-help').textContent, /My Station/);
    }
    node('mix-editor').dispatchEvent(new window.Event('close'));

    // Editing an existing mix while Premium is unavailable must not erase
    // the saved preference, or offer Artist Only as a new selection.
    const preset = { name: 'Artists', ids, tuneMode: 'Artist Only' };
    saved = { mode: 'custom', ids, activePreset: preset.name, tuneMode: preset.tuneMode, presets: [preset] };
    const limited = await open('library');
    assert.equal(node('mix-tune').value, 'Artist Only');
    assert.ok(node('mix-tune').selectedOptions[0].disabled);
    assert.match(node('mix-mode-help').textContent, /Premium/);
    node('mix-recent').click();
    node('mix-save').click();
    await tick();
    assert.equal(saved.tuneMode, 'Artist Only');
    assert.equal(saved.presets[0].tuneMode, 'Artist Only');
    assert.equal(saved.smart.avoidRecent, true);
    limited.dispatchEvent(new window.Event('close'));
    await open('library');
    choose(node('mix-tune'), '');
    node('mix-save').click();
    await tick();
    assert.equal(saved.presets[0].tuneMode, undefined, 'explicitly selecting My Station still works');
});

test('switching mixes on New Home carries the tune and distinguishes a saved change from current playback', async t => {
    const { window, ui, choose, node } = radioHome(t);
    await tick();
    const ids = ['station-1'];
    let saved = { mode: 'pandora', ids: [], presets: [{ name: 'Weekly', ids, tuneMode: 'Crowd Faves', smart: { preferUnrated: true } }] };
    window.api.content.getMix = async () => saved;
    window.api.content.saveMix = async draft => { saved = draft; return true; };
    await window.RadioHome.refreshMix();
    node('radio-mix').click();
    choose('#radio-mix-menu [value="preset:Weekly"]').click();
    await tick();
    assert.equal(saved.tuneMode, 'Crowd Faves');
    assert.equal(saved.smart.preferUnrated, true);
    assert.match(choose('.radio-choose small').textContent, /Crowd Faves/);
    const mix = { name: 'Weekly', ids, all: false };
    ui.update({ isShuffle: true, shuffleMix: { ...mix, tuneMode: 'Discovery' } });
    assert.equal(choose('.radio-play-mix').title, 'Play Weekly');
    ui.update({ isShuffle: true, shuffleMix: { ...mix, tuneMode: 'Crowd Faves' } });
    assert.equal(choose('.radio-play-mix').title, 'Play Weekly');
    ui.update({ isShuffle: true, shuffleMix: { ...mix, tuneMode: 'Crowd Faves', smart: saved.smart } });
    assert.equal(choose('.radio-play-mix').title, 'New local mix');
});

test('the last station in a large library is available in the filter and mix editor', async t => {
    const s = setup(t);
    const stations = Array.from({ length: 264 }, (_, i) => ({
        id: String(i + 1), stationId: String(i + 1), name: 'Station ' + (i + 1)
    }));
    s.window.api.content.getMix = async () => ({ mode: 'custom', ids: ['264'] });
    s.events.Collection(stations);
    s.ui.state.libraryFilter = 'Station 264';
    s.ui.render('library');
    const cards = s.node('library-cards').querySelectorAll('.card');
    assert.equal(cards.length, 1);
    assert.equal(cards[0].dataset.id, '264');
    s.ui.state.libraryFilter = '';
    s.ui.render('library');
    s.window.document.querySelector('.mix-edit').click();
    await tick();
    const dialog = s.node('mix-editor');
    assert.equal(dialog.querySelectorAll('.mix-options input[type="checkbox"]').length, 264);
    assert.equal(dialog.querySelector('input:checked').value, '264');
});

test('a collection refresh leaves the list of editable mix stations tied to the open dialog', async t => {
    const s = setup(t);
    const preset = { name: 'Study', ids: ['first', 'second', 'returning'] };
    s.window.api.content.getMix = async () => ({
        mode: 'custom', ids: preset.ids, presets: [preset], activePreset: preset.name
    });
    let draft;
    s.window.api.content.saveMix = async options => { draft = options; return true; };
    const stations = ['first', 'second', 'returning'].map(id => ({ id, stationId: id, name: id }));
    s.events.Collection(stations.slice(0, 2));
    s.ui.render('library');
    s.window.document.querySelector('.mix-edit').click();
    await tick();
    s.node('mix-editor').querySelector('input[value="second"]').click();
    s.events.Collection(stations);
    s.node('mix-save').click();
    await tick();
    assert.deepEqual(Array.from(draft.ids), ['first']);
    assert.deepEqual(Array.from(draft.presets[0].editableIds), ['first', 'second']);
});

test('the editor opens a legacy local-all mix as Custom with all eligible stations selected', async t => {
    const s = setup(t);
    s.window.api.content.getMix = async () => ({ mode: 'all', ids: [] });
    s.window.api.content.saveMix = async settings => {
        s.calls.push([settings.mode, ...settings.ids]);
        return true;
    };
    s.events.Collection([
        { id: 'station-1', stationId: 'station-1', name: 'First Radio' },
        { id: 'station-2', stationId: 'station-2', name: 'Second Radio', canShuffleStation: false }
    ]);
    s.ui.render('library');
    s.window.document.querySelector('.mix-edit').click();
    await tick();
    const dialog = s.node('mix-editor');
    const source = dialog.querySelector('[aria-label="Shuffle source"]');
    assert.deepEqual(Array.from(source.options, option => option.value), ['pandora', 'custom']);
    assert.equal(source.value, 'custom');
    assert.equal(dialog.querySelectorAll('.mix-options input[type="checkbox"]:checked').length, 1);
    const name = dialog.querySelector('[aria-label="Mix name"]');
    assert.equal(s.node('mix-save').disabled, true);
    name.value = 'Everything';
    name.dispatchEvent(new s.window.Event('input'));
    s.node('mix-save').click();
    await tick();
    assert.deepEqual(s.calls, [['custom', 'station-1']]);
});

test('the shuffle editor reopens on the active named preset, including older saved mixes', async t => {
    const s = setup(t);
    const firstPreset = { name: 'Test 1', ids: ['station-1'] };
    let settings = { mode: 'custom', ids: ['station-1'], presets: [firstPreset] };
    s.window.api.content.getMix = async () => JSON.parse(JSON.stringify(settings));
    s.window.api.content.saveMix = async updated => { settings = updated; return true; };
    s.events.Collection([{ id: 'station-1', stationId: 'station-1', name: 'First Radio' }]);
    s.ui.render('library');
    const open = async () => {
        s.window.document.querySelector('.mix-edit').click();
        await tick();
        return s.node('mix-editor');
    };
    let dialog = await open();
    assert.equal(dialog.querySelector('[aria-label="Saved mixes"]').value, 'Test 1');
    assert.equal(dialog.querySelector('[aria-label="Mix name"]').value, 'Test 1');
    assert.equal(dialog.querySelector('input[type="checkbox"]').checked, true);
    assert.equal(s.node('mix-save').disabled, true);
    s.node('mix-preload').click();
    s.node('mix-save').click();
    await tick();
    assert.equal(settings.activePreset, 'Test 1');
    dialog.dispatchEvent(new s.window.Event('close'));

    settings = { ...settings, presets: [firstPreset, { name: 'Test 2', ids: ['station-1'] }] };
    dialog = await open();
    assert.equal(dialog.querySelector('[aria-label="Saved mixes"]').value, 'Test 1');
    assert.equal(dialog.querySelector('[aria-label="Mix name"]').value, 'Test 1');
});

test('filtered Library removes the confirmed station ID when names repeat and updates both views', async t => {
    const s = setup(t);
    const name = 'Thunder <Live> "Radio"';
    const stations = [
        { id: 'station-b', name, type: 'station' },
        { id: 'station-a', name, type: 'station' },
        { id: 'mix', name: 'Shuffle', isShuffle: true },
        { id: 'other', name: 'Other Radio', type: 'station' }
    ];
    s.events.Collection(stations);
    s.ui.render('library');
    assert.equal(s.node('library-shuffle-card').querySelector('.card-remove-button'), null);
    s.ui.state.libraryFilter = '"Radio"';
    s.ui.render('library');
    assert.equal(s.node('library-filter').value, '"Radio"');
    assert.equal(s.node('library-cards').querySelectorAll('.card').length, 2);
    const remove = s.node('library-cards').querySelector('[data-id="station-a"] .card-remove-button');
    assert.equal(remove.getAttribute('aria-label'), 'Remove ' + name);
    s.window.api.content.playItem = () => s.calls.push(['play']);
    s.window.api.content.removeStation = async id => {
        s.calls.push(['remove', id]);
        return true;
    };
    remove.click();
    assert.deepEqual(s.calls, [], 'The X must neither start playback nor delete without confirmation');
    s.node('station-remove-confirm').click();
    await tick();
    assert.deepEqual(s.calls, [['remove', 'station-a']]);
    assert.equal(s.node('station-remove-dialog').open, false);
    assert.equal(s.window.document.activeElement, s.node('library-filter'));
    s.node('library-filter').setSelectionRange(1, 4);
    s.events.Collection(stations.filter(station => station.id !== 'station-a'));
    assert.equal(s.node('library-filter').value, '"Radio"', 'Keep the search after removing a result');
    assert.equal(s.window.document.activeElement, s.node('library-filter'));
    assert.equal(s.node('library-filter').selectionStart, 1);
    assert.equal(s.node('library-filter').selectionEnd, 4);
    assert.equal(s.node('library-cards').querySelector('[data-id="station-a"]'), null);
    assert.equal(s.node('stations-list').querySelector('[data-id="station-a"]'), null);
    assert.ok(s.node('library-cards').querySelector('[data-id="station-b"]'), 'Keep the other identically named station');
    s.ui.render('home');
    assert.equal(s.node('home-recent').querySelector('[data-id="station-a"]'), null);
    assert.ok(s.node('home-recent').querySelector('[data-id="station-b"] .card-remove-button'));
    assert.equal(s.node('home-recent').querySelector('[data-id="mix"] .card-remove-button'), null);
});

test('Home removes from either grid without playing, while Shuffle has no removal on either page', async t => {
    const s = setup(t);
    const stations = Array.from({ length: 8 }, (_, i) => ({ id: 'station-' + i, name: 'Station ' + i,
        type: 'station', lastUpdated: new Date(2025, 0, 10 - i).toISOString() }));
    stations.push({ id: 'mix', name: 'Shuffle Stations', isShuffle: true });
    s.events.Collection(stations);
    s.window.api.content.playItem = () => s.calls.push(['play']);
    s.window.api.content.removeStation = async id => {
        s.calls.push(['remove', id]);
        s.events.Collection(s.ui.state.stations.filter(station => station.id !== id));
        return true;
    };
    assert.equal(s.node('home-more').querySelector('[data-id="mix"] .card-remove-button'), null);
    for (const [grid, id] of [['home-recent', 'station-0'], ['home-more', 'station-7']]) {
        s.node(grid).querySelector('[data-id="' + id + '"] .card-remove-button').click();
        assert.equal(s.node('station-remove-dialog').open, true);
        s.node('station-remove-confirm').click();
        await tick();
        assert.deepEqual(s.calls.at(-1), ['remove', id]);
        assert.equal(s.window.document.querySelector('.card[data-id="' + id + '"]'), null);
    }
    assert.equal(s.calls.some(call => call[0] === 'play'), false);
    assert.ok(s.window.document.querySelector('.card[data-id="mix"]'));
    s.ui.render('library');
    assert.equal(s.node('library-shuffle-card').querySelector('.card-remove-button'), null);
    s.ui.openRemoval({ id: 'mix', name: 'Shuffle Stations', isShuffle: true });
    assert.equal(s.node('station-remove-dialog').open, false);
});

test('station removal submits the confirmed ID once, survives a sidebar refresh, and handles failure with retry', async t => {
    const s = setup(t);
    s.ui.state.stations = [{ id: 'station-1', name: 'First Radio', type: 'station' }];
    s.ui.renderStations();
    let finish;
    s.window.api.content.removeStation = async id => {
        s.calls.push(['remove', id]);
        return new Promise(resolve => { finish = resolve; });
    };
    s.window.document.querySelector('.delete-btn').click();
    s.node('station-remove-confirm').click();
    s.node('station-remove-confirm').click();
    s.node('station-remove-dialog').dispatchEvent(new s.window.Event('cancel', { cancelable: true }));
    assert.deepEqual(s.calls, [['remove', 'station-1']]);
    assert.equal(s.node('station-remove-dialog').open, true);
    assert.equal(s.node('station-remove-cancel').disabled, true);
    assert.equal(s.node('station-remove-status').hidden, false);
    s.ui.state.stations.unshift({ id: 'station-2', name: 'Other Radio', type: 'station' });
    s.ui.renderStations();
    finish(false);
    await tick();
    assert.equal(s.node('station-remove-dialog').open, true);
    assert.equal(s.node('station-remove-error').hidden, false);
    assert.equal(s.node('station-remove-confirm').disabled, false);
    s.node('station-remove-confirm').click();
    assert.deepEqual(s.calls.at(-1), ['remove', 'station-1']);
    finish(true);
    await tick();
    assert.equal(s.node('station-remove-dialog').open, false);
});

test('station removal recovers from an IPC exception without leaving controls disabled', async t => {
    const s = setup(t);
    s.ui.state.stations = [{ id: 'station-1', name: 'First Radio', type: 'station' }];
    s.ui.renderStations();
    s.window.api.content.removeStation = async () => { throw new Error('IPC unavailable'); };
    s.window.document.querySelector('.delete-btn').click();
    s.node('station-remove-confirm').click();
    await tick();
    assert.equal(s.node('station-remove-dialog').open, true);
    assert.equal(s.node('station-remove-confirm').disabled, false);
    assert.equal(s.node('station-remove-cancel').disabled, false);
    assert.match(s.node('station-remove-error').textContent, /try again/);
    s.node('station-remove-cancel').click();
    assert.equal(s.node('station-remove-dialog').open, false);
});

test('Recently Played songs get the mini-player thumbs and toggle like them', async t => {
    const s = setup(t);
    let now = 1000;
    s.window.Date.now = () => (now += 10000); // clear the click cooldown between actions
    const sent = [];
    s.player.thumbUp = async token => { sent.push(['up', token]); return { success: true }; };
    s.player.thumbDown = async token => { sent.push(['down', token]); return { success: true }; };
    s.player.undoFeedback = async token => { sent.push(['undo', token]); return { success: true }; };
    const history = [
        { trackToken: 'plain', songTitle: 'Plain', feedback: null },
        { trackToken: 'liked', songTitle: 'Liked', feedback: 'liked' },
        { trackToken: 'disliked', songTitle: 'Disliked', feedback: 'disliked' },
        { trackToken: 'current', songTitle: 'Current' }
    ];
    s.ui.update({ trackToken: 'current', track: 'Current', history });
    s.open();
    const item = token => s.window.document.querySelector(`.history-item[data-token="${token}"]`);
    const btn = (token, which) => item(token).querySelector(`.history-thumb-${which}`);
    assert.equal(s.window.document.querySelectorAll('.history-item').length, 3, 'The current song is not listed');
    assert.equal(s.window.document.querySelectorAll('.history-undo-btn').length, 0);
    assert.ok(btn('plain', 'up').classList.contains('mini-thumb-btn'), 'Same controls as the mini player');
    assert.equal(btn('plain', 'up').classList.contains('liked'), false);
    assert.equal(btn('liked', 'up').classList.contains('liked'), true);
    assert.equal(btn('liked', 'up').getAttribute('aria-pressed'), 'true');
    assert.equal(btn('disliked', 'down').classList.contains('disliked'), true);
    assert.equal(item('liked').classList.contains('history-liked'), true);

    btn('plain', 'up').click(); await tick();
    btn('plain', 'down').click(); await tick();
    btn('liked', 'up').click(); await tick(); // active thumb toggles off
    btn('disliked', 'down').click(); await tick();
    btn('liked', 'down').click(); await tick(); // switching sides saves the new thumb
    assert.deepEqual(sent, [['up', 'plain'], ['down', 'plain'], ['undo', 'liked'], ['undo', 'disliked'], ['down', 'liked']]);

    // The confirmed state arrives from the main process and re-renders the list.
    s.ui.update({ history: history.map(h => h.trackToken === 'plain' ? { ...h, feedback: 'liked' } : h) });
    assert.equal(btn('plain', 'up').classList.contains('liked'), true);
    assert.equal(btn('plain', 'down').classList.contains('disliked'), false);
});

test('a failed Recently Played thumb shows an error and leaves the list unchanged', async t => {
    const s = setup(t);
    s.window.Date.now = () => 1e9;
    s.player.thumbUp = async () => ({ success: false, error: 'Could not save your thumb. Please try again.' });
    const history = [{ trackToken: 'plain', songTitle: 'Plain' }, { trackToken: 'current', songTitle: 'Current' }];
    s.ui.update({ trackToken: 'current', track: 'Current', history });
    s.open();
    const up = s.window.document.querySelector('.history-thumb-up');
    up.click(); await tick();
    assert.equal(up.classList.contains('liked'), false);
    assert.match(s.window.document.body.textContent, /Could not save your thumb/);
});

test('history thumbs escape track tokens and the list keeps its scroll position on refresh', t => {
    const s = setup(t);
    const history = Array.from({ length: 12 }, (_, i) => ({ trackToken: i === 0 ? 'a"b<c' : 'song-' + i, songTitle: 'Song ' + i }));
    s.ui.update({ trackToken: 'current', track: 'Current', history: [...history, { trackToken: 'current' }] });
    s.open();
    assert.equal(s.window.document.querySelectorAll('.history-item[data-token^="a"]').length, 1);
    assert.equal(s.window.document.querySelector('.history-item:last-child').dataset.token, 'a"b<c');
    s.window.document.querySelector('.history-list').scrollTop = 120;
    s.ui.update({ history: [...history, { trackToken: 'current' }] });
    assert.equal(s.window.document.querySelector('.history-list').scrollTop, 120);
});

test('F11 keeps the mix name across station changes and restores the direct station and mode', async t => {
    const { window: w, ui, node } = setup(t);
    const d = w.document;
    w.api.window.toggleMini = () => {};
    d.documentElement.requestFullscreen = async () => { d.fullscreenElement = d.documentElement; };
    d.exitFullscreen = async () => { d.fullscreenElement = null; };
    ui.update({ isShuffle: true, shuffleMix: { name: 'Road Trip', ids: ['station-1', 'station-2'] },
        stationName: 'Alice Merton Radio', stationModes: modes(5) });
    d.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'F11', bubbles: true }));
    await tick();
    const label = () => node('stage-nav').querySelector('strong').textContent;
    assert.equal(label(), 'Road Trip');
    ui.update({ stationId: 'station-2', stationName: 'Alessia Cara Radio', stationLoading: true });
    assert.equal(label(), 'Road Trip');
    ui.update({ stationLoading: false, trackToken: 'next', track: 'Next song' });
    assert.equal(label(), 'Road Trip');
    ui.update({ stationId: 'native', stationName: 'QuickMix', shuffleMix: null });
    assert.equal(label(), 'Pandora Shuffle');
    ui.update({ isShuffle: false, stationId: 'station-1', stationName: 'Alice Merton Radio', stationModes: modes(5) });
    assert.equal(label(), 'Alice Merton Radio  ·  Artist Only');
});

test('F11 keeps playback in one window, opens panels, and restores the prior page', async t => {
    const { window: w, ui, node } = setup(t);
    const d = w.document;
    w.api.window.toggleMini = () => {};
    d.documentElement.requestFullscreen = async () => { d.fullscreenElement = d.documentElement; };
    d.exitFullscreen = async () => { d.fullscreenElement = null; };
    const press = key => d.dispatchEvent(new w.KeyboardEvent('keydown', { key, bubbles:true }));
    w.localStorage.setItem('stage-layout', 'visualizer');
    const effect = ui.state.currentEffect;
    press('F11');
    await tick();
    assert.equal(w.localStorage.getItem('stage-layout'), 'cinema');
    assert.deepEqual(Array.from(node('stage-nav').querySelectorAll('option'), o => o.value),
        ['cinema', 'studio']);
    assert.equal(ui.state.currentEffect, effect);
    assert.equal(node('mini-thumbs').style.display, '');
    assert.equal(d.body.dataset.stage, 'cinema');
    const openPanel = value => node('stage-nav').querySelector('[data-open="'+value+'"]').click();
    openPanel('search');
    assert.equal(d.activeElement, node('search-input'));
    openPanel('library');
    assert.equal(d.activeElement, node('library-filter'));
    ui.update({ trackToken:'different', track:'New song', stationLoading:false });
    assert.equal(ui.state.currentPage, 'library');
    w.api.content.playShuffle = async () => ({success:true});
    node('library-shuffle-card').click();
    await tick();
    assert.equal(ui.state.currentPage, 'nowplaying');
    assert.equal(node('np-large-title').textContent, 'New song');
    const select = node('stage-nav').querySelector('select');
    select.value = 'studio';
    select.dispatchEvent(new w.Event('change'));
    assert.equal(d.body.dataset.stage, 'studio');
    press('Escape');
    assert.equal(ui.state.currentPage, 'home');
    assert.equal(node('stage-nav'), null);
    assert.equal(d.fullscreenElement, null);
});

test('timed lyrics follow repeated timestamps and rewind before the first line', async t => {
    const { window: w, ui, node, open, events } = setup(t);
    w.HTMLElement.prototype.scrollIntoView = () => {};
    const calls = [];
    w.api.content.fetchLyrics = async (...args) => {
        calls.push(args);
        return { success: true, lyrics: '[ar:Artist]\n[0:03][00:20.5]Repeat\n[00:12.123]Middle\n[0:30:01]End' };
    };
    const song = { track: 'Title (Part II)', artist: 'Artist', duration: 45, album: 'Album', trackToken: 'current' };
    ui.update(song);
    open();
    node('lyrics-btn').click();
    await tick();
    assert.deepEqual(calls, [['Artist', song.track, 'Album', 45]]);
    const active = () => node('lyrics-content').querySelector('.active')?.textContent;
    for (const [seconds, expected] of [[0, undefined], [3, 'Repeat'], [13, 'Middle'], [21, 'Repeat'], [31, 'End'], [0, undefined]]) {
        ui.syncLyrics(seconds);
        assert.equal(active(), expected);
    }
    ui.syncLyrics(13);
    events.State({ ...song, feedback: 'thumbDown', isPlaying: false });
    assert.equal(active(), 'Middle');
    await new Promise(resolve => setTimeout(resolve, 420));
    assert.equal(calls.length, 1);
});

test('untimed lyrics are labeled, escaped and readable without highlighting', async t => {
    const { window: w, ui, node, open } = setup(t);
    w.api.content.fetchLyrics = async () => ({ success: true, lyrics: 'Text <br>\nMore text' });
    ui.update({ artist: 'Artist' });
    open();
    node('lyrics-btn').click();
    await tick();
    const content = node('lyrics-content');
    assert.match(content.querySelector('.lyrics-note').textContent, /No timing/);
    assert.equal(content.querySelector('.lyrics-plain').textContent, 'Text <br>\nMore text');
    assert.equal(content.querySelector('br'), null);
    assert.equal(content.querySelector('.active'), null);
});

function radioHome(t) {
    const s = setup(t);
    const { window, ui, events } = s;
    const stations = Array.from({ length: 12 }, (_, i) => ({
        id: 'station-' + i, stationId: 'station-' + i, name: 'Station ' + i, image: 'https://fixture.invalid/' + i
    }));
    const choose = selector => window.document.querySelector(selector);
    window.api.content.getMix = async () => ({ mode: 'pandora', ids: [], presets: [{ name: 'Focus', ids: ['station-1'] }] });
    window.api.content.queue = async (action, item) => { if (action !== 'get') s.calls.push([action, item.id]); };
    events.LoginStatus({ isLoggedIn: true, premium: true, historyKey: 'first' });
    events.Collection(stations);
    assert.ok(s.node('home-recent'));
    ui.render('settings');
    s.node('home-layout').click();
    choose('#home-layout-menu [value=radio]').click();
    ui.render('home');
    return { ...s, choose, stations };
}

test('Jump back in follows manual order across refreshed shuffle dates on both layouts', t => {
    const { window, ui, events, stations, choose } = radioHome(t);
    const rows = stations.map((s, i) => ({ ...s, homeIndex: i,
        lastUpdated: new Date(Date.UTC(2026, 0, i + 1)).toISOString() })).reverse();
    const tiles = () => Array.from(window.document.querySelectorAll('.radio-grid .radio-tile'), node => node.dataset.id);
    ui.update({ isShuffle: true, stationId: 'station-10', isPlaying: true });
    events.Collection(rows);
    assert.deepEqual(tiles(), stations.slice(0, 8).map(s => s.id));
    choose('.radio-tile[data-id="station-3"] .radio-pin').click();
    const pinned = tiles();
    assert.equal(pinned[0], 'station-3');
    events.Collection(rows.toReversed().map(s => ({ ...s, lastUpdated: '2027-01-01T00:00:00Z' })));
    assert.deepEqual(tiles(), pinned);
    ui.render('settings');
    choose('#home-layout').click();
    choose('#home-layout-menu [value=classic]').click();
    ui.render('home');
    events.Collection(rows);
    assert.deepEqual(Array.from(window.document.querySelectorAll('#home-recent .card'), node => node.dataset.id),
        stations.slice(0, 6).map(s => s.id));
});

test('idle New Home features the last heard mix without starting playback or changing the picker', async t => {
    const { window, ui, choose } = radioHome(t);
    const ids = ['station-1', 'station-2', 'station-3', 'station-4'];
    const lastShuffle = { mode: 'custom', activePreset: 'Evening', ids };
    const content = window.api.content;
    let plays = 0;
    content.getMix = async () => ({ mode: 'pandora', ids: [], presets: [{ name: 'Evening', ids }], lastShuffle });
    content.playLastShuffle = async () => { plays++; };
    ui.state.playerState = {};
    await window.RadioHome.refreshMix();
    assert.equal(choose('.radio-feature h1').textContent, 'Evening');
    assert.equal(choose('.radio-feature .radio-badge').textContent, 'Local Shuffle');
    assert.equal(choose('.radio-live span').textContent, 'Last mix');
    assert.equal(choose('.radio-action').textContent.trim(), 'Play mix');
    assert.equal(choose('.radio-play-mix').title, 'Play Pandora Shuffle');
    assert.equal(choose('.radio-cover').querySelectorAll('img').length, 4);
    assert.equal(choose('.radio-feature .radio-pin'), null);
    assert.equal(ui.state.playerState.isShuffle, undefined);
    assert.equal(plays, 0);
    choose('.radio-action').click();
    choose('.radio-sleeve').click();
    assert.equal(plays, 1);
    await tick();
    choose('.radio-sleeve').click();
    assert.equal(plays, 2);
    ui.update({ stationId: 'station-1', isShuffle: true, shuffleMix: { name: 'Evening', ids, all: false }, isPlaying: true });
    assert.equal(choose('.radio-action').textContent.trim(), 'Open player');
    assert.equal(choose('.radio-live span').textContent, 'On air');
    ui.update({ stationId: 'station-2', isShuffle: false, shuffleMix: null, isPlaying: false });
    assert.equal(choose('.radio-feature h1').textContent, 'Station 2');
    assert.equal(choose('.radio-live span').textContent, 'Paused');
});

test('Home restores both covers before Play even when the station collection arrives after login', async t => {
    const { window, ui, choose, events, stations } = radioHome(t);
    const ids = stations.map(station => station.id);
    const last = { name: 'All Stations', ids, stationOrder: [8, 3, 6, 2].map(i => ids[i]) };
    const other = { name: 'Other', ids, stationOrder: [7, 9, 2, 4].map(i => ids[i]) };
    let selected = last;
    ui.state.playerState = {};
    ui.state.stations = [];
    window.api.content.getMix = async () => ({
        mode: 'custom', activePreset: selected.name, ids,
        presets: ui.state.stations.length ? [last, other] : [{ name: last.name, ids }],
        lastShuffle: { mode: 'custom', activePreset: last.name, ids }
    });
    ui.render('library');
    ui.render('home');
    await tick();
    events.Collection(stations);
    await tick();
    const covers = selector => Array.from(choose(selector).querySelectorAll('img'), img => img.src);
    const images = indices => indices.map(i => stations[i].image);
    assert.deepEqual(covers('.radio-cover'), images([8, 3, 6, 2]));
    assert.deepEqual(covers('.radio-stack'), images([8, 3, 6]));
    assert.equal(choose('.radio-live span').textContent, 'Last mix');
    ui.update({ isPlaying: true, isShuffle: true, stationId: ids[8], shuffleMix: { ...last, all: false } });
    assert.deepEqual(covers('.radio-cover'), images([8, 3, 6, 2]), 'Play keeps the same artwork');
    assert.deepEqual(covers('.radio-stack'), images([8, 3, 6]));
    ui.state.playerState = {};
    selected = other;
    await window.RadioHome.refreshMix();
    assert.deepEqual(covers('.radio-cover'), images([8, 3, 6, 2]));
    assert.deepEqual(covers('.radio-stack'), images([7, 9, 2]));
});

test('idle mix covers use saved membership order when every Jump back in tile changes', async t => {
    const { window, ui, choose, events, stations } = radioHome(t);
    ui.state.playerState = {};
    const last = { name: 'All Stations', ids: stations.map(s => s.id).reverse() };
    const selected = { name: 'Other', ids: ['station-4', 'gone', 'station-4', 'station-1', 'station-5', 'station-2'] };
    window.api.content.getMix = async () => ({
        mode: 'custom', activePreset: selected.name, ids: selected.ids, presets: [last, selected],
        lastShuffle: { mode: 'custom', activePreset: last.name, ids: last.ids }
    });
    const covers = selector => Array.from(choose(selector).querySelectorAll('img'), img => img.src);
    const images = ids => ids.map(i => stations[i].image);
    const verify = () => {
        assert.deepEqual(covers('.radio-cover'), images([11, 10, 9, 8]));
        assert.deepEqual(covers('.radio-stack'), images([4, 1, 5]));
        assert.match(choose('.radio-source small').textContent, /^4 stations/);
    };
    await window.RadioHome.refreshMix();
    assert.deepEqual(covers('.radio-grid').slice(0, 6), images([0, 1, 2, 3, 4, 5]));
    verify();
    const original = choose('.radio-cover img');
    events.Collection(stations.map((s, i) => ({ ...s, lastUpdated: i >= 6 ? 20000 - i : 0 })));
    await window.RadioHome.refreshMix();
    assert.deepEqual(covers('.radio-grid').slice(0, 6), images([6, 7, 8, 9, 10, 11]));
    assert.equal(choose('.radio-cover img'), original);
    verify();
    ui.render('library');
    ui.render('home');
    await tick();
    verify();
    events.Collection(stations.map((s, i) => ({ ...s, canShuffleStation: i !== 10 && i !== 1 })));
    assert.deepEqual(covers('.radio-cover'), images([11, 9, 8, 7]));
    assert.deepEqual(covers('.radio-stack'), images([4, 5, 2]));
    ui.update({ isPlaying: true, isShuffle: true, stationId: stations[5].id, shuffleMix: {
        ...last, all: false, stationOrder: [5, 2, 11, 8].map(i => stations[i].id)
    } });
    assert.deepEqual(covers('.radio-cover'), images([5, 2, 11, 8]));
    assert.deepEqual(covers('.radio-stack'), images([4, 5, 2]));
});

test('an unnamed all-stations mix keeps its artwork when the collection order changes', async t => {
    const { window, ui, choose, events, stations } = radioHome(t);
    ui.state.playerState = {};
    const all = { mode: 'all', ids: [] };
    window.api.content.getMix = async () => ({ ...all, lastShuffle: all });
    await window.RadioHome.refreshMix();
    const covers = selector => Array.from(choose(selector).querySelectorAll('img'), img => img.src);
    const original = covers('.radio-cover');
    assert.equal(new Set(original).size, 4);
    events.Collection([...stations].reverse());
    await window.RadioHome.refreshMix();
    assert.deepEqual(covers('.radio-cover'), original);
    assert.deepEqual(covers('.radio-stack'), original.slice(0, 3));
});

test('idle Home falls back for unavailable members and supports Pandora Shuffle without local artwork', async t => {
    const { window, ui, choose } = radioHome(t);
    ui.state.playerState = {};
    const settings = { mode: 'pandora', ids: [], lastShuffle: { mode: 'custom', ids: ['gone'], activePreset: 'Old' } };
    window.api.content.getMix = async () => settings;
    await window.RadioHome.refreshMix();
    assert.equal(choose('.radio-action').textContent.trim(), 'Play station');
    settings.lastShuffle = { mode: 'pandora', ids: [] };
    await window.RadioHome.refreshMix();
    assert.equal(choose('.radio-feature h1').textContent, 'Pandora Shuffle');
    assert.equal(choose('.radio-badge'), null);
    assert.equal(choose('.radio-action').textContent.trim(), 'Play mix');
    assert.ok(choose('.radio-cover svg'));
});

test('Pandora Shuffle keeps its icon and member count on idle Home and across track changes', async t => {
    const { window, ui, choose, events, stations } = radioHome(t);
    const collect = count => events.Collection([...stations, {
        id: 'shuffle', name: 'Shuffle', isShuffle: true, shuffleStationIds: stations.slice(0, count).map(s => s.id)
    }]);
    const checkPandora = count => {
        assert.equal(choose('.radio-feature h1').textContent, 'Pandora Shuffle');
        assert.equal(choose('.radio-source small').textContent, count === 1 ? '1 station' : count + ' stations');
        for (const target of ['.radio-cover', '.radio-stack']) {
            assert.equal(choose(target + ' img'), null);
            assert.ok(choose(target + '.radio-pandora-shuffle svg'));
        }
    };
    ui.state.playerState = {};
    collect(6);
    window.api.content.getMix = async () => ({ mode: 'pandora', ids: [], lastShuffle: { mode: 'pandora', ids: [] } });
    await window.RadioHome.refreshMix();
    assert.equal(choose('.radio-live span').textContent, 'Last mix');
    checkPandora(6);
    ui.update({ stationId: 'shuffle', isShuffle: true, isPlaying: true, trackToken: 'first', coverArt: stations[0].image });
    assert.equal(choose('.radio-live span').textContent, 'On air');
    checkPandora(6);
    ui.update({ trackToken: 'next', coverArt: stations[1].image });
    checkPandora(6);
    collect(1);
    checkPandora(1);
});

test('selecting Pandora Shuffle and a local mix changes only the picker artwork until playback switches', async t => {
    const { window, ui, node, choose, events, stations } = radioHome(t);
    const mix = { name: 'Focus', ids: stations.slice(0, 3).map(s => s.id) };
    events.Collection([...stations, { id: 'shuffle', isShuffle: true, name: 'Shuffle', shuffleStationIds: [stations[5].id] }]);
    let saved = { mode: 'pandora', ids: [], presets: [mix] };
    window.api.content.getMix = async () => saved;
    window.api.content.saveMix = async draft => { saved = draft; return true; };
    const pick = async choice => {
        node('radio-mix').click();
        choose(`#radio-mix-menu [value="${choice}"]`).click();
        await tick();
        assert.equal(node('radio-mix').value, choice);
    };
    const playLocal = order => ui.update({
        stationId: stations[order[0]].id, isShuffle: true,
        shuffleMix: { ...mix, all: false, stationOrder: order.map(i => stations[i].id) }
    });
    const checkLocal = (target, order) => {
        assert.equal(choose(target + '.radio-pandora-shuffle'), null);
        assert.deepEqual(Array.from(choose(target).querySelectorAll('img'), img => img.src), order.map(i => stations[i].image));
    };
    await window.RadioHome.refreshMix();
    ui.update({ stationId: 'shuffle', isShuffle: true, shuffleMix: null });
    await pick('preset:Focus');
    assert.ok(choose('.radio-cover.radio-pandora-shuffle svg'));
    assert.equal(choose('.radio-cover img'), null);
    checkLocal('.radio-stack', [0, 1, 2]);
    playLocal([1, 2, 0]);
    checkLocal('.radio-cover', [1, 2, 0]);
    checkLocal('.radio-stack', [1, 2, 0]);
    await pick('pandora');
    checkLocal('.radio-cover', [1, 2, 0]);
    playLocal([2, 0, 1]);
    checkLocal('.radio-cover', [2, 0, 1]);
    assert.ok(choose('.radio-stack.radio-pandora-shuffle svg'));
    assert.equal(choose('.radio-stack img'), null);
    assert.equal(choose('.radio-source small').textContent, '1 station');
});

test('Home layout preserves implicit Classic for upgrades and recognizes an existing New Home (Beta) preference', t => {
    const { ui, window, node } = setup(t);
    ui.render('settings');
    const label = () => node('home-layout').textContent.trim();
    assert.equal(label(), 'Classic');
    assert.deepEqual([...node('home-layout-menu').querySelectorAll('[role=option]')].map(el => el.textContent.trim()),
        ['Classic', 'New Home (Beta)']);
    window.localStorage.setItem('panedora-home-layout', 'radio');
    ui.render('settings');
    assert.equal(label(), 'New Home (Beta)');
    assert.equal(node('home-layout').getAttribute('aria-label'), 'Home layout, New Home (Beta)');
    assert.equal(window.localStorage.getItem('panedora-home-layout'), 'radio');
});

test('New Home keeps the sleeve and tuning menu on pause and opens the windowed player without toggling playback', async t => {
    const { ui, choose, node, calls, window } = radioHome(t);
    await tick();
    const sleeve = choose('.radio-sleeve');
    assert.ok(sleeve);
    assert.equal(choose('.radio-action').textContent.trim(), 'Open player');
    node('np-mode-select').click();
    ui.update({ isPlaying: false });
    assert.equal(choose('.radio-sleeve'), sleeve);
    assert.equal(node('np-mode-menu').hidden, false);
    assert.equal(choose('.radio-live span').textContent, 'Paused');
    const count = calls.length;
    sleeve.click();
    assert.ok(choose('.radio-player'));
    assert.doesNotMatch(choose('.np-toolbar').textContent, /now playing/i);
    assert.equal(ui.state.playerState.isPlaying, false);
    assert.equal(calls.slice(count).some(([action]) => action === 'play'), false);
    node('np-back-btn').click();
    assert.ok(node('radio-home'));
    ui.render('settings');
    node('home-layout').click();
    choose('#home-layout-menu [value=classic]').click();
    ui.render('home');
    assert.ok(node('home-recent'));
    assert.equal(window.localStorage.getItem('panedora-home-layout'), 'classic');
});

test('pinning the featured station puts it first in Jump back in after switching away', t => {
    const { ui, choose } = radioHome(t);
    const pin = choose('.radio-feature .radio-pin');
    assert.match(pin.title, /Pin Station 1 to Jump back in/);
    pin.click();
    assert.equal(pin.getAttribute('aria-pressed'), 'true');
    assert.match(pin.title, /Unpin Station 1 from Jump back in/);
    assert.equal(choose('.radio-tile[data-id="station-1"]'), null);
    ui.update({ stationId: 'station-2' });
    assert.equal(choose('.radio-tile').dataset.id, 'station-1');
    choose('.radio-tile .radio-pin').click();
    assert.equal(choose('.radio-tile').dataset.id, 'station-0');
});

test('New Home identifies the artist and playback source without changing the station controls', t => {
    const { ui, choose } = radioHome(t);
    const card = selector => choose('.radio-feature ' + selector);
    assert.equal(card('.radio-wash'), null);
    assert.equal(card('.radio-artist'), null);
    ui.update({ stationId: null, onDemand: true, onDemandSource: 'song', track: 'Same title', artist: 'A & B' });
    assert.equal(card('h1').textContent, 'Same title');
    assert.equal(card('.radio-artist').textContent, 'A & B');
    assert.equal(card('.radio-origin').textContent, 'On demand');
    assert.equal(card('.radio-live span').textContent, 'Playing');
    assert.equal(card('.radio-pin'), null);
    ui.update({ onDemandSource: 'queue', queue: [] });
    assert.equal(card('.radio-origin').textContent, 'From queue');
    ui.update({ artist: 'New <artist>' });
    assert.equal(card('.radio-artist').textContent, 'New <artist>');
    assert.equal(card('.radio-artist artist'), null);
    const sleeve = card('.radio-sleeve');
    ui.update({ isPlaying: false });
    assert.equal(card('.radio-sleeve'), sleeve);
    assert.equal(card('.radio-live span').textContent, 'Paused');
    ui.update({ onDemandSource: 'album' });
    assert.equal(card('.radio-origin').textContent, 'Album');
    ui.update({ stationId: 'station-2', onDemand: false, isPlaying: true });
    assert.equal(card('.radio-origin'), null);
    assert.equal(card('.radio-artist'), null);
    assert.equal(card('.radio-live span').textContent, 'On air');
    assert.ok(card('.radio-pin'));
});

test('New Home limits Jump back in, isolates pins by account and preserves player history with Play again off', async t => {
    const { ui, choose, node, events, window, calls } = radioHome(t);
    const many = selector => window.document.querySelectorAll(selector);
    const history = Array.from({ length: 20 }, (_, i) => ({ songTitle: 'Last ' + i, trackToken: 't' + i, catalogId: 'TR:' + i }));
    ui.update({ history: history.concat({ trackToken: 'current', catalogId: 'TR:44' }) });
    assert.equal(many('.radio-tile').length, 8);
    assert.equal(many('.radio-song').length, 4);
    choose('.radio-song .queue-add').click();
    assert.deepEqual(calls.at(-1), ['add', 'TR:19']);
    many('.radio-tile .radio-pin')[2].click();
    assert.equal(choose('.radio-tile').dataset.id, 'station-3');
    ui.render('settings');
    node('home-history').click();
    ui.render('home');
    assert.equal(many('.radio-tile').length, 8);
    assert.equal(choose('.radio-recent').hidden, true);
    choose('.radio-sleeve').click();
    assert.equal(many('.np-history .history-item').length, 20);
    assert.equal(many('.np-history .queue-add').length, 20);
    events.LoginStatus({ isLoggedIn: true, historyKey: 'second' });
    assert.equal(choose('.radio-tile').dataset.id, 'station-0');
    assert.equal(node('queue-button'), null);
    events.LoginStatus({ isLoggedIn: true, premium: true, historyKey: 'first' });
    assert.equal(choose('.radio-tile').dataset.id, 'station-3');
});

test('Library keeps every pin after Shuffle while Jump back in shows only the eight newest eligible pins', t => {
    const { ui, choose, node, window, stations } = radioHome(t);
    const ids = selector => [...window.document.querySelectorAll(selector)].map(card => Number(card.dataset.id.split('-')[1]));
    const library = () => ids('#library-cards .card[data-id]');
    const pin = i => choose(`#library-cards [data-id="station-${i}"] .radio-pin`);
    ui.render('library');
    const filter = node('library-filter');
    for (let i = 2; i <= 11; i++) pin(i).click();
    assert.equal(node('library-cards').firstElementChild.id, 'library-shuffle-card');
    assert.deepEqual(library(), [11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 0, 1]);
    assert.equal(node('library-cards').querySelectorAll('.radio-pin[aria-pressed=true]').length, 10);
    const newest = pin(11);
    newest.focus();
    newest.click();
    assert.deepEqual(library(), [10, 9, 8, 7, 6, 5, 4, 3, 2, 0, 1, 11]);
    assert.equal(window.document.activeElement, newest);
    newest.click();
    assert.equal(node('library-filter'), filter);
    assert.deepEqual(ui.state.stations.map(s => s.id), stations.map(s => s.id));

    ui.render('home');
    assert.deepEqual(ids('.radio-tile'), [11, 10, 9, 8, 7, 6, 5, 4]);
    ui.update({ stationId: 'station-10', stationName: 'Station 10' });
    assert.deepEqual(ids('.radio-tile'), [11, 9, 8, 7, 6, 5, 4, 3]);
    choose('.radio-tile .radio-pin').click();
    assert.deepEqual(ids('.radio-tile'), [9, 8, 7, 6, 5, 4, 3, 2]);
    ui.render('library');
    assert.deepEqual(library(), [10, 9, 8, 7, 6, 5, 4, 3, 2, 0, 1, 11]);
});

test('a failed station pin write leaves both Library and Home unchanged until retry', t => {
    const { ui, choose, window } = radioHome(t);
    ui.render('library');
    const pin = () => choose('#library-cards [data-id="station-9"] .radio-pin');
    const storage = window.Storage.prototype;
    const write = storage.setItem;
    storage.setItem = () => { throw new Error('Storage full'); };
    try { pin().click(); }
    finally { storage.setItem = write; }
    assert.equal(pin().getAttribute('aria-pressed'), 'false');
    assert.match(choose('.error-toast')?.textContent || '', /could not save.*pin/i);
    ui.render('home');
    assert.equal(choose('.radio-grid [data-id="station-9"]'), null);
    ui.render('library');
    assert.equal(pin().getAttribute('aria-pressed'), 'false');
    pin().click();
    assert.equal(pin().getAttribute('aria-pressed'), 'true');
    assert.deepEqual(JSON.parse(window.localStorage.getItem('panedora-pins-first')), ['station-9']);
});

test('Library respects filters, account-specific pins and the Classic alphabetical order', t => {
    const { ui, choose, events, node, window } = radioHome(t);
    const names = () => [...node('library-cards').querySelectorAll('.card[data-id] .card-title')].map(el => el.textContent);
    ui.render('library');
    const alphabetical = names();
    choose('[data-id="station-9"] .radio-pin').click();
    ui.state.libraryFilter = 'Station 1';
    ui.render('library');
    assert.equal(node('library-shuffle-card'), null);
    const toggle = choose('#library-cards [data-id="station-11"] .radio-pin');
    toggle.click();
    assert.deepEqual(names(), ['Station 11', 'Station 1', 'Station 10']);
    assert.equal(node('library-filter').value, 'Station 1');
    toggle.click();
    assert.deepEqual(names(), ['Station 1', 'Station 10', 'Station 11']);
    ui.state.libraryFilter = '';
    events.LoginStatus({ isLoggedIn: true, historyKey: 'second' });
    ui.render('library');
    assert.deepEqual(names(), alphabetical);
    events.LoginStatus({ isLoggedIn: true, historyKey: 'first' });
    ui.render('library');
    assert.equal(names()[0], 'Station 9');
    window.localStorage.setItem('panedora-home-layout', 'classic');
    ui.render('library');
    assert.deepEqual(names(), alphabetical);
    assert.equal(choose('#library-cards .radio-pin'), null);
});

function albumSearch(t) {
    const s = radioHome(t);
    const { ui, window, events } = s;
    const item = { id: 'AL:3', name: 'Night <Ride>', artist: 'Test' };
    const album = { ...item, year: 2025, tracks: ['TR:4', 'TR:5', 'TR:4'].map((id, i) => ({
        id, title: 'Song <' + i + '>', artist: i ? 'Test' : 'Guest', duration: 73, playable: i !== 1
    })) };
    const plays = [];
    window.api.content.album = async id => id === item.id ? album : { error: 'Unknown album' };
    window.api.content.playAlbum = async choice => { plays.push({ ...choice }); return { success: true }; };
    ui.state.searchQuery = 'night';
    ui.render('search');
    const results = { query: 'night', onDemand: true, albums: [item], artists: [{ id: 'AR:4', name: 'Test' }] };
    events.SearchResults(results);
    return { ...s, plays, results, album };
}

test('Premium album browsing leaves playback alone, selects original slots and uses the shared queue', async t => {
    const { ui, choose, node, calls, plays, events, results } = albumSearch(t);
    assert.equal(choose('#search-albums button').getAttribute('aria-label'), 'Browse Night <Ride>');
    node('main-scroll').scrollTop = 210;
    choose('#search-albums .card').click();
    assert.equal(node('album-play').disabled, true);
    await tick();
    assert.equal(node('search-container').style.display, 'none');
    assert.equal(choose('#catalog-album h1').textContent, 'Night <Ride>');
    assert.match(choose('.album-meta').textContent, /2025.*3 songs.*3 min 39 sec/);
    assert.equal(ui.state.playerState.track, 'Current Song');
    const list = node('album-tracks');
    assert.equal(list.children.length, 3);
    assert.equal(choose('#catalog-album .lv-collect'), null, 'the standalone browser has no collection adapter');
    const row = index => list.children[index];
    assert.match(row(0).textContent, /Song <0> · Guest/);
    assert.equal(row(1).querySelector('.album-track').disabled, true);
    assert.match(row(1).textContent, /Unavailable/);
    assert.equal(row(1).querySelector('.queue-add'), null);
    row(0).querySelector('.queue-add').click();
    assert.deepEqual(calls.at(-1), ['add', 'TR:4']);
    assert.deepEqual(plays, []);
    ui.update({ queue: [{ id: 'TR:4' }] });
    assert.equal(list.querySelectorAll('.queue-add[aria-pressed=true]').length, 2);
    node('album-play').click();
    node('album-shuffle').click();
    row(2).querySelector('.album-track').click();
    assert.deepEqual(plays, [
        { albumId: 'AL:3', startIndex: 0, shuffle: false },
        { albumId: 'AL:3', startIndex: 0, shuffle: true },
        { albumId: 'AL:3', startIndex: 2, shuffle: false, trackId: 'TR:4' }
    ]);
    ui.update({ onDemand: true, albumPlayback: true, albumId: 'AL:3', albumIndex: 2, albumShuffle: true });
    assert.equal(choose('.album-row.is-current'), row(2), 'duplicate recordings keep their own positions');
    assert.equal(choose('.album-track[aria-current=true]'), row(2).querySelector('button'));
    assert.ok(node('album-shuffle').classList.contains('is-current'));
    ui.update({ albumIndex: 0, trackToken: 'next', isPlaying: false });
    assert.equal(choose('.album-row.is-current'), row(0));
    assert.equal(row(2).querySelector('[aria-current]'), null);
    ui.update({ trackEnded: true });
    assert.equal(choose('.album-row.is-current'), null);
    ui.update({ trackEnded: false, albumId: 'AL:9' });
    assert.equal(choose('.album-row.is-current'), null);
    ui.update({ albumPlayback: false, onDemand: false, isShuffle: true });
    events.SearchResults(results);
    assert.equal(node('album-tracks'), list, 'late search results and track changes keep the page intact');
    node('album-back').click();
    assert.equal(node('main-scroll').scrollTop, 210);
    assert.equal(node('search-container').style.display, 'block');
    assert.equal(choose('#search-albums .card:focus'), choose('#search-albums .card'));
});

test('album details use Library bookmarks for the release and playable tracks independently of queue and playback', async t => {
    const { window, choose, node, calls, plays, album } = albumSearch(t);
    const edits = [];
    window.DesktopLibrary = {
        collectionButton(item) {
            const button = window.document.createElement('button');
            button.className = 'lv-collect';
            button.onclick = () => edits.push(item.id);
            return button;
        }
    };
    choose('#search-albums .card').click();
    const bookmark = choose('#catalog-album .radio-actions .lv-collect');
    bookmark.click();
    await tick();
    assert.equal(choose('#catalog-album .radio-actions .lv-collect'), bookmark);
    const rows = node('album-tracks').children;
    rows[0].querySelector('.lv-collect').click();
    assert.equal(rows[1].querySelector('.lv-collect'), null);
    rows[2].querySelector('.lv-collect').click();
    assert.deepEqual(edits, [album.id, album.tracks[0].id, album.tracks[2].id]);
    assert.deepEqual(plays, []);
    assert.ok(!calls.some(([action]) => action === 'add'));
    rows[0].querySelector('.queue-add').click();
    assert.deepEqual(calls.at(-1), ['add', 'TR:4']);
    assert.equal(edits.length, 3);
});

test('Repeat starts off, follows the active or queued album and clears when that session ends', async t => {
    const { window, ui, choose, node, plays } = albumSearch(t);
    const changes = [];
    window.api.content.repeatAlbum = async (id, enabled) => {
        changes.push([id, enabled]);
        ui.update({ albumRepeat: enabled });
        return true;
    };
    const pressed = () => node('album-repeat').getAttribute('aria-pressed');
    choose('#search-albums .card').click();
    assert.ok(node('album-repeat').disabled);
    await tick();
    assert.equal(pressed(), 'false');
    node('album-repeat').click();
    assert.equal(pressed(), 'true');
    assert.deepEqual(changes, []);
    assert.deepEqual(plays, []);
    ui.update({ repeatAlbumId: 'AL:9', albumRepeat: false });
    assert.equal(pressed(), 'true', 'another album cannot overwrite this choice');
    node('album-shuffle').click();
    assert.deepEqual(plays, [{ albumId: 'AL:3', startIndex: 0, shuffle: true, repeat: true }]);
    ui.update({ albumPlayback: true, albumId: 'AL:3', albumIndex: 0, repeatAlbumId: 'AL:3', albumRepeat: true });
    node('album-back').click();
    choose('#search-albums .card').click();
    await tick();
    assert.equal(pressed(), 'true');
    ui.update({ stationLoading: true });
    assert.ok(node('album-repeat').disabled);
    ui.update({ stationLoading: false });
    node('album-repeat').click();
    await tick();
    assert.equal(pressed(), 'false');
    ui.update({ albumPlayback: false, albumId: null, albumIndex: null, repeatAlbumId: 'AL:3' });
    node('album-repeat').click();
    await tick();
    assert.deepEqual(changes, [['AL:3', false], ['AL:3', true]]);
    assert.equal(pressed(), 'true');
    assert.equal(choose('.album-row.is-current'), null);
    assert.equal(plays.length, 1, 'changing repeat must not restart playback');
    window.api.content.repeatAlbum = async () => false;
    node('album-repeat').click();
    await tick();
    assert.match(choose('.error-toast').textContent, /repeat/);
    assert.equal(pressed(), 'true');
    ui.update({ repeatAlbumId: null, albumRepeat: false });
    assert.equal(pressed(), 'false');
    choose('.album-track').click();
    assert.deepEqual(plays[1], { albumId: 'AL:3', startIndex: 0, shuffle: false, trackId: 'TR:4' });
});

test('artist albums support keyboard navigation, retry, and disabled actions when rights are missing', async t => {
    const { window, choose, node, results, album } = albumSearch(t);
    window.api.content.artist = async () => results;
    choose('#search-artists .card').click();
    await tick();
    window.api.content.album = async () => ({ error: 'Offline <retry>' });
    function key(name, target = window.document) {
        target.dispatchEvent(new window.KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));
    }
    key('Enter', choose('#search-albums .card'));
    await tick();
    assert.match(node('album-back').textContent, /Back to artist/);
    assert.match(choose('.empty-state').textContent, /Offline <retry>/);
    album.tracks.forEach(track => { track.playable = false; });
    window.api.content.album = async () => album;
    node('album-retry').click();
    await tick();
    assert.ok(node('album-play').disabled && node('album-shuffle').disabled && node('album-repeat').disabled);
    assert.equal(choose('#album-tracks button:enabled'), null);
    key('Escape');
    assert.ok(node('artist-radio'));
    node('catalog-back').click();
    assert.ok(node('search-artists'));
});

test('leaving an album drops late loads and playback errors, and Plus does not offer albums', async t => {
    const { ui, window, choose, node, events, album, results } = albumSearch(t);
    let finish;
    window.api.content.album = () => new Promise(resolve => { finish = resolve; });
    choose('#search-albums .card').click();
    node('album-back').click();
    finish(album);
    await tick();
    assert.equal(node('catalog-album'), null);
    choose('#search-albums .card').click();
    finish(album);
    await tick();
    window.api.content.playAlbum = () => new Promise(resolve => { finish = resolve; });
    node('album-play').click();
    ui.render('home');
    finish({ error: 'Old selection' });
    await tick();
    assert.equal(choose('.error-toast'), null);
    ui.render('search');
    choose('#search-albums .card').click();
    events.LoginStatus({ isLoggedIn: false });
    events.LoginStatus({ isLoggedIn: true, premium: false });
    finish(album);
    await tick();
    assert.equal(ui.state.catalogAlbum, null);
    ui.state.searchQuery = 'night';
    ui.render('search');
    events.SearchResults(results);
    assert.equal(choose('#search-albums'), null);
    assert.equal(node('catalog-album'), null);
});

test('clearing Search removes queue buttons and ignores delayed results', t => {
    const { ui, window, events, node, choose } = radioHome(t);
    ui.render('search');
    const type = value => {
        node('search-input').value = value;
        node('search-input').dispatchEvent(new window.Event('input'));
    };
    const results = { query: 'rain', onDemand: true, songs: [{ id: 'TR:4', title: 'Rain', artist: 'Test' }] };
    type('rain');
    events.SearchResults(results);
    assert.ok(choose('#search-songs .queue-add'));
    type('');
    assert.equal(node('search-songs'), null);
    events.SearchResults(results);
    assert.equal(ui.state.searchResults, null);
    type('wind');
    events.SearchResults(results);
    assert.equal(node('search-songs'), null);
    events.SearchResults({ ...results, query: 'wind' });
    assert.ok(node('search-songs'));
    type('w');
    assert.equal(node('search-songs'), null);
});

test('returning to Search keeps results and reselecting Search clears them and focuses the field', async t => {
    const { ui, window, events, node, choose } = radioHome(t);
    const search = choose('.nav-item[data-page="search"]');
    const field = node('search-input');
    const results = { query: 'rain', onDemand: true, songs: [{ id: 'TR:4', title: 'Rain', artist: 'Test' }] };
    const queries = [];
    window.api.content.search = async query => queries.push(query);
    search.click();
    field.value = 'rain';
    field.dispatchEvent(new window.Event('input'));
    choose('.nav-item[data-page="home"]').click();
    events.SearchResults(results);
    assert.equal(ui.state.currentPage, 'home');
    search.click();
    assert.equal(field.value, 'rain');
    assert.ok(choose('#search-songs .queue-add'));
    search.click();
    assert.equal(field.value, '');
    assert.equal(window.document.activeElement, field);
    assert.equal(ui.state.searchQuery, '');
    assert.equal(ui.state.searchResults, null);
    events.SearchResults(results);
    assert.equal(node('search-songs'), null);
    assert.match(choose('.empty-state').textContent, /Search Pandora/);
    await new Promise(resolve => window.setTimeout(resolve, 350));
    assert.deepEqual(queries, [], 'cleared text cannot trigger a pending lookup');
});

test('reselecting Search leaves an artist page and ignores its late response', async t => {
    const { ui, window, events, node, choose } = radioHome(t);
    const pending = Promise.withResolvers();
    window.api.content.artist = () => pending.promise;
    ui.state.searchQuery = node('search-input').value = 'guest';
    const search = choose('.nav-item[data-page="search"]');
    search.click();
    events.SearchResults({ query: 'guest', onDemand: true, artists: [{ id: 'AR:1', name: 'Guest', type: 'artist' }] });
    choose('#search-artists .card').click();
    assert.ok(node('catalog-back'));
    search.click();
    pending.resolve({ songs: [{ id: 'TR:4', title: 'Rain' }] });
    await tick();
    assert.equal(ui.state.catalogArtist, null);
    assert.equal(node('catalog-back'), null);
    assert.equal(node('search-songs'), null);
    assert.equal(node('search-input').value, '');
    assert.match(choose('.empty-state').textContent, /Search Pandora/);
});

test('a rejected search leaves a usable input and an error instead of an endless spinner', async t => {
    const { ui, window, node, choose } = radioHome(t);
    window.api.content.search = async () => { throw new Error('Unavailable'); };
    ui.render('search');
    const field = node('search-input');
    field.focus();
    field.value = 'rain';
    field.dispatchEvent(new window.Event('input'));
    assert.ok(choose('.loading-spinner'));
    await new Promise(resolve => window.setTimeout(resolve, 350));
    assert.match(choose('.empty-state').textContent, /Search unavailable/);
    assert.equal(window.document.activeElement, field);
});

test('signing out clears Search and cancels an unsent query across accounts', async t => {
    const { ui, window, events, node } = radioHome(t);
    const queries = [];
    window.api.content.search = async query => queries.push(query);
    ui.render('search');
    node('search-input').value = 'private';
    node('search-input').dispatchEvent(new window.Event('input'));
    events.LoginStatus({ isLoggedIn: false });
    events.LoginStatus({ isLoggedIn: true, premium: true, historyKey: 'second' });
    await new Promise(resolve => window.setTimeout(resolve, 350));
    assert.deepEqual(queries, []);
    assert.equal(node('search-input').value, '');
    assert.equal(ui.state.searchQuery, '');
});

test('late station modes and an unchanged collection leave the Shuffle picker open', async t => {
    const { ui, node, window, events, stations } = radioHome(t);
    await tick();
    ui.update({ stationModes: { status: 'loading' } });
    node('radio-mix').click();
    const option = window.document.activeElement;
    assert.equal(option.value, 'pandora');
    ui.update({ stationModes: modes() });
    assert.equal(node('radio-mix-menu').hidden, false, 'Tune must not take focus from Shuffle');
    events.Collection(stations.map(station => ({ ...station })));
    assert.equal(node('radio-mix-menu').hidden, false);
    assert.equal(window.document.activeElement, option);
});

test('local Shuffle artwork follows playback without resetting the open picker or a different saved choice', async t => {
    const { ui, node, window, choose, events, stations } = radioHome(t);
    const active = { name: 'Road Trip', ids: stations.slice(0, 4).map(s => s.id) };
    const other = { name: 'Focus', ids: stations.slice(4, 7).map(s => s.id) };
    let saved = { mode: 'custom', activePreset: active.name, ids: active.ids, presets: [active, other] };
    window.api.content.getMix = async () => structuredClone(saved);
    window.api.content.saveMix = async draft => { saved = draft; return true; };
    const advance = order => ui.update({
        isPlaying: true, isShuffle: true, stationId: stations[order[0]].id,
        shuffleMix: { ...active, all: false, stationOrder: order.map(i => stations[i].id) }
    });
    const checkArt = (cover, stack = cover.slice(0, 3)) => {
        const images = selector => Array.from(choose(selector).querySelectorAll('img'), img => img.src);
        assert.deepEqual(images('.radio-cover'), cover.map(i => stations[i].image));
        assert.deepEqual(images('.radio-stack'), stack.map(i => stations[i].image));
    };
    advance([2, 0, 3, 1]);
    ui.render('library');
    ui.render('home');
    await tick();
    checkArt([2, 0, 3, 1]);
    const sleeve = choose('.radio-sleeve');
    const first = choose('.radio-cover img');
    node('radio-mix').click();
    const option = window.document.activeElement;
    assert.equal(option.value, 'preset:Road Trip');
    ui.update({ isPlaying: false });
    saved.lastShuffle = { mode: 'custom', activePreset: active.name, ids: active.ids };
    saved.returnMix = active;
    await window.RadioHome.refreshMix();
    events.Collection(stations.map(station => ({ ...station })));
    assert.equal(choose('.radio-cover img'), first, 'pause and refresh preserve the current image');
    advance([0, 3, 1, 2]);
    checkArt([0, 3, 1, 2]);
    assert.equal(choose('.radio-sleeve'), sleeve);
    assert.equal(node('radio-mix-menu').hidden, false);
    assert.equal(window.document.activeElement, option);
    choose('#radio-mix-menu [value="preset:Focus"]').click();
    await tick();
    advance([3, 1, 2, 0]);
    assert.equal(node('radio-mix').value, 'preset:Focus');
    assert.equal(choose('.radio-feature h1').textContent, active.name);
    checkArt([3, 1, 2, 0], [4, 5, 6]);
});

test('switching to a saved mix ignores stations no longer in the collection', async t => {
    const { choose, node, window } = radioHome(t);
    const ids = ['station-1', ...Array.from({ length: 15 }, (_, i) => 'removed-' + i)];
    let saved = { mode: 'pandora', ids: [], presets: [{ name: 'Focus', ids }] };
    window.api.content.getMix = async () => saved;
    window.api.content.saveMix = async choice => { saved = choice; return true; };
    await window.RadioHome.refreshMix();
    node('radio-mix').click();
    choose('#radio-mix-menu [value="preset:Focus"]').click();
    await tick();
    assert.deepEqual(Array.from(saved.ids), ['station-1']);
    assert.equal(saved.activePreset, 'Focus');
});

test('Library keeps the active text input while filtering and preserves station focus across collection updates', async t => {
    const { ui, window, choose, events, node, stations } = radioHome(t);
    ui.render('library');
    const input = node('library-filter');
    input.focus();
    input.value = 'Station 1';
    input.setSelectionRange(3, 6, 'backward');
    input.dispatchEvent(new window.Event('input'));
    await new Promise(resolve => window.setTimeout(resolve, 200));
    assert.equal(input === node('library-filter'), true, 'replacing the field interrupts text composition and undo');
    assert.equal(window.document.activeElement, input);
    assert.equal(input.selectionDirection, 'backward');
    assert.equal(node('library-cards').children.length, 3);
    const pin = () => choose('#library-cards [data-id="station-11"] .radio-pin');
    pin().focus();
    node('main-scroll').scrollTop = 360;
    events.Collection(stations.slice(1));
    assert.equal(node('main-scroll').scrollTop, 360);
    assert.equal(window.document.activeElement === pin(), true);
    events.Collection(stations.slice(0, 11));
    assert.equal(window.document.activeElement === input, true);
    assert.equal(node('library-cards').children.length, 2);
});

test('a pending Library filter never replaces another view or steals focus after a refresh', async t => {
    const { window, ui, events, node, stations } = radioHome(t);
    ui.render('library');
    const type = text => {
        const input = node('library-filter');
        input.focus();
        input.value = text;
        input.dispatchEvent(new window.Event('input'));
    };
    type('Station 2');
    events.Collection(stations);
    assert.equal(node('library-filter').value, 'Station 2');
    type('Station 3');
    ui.render('home');
    const sleeve = window.document.querySelector('.radio-sleeve');
    sleeve.focus();
    await new Promise(resolve => window.setTimeout(resolve, 200));
    assert.equal(node('library-filter'), null);
    assert.equal(window.document.activeElement, sleeve);
    ui.render('library');
    assert.equal(node('library-filter').value, 'Station 3');
});

test('New Home mix selector saves for the next shuffle and the editor filters without dropping other selections', async t => {
    const { ui, choose, node, window, calls } = radioHome(t);
    await tick();
    let saved;
    window.api.content.saveMix = async value => { saved = value; return true; };
    window.api.content.getMix = async () => saved;
    node('radio-mix').click();
    choose('#radio-mix-menu [value="preset:Focus"]').click();
    await tick();
    assert.equal(saved.activePreset, 'Focus');
    assert.equal(node('radio-mix').value, 'preset:Focus');
    assert.equal(calls.some(([kind]) => kind === 'play'), false);
    choose('.radio-edit').click();
    await tick();
    assert.equal(choose('.mix-presets select').value, 'Focus');
    assert.ok(choose('.mix-options img'));
    node('mix-filter').value = 'Station 3';
    node('mix-filter').dispatchEvent(new window.Event('input'));
    node('mix-all').click();
    assert.equal(window.document.querySelectorAll('.mix-options input:checked').length, 2);
    ui.update({ isShuffle: true, shuffleMix: { name: 'Focus', ids: ['station-1'], all: false } });
    assert.equal(choose('.radio-feature h1').textContent, 'Focus');
    assert.equal(choose('.radio-badge').textContent, 'Local Shuffle');
    assert.equal(node('np-station-tuning').hidden, true);
    assert.equal(choose('.radio-play-mix').title, 'New local mix');
});

test('the Premium Search queue button never activates the parent song or starts radio', t => {
    const { choose, ui, calls, window } = radioHome(t);
    window.api.content.playItem = async () => { calls.push(['play']); };
    ui.state.searchResults = { onDemand: true, songs: [{ id: 'TR:41', title: 'Thunder', artist: 'Imagine Dragons' }] };
    ui.render('search');
    choose('.track-row .queue-add').click();
    assert.deepEqual(calls.at(-1), ['add', 'TR:41']);
    ui.update({ queue: [{ id: 'TR:41', title: 'Thunder' }] });
    assert.equal(choose('.queue-add').getAttribute('aria-pressed'), 'true');
    choose('#queue-button').click();
    assert.match(choose('#song-queue ol').textContent, /Thunder/);
});

test('New Home can start a saved weight change while the original mix keeps playing', async t => {
    const { window, choose, ui } = radioHome(t);
    const preset = { name: 'Focus', ids: ['station-1', 'station-2'], weights: { 'station-1': 2 } };
    window.api.content.getMix = async () => ({ mode: 'custom', ids: preset.ids,
        activePreset: preset.name, presets: [preset] });
    await window.RadioHome.refreshMix();
    for (const weights of [undefined, { 'station-2': 2 }, { 'station-1': 3 }]) {
        ui.update({ isShuffle: true, shuffleMix: { ...preset, weights, all: false } });
        assert.equal(choose('.radio-play-mix').title, 'Play Focus');
    }
    ui.update({ isShuffle: true, shuffleMix: { ...preset, all: false } });
    assert.equal(choose('.radio-play-mix').title, 'New local mix');
});

test('New Home uses the editor’s legacy preset matching, preserves unnamed mixes and retries failed reads', async t => {
    const { window, choose, node, ui } = radioHome(t);
    const settings = { mode: 'custom', ids: ['station-1'], presets: [{ name: 'Focus', ids: ['station-1'] }] };
    window.api.content.getMix = async () => settings;
    await window.RadioHome.refreshMix();
    assert.equal(node('radio-mix').value, 'preset:Focus');
    ui.update({ isShuffle: true, shuffleMix: { ids: settings.ids, all: false } });
    assert.equal(choose('.radio-feature h1').textContent, 'Focus');
    assert.equal(choose('.radio-badge').textContent, 'Local Shuffle');
    assert.equal(choose('.radio-play-mix').title, 'New local mix');
    window.api.content.getMix = async () => null;
    await window.RadioHome.refreshMix();
    assert.equal(node('radio-mix'), null);
    window.api.content.getMix = async () => ({ ...settings, activePreset: null });
    choose('.radio-source button').click();
    await tick();
    assert.equal(node('radio-mix').value, 'custom');
});

test('mix titles stay distinct from the selected preset and render literally in both layouts', async t => {
    const { ui, node, choose, window } = radioHome(t);
    await tick();
    const name = 'Late <Night> & "Friends"';
    const mix = { name, ids: ['station-1'], all: false };
    ui.update({ isShuffle: true, shuffleMix: mix });
    const heading = choose('.radio-feature h1');
    assert.equal(heading.textContent, name);
    assert.equal(heading.title, name);
    assert.equal(heading.childElementCount, 0);
    assert.equal(node('radio-mix').textContent.trim(), 'Pandora Shuffle');
    for (const layout of ['radio', 'classic']) {
        window.localStorage.setItem('panedora-home-layout', layout);
        ui.update({ isShuffle: true, shuffleMix: mix });
        ui.render('nowplaying');
        assert.equal(node('np-source').hidden, false);
        assert.equal(node('np-source').textContent, name);
        ui.update({ shuffleMix: { ...mix, name: null } });
        assert.equal(node('np-source').textContent, 'Custom mix');
        ui.update({ shuffleMix: null });
        assert.equal(node('np-source').textContent, 'Pandora Shuffle');
        ui.update({ isShuffle: false });
        assert.equal(node('np-source').hidden, layout === 'classic');
    }
});

test('an import containing only stations added after opening the editor leaves the draft alone', async t => {
    const { window, choose, node, events } = radioHome(t);
    window.api.content.getMix = async () => ({ mode: 'custom', ids: ['station-1'] });
    window.api.content.importMix = async () => ['later'];
    choose('.radio-edit').click();
    await tick();
    events.Collection([{ id: 'station-1', stationId: 'station-1', name: 'First' },
        { id: 'later', stationId: 'later', name: 'Later' }]);
    node('mix-import').click();
    await tick();
    assert.equal(choose('.mix-options input:checked')?.value, 'station-1');
    assert.match(choose('#mix-editor [role=status]').textContent, /unchanged/);
});

test('manual edits cancel pending imports and Save and play submits once', async t => {
    const { window, choose, node } = radioHome(t);
    let release, finish;
    let saves = 0, starts = 0;
    window.api.content.getMix = async () => ({ mode: 'custom', ids: ['station-1'] });
    window.api.content.importMix = () => new Promise(resolve => { release = resolve; });
    window.api.content.saveMix = () => new Promise(resolve => { saves++; finish = resolve; });
    window.api.content.playShuffle = async () => { starts++; };
    choose('.radio-edit').click();
    await tick();
    node('mix-import').click();
    node('mix-none').click();
    release(['station-2']);
    await tick();
    assert.equal(choose('.mix-options input:checked'), null);
    node('mix-import').click();
    const name = choose('.mix-presets input');
    name.value = 'Copied';
    name.dispatchEvent(new window.Event('input'));
    assert.equal(node('mix-save').disabled, true);
    release(['station-2']);
    await tick();
    assert.equal(choose('.mix-options input:checked').value, 'station-2');
    assert.equal(node('mix-save').disabled, false);
    node('mix-all').click();
    node('mix-play').click();
    node('mix-play').click();
    assert.equal(saves, 1);
    finish(true);
    await tick();
    assert.equal(starts, 1);
});

test('entering either mini layout cancels hidden history confirmations without deleting plays', async t => {
    const { node, events, window } = setup(t);
    const showArchive = window.eval(fs.readFileSync(path.join(__dirname, '..', 'components.js'), 'utf8') + '\n' +
        fs.readFileSync(path.join(__dirname, '..', 'listening-history.js'), 'utf8') + '\nshowArchive');
    let changes = 0;
    showArchive({ days: 'forever', scan: async () => {}, clear: async () => { changes++; },
        configure: async () => { changes++; }, error: error => assert.fail(error) }, node('page-content'));
    const dialog = node('archive-confirm');
    dialog.close = function (value) {
        this.returnValue = value;
        this.open = false;
        this.dispatchEvent(new window.Event('close'));
    };
    for (const legacy of [false, true]) {
        if (legacy) {
            node('archive-days').click();
            node('archive-days-menu').querySelector('[value="30"]').click();
        } else node('archive-clear').click();
        assert.equal(dialog.open, true);
        events.MiniMode({ isMini: true, legacy });
        assert.equal(dialog.open, false);
        assert.equal(dialog.returnValue, 'cancel');
        assert.equal(changes, 0);
        events.MiniMode({ isMini: false });
    }
    await tick();
});

test('pending editors cannot open for another account and dialogs never cover the mini-player', async t => {
    const { window, choose, events, node, stations } = radioHome(t);
    let release;
    const read = window.api.content.getMix;
    window.api.content.getMix = () => new Promise(resolve => { release = resolve; });
    choose('.radio-edit').click();
    window.api.content.getMix = read;
    events.LoginStatus({ isLoggedIn: false });
    events.LoginStatus({ isLoggedIn: true, premium: true, historyKey: 'second' });
    events.Collection(stations);
    release({ mode: 'custom', ids: ['station-1'] });
    await tick();
    assert.equal(choose('#mix-editor[open]'), null);
    node('queue-button').click();
    events.MiniMode({ isMini: true, legacy: false });
    assert.equal(choose('dialog[open]'), null);
    events.MiniMode({ isMini: false });
    choose('.radio-edit').click();
    await tick();
    assert.ok(choose('#mix-editor[open]'));
    events.MiniMode({ isMini: true, legacy: true });
    assert.equal(choose('dialog[open]'), null);
});

test('a stale login queue snapshot never undoes an edit received from the player', async t => {
    const { window, ui, node, choose } = radioHome(t);
    let release;
    window.api.content.queue = () => new Promise(resolve => { release = resolve; });
    const login = window.SongQueue.login({ isLoggedIn: true, premium: true });
    ui.update({ queue: [{ id: 'TR:91', title: 'New song', artist: 'Artist' }] });
    release({ queue: [] });
    await login;
    node('queue-button').click();
    assert.match(choose('#song-queue ol').textContent, /New song/);
});
function settingsPage(t, { premium = true, tray, afterPlayback } = {}) {
    const s = setup(t, { keyboard: true });
    const { events, window, ui, node } = s;
    const { document, api } = window;
    const choose = selector => document.querySelector(selector);
    const category = id => choose(`[data-category="${id}"]`);
    const visible = () => [...document.querySelectorAll('.settings-section:not([hidden])')].map(el => el.id);
    const type = value => {
        node('settings-search').value = value;
        node('settings-search').dispatchEvent(new window.Event('input', { bubbles: true }));
    };
    const state = { after: 'return', normalization: false, legacy: false, alerts: false };
    api.settings = {
        getNormalizeVolume: async () => false,
        setNormalizeVolume: async enabled => (state.normalization = enabled),
        setLegacyMiniplayer: async enabled => (state.legacy = enabled),
        afterPlayback: afterPlayback || (async value => premium ? (state.after = value ?? state.after) : null)
    };
    api.tray = tray;
    api.notifications = { setEnabled: async value => (state.alerts = value) };
    window.visualizer = { stop() {}, setEqualizer() {}, setNormalizationEnabled() {} };
    window.Element.prototype.getAnimations = () => [];
    events.LoginStatus({ isLoggedIn: true, premium, appVersion: '2.0.0' });
    ui.render('settings');
    async function reset(id) {
        category(id).click();
        choose(`#settings-${id} .settings-reset`).click();
        assert.ok(node('settings-confirm').open);
        node('settings-restore').click();
        await tick();
        assert.equal(node('settings-confirm').open, false);
    }
    return { ...s, state, choose, category, visible, type, reset };
}

test('tray switches wait for Windows, show the failed setting and keep local options usable', async t => {
    const save = Promise.withResolvers();
    const options = { loginSupported: true, login: false };
    const { node, choose } = settingsPage(t, { tray: {
        get: async () => options, set: (key, enabled) => key === 'login' ? save.promise :
            Promise.resolve({ ...options, [key]: enabled, loginUnavailable: true })
    } });
    await tick();
    const [minimize, close, launch, login] = node('tray-options').querySelectorAll('input');
    login.click();
    assert.ok(login.disabled && minimize.disabled);
    save.resolve(options);
    await tick();
    assert.match(choose('.error-toast').textContent, /Start with Windows/);
    assert.equal(login.checked, false);
    assert.equal(login.disabled, false);
    close.click();
    await tick();
    assert.equal(close.checked, true);
    assert.ok(!minimize.disabled && !close.disabled && !launch.disabled);
    assert.equal(login.disabled, true);
    assert.match(login.parentElement.textContent, /unavailable/);
});

test('General reset refreshes Start with Windows and reports an unconfirmed reset', async t => {
    for (const unavailable of [false, true]) {
        let options = { loginSupported: true, login: false };
        const { choose, reset, node } = settingsPage(t, { tray: {
            get: async () => options,
            set: async (key, value) => (options = { ...options, [key]: value })
        } });
        await tick();
        // The OS can change startup settings while the General tab is open.
        options = { loginSupported: true, login: !unavailable, loginUnavailable: unavailable };
        await reset('general');
        const login = node('tray-options').querySelectorAll('input')[3];
        assert.equal(options.login, false);
        assert.equal(login.disabled, unavailable);
        if (unavailable) assert.match(choose('.error-toast').textContent, /Start with Windows/);
        else assert.equal(choose('.error-toast'), null);
    }
});

test('Settings filters live controls across categories, clears with Escape and supports keyboard navigation', async t => {
    const { window, node, visible, category, type, choose } = settingsPage(t);
    await tick();
    assert.deepEqual([...window.document.querySelectorAll('[data-category]')].map(el => el.dataset.category),
        ['appearance', 'general', 'playback', 'shortcuts', 'accessibility', 'integrations', 'support']);
    assert.deepEqual(visible(), ['settings-appearance']);
    assert.match(node('settings-support').textContent, /Version 2\.0\.0/);
    assert.equal(choose('#settings-support .settings-reset'), null);
    const key = (element, key) => element.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true }));
    key(category('appearance'), 'ArrowDown');
    assert.equal(window.document.activeElement, category('general'));
    assert.deepEqual(visible(), ['settings-general']);
    type('beta');
    assert.deepEqual(visible(), ['settings-appearance']);
    assert.equal(node('home-layout').closest('.settings-filtered'), null);
    type('    eQ  ');
    assert.deepEqual(visible(), ['settings-playback']);
    assert.equal(choose('#settings-playback .settings-reset').hidden, true);
    assert.ok(node('normalize-volume-toggle').closest('.settings-filtered'));
    node('eq-enabled').click();
    type('THUMBS-up');
    assert.deepEqual(visible(), ['settings-shortcuts', 'settings-accessibility']);
    type('<img src=x onerror=alert(1)>');
    assert.deepEqual(visible(), []);
    assert.match(node('settings-results').textContent, /No settings found/);
    key(node('settings-search'), 'Escape');
    assert.deepEqual(visible(), ['settings-general']);
    assert.equal(window.document.activeElement, node('settings-search'));
    type('bass');
    assert.equal(node('eq-enabled').checked, true);
    assert.equal(node('eq-panel').hidden, false);
    category('playback').click();
    assert.equal(node('settings-search').value, '');
    assert.equal(choose('#settings-playback .settings-reset').hidden, false);
});

test('Settings respects delayed Premium and Windows availability without exposing hidden controls', async t => {
    let resolveChoice, resolveTray;
    const { node, visible, type } = settingsPage(t, {
        afterPlayback: () => new Promise(resolve => { resolveChoice = resolve; }),
        tray: { get: () => new Promise(resolve => { resolveTray = resolve; }) }
    });
    type('after on demand');
    assert.deepEqual(visible(), []);
    resolveChoice('stop');
    await tick();
    assert.deepEqual(visible(), ['settings-playback']);
    type('start with windows');
    assert.deepEqual(visible(), []);
    resolveTray({ loginSupported: true, login: false });
    await tick();
    assert.deepEqual(visible(), ['settings-general']);
    node('settings-clear').click();
    assert.equal(node('home-history-row').hidden, true);
    const plus = settingsPage(t, { premium: false, tray: { get: async () => ({ loginSupported: false }) } });
    await tick();
    plus.node('home-layout').click();
    plus.choose('#home-layout-menu [value=radio]').click();
    for (const query of ['play again', 'after on demand', 'start with windows']) {
        plus.type(query);
        assert.deepEqual(plus.visible(), [], query);
    }
    plus.node('settings-clear').click();
    assert.equal(plus.node('home-history-row').hidden, true);
    assert.equal(plus.node('after-playback-row').hidden, true);
});

test('Appearance changes in place and resets only its own controls after confirmation', async t => {
    const { window, node, choose, type, reset } = settingsPage(t);
    const storage = window.localStorage;
    storage.setItem('panedora-pins-local', '["one"]');
    storage.setItem('panedora-equalizer', 'unchanged');
    node('home-layout').click();
    choose('#home-layout-menu [value=radio]').click();
    assert.equal(node('home-history-row').hidden, false);
    node('home-history').click();
    type('ocean');
    const theme = choose('[data-theme=ocean]');
    theme.focus();
    theme.click();
    assert.equal(theme.getAttribute('aria-pressed'), 'true');
    assert.equal(window.document.activeElement, theme);
    assert.equal(node('settings-search').value, 'ocean');
    node('settings-clear').click();
    choose('[data-lyrics-style=bar]').click();
    choose('[data-effect=static]').click();
    assert.equal(choose('.effect-speed-control').hidden, true);
    choose('.settings-reset').click();
    node('settings-cancel').click();
    assert.equal(storage.getItem('panedora-theme'), 'ocean');
    await reset('appearance');
    assert.equal(node('home-layout').value, 'classic');
    assert.equal(node('home-history').checked, true);
    assert.equal(storage.getItem('panedora-theme'), 'midnight');
    assert.equal(storage.getItem('panedora-effect'), 'waves');
    assert.equal(storage.getItem('panedora-lyrics-style'), 'glow');
    assert.equal(choose('.effect-speed-control').hidden, false);
    assert.equal(storage.getItem('panedora-pins-local'), '["one"]');
    assert.equal(storage.getItem('panedora-equalizer'), 'unchanged');
});

test('a failed Premium playback preference read still allows a confirmed reset or a manual choice', async t => {
    for (const action of ['reset', 'choose', 'failed']) {
        let after = 'radio';
        const { node, category, choose, reset } = settingsPage(t, {
            afterPlayback: async value => {
                if (value === undefined || action === 'failed') throw new Error('unavailable');
                return after = value;
            }
        });
        await tick();
        category('playback').click();
        assert.equal(node('after-playback-row').hidden, false);
        assert.match(node('after-playback').textContent, /could not load/i);
        if (action === 'choose') {
            node('after-playback').click();
            choose('#after-playback-menu [value=return]').click();
            await tick();
        } else await reset('playback');
        if (action === 'failed') {
            assert.match(choose('.error-toast').textContent, /could not save playback preference/i);
            assert.match(node('after-playback').textContent, /could not load/i);
            assert.equal(after, 'radio');
        } else {
            assert.equal(after, action === 'choose' ? 'return' : 'stop');
            assert.equal(node('after-playback').value, after);
        }
    }
});

test('Playback reset waits for in-flight changes before restoring Stop and turning normalization off', async t => {
    let release;
    const saving = new Promise(resolve => { release = resolve; });
    let after = 'stop';
    const { window, node, category, state, choose } = settingsPage(t, {
        afterPlayback: async value => {
            if (value === 'return') await saving;
            return after = value ?? after;
        }
    });
    window.api.settings.setNormalizeVolume = async enabled => {
        if (enabled) await saving;
        return state.normalization = enabled;
    };
    await tick();
    category('playback').click();
    node('normalize-volume-toggle').click();
    node('after-playback').click();
    choose('#after-playback-menu [value=return]').click();
    choose('#settings-playback .settings-reset').click();
    node('settings-restore').click();
    await tick();
    release();
    await tick();
    assert.equal(after, 'stop');
    assert.equal(state.normalization, false);
    assert.equal(node('after-playback').value, 'stop');
    assert.equal(node('normalize-volume-toggle').checked, false);
    assert.equal(node('settings-confirm').open, false);
});

test('Playback and General resets use the existing save paths and keep independent preferences', async t => {
    let options = { minimize: true, close: true, startHidden: true, loginSupported: false };
    const { node, window, state, choose, category, reset } = settingsPage(t, { tray: {
        get: async () => options,
        set: async (key, value) => (options = { ...options, [key]: value })
    } });
    await tick();
    category('general').click();
    node('legacy-miniplayer-toggle').click();
    category('playback').click();
    node('normalize-volume-toggle').click();
    node('eq-enabled').click();
    const slider = choose('#eq-panel input');
    slider.value = '6';
    slider.dispatchEvent(new window.Event('input'));
    const volume = node('volume-slider').value;
    await tick();
    assert.equal(state.normalization, true);
    await reset('playback');
    assert.equal(state.normalization, false);
    assert.equal(state.after, 'stop');
    assert.equal(node('after-playback').value, 'stop');
    assert.equal(node('volume-slider').value, volume);
    assert.deepEqual(JSON.parse(window.localStorage.getItem('panedora-equalizer')),
        { enabled: false, preset: 'Flat', custom: [0,0,0,0,0] });
    assert.equal(state.legacy, true);
    assert.equal(options.minimize, true);
    await reset('general');
    assert.equal(state.legacy, false);
    assert.deepEqual(options, { minimize: false, close: false, startHidden: false, loginSupported: false });
});

test('Leaving shortcut capture cancels recording and category resets keep the default media keys', async t => {
    const { node, window, shortcuts, category, choose, reset, state } = settingsPage(t);
    await tick();
    category('shortcuts').click();
    choose('[data-record-shortcut=thumbUp]').click();
    assert.equal(shortcuts.status().recording, 'thumbUp');
    node('settings-search').focus();
    assert.equal(shortcuts.status().recording, null);
    choose('[data-record-shortcut=toggle]').click();
    const input = { key: 'p', code: 'KeyP', control: true };
    for (const type of ['keyDown', 'keyUp']) shortcuts.capture('toggle', { ...input, type });
    assert.equal(shortcuts.status().bindings.toggle, 'Ctrl+P');
    node('shortcut-background').click();
    await reset('shortcuts');
    assert.deepEqual(shortcuts.status().bindings, {});
    assert.equal(shortcuts.status().background, true);
    assert.match(choose('[data-default-shortcut=toggle]').textContent, /Media Play\/Pause/);
    category('integrations').click();
    node('discord-sharing-toggle').click();
    node('song-notifications-toggle').click();
    await tick();
    assert.ok(state.alerts && node('discord-sharing-toggle').checked);
    category('accessibility').click();
    node('colorblind-mode').value = 'monochrome';
    node('colorblind-mode').dispatchEvent(new window.Event('change'));
    await reset('integrations');
    assert.equal(node('discord-sharing-toggle').checked, false);
    assert.equal(state.alerts, false);
    assert.equal(window.localStorage.getItem('panedora-colorblind-mode'), 'monochrome');
    await reset('accessibility');
    assert.equal(window.localStorage.getItem('panedora-colorblind-mode'), 'none');
});

test('Settings remembers the last category and shows help only for the active adaptive theme', t => {
    const { ui, node, window, visible, category, type, choose } = settingsPage(t);
    assert.equal(choose('[data-effect] svg'), null);
    const help = node('adaptive-theme-help');
    assert.equal(help.hidden, true);
    for (const [theme, text] of [['adaptive', 'Adaptive follows the album artwork.'],
        ['adaptivePlus', 'Adaptive+ (Experimental) uses two colors from the cover.'], ['midnight', '']]) {
        choose('[data-theme=' + theme + ']').click();
        assert.equal(help.textContent, text);
        assert.equal(help.hidden, !text);
    }
    category('playback').click();
    type('theme');
    ui.render('home');
    ui.render('settings');
    assert.deepEqual(visible(), ['settings-playback']);
    assert.equal(node('settings-search').value, '');
    window.localStorage.setItem('panedora-settings-category', 'missing');
    ui.render('settings');
    assert.deepEqual(visible(), ['settings-appearance']);
});

test('queue-only updates preserve the active artwork and both adaptive palettes', t => {
    const { window, events, choose } = settingsPage(t);
    const root = window.document.documentElement;
    events.State({ coverArt: 'https://fixture.invalid/art.png' });
    for (const theme of ['adaptive', 'adaptivePlus']) {
        choose('[data-theme=' + theme + ']').click();
        root.style.setProperty('--accent', 'rgb(22, 44, 66)');
        root.style.setProperty('--palette-b', 'rgb(90, 80, 70)');
        events.State({ queue: [{ id: 'TR:2' }], catalogCanSkip: true });
        events.State({ queue: [] });
        assert.equal(window._lastExtractedArt, 'https://fixture.invalid/art.png');
        assert.equal(root.style.getPropertyValue('--accent'), 'rgb(22, 44, 66)');
        assert.equal(root.style.getPropertyValue('--palette-b'), 'rgb(90, 80, 70)');
    }
    events.State({ coverArt: null });
    assert.notEqual(root.style.getPropertyValue('--accent'), 'rgb(22, 44, 66)');
});

test('New Home offers four named shortcuts, keeps the full editor and remembers choices per login', async t => {
    const { window, node, choose, ui, events, stations } = radioHome(t);
    const presets = ['A', 'B', 'C', 'D', 'E', 'F'].map(name => ({ name, ids: ['station-1'] }));
    let saved = { mode: 'custom', activePreset: null, ids: ['station-1'], presets };
    window.api.content.getMix = async () => structuredClone(saved);
    window.api.content.saveMix = async value => { saved = value; return true; };
    const values = () => Array.from(node('radio-mix-menu').querySelectorAll('button'), b => b.value);
    await window.RadioHome.refreshMix();
    assert.equal(node('radio-mix').value, 'custom');
    assert.deepEqual(values(), ['pandora', 'preset:F', 'preset:E', 'preset:D', 'preset:C', 'choose', 'edit']);
    const open = () => {
        node('radio-mix').click();
        choose('#radio-mix-menu [value=choose]').click();
        return node('mix-shortcuts');
    };
    const dialog = open();
    assert.equal(dialog.querySelector('[value=A]').disabled, true);
    dialog.querySelector('[value=D]').click();
    dialog.querySelector('[value=A]').click();
    dialog.querySelector('.save').click();
    dialog.dispatchEvent(new window.Event('close'));
    ui.render('library');
    ui.render('home');
    await tick();
    assert.deepEqual(values(), ['pandora', 'preset:F', 'preset:E', 'preset:C', 'preset:A', 'choose', 'edit']);
    node('radio-mix').click();
    choose('#radio-mix-menu [value=edit]').click();
    await tick();
    const picker = choose('.mix-presets select');
    assert.equal(picker.options.length, 7);
    picker.value = 'B';
    picker.dispatchEvent(new window.Event('change'));
    node('mix-save').click();
    await tick();
    assert.equal(node('radio-mix').value, 'preset:B');
    assert.equal(values().includes('preset:B'), false);
    node('mix-editor').dispatchEvent(new window.Event('close'));
    events.LoginStatus({ isLoggedIn: true, historyKey: 'second' });
    events.Collection(stations);
    await tick();
    assert.deepEqual(values().slice(0, 5), ['pandora', 'preset:B', 'preset:F', 'preset:E', 'preset:D']);
    saved.presets = saved.presets.slice(-4);
    await window.RadioHome.refreshMix();
    assert.equal(values().includes('choose'), false);
});

test('queue rows support keyboard reordering and a normal click still plays a track', async t => {
    const { ui, window, calls, node, choose } = radioHome(t);
    ui.update({ queue: [{ id: 'TR:1', title: 'One', artist: 'A' }, { id: 'TR:2', title: 'Two', artist: 'B' }] });
    node('queue-button').click();
    assert.equal(choose('#song-queue [data-action=up], #song-queue [data-action=down]'), null);
    const row = choose('.queue-track');
    row.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true }));
    assert.deepEqual(calls.at(-1), ['down', 'TR:1']);
    row.click();
    assert.deepEqual(calls.at(-1), ['play', 'TR:1']);
});

test('leaving a queue row sideways or cancelling a press does not start the song', t => {
    const { ui, window, choose, node } = radioHome(t);
    const actions = [];
    window.api.content.queue = async action => { actions.push(action); return true; };
    ui.update({ queue: ['TR:1', 'TR:2'].map(id => ({ id, title: id, artist: 'Test' })) });
    node('queue-button').click();
    const song = choose('.queue-track');
    song.setPointerCapture = () => {};
    song.hasPointerCapture = () => false;
    const down = { button: 0, pointerId: 1, clientX: 15, clientY: 30, isPrimary: true };
    const click = () => song.dispatchEvent(new window.MouseEvent('click', { detail: 1 }));
    song.onpointerdown(down);
    const outside = { ...down, clientX: 550 };
    song.onpointermove(outside);
    song.onpointerup(outside);
    click();
    song.onpointerdown(down);
    node('song-queue').dispatchEvent(new window.Event('cancel', { cancelable: true }));
    click();
    assert.deepEqual(actions, []);
    song.onpointerdown(down);
    song.onpointerup(down);
    click();
    assert.deepEqual(actions, ['play']);
});

test('dragging a song shifts neighbors and sends one move without playing it, even if a click follows', t => {
    const { ui, window, choose, node } = radioHome(t);
    const calls = [];
    window.api.content.queue = async (action, item) => { calls.push([action, item.id, item.index, item.targetId]); return true; };
    ui.update({ queue: ['TR:1', 'TR:2', 'TR:3'].map(id => ({ id, title: id, artist: 'Test' })) });
    node('queue-button').click();
    const row = choose('#song-queue li');
    row.getBoundingClientRect = () => ({ height: 64 });
    const song = row.querySelector('.queue-track');
    song.setPointerCapture = () => {};
    song.hasPointerCapture = () => false;
    const pointer = { button: 0, pointerId: 1, clientY: 10, isPrimary: true };
    song.onpointerdown(pointer);
    song.onpointermove({ ...pointer, clientY: 135 });
    assert.equal(row.nextElementSibling.style.transform, 'translateY(-64px)');
    assert.deepEqual(calls, []);
    song.onpointerup({ ...pointer, clientY: 135 });
    song.dispatchEvent(new window.MouseEvent('click', { detail: 1 }));
    assert.deepEqual(calls, [['move', 'TR:1', 2, 'TR:3']]);
    assert.equal(row.nextElementSibling.style.transform, '');
    song.onpointerdown(pointer);
    song.onpointermove({ ...pointer, clientY: 82 });
    song.onpointercancel(pointer);
    assert.equal(calls.length, 1);
    assert.equal(row.classList.contains('dragging'), false);
});

test('footer artwork, title and artist Back respect the originating page, including across logout', t => {
    const { node, ui, events, window } = setup(t);
    ui.render('search');
    ui.state.searchQuery = 'recording';
    ui.state.searchResults = { songs: [{ id: 'TR:1', title: 'Recording', artist: 'One' }] };
    node('main-scroll').scrollTop = 170;
    node('now-playing-art').click();
    node('now-playing-art').click();
    node('np-back-btn').click();
    assert.equal(ui.state.currentPage, 'search');
    assert.match(node('search-songs').textContent, /Recording/);
    assert.equal(node('main-scroll').scrollTop, 170);
    ui.render('settings');
    node('settings-search').value = 'theme';
    node('settings-search').dispatchEvent(new window.Event('input'));
    node('now-playing-title').click();
    node('np-back-btn').click();
    assert.equal(ui.state.currentPage, 'settings');
    assert.equal(node('settings-search').value, 'theme');
    ui.render('library');
    node('now-playing-artist').click();
    node('np-back-btn').click();
    assert.equal(ui.state.currentPage, 'library');
    node('now-playing-artist').click();
    events.LoginStatus({ isLoggedIn: false });
    events.LoginStatus({ isLoggedIn: true });
    node('now-playing-art').click();
    node('np-back-btn').click();
    assert.equal(ui.state.currentPage, 'home');
});

function playingArtistSetup(t) {
    const app = setup(t);
    const { window, ui } = app;
    const lookups = [], opened = [], played = [];
    const band = { type: 'artist', id: 'AR:1', name: 'First & Last' };
    const guest = { type: 'artist', id: 'AR:2', name: 'Guest' };
    const content = window.api.content;
    content.playingArtists = async token => {
        lookups.push(token);
        return { artists: [band] };
    };
    content.artist = async id => {
        opened.push(id);
        return { onDemand: true, songs: [{ id: 'TR:8', title: 'Song', artist: 'Guest' }],
            albums: [{ type: 'album', id: 'AL:5', name: 'Release', artist: 'Guest' }] };
    };
    content.playItem = async item => { played.push(item.id); return { success: true }; };
    ui.state.premium = true;
    ui.update({ artist: band.name });
    return { ...app, band, guest, content, lookups, opened, played };
}

test('Home Play again keeps one-click playback even on the artist text', async t => {
    const { ui, window, choose } = radioHome(t);
    const calls = [];
    window.api.content.recentArtists = async () => calls.push('browse');
    window.api.content.playItem = async item => { calls.push(item.id); };
    ui.update({ history: [{ songTitle: 'Earlier', artistName: 'Band', artistRef: 2,
        trackToken: 'old', catalogId: 'TR:22' }] });
    choose('.radio-song .radio-replay small').click();
    await tick();
    assert.deepEqual(calls, ['TR:22']);
    assert.equal(ui.state.currentPage, 'home');
});

test('fullscreen recent artist returns to Tune & recent with the same row focused', async t => {
    const { window, ui, node, band, content, open, opened, played } = playingArtistSetup(t);
    const doc = window.document;
    window.api.window = { toggleMini() {} };
    doc.documentElement.requestFullscreen = async () => {};
    content.recentArtists = async () => ({ artists: [band] });
    ui.update({ history: [{ trackToken: 'old', artistRef: 11, artistName: band.name }] });
    open();
    node('enter-immersive').click();
    await tick();
    doc.querySelector('#stage-nav [data-open="details"]').click();
    const list = () => doc.querySelector('.np-history .history-list');
    list().scrollTop = 38;
    list().querySelector('.history-artist').click();
    await tick();
    assert.deepEqual(opened, ['AR:1']);
    node('catalog-back').click();
    assert.equal(doc.body.dataset.panel, 'details');
    assert.equal(list().scrollTop, 38);
    assert.equal(doc.activeElement, list().querySelector('.history-artist'));
    assert.deepEqual(played, []);
    doc.querySelector('#stage-nav [data-exit]').click();
});

test('Recently played opens the selected guest, preserving audio, scroll, focus and Back history', async t => {
    const { window, ui, node, band, guest, content, open, opened, played, lookups } = playingArtistSetup(t);
    const row = { trackToken: 'old', artistRef: 41, artistName: 'First & Last feat. Guest', songTitle: 'Earlier' };
    const pending = Promise.withResolvers();
    content.recentArtists = ref => { lookups.push(ref); return pending.promise; };
    ui.render('settings');
    ui.update({ history: [row] });
    open();
    const list = () => window.document.querySelector('.np-history .history-list');
    const link = list().querySelector('button.history-artist');
    assert.equal(link.title, 'Browse ' + row.artistName);
    assert.deepEqual(lookups, []);
    list().scrollTop = 72;
    link.click();
    link.click();
    ui.update({ trackToken: 'next', artist: 'Next artist', history: [row, { trackToken: 'current' }] });
    pending.resolve({ artists: [band, guest] });
    await tick();
    assert.deepEqual(lookups, [41]);
    assert.deepEqual(opened, []);
    node('playing-artists').querySelector('[data-artist-id="AR:2"]').click();
    await tick();
    assert.deepEqual(opened, ['AR:2']);
    assert.deepEqual(played, []);
    node('catalog-back').click();
    assert.equal(node('np-large-artist').textContent, 'Next artist');
    assert.equal(list().scrollTop, 72);
    assert.equal(window.document.activeElement, list().querySelector('button.history-artist'));
    node('np-back-btn').click();
    assert.equal(ui.state.currentPage, 'settings');
});

test('recent credits stay text on Plus and mini, and stale replies cannot open a recycled row', async t => {
    const { window, ui, node, events, band, content, open, opened } = playingArtistSetup(t);
    const row = { artistRef: 7, trackToken: 'past', artistName: 'A', songTitle: 'Earlier' };
    const pending = Promise.withResolvers();
    content.recentArtists = () => pending.promise;
    ui.state.premium = false;
    ui.update({ history: [row] });
    open();
    const button = () => window.document.querySelector('.np-history button.history-artist');
    assert.equal(button(), null);
    ui.state.premium = true;
    ui.update({ history: [row] });
    button().click();
    ui.update({ history: [{ ...row, artistRef: 8, artistName: 'B' }] });
    pending.resolve({ artists: [band] });
    await tick();
    assert.deepEqual(opened, []);
    assert.equal(button().textContent, 'B');
    events.MiniMode({ isMini: true, legacy: true });
    node('classic-history-btn').click();
    assert.equal(node('classic-history').querySelector('.history-artist').tagName, 'SPAN');
    events.MiniMode({ isMini: false });
    button().click();
    await tick();
    assert.deepEqual(opened, ['AR:1']);
});

test('the footer artist keeps a Search artist, its original query and scroll, including across repeated clicks', async t => {
    const { window, ui, node, guest, lookups, opened, played } = playingArtistSetup(t);
    ui.state.searchQuery = node('search-input').value = 'original';
    ui.state.searchResults = { onDemand: true, artists: [guest] };
    ui.render('search');
    node('search-artists').querySelector('.card').click();
    await tick();
    node('main-scroll').scrollTop = 149;
    node('now-playing-artist').click();
    node('now-playing-artist').click();
    await tick();
    assert.deepEqual(lookups, ['current']);
    assert.deepEqual(opened, ['AR:2', 'AR:1']);
    assert.equal(window.document.querySelector('.catalog-artist-heading h2').textContent, 'First & Last');
    assert.equal(node('main-scroll').scrollTop, 0);
    node('now-playing-artist').click();
    await tick();
    node('catalog-back').click();
    assert.equal(ui.state.currentPage, 'search');
    assert.equal(window.document.querySelector('.catalog-artist-heading h2').textContent, 'Guest');
    assert.equal(node('main-scroll').scrollTop, 149);
    assert.equal(node('search-input').value, 'original');
    node('catalog-back').click();
    assert.match(node('search-artists').textContent, /Guest/);
    assert.deepEqual(played, []);
});

test('guest choice opens only that artist and Back follows the player to its latest track and original view', async t => {
    const { window, ui, node, band, guest, content, open, opened, played } = playingArtistSetup(t);
    content.playingArtists = async () => ({ artists: [band, guest] });
    ui.render('settings');
    node('settings-search').value = 'theme';
    node('settings-search').dispatchEvent(new window.Event('input'));
    ui.update({ artist: 'First & Last feat. Guest' });
    open();
    const history = () => window.document.querySelector('.np-history .history-list');
    history().scrollTop = 97;
    node('np-large-artist').click();
    await tick();
    assert.deepEqual(opened, []);
    const options = node('playing-artists').querySelectorAll('button[data-artist-id]');
    assert.equal(options.length, 2);
    options[1].click();
    await tick();
    assert.deepEqual(opened, ['AR:2']);
    assert.deepEqual(played, []);
    ui.update({ trackToken: 'next', track: 'New song', artist: 'New credit' });
    assert.equal(window.document.querySelector('.catalog-artist-heading h2').textContent, 'Guest');
    node('catalog-back').click();
    assert.equal(node('np-large-artist').textContent, 'New credit');
    assert.equal(history().scrollTop, 97);
    assert.equal(window.document.activeElement, node('np-large-artist'));
    node('np-back-btn').click();
    assert.equal(ui.state.currentPage, 'settings');
    assert.equal(node('settings-search').value, 'theme');
});

test('ambiguous artist matches use a separate search and ignore stale suggestions until the listener chooses', async t => {
    const { window, ui, node, band, guest, content, opened, played } = playingArtistSetup(t);
    const slow = Promise.withResolvers();
    content.playingArtists = async () => ({ artists: [], query: 'First & Last feat. Guest', matches: [band] });
    content.findArtists = async query => query === 'Old' ? slow.promise : { artists: [guest] };
    ui.state.searchQuery = 'Keep this search';
    node('now-playing-artist').click();
    await tick();
    const form = window.document.querySelector('.artist-lookup');
    assert.equal(form.hidden, false);
    assert.equal(form.querySelector('input').value, 'First & Last feat. Guest');
    for (const value of ['Old', 'Guest']) {
        form.querySelector('input').value = value;
        form.requestSubmit();
        await tick();
    }
    slow.resolve({ artists: [band] });
    await tick();
    assert.deepEqual(opened, []);
    const results = node('playing-artists').querySelectorAll('[data-artist-id]');
    assert.equal(results.length, 1);
    assert.equal(results[0].dataset.artistId, 'AR:2');
    results[0].click();
    await tick();
    assert.deepEqual(opened, ['AR:2']);
    assert.deepEqual(played, []);
    node('artist-radio').click();
    assert.deepEqual(played, ['AR:2']);
    window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' }));
    assert.equal(ui.state.currentPage, 'home');
    assert.equal(ui.state.searchQuery, 'Keep this search');
});

test('late artist lookups cannot take over after navigation, a song change or logout', async t => {
    const { ui, node, events, content, band, opened } = playingArtistSetup(t);
    for (const leave of [() => ui.render('settings'), () => ui.update({ trackToken: 'new', artist: 'Next' }),
        () => events.LoginStatus({ isLoggedIn: false })]) {
        const slow = Promise.withResolvers();
        content.playingArtists = () => slow.promise;
        node('now-playing-artist').click();
        assert.equal(node('now-playing-artist').getAttribute('aria-busy'), 'true');
        leave();
        slow.resolve({ artists: [band] });
        await tick();
        assert.deepEqual(opened, []);
        assert.equal(node('playing-artists'), null);
        assert.equal(node('now-playing-artist').hasAttribute('aria-busy'), false);
    }
    assert.doesNotMatch(node('now-playing-artist').title, /Next/);
});

test('Plus and missing credits do not offer a Premium artist lookup or reuse the previous artist', t => {
    const { ui, node, lookups } = playingArtistSetup(t);
    ui.state.premium = false;
    ui.update({ artist: 'Plus' });
    node('now-playing-artist').click();
    assert.equal(ui.state.currentPage, 'nowplaying');
    assert.ok(node('np-large-artist').disabled);
    ui.state.premium = true;
    ui.update({ trackToken: 'another', artist: 'Solo' });
    ui.update({ time: 75 });
    assert.ok(!node('np-large-artist').disabled);
    ui.update({ trackToken: 'unknown' });
    assert.ok(node('np-large-artist').disabled);
    assert.equal(node('now-playing-artist').textContent, '--');
    assert.deepEqual(lookups, []);
});
