const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { LibraryStore } = require('../library-store');

const account = 'listener@example.invalid';
const song = { id: 'TR:1', name: 'Rain', artist: 'Cloud', album: 'Water', duration: 120 };
const up = { ...song, positive: true };
const down = { ...song, positive: false };
const empty = { artists: [], albums: [], songs: [], playlists: [], liked: [], disliked: [], lastSync: null, attempted: false };

async function profile(t) {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'panedora-library-'));
    const sessions = [];
    t.after(async () => {
        await Promise.all(sessions.map(store => store.close()));
        await fs.rm(directory, { recursive: true, force: true });
    });
    function create(owner = account, premium = true) {
        const store = new LibraryStore({ directory, account: owner, premium });
        sessions.push(store);
        return store;
    }
    async function open(...args) {
        const store = create(...args);
        await store.load();
        return store;
    }
    return { create, open };
}

test('album edits keep each track’s own artist through sparse reads, stale syncs and removal', async t => {
    const { open } = await profile(t);
    const store = await open();
    const album = { id: 'AL:1', artistId: 'AR:9' };
    const tracks = [{ ...song, artistId: 'AR:1' }, { ...song, id: 'TR:2', artistId: 'AR:2' }];
    store.begin();
    assert.ok(store.applyCollectionChange({ target: 'albums', version: '5', versions: {}, confirmed: album, tracks,
        lists: { albums: [{ id: album.id }], songs: [song, { id: 'TR:2' }] } }, true));
    store.collection('songs', [{ ...song, artistId: 'AR:9' }], '4');
    store.collection('albums', [], '4');
    assert.deepEqual(store.snapshot().songs.map(row => row.artistId), ['AR:1', 'AR:2']);
    assert.equal(store.snapshot().albums[0].artistId, 'AR:9');
    store.finish(true);
    assert.ok(store.applyCollectionChange({ target: 'albums', version: '6', versions: {}, confirmed: album,
        tracks, lists: {} }, false));
    store.begin();
    store.collection('songs', [song, { id: 'TR:2', artistId: ['AR:2'] }], '7');
    store.collection('albums', [{ id: album.id, artistId: 'AR:bad' }], '7');
    store.finish(true);
    await store.close();
    const restored = await open();
    assert.deepEqual(restored.snapshot().songs, [song, { id: 'TR:2' }]);
    assert.deepEqual(restored.snapshot().albums, [{ id: album.id }]);
});

test('album order survives song edits and restart only for that album and account', async t => {
    const { open } = await profile(t);
    const store = await open();
    const album = { id: 'AL:2', name: 'Water', trackCount: 3, partial: true };
    const order = ['TR:9', song.id, 'TR:4'];
    store.begin();
    store.collection('albums', [album]);
    for (const invalid of [[song.id], ['TR:9', 'AL:3', 'TR:4'], ['TR:9', { trackToken: 'secret' }, 'TR:4']]) {
        assert.equal(store.cacheAlbumOrder(album.id, invalid), false);
    }
    assert.ok(store.cacheAlbumOrder(album.id, [...order]));
    store.snapshot().albums[0].trackIds.reverse();
    for (const adding of [true, false]) {
        store.applyCollectionChange({ lists: { songs: adding ? [song] : [], albums: [album] },
            target: 'songs', versions: {} }, adding);
        assert.deepEqual(store.snapshot().albums[0].trackIds, order);
    }
    store.finish(true);
    await store.close();
    const again = await open();
    assert.deepEqual(again.snapshot().albums[0].trackIds, order);
    assert.deepEqual((await open('someone else')).snapshot().albums, []);
    again.begin();
    again.collection('albums', [album]);
    assert.deepEqual(again.snapshot().albums[0].trackIds, order);
    again.collection('albums', [{ ...album, trackIds: order.toReversed() }]);
    assert.deepEqual(again.snapshot().albums[0].trackIds, order.toReversed());
    again.collection('albums', [{ ...album, trackCount: 4, trackIds: [song.id] }]);
    assert.ok(again.needsAlbumOrder(album.id), 'a changed total invalidates the old order');
    again.collection('albums', []);
    assert.equal(again.cacheAlbumOrder(album.id, order), false);
    again.collection('albums', [album]);
    assert.ok(again.needsAlbumOrder(album.id), 'removal cleared its cached order');
});

test('confirmed album and track changes survive older sync pages before and after reopening', async t => {
    const { open } = await profile(t);
    const album = { id: 'AL:2' };
    const track = { ...song, albumId: album.id };
    for (const adding of [true, false]) {
        const owner = 'listener-' + adding;
        const store = await open(owner);
        const before = { songs: adding ? [] : [track], albums: adding ? [] : [album] };
        const after = { songs: adding ? [track] : [], albums: adding ? [album] : [] };
        function staleSync(session) {
            session.begin();
            for (const category of ['albums', 'songs']) session.collection(category, before[category], '9007199254740992');
            session.finish(true);
        }
        staleSync(store);
        // The album list refreshed, but Songs failed. Only the confirmed track delta is available.
        assert.ok(store.applyCollectionChange({ target: 'albums', version: '9007199254740993',
            lists: { albums: after.albums }, versions: {}, tracks: [track] }, adding));
        staleSync(store);
        assert.deepEqual(store.snapshot().songs, after.songs);
        await store.close();
        const next = await open(owner);
        staleSync(next);
        assert.deepEqual(next.snapshot().songs, after.songs);
        assert.deepEqual(next.snapshot().albums, after.albums);
    }
});

test('the initial import still supplies unrelated songs when a newer write confirms only a delta', async t => {
    const { open } = await profile(t);
    const store = await open();
    store.begin();
    store.applyCollectionChange({ target: 'songs', confirmed: song, lists: {}, versions: {}, version: 2 }, true);
    const other = { id: 'TR:99' };
    store.collection('songs', [other], '1');
    store.finish(true);
    assert.deepEqual(store.snapshot().songs, [song, other]);
    store.begin();
    store.collection('songs', [other], '1');
    store.finish(true);
    assert.deepEqual(store.snapshot().songs, [song, other]);
});

test('a newer complete Songs list supersedes a failed refresh even after reversing the edit mid-sync', async t => {
    const { open } = await profile(t);
    for (const adding of [true, false]) {
        for (const reverse of [false, true]) {
            const store = await open('listener-' + adding + '-' + reverse);
            const before = adding ? [] : [song];
            store.begin();
            store.collection('songs', before, '1');
            store.finish(true);
            store.begin();
            store.applyCollectionChange({ target: 'songs', confirmed: song, lists: {}, versions: {}, version: 2 }, adding);
            assert.deepEqual(store.snapshot().songs, adding ? [song] : []);
            if (reverse) {
                store.applyCollectionChange({ target: 'songs', lists: { songs: before }, versions: { songs: '3' } }, !adding);
                assert.deepEqual(store.snapshot().songs, before);
            }
            const latest = [...before, { id: 'TR:9' }];
            store.collection('songs', latest, '4');
            store.finish(true);
            assert.deepEqual(store.snapshot().songs, latest);
        }
    }
});

test('only safe metadata is persisted or returned, including after a new launch', async t => {
    const { open } = await profile(t);
    const store = await open();
    assert.deepEqual(store.snapshot(), empty);
    store.begin();
    const privateFields = {
        audioURL: 'https://audio.invalid/private', trackToken: 'private', feedbackId: 'private',
        credentials: { email: account }, annotations: { authToken: 'private' }
    };
    const record = { ...song, albumId: 'AL:2', addedTime: 1700000000000 };
    store.collection('songs', [{ ...record, ...privateFields, image: 'http://images.invalid/r.jpg?signature=private#private' }]);
    store.collection('artists', [{ id: 'AR:5', name: ' Cloud ', image: 'file:///private' }]);
    store.collection('albums', [{ id: 'AL:2', name: 'Water', trackCount: 10, image: 'https://user:private@images.invalid/' }]);
    store.collection('playlists', [{ id: 'PL:9:3', name: 'Weather', trackCount: 0,
        image: 'https://dyn-images.p-cdn.com/?l=a%2Fb&w=500&h=500&auth=private' }]);
    store.station(3, [{ ...up, ...privateFields, image: 'javascript:private', stationIds: ['private'] }]);
    store.finish(true);
    const snapshot = store.snapshot();
    assert.ok(snapshot.lastSync > 0);
    assert.deepEqual(snapshot, {
        attempted: true, lastSync: snapshot.lastSync,
        songs: [{ ...record, image: 'https://images.invalid/r.jpg' }],
        artists: [{ id: 'AR:5', name: 'Cloud' }], albums: [{ id: 'AL:2', name: 'Water', trackCount: 10 }],
        playlists: [{ id: 'PL:9:3', name: 'Weather', trackCount: 0, image: 'https://dyn-images.p-cdn.com/?l=a%2Fb&w=500&h=500' }],
        liked: [{ ...up, stationIds: ['3'] }], disliked: []
    });
    snapshot.songs[0].name = 'private';
    snapshot.liked[0].stationIds.push('private');
    const expected = store.snapshot();
    assert.equal(await store.close(), true);
    const file = await fs.readFile(store.file, 'utf8');
    assert.doesNotMatch(file + path.basename(store.file), /@example|private|credentials|trackToken|feedbackId|audioURL/);
    if (process.platform !== 'win32') assert.equal((await fs.stat(store.file)).mode & 0o077, 0);
    // The on-disk data is also untrusted input.
    const data = JSON.parse(file);
    Object.assign(data.saved.songs[0], privateFields);
    Object.assign(data.stations['3'][0], privateFields);
    await fs.writeFile(store.file, JSON.stringify(data));
    assert.deepEqual((await open('  LISTENER@example.invalid ')).snapshot(), expected);
});

test('sign-out detaches the old session, checks cache ownership, and keeps Premium lists hidden on Plus', async t => {
    const { open, create } = await profile(t);
    for (const invalid of [undefined, ' ', null, {}]) {
        assert.throws(() => new LibraryStore({ directory: '.', account: invalid }), /listener/);
    }
    const initial = await open();
    initial.begin();
    initial.collection('songs', [song]);
    initial.station('radio', [up]);
    initial.finish(true);
    const closing = initial.close();
    assert.deepEqual(initial.snapshot(), empty);
    assert.equal(initial.begin(), false);
    assert.equal(initial.rate('radio', song, null), false);
    await closing;
    const other = create('another@example.invalid');
    assert.notEqual(other.file, initial.file);
    await fs.copyFile(initial.file, other.file);
    await other.load();
    assert.deepEqual(other.snapshot(), empty);
    const plus = await open(account, false);
    assert.deepEqual(plus.snapshot().songs, []);
    assert.equal(plus.snapshot().liked.length, 1);
    plus.begin();
    assert.equal(plus.collection('songs', []), false);
    plus.station('radio', [down]);
    plus.finish(true);
    const premium = await open();
    assert.deepEqual(premium.snapshot().songs, [song]);
    assert.deepEqual(premium.snapshot().disliked, [{ ...down, stationIds: ['radio'] }]);
    assert.deepEqual(other.snapshot(), empty);
});

test('an interrupted first attempt is remembered, partial reads keep prior sections and last successful timestamp', async t => {
    const { open } = await profile(t);
    const started = await open();
    assert.equal(started.begin(), true);
    assert.equal(await started.flush(), true);
    const store = await open();
    assert.deepEqual(store.snapshot(), { ...empty, attempted: true });
    store.begin();
    store.collection('songs', [song]);
    store.collection('artists', [{ id: 'AR:5' }]);
    store.station('a', [up]);
    store.station('b', [down]);
    store.finish(true);
    const saved = store.snapshot();
    store.begin();
    assert.equal(store.collection('songs', [song, { id: 'AL:2' }]), false);
    assert.equal(store.collection('artists', null), false);
    assert.equal(store.station('a', [down, { id: 'TR:8' }]), false);
    assert.equal(store.station('b', null), false);
    assert.equal(store.prune(['a', null]), false);
    assert.deepEqual(store.snapshot(), saved);
    store.collection('artists', []);
    store.station('a', []);
    store.finish(false);
    assert.equal(store.station('b', []), false);
    const restarted = await open();
    assert.deepEqual(restarted.snapshot(), { ...saved, liked: [], artists: [] });
    restarted.begin();
    restarted.prune([]);
    restarted.finish(true);
    assert.deepEqual(restarted.snapshot().disliked, []);
});

test('ratings group by recording and direction without losing station-specific changes', async t => {
    const { open } = await profile(t);
    const store = await open();
    store.begin();
    store.station('a', [up, up, down]);
    store.station('b', [up]);
    store.station('c', [down]);
    store.finish(true);
    assert.deepEqual(store.snapshot().liked, [{ ...up, stationIds: ['a', 'b'] }]);
    assert.deepEqual(store.snapshot().disliked, [{ ...down, stationIds: ['a', 'c'] }]);
    assert.equal(store.rate('a', song, false), true);
    assert.equal(store.rate('c', song, null), true);
    assert.equal(store.rate('b', song, undefined), false);
    assert.equal(store.rate('b', { id: 'token' }, false), false);
    const restored = await open();
    assert.deepEqual(restored.snapshot().liked, [{ ...up, stationIds: ['b'] }]);
    assert.deepEqual(restored.snapshot().disliked, [{ ...down, stationIds: ['a'] }]);
});

test('confirmed ratings and undos survive stale imports and pruning, then yield to a later manual sync', async t => {
    const { open } = await profile(t);
    const store = await open();
    store.begin();
    store.rate('a', song, true);
    store.rate('a', song, false);
    store.rate('a', { id: 'TR:2' }, null);
    store.rate('new', song, true);
    assert.equal(store.begin(), false);
    store.prune(['a']);
    store.station('a', [up, { id: 'TR:2', positive: true }]);
    store.finish(true);
    assert.deepEqual(store.snapshot().liked, [{ ...up, stationIds: ['new'] }]);
    assert.deepEqual(store.snapshot().disliked, [{ ...down, stationIds: ['a'] }]);
    store.begin();
    store.prune(['a']);
    store.station('a', [up]);
    store.finish(true);
    assert.deepEqual(store.snapshot().liked, [{ ...up, stationIds: ['a'] }]);
    assert.deepEqual(store.snapshot().disliked, []);
});

test('a thumb changed while disk is loading wins over the old copy without losing other ratings', async t => {
    const { open, create } = await profile(t);
    const first = await open();
    first.begin();
    first.station('a', [up, { id: 'TR:2', positive: true }, { id: 'TR:3', positive: true }]);
    first.finish(true);
    const next = create();
    const loading = next.load();
    next.rate('a', song, false);
    next.rate('a', { id: 'TR:2' }, null);
    await Promise.all([loading, next.flush()]);
    const restarted = await open();
    assert.deepEqual(restarted.snapshot().liked, [{ id: 'TR:3', positive: true, stationIds: ['a'] }]);
    assert.deepEqual(restarted.snapshot().disliked, [{ ...down, stationIds: ['a'] }]);
});

test('overlapping writes serialize, coalesce and finish before immediate re-login', async t => {
    const { open } = await profile(t);
    const first = await open();
    const entered = Promise.withResolvers(), release = Promise.withResolvers();
    const rename = fs.rename;
    let writes = 0;
    t.mock.method(fs, 'rename', async (...args) => {
        if (++writes === 1) {
            entered.resolve();
            await release.promise;
        }
        return rename(...args);
    });
    first.begin();
    const one = first.flush();
    await entered.promise;
    first.station('a', [up]);
    const two = first.flush();
    first.rate('a', song, false);
    first.finish(true);
    const signingIn = open();
    release.resolve();
    const [ok, alsoOk, next] = await Promise.all([one, two, signingIn]);
    assert.ok(ok && alsoOk);
    assert.equal(writes, 2);
    assert.deepEqual(next.snapshot().disliked, [{ ...down, stationIds: ['a'] }]);
    assert.equal(first.rate('a', song, true), false);
    await first.flush();
    assert.equal(writes, 2);
});

test('a failed rename leaves the previous cache intact and the latest data retryable', async t => {
    const { open } = await profile(t);
    const store = await open();
    store.rate('radio', song, true);
    assert.equal(await store.flush(), true);
    const previous = await fs.readFile(store.file, 'utf8');
    const rename = t.mock.method(fs, 'rename', async () => { throw new Error('locked'); });
    store.rate('radio', song, false);
    assert.equal(await store.flush(), false);
    assert.equal(await fs.readFile(store.file, 'utf8'), previous);
    assert.deepEqual(await fs.readdir(path.dirname(store.file)), [path.basename(store.file)]);
    rename.mock.restore();
    assert.equal(await store.flush(), true);
    assert.deepEqual((await open()).snapshot().disliked, [{ ...down, stationIds: ['radio'] }]);
});

test('temporary read errors cannot wipe an existing library and malformed JSON is recoverable', async t => {
    const { open } = await profile(t);
    const first = await open();
    first.rate('radio', song, true);
    await first.close();
    const blocked = t.mock.method(fs, 'readFile', async () => { throw Object.assign(new Error(), { code: 'EACCES' }); });
    const store = await open();
    blocked.mock.restore();
    assert.equal(await store.load(), false);
    store.rate('radio', song, false);
    assert.equal(await store.flush(), false);
    const reopened = await open();
    assert.equal(reopened.snapshot().liked.length, 1);
    await reopened.close();
    await fs.writeFile(first.file, '{');
    const fresh = await open();
    assert.deepEqual(fresh.snapshot(), empty);
    fresh.begin();
    assert.equal(await fresh.flush(), true);
    assert.equal((await open()).snapshot().attempted, true);
});

test('playlist lookup uses only the current listener’s complete saved list', async t => {
    const { open } = await profile(t);
    const first = await open();
    const row = { id: 'PL:1:2', name: 'List', trackCount: 2 };
    first.begin();
    first.collection('playlists', [row]);
    first.finish(true);
    assert.deepEqual(first.playlist(row.id), row);
    assert.equal(first.playlist([row.id]), undefined);
    assert.equal(first.playlist('TR:1'), undefined);
    await first.close();
    assert.equal(first.playlist(row.id), undefined);
    const other = await open('other@example.invalid');
    assert.equal(other.playlist(row.id), undefined);
    const plus = await open(account, false);
    assert.equal(plus.playlist(row.id), undefined);
    await plus.close();
    const restored = await open();
    assert.deepEqual(restored.playlist(row.id), row);
    restored.begin();
    restored.collection('playlists', []);
    restored.finish(true);
    assert.equal(restored.playlist(row.id), undefined);
});
