const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { JSDOM } = require('jsdom');
const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const tick = () => new Promise(resolve => setImmediate(resolve));

async function setup(t, reduced = false) {
    const dom = new JSDOM(read('docs/demo/index.html'), { url: 'https://panedora.app/demo/', runScripts: 'outside-only', pretendToBeVisual: true });
    const w = dom.window;
    t.after(() => w.close());
    const messages = [];
    w.postMessage = (data, origin) => messages.push({ data, origin });
    let time = 1000, forbidden = 0, draws = 0;
    w.Date.now = () => time;
    Object.defineProperty(w.performance, 'now', { value: () => time });
    const frames = new Map(); let id = 0;
    w.requestAnimationFrame = callback => { frames.set(++id, callback); return id; };
    w.cancelAnimationFrame = value => frames.delete(value);
    w.matchMedia = () => ({ matches: reduced, addEventListener() {} });
    w.ResizeObserver = class { observe() {} };
    w.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    w.HTMLDialogElement.prototype.close = function () { this.open = false; this.dispatchEvent(new w.Event('close')); };
    w.Element.prototype.getAnimations = () => [];
    const forbiddenCall = () => { forbidden++; throw new Error('The demo must stay local and silent'); };
    w.fetch = forbiddenCall; w.XMLHttpRequest = forbiddenCall; w.WebSocket = forbiddenCall; w.AudioContext = forbiddenCall; w.Audio = forbiddenCall;
    const gradient = { addColorStop() {} };
    const pixels = new Uint8ClampedArray(10000);
    for (let i = 0; i < pixels.length; i += 4) pixels.set([75, 100, 190, 255], i);
    const context = new Proxy({
        getImageData: () => ({ data: pixels }),
        createLinearGradient: () => gradient, createRadialGradient: () => gradient,
        fillRect: () => { draws++; }, stroke: () => { draws++; }, fill: () => { draws++; }
    }, { get: (target, name) => target[name] || (() => {}) });
    w.HTMLCanvasElement.prototype.getContext = () => context;
    Object.defineProperty(w.HTMLImageElement.prototype, 'naturalWidth', { get: () => 480 });
    Object.defineProperty(w.HTMLImageElement.prototype, 'complete', { get: () => true });
    const src = Object.getOwnPropertyDescriptor(w.HTMLImageElement.prototype, 'src');
    Object.defineProperty(w.HTMLImageElement.prototype, 'src', { get: src.get, set(value) {
        src.set.call(this, value); queueMicrotask(() => this.onload?.(new w.Event('load')));
    } });
    // Browser classic scripts share lexical bindings. Evaluate together here too.
    w.eval(read('docs/demo/app.js') + '\n' + read('docs/demo/demo.js') + '\nwindow.demoTest = { AppState, THEMES, BG_EFFECTS, artworkPalette, renderPage, applyBgEffect, seekToFraction };');
    await tick();
    return { w, document: w.document, messages, app: w.demoTest.AppState, get state() { return w.demoTest.AppState.playerState; }, api: w.demoTest,
        advance: n => { time += n; }, forbidden: () => forbidden, draws: () => draws };
}

test('the website demo snapshot matches the current desktop interface', () => {
    const result = spawnSync(process.execPath, ['scripts/build-site-demo.js', '--check'], { cwd: root, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    const html = read('docs/demo/index.html');
    assert.match(html, /<meta name="robots" content="noindex">/);
    assert.match(html, /connect-src 'none'/);
    assert.match(html, /media-src 'none'/);
    assert.doesNotMatch(html, /titlebar-minimize/);
    for (const file of ['docs/index.html', 'docs/demo/app.js', 'docs/demo/demo.js']) {
        assert.doesNotMatch(read(file), /Pandora Shuffle|Pandora account mix/i);
    }
});

test('New Home is the demo default and Settings can switch both ways', async t => {
    const s = await setup(t), d = s.document;
    const openPage = page => d.querySelector(`.nav-item[data-page="${page}"]`).click();
    function setLayout(value) {
        openPage('settings');
        d.querySelector('#home-layout').click();
        d.querySelector(`#home-layout-picker [value="${value}"]`).click();
        openPage('home');
    }
    assert.ok(d.getElementById('radio-home'));
    const track = s.state.track;
    setLayout('classic');
    assert.equal(d.querySelectorAll('#home-recent .card').length, 6);
    assert.equal(s.state.track, track);
    setLayout('radio');
    assert.ok(d.getElementById('radio-home'));
    assert.equal(s.state.track, track);
    setLayout('classic');
    d.getElementById('demo-reset').click();
    assert.ok(d.getElementById('radio-home'));
    assert.equal(s.forbidden(), 0);
});

test('sample stations, library filtering, search and reset work without services', async t => {
    const s = await setup(t), d = s.document;
    assert.equal(d.querySelectorAll('#radio-home .radio-tile').length, 6);
    d.querySelector('#radio-home [data-id="focus"] .radio-start').click();
    assert.equal(s.state.stationName, 'Focus Radio');
    assert.equal(s.state.track, 'Quiet Current');
    s.api.renderPage('library');
    d.getElementById('library-filter').value = 'Night';
    d.getElementById('library-filter').dispatchEvent(new s.w.Event('input', { bubbles: true }));
    await new Promise(resolve => setTimeout(resolve, 180));
    assert.equal(d.querySelectorAll('#library-cards .card').length, 1);
    s.api.renderPage('search');
    await s.w.api.content.search('Last Train');
    assert.equal(d.querySelectorAll('#search-songs .track-row').length, 1);
    d.querySelector('#search-songs .track-row').click();
    assert.equal(s.state.onDemand, true);
    assert.equal(s.state.stationId, null);
    assert.equal(s.state.track, 'Last Train', 'The selected song plays, rather than the station’s first song');
    await s.w.api.content.search('no-such-song');
    assert.match(d.getElementById('page-content').textContent, /No sample matches/);
    s.api.renderPage('settings');
    await s.w.api.content.search('After Hours');
    assert.ok(d.querySelector('[data-theme]'), 'A late search result cannot replace the page after navigation');
    d.getElementById('demo-reset').click();
    assert.equal(s.app.currentPage, 'home');
    assert.equal(s.app.stations.length, 7);
    assert.equal(s.app.currentTheme, 'adaptivePlus');
    assert.equal(s.app.currentEffect, 'waves');
    assert.equal(s.forbidden(), 0);
});

test('the demo publishes its applied accent for every theme, including Adaptive and Reset', async t => {
    const s = await setup(t), d = s.document;
    const themeMessages = () => s.messages.filter(message => message.data.type === 'panedora-demo-theme');
    const accent = () => s.w.getComputedStyle(d.documentElement).getPropertyValue('--accent').trim();
    assert.equal(themeMessages().at(-1).data.accent, accent());
    s.api.renderPage('settings');
    for (const theme of Object.keys(s.api.THEMES)) {
        d.querySelector(`[data-theme="${theme}"]`).click(); await tick();
        assert.equal(themeMessages().at(-1).data.accent, accent());
        assert.equal(themeMessages().at(-1).origin, 'https://panedora.app');
        if (theme === 'adaptive') assert.match(accent(), /^rgb\(/, 'The asynchronously extracted artwork color reaches the parent');
    }
    const count = themeMessages().length;
    d.querySelector('[data-effect="static"]').click(); await tick();
    assert.equal(themeMessages().length, count, 'Unchanged accents do not send repeated updates');
    d.getElementById('demo-reset').click(); await tick();
    assert.equal(themeMessages().at(-1).data.accent, accent());
    assert.equal(s.forbidden(), 0);
});

test('each search result starts that exact sample song once, with mouse or keyboard', async t => {
    const s = await setup(t), d = s.document;
    s.api.renderPage('search');
    const titles = Array.from(d.querySelectorAll('#search-songs .track-row'), row => row.querySelector('.track-title').textContent);
    assert.equal(titles.length, 21);
    for (const [index, title] of titles.entries()) {
        const row = d.querySelectorAll('#search-songs .track-row')[index];
        const generation = s.state.playbackGeneration;
        if (index % 3 === 0) row.click();
        else row.dispatchEvent(new s.w.KeyboardEvent('keydown', { key: index % 3 === 1 ? 'Enter' : ' ', bubbles: true }));
        assert.equal(s.state.track, title);
        assert.equal(s.state.playbackGeneration, generation + 1, 'A selection must not start playback twice');
    }
    assert.equal(s.forbidden(), 0);
});

test('artist browsing, album order, song radio and Reset use the silent sample catalog', async t => {
    const s = await setup(t), d = s.document;
    const { content, player } = s.w.api;
    s.api.renderPage('search');
    await content.search('Northbound');
    d.querySelector('#search-artists .card').click();
    await tick();
    assert.equal(d.querySelector('.catalog-artist-heading h2').textContent, 'Northbound');
    assert.equal(d.querySelectorAll('#search-songs .track-row').length, 3);
    const generation = s.state.playbackGeneration;
    d.querySelector('#search-albums .card').dispatchEvent(new s.w.KeyboardEvent('keydown',
        { key: 'Enter', bubbles: true, cancelable: true }));
    await tick();
    assert.equal(s.state.playbackGeneration, generation, 'Browsing an album leaves the player alone');
    assert.equal(d.querySelectorAll('#album-tracks .album-track').length, 3);
    d.getElementById('album-play').click();
    await tick();
    assert.equal(s.state.playbackGeneration, generation + 1);
    assert.equal(s.state.track, 'After Hours');
    await player.next();
    assert.equal(s.state.track, 'City Lights');
    await player.next();
    assert.equal(s.state.track, 'Last Train');
    await player.next();
    assert.equal(s.state.isPlaying, false);
    d.getElementById('album-back').click();
    d.getElementById('artist-radio').click();
    assert.equal(s.state.onDemand, false);
    assert.equal(s.state.stationName, 'Night Drive Radio');
    d.getElementById('catalog-back').click();
    d.querySelectorAll('#search-songs .catalog-radio')[1].click();
    assert.equal(s.state.isPlaying, true);
    assert.equal(s.state.onDemand, false);
    d.querySelectorAll('#search-songs .track-row')[1].click();
    assert.equal(s.state.onDemand, true);
    assert.equal(s.state.track, 'City Lights');
    await player.next();
    assert.equal(s.state.isPlaying, false);
    d.querySelector('#search-artists .card').click();
    d.getElementById('demo-reset').click();
    await tick();
    assert.equal(s.app.catalogArtist, null);
    assert.equal(s.state.onDemand, false);
    assert.equal(s.state.history.length, 0);
    assert.equal(s.forbidden(), 0);
});

test('sample album plays one full pass from the selected row or in shuffle order', async t => {
    const s = await setup(t), d = s.document;
    const { content, player } = s.w.api;
    const current = () => d.querySelector('#album-tracks .album-row.is-current .album-track[aria-current="true"]');
    s.api.renderPage('search');
    await content.search('Night Drive');
    d.querySelector('#search-albums .card').click();
    await tick();
    const album = await content.album('album-night-drive');
    const checkPass = async (order, shuffled) => {
        for (const index of order) {
            assert.equal(s.state.track, album.tracks[index].title);
            assert.equal(s.state.coverArt, album.image);
            assert.equal(s.state.albumId, album.id);
            assert.equal(s.state.albumIndex, index);
            assert.equal(s.state.albumShuffle, shuffled);
            assert.equal(current()?.closest('.album-row').dataset.index, String(index));
            assert.ok(s.state.isPlaying);
            await player.next({ natural: true });
        }
        assert.ok(s.state.trackEnded && !s.state.isPlaying);
        assert.equal(current(), null);
    };
    d.querySelector('#album-tracks [data-index="1"] .album-track').click();
    await tick();
    await checkPass([1, 2, 0], false);
    await player.play();
    assert.equal(s.state.albumIndex, 1);
    assert.ok(s.state.isPlaying && !s.state.trackEnded);
    const generation = s.state.playbackGeneration;
    assert.ok((await content.playAlbum({ albumId: album.id, startIndex: 1, trackId: album.tracks[0].id })).error);
    assert.equal(s.state.playbackGeneration, generation);
    s.w.Math.random = () => .51;
    d.getElementById('album-shuffle').click();
    await tick();
    await checkPass([0, 2, 1], true);
    assert.deepEqual(Array.from((await content.album(album.id)).tracks, track => track.title),
        ['After Hours', 'City Lights', 'Last Train'], 'The track list keeps its original order');
    d.getElementById('demo-reset').click();
    assert.equal(s.app.catalogAlbum, null);
    assert.equal(s.state.albumId, null);
    assert.equal(s.state.albumIndex, null);
    assert.equal(s.state.albumShuffle, false);
    assert.equal(s.forbidden(), 0);
});

test('sample album repeat reuses the selected order and switches off without interrupting playback', async t => {
    const s = await setup(t), d = s.document;
    const { content, player } = s.w.api;
    s.api.renderPage('search');
    await content.search('Night Drive');
    d.querySelector('#search-albums .card').click();
    await tick();
    const repeat = d.getElementById('album-repeat');
    const generation = s.state.playbackGeneration;
    assert.equal(repeat.getAttribute('aria-pressed'), 'false');
    repeat.click();
    await tick();
    assert.equal(repeat.getAttribute('aria-pressed'), 'true');
    assert.equal(s.state.playbackGeneration, generation);
    d.querySelector('#album-tracks [data-index="1"] .album-track').click();
    await tick();
    assert.equal(s.state.repeatAlbumId, 'album-night-drive');
    assert.equal(s.state.albumRepeat, true);
    assert.equal(await content.repeatAlbum('album-focus', false), false);
    const finish = async order => {
        for (const index of order) {
            assert.equal(s.state.albumIndex, index);
            assert.ok(s.state.isPlaying && !s.state.trackEnded);
            await player.next({ natural: true });
        }
    };
    await finish([1, 2, 0, 1]);
    const before = s.state.playbackGeneration;
    repeat.click();
    await tick();
    assert.equal(s.state.playbackGeneration, before);
    assert.equal(s.state.albumRepeat, false);
    await finish([2, 0]);
    assert.ok(!s.state.isPlaying && s.state.trackEnded);

    s.w.Math.random = () => .51;
    await content.playAlbum({ albumId: 'album-night-drive', shuffle: true, repeat: true });
    s.w.Math.random = () => .05;
    await finish([0, 2, 1, 0, 2, 1]);
    await content.playItem({ type: 'station', id: 'focus' });
    assert.equal(s.state.repeatAlbumId, null);
    assert.equal(s.state.albumRepeat, false);
    assert.equal(await content.repeatAlbum('album-night-drive', true), false);
    assert.equal(s.forbidden(), 0);
});

test('New local mix opens a blank custom editor while sample Shuffle keeps playing', async t => {
    const s = await setup(t), d = s.document;
    assert.equal(d.querySelector('#radio-mix').textContent.trim(), 'Sample Shuffle');
    assert.equal(d.querySelector('.radio-play-mix').getAttribute('aria-label'), 'Play Sample Shuffle');
    d.querySelector('.radio-play-mix').click();
    await tick();
    const generation = s.state.playbackGeneration;
    assert.equal(d.querySelector('.radio-play-mix').title, 'New local mix');
    d.querySelector('.radio-play-mix').click();
    await tick();
    assert.equal(d.querySelector('#mix-editor select').value, 'custom');
    assert.equal(d.querySelector('[aria-label="Mix name"]').value, '');
    assert.equal(d.querySelectorAll('.mix-options input:checked').length, 0);
    assert.equal(d.getElementById('mix-play').disabled, true);
    d.getElementById('mix-cancel').click();
    assert.equal(s.state.playbackGeneration, generation);
    assert.equal((await s.w.api.content.getMix()).mode, 'pandora');
});

test('custom Shuffle artwork follows the sample station rotation, including wraparound and removals', async t => {
    const s = await setup(t), { content, player } = s.w.api;
    const images = selector => Array.from(s.document.querySelectorAll(selector), image => image.src);
    const stations = Array.from(s.app.stations);
    const check = order => {
        const covers = order.map(index => stations[index].image);
        assert.deepEqual([...s.state.shuffleMix.stationOrder], order.map(index => stations[index].id));
        assert.deepEqual(images('.radio-cover img'), covers);
        assert.deepEqual(images('.radio-stack img'), covers.slice(0, 3));
    };
    const ids = stations.slice(0, 5).map(station => station.id);
    await content.saveMix({ mode: 'custom', ids, presets: [{ name: 'Drive', ids }], activePreset: 'Drive' });
    await s.w.RadioHome.refreshMix();
    assert.equal(s.state.shuffleMix, null);
    assert.deepEqual(images('.radio-stack img'), stations.slice(0, 3).map(station => station.image));
    await content.playShuffle();
    check([1, 2, 3, 4]);
    await player.next();
    check([2, 3, 4, 0]);
    await content.removeStation(stations[3].id);
    check([2, 4, 0, 1]);
    await content.removeStation(stations[1].id);
    check([2, 4, 0]);
    await player.next({ natural: true });
    check([4, 0, 2]);
    await content.removeStation(stations[2].id);
    check([4, 0]);
    await player.next();
    check([0, 4]);
    assert.equal(s.state.track, 'City Lights');
    await content.removeStation(stations[4].id);
    check([0]);
    assert.equal(s.forbidden(), 0);
});

test('New Home tracks the playing sample mix separately from the next selection', async t => {
    const s = await setup(t), d = s.document;
    const title = () => d.querySelector('.radio-feature h1').textContent;
    const name = () => d.querySelector('[aria-label="Mix name"]');
    const setName = value => {
        name().value = value;
        name().dispatchEvent(new s.w.Event('input'));
    };
    d.querySelector('.radio-edit').click();
    await tick();
    const source = d.querySelector('#mix-editor select');
    source.value = 'custom';
    source.dispatchEvent(new s.w.Event('change'));
    d.getElementById('mix-tune').value = 'Discovery';
    d.getElementById('mix-import').click();
    await tick();
    setName('Road Trip');
    d.getElementById('mix-play').click();
    await tick();
    assert.equal(title(), 'Road Trip');
    assert.equal(d.querySelector('.radio-badge').textContent, 'Local Shuffle');
    assert.equal(d.querySelector('.radio-shuffle h2').textContent.trim(), 'Shuffle Stations');
    assert.equal(d.querySelector('.radio-play-mix').title, 'New local mix');
    d.querySelector('.radio-play-mix').click();
    await tick();
    assert.equal(name().value, '');
    assert.equal(d.querySelectorAll('.mix-options input:checked').length, 0);
    assert.equal(d.getElementById('mix-tune').value, '');
    setName('Space');
    d.querySelector('.mix-options input[value="deep-space"]').click();
    d.getElementById('mix-save').click();
    await tick();
    await s.w.api.player.next();
    assert.equal(title(), 'Road Trip');
    assert.equal(d.getElementById('radio-mix').textContent.trim(), 'Space');
    assert.equal(d.querySelector('.radio-play-mix').title, 'Play Space');
    d.querySelector('.radio-action').click();
    assert.equal(d.getElementById('np-source').textContent, 'Road Trip');
    d.getElementById('np-back-btn').click();
    await tick();
    d.querySelector('.radio-play-mix').click();
    await tick();
    assert.equal(title(), 'Space');
    d.querySelector('.radio-edit').click();
    await tick();
    assert.equal(name().value, 'Space');
    setName('Orbit');
    d.getElementById('mix-save').click();
    await tick();
    assert.equal(title(), 'Orbit');
    await s.w.api.player.next();
    assert.equal(title(), 'Orbit');
    d.getElementById('radio-mix').click();
    assert.equal(d.querySelector('#radio-mix-menu [value=pandora]').textContent.trim(), 'Sample Shuffle');
    d.querySelector('#radio-mix-menu [value=pandora]').click();
    await tick();
    assert.equal(title(), 'Orbit');
    d.querySelector('.radio-play-mix').click();
    await tick();
    assert.equal(title(), 'Sample Shuffle');
    assert.equal(d.querySelector('.radio-badge'), null);
    assert.equal(d.querySelector('.radio-pandora-shuffle'), null, 'the themed Pandora sleeve is desktop-only');
    assert.ok(d.querySelector('.radio-cover svg'));
    assert.ok(d.querySelector('.radio-stack svg'));
    d.querySelector('.radio-action').click();
    assert.equal(d.getElementById('np-source').textContent, 'Sample Shuffle');
    s.api.renderPage('library');
    assert.equal(d.querySelector('#library-shuffle-card .card-title').textContent, 'Shuffle Stations');
    assert.equal(s.forbidden(), 0);
});

test('the sample editor separates Save from play and keeps draft changes local', async t => {
    const s = await setup(t), d = s.document, content = s.w.api.content;
    s.api.renderPage('library');
    async function open() {
        d.querySelector('#library-shuffle-card .mix-edit').click();
        await tick();
        const editor = d.getElementById('mix-editor');
        assert.equal(editor.open, true);
        assert.equal(d.getElementById('mix-import').textContent, 'Copy sample mix');
        assert.equal(editor.querySelector('option[value="pandora"]').textContent, 'Sample Shuffle');
        return editor;
    }
    const generation = s.state.playbackGeneration;
    const editor = await open();
    const source = editor.querySelector('select');
    const help = d.getElementById(source.getAttribute('aria-describedby'));
    assert.match(help.textContent, /sample stations/);
    source.value = 'custom';
    source.dispatchEvent(new s.w.Event('change'));
    assert.match(help.textContent, /Reset or reload/);
    assert.equal(d.getElementById('mix-tune-field').hidden, false);
    d.getElementById('mix-tune').value = 'Discovery';
    d.getElementById('mix-import').click();
    await tick();
    assert.equal(editor.querySelectorAll('input:checked').length, 3);
    assert.equal(d.getElementById('mix-save').disabled, true);
    const name = editor.querySelector('[aria-label="Mix name"]');
    name.value = 'Study';
    name.dispatchEvent(new s.w.Event('input'));
    d.getElementById('mix-save').click();
    await tick();
    assert.equal(s.state.playbackGeneration, generation);
    assert.equal((await content.getMix()).activePreset, 'Study');
    assert.equal((await content.getMix()).tuneMode, 'Discovery');
    await open();
    assert.equal(d.getElementById('mix-tune').value, 'Discovery');
    d.getElementById('mix-delete').click();
    assert.match(d.querySelector('#mix-editor [role=status]').textContent, /use Sample Shuffle/);
    d.getElementById('mix-cancel').click();
    assert.equal((await content.getMix()).presets.length, 1);
    await open();
    assert.equal(d.getElementById('mix-save').disabled, true);
    assert.equal(d.getElementById('mix-play').disabled, true);
    const tune = d.getElementById('mix-tune');
    tune.value = '';
    tune.dispatchEvent(new s.w.Event('change'));
    d.getElementById('mix-play').click();
    await tick();
    assert.equal(s.state.isShuffle, true);
    const round = [s.state.artist];
    const preset = { name: 'Space', ids: ['deep-space'] };
    await content.saveMix({ mode: 'custom', ids: preset.ids, presets: [preset], activePreset: preset.name });
    for (let i = 0; i < 2; i++) { await s.w.api.player.next(); round.push(s.state.artist); }
    assert.deepEqual(round.sort(), ['Northbound', 'Paper Skies', 'Stillwater']);
    await content.playShuffle();
    assert.equal(s.state.artist, 'Signal Garden');
    await content.removeStation('deep-space');
    assert.equal(s.state.isPlaying, false);
    assert.ok((await content.playShuffle()).error);
    d.getElementById('demo-reset').click();
    assert.equal((await content.getMix()).mode, 'pandora');
    assert.equal((await content.getMix()).presets.length, 0);
    assert.equal(s.state.isShuffle, false);
    assert.equal(s.app.stations.length, 7);
    assert.equal(s.forbidden(), 0);
});

test('pending search input cannot bring back a cleared query or overwrite Reset', async t => {
    const s = await setup(t), d = s.document;
    const input = d.getElementById('search-input');
    s.api.renderPage('search');
    for (const value of ['Northbound', '', 'Focus']) {
        input.value = value;
        input.dispatchEvent(new s.w.Event('input', { bubbles: true }));
    }
    d.getElementById('demo-reset').click();
    await new Promise(resolve => setTimeout(resolve, 350));
    assert.equal(s.app.currentPage, 'home');
    assert.equal(s.app.searchQuery, '');
    assert.equal(s.app.searchResults, null);
    assert.equal(s.forbidden(), 0);
});

test('Now Playing switches or clears thumb feedback on each click', async t => {
    const s = await setup(t), d = s.document;
    s.w.Date.now = () => 10000;
    s.api.renderPage('nowplaying');
    const up = d.getElementById('np-thumbup');
    const down = d.getElementById('np-thumbdown');
    for (const [button, expected] of [[up, 'thumbUp'], [down, 'thumbDown'], [up, 'thumbUp'], [up, null]]) {
        button.click();
        await tick();
        assert.equal(s.state.feedback, expected);
        assert.equal(up.classList.contains('liked'), expected === 'thumbUp');
        assert.equal(down.classList.contains('disliked'), expected === 'thumbDown');
    }
});

test('Recently Played shows the newest songs first after skips, station switches and reopening', async t => {
    const s = await setup(t), d = s.document;
    const titles = () => Array.from(d.querySelectorAll('.np-history .history-title'), node => node.textContent);
    s.api.renderPage('nowplaying');
    await s.w.api.content.playItem({ type: 'station', id: 'evening-mix' });
    const coverSelector = '.np-history [data-token="night-drive-0"] .history-art';
    const firstCover = d.querySelector(coverSelector);
    assert.ok(firstCover);
    await s.w.api.player.next();
    await s.w.api.player.next();
    assert.equal(d.querySelector(coverSelector), firstCover);
    assert.equal(d.getElementById('np-large-title').textContent, 'Window Seat');
    assert.deepEqual(titles(), ['Slow Motion', 'Last Light', 'After Hours']);
    await s.w.api.content.playItem({ type: 'station', id: 'focus' });
    const switched = ['Window Seat', 'Slow Motion', 'Last Light', 'After Hours'];
    assert.deepEqual(titles(), switched, 'Switching stations puts the song just played at the top');
    s.api.renderPage('home');
    s.api.renderPage('nowplaying');
    assert.deepEqual(titles(), switched, 'Reopening the player keeps the same order');

    for (const id of ['focus-1', 'focus-2', 'coastline-0', 'coastline-1', 'coastline-2', 'golden-hour-0']) {
        await s.w.api.content.playItem({ type: 'song', id });
    }
    const recent = ['Daybreak', 'Salt Air', 'Blue Horizon', 'Small Hours', 'Soft Focus', 'Quiet Current', 'Window Seat', 'Slow Motion'];
    assert.deepEqual(titles(), recent, 'Keep the eight most recent past songs when older entries fall out');
    d.querySelector('.np-history .history-thumb-up').click();
    await tick();
    assert.equal(s.state.track, 'Sunday Morning', 'Rating history does not change the current song');
    assert.ok(d.querySelector('.np-history .history-item[data-token="coastline-2"] .history-thumb-up.liked'),
        'The top row still rates the matching recent song');
    assert.deepEqual(titles(), recent, 'Feedback updates keep newest-first order');
    assert.equal(s.forbidden(), 0);
});

test('confirmed station removal immediately updates Library, Home, Search and the sidebar', async t => {
    const s = await setup(t), d = s.document;
    const confirm = async button => {
        button.click();
        assert.equal(d.getElementById('station-remove-dialog').open, true);
        d.getElementById('station-remove-confirm').click(); await tick();
        assert.equal(d.getElementById('station-remove-dialog').open, false);
    };
    s.api.renderPage('library');
    s.app.libraryFilter = 'Radio'; s.api.renderPage('library');
    d.getElementById('main-scroll').scrollTop = 77;
    await confirm(d.querySelector('#library-cards [data-id="evening-mix"] .card-remove-button'));
    assert.equal(d.querySelector('#library-cards [data-id="evening-mix"]'), null);
    assert.equal(d.querySelector('#stations-list [data-id="evening-mix"]'), null);
    assert.equal(d.getElementById('library-filter').value, 'Radio');
    assert.equal(d.querySelector('.library-count').textContent, '6 of 6 stations');
    assert.equal(d.getElementById('main-scroll').scrollTop, 77);
    s.api.renderPage('home');
    assert.equal(d.querySelector('#radio-home [data-id="evening-mix"]'), null);
    await confirm(d.querySelector('#stations-list [data-id="focus"] .delete-btn'));
    assert.equal(d.querySelector('#radio-home [data-id="focus"]'), null);
    assert.equal(d.querySelector('#stations-list [data-id="focus"]'), null);
    s.api.renderPage('search');
    d.getElementById('search-input').value = 'Coastline';
    await s.w.api.content.search('Coastline');
    assert.equal(d.querySelectorAll('#search-stations .card').length, 1);
    await confirm(d.querySelector('#stations-list [data-id="coastline"] .delete-btn'));
    assert.equal(d.querySelectorAll('#search-stations .card').length, 0);
    await s.w.api.content.playShuffle();
    for (let i = 0; i < 6; i++) {
        assert.ok(!['Paper Skies', 'Stillwater', 'Coastline Club'].includes(s.state.artist), 'Shuffle excludes removed stations');
        await s.w.api.player.next();
    }
    d.getElementById('demo-reset').click();
    assert.ok(d.getElementById('radio-home'));
    assert.equal(d.querySelectorAll('#stations-list .station-item:not(.special-action)').length, 7);
    assert.equal(s.forbidden(), 0);
});

test('every app theme and effect is available, with silent simulated reactive movement', async t => {
    const s = await setup(t), d = s.document;
    s.api.renderPage('settings');
    assert.deepEqual([...d.querySelectorAll('[data-category]')].map(button => button.dataset.category),
        ['appearance', 'accessibility']);
    assert.equal(d.querySelector('.settings-reset'), null);
    assert.equal(d.querySelectorAll('[data-theme]').length, 10);
    assert.equal(d.querySelectorAll('[data-effect]').length, 10);
    for (const theme of Object.keys(s.api.THEMES)) {
        d.querySelector(`[data-theme="${theme}"]`).click(); await tick();
        assert.equal(s.app.currentTheme, theme);
        assert.equal(d.querySelector(`[data-theme="${theme}"]`).getAttribute('aria-pressed'), 'true');
        assert.equal(d.querySelector('#legacy-miniplayer-toggle'), null);
        assert.equal(d.querySelector('#discord-sharing-toggle'), null);
    }
    for (const effect of Object.keys(s.api.BG_EFFECTS)) {
        d.querySelector(`[data-effect="${effect}"]`).click();
        assert.equal(s.app.currentEffect, effect);
        if (effect.startsWith('reactive-')) {
            assert.equal(s.w.visualizer.isVisualizing, true);
            assert.ok(s.w.visualizer.animationId);
            assert.equal(s.w.visualizer.style, effect.replace('reactive-', ''));
        } else assert.equal(s.w.visualizer.isVisualizing, false);
    }
    const a = new Float32Array(32), b = new Float32Array(32);
    s.w.visualizer.analyser.getFloatFrequencyData(a); s.advance(1000); s.w.visualizer.analyser.getFloatFrequencyData(b);
    assert.notDeepEqual(a, b, 'The synthetic signal changes with time');
    assert.ok([...b].every(Number.isFinite));
    assert.ok(s.draws() > 0, 'The actual visualizer drawing routines ran');
    assert.equal(d.querySelector('audio'), null);
    assert.equal(s.forbidden(), 0);
});

test('playback, seeking and thumbs change only the sample session', async t => {
    const s = await setup(t), d = s.document;
    d.getElementById('play-pause-btn').click();
    assert.equal(s.state.isPlaying, false);
    d.getElementById('play-pause-btn').click();
    assert.equal(s.state.isPlaying, true);
    const slider = d.getElementById('volume-slider');
    slider.dispatchEvent(new s.w.Event('pointerdown', { bubbles: true }));
    slider.value = '37';
    slider.dispatchEvent(new s.w.Event('input', { bubbles: true }));
    slider.dispatchEvent(new s.w.Event('change', { bubbles: true }));
    assert.equal(d.getElementById('volume-popover').textContent, '37%');
    assert.equal((await s.w.api.settings.getVolume()).volume, 37);
    d.dispatchEvent(new s.w.Event('pointerup'));
    const first = s.state.trackToken;
    await s.w.api.player.thumbUp();
    assert.equal(s.state.feedback, 'thumbUp');
    await s.w.api.player.next();
    assert.notEqual(s.state.trackToken, first);
    assert.equal(slider.value, '37', 'Changing songs keeps the selected sample volume');
    assert.equal(s.state.history[0].feedback, 'liked');
    s.api.seekToFraction(.5);
    assert.equal(s.state.time, s.state.duration / 2);
    assert.equal(d.getElementById('progress-bar').getAttribute('aria-valuenow'), '50');
    const current = s.state.trackToken;
    await s.w.api.player.thumbDown(first);
    assert.equal(s.state.trackToken, current);
    assert.equal(s.state.history[0].feedback, 'disliked');
    d.getElementById('demo-reset').click();
    assert.equal(slider.value, '65');
    assert.equal(s.state.feedback, null);
    assert.deepEqual(Array.from(s.state.history), []);
    assert.equal(s.forbidden(), 0);
});

const replayTitle = 'Replay current song';
const previousTitle = 'Previous track';
function checkBack(s, expected) {
    const button = s.document.getElementById('prev-btn');
    assert.equal(button.title, expected);
    assert.equal(button.getAttribute('aria-label'), expected);
    assert.equal(button.disabled, false);
}

test('only an actual skip enables Previous for ten seconds, including paused seeks', async t => {
    const s = await setup(t), d = s.document, player = s.w.api.player;
    const seek = seconds => s.api.seekToFraction(seconds / s.state.duration);
    const first = s.state.trackToken;
    const back = d.getElementById('prev-btn');
    seek(0);
    checkBack(s, replayTitle);
    await player.pause();
    d.getElementById('next-btn').click();
    const second = s.state.trackToken;
    assert.notEqual(first, second);
    assert.equal(s.state.history.length, 1);
    checkBack(s, previousTitle);
    seek(9.999);
    checkBack(s, previousTitle);
    seek(10);
    checkBack(s, replayTitle);
    back.click();
    assert.equal(s.state.time, 0);
    checkBack(s, previousTitle);
    s.advance(1499);
    await player.prev();
    assert.equal(s.state.trackToken, second, 'Replay and Previous share a cooldown');
    s.advance(1);
    back.click();
    assert.equal(s.state.trackToken, first);
    checkBack(s, replayTitle);
    await player.next();
    assert.equal(s.state.track, 'Last Train', 'A replay leaves the station cursor intact');
    assert.equal(s.state.isPlaying, false);
    await player.next({ natural: true });
    checkBack(s, replayTitle);
    await player.next();
    await s.w.api.content.playItem({ type: 'station', id: 'focus' });
    assert.ok(s.state.history.length);
    checkBack(s, replayTitle);
});

test('Recent rows replay from Home and Now Playing, then return to station playback', async t => {
    const s = await setup(t), d = s.document, player = s.w.api.player;
    s.api.renderPage('nowplaying');
    assert.match(d.querySelector('.np-history').textContent, /last 8 songs/);
    s.api.renderPage('home');
    await player.next();
    const replay = d.querySelector('.radio-replay');
    assert.equal(replay.title, 'Play After Hours');
    replay.click();
    await tick();
    assert.equal(s.state.track, 'After Hours');
    assert.ok(s.state.onDemand && s.state.catalogCanSkip);
    checkBack(s, replayTitle);
    s.api.renderPage('nowplaying');
    const recent = d.querySelector('.history-item .history-title');
    assert.equal(recent.textContent, 'City Lights');
    s.advance(1499);
    recent.click();
    await tick();
    assert.equal(s.state.track, 'After Hours', 'Recent replays share the same cooldown');
    s.advance(1);
    recent.click();
    await tick();
    assert.equal(s.state.track, 'City Lights');
    await player.next();
    assert.equal(s.state.track, 'Last Train');
    assert.equal(s.state.onDemand, false);
    checkBack(s, replayTitle);
    assert.equal(s.forbidden(), 0);
});

test('Previous follows the saved Shuffle order and only visits songs still in Recent', async t => {
    const s = await setup(t), { player, content } = s.w.api;
    const ids = ['night-drive', 'evening-mix', 'focus', 'coastline'];
    const name = 'Example';
    await content.saveMix({ mode: 'custom', ids, presets: [{ name, ids }], activePreset: name });
    await content.playShuffle();
    checkBack(s, replayTitle);
    const first = s.state.trackToken;
    await player.next();
    const second = s.state.trackToken;
    await player.next();
    await player.prev();
    assert.equal(s.state.trackToken, second);
    assert.deepEqual([...s.state.shuffleMix.stationOrder], ['focus', 'night-drive', 'evening-mix', 'coastline']);
    checkBack(s, previousTitle);
    s.advance(1500);
    await player.prev();
    assert.equal(s.state.trackToken, first);
    assert.equal(s.state.shuffleMix.name, name);
    checkBack(s, replayTitle);
    await player.next();
    assert.equal(s.state.trackToken, 'night-drive-1', 'Shuffle continues with the next unused station');
    for (let i = 0; i < 17; i++) await player.next();
    assert.equal(s.state.history.length, 8);
    let count = 0;
    while (s.state.stationCanPrevious && count < 9) {
        const tokens = s.state.history.map(row => row.trackToken);
        s.advance(1500);
        await player.prev();
        assert.ok(tokens.includes(s.state.trackToken));
        count++;
    }
    assert.ok(count >= 2 && count <= 8);
    checkBack(s, replayTitle);
});

test('albums keep their ordered Previous action while single songs only have Replay', async t => {
    const s = await setup(t), { player, content } = s.w.api;
    await content.playItem({ type: 'album', stationIndex: 0 });
    checkBack(s, replayTitle);
    await player.next();
    checkBack(s, previousTitle);
    await player.prev();
    assert.equal(s.state.track, 'After Hours');
    await player.next();
    assert.equal(s.state.track, 'City Lights');
    checkBack(s, previousTitle);
    await content.playItem({ type: 'song', id: 'coastline-1' });
    checkBack(s, replayTitle);
    assert.equal(s.state.track, 'Salt Air');
});

test('the shared snapshot follows the artwork, controls and volume, and Reset always starts at zero', async t => {
    const s = await setup(t), d = s.document;
    const palette = d.getElementById('kit-palette');
    let published;
    s.w.addEventListener('demo-playback', () => { published = s.w.demoSnapshot(); });
    const checkTime = (seconds, label) => {
        assert.equal(s.w.demoSnapshot().time, seconds);
        assert.equal(d.getElementById('current-time').textContent, label);
    };
    checkTime(44, '0:44');
    assert.equal(palette.getAttribute('aria-pressed'), 'true');
    s.api.renderPage('settings');
    palette.click();
    assert.equal(s.app.currentTheme, 'midnight');
    assert.equal(d.querySelector('[data-theme="midnight"]').getAttribute('aria-pressed'), 'true');
    d.querySelector('[data-theme="adaptivePlus"]').click();
    assert.equal(palette.getAttribute('aria-pressed'), 'true');
    s.api.renderPage('home');
    const initial = s.w.demoSnapshot();
    assert.equal(initial.coverId, 0);
    assert.equal(initial.coverPalette.length, 2);
    await s.w.api.player.next();
    assert.notEqual(published.coverId, initial.coverId);
    assert.notDeepEqual(published.coverPalette, initial.coverPalette);
    assert.equal(published.coverArt, 'https://panedora.app/assets/covers/cover-2.webp');
    assert.equal(d.querySelector('.radio-cover img').src, published.coverArt);
    await s.w.api.player.setVolume(43);
    assert.equal(published.volume, 43);
    assert.equal(d.getElementById('volume-slider').value, '43');
    await s.w.api.player.pause();
    assert.equal(published.isPlaying, false);
    for (let i = 0; i < 2; i++) {
        s.api.seekToFraction(.5);
        assert.equal(published.time, published.duration / 2);
        d.getElementById('demo-reset').click();
        checkTime(0, '0:00');
        assert.equal(published.volume, 65);
        assert.equal(published.history.length, 0);
        assert.equal(published.coverArt, initial.coverArt);
        checkBack(s, replayTitle);
    }
    assert.equal(s.forbidden(), 0);
});

test('motion controls, hidden embeds and reduced-motion preferences stop animation loops', async t => {
    const s = await setup(t), d = s.document;
    s.api.applyBgEffect('reactive-bars');
    assert.equal(s.w.visualizer.isVisualizing, true);
    d.getElementById('demo-motion').click();
    assert.equal(s.w.visualizer.isVisualizing, false);
    assert.equal(s.w.visualizer.animationId, null);
    d.getElementById('demo-motion').click();
    assert.equal(s.w.visualizer.isVisualizing, true);
    const send = (visible, source = s.w, origin = 'https://panedora.app') => s.w.dispatchEvent(new s.w.MessageEvent('message', {
        source, origin, data: { type: 'panedora-demo-visibility', visible }
    }));
    send(false, null);
    assert.equal(s.w.visualizer.isVisualizing, true, 'Other windows cannot control the preview');
    send(false);
    assert.equal(s.w.visualizer.isVisualizing, false);
    send(true);
    assert.equal(s.w.visualizer.isVisualizing, true);
    const r = await setup(t, true);
    r.api.applyBgEffect('reactive-circle');
    assert.equal(r.w.visualizer.isVisualizing, false);
    assert.equal(r.document.getElementById('demo-motion').textContent, 'Play motion');
    r.document.getElementById('demo-motion').click();
    assert.equal(r.w.visualizer.isVisualizing, true, 'Visitors can explicitly opt in');
});

test('Adaptive+ samples separate colors and leaves fixed themes untouched', async t => {
    const { w, document: d, api } = await setup(t);
    api.renderPage('settings');
    d.querySelector('[data-theme="adaptivePlus"]').click();
    await tick();
    const root = d.documentElement;
    assert.ok(root.classList.contains('adaptive-plus'));
    assert.match(root.style.getPropertyValue('--palette-a'), /^rgb/);
    assert.notEqual(root.style.getPropertyValue('--palette-a'), root.style.getPropertyValue('--palette-b'));
    d.querySelector('[data-theme="adaptive"]').click();
    d.querySelector('[data-theme="ocean"]').click();
    await tick();
    assert.equal(w.localStorage.getItem('panedora-theme'), 'ocean');
    assert.equal(root.style.getPropertyValue('--accent'), api.THEMES.ocean.vars['--accent']);
    assert.ok(!root.classList.contains('adaptive-plus'));
});

test('Adaptive+ keeps dominant reds deep, uses nearby pinks and ignores transparent pixels', async t => {
    const { api } = await setup(t);
    const red = [217, 25, 40, 255], pink = [216, 81, 146, 255];
    const pixels = new Uint8ClampedArray([
        ...Array(32).fill([0, 255, 0, 0]).flat(), ...Array(14).fill(red).flat(), ...pink,
        ...Array(40).fill([125, 125, 125, 255]).flat()
    ]);
    const [a, b] = api.artworkPalette(pixels);
    assert.deepEqual([...a], red.slice(0, 3));
    assert.deepEqual([...b], pink.slice(0, 3));
    const [, shade] = api.artworkPalette(red);
    assert.ok(shade[0] > shade[2] && shade[2] > shade[1], 'A single red gets another red shade');
    const [dark, light] = api.artworkPalette([0, 0, 0, 255, 255, 255, 255, 255]);
    assert.ok([dark, light].every(rgb => Math.max(...rgb) - Math.min(...rgb) < 50));
});
