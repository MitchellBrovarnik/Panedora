const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { LibrarySync } = require('../library-sync');
const { readLibrary } = require('../library-reader');

const song = { id: 'TR:1', name: 'First' };
const other = { id: 'TR:2', name: 'Second' };

async function fixture(t) {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'panedora-sync-'));
    t.after(() => fs.rm(directory, { force: true, recursive: true }));
    const api = { isAuthenticated: () => true, hasPremiumAccess: () => true };
    const changes = [];
    const options = { api, directory, premium: true, listenerId: '190', account: 'listener:190',
        publish: update => changes.push(update) };
    return { api, changes, options, last: () => changes.filter(c => c.library).at(-1).library };
}

test('album order is a lazy, shared metadata request and never restores a removed song', async t => {
    const { api, options, last } = await fixture(t);
    const album = { id: 'AL:1', trackCount: 3 };
    const sync = new LibrarySync({ ...options, read: async (_, c) => {
        c.onCollection('albums', [album]);
        c.onCollection('songs', [song, other]);
        return { complete: true };
    } });
    const response = Promise.withResolvers(), calls = [];
    api.request = (route, data, opts) => {
        calls.push([route, data, opts.background]);
        return response.promise;
    };
    await sync.open();
    await sync.pending;
    for (const id of [null, 'AL:2', 'TR:1', ['AL:1']]) await sync.loadAlbumOrder(id);
    api.hasPremiumAccess = () => false;
    await sync.loadAlbumOrder(album.id);
    api.hasPremiumAccess = () => true;
    assert.deepEqual(calls, []);
    const first = sync.loadAlbumOrder(album.id);
    const second = sync.loadAlbumOrder(album.id);
    assert.deepEqual(calls, [['/v4/catalog/annotateObjects', { pandoraIds: [album.id], annotateAlbumTracks: false }, true]]);
    sync.store.applyCollectionChange({ lists: { albums: [album], songs: [other] }, versions: {}, target: 'songs' }, false);
    const tracks = [song.id, 'TR:9', other.id];
    response.resolve({ annotations: { [album.id]: { tracks, trackToken: 'secret' } } });
    await Promise.all([first, second]);
    assert.deepEqual(last().albums, [{ ...album, trackIds: tracks }]);
    assert.deepEqual(last().songs, [other]);
    await sync.loadAlbumOrder(album.id);
    assert.equal(calls.length, 1);
    // Finish the pending cache write before the fixture removes its directory.
    await sync.close();
    const { saved } = JSON.parse(await fs.readFile(sync.store.file, 'utf8'));
    assert.deepEqual(saved.albums[0].trackIds, tracks);
    assert.deepEqual(saved.songs, [other]);
});

test('a failed, cross-account or late album lookup cannot replace the library', async t => {
    const { api, options, last, changes } = await fixture(t);
    const album = { id: 'AL:1', trackCount: 2 };
    const sync = new LibrarySync({ ...options, read: async (_, c) => {
        c.onCollection('albums', [album]);
        return { complete: true };
    } });
    await sync.open();
    await sync.pending;
    const length = changes.length;
    const tracks = [song.id, other.id];
    for (const reply of [{ status: 503 }, { listenerId: 'other', 'AL:1': { tracks } },
        { 'AL:1': { tracks: [song.id] } }, { 'AL:1': { tracks, pandoraId: 'AL:2' } }]) {
        api.request = async () => reply;
        await sync.loadAlbumOrder(album.id);
        assert.deepEqual(last().albums, [album]);
    }
    const gate = Promise.withResolvers();
    let optionsUsed;
    api.request = async (_, __, opts) => { optionsUsed = opts; return gate.promise; };
    const pending = sync.loadAlbumOrder(album.id);
    await sync.close();
    assert.equal(optionsUsed.signal.aborted, true);
    gate.resolve({ 'AL:1': { tracks } });
    await pending;
    assert.equal(changes.length, length);
});

test('an album edit reports a conflict if a newer sync reversed it or left the album partial', async t => {
    const id = 'AL:1';
    await Promise.all([[], [{ id }], [{ id, partial: true }]].map(async latest => {
        const { api, options, last } = await fixture(t);
        const adding = !latest.length || !!latest[0].partial;
        let imports = 0, writes = 0;
        const sync = new LibrarySync({ ...options, read: async (_, c) => {
            if (++imports === 1) c.onCollection('albums', adding ? [] : [{ id }], '1');
            else c.onCollection('albums', latest, '3');
            return { complete: true };
        } });
        await sync.open();
        await sync.pending;
        const album = { pandoraId: id, trackCount: 1, collectedTrackCount: 1 };
        const track = { pandoraId: song.id, albumPandoraId: id };
        api.request = async (route, body) => {
            if (route.endsWith('Item')) {
                writes++;
                return { version: 2, [adding ? 'added' : 'removed']: [album, track] };
            }
            const type = body.request.typePrefixes[0];
            if (type === 'AR') {
                // The edit already read Albums at version 2 and is waiting on Artists.
                sync.start();
                await sync.pending;
            }
            const items = adding && type === 'AL' ? [album] : adding && type === 'TR' ? [track] : [];
            return { items, totalCount: items.length, version: 2 };
        };
        const result = await sync.setCollected(id, adding);
        assert.equal(writes, 1);
        assert.equal(imports, 2);
        assert.deepEqual(last().albums, latest);
        assert.equal(result.success, false);
        assert.ok(result.error);
        await sync.close();
    }));
});

test('one automatic import per account, disk-only startup, then an explicit refresh', async t => {
    const { api, options, changes, last } = await fixture(t);
    let requests = 0;
    api.request = async (endpoint, body, { background }) => {
        requests++;
        assert.equal(background, true);
        if (endpoint.endsWith('/getStations')) return {
            stations: [{ stationId: '88' }, { stationId: '99' }], totalStations: 2 };
        if (endpoint.endsWith('/getStationFeedback')) return {
            total: 1, feedback: [{ musicId: body.positive ? 'S1' : 'S2', stationId: body.stationId,
                trackToken: 'do-not-forward', feedbackId: 'private-feedback' }] };
        const id = (body.request.typePrefixes?.[0] || 'PL') + ':42';
        return { totalCount: 1, items: [{ pandoraId: id, name: 'Saved', authToken: 'do-not-forward' }] };
    };
    options.read = (client, params) => readLibrary(client, { ...params, delayMs: 0 });
    const first = new LibrarySync(options);
    await first.open();
    assert.equal(first.start(), false);
    await first.pending;
    assert.equal(requests, 9);
    assert.ok(last().lastSync);
    assert.deepEqual(last().liked[0].stationIds, ['88', '99']);
    assert.deepEqual(last().disliked[0].stationIds, ['88', '99']);
    assert.equal(last().songs[0].id, 'TR:42');
    assert.equal(last().playlists[0].id, 'PL:42');
    assert.doesNotMatch(JSON.stringify(changes), /do-not-forward|private-feedback/);
    await first.close();
    const fresh = new LibrarySync(options);
    await fresh.open();
    assert.equal(requests, 9);
    assert.equal(last().liked[0].id, 'TR:1');
    assert.equal(fresh.start(), true);
    await fresh.pending;
    assert.equal(requests, 18);
    await fresh.close();
});

test('manual sync upgrades name-only caches, preserves sparse IDs and accepts later corrections per release and song', async t => {
    const { api, options, last } = await fixture(t);
    let version = 1, requests = 0;
    api.request = async (endpoint, body) => {
        ++requests;
        if (endpoint.endsWith('/getStations')) return { stations: [], totalStations: 0 };
        const type = body.request.typePrefixes?.[0];
        if (!type) return { totalCount: 0 };
        const items = [1, 2].map(n => {
            const pandoraId = type + ':' + n;
            if (type === 'AR') return { pandoraId, name: 'Echo' };
            const row = { pandoraId, artistName: 'Echo' };
            if (version === 2) row.artistPandoraId = 'AR:' + n;
            if (version === 3 && type === 'AL') row.pandoraId = 'invalid';
            if (version === 4 && n === 2) row.artistId = 'AR:1';
            return row;
        });
        return { version, totalCount: 2, items: version === 3 ? items.reverse() : items };
    };
    options.read = (client, params) => readLibrary(client, { ...params, delayMs: 0 });
    const check = expected => {
        assert.equal(last().artists.length, 2);
        for (const rows of [last().songs, last().albums]) {
            assert.deepEqual(rows.slice().sort((a, b) => a.id.localeCompare(b.id)).map(row => row.artistId), expected);
        }
    };
    const first = new LibrarySync(options);
    await first.open();
    await first.pending;
    check([undefined, undefined]);
    await first.close();
    const sync = new LibrarySync(options);
    await sync.open();
    assert.equal(requests, 5);
    for (version of [2, 3, 4]) {
        assert.equal(sync.start(), true);
        await sync.pending;
        check(['AR:1', version === 4 ? 'AR:1' : 'AR:2']);
    }
    await sync.close();
    const restored = new LibrarySync(options);
    await restored.open();
    check(['AR:1', 'AR:1']);
    assert.equal(requests, 20);
    await restored.close();
});

test('concurrent rating and undo beat an older page, including across reload', async t => {
    const { options, last } = await fixture(t);
    const started = Promise.withResolvers(), gate = Promise.withResolvers();
    options.read = async (_, callbacks) => {
        started.resolve();
        await gate.promise;
        callbacks.onStation('1', [{ ...song, positive: true }, { ...other, positive: false }]);
        callbacks.onStation('2', [{ ...song, positive: true }]);
        return { complete: true };
    };
    const sync = new LibrarySync(options);
    await sync.open();
    await started.promise;
    sync.rate('1', song, false);
    sync.rate('1', other, null);
    assert.equal(last().disliked[0].id, 'TR:1');
    gate.resolve();
    await sync.pending;
    await sync.close();
    const fresh = new LibrarySync(options);
    await fresh.open();
    assert.deepEqual(last().liked.map(r => r.stationIds), [['2']]);
    assert.deepEqual(last().disliked.map(r => r.stationIds), [['1']]);
    assert.equal(last().disliked[0].id, 'TR:1');
    await fresh.close();
});

test('sync keeps live Shuffle and Thumbprint ratings while clearing empty or removed stations', async t => {
    const { options, api, last } = await fixture(t);
    options.premium = false;
    api.hasPremiumAccess = () => false;
    const stations = [{ stationId: '11', stationType: 'QUICKMIX' }, { stationId: '12', isThumbprint: true },
        { stationId: '13' }, { stationId: '14' }];
    const feedback = [];
    api.request = async (endpoint, body) => {
        if (endpoint.endsWith('/getStations')) return { totalStations: stations.length, stations };
        feedback.push(body.stationId);
        return { total: 0, feedback: [] };
    };
    options.read = (client, params) => readLibrary(client, { ...params, delayMs: 0 });
    const sync = new LibrarySync(options);
    await sync.open();
    await sync.pending;
    sync.rate('11', song, true);
    sync.rate('12', other, false);
    sync.rate('13', song, true);
    sync.rate('14', other, false);
    assert.deepEqual(last().liked[0].stationIds, ['11', '13']);
    assert.deepEqual(last().disliked[0].stationIds, ['12', '14']);
    stations.pop();
    assert.equal(sync.start(), true);
    await sync.pending;
    await sync.close();
    const fresh = new LibrarySync(options);
    await fresh.open();
    assert.deepEqual(feedback, ['13', '13', '14', '14', '13', '13']);
    assert.deepEqual(last().liked, [{ ...song, positive: true, stationIds: ['11'] }]);
    assert.deepEqual(last().disliked, [{ ...other, positive: false, stationIds: ['12'] }]);
    await fresh.close();
});

test('a successful thumb write clears the save warning after retrying earlier changes', async t => {
    const { options, changes } = await fixture(t);
    const sync = new LibrarySync({ ...options, read: async () => ({ complete: true }) });
    await sync.open();
    await sync.pending;
    const failure = t.mock.method(fs, 'rename', async () => { throw new Error('temporary lock'); });
    sync.rate('1', song, true);
    assert.equal(await sync.store.flush(), false);
    assert.match(changes.at(-1).status.error, /could not save/);
    failure.mock.restore();
    sync.rate('1', other, false);
    assert.equal(await sync.store.flush(), true);
    assert.equal(changes.at(-1).status.error, null);
    await sync.close();
    const cache = JSON.parse(await fs.readFile(sync.store.file, 'utf8'));
    assert.deepEqual(cache.stations['1'], [{ ...song, positive: true }, { ...other, positive: false }]);
});

test('cancelling preserves verified rows, rejects stale callbacks and requires a manual retry', async t => {
    const { options, changes, last } = await fixture(t);
    const started = Promise.withResolvers();
    let runs = 0;
    options.read = async (_, callbacks) => {
        runs++;
        callbacks.onCollection('songs', [song]);
        started.resolve();
        await new Promise(resolve => callbacks.signal.addEventListener('abort', resolve));
        callbacks.onCollection('songs', [other]);
        return { complete: true };
    };
    const sync = new LibrarySync(options);
    await sync.open();
    await started.promise;
    assert.equal(sync.cancel(), true);
    assert.equal(sync.cancel(), false);
    await sync.pending;
    assert.match(changes.at(-1).status.error, /cancelled/);
    assert.equal(last().lastSync, null);
    sync.rate('1', song, true);
    assert.equal(await sync.store.flush(), true);
    assert.match(changes.at(-1).status.error, /cancelled/);
    await sync.close();
    const next = new LibrarySync(options);
    await next.open();
    assert.deepEqual(last().songs, [song]);
    assert.equal(runs, 1);
    await next.close();
});

test('logout retires in-flight callbacks and a new listener never sees the previous snapshot', async t => {
    const { options, changes, last } = await fixture(t);
    const gate = Promise.withResolvers(), started = Promise.withResolvers();
    options.read = async (_, c) => {
        c.onCollection('songs', [song]);
        started.resolve();
        await gate.promise;
        c.progress({ stage: 'obsolete' });
        c.onStation('1', [{ ...other, positive: true }]);
        return { complete: true };
    };
    const first = new LibrarySync(options);
    await first.open();
    await started.promise;
    await first.close();
    const second = new LibrarySync({ ...options, account: 'listener:999', listenerId: '999',
        read: async () => { throw new Error('private-service-error'); } });
    await second.open();
    await second.pending;
    const count = changes.length;
    first.rate('1', other, true);
    gate.resolve();
    await first.pending;
    assert.equal(changes.length, count);
    assert.deepEqual(last().songs, []);
    assert.deepEqual(last().liked, []);
    assert.doesNotMatch(changes.at(-1).status.error, /private-service-error/);
    await second.close();
});

test('an unreadable file never starts a new import or masks a disk error as success', async t => {
    const { options, changes } = await fixture(t);
    const sync = new LibrarySync(options);
    await fs.mkdir(sync.store.file, { recursive: true });
    await sync.open();
    assert.equal(sync.start(), false);
    assert.equal(changes.at(-1).status.unavailable, true);
    await sync.close();
});
