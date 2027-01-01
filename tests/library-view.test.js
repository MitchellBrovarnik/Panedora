const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const script = fs.readFileSync(path.join(__dirname, '..', 'library-view.js'), 'utf8');
const song = { id: 'TR:1', name: 'Anchor', artist: 'Echo', album: 'Skies', albumId: 'AL:1',
    duration: 189, addedTime: Date.UTC(2026, 0, 10) };
const other = { id: 'TR:2', name: 'Zephyr', artist: 'Storm', album: 'Skies', albumId: 'AL:2', addedTime: Date.UTC(2026, 0, 14) };

function setup(t, initial = {}) {
    const dom = new JSDOM('<input id="library-filter"><div id="root"></div><div id="library-cards"></div>',
        { runScripts: 'outside-only' });
    t.after(() => dom.window.close());
    const { window } = dom;
    const { document } = window;
    window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    window.HTMLDialogElement.prototype.close = function () {
        this.open = false;
        this.dispatchEvent(new window.Event('close'));
    };
    window.eval(script);
    const one = selector => document.querySelector(selector);
    const all = selector => [...document.querySelectorAll(selector)];
    const control = label => one('[aria-label="' + label + '"]');
    const calls = [];
    const handlers = { selectTab: tab => update({ tab, query: '' }) };
    for (const action of ['playSong', 'queueSong', 'playStation', 'playMix', 'editMix', 'openArtist', 'openAlbum', 'openPlaylist']) {
        handlers[action] = value => calls.push([action, value]);
    }
    handlers.queueButton = song => {
        const button = document.createElement('button');
        button.setAttribute('aria-label', 'Add ' + song.name + ' to queue');
        button.onclick = () => handlers.queueSong(song);
        return button;
    };
    const view = window.PanedoraLibrary.mount(one('#root'), handlers);
    let state = {
        tab: 'stations', query: '', premium: true, status: {}, mixes: [],
        stations: [{ stationId: '1', name: 'Beach' }, { stationId: '2', name: 'Drive' }, { id: '3', name: 'Focus' }],
        library: { songs: [song, other], lastSync: 123,
            liked: [{ ...song, stationIds: ['1', '2'] }, { ...other, stationIds: ['3'] }],
            disliked: [{ ...song, stationIds: ['3'] }],
            artists: [{ id: 'AR:1', name: 'Echo' }, { id: 'AR:2', name: 'Storm' }],
            albums: [{ id: 'AL:1', name: 'Skies', artist: 'Echo', trackCount: 10 }, { id: 'AL:2', name: 'Skies', artist: 'Storm' }]
        }, ...initial
    };
    function update(options) {
        state = { ...state, ...options };
        view.update(state);
    }
    function choose(label, value) {
        const select = control(label);
        select.value = value;
        select.dispatchEvent(new window.Event('change', { bubbles: true }));
    }
    update({});
    return { window, document, one, all, control, update, choose, calls, library: state.library, handlers, view };
}

test('activating Library tabs resets local filters, selections and sorting even without a query change', t => {
    const { one, choose, control, update, library } = setup(t);
    const tab = name => one('#library-tab-' + name).click();
    tab('liked');
    control('Rated both ways · 1').click();
    control('Disliked 1').click();
    choose('Filter ratings by station', '3');
    tab('liked');
    assert.equal(control('Filter ratings by station').value, '');
    assert.equal(control('Rated both ways · 1').getAttribute('aria-pressed'), 'false');
    assert.equal(one('[data-choice=liked]').getAttribute('aria-pressed'), 'true');
    tab('artists');
    control('Storm').click();
    one('.lv-artists').scrollTop = 91;
    tab('artists');
    assert.equal(one('.lv-banner h2').textContent, 'Echo');
    assert.equal(one('.lv-artists').scrollTop, 0);
    tab('albums');
    one('.lv-albums [data-id="AL:2"]').click();
    one('.lv-album-detail').scrollTop = 72;
    update({ library: { ...library } });
    assert.equal(one('.lv-hero').dataset.id, 'AL:2');
    assert.equal(one('.lv-album-detail').scrollTop, 72);
    tab('albums');
    assert.equal(one('.lv-hero').dataset.id, 'AL:1');
    assert.equal(one('.lv-album-detail').scrollTop, 0);
    tab('songs');
    choose('Sort songs', 'artist');
    tab('liked');
    tab('songs');
    assert.equal(control('Sort songs').value, 'recent');
});

test('Library tab navigation wraps, ignores modified keys and preserves the shared filter', t => {
    const { one, all, document, window, update } = setup(t);
    const input = one('input');
    input.value = 'draft';
    input.focus();
    update({ status: { running: true, station: 2, totalStations: 120 } });
    assert.equal(document.activeElement, input);
    assert.equal(input.value, 'draft');
    assert.match(one('[role=status]').textContent, /2 of 120/);
    assert.deepEqual(all('[role=tab]').map(node => node.textContent),
        ['Stations', 'Mixes', 'Liked', 'Songs', 'Artists', 'Albums', 'Playlists']);
    assert.equal(all('[role=tab][tabindex="0"]').length, 1);
    const move = (key, fields = {}) => one('[aria-selected=true]').dispatchEvent(new window.KeyboardEvent('keydown', {
        key, bubbles: true, cancelable: true, ...fields
    }));
    assert.equal(move('ArrowLeft', { ctrlKey: true }), true);
    assert.equal(move('ArrowLeft'), false);
    assert.equal(document.activeElement.textContent, 'Playlists');
    move('Home');
    assert.equal(one('#library-section').hidden, true);
    move('ArrowRight');
    assert.equal(one('[aria-selected=true]').textContent, 'Mixes');
    move('End');
    assert.equal(one('[aria-selected=true]').textContent, 'Playlists');
});

test('Plus shows stations, mixes and station feedback without direct play or queue', t => {
    const { update, all, one, calls } = setup(t, { premium: false, tab: 'songs' });
    assert.deepEqual(all('[role=tab]').map(node => node.textContent), ['Stations', 'Mixes', 'Liked']);
    assert.equal(one('[aria-selected=true]').textContent, 'Stations');
    update({ tab: 'liked' });
    assert.equal(one('.lv-play, .lv-queue'), null);
    one('.lv-station').click();
    assert.deepEqual(calls, [['playStation', '1']]);
    update({ premium: true });
    assert.ok(one('.lv-play'));
    assert.equal(all('[role=tab]').length, 7);
});

test('Rated both ways filters cached recordings by ID and preserves each direction’s stations', t => {
    const { one, all, control, library, update } = setup(t, { tab: 'liked' });
    control('Rated both ways · 1').click();
    assert.equal(all('.lv-play').length, 1);
    assert.equal(one('.lv-name strong').textContent, 'Anchor');
    assert.equal(one('.lv-votes').textContent, '2 thumbs up across 2 stations');
    control('Disliked 1').click();
    assert.equal(one('.lv-station').textContent, 'Focus');
    update({ library: { ...library, disliked: [{ ...library.disliked[0], id: 'TR:555' }] } });
    assert.equal(control('Rated both ways · 1'), null);
    control('Liked 2').click();
    assert.equal(all('.lv-play').length, 2);
});

test('ratings keep opposite votes separate and expose every source station without duplicating songs', t => {
    const { one, all, control, choose, calls, library, update } = setup(t, { tab: 'liked' });
    assert.equal(all('[data-id="TR:1"]').length, 1);
    assert.equal(one('.lv-badge').textContent, '+1');
    assert.equal(one('.lv-votes').textContent, '3 thumbs up across 3 stations');
    one('summary').click();
    control('Play station Drive').click();
    control('Add Anchor to queue').click();
    choose('Filter ratings by station', '3');
    assert.ok(control('Liked 1'));
    assert.equal(one('.lv-name strong').textContent, 'Zephyr');
    control('Disliked 1').click();
    assert.equal(one('.lv-votes').textContent, '1 thumb down across 1 station');
    control('Play Anchor').click();
    assert.deepEqual(calls, [['playStation', '2'], ['queueSong', library.liked[0]], ['playSong', library.disliked[0]]]);
    choose('Filter ratings by station', '');
    control('Liked 2').click();
    update({ query: '  dRivE ' });
    assert.equal(all('.lv-play').length, 1);
    assert.equal(one('.lv-name strong').textContent, 'Anchor');
    update({ query: 'missing' });
    assert.match(one('.lv-empty').textContent, /No matches/);
});

test('Plus removes a dislike only after confirmation and leaves the opposite likes alone', async t => {
    const { one, document, control, update, calls, handlers, library } = setup(t, { tab: 'liked', premium: false });
    handlers.removeRating = payload => {
        calls.push({ ...payload });
        update({ library: { ...library, disliked: [] } });
        return { success: true };
    };
    control('Disliked 1').click();
    control('Remove dislike for Anchor').click();
    const dialog = one('dialog[open]');
    assert.match(dialog.textContent, /Anchor.*Focus.*Pandora/);
    assert.equal(document.activeElement, control('Cancel'));
    control('Cancel').click();
    assert.equal(one('dialog'), null);
    assert.deepEqual(calls, []);
    control('Remove dislike for Anchor').click();
    control('Remove dislike').click();
    await Promise.resolve();
    assert.deepEqual(calls, [{ stationId: '3', recordingId: 'TR:1', positive: false }]);
    assert.equal(one('dialog'), null);
    assert.equal(document.activeElement, control('Disliked 0'));
    control('Liked 2').click();
    assert.equal(one('.lv-badge').textContent, '+1');
});

test('a multi-station rating requires a choice and cannot submit twice while sync replaces the rows', async t => {
    const { one, control, choose, update, handlers, calls, library, window } = setup(t, { tab: 'liked' });
    const request = Promise.withResolvers();
    handlers.removeRating = payload => {
        calls.push({ ...payload });
        return request.promise;
    };
    control('Remove like for Anchor').click();
    const confirm = control('Remove like');
    assert.equal(confirm.disabled, true);
    choose('Station to update', '2');
    update({ library: { ...library }, status: { running: true } });
    assert.equal(control('Station to update').value, '2');
    confirm.click();
    assert.equal(control('Cancel').disabled, true);
    assert.equal(one('dialog').dispatchEvent(new window.Event('cancel', { cancelable: true })), false);
    assert.equal(control('Station to update').disabled, true);
    update({ library: { ...library }, status: {} });
    control('Remove like for Anchor').click();
    confirm.click();
    assert.deepEqual(calls, [{ stationId: '2', recordingId: 'TR:1', positive: true }]);
    assert.equal(one('.lv-badge').textContent, '+1');
    request.resolve({ success: true });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(one('dialog'), null);
    // Only snapshots from main change ratings, never a local optimistic edit.
    assert.equal(one('.lv-badge').textContent, '+1');
    update({ library: { ...library, liked: [{ ...song, stationIds: ['1'] }] } });
    assert.equal(one('.lv-station').textContent, 'Beach');
    control('Disliked 1').click();
    assert.equal(one('.lv-station').textContent, 'Focus');
});

test('removal respects the station filter and safely handles failed and stale requests', async t => {
    const { one, control, choose, update, handlers, calls, library } = setup(t, { tab: 'liked', query: 'Anchor' });
    handlers.removeRating = payload => {
        calls.push({ ...payload });
        return { success: false, error: 'Please retry <img src=x>' };
    };
    choose('Filter ratings by station', '2');
    control('Remove like for Anchor').click();
    assert.equal(control('Station to update'), null);
    assert.match(one('dialog').textContent, /Drive/);
    control('Remove like').click();
    await Promise.resolve();
    assert.equal(one('dialog [role=status]').textContent, 'Please retry <img src=x>');
    assert.equal(one('dialog img'), null);
    assert.equal(control('Filter ratings by station').value, '2');
    update({ library: { ...library, liked: [{ ...song, stationIds: ['1'] }] } });
    control('Remove like').click();
    assert.match(one('dialog [role=status]').textContent, /rating changed/);
    assert.deepEqual(calls, [{ stationId: '2', recordingId: 'TR:1', positive: true }]);
    assert.equal(control('Filter ratings by station').value, '2');
    assert.match(one('.lv-empty').textContent, /No matches/);
});

test('leaving the tab or changing accounts retires an open rating confirmation', async t => {
    const { one, control, update, handlers, calls, view } = setup(t, { tab: 'liked' });
    handlers.removeRating = payload => calls.push(payload);
    control('Remove like for Zephyr').click();
    update({ tab: 'stations' });
    assert.equal(one('dialog'), null);
    update({ tab: 'liked' });
    control('Remove like for Zephyr').click();
    const submit = control('Remove like');
    view.destroy();
    submit.click();
    assert.equal(one('dialog'), null);
    assert.deepEqual(calls, []);
});

test('mix choices respect weights, progress, missing stations, edit, new and shuffle actions', t => {
    const mixes = [{ name: 'Weekend', ids: ['1', '2', '4'], tuneMode: 'Discovery', weights: { 2: 3 },
        progress: { total: 5, completed: 2 } }, { name: 'Work', ids: ['3'] }];
    const { one, all, control, update, choose, calls } = setup(t, { tab: 'mixes', mixes });
    assert.match(one('.lv-hero').textContent, /3 stations · Weighted · Discovery/);
    assert.equal(one('progress').value, 2);
    assert.equal(one('progress').max, 5);
    assert.equal(all('.lv-member').at(-1).disabled, true);
    one('.lv-member').click();
    control('Resume mix').click();
    control('Edit mix').click();
    choose('Choose saved mix', 'Work');
    control('Play mix').click();
    control('New mix').click();
    control('Pandora Shuffle').click();
    assert.deepEqual(calls, [['playStation', '2'], ['playMix', 'Weekend'], ['editMix', 'Weekend'],
        ['playMix', 'Work'], ['editMix', null], ['playMix', null]]);
    update({ query: 'beach' });
    assert.equal(one('h2').textContent, 'Weekend');
    update({ mixes: [{ ...mixes[0], rememberProgress: false }] });
    assert.equal(one('progress').value, 2, 'show the live round even when the next start uses a new one');
    assert.ok(control('Play mix'));
    assert.equal(control('Resume mix'), null);
    update({ mixes: [], query: '' });
    assert.ok(control('New mix'));
    assert.equal(one('.lv-hero'), null);
});

test('songs sort a copy, search album and artist, and pass the original track to separate actions', t => {
    const { one, all, control, choose, update, calls, library } = setup(t, { tab: 'songs' });
    assert.equal(one('.lv-name strong').textContent, 'Zephyr');
    assert.equal(library.songs[0], song);
    choose('Sort songs', 'name');
    assert.equal(one('.lv-name strong').textContent, 'Anchor');
    assert.equal(one('.lv-row[data-id] .lv-time').textContent, '3:09');
    update({ query: 'eCHO' });
    control('Play Anchor').click();
    control('Add Anchor to queue').click();
    assert.deepEqual(calls, [['playSong', song], ['queueSong', song]]);
    update({ query: 'skies' });
    assert.equal(all('.lv-play').length, 2);
});

test('artist and album panes show only collected tracks for the selected item, even with duplicate album names', t => {
    const { one, all, control, update, calls, library } = setup(t, { tab: 'artists' });
    control('Storm').click();
    assert.equal(one('.lv-play strong').textContent, 'Zephyr');
    control('Browse artist').click();
    one('.lv-release').click();
    update({ tab: 'albums' });
    assert.equal(all('.lv-play').length, 1);
    assert.equal(one('.lv-play strong').textContent, 'Anchor');
    control('Play album').click();
    one('.lv-albums [data-id="AL:2"]').click();
    assert.equal(one('.lv-play strong').textContent, 'Zephyr');
    assert.deepEqual(calls, [['openArtist', library.artists[1]], ['openAlbum', library.albums[1]], ['openAlbum', library.albums[0]]]);
    update({ library: { ...library, songs: [] } });
    assert.match(one('.lv-details').textContent, /No individual songs/);
});

test('namesakes keep separate songs and albums across artist selection, search and sync', t => {
    const artists = [{ id: 'AR:1', name: 'Echo' }, { id: 'AR:2', name: ' ECHO ' }];
    const library = { artists, songs: [
        { ...song, artistId: 'AR:1' }, { ...other, artist: 'Echo & Guests', artistId: 'AR:2' },
        { id: 'TR:3', name: 'Unassigned', artist: 'echo' }
    ], albums: [
        { id: 'AL:1', name: 'First', artistId: 'AR:1' }, { id: 'AL:2', name: 'Second', artist: 'Echo', artistId: 'AR:2' },
        { id: 'AL:3', name: 'Older', artist: 'Echo' }
    ] };
    const { one, all, control, calls, update } = setup(t, { tab: 'artists', library });
    const detail = () => all('.lv-artist-detail .lv-play strong, .lv-release .lv-name').map(el => el.textContent);
    one('.lv-artists [data-id="AR:1"]').click();
    assert.deepEqual(detail(), ['Anchor', 'First']);
    one('.lv-artists [data-id="AR:2"]').click();
    assert.deepEqual(detail(), ['Zephyr', 'Second']);
    update({ library: { ...library, artists: [...artists].reverse() }, query: 'echo' });
    assert.deepEqual(detail(), ['Zephyr', 'Second']);
    control('Browse artist').click();
    assert.deepEqual(calls, [['openArtist', artists[1]]]);
    update({ tab: 'songs', query: '' });
    assert.equal(all('.lv-play').length, 3);
    update({ tab: 'albums' });
    assert.equal(all('.lv-albums .lv-member').length, 3);
});

test('name-only entries require an unambiguous artist even while different categories are syncing', t => {
    const library = { artists: [{ id: 'AR:1', name: '  ECHO' }], songs: [song], albums: [] };
    const { one, update } = setup(t, { tab: 'artists', library });
    assert.equal(one('.lv-play strong').textContent, 'Anchor');
    update({ library: { ...library, albums: [{ id: 'AL:2', artist: 'Echo', artistId: 'AR:2' }] } });
    assert.equal(one('.lv-play'), null);
    assert.equal(one('.lv-release'), null);
    update({ library: { ...library, artists: [...library.artists, { id: 'AR:2', name: 'Echo' }] } });
    assert.equal(one('.lv-play'), null);
    update({ library });
    assert.equal(one('.lv-play strong').textContent, 'Anchor');
});

test('a conflicting artist ID blocks an album name guess but explicit compilation membership still wins', t => {
    const album = { id: 'AL:1', name: song.album, artist: song.artist, artistId: 'AR:1' };
    const track = { ...song, albumId: undefined, artistId: 'AR:2' };
    const { one, update } = setup(t, { tab: 'albums', library: { albums: [album], songs: [track] } });
    assert.equal(one('.lv-play'), null);
    update({ library: { albums: [album], songs: [{ ...track, albumId: album.id }] } });
    assert.equal(one('.lv-play strong').textContent, 'Anchor');
    update({ library: { albums: [{ ...album, trackIds: [track.id] }], songs: [track] } });
    assert.equal(one('.lv-play strong').textContent, 'Anchor');
});

test('album rows use release positions through removal and recollection without reordering Songs or sending a different ID', t => {
    const { all, update, calls, control } = setup(t);
    const trackIds = Array.from({ length: 34 }, (_, i) => 'TR:' + (100 - i));
    const album = { id: 'AL:1', name: song.album, artist: song.artist, trackIds, trackCount: 34 };
    const saved = n => ({ ...song, id: trackIds[n - 1], name: 'Saved ' + n });
    const songs = [saved(18), saved(3), { ...song, id: 'TR:999' }, saved(7), other];
    const library = { albums: [album], songs };
    const numbers = () => all('.lv-track-number').map(el => el.textContent);
    update({ tab: 'albums', library });
    assert.deepEqual(numbers(), ['3', '7', '18', '—']);
    all('.lv-play')[1].click();
    control('Add Saved 7 to queue').click();
    assert.deepEqual(calls, [['playSong', saved(7)], ['queueSong', saved(7)]]);
    update({ library: { albums: [album], songs: [saved(18), saved(3)] } });
    assert.deepEqual(numbers(), ['3', '18']);
    update({ library: { albums: [album], songs: [saved(18), saved(7), saved(3), saved(5)] } });
    assert.deepEqual(numbers(), ['3', '5', '7', '18']);
    update({ tab: 'songs', library });
    assert.deepEqual(numbers(), []);
    assert.deepEqual(all('.lv-row[data-id]').map(row => row.dataset.id), [other.id, trackIds[17], trackIds[2], 'TR:999', trackIds[6]]);
});

test('the current song follows the recording across pagination, a different release and an album refresh', t => {
    const { view, one, update, document } = setup(t);
    const songs = Array.from({ length: 86 }, (_, i) => ({ ...song, id: 'TR:' + (i + 1) }));
    const album = { id: song.albumId, name: song.album, trackIds: songs.map(row => row.id) };
    const library = { albums: [album], songs };
    view.syncPlaying('TR:84');
    update({ tab: 'albums', library });
    const current = () => one('.lv-row.is-current .lv-play[aria-current=true]')?.closest('.lv-row')?.dataset.id;
    assert.equal(current(), undefined);
    one('.lv-more').click();
    assert.equal(current(), 'TR:84');
    const focused = one('.lv-queue');
    focused.focus();
    one('.lv-album-detail').scrollTop = 320;
    view.syncPlaying('TR:86');
    assert.equal(current(), 'TR:86');
    assert.equal(document.activeElement, focused);
    assert.equal(one('.lv-album-detail').scrollTop, 320);
    update({ library: { ...library, songs: songs.slice(1) } });
    assert.equal(current(), 'TR:86');
    view.syncPlaying('TR:300');
    assert.equal(one('.is-current'), null, 'a matching title does not identify a recording');
    view.syncPlaying('TR:13');
    assert.equal(current(), 'TR:13');
    view.syncPlaying(null);
    assert.equal(one('.is-current, [aria-current]'), null);
});

test('a song with no release ID never appears under the wrong same-named edition while its order loads', t => {
    const first = { id: 'AL:1', name: song.album, artist: song.artist, trackIds: [song.id] };
    const second = { ...first, id: 'AL:2', trackIds: undefined };
    const songs = [{ ...song, albumId: undefined }, other];
    const { one, all, update } = setup(t, { tab: 'albums', library: { albums: [first, second], songs } });
    const ids = () => all('.lv-album-detail .lv-row').map(row => row.dataset.id);
    assert.deepEqual(ids(), [song.id]);
    one('.lv-albums [data-id="AL:2"]').click();
    assert.deepEqual(ids(), [other.id]);
    update({ library: { albums: [first, { ...second, trackIds: [other.id] }], songs } });
    assert.deepEqual(ids(), [other.id]);
    assert.equal(one('.lv-track-number').textContent, '1');
});

test('a soundtrack credited to different artists can resolve an unassigned song by ID', async t => {
    const { one, update, handlers } = setup(t);
    const requests = [];
    handlers.loadAlbumOrder = id => requests.push(id);
    const album = { id: 'AL:1', name: 'Sky', artist: 'Various Artists', trackCount: 7 };
    const songs = [{ ...song, albumId: undefined, album: album.name }];
    update({ tab: 'albums', library: { albums: [album], songs } });
    await new Promise(resolve => setTimeout(resolve, 180));
    assert.deepEqual(requests, ['AL:1']);
    const trackIds = Array.from({ length: 7 }, (_, i) => 'TR:' + (7 - i));
    update({ library: { albums: [{ ...album, trackIds }], songs } });
    assert.equal(one('.lv-track-number').textContent, '7');
    assert.equal(one('.lv-play strong').textContent, song.name);
    const edition = { ...album, id: 'AL:2', artist: song.artist, name: song.album, trackIds: [other.id] };
    update({ library: { albums: [edition], songs } });
    assert.equal(one('.lv-row'), null, 'do not match an alternate release on artist and title alone');
});

test('delayed numbering preserves focused track and scroll while moving a song', t => {
    const { control, one, document, update } = setup(t);
    const album = { id: 'AL:1', name: song.album, trackCount: 2 };
    const songs = [song, { ...other, albumId: album.id }];
    update({ tab: 'albums', library: { albums: [album], songs } });
    control('Play Anchor').focus();
    one('.lv-album-detail').scrollTop = 180;
    update({ library: { albums: [{ ...album, trackIds: [other.id, song.id] }], songs } });
    assert.equal(document.activeElement.closest('[data-id]')?.dataset.id, song.id);
    assert.equal(one('.lv-album-detail').scrollTop, 180);
});

test('playlist grid and list open the exact item, including empty playlists, without playing it', t => {
    const playlists = [{ id: 'PL:1', name: '<img onerror=alert(1)>', image: 'file:///secret', trackCount: 0 },
        { id: 'PL:2', name: 'Sleep', trackCount: 1, addedTime: Date.UTC(2025, 2, 4) }];
    const { one, control, update, calls } = setup(t, { tab: 'playlists', library: { playlists } });
    assert.equal(one('.lv-grid .lv-playlist strong').textContent, 'Sleep');
    assert.match(one('.lv-playlist small').textContent, /1 song · .*2025/);
    assert.equal(one('.lv-playlist img'), null);
    control('Browse Sleep').click();
    control('List view').click();
    update({ query: 'onerror' });
    assert.equal(one('.lv-list .lv-playlist strong').textContent, playlists[0].name);
    assert.equal(one('.lv-playlist small').textContent, '0 songs');
    one('.lv-playlist').click();
    assert.deepEqual(calls, [['openPlaylist', playlists[1]], ['openPlaylist', playlists[0]]]);
});

test('sync progress preserves focus, and empty states distinguish loading, incomplete, and synced lists', t => {
    const { one, update, document } = setup(t, { tab: 'songs', status: { running: true } });
    const play = one('.lv-play');
    play.focus();
    update({ status: { running: true, retryInSeconds: 15 } });
    assert.equal(document.activeElement, play);
    assert.match(one('[role=status]').textContent, /Retrying in 15s/);
    update({ library: {} });
    assert.match(one('.lv-empty').textContent, /Loading songs/);
    update({ status: { error: 'Sync cancelled' }, library: { attempted: true } });
    assert.match(one('.lv-empty').textContent, /Settings/);
    update({ status: {}, library: { lastSync: 1234 } });
    assert.match(one('.lv-empty').textContent, /No songs yet/);
});

test('long lists render incrementally and the filter still sees late results', t => {
    const songs = Array.from({ length: 201 }, (_, i) => ({ name: 'Song ' + i, id: 'TR:' + i }));
    const { one, all, update, document } = setup(t, { tab: 'songs', library: { songs } });
    assert.equal(all('.lv-play').length, 80);
    one('.lv-more').click();
    assert.equal(all('.lv-play').length, 160);
    assert.equal(document.activeElement, all('.lv-play')[80]);
    update({ query: 'Song 200' });
    assert.equal(all('.lv-play').length, 1);
    assert.equal(one('.lv-play strong').textContent, 'Song 200');
});

test('new batches of ratings preserve open station lists, expanded pages and keyboard focus', t => {
    const liked = Array.from({ length: 85 }, (_, i) => ({ name: 'Song ' + i, id: 'TR:' + i, stationIds: ['1', '3'] }));
    const { one, all, update, document } = setup(t, { tab: 'liked', library: { liked }, status: { running: true } });
    one('.lv-more').click();
    const summary = all('summary').at(-1);
    summary.focus();
    summary.click();
    update({ library: { liked: [...liked, { name: 'New', id: 'TR:99', stationIds: ['1'] }] } });
    assert.equal(all('.lv-play').length, 86);
    assert.equal(one('details[open] summary').getAttribute('aria-label'), 'Stations for Song 84');
    assert.equal(document.activeElement, one('details[open] summary'));
    update({ status: {}, library: { liked, attempted: true } });
    assert.match(one('[role=status]').textContent, /Settings/);
    update({ status: { loading: true }, library: {} });
    assert.match(one('[role=status]').textContent, /Loading saved library/);
    assert.doesNotMatch(one('.lv-empty').textContent, /Settings/);
});
