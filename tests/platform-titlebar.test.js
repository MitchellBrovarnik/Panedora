const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const root = path.join(__dirname, '..');

function load(api) {
    const dom = new JSDOM(fs.readFileSync(path.join(root, 'index.html'), 'utf8'), {
        url: 'https://panedora.test/', runScripts: 'outside-only', pretendToBeVisual: true
    });
    const { window } = dom;
    if (api !== undefined) Object.defineProperty(window, 'api', { value: api, configurable: true });
    window.eval(fs.readFileSync(path.join(root, 'components.js'), 'utf8') + '\n' +
        fs.readFileSync(path.join(root, 'radio-home.js'), 'utf8') + '\n' +
        fs.readFileSync(path.join(root, 'renderer.js'), 'utf8') + `
        document.removeEventListener('DOMContentLoaded', init);
        applyPlatformTitlebar();
    `);
    return window;
}

const isMac = window => window.document.body.classList.contains('platform-mac');

function startupWindow(t) {
    let login, player;
    const window = load({
        platform: 'win32', player: {},
        content: { fetchLyrics: async () => ({ success: true, lyrics: '[00:01]Fixture' }) },
        onState(callback) { player = callback; },
        onLoginStatus(callback) { login = callback; },
        onCollection() {}, onSearchResults() {}, onMiniMode() {}, onError() {},
        async init() {
            login({ isLoggedIn: true });
            player({ track: 'Song', artist: 'Artist', trackToken: 'current' });
        }
    });
    t.after(() => window.close());
    window.Element.prototype.getAnimations = () => [];
    return window;
}

test('the first lyrics display after restart keeps the saved highlight style', async t => {
    const window = startupWindow(t);
    window.localStorage.setItem('panedora-lyrics-style', 'bar');
    await window.init();
    window.document.getElementById('now-playing-art').click();
    window.document.getElementById('lyrics-btn').click();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(window.localStorage.getItem('panedora-lyrics-style'), 'bar');
    assert.ok(window.document.getElementById('lyrics-content').classList.contains('style-bar'));
});

test('unavailable appearance storage cannot block startup, settings navigation or a session layout change', async t => {
    for (const readBlocked of [false, true]) {
        const window = startupWindow(t);
        const { document, Storage } = window;
        let appearance;
        window.api.diagnostics = {
            takeStartupNotice: async () => false,
            reportAppearance: report => { appearance = report; }
        };
        const unavailable = () => { throw new window.DOMException('Full', 'QuotaExceededError'); };
        Storage.prototype.setItem = unavailable;
        if (readBlocked) Storage.prototype.getItem = unavailable;
        await window.init();
        assert.equal(appearance.theme, readBlocked ? 'unavailable' : 'missing');
        assert.equal(appearance.effect, readBlocked ? 'unavailable' : 'missing');
        const choose = selector => document.querySelector(selector);
        choose('[data-page="settings"]').click();
        choose('[data-category="general"]').click();
        assert.equal(choose('#settings-general').hidden, false);
        choose('[data-category="appearance"]').click();
        choose('#home-layout').click();
        choose('#home-layout-menu [value=radio]').click();
        choose('[data-theme=ocean]').click();
        assert.equal(choose('[data-theme=ocean]').getAttribute('aria-pressed'), 'true');
        assert.match(choose('.error-toast').textContent, /session/);
        choose('[data-page="home"]').click();
        assert.ok(choose('#radio-home'));
    }
});

test('darwin gets the macOS title bar', t => {
    const window = load({ platform: 'darwin' });
    t.after(() => window.close());
    assert.equal(isMac(window), true);
});

test('other platforms keep the default title bar', t => {
    for (const platform of ['win32', 'linux', null, undefined, '']) {
        const window = load({ platform });
        assert.equal(isMac(window), false, String(platform));
        window.close();
    }
});

test('missing or throwing api falls back to default', t => {
    const missing = load(undefined);
    assert.equal(isMac(missing), false);
    missing.close();

    const throwing = load({ get platform() { throw new Error('boom'); } });
    assert.equal(isMac(throwing), false);
    throwing.close();
});

test('a delayed station list at startup leaves the open Windows tray settings intact', async t => {
    const stations = Promise.withResolvers();
    const events = {};
    const window = load({
        platform: 'win32', player: {}, content: {},
        tray: { get: async () => ({ minimize: true, close: true, startHidden: true }) },
        onState() {}, onSearchResults() {}, onMiniMode() {}, onError() {},
        onLoginStatus(listener) { events.login = listener; },
        onCollection(listener) { events.collection = listener; },
        async init() {
            events.login({ isLoggedIn: true });
            events.collection(await stations.promise);
            return { status: 'authenticated' };
        }
    });
    t.after(() => window.close());
    window.Element.prototype.getAnimations = () => [];
    const ready = window.init();
    await new Promise(resolve => setImmediate(resolve));
    const { document } = window;
    document.querySelector('[data-page="settings"]').click();
    document.querySelector('[data-category="general"]').click();
    await new Promise(resolve => setImmediate(resolve));
    const inputs = document.querySelectorAll('#tray-options input');
    assert.equal(inputs.length, 3);
    stations.resolve([]);
    await ready;
    assert.equal(document.querySelector('#tray-options input'), inputs[0]);
});
