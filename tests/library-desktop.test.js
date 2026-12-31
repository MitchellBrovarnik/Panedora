const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const tick = () => new Promise(resolve => setImmediate(resolve));

// Exercise the renderer and mix editor together with the desktop adapter.
function setup(t) {
    const { window } = new JSDOM('<div id="search-container"></div><div id="main-scroll"><div id="page-content"></div></div>', { runScripts: 'outside-only' });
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
        getMix: async () => structuredClone(saved),
        saveMix: async draft => {
            saved = draft.selectOnly ? { ...saved, activePreset: draft.activePreset } : structuredClone(draft);
            return true;
        },
        playShuffle: async () => { starts.push(saved.activePreset); return { success: true }; }
    };
    window.api = { content };
    const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    window.eval(['components.js', 'library-view.js', 'library-desktop.js', 'renderer.js'].map(read).join('\n') + `
        document.removeEventListener('DOMContentLoaded', init);
        window.ui = { AppState, renderLibraryPage, renderPage };
    `);
    const { AppState, renderLibraryPage } = window.ui;
    AppState.isLoggedIn = true;
    AppState.currentPage = 'library';
    AppState.stations = ['1', '2'].map(id => ({ id, stationId: id, name: 'Radio ' + id }));
    window.DesktopLibrary.login({ isLoggedIn: true, historySession: 3 });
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
    return { find, change, filter, starts, content, publish, ...window.ui };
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
