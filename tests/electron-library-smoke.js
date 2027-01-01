// Exercise the production renderer, bridge, disk cache and API client using
// intercepted responses only. Run with electron tests/electron-library-smoke.js.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow, session } = require('electron');

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'panedora-library-'));
app.setPath('userData', directory);
app.disableHardwareAcceleration();
const timeout = setTimeout(() => { console.error('Library smoke test timed out'); app.exit(1); }, 60000);
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

async function until(check, description) {
    const end = Date.now() + 12000;
    while (!await check()) {
        if (Date.now() > end) throw new Error('Timed out waiting for ' + description);
        await wait(30);
    }
}

// Keep the real player running without a network stream or audible audio.
function silence(request) {
    const pcm = Buffer.alloc(8000 * 2 * 30);
    const wav = Buffer.alloc(44);
    wav.write('RIFF'); wav.writeUInt32LE(pcm.length + 36, 4); wav.write('WAVEfmt ', 8);
    wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28); wav.writeUInt16LE(2, 32);
    wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(pcm.length, 40);
    // A seekable silent fixture lets Chromium dispatch a real ended event.
    const audio = Buffer.concat([wav, pcm]);
    const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.get('range') || '');
    const start = range ? Number(range[1]) : 0;
    const end = range?.[2] ? Math.min(Number(range[2]), audio.length - 1) : audio.length - 1;
    return new Response(audio.subarray(start, end + 1), {
        status: range ? 206 : 200,
        headers: { 'Content-Type': 'audio/wav', 'Accept-Ranges': 'bytes', 'Content-Length': String(end - start + 1),
            ...(range ? { 'Content-Range': `bytes ${start}-${end}/${audio.length}` } : {}) }
    });
}

app.whenReady().then(async () => {
    let feedback = 0, saved = 0, previousSongs;
    const deletes = [];
    const replies = { AR: 'Test Artist', AL: 'Test Album', TR: 'Collected Song', PL: 'Saved Playlist' };
    const extras = {
        'AR:11': { name: 'Test Artist' },
        'AL:11': { name: 'Other album', artistName: 'Test Artist', artistId: 'AR:11' },
        'TR:11': { name: 'Other song', artistName: 'Test Artist', artistId: 'AR:11', albumId: 'AL:11' },
        'AL:20': { name: 'A new album', trackCount: 2, artistName: 'New Artist' },
        'AR:20': { name: 'New Artist' },
        'TR:20': { name: 'First track', artistName: 'New Artist', albumId: 'AL:20' },
        'TR:21': { name: 'Second track', artistName: 'New Artist', albumId: 'AL:20' },
        'TR:30': { name: 'First track', artistName: 'New Artist', albumId: 'AL:30' },
        'TR:1': { name: 'Liked Song' }
    };
    const edits = [], added = new Set();
    const artistRequests = [];
    let albumLookups = 0, playlistReads = 0;
    const playlistStarts = [], playlistEnds = [];
    const songs = {
        'TR:91': { name: 'First', artistName: 'North', albumId: 'AL:51', duration: 30 },
        'TR:92': { name: 'Second', artistName: 'South', albumId: 'AL:52', duration: 30 },
        'TR:93': { name: 'Restricted', artistName: 'West', albumId: 'AL:53', rightsInfo: { hasInteractive: false } },
        'TR:94': { name: 'Last', artistName: 'East', albumId: 'AL:54', duration: 30 }
    };
    const credits = [{ pandoraId: 'AR:1', name: 'First & Last' }, { pandoraId: 'AR:2', name: 'Guest' }];
    session.defaultSession.protocol.handle('https', async request => {
        const route = new URL(request.url).pathname;
        const body = request.method === 'POST' ? JSON.parse(await request.text()) : {};
        const json = data => Response.json(data);
        switch (route) {
            case '/api/v1/auth/login':
                return json({ authToken: 'fixture', listenerId: '100', config: { branding: 'PandoraPremium', flags: ['onDemand'] } });
            case '/api/v1/station/getStations':
                return json({ totalStations: 1, stations: [{ stationId: '123', name: 'Test Radio' }] });
            case '/api/v1/station/playbackResumed':
            case '/api/v1/station/trackStarted':
            case '/api/v1/station/trackSkipped':
                return json({});
            case '/api/v1/interactiveradio/getAvailableModesSimple':
                return json({ interactiveRadioAvailable: false, availableModes: [] });
            case '/api/v1/playlist/getFragment':
                return json({ tracks: [1, 2, 3].map(n => ({
                    trackToken: 'station-song-' + n, songTitle: 'Song ' + n, musicId: 'S' + n, trackLength: 30,
                    audioURL: 'https://fixture.invalid/silence.wav?' + n,
                    ...(n === 2 ? { artistName: 'First & Last feat. Guest', artists: credits }
                        : { artistName: credits[0].name, artistId: credits[0].pandoraId })
                })) });
            case '/silence.wav':
                return silence(request);
            case '/api/v7/playlists/getTracks':
                playlistReads++;
                assert.deepEqual(body.request, { pandoraId: 'PL:10', limit: 100, offset: 0 });
                return json({ totalTracks: 6, tracks: ['TR:91', 'TR:92', 'TR:91', 'AM:8', 'TR:93', 'TR:94']
                    .map((trackPandoraId, itemId) => ({ itemId, trackPandoraId })) });
            case '/api/v1/playback/source': {
                const song = songs[body.itemId];
                if (!song || song.albumId !== body.sourceId || song.rightsInfo?.hasInteractive === false) {
                    return json({ errorString: 'NO_ENTITLEMENTS' });
                }
                playlistStarts.push(body.itemId);
                const token = 'playlist-' + playlistStarts.length;
                return json({ item: { type: 'Track', sourceId: song.albumId, pandoraId: body.itemId,
                    songName: song.name, artistName: song.artistName, index: 9, trackToken: token, duration: 30,
                    audioUrl: 'https://fixture.invalid/silence.wav?' + token, interactions: ['SKIP', 'SEEK', 'PREVIOUS'] } });
            }
            case '/api/v1/event/ended':
                playlistEnds.push(body.sourceId);
                return json({});
            case '/api/v1/action/pause':
            case '/api/v1/event/started':
            case '/api/v1/event/progress':
            case '/api/v1/station/playbackPaused':
                return json({});
            case '/api/v4/catalog/annotateObjects':
                if (body.pandoraIds.every(id => songs[id])) return json({ annotations: songs });
                if (body.pandoraIds.includes('AL:20')) {
                    albumLookups++;
                    return json({ annotations: { 'AL:20': { tracks: ['TR:21', 'TR:20'] } } });
                }
                return json({ annotations: Object.fromEntries(credits.map(artist => [artist.pandoraId, artist])) });
            case '/api/v4/catalog/getDetailsWithCollaborations':
                artistRequests.push(body.pandoraId);
                if (body.pandoraId === 'AR:20') return json({
                    artistDetails: { topTracks: ['TR:20', 'TR:21', 'TR:30'], topAlbums: ['AL:20'] }, annotations: extras });
                return json({ artistDetails: { topTracks: ['TR:1'], topAlbums: ['AL:20'] }, annotations: extras });
            case '/api/v3/sod/search':
                return json({ results: ['TR:1', 'AL:20'], annotations: extras });
            case '/api/v6/collections/addItem':
            case '/api/v6/collections/removeItem': {
                const add = route.endsWith('/addItem');
                const id = body.request.pandoraId;
                edits.push([add, id]);
                if (edits.length === 1) return json({ errorString: 'NO_ENTITLEMENTS' });
                // Simulate a stale first Songs page on both collect and remove.
                previousSongs = [...added];
                const ids = id === 'AL:20' ? [id, 'TR:20', 'TR:21', 'AR:20'] : [id];
                for (const value of ids) add ? added.add(value) : added.delete(value);
                if (id === 'TR:20') return add ? json({ success: true }) : new Response(null, { status: 204 });
                return json({ [add ? 'added' : 'removed']: ids.map(pandoraId => ({ pandoraId })), annotations: extras });
            }
            case '/api/v6/collections/getSortedByTypes':
            case '/api/v6/collections/getSortedPlaylists': {
                saved++;
                const type = body.request.typePrefixes?.[0] || 'PL';
                const id = type + ':10';
                const source = type === 'TR' && previousSongs ? previousSongs : [...added];
                if (type === 'TR') previousSongs = null;
                const items = source.filter(key => key.startsWith(type + ':')).map(pandoraId => ({ pandoraId }));
                for (const item of items) {
                    if (item.pandoraId === 'AL:20') item.collectedTrackCount = added.has('TR:20') ? 2 : 1;
                }
                items.push({ pandoraId: id, addedTime: 1700000000, ...(type === 'TR' && { albumId: 'AL:10' }),
                    ...(['AL', 'TR'].includes(type) && { artistPandoraId: 'AR:10' }) });
                if (type !== 'PL') items.push({ pandoraId: type + ':11' });
                return json({ totalCount: items.length, items,
                    annotations: { ...extras, [id]: { name: replies[type], artistName: 'Test Artist', totalTracks: 6 } } });
            }
            case '/api/v1/station/getStationFeedback':
                feedback++;
                return json({ total: 1, feedback: [{ stationId: '123', songTitle: body.positive ? 'Liked Song' : 'Disliked Song',
                    feedbackId: body.positive ? 'fixture-like' : 'fixture-dislike',
                    artistName: 'Test Artist', musicId: body.positive ? 'S1' : 'S2', trackLength: 123 }] });
            case '/api/v1/station/deleteFeedback':
                deletes.push(body);
                return deletes.length === 1 ? new Response('', { status: 503 }) : json({});
            default:
                return new Response('', { status: 404 });
        }
    });
    require('../main');
    await until(() => BrowserWindow.getAllWindows().length, 'desktop window');
    const win = BrowserWindow.getAllWindows()[0];
    const run = code => win.webContents.executeJavaScript(code, true);
    const login = async () => {
        const result = await run("window.api.auth.login('test@example.invalid', 'fixture')");
        assert.ok(result.success);
        await until(() => run("AppState.isLoggedIn && AppState.stations.length === 1"), 'authenticated library');
    };
    const tab = async name => {
        await run("document.querySelector('#library-tab-" + name + "').click()");
        assert.equal(await run("document.querySelector('.lv-tab[aria-selected=true]').dataset.tab"), name);
    };
    const contents = () => run("document.getElementById('library-browser').textContent");
    // The two Test Artist entries share a name. Check their actual recording
    // and release IDs after import, disk restore and collection changes.
    const checkNamesakes = async () => {
        await tab('artists');
        for (const n of [10, 11]) {
            await run(`document.querySelector('.lv-artists [data-id="AR:${n}"]').click()`);
            assert.deepEqual(await run(`[...document.querySelectorAll('.lv-artist-detail [data-collection-id]')]
                .map(button => button.dataset.collectionId).sort()`), ['AL:' + n, 'TR:' + n]);
        }
    };
    const themed = async selector => assert.ok(await run(`(() => {
        const field = document.querySelector(${JSON.stringify(selector)});
        return field && getComputedStyle(field, '::picker(select)').appearance === 'base-select' &&
            getComputedStyle(field.options[0], '::checkmark').maskImage !== 'none';
    })()`), 'Expected a themed menu for ' + selector);
    await until(() => run("typeof AppState !== 'undefined' && !!document.getElementById('login-form')"), 'login screen');
    await login();
    await run("renderPage('settings')");
    await until(() => run("document.querySelector('#library-sync-status').textContent.includes('Last complete sync')"), 'automatic sync');
    await themed('#colorblind-mode');
    await themed('#eq-panel select');
    assert.equal(feedback, 2);
    assert.equal(saved, 4);
    assert.equal(await run(`window.api.content.saveMix({ mode: 'custom', ids: ['123'],
        activePreset: 'Morning', presets: [{ name: 'Morning', ids: ['123'], weights: { '123': 2 } }] })`), true);
    await run("renderPage('library')");
    assert.equal(await run("document.querySelectorAll('.lv-tab').length"), 7);
    assert.match(await run("document.getElementById('library-cards').textContent"), /Test Radio/);
    await themed('#library-station-sort');
    await tab('mixes');
    await until(async () => (await contents()).includes('Morning'), 'saved mix');
    assert.match(await contents(), /Weighted/);
    await run("document.querySelector('.lv-hero [aria-label=\"Edit mix\"]').click()");
    await until(() => run("!!document.querySelector('#mix-editor[open]')"), 'mix editor');
    assert.equal(await run("document.querySelector('.mix-presets input').value"), 'Morning');
    await run("document.getElementById('mix-cancel').click()");
    for (const [name, expected] of Object.entries({ liked: 'Liked Song', songs: 'Collected Song',
        artists: 'Test Artist', albums: 'Test Album', playlists: 'Saved Playlist' })) {
        await tab(name);
        assert.ok((await contents()).includes(expected), 'Missing ' + name);
        if (['liked', 'songs', 'playlists'].includes(name)) await themed('#library-section .lv-picker');
    }
    await checkNamesakes();
    await tab('songs');
    await run("document.querySelector('.lv-queue').click()");
    await until(() => run("AppState.playerState.queue?.[0]?.id === 'TR:10'"), 'queued collected song');
    assert.equal(await run("document.querySelector('.lv-queue').getAttribute('aria-pressed')"), 'true');
    await tab('liked');
    await run("document.querySelector('.lv-queue').click()");
    await until(() => run("AppState.playerState.queue?.[1]?.id === 'TR:1'"), 'queued liked song');
    await tab('albums');
    await run("document.querySelector('.lv-albums [data-id=\"AL:10\"]').click()");
    const queued = () => run("document.querySelector('.lv-row[data-id=\"TR:10\"] .lv-queue')?.getAttribute('aria-pressed')");
    assert.equal(await queued(), 'true');
    await run("document.querySelector('.lv-row[data-id=\"TR:10\"] .lv-queue').click()");
    await until(async () => await queued() === 'false', 'removed one song from the queue');
    assert.deepEqual(await run("AppState.playerState.queue.map(item => item.id)"), ['TR:1']);
    await run("document.querySelector('.lv-row[data-id=\"TR:10\"] .lv-queue').click()");
    await until(async () => await queued() === 'true', 'requeued from album');
    await tab('liked');
    const disliked = () => run(`[...document.querySelectorAll('.lv-toolbar button')]
        .find(button => button.textContent.startsWith('Disliked')).click()`);
    const confirm = () => run("document.querySelector('.lv-remove-dialog .stream-dialog-primary').click()");
    const openRemoval = () => run("document.querySelector('.lv-remove').click()");
    const closed = () => run("!document.querySelector('.lv-remove-dialog')");
    await disliked();
    await openRemoval();
    assert.match(await run("document.querySelector('.lv-remove-dialog').textContent"), /Test Radio/);
    await run("document.querySelector('.lv-remove-dialog .stream-dialog-secondary').click()");
    assert.equal(deletes.length, 0);
    await openRemoval();
    await confirm();
    await until(() => run("document.querySelector('.lv-remove-dialog .stream-dialog-status')?.textContent.includes('Could not remove')"), 'failed removal');
    assert.match(await contents(), /Disliked Song/);
    await confirm();
    await until(closed, 'remove dislike');
    assert.deepEqual(deletes, [{ feedbackId: 'fixture-dislike' }, { feedbackId: 'fixture-dislike' }]);
    assert.doesNotMatch(await contents(), /Disliked Song/);
    assert.equal(await run("AppState.playerState.queue.length"), 2);
    await tab('stations');
    assert.equal(await run("document.getElementById('library-cards').hidden"), false);
    await run('window.api.auth.logout()');
    await until(() => run('!AppState.isLoggedIn'), 'sign out');
    await login();
    await run("renderPage('library')");
    await tab('liked');
    await until(async () => (await contents()).includes('Liked Song'), 'library from disk');
    assert.equal(saved, 4, 'signing in again should not repeat the import');
    assert.match(await contents(), /Disliked 0/);
    await openRemoval();
    await confirm();
    await until(closed, 'remove like');
    assert.equal(deletes.length, 3);
    assert.deepEqual(deletes[2], { feedbackId: 'fixture-like' });
    assert.doesNotMatch(await contents(), /Liked Song/);
    await checkNamesakes();
    await run("renderPage('search'); AppState.searchQuery='Test'; window.api.content.search('Test')");
    const bookmark = id => `document.querySelector('[data-collection-id="${id}"]')`;
    const click = id => run(bookmark(id) + '.click()');
    const checked = (id, pressed) => run(`((btn) => !!btn && !btn.disabled &&
        btn.getAttribute('aria-pressed') === '${pressed}')(${bookmark(id)})`);
    await until(() => checked('TR:1', false), 'Search collection controls');
    await click('TR:1');
    await until(() => edits.length === 1 && checked('TR:1', false), 'rejected collect');
    const diagnostics = await run('window.api.diagnostics.report()');
    const failed = JSON.parse(diagnostics.text).sessions.at(-1).events.find(e => e.event === 'Collection change unconfirmed');
    assert.equal(failed.reason, 'access denied');
    assert.equal(failed.requests, 1);
    assert.doesNotMatch(diagnostics.text, /TR:|Liked Song|NO_ENTITLEMENTS/);
    await click('TR:1');
    await until(() => checked('TR:1', true), 'collect song');
    await click('AL:20');
    await until(() => checked('AL:20', true), 'collect album');
    await run("renderPage('library')");
    await tab('albums');
    const numberedSongs = () => run(`[...document.querySelectorAll('.lv-album-detail .lv-row')].map(row =>
        [row.dataset.id, row.querySelector('.lv-track-number')?.textContent])`);
    await until(async () => (await numberedSongs())[0]?.[1] === '1', 'album order without starting playback');
    assert.deepEqual(await numberedSongs(), [['TR:21', '1'], ['TR:20', '2']]);
    await checkNamesakes();
    assert.match(await contents(), /New Artist/);
    await run(`document.querySelector('.lv-member[data-id="AR:20"]').click()`);
    assert.ok(await checked('TR:20', true));
    await run("document.querySelector('.lv-banner button').click()");
    const topSong = id => `document.querySelector('#library-artist [data-collection-id="${id}"]')`;
    const savedSong = (id, state) => run(`((b) => !!b && !b.disabled &&
        b.getAttribute('aria-pressed') === '${state}')(${topSong(id)})`);
    await until(() => savedSong('TR:20', true), 'track collected through its album');
    assert.ok(await savedSong('TR:30', false), 'different recording with the same name');
    await run(topSong('TR:20') + '.click()');
    await run("document.querySelector('.lv-collection-dialog .stream-dialog-primary').click()");
    await until(() => savedSong('TR:20', false), 'remove one album track');
    assert.ok(await savedSong('TR:21', true));
    assert.ok(await savedSong('AL:20', 'mixed'));
    await run(topSong('TR:20') + '.click()');
    await until(() => savedSong('TR:20', true), 'recollect track from artist page');
    assert.ok(await savedSong('AL:20', true));
    await run("document.getElementById('catalog-back').click()");
    assert.deepEqual(artistRequests.splice(0), ['AR:20']);
    await tab('songs');
    assert.match(await contents(), /First track/);
    await click('TR:1');
    await run("document.querySelector('.lv-collection-dialog .stream-dialog-primary').click()");
    await until(() => run('!' + bookmark('TR:1')), 'remove saved song');
    await tab('albums');
    await until(() => checked('AL:20', true), 'album in Library');
    await run(`document.querySelector('.lv-albums [data-id="AL:10"]').click()`);
    assert.doesNotMatch(await contents(), /First track|Second track/);
    await run(`document.querySelector('.lv-albums [data-id="AL:20"]').click()`);
    assert.ok(await checked('TR:20', true));
    assert.ok(await checked('TR:21', true));
    assert.deepEqual(await numberedSongs(), [['TR:21', '1'], ['TR:20', '2']]);
    assert.equal(albumLookups, 1, 'changing which tracks are collected should keep the cached order');
    await click('AL:20');
    await run("document.querySelector('.lv-collection-dialog .stream-dialog-primary').click()");
    await until(() => run('!' + bookmark('AL:20')), 'remove saved album');
    await tab('songs');
    assert.doesNotMatch(await contents(), /First track|Second track|Liked Song/);
    assert.match(await contents(), /Collected Song/);
    assert.deepEqual(edits, [[true, 'TR:1'], [true, 'TR:1'], [true, 'AL:20'], [false, 'TR:20'], [true, 'TR:20'],
        [false, 'TR:1'], [false, 'AL:20']]);
    assert.equal(added.size, 0);
    assert.equal(saved, 28, 'only the six stale Songs pages need extra reads');
    assert.equal(deletes.length, 3);
    assert.ok(!await run('AppState.playerState.trackToken'));
    await run("renderPage('settings'); document.getElementById('library-sync').click()");
    await until(() => saved > 28, 'manual sync');
    await run("document.getElementById('library-sync').click()");
    await until(() => run("document.getElementById('library-sync-status').textContent.includes('cancelled')"), 'cancellation');
    assert.equal(feedback, 5, 'each removal resolves only its own station and sign');

    // One band name containing "&" should open directly. A collaboration
    // should let the listener choose without changing the playing track.
    const press = id => run(`document.getElementById('${id}').click()`);
    const playing = n => run(`AppState.playerState.trackToken === 'station-song-${n}' &&
        !document.querySelector('audio').paused && document.querySelector('audio').currentTime > 0`);
    const catalog = name => run(`document.querySelector('.catalog-artist-heading h2')?.textContent === '${name}' &&
        !!document.querySelector('#artist-radio') && !!document.querySelector('#search-songs .track-row') &&
        !!document.querySelector('#search-albums .card')`);
    await run("renderPage('library')");
    await tab('albums');
    await run("window.api.content.playItem({ type: 'station', id: '123' })");
    await until(() => playing(1), 'first station song');
    await press('now-playing-artist');
    await until(() => catalog('First & Last'), 'band page from playback bar');
    await press('catalog-back');
    assert.equal(await run("document.querySelector('.lv-album-detail h2').textContent"), 'Test Album');
    assert.ok(await playing(1));
    await press('now-playing-art');
    await run('window.api.player.next()');
    await until(() => playing(2), 'collaboration');
    await press('np-large-artist');
    const guest = `document.querySelector('#playing-artists [data-artist-id="AR:2"]')`;
    await until(() => run(`!!${guest}`), 'collaboration choices');
    assert.deepEqual(artistRequests, ['AR:1']);
    await run(guest + '.click()');
    await until(() => catalog('Guest'), 'guest page from Now Playing');
    await press('catalog-back');
    assert.equal(await run("document.getElementById('np-large-artist').textContent"), 'First & Last feat. Guest');
    await run('window.api.player.next()');
    await until(() => playing(3), 'third song');
    const recent = n => `document.querySelector('.np-history [data-token="station-song-${n}"] button.history-artist')`;
    await until(() => run(`!!${recent(2)}`), 'recent artist link');
    assert.deepEqual(artistRequests, ['AR:1', 'AR:2'], 'no background artist requests');
    await run(recent(2) + '.click()');
    await until(() => run(`!!${guest}`), 'past collaboration choices');
    await run(guest + '.click()');
    await until(() => catalog('Guest'), 'guest from Recently played');
    await press('catalog-back');
    assert.ok(await run('document.activeElement === ' + recent(2)));
    await run(recent(1) + '.click()');
    await until(() => catalog('First & Last'), 'band from Recently played');
    await press('catalog-back');
    await press('np-back-btn');
    assert.equal(await run("document.querySelector('.lv-album-detail h2').textContent"), 'Test Album');
    assert.deepEqual(artistRequests, ['AR:1', 'AR:2', 'AR:2', 'AR:1']);
    assert.ok(await playing(3));
    // Drive real media-element endings on a playlist that crosses albums,
    // includes a duplicate recording, and is interrupted by Up next.
    assert.equal(playlistReads, 0, 'sync and playlist cards do not fetch playlist contents');
    await run("window.api.settings.afterPlayback('return')");
    await run('window.api.content.playShuffle()');
    await until(() => run("AppState.playerState.shuffleMix?.name === 'Morning'"), 'weighted mix');
    await tab('playlists');
    await run("document.querySelector('.lv-playlist').click()");
    await until(() => run("document.querySelectorAll('#album-tracks .album-row').length === 6"), 'saved playlist');
    assert.equal(playlistReads, 1);
    assert.equal(playlistStarts.length, 0);
    assert.equal(await run("document.querySelectorAll('.album-track:disabled').length"), 2);
    const slot = index => "document.querySelector('#album-tracks [data-index=\"" + index + "\"]')";
    const selected = index => run(slot(index) + "?.classList.contains('is-current') && AppState.playerState.albumIndex === " + index);
    const end = async () => {
        await until(() => run("!document.querySelector('audio').paused && document.querySelector('audio').currentTime > 0 && Number.isFinite(document.querySelector('audio').duration)"),
            'seekable silent fixture');
        await run("document.querySelector('audio').currentTime = document.querySelector('audio').duration - 0.12");
    };
    await run(slot(2) + ".querySelector('.album-track').click()");
    await until(() => selected(2), 'duplicate at its second position');
    await press('album-repeat');
    await until(() => run("AppState.playerState.albumRepeat"), 'repeat on');
    await press('album-repeat');
    await until(() => run("!AppState.playerState.albumRepeat"), 'repeat off');
    await run(slot(1) + ".querySelector('.queue-add').click()");
    await until(() => run(slot(1) + ".querySelector('.queue-add').getAttribute('aria-pressed') === 'true'"), 'queue check');
    await end();
    await until(() => run("AppState.playerState.onDemandSource === 'queue'"), 'queued song');
    assert.equal(await run("document.querySelectorAll('#album-tracks .is-current').length"), 0);
    for (const index of [5, 0, 1]) {
        await end();
        await until(() => selected(index), 'playlist slot ' + index);
    }
    await end();
    await until(() => run("AppState.playerState.shuffleMix?.name === 'Morning'"), 'mix return');
    assert.deepEqual(playlistStarts, ['TR:91', 'TR:92', 'TR:94', 'TR:91', 'TR:92']);
    assert.deepEqual(playlistEnds, ['AL:51', 'AL:52', 'AL:54', 'AL:51', 'AL:52']);
    await press('album-shuffle');
    const seen = [];
    for (let n = 0; n < 4; n++) {
        await until(() => run("AppState.playerState.trackToken === 'playlist-" + (n + 6) + "' && AppState.playerState.albumShuffle"),
            'shuffled song ' + n);
        const index = await run('AppState.playerState.albumIndex');
        assert.ok(await selected(index));
        seen.push(index);
        await end();
    }
    await until(() => run("AppState.playerState.shuffleMix?.name === 'Morning'"), 'mix return after shuffle');
    assert.deepEqual(seen.sort(), [0, 1, 2, 5]);
    assert.equal(playlistReads, 1);
    await press('album-back');
    assert.ok(await run("document.activeElement.matches('.lv-playlist')"));
    console.log('Library smoke passed with local fixtures.');
}).then(() => finish(0), error => { console.error(error); finish(1); });

function finish(code) {
    clearTimeout(timeout);
    for (const win of BrowserWindow.getAllWindows()) win.destroy();
    fs.rmSync(directory, { force: true, recursive: true, maxRetries: 3 });
    app.exit(code);
}
