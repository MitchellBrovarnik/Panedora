const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const tick = () => new Promise(resolve => setImmediate(resolve));

// Exercise the renderer and mix editor together with the desktop adapter.
function setup(t) {
    const { window } = new JSDOM(`<div id="search-container"></div><div id="main-scroll"><div id="page-content"></div></div>
        <span id="now-playing-title"></span><span id="now-playing-artist"></span><button id="lyrics-btn"></button>
        <button id="play-pause-btn"><svg id="play-icon"></svg></button>`,
        { runScripts: 'outside-only', pretendToBeVisual: true });
    t.after(() => window.close());
    window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    window.HTMLDialogElement.prototype.close = function () {
        this.open = false;
        this.dispatchEvent(new window.Event('close'));
    };
    const starts = [];
    let saved = { mode: 'custom', ids: ['1'], activePreset: 'Morning',
        presets: [{ name: 'Morning', ids: ['1'] }, { name: 'Evening', ids: ['2'] }] };
    const content = {
        queue: async action => action === 'get' ? { queue: [] } : false,
        getMix: async () => structuredClone(saved),
        saveMix: async draft => {
            saved = draft.selectOnly ? { ...saved, activePreset: draft.activePreset } : structuredClone(draft);
            return true;
        },
        playShuffle: async () => { starts.push(saved.activePreset); return { success: true }; }
    };
    window.api = { content };
    const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    window.eval(['components.js', 'radio-home.js', 'library-view.js', 'library-desktop.js', 'renderer.js'].map(read).join('\n') + `
        document.removeEventListener('DOMContentLoaded', init);
        window.ui = { AppState, renderLibraryPage, renderPage, updatePlayerUI };
    `);
    const { AppState, renderLibraryPage } = window.ui;
    AppState.isLoggedIn = true;
    AppState.currentPage = 'library';
    AppState.stations = ['1', '2'].map(id => ({ id, stationId: id, name: 'Radio ' + id }));
    window.DesktopLibrary.login({ isLoggedIn: true, historySession: 3 });
    void window.SongQueue.login({ isLoggedIn: true, premium: true });
    const publish = library => window.DesktopLibrary.receive({ session: 3, library, status: { running: true } });
    const find = selector => window.document.querySelector(selector);
    function change(selector, value, event = 'change') {
        const input = find(selector);
        input.value = value;
        input.dispatchEvent(new window.Event(event, { bubbles: true }));
    }
    function filter(value) {
        change('#library-filter', value, 'input');
        renderLibraryPage();
    }
    renderLibraryPage();
    return { window, find, change, filter, starts, content, publish, ...window.ui };
}

test('a rating search survives sync but never hides station cards on a return to Library', t => {
    const { find, filter, publish, renderLibraryPage } = setup(t);
    const remount = () => {
        find('#page-content').replaceChildren();
        renderLibraryPage();
    };
    find('#library-tab-liked').click();
    filter('Anchor');
    publish({ liked: [{ id: 'TR:1', name: 'Anchor', stationIds: ['1'] }] });
    assert.equal(find('#library-filter').value, 'Anchor');
    assert.equal(find('.lv-station').textContent, 'Radio 1');
    remount();
    assert.equal(find('[role=tab][aria-selected=true]').textContent, 'Stations');
    assert.equal(find('#library-filter').value, '');
    assert.equal(find('#library-cards').querySelectorAll('.card').length, 3);
    filter('Radio 2');
    remount();
    assert.equal(find('#library-filter').value, 'Radio 2');
    assert.equal(find('#library-cards').querySelectorAll('.card').length, 1);
});

test('clicking a Library tab again clears the query and scroll even before the debounced filter renders', async t => {
    const { AppState, find, change, publish } = setup(t);
    AppState.premium = true;
    publish({});
    for (const tab of ['stations', 'mixes', 'liked', 'songs', 'artists', 'albums', 'playlists']) {
        const button = find('#library-tab-' + tab);
        button.click();
        change('#library-filter', 'draft', 'input');
        find('#main-scroll').scrollTop = 180;
        button.click();
        assert.equal(find('#main-scroll').scrollTop, 0, tab);
        assert.equal(find('#library-filter').value, '', tab);
        assert.equal(AppState.libraryFilter, '', tab);
        assert.equal(button.getAttribute('aria-selected'), 'true', tab);
    }
    await tick();
    assert.equal(find('#library-tab-playlists').getAttribute('aria-selected'), 'true');
});

test('date sorting survives filtering and sidebar returns, keeps unknown dates last and never changes Home pins or station data', t => {
    const { window, AppState, find, filter, renderPage, renderLibraryPage, change } = setup(t);
    Object.defineProperty(window, 'localStorage', { value: { getItem: () => null, setItem() {} } });
    window.RadioHome.login({ isLoggedIn: true, historyKey: 'test', defaultHomeLayout: 'radio' });
    const stations = AppState.stations = [
        { id: '1', name: 'Bravo', addedTime: 1700000000000, lastUpdated: 1800000000000 },
        { id: '2', name: 'Charlie', addedTime: 1750000000000 },
        { id: '3', name: 'Alpha', addedTime: 1700000000000 },
        { id: '4', name: 'Air', lastUpdated: 1900000000000 },
        { id: '5', name: 'Shuffle', isShuffle: true }
    ];
    const original = structuredClone(stations);
    const cards = () => [...find('#library-cards').children].map(el => el.dataset.id ?? 'shuffle');
    const sort = '#library-station-sort';
    renderLibraryPage();
    assert.deepEqual(cards(), ['shuffle', '4', '3', '1', '2']);
    change(sort, 'recent');
    assert.deepEqual(cards(), ['shuffle', '2', '3', '1', '4']);
    assert.match(find('[data-id="2"] .card-subtitle').textContent, /2025/);
    find('[data-id="4"] .radio-pin').click();
    assert.deepEqual(cards(), ['shuffle', '2', '3', '1', '4']);
    change(sort, 'oldest');
    assert.deepEqual(cards(), ['shuffle', '3', '1', '2', '4']);
    filter('r');
    assert.deepEqual(cards(), ['1', '2', '4']);
    renderPage('search');
    renderPage('library');
    assert.equal(find(sort).value, 'oldest');
    assert.deepEqual(cards(), ['1', '2', '4']);
    find('[data-id="1"] .radio-pin').click();
    find('#library-tab-stations').click();
    assert.equal(find(sort).value, 'name');
    assert.deepEqual(cards(), ['shuffle', '1', '4', '3', '2']);
    assert.deepEqual(AppState.stations, original);
    find('#library-tab-liked').click();
    assert.ok(find(sort).hidden);
});

test('a slow shuffle start allows a different mix while ignoring duplicate clicks', async t => {
    const { content, starts, find, change } = setup(t);
    find('#library-tab-mixes').click();
    await tick();
    const play = content.playShuffle;
    const first = Promise.withResolvers();
    content.playShuffle = async () => {
        const result = await play();
        return starts.length === 1 ? first.promise : result;
    };
    find('.lv-hero .lv-primary').click();
    await tick();
    find('.lv-hero .lv-primary').click();
    await tick();
    assert.deepEqual(starts, ['Morning']);
    change('.lv-toolbar select', 'Evening');
    find('.lv-hero .lv-primary').click();
    await tick();
    first.resolve({ error: 'Previous selection' });
    await tick();
    assert.deepEqual(starts, ['Morning', 'Evening']);
    assert.equal(find('.lv-hero h2').textContent, 'Evening');
    assert.equal(find('.error-toast'), null);
});

test('editing, renaming and creating a mix keep Play on the saved selection through sync', async t => {
    const { find, change, filter, starts, publish } = setup(t);
    find('#library-tab-mixes').click();
    await tick();
    async function save(name, create = false) {
        find(create ? '[aria-label="New mix"]' : '[aria-label="Edit mix"]').click();
        await tick();
        if (create) find('#mix-all').click();
        else find('#mix-unrated').click();
        change('.mix-presets input', name, 'input');
        assert.equal(find('#mix-save').disabled, false);
        find('#mix-save').click();
        await tick();
        publish({ liked: [] });
        assert.equal(find('.lv-hero h2').textContent, name);
        if (find('.lv-toolbar select')) assert.equal(find('.lv-toolbar select').value, name);
        find('.lv-hero .lv-primary').click();
        await tick();
        assert.equal(starts.at(-1), name);
    }
    assert.equal(find('.lv-hero h2').textContent, 'Morning');
    await save('Morning');
    change('.lv-toolbar select', 'Evening');
    filter('Radio 2');
    await save('Night');
    assert.equal(find('#library-filter').value, 'Radio 2');
    filter('Morning');
    await save('Day');
    assert.equal(find('#library-filter').value, '');
    change('.lv-toolbar select', 'Night');
    await save('Late night');
    await save('After dark');
    await save('All day', true);
});

test('Browse artist returns to the filtered Library selection and leaves Search alone', async t => {
    const { AppState, find, filter, publish, content, renderPage, renderLibraryPage } = setup(t);
    AppState.premium = true;
    const artists = [{ id: 'AR:1', name: 'First Artist' }, { id: 'AR:2', name: 'Second Artist' }];
    const album = { id: 'AL:1', name: 'A release', artist: 'Second Artist' };
    const plays = [];
    content.playItem = async item => { plays.push({ ...item }); };
    content.artist = async () => ({ onDemand: true, albums: [{ ...album, type: 'album' }] });
    publish({ artists, albums: [album] });
    find('#library-tab-artists').click();
    filter('artist');
    find('.lv-member[data-id="AR:2"]').click();
    find('#main-scroll').scrollTop = 125;
    find('.lv-artists').scrollTop = 35;
    find('.lv-banner button').click();
    await tick();
    assert.equal(find('.catalog-artist-heading h2').textContent, 'Second Artist');
    assert.match(find('#catalog-back').textContent, /Artists/);
    assert.equal(find('.search-section h2').textContent, 'Albums & singles');
    assert.equal(AppState.currentPage, 'library');
    assert.equal(find('#main-scroll').scrollTop, 0);
    find('#search-albums .card').click();
    assert.deepEqual(plays, [{ id: 'AL:1', type: 'album' }]);
    // Simulate a library refresh and a fresh station list while browsing.
    publish({ artists, albums: [album], songs: [{ id: 'TR:2', name: 'Added', artist: 'Second Artist' }] });
    renderLibraryPage();
    find('#catalog-back').click();
    assert.equal(find('#catalog-back'), null);
    assert.equal(find('#library-tab-artists').getAttribute('aria-selected'), 'true');
    assert.equal(find('#library-filter').value, 'artist');
    assert.equal(find('.lv-banner h2').textContent, 'Second Artist');
    assert.match(find('.lv-artist-detail').textContent, /Added/);
    assert.equal(find('#main-scroll').scrollTop, 125);
    assert.equal(find('.lv-artists').scrollTop, 35);
    find('.lv-release').click();
    assert.deepEqual(plays, Array(2).fill({ id: 'AL:1', type: 'album' }));
    find('.lv-banner button').click();
    renderPage('library');
    await tick();
    assert.equal(find('#catalog-back'), null);
    assert.equal(find('.lv-banner h2').textContent, 'Second Artist');
    AppState.searchResults = { onDemand: true, artists: [artists[0]] };
    renderPage('search');
    find('#search-artists .card').click();
    await tick();
    assert.match(find('#catalog-back').textContent, /Search results/);
    find('#catalog-back').click();
    assert.equal(AppState.currentPage, 'search');
    assert.match(find('#search-artists').textContent, /First Artist/);
});

test('Back during a slow artist lookup ignores its late response and preserves the Library on error', async t => {
    const { AppState, find, publish, content } = setup(t);
    AppState.premium = true;
    publish({ artists: [{ id: 'AR:1', name: 'Saved artist' }] });
    find('#library-tab-artists').click();
    const slow = Promise.withResolvers();
    content.artist = () => slow.promise;
    find('.lv-banner button').click();
    find('#catalog-back').click();
    slow.resolve({ onDemand: true, albums: [{ id: 'AL:1', name: 'Stale' }] });
    await tick();
    assert.equal(find('#catalog-back'), null);
    assert.equal(find('.lv-banner h2')?.textContent, 'Saved artist');
    content.artist = async () => ({ error: 'Offline' });
    find('.lv-banner button').click();
    await tick();
    assert.match(find('#page-content').textContent, /Offline/);
    find('#catalog-back').click();
    assert.equal(find('.lv-banner h2').textContent, 'Saved artist');
});

test('Now Playing Back restores the selected Library row, filter and scroll while receiving new data', async t => {
    const { AppState, find, filter, publish, renderPage } = setup(t);
    AppState.premium = true;
    const artists = [{ id: 'AR:1', name: 'First Artist' }, { id: 'AR:2', name: 'Second Artist' }];
    publish({ artists });
    find('#library-tab-artists').click();
    filter('artist');
    find('.lv-member[data-id="AR:2"]').click();
    find('#main-scroll').scrollTop = 115;
    find('.lv-artists').scrollTop = 240;
    renderPage('nowplaying');
    renderPage('nowplaying');
    publish({ artists, albums: [{ id: 'AL:2', name: 'New arrival', artist: 'Second Artist' }] });
    find('#np-back-btn').click();
    assert.equal(AppState.currentPage, 'library');
    assert.equal(find('#library-filter').value, 'artist');
    assert.equal(find('.lv-banner h2').textContent, 'Second Artist');
    assert.match(find('.lv-artist-detail').textContent, /New arrival/);
    assert.equal(find('#main-scroll').scrollTop, 115);
    assert.equal(find('.lv-artists').scrollTop, 240);
    find('#library-tab-liked').click();
    publish({ disliked: [{ id: 'TR:1', name: 'Song', stationIds: ['1'] }] });
    find('[data-choice="disliked"]').click();
    renderPage('nowplaying');
    find('#np-back-btn').click();
    assert.equal(find('[data-choice="disliked"]').getAttribute('aria-pressed'), 'true');
    assert.equal(find('.lv-row[data-id="TR:1"] .lv-station').textContent, 'Radio 1');
});

test('Now Playing returns to a pending Library artist detail before returning to its picker', async t => {
    const { AppState, find, publish, content, renderPage } = setup(t);
    AppState.premium = true;
    publish({ artists: [{ id: 'AR:1', name: 'Saved artist' }] });
    find('#library-tab-artists').click();
    const request = Promise.withResolvers();
    content.artist = () => request.promise;
    find('.lv-banner button').click();
    renderPage('nowplaying');
    request.resolve({ onDemand: true, albums: [{ id: 'AL:1', name: 'Release' }] });
    await tick();
    find('#np-back-btn').click();
    assert.equal(AppState.currentPage, 'library');
    assert.match(find('#search-albums').textContent, /Release/);
    find('#catalog-back').click();
    assert.equal(find('.lv-banner h2').textContent, 'Saved artist');
});

test('returning from other pages restores the selected Library tab and filter with fresh ratings', t => {
    const { find, filter, publish, renderPage } = setup(t);
    const entry = { id: 'TR:1', name: 'Blue', stationIds: ['1'] };
    publish({ disliked: [entry] });
    find('#library-tab-liked').click();
    find('[data-choice="disliked"]').click();
    filter('blue');
    find('#main-scroll').scrollTop = 147;
    renderPage('search');
    publish({ disliked: [entry, { ...entry, id: 'TR:2', name: 'Blue sky' }] });
    renderPage('library');
    assert.equal(find('#library-tab-liked').getAttribute('aria-selected'), 'true');
    assert.equal(find('[data-choice="disliked"]').getAttribute('aria-pressed'), 'true');
    assert.equal(find('#library-filter').value, 'blue');
    assert.match(find('.lv-feedback').textContent, /Blue sky/);
    assert.equal(find('#main-scroll').scrollTop, 147);
    renderPage('nowplaying');
    renderPage('search');
    renderPage('library');
    assert.equal(find('[data-choice="disliked"]').getAttribute('aria-pressed'), 'true');
    // Home's dedicated All stations link intentionally requests a fresh list.
    renderPage('search');
    renderPage('library', { page: 'library', top: 0 });
    assert.equal(find('#library-tab-stations').getAttribute('aria-selected'), 'true');
    assert.equal(find('#library-filter').value, '');
});

test('sidebar navigation preserves the artist catalog and its Back destination until sign-out', async t => {
    const { AppState, find, filter, publish, content, renderPage } = setup(t);
    AppState.premium = true;
    publish({ artists: [{ id: 'AR:1', name: 'First Artist' }, { id: 'AR:2', name: 'Second Artist' }] });
    find('#library-tab-artists').click();
    filter('artist');
    find('.lv-member[data-id="AR:2"]').click();
    content.artist = async () => ({ onDemand: true, albums: [{ id: 'AL:1', name: 'Record' }] });
    find('.lv-banner button').click();
    find('#main-scroll').scrollTop = 42;
    renderPage('search');
    await tick();
    renderPage('library');
    assert.equal(find('.catalog-artist-heading h2').textContent, 'Second Artist');
    assert.equal(find('#main-scroll').scrollTop, 42);
    assert.match(find('#search-albums').textContent, /Record/);
    find('#catalog-back').click();
    assert.equal(find('.lv-banner h2').textContent, 'Second Artist');
    const adapter = find('#page-content').ownerDocument.defaultView.DesktopLibrary;
    renderPage('search');
    adapter.login({ isLoggedIn: false });
    adapter.login({ isLoggedIn: true, historySession: 4 });
    renderPage('library');
    assert.equal(find('#library-tab-stations').getAttribute('aria-selected'), 'true');
    assert.equal(find('#library-filter').value, '');
    assert.doesNotMatch(find('#page-content').textContent, /Second Artist/);
});

test('collecting from Search never plays the album or starts radio, including a pending button icon', async t => {
    const { window, AppState, find, publish, content, renderPage } = setup(t);
    const edits = [], plays = [];
    const pending = Promise.withResolvers();
    window.api.library = { setCollected: async (session, change) => {
        edits.push([session, change.id, change.collected]);
        return pending.promise;
    } };
    content.playItem = async item => { plays.push(item.type); };
    AppState.premium = true;
    const song = { type: 'song', id: 'TR:7', title: 'River', artist: 'A' };
    const album = { type: 'album', id: 'AL:7', name: 'River', artist: 'B' };
    AppState.searchResults = { onDemand: true, songs: [song], albums: [album] };
    renderPage('search');
    const songButton = find('#search-songs .lv-collect');
    const albumButton = find('#search-albums .lv-collect');
    assert.equal(songButton.disabled, true);
    publish({ songs: [], albums: [] });
    songButton.click();
    await tick();
    assert.equal(songButton.disabled, true);
    songButton.querySelector('svg').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    assert.deepEqual(edits, [[3, 'TR:7', true]]);
    assert.deepEqual(plays, []);
    publish({ songs: [{ ...song, name: song.title }], albums: [] });
    pending.resolve({ success: true });
    await tick();
    assert.equal(songButton.getAttribute('aria-pressed'), 'true');
    assert.equal(albumButton.getAttribute('aria-pressed'), 'false');
    albumButton.click();
    await tick();
    assert.deepEqual(edits, [[3, 'TR:7', true], [3, 'AL:7', true]]);
    assert.deepEqual(plays, []);
    find('#search-songs .catalog-radio').click();
    find('#search-songs .track-row').click();
    assert.deepEqual(plays, ['song-radio', 'catalog-track']);
});

test('a sync adding an earlier artist preserves the initial Browse artist return destination', async t => {
    const { AppState, content, find, publish } = setup(t);
    AppState.premium = true;
    const artist = { id: 'AR:5', name: 'First' };
    content.artist = async () => ({ onDemand: true, songs: [] });
    publish({ artists: [artist] });
    find('#library-tab-artists').click();
    find('.lv-banner button').click();
    await tick();
    publish({ artists: [{ id: 'AR:4', name: 'Alpha' }, { ...artist, name: 'First updated' }] });
    find('#catalog-back').click();
    assert.equal(find('.lv-banner h2').textContent, 'First updated');
    assert.equal(find('.lv-member[aria-pressed=true]').dataset.id, 'AR:5');
});

test('Library offers shuffle for a playable album only with album playback support', async t => {
    const { AppState, find, publish, content, renderLibraryPage } = setup(t);
    const plays = [];
    AppState.premium = true;
    publish({ albums: [{ id: 'AL:8', trackCount: 6, partial: true }, { id: 'AL:9', trackCount: 1 }] });
    find('#library-tab-albums').click();
    const shuffle = () => find('[aria-label="Shuffle album"]');
    assert.equal(shuffle(), null);
    content.playAlbum = async selection => { plays.push({ ...selection }); return { success: true }; };
    find('#page-content').replaceChildren();
    renderLibraryPage();
    find('#library-tab-albums').click();
    shuffle().click();
    await tick();
    assert.deepEqual(plays, [{ albumId: 'AL:8', startIndex: 0, shuffle: true }]);
    find('.lv-albums [data-id="AL:9"]').click();
    assert.equal(shuffle(), null);
});

test('album browsing keeps the right tracks and both scroll positions until the album changes', t => {
    const { window, AppState, find, publish, content, renderPage } = setup(t);
    AppState.premium = true;
    const plays = [];
    content.playItem = async item => { plays.push(item.id); return { success: true }; };
    const albums = [1, 2, 3].map(i => ({ id: 'AL:' + i, name: 'Twin', artist: 'Artist ' + i }));
    const songs = albums.map((album, i) => ({ id: 'TR:' + i, name: 'Track ' + i, albumId: album.id }));
    publish({ albums, songs });
    find('#library-tab-albums').click();
    const active = () => find('.lv-albums [aria-pressed=true]');
    const offsets = () => [find('.lv-albums').scrollTop, find('.lv-album-detail').scrollTop];
    assert.equal(find('.lv-panel select'), null);
    find('.lv-albums [data-id="AL:2"]').click();
    assert.equal(find('.lv-play strong').textContent, 'Track 1');
    find('.lv-album-detail').scrollTop = 120;
    active().dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    assert.equal(window.document.activeElement, active());
    assert.equal(active().dataset.id, 'AL:3');
    assert.equal(find('.lv-album-artist').textContent, 'Artist 3');
    assert.equal(find('.lv-play strong').textContent, 'Track 2');
    assert.equal(find('.lv-album-detail').scrollTop, 0);
    find('.lv-albums').scrollTop = 88;
    find('.lv-album-detail').scrollTop = 180;
    publish({ albums: [...albums], songs });
    assert.deepEqual(offsets(), [88, 180]);
    renderPage('search');
    publish({ albums, songs });
    renderPage('library');
    assert.deepEqual(offsets(), [88, 180]);
    assert.deepEqual(plays, []);
    find('.lv-hero .lv-primary').click();
    assert.deepEqual(plays, ['AL:3']);
    renderPage('search');
    publish({ albums: albums.slice(0, 2), songs });
    renderPage('library');
    assert.equal(active().dataset.id, 'AL:1');
    assert.deepEqual(offsets(), [0, 0]);
});

test('sync keeps the displayed album and bookmark focus without overriding a deliberate filter', t => {
    const { window, AppState, find, publish, filter } = setup(t);
    AppState.premium = true;
    window.api.library = { setCollected: () => assert.fail('sync must never edit the collection') };
    const album = { id: 'AL:9', name: 'Original' };
    const fresh = { id: 'AL:8', name: 'New' };
    publish({ albums: [album] });
    find('#library-tab-albums').click();
    find('.lv-hero .lv-collect').focus();
    publish({ albums: [fresh, album] });
    assert.equal(find('.lv-albums [aria-pressed=true]').dataset.id, album.id);
    assert.equal(window.document.activeElement.dataset.collectionId, album.id);
    find('.lv-albums [data-id="AL:9"]').click();
    filter('New');
    assert.equal(find('.lv-hero h2').textContent, 'New');
    publish({ albums: [fresh, album] });
    filter('');
    assert.equal(find('.lv-hero h2').textContent, 'Original');
});

test('sync removing the selected album cannot move keyboard focus to a different removal button', t => {
    const { window, AppState, find, publish } = setup(t);
    AppState.premium = true;
    window.api.library = { setCollected: () => assert.fail('sync must never edit the collection') };
    const keep = { id: 'AL:8', name: 'Twin' };
    publish({ albums: [keep, { id: 'AL:9', name: 'Twin' }] });
    find('#library-tab-albums').click();
    find('.lv-albums [data-id="AL:9"]').click();
    find('.lv-hero .lv-collect').focus();
    publish({ albums: [keep] });
    assert.equal(find('.lv-hero .lv-collect').dataset.collectionId, 'AL:8');
    assert.notEqual(window.document.activeElement, find('.lv-hero .lv-collect'));
});

test('Browse artist restores an updated album bookmark and removes the exact release without playing it', async t => {
    const { window, AppState, content, find, publish, renderPage } = setup(t);
    const edits = [], plays = [];
    const artists = [{ id: 'AR:3', name: 'Third' }];
    const album = { type: 'album', id: 'AL:2', name: 'Signal', artist: 'Third' };
    const other = { ...album, id: 'AL:3' };
    content.artist = async () => ({ onDemand: true, albums: [album, other] });
    content.playItem = async item => { plays.push(item); };
    window.api.library = { setCollected: async (session, change) => {
        edits.push([session, change.id, change.collected]);
        return { success: true };
    } };
    AppState.premium = true;
    publish({ artists, albums: [other] });
    find('#library-tab-artists').click();
    find('.lv-banner button').click();
    await tick();
    const button = () => find('#search-albums [data-collection-id="AL:2"]');
    assert.equal(button().getAttribute('aria-pressed'), 'false');
    renderPage('nowplaying');
    publish({ artists, albums: [album, other] });
    find('#np-back-btn').click();
    assert.equal(button().getAttribute('aria-pressed'), 'true');
    button().click();
    assert.equal(edits.length, 0);
    find('.lv-collection-dialog .stream-dialog-primary').click();
    await tick();
    publish({ artists, albums: [other] });
    assert.deepEqual(edits, [[3, 'AL:2', false]]);
    assert.deepEqual(plays, []);
    assert.equal(button().getAttribute('aria-pressed'), 'false');
    assert.equal(find('#search-albums [data-collection-id="AL:3"]').getAttribute('aria-pressed'), 'true');
});

test('Library shows the live queue and current track when browsing an album and returning from Search', async t => {
    const { window, AppState, find, publish, updatePlayerUI, content, renderPage } = setup(t);
    AppState.premium = true;
    const songs = [23, 24].map(n => ({ id: 'TR:' + n, name: 'Title ' + n, artist: 'Artist', albumId: 'AL:2' }));
    const albums = [{ id: 'AL:2', name: 'Two', trackIds: songs.map(song => song.id) }];
    const calls = [];
    content.queue = async (action, item) => { calls.push([action, item.id, item.title]); return true; };
    const button = n => find('.lv-row[data-id="TR:' + n + '"] .lv-queue');
    const checked = n => button(n).getAttribute('aria-pressed') === 'true';
    const current = () => find('.lv-row.is-current')?.dataset.id;
    const player = n => updatePlayerUI({ trackToken: 'token' + n, catalogId: 'TR:' + n, trackEnded: false });
    player(23);
    publish({ songs, albums });
    find('#library-tab-albums').click();
    assert.equal(current(), 'TR:23');
    button(23).click();
    button(24).click();
    assert.equal(checked(23), false, 'wait for the real queue');
    updatePlayerUI({ queue: songs });
    assert.ok(checked(23) && checked(24));
    assert.equal(button(23).title, 'Remove from queue');
    assert.equal(current(), 'TR:23');
    button(23).click();
    updatePlayerUI({ queue: [songs[1]] });
    assert.ok(!checked(23) && checked(24));
    assert.deepEqual(calls, [['add', 'TR:23', 'Title 23'], ['add', 'TR:24', 'Title 24'], ['remove', 'TR:23', 'Title 23']]);
    publish({ songs, albums });
    assert.ok(checked(24));
    const same = button(24);
    renderPage('search');
    updatePlayerUI({ queue: [] });
    player(24);
    renderPage('library');
    assert.equal(button(24), same);
    assert.equal(checked(24), false);
    assert.equal(current(), 'TR:24');
    updatePlayerUI({ isPlaying: false });
    assert.equal(current(), 'TR:24');
    updatePlayerUI({ trackEnded: true });
    assert.equal(current(), undefined);
    player(23);
    updatePlayerUI({ trackToken: 'unknown' });
    assert.equal(current(), undefined);
    await tick();
    assert.equal(window.document.querySelectorAll('.lv-queue[aria-pressed=true]').length, 0);
});

test('Now Playing keeps the current collection control through partial updates and drops stale IDs at song changes', t => {
    const { window, AppState, find, publish, updatePlayerUI, renderPage } = setup(t);
    window.api.library = { setCollected: async () => ({ success: true }) };
    AppState.premium = true;
    publish({ songs: [{ id: 'TR:2', name: 'Two' }] });
    updatePlayerUI({ trackToken: 'a', catalogId: 'TR:1', track: 'One' });
    renderPage('nowplaying');
    const button = () => find('.np-feedback-row .lv-collect');
    const first = button();
    assert.equal(first.dataset.collectionId, 'TR:1');
    assert.equal(first.getAttribute('aria-pressed'), 'false');
    first.focus();
    updatePlayerUI({ feedback: 'thumbUp' });
    assert.equal(window.document.activeElement, first);
    updatePlayerUI({ trackToken: 'b', catalogId: 'TR:2', track: 'Two', onDemand: true });
    assert.equal(button().dataset.collectionId, 'TR:2');
    assert.equal(button().getAttribute('aria-pressed'), 'true');
    updatePlayerUI({ trackToken: 'c', track: 'No recording ID' });
    assert.equal(button(), null);
    AppState.premium = false;
    updatePlayerUI({ trackToken: 'd', catalogId: 'TR:3', track: 'Three', onDemand: false });
    assert.equal(button(), null);
});

test('collection edits stay independent from ratings and playback through in-flight sync and navigation', async t => {
    const { window, AppState, find, filter, publish, renderPage } = setup(t);
    AppState.premium = true;
    const edits = [], pending = Promise.withResolvers();
    window.api.library = {
        setCollected: (session, change) => {
            edits.push([session, change.id, change.collected]);
            return pending.promise;
        },
        removeRating: () => assert.fail('A collection edit must not touch a rating')
    };
    const song = { id: 'TR:15', name: 'Clouds', artist: 'Another', stationIds: ['1'] };
    const snapshot = { liked: [song], disliked: [{ ...song, stationIds: ['2'] }], songs: [] };
    publish(snapshot);
    find('#library-tab-liked').click();
    find('[data-choice="disliked"]').click();
    filter('Clouds');
    find('#main-scroll').scrollTop = 132;
    const button = () => find('.lv-feedback .lv-collect');
    assert.equal(button().getAttribute('aria-label'), 'Collect song');
    button().click();
    publish(snapshot);
    assert.equal(button().disabled, true);
    assert.equal(button().getAttribute('aria-pressed'), 'false');
    const confirm = (session, id, collected) => window.DesktopLibrary.receive({
        session, status: { running: true }, confirmedSong: { id, collected }
    });
    confirm(4, song.id, true);
    confirm(3, 'TR:99', true);
    confirm(3, song.id, false);
    assert.equal(button().getAttribute('aria-pressed'), 'false');
    confirm(3, song.id, true);
    assert.equal(button().getAttribute('aria-pressed'), 'true');
    publish({ ...snapshot });
    assert.equal(button().getAttribute('aria-pressed'), 'true');
    assert.equal(button().disabled, true);
    button().click();
    assert.equal(find('.lv-remove').disabled, false);
    assert.equal(find('.lv-queue').disabled, false);
    assert.deepEqual(edits, [[3, 'TR:15', true]]);
    renderPage('search');
    publish({ ...snapshot, songs: [song] });
    pending.resolve({ success: true });
    await tick();
    renderPage('library');
    assert.equal(button().disabled, false);
    assert.equal(button().getAttribute('aria-pressed'), 'true');
    assert.equal(find('[data-choice="disliked"]').getAttribute('aria-pressed'), 'true');
    assert.equal(find('#library-filter').value, 'Clouds');
    assert.equal(find('#main-scroll').scrollTop, 132);
    find('[data-choice="liked"]').click();
    assert.equal(button().getAttribute('aria-label'), 'Remove song from collection');
    find('#library-tab-songs').click();
    find('.lv-collect').click();
    assert.match(find('dialog').textContent, /Clouds.*Another.*station ratings/);
    find('dialog .stream-dialog-secondary').click();
    assert.equal(edits.length, 1);
    find('.lv-collect').click();
    publish({ ...snapshot, songs: [song] });
    find('dialog .stream-dialog-primary').click();
    assert.deepEqual(edits, [[3, 'TR:15', true], [3, 'TR:15', false]]);
    await tick();
    assert.ok(find('.lv-play'), 'an IPC response alone never removes the saved row');
    publish(snapshot);
    assert.equal(find('.lv-play'), null);
    find('#library-tab-liked').click();
    assert.equal(button().getAttribute('aria-pressed'), 'false');
    assert.equal(find('.lv-station').textContent, 'Radio 1');
    assert.equal(find('[data-choice="disliked"]').textContent, 'Disliked 1');
});

test('partial album actions target the selected release and require confirmation before removing songs', async t => {
    const { window, AppState, find, publish } = setup(t);
    const edits = [];
    AppState.premium = true;
    window.api.library = { setCollected: async (session, change) => {
        edits.push([session, change.id, change.collected]);
        return { success: true };
    } };
    const artists = [{ id: 'AR:2', name: 'Twin' }];
    const partial = { id: 'AL:2', name: '<img src=x>', artist: 'Twin', partial: true };
    const albums = [{ ...partial, id: 'AL:1', partial: false }, partial];
    publish({ albums, artists });
    find('#library-tab-albums').click();
    find('.lv-albums [data-id="AL:2"]').click();
    assert.equal(find('.lv-hero .lv-collect').getAttribute('aria-pressed'), 'mixed');
    find('.lv-hero .lv-collect').click();
    assert.equal(find('dialog img'), null);
    assert.equal(find('dialog strong').textContent, '<img src=x> · Twin');
    assert.equal(find('dialog .stream-dialog-primary').textContent, 'Collect full album');
    assert.equal(edits.length, 0);
    find('dialog .stream-dialog-primary').click();
    await tick();
    assert.deepEqual(edits, [[3, 'AL:2', true]]);
    find('#library-tab-artists').click();
    find('[data-collection-id="AL:2"]').click();
    assert.equal(find('dialog button:nth-child(2)').textContent, 'Remove collected songs');
    find('dialog button:nth-child(2)').click();
    await tick();
    assert.deepEqual(edits.at(-1), [3, 'AL:2', false]);
    publish({ artists, albums: albums.slice(0, 1) });
    find('[data-collection-id="AL:1"]').click();
    assert.match(find('dialog').textContent, /Collected songs on this album may also be removed/);
    find('dialog .stream-dialog-primary').click();
    await tick();
    assert.deepEqual(edits.at(-1), [3, 'AL:1', false]);
    assert.equal(find('.lv-banner h2').textContent, 'Twin');
});

test('stale confirmations, failures, unavailable data and account changes do not alter saved music', async t => {
    const { window, AppState, find, publish } = setup(t);
    const edits = [], pending = Promise.withResolvers();
    AppState.premium = true;
    const song = { id: 'TR:10', name: 'Morning', stationIds: ['1'] };
    const adapter = window.DesktopLibrary;
    window.api.library = { setCollected: async (session, change) => {
        edits.push([session, change.id, change.collected]);
        if (edits.length === 1) throw new Error('internal service detail');
        return pending.promise;
    } };
    for (const id of ['AR:1', 'PL:1', 'TR:bad', 'TR:2:3', 'AL:-1', '', null]) {
        assert.equal(adapter.collectionButton({ id }), null);
    }
    publish({ liked: [song], songs: [song] });
    find('#library-tab-liked').click();
    find('.lv-collect').click();
    publish({ liked: [song] });
    find('dialog .stream-dialog-primary').click();
    assert.equal(edits.length, 0);
    assert.match(find('.error-toast').textContent, /changed/);
    find('.error-toast').remove();
    adapter.receive({ session: 3, status: { unavailable: true } });
    assert.equal(find('.lv-collect').disabled, true);
    publish({ liked: [song] });
    find('.lv-collect').click();
    await tick();
    assert.doesNotMatch(find('.error-toast').textContent, /internal service detail/);
    assert.equal(find('.lv-collect').getAttribute('aria-pressed'), 'false');
    assert.equal(find('.lv-collect').disabled, false);
    find('.lv-collect').click();
    adapter.login({ isLoggedIn: false });
    adapter.login({ isLoggedIn: true, historySession: 4 });
    pending.resolve({ success: true });
    await tick();
    assert.equal(find('.mix-mode-toast'), null);
    const entry = adapter.collectionButton(song);
    window.document.body.append(entry);
    adapter.receive({ session: 3, status: {}, library: { songs: [song] } });
    assert.equal(entry.disabled, true);
    adapter.receive({ session: 4, status: {}, library: { songs: [song] } });
    entry.click();
    const submit = find('dialog .stream-dialog-primary');
    adapter.login({ isLoggedIn: false });
    submit.click();
    assert.equal(find('dialog'), null);
    assert.equal(edits.length, 2);
    AppState.premium = false;
    adapter.login({ isLoggedIn: true, historySession: 5 });
    assert.equal(adapter.collectionButton(song), null);
});

function playlistBrowser(t) {
    const s = setup(t);
    const { AppState, publish, content, find, window } = s;
    AppState.premium = true;
    const item = { id: 'PL:41:7', name: 'Late <night>', trackCount: 3 };
    const detail = { ...item, revision: 'pass1', tracks: [
        { id: 'TR:6', title: 'First', artist: 'Test & Co', playable: true, duration: 70 },
        { id: null, title: 'Unavailable clip', playable: false },
        { id: 'TR:6', title: 'First', artist: 'Test & Co', playable: true, duration: 70 }
    ] };
    const plays = [];
    content.playlist = async id => id === item.id ? detail : { error: 'Unavailable' };
    content.playPlaylist = async selection => { plays.push({ ...selection }); return { success: true }; };
    window.api.library = { setCollected: async () => ({ success: true }) };
    publish({ playlists: [item] });
    find('#library-tab-playlists').click();
    return { ...s, item, detail, plays, open: () => find('.lv-playlist').click() };
}

test('Premium playlists browse without playing and share the track browser, queue and bookmarks', async t => {
    const { window, content, plays, publish, item, find, updatePlayerUI, open } = playlistBrowser(t);
    const requests = [];
    content.queue = async (action, input) => { requests.push([action, input.id]); return true; };
    window.api.library.setCollected = async (session, input) => {
        requests.push(['collect', session, input.id, input.collected]);
        return { success: true };
    };
    open();
    assert.equal(find('#album-play').disabled, true);
    assert.ok(find('.loading-spinner'));
    await tick();
    assert.equal(find('#catalog-album h1').textContent, item.name);
    assert.match(find('#album-back').textContent, /Back to playlists/);
    assert.equal(find('#album-play').textContent.trim(), 'Play playlist');
    assert.equal(find('#album-repeat').getAttribute('aria-label'), 'Repeat playlist');
    assert.equal(find('.radio-actions .lv-collect'), null);
    const rows = find('#album-tracks').children;
    assert.equal(rows.length, 3);
    assert.match(rows[0].textContent, /First · Test & Co/);
    assert.match(rows[1].textContent, /Unavailable clip/);
    assert.ok(rows[1].querySelector('.album-track').disabled);
    assert.equal(rows[1].querySelector('.queue-add, .lv-collect'), null);
    rows[0].querySelector('.queue-add').click();
    updatePlayerUI({ queue: [{ id: 'TR:6' }] });
    assert.equal(rows[2].querySelector('.queue-add').getAttribute('aria-pressed'), 'true');
    rows[2].querySelector('.lv-collect').click();
    await tick();
    publish({ playlists: [item], songs: [{ id: 'TR:6' }] });
    assert.equal(rows[0].querySelector('.lv-collect').getAttribute('aria-pressed'), 'true');
    assert.deepEqual(requests, [['add', 'TR:6'], ['collect', 3, 'TR:6', true]]);
    assert.deepEqual(plays, []);
    find('#album-play').click();
    find('#album-shuffle').click();
    rows[2].querySelector('.album-track').click();
    assert.deepEqual(plays, [
        { playlistId: item.id, revision: 'pass1', startIndex: 0, shuffle: false },
        { playlistId: item.id, revision: 'pass1', startIndex: 0, shuffle: true },
        { playlistId: item.id, revision: 'pass1', startIndex: 2, shuffle: false, trackId: 'TR:6' }
    ]);
});

test('playlist repeat and highlights follow the original slot, revision and queue interruption', async t => {
    const { content, item, find, updatePlayerUI, plays, open } = playlistBrowser(t);
    const toggles = [];
    content.repeatAlbum = async (id, enabled) => { toggles.push([id, enabled]); updatePlayerUI({ albumRepeat: enabled }); return true; };
    open();
    await tick();
    const repeat = find('#album-repeat');
    repeat.click();
    find('#album-shuffle').click();
    await tick();
    assert.equal(plays[0].repeat, true);
    assert.equal(repeat.title, 'Turn off playlist repeat');
    updatePlayerUI({ albumPlayback: true, albumIndex: 2, albumShuffle: true, albumId: item.id,
        playlistRevision: 'pass1', repeatAlbumId: item.id, albumRepeat: true });
    assert.equal(find('.album-row.is-current').dataset.index, '2');
    assert.equal(find('.album-track[aria-current=true]').closest('li').dataset.index, '2');
    assert.ok(find('#album-shuffle.is-current'));
    updatePlayerUI({ albumPlayback: false, albumIndex: null, albumId: null });
    assert.equal(find('.album-row.is-current'), null);
    repeat.click();
    await tick();
    assert.deepEqual(toggles, [[item.id, false]]);
    assert.equal(repeat.getAttribute('aria-pressed'), 'false');
    updatePlayerUI({ albumPlayback: true, albumIndex: 0, albumId: item.id });
    assert.equal(find('.album-row.is-current').dataset.index, '0');
    updatePlayerUI({ playlistRevision: 'edited', albumRepeat: true });
    assert.equal(find('.album-row.is-current'), null);
    assert.equal(repeat.getAttribute('aria-pressed'), 'false');
    repeat.click();
    assert.equal(toggles.length, 1, 'an edited list cannot change an older session');
    assert.equal(plays.length, 1);
});

test('playlist navigation keeps the list and filter through sync, pending loads and the player', async t => {
    const { AppState, content, window, publish, detail, item, find, filter, renderPage, open } = playlistBrowser(t);
    const pending = Promise.withResolvers();
    content.playlist = () => pending.promise;
    find('[aria-label="List view"]').click();
    filter('late');
    find('#main-scroll').scrollTop = 94;
    open();
    renderPage('nowplaying');
    pending.resolve(detail);
    await tick();
    assert.equal(find('#catalog-album'), null);
    find('#np-back-btn').click();
    assert.equal(AppState.currentPage, 'library');
    assert.equal(find('#album-tracks').children.length, 3);
    find('#album-tracks').scrollTop = 84;
    renderPage('search');
    publish({ playlists: [{ id: 'PL:3', name: 'Late' }, item] });
    renderPage('library');
    assert.equal(find('#album-tracks').scrollTop, 84);
    window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assert.equal(find('#catalog-album'), null);
    assert.equal(find('#library-filter').value, 'late');
    assert.equal(find('#main-scroll').scrollTop, 94);
    assert.equal(find('.lv-list .lv-playlist:focus').dataset.id, item.id);
    find('.lv-playlist:focus').click();
    await tick();
    publish({ playlists: [] });
    find('#album-back').click();
    assert.equal(find('#library-tab-playlists:focus').getAttribute('aria-selected'), 'true');
});

test('playlist lookup drops stale replies and offers retry on errors, including missing rights', async t => {
    const { window, find, content, detail, open } = playlistBrowser(t);
    const pending = Promise.withResolvers();
    content.playlist = () => pending.promise;
    const cancelled = [];
    content.cancelPlaylist = id => cancelled.push(id);
    open();
    find('#album-back').click();
    assert.deepEqual(cancelled, [detail.id]);
    content.playlist = async () => ({ error: 'Offline <retry>' });
    open();
    pending.resolve(detail);
    await tick();
    assert.match(find('.empty-state').textContent, /Offline <retry>/);
    assert.equal(find('#album-tracks'), null);
    content.playlist = async () => ({ ...detail, tracks: detail.tracks.map(track => ({ ...track, playable: false })) });
    find('#album-retry').click();
    await tick();
    assert.equal(find('#album-tracks button:enabled'), null);
    assert.equal(find('.radio-actions button:enabled'), null);
    find('#album-back').click();
    content.playlist = async () => ({ ...detail, tracks: [] });
    open();
    await tick();
    assert.match(find('.empty-state').textContent, /Empty playlist/);
    assert.equal(find('#album-retry'), null);
    assert.equal(find('.radio-actions button:enabled'), null);
    find('#album-back').click();
    const stale = Promise.withResolvers();
    content.playlist = () => stale.promise;
    open();
    window.DesktopLibrary.login({ isLoggedIn: false });
    stale.resolve(detail);
    await tick();
    assert.equal(find('#album-tracks'), null);
});

test('long playlists keep absolute positions when expanding and jumping to a late shuffled entry', async t => {
    const { item, detail, plays, open, updatePlayerUI, find } = playlistBrowser(t);
    detail.tracks = Array.from({ length: 243 }, (_, index) => ({ ...detail.tracks[0], title: 'Track ' + (index + 1) }));
    open();
    await tick();
    const list = find('#album-tracks');
    assert.equal(list.querySelectorAll('.album-row').length, 100);
    find('.playlist-more').click();
    assert.equal(list.querySelectorAll('.album-row').length, 200);
    find('[data-index="101"] .album-track').click();
    assert.equal(plays[0].startIndex, 101);
    updatePlayerUI({ albumPlayback: true, albumId: item.id, albumIndex: 229, playlistRevision: detail.revision });
    assert.equal(find('.album-row.is-current').dataset.index, '229');
    assert.equal(list.querySelectorAll('.album-row').length, 43);
    assert.equal(find('.playlist-more').textContent, 'Show earlier songs');
    find('.playlist-more').click();
    assert.equal(list.querySelectorAll('.album-row').length, 143);
    find('[data-index="199"] .album-track').click();
    assert.equal(plays[1].startIndex, 199);
    assert.equal(find('.album-row.is-current').dataset.index, '229');
    updatePlayerUI({ albumIndex: 2 });
    assert.equal(find('.album-row.is-current').dataset.index, '2');
    find('.playlist-more').click();
    find('.playlist-more').click();
    assert.equal(list.querySelectorAll('.album-row').length, 243);
    assert.equal(find('.playlist-more'), null);
});
