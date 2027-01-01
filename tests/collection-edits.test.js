const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { LibrarySync } = require('../library-sync');
const { changeCollection } = require('../library-reader');

const track = { pandoraId: 'TR:10', albumPandoraId: 'AL:1', name: 'One', artistName: 'A' };
const album = { pandoraId: 'AL:1', name: 'Record', artistName: 'A', trackCount: 3 };
const artist = { pandoraId: 'AR:2', name: 'A' };
const extra = [11, 12].map(id => ({ ...track, pandoraId: 'TR:' + id, name: 'Song ' + id }));
const list = items => ({ items, totalCount: items.length, listenerId: '17', version: 100 });
const page = (body, lists) => list(lists[body.request.typePrefixes[0]] || []);

async function setup(t, read = async () => ({ complete: true })) {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'collection-'));
    const api = { isAuthenticated: () => true, hasPremiumAccess: () => true };
    const messages = [];
    const options = { directory, premium: true, account: 'listener:17', listenerId: '17',
        publish: msg => messages.push(msg), api, read };
    const sync = new LibrarySync(options);
    await sync.open();
    t.after(async () => {
        await sync.close();
        await fs.rm(directory, { recursive: true, force: true });
    });
    return { api, sync, messages, options, snapshot: () => sync.store.snapshot() };
}

test('Premium edits target one ID on Pandora, refresh related music and survive a restart during an old sync', async t => {
    const gate = Promise.withResolvers();
    const { api, sync, messages, options, snapshot } = await setup(t, async (_, c) => {
        await gate.promise;
        c.onCollection('songs', [{ id: 'TR:9' }]);
        c.onCollection('albums', []);
        c.onCollection('artists', []);
        c.onCollection('playlists', [{ id: 'PL:1' }]);
        c.onStation('5', []);
        return { complete: true };
    });
    const calls = [];
    const lists = { AL: [{ ...album, artistId: 'AR:2', collectedTrackCount: 2 }],
        AR: [artist, { ...artist, pandoraId: 'AR:3' }], TR: [track, { ...extra[0], artistId: 'AR:3' }] };
    api.request = async (route, body, config) => {
        calls.push([route, body, config.background, config.isCurrent(), !!config.signal]);
        if (route.endsWith('/addItem')) return { version: 100,
            added: [artist, { ...track, artistPandoraId: 'AR:2', audioURL: 'private', trackToken: 'private' }] };
        if (route.endsWith('/removeItem')) return { version: 100, removed: [track] };
        return page(body, lists);
    };
    const saving = sync.setCollected('TR:10', true);
    assert.equal(snapshot().songs.length, 0);
    assert.equal((await sync.setCollected('TR:11', true)).success, false);
    sync.rate('5', { id: 'TR:10', name: 'One' }, true);
    assert.deepEqual(await saving, { success: true });
    assert.equal(snapshot().albums[0].partial, true);
    assert.equal(snapshot().songs[0].albumId, 'AL:1');
    assert.equal(snapshot().artists[0].name, 'A');
    assert.equal(snapshot().liked[0].id, 'TR:10');
    assert.equal(snapshot().lastSync, null);
    gate.resolve();
    await sync.pending;
    assert.deepEqual(snapshot().songs.map(x => x.id), ['TR:10', 'TR:11']);
    assert.deepEqual(snapshot().songs.map(x => x.artistId), ['AR:2', 'AR:3']);
    assert.equal(snapshot().albums[0].artistId, 'AR:2');
    assert.equal(snapshot().albums[0].partial, true);
    assert.equal(snapshot().playlists[0].id, 'PL:1');
    const lastSync = snapshot().lastSync;
    assert.ok(lastSync);
    lists.TR = [extra[0]];
    lists.AL = [];
    assert.deepEqual(await sync.setCollected('TR:10', false), { success: true });
    assert.deepEqual(snapshot().songs.map(x => x.id), ['TR:11']);
    assert.equal(snapshot().songs[0].artistId, 'AR:3');
    assert.equal(snapshot().liked[0].id, 'TR:10');
    assert.equal(snapshot().albums.length, 0);
    assert.equal(snapshot().lastSync, lastSync);
    assert.equal(calls.length, 8);
    for (const [i, method] of [[0, 'addItem'], [4, 'removeItem']]) {
        assert.deepEqual(calls[i], ['/v6/collections/' + method, { request: { pandoraId: 'TR:10' } }, true, true, true]);
        assert.deepEqual(calls.slice(i + 1, i + 4).map(([endpoint, body]) =>
            [endpoint, body.request.typePrefixes]), ['TR', 'AL', 'AR'].map(type => ['/v6/collections/getSortedByTypes', [type]]));
    }
    const expected = snapshot();
    await sync.close();
    assert.doesNotMatch(JSON.stringify(messages) + await fs.readFile(sync.store.file, 'utf8'), /private|trackToken|audioURL/);
    const again = new LibrarySync(options);
    await again.open();
    assert.deepEqual(again.store.snapshot(), expected);
    assert.equal(calls.length, 8);
    await again.close();
});

test('album changes account for tracks added and removed together and a partial album', async t => {
    const { api, sync, snapshot } = await setup(t, async (_, c) => {
        c.onCollection('albums', [{ id: 'AL:1', partial: true }]);
        return { complete: true };
    });
    await sync.pending;
    const writes = [];
    let added;
    api.request = async (route, body) => {
        if (route.endsWith('Item')) {
            writes.push([route, body]);
            added = route.endsWith('/addItem');
            return added ? { added: [extra[1]] } : { removed: [album, track, ...extra] };
        }
        return page(body, added ? { AL: [{ ...album, collectedTrackCount: 3 }], TR: [track, ...extra], AR: [artist] } : {});
    };
    assert.deepEqual(await sync.setCollected('AL:1', true), { success: true });
    assert.equal(snapshot().albums[0].partial, false);
    assert.equal(snapshot().songs.length, 3);
    assert.equal(snapshot().artists.length, 1);
    assert.deepEqual(await sync.setCollected('AL:1', false), { success: true });
    for (const key of ['artists', 'albums', 'songs']) assert.deepEqual(snapshot()[key], []);
    assert.deepEqual(writes, ['addItem', 'removeItem'].map(op => ['/v6/collections/' + op, { request: { pandoraId: 'AL:1' } }]));
});

test('invalid IDs, playlists, Plus, stale removals and malformed edits cannot write', async t => {
    const { sync, api } = await setup(t);
    let calls = 0;
    api.request = async () => { calls++; };
    for (const id of ['AR:1', 'ST:4', 'PL:1:2', 'PL:1', 'S1', 'TR:', 'AL:3a', 'TR:123456789012345678901',
        5, ['TR:9'], null, 'TR:1\n']) assert.equal((await sync.setCollected(id, true)).success, false);
    for (const action of [false, undefined, 1, 'false']) assert.equal((await sync.setCollected('AL:1', action)).success, false);
    api.hasPremiumAccess = () => false;
    assert.equal((await sync.setCollected('TR:10', true)).success, false);
    assert.equal(calls, 0);
});

test('saving a song already in a collected album refreshes the bookmark without another write', async t => {
    const { sync, api, messages } = await setup(t, async (_, c) => {
        c.onCollection('albums', [{ id: 'AL:1', partial: false }]);
        c.onCollection('songs', [{ id: 'TR:10', albumId: 'AL:1', name: 'One' }]);
        return { complete: true };
    });
    await sync.pending;
    let writes = 0;
    api.request = async () => { writes++; };
    const sent = messages.length;
    assert.deepEqual(await sync.setCollected('TR:10', true), { success: true, unchanged: true });
    assert.equal(messages.length, sent + 1);
    assert.equal(messages.at(-1).library.songs[0].id, 'TR:10');
    assert.equal(writes, 0);
});

test('saving a single alongside an album follows the refreshed Songs list, including when it replaces a release', async t => {
    const single = { ...track, pandoraId: 'TR:20', albumPandoraId: 'AL:2', name: 'One (from the soundtrack)' };
    for (const rows of [[single], [single, track]]) {
        const { sync, api, snapshot } = await setup(t, async (_, c) => {
            c.onCollection('albums', [{ id: 'AL:1', partial: false }]);
            c.onCollection('songs', [{ id: 'TR:10', albumId: 'AL:1', name: 'One' }]);
            return { complete: true };
        });
        await sync.pending;
        const writes = [];
        api.request = async (route, body) => {
            if (route.endsWith('Item')) {
                writes.push(body.request.pandoraId);
                return { added: [single], version: 100 };
            }
            return page(body, { TR: rows, AL: [album] });
        };
        assert.deepEqual(await sync.setCollected('TR:20', true), { success: true });
        assert.deepEqual(writes, ['TR:20']);
        assert.deepEqual(snapshot().songs.map(row => row.id).sort(), rows.map(row => row.pandoraId).sort());
    }
});

test('one failed Songs refresh cannot leave a cached album version beside its replacement', async t => {
    const single = { ...track, pandoraId: 'TR:20', albumPandoraId: 'AL:2', name: 'One (Single)' };
    const { sync, api, snapshot, options } = await setup(t, async (_, c) => {
        c.onCollection('songs', [{ id: 'TR:10', albumId: 'AL:1', name: 'One' }], '98');
        return { complete: true };
    });
    await sync.pending;
    let writes = 0, reads = 0;
    api.request = async (route, body) => {
        if (route.endsWith('Item')) {
            writes++;
            return { added: [single], version: 100 };
        }
        if (body.request.typePrefixes[0] === 'TR' && ++reads === 1) throw { status: 503 };
        return page(body, { TR: [single] });
    };
    assert.deepEqual(await sync.setCollected('TR:20', true), { success: true });
    assert.deepEqual(snapshot().songs.map(row => row.id), ['TR:20']);
    await sync.close();
    const next = new LibrarySync(options);
    await next.open();
    assert.deepEqual(next.store.snapshot().songs.map(row => row.id), ['TR:20']);
    await next.close();
    assert.equal(writes, 1);
    assert.equal(reads, 2);
});

test('an explicit replacement checks both IDs before accepting a delayed list', async () => {
    for (const adding of [true, false]) {
        let writes = 0, reads = 0;
        const api = { request: async (route, body) => {
            if (route.endsWith('Item')) {
                writes++;
                return { added: [extra[0]], removed: [track] };
            }
            if (body.request.typePrefixes[0] !== 'TR') return list([]);
            return list(++reads === 1 ? (adding ? [track, extra[0]] : []) : [extra[0]]);
        } };
        const result = await changeCollection(api, { id: adding ? 'TR:11' : 'TR:10', collected: adding, delayMs: 0 });
        assert.equal(writes, 1);
        assert.equal(reads, 2);
        assert.deepEqual(result.lists.songs.map(item => item.id), ['TR:11']);
    }
});

test('only a failed list read can retry once, never the mutation, rate limit or access denial', async () => {
    for (const failure of ['write', 503, 429, 403]) {
        let writes = 0, reads = 0;
        const api = { request: async (route, body) => {
            if (route.endsWith('Item')) {
                writes++;
                if (failure === 'write') throw { status: 503 };
                return { added: [track] };
            }
            if (body.request.typePrefixes[0] !== 'TR') return list([]);
            reads++;
            throw { status: failure };
        } };
        const result = await changeCollection(api, { id: track.pandoraId, collected: true, delayMs: 0 });
        assert.equal(writes, 1);
        assert.equal(reads, failure === 'write' ? 0 : failure === 503 ? 2 : 1);
        assert.equal(result.lists?.songs, undefined);
    }
});

test('a delayed Albums listing catches up after album and song edits without a second write', async () => {
    const full = [{ ...album, collectedTrackCount: 3 }];
    const partial = [{ ...album, collectedTrackCount: 2 }];
    const all = [track, ...extra];
    for (const [id, adding, delta, albums, songs] of [
        ['AL:1', true, [album, track], full, all],
        ['AL:1', false, [album, ...all], [], []],
        ['TR:10', true, [track], full, all],
        ['TR:10', false, [track], partial, extra]
    ]) {
        let reads = 0, writes = 0;
        const api = { request: async (route, body) => {
            if (route.endsWith('Item')) {
                writes++;
                return { version: 100, [adding ? 'added' : 'removed']: delta };
            }
            if (body.request.typePrefixes[0] === 'AL') return list(++reads === 1 ? (adding ? partial : full) : albums);
            return page(body, { TR: songs });
        } };
        const result = await changeCollection(api, { id, collected: adding, delayMs: 0 });
        assert.equal(writes, 1);
        assert.equal(reads, 2);
        assert.deepEqual(result.lists.albums.map(row => row.partial), albums.length ? [!adding] : []);
        assert.deepEqual(result.lists.songs.map(row => row.id), songs.map(song => song.pandoraId));
    }
});

test('an album-only acknowledgement rechecks lagging song membership without repeating the write', async () => {
    for (const adding of [true, false]) {
        for (const stalePages of [0, 1, 2, 10]) {
            let reads = 0, writes = 0;
            const other = { ...track, pandoraId: 'TR:55', albumPandoraId: 'AL:33' };
            const api = { request: async (route, body) => {
                if (route.endsWith('Item')) {
                    writes++;
                    return { [adding ? 'added' : 'removed']: [{ pandoraId: album.pandoraId }] };
                }
                if (body.request.typePrefixes[0] !== 'TR') return page(body, {
                    AL: adding ? [{ ...album, collectedTrackCount: 3 }] : []
                });
                const stale = ++reads <= stalePages;
                const saved = adding ? (stale ? [track] : [track, ...extra]) : (stale ? [track, ...extra] : []);
                return list([other, ...saved]);
            } };
            const result = await changeCollection(api, { id: album.pandoraId, collected: adding, delayMs: 0 });
            assert.equal(writes, 1);
            assert.equal(reads, Math.min(stalePages + 1, 3));
            assert.equal(result.lists.songs[0].id, other.pandoraId);
            assert.equal(!!result.incomplete, stalePages >= 3);
            if (stalePages < 3) assert.equal(result.lists.songs.length, adding ? 4 : 1);
        }
    }
});

test('a persistently stale Songs listing cannot overwrite confirmed album track changes', async () => {
    for (const adding of [true, false]) {
        let reads = 0, writes = 0;
        const api = { request: async (route, body) => {
            if (route.endsWith('Item')) {
                writes++;
                return { [adding ? 'added' : 'removed']: [album, track, ...extra] };
            }
            if (body.request.typePrefixes[0] === 'TR') {
                reads++;
                return list(adding ? [] : [track, ...extra]);
            }
            return page(body, { AL: adding ? [{ ...album, collectedTrackCount: 3 }] : [] });
        } };
        const result = await changeCollection(api, { id: album.pandoraId, collected: adding, delayMs: 0 });
        assert.equal(writes, 1);
        assert.ok(reads > 1 && reads <= 7);
        assert.equal(result.lists.songs, undefined);
        assert.deepEqual(result.tracks.map(row => row.id), ['TR:10', 'TR:11', 'TR:12']);
    }
});

test('album changes recheck stale Songs only for tracks belonging to that album', async () => {
    for (const adding of [true, false]) {
        let reads = 0, writes = 0;
        const other = { ...extra[1], albumPandoraId: 'AL:22', name: track.name };
        const api = { request: async (route, body) => {
            if (route.endsWith('Item')) {
                writes++;
                return { [adding ? 'added' : 'removed']: [album, { pandoraId: track.pandoraId }, extra[0], other],
                    annotations: { 'TR:10': { albumPandoraId: 'AL:1' } } };
            }
            if (body.request.typePrefixes[0] !== 'TR') return page(body, { AL: adding ? [album] : [] });
            const lag = ++reads === 1;
            return list([...((adding !== lag) ? [track] : []), ...(adding ? [extra[0]] : []), ...(!adding ? [other] : [])]);
        } };
        const result = await changeCollection(api, { id: 'AL:1', collected: adding, delayMs: 0 });
        assert.equal(writes, 1);
        assert.equal(reads, 2);
        assert.deepEqual(result.lists.songs.map(row => row.id), adding ? ['TR:10', 'TR:11'] : ['TR:12']);
    }
});

test('denials, conflicting song IDs or accounts cannot trigger another request', async t => {
    const { api, sync, snapshot, messages } = await setup(t);
    await sync.pending;
    for (const reply of [null, { added: [extra[0]] }, { added: extra[0] }, { removed: [track] }, { added: false },
        { added: [track], listenerId: '4' }, { added: [{ ...track, listenerId: 4 }] },
        ...[{ error: 'private' }, { stat: 'fail' }, { success: false }, { errorCode: 1215 },
            { status: 429 }, { errors: ['private'] }].map(error => ({ ...error, added: [track] }))]) {
        let calls = 0;
        api.request = async () => { calls++; return reply; };
        const result = await sync.setCollected('TR:10', true);
        assert.equal(result.success, false);
        assert.equal(calls, 1);
        assert.doesNotMatch(JSON.stringify([result, messages]), /private/);
        assert.deepEqual(snapshot().songs, []);
    }
    api.request = async () => { throw { status: 429, message: 'private' }; };
    const limited = await sync.setCollected('TR:10', true);
    assert.match(limited.error, /wait/);
});

test('a successful mutation without a song echo needs an independent exact Songs check, even with sync idle', async () => {
    for (const adding of [true, false]) {
        const key = adding ? 'added' : 'removed';
        for (const reply of [{}, { success: true }, { version: 100 }, { [key]: track }, { [key]: [album, artist] },
            { [key]: ['TR:10'] }, { [key]: true }, { status: 204, error: 'Invalid JSON', body: '' }]) {
            const calls = [], verified = [];
            const api = { request: async (route, body) => {
                calls.push(body.request.typePrefixes?.[0] || route.split('/').pop());
                if (route.endsWith('Item')) {
                    if (reply.status) throw reply;
                    return reply;
                }
                return page(body, { TR: adding ? [track, extra[0]] : [extra[0]], AL: [album], AR: [artist] });
            }};
            const result = await changeCollection(api, { id: 'TR:10', collected: adding, delayMs: 0,
                onSongConfirmed: () => verified.push(calls.length) });
            assert.deepEqual(calls, [adding ? 'addItem' : 'removeItem', 'TR', 'AL', 'AR']);
            assert.deepEqual(verified, [2], 'the complete Songs check sets the bookmark');
            assert.deepEqual(result.lists.songs.map(s => s.id), adding ? ['TR:10', 'TR:11'] : ['TR:11']);
        }
    }
});

test('a bare success never suffices when the exact song is contradicted, unreadable or from another listener', async () => {
    for (const adding of [true, false]) {
        for (const response of [list(adding ? [] : [track]), { totalCount: 3, items: [] }, { status: 429 },
            { ...list(adding ? [track] : []), listenerId: '42' }]) {
            let reads = 0, writes = 0;
            const api = { request: async route => {
                if (route.endsWith('Item')) { writes++; return { success: true }; }
                reads++;
                return response;
            }};
            const result = await changeCollection(api, { id: 'TR:10', collected: adding, listenerId: '17', delayMs: 0 });
            assert.ok(result.reason);
            assert.equal(writes, 1);
            assert.ok(reads > 0 && reads <= 7);
            if (response.status || response.listenerId === '42') assert.equal(reads, 1);
        }
    }
});

test('a song can arrive after four reads even on a higher collection revision, without a second edit', async () => {
    for (const adding of [true, false]) {
        for (const version of [100, 101, undefined]) {
            let reads = 0, writes = 0;
            const api = { request: async (route, body) => {
                if (route.endsWith('Item')) { writes++; return { version: 100, [adding ? 'added' : 'removed']: [track] }; }
                if (body.request.typePrefixes[0] !== 'TR') return list([]);
                return { ...list((++reads > 5) === adding ? [track] : []), version };
            }};
            const result = await changeCollection(api, { id: 'TR:10', collected: adding, delayMs: 0 });
            assert.equal(writes, 1);
            assert.equal(reads, 6);
            assert.deepEqual(result.lists.songs.map(s => s.id), adding ? ['TR:10'] : []);
        }
    }
});

test('change of listener or logout during a write or readback cannot publish into another session', async t => {
    for (const duringRead of [false, true]) {
        const { sync, api, messages } = await setup(t);
        await sync.pending;
        const started = Promise.withResolvers();
        const gate = Promise.withResolvers();
        api.request = async (route, _, options) => {
            if (duringRead && route.endsWith('addItem')) return { added: [track] };
            started.resolve(options);
            await gate.promise;
            return duringRead ? list([track]) : { added: [track] };
        };
        const pending = sync.setCollected('TR:10', true);
        const options = await started.promise;
        const count = messages.length;
        await sync.close();
        assert.equal(options.signal.aborted, true);
        assert.equal(options.isCurrent(), false);
        gate.resolve();
        assert.equal((await pending).success, false);
        assert.equal(messages.length, count);
    }
});

test('slow, partial or stale readbacks preserve unrelated rows and expose a sync warning on confirmed edits', async t => {
    const { sync, api, snapshot } = await setup(t, async (_, c) => {
        c.onCollection('songs', [{ id: 'TR:99' }]);
        c.onCollection('artists', [{ id: 'AR:99' }]);
        return { complete: true };
    });
    await sync.pending;
    api.request = async route => route.endsWith('/addItem') ? { added: [track], version: 101 } : list([]);
    const added = await sync.setCollected('TR:10', true);
    assert.equal(added.success, true);
    assert.match(added.warning, /Sync/);
    assert.deepEqual(snapshot().songs.map(s => s.id), ['TR:10', 'TR:99']);
    assert.deepEqual(snapshot().artists, [{ id: 'AR:99' }]);
    api.request = async route => route.endsWith('/removeItem') ? { removed: [track] } : { totalCount: 10, items: [] };
    const removed = await sync.setCollected('TR:10', false);
    assert.match(removed.warning, /Sync/);
    assert.deepEqual(snapshot().songs.map(s => s.id), ['TR:99']);
    assert.deepEqual(snapshot().artists, [{ id: 'AR:99' }]);
});

test('disk failure after a confirmed edit reports remote success, keeping the change for retry', async t => {
    const { sync, api, snapshot } = await setup(t);
    await sync.pending;
    api.request = async (route, body) => route.endsWith('/addItem') ? { added: [track] } : page(body, { TR: [track] });
    const failure = t.mock.method(fs, 'rename', async () => { throw new Error('temporary lock'); });
    const result = await sync.setCollected('TR:10', true);
    assert.equal(result.success, true);
    assert.match(result.warning, /could not save/);
    assert.equal(snapshot().songs[0].name, 'One');
    failure.mock.restore();
    assert.equal(await sync.store.flush(), true);
});

test('readback checks fresh complete pages, including albums changed via tracks only', async () => {
    for (const [id, reply, expected] of [
        ['AL:1', { ...album, collectedTrackCount: 1 }, false],
        ['AL:1', album, false],
        ['AL:1', { ...album, collectedTrackCount: 3 }, true]
    ]) {
        const api = { request: async (route, body) => route.endsWith('/addItem') ? { added: [track] }
            : page(body, { AL: [reply] }) };
        const result = await changeCollection(api, { id, collected: true, delayMs: 0 });
        assert.equal(!!result.lists, expected);
    }
    const api = { request: async (route, body) => route.endsWith('/addItem') ? { added: [track] }
        : body.request.offset ? { ...list([track]), totalCount: 41, offset: 40 }
        : body.request.typePrefixes[0] === 'TR' ? { totalCount: 41, items: Array.from({ length: 40 },
            (_, i) => ({ pandoraId: 'TR:' + (i + 100) })) } : list([]) };
    const result = await changeCollection(api, { id: 'TR:10', collected: true, delayMs: 0 });
    assert.equal(result.lists.songs.length, 41);
});

test('a complete readback reporting a partial album cannot be relabeled as a full save', async () => {
    const api = { request: async (route, body) => route.endsWith('/addItem') ? { added: [album], version: 99 }
        : page(body, { AL: [{ ...album, collectedTrackCount: 2 }] }) };
    const result = await changeCollection(api, { id: 'AL:1', collected: true, delayMs: 0 });
    assert.equal(result.reason, 'unconfirmed');
});

test('an acknowledged edit with a failed refresh keeps other songs arriving in the initial sync', async t => {
    const gate = Promise.withResolvers();
    const { sync, api, snapshot } = await setup(t, async (_, c) => {
        await gate.promise;
        c.onCollection('songs', [{ id: 'TR:20', name: 'Earlier' }]);
        return { complete: true };
    });
    api.request = async route => route.endsWith('/addItem') ? { added: [track] } : { status: 503 };
    const result = await sync.setCollected('TR:10', true);
    assert.match(result.warning, /Sync/);
    gate.resolve();
    await sync.pending;
    assert.deepEqual(snapshot().songs.map(item => item.id).sort(), ['TR:10', 'TR:20']);
});

test('an interrupted edit refreshes music once on the same account without replaying the write or scanning ratings', async t => {
    const { sync, api, options } = await setup(t, async (_, c) => {
        c.onCollection('playlists', [{ id: 'PL:5', name: 'Keep' }]);
        c.onStation('5', [{ id: 'TR:11', positive: true }]);
        return { complete: true };
    });
    await sync.pending;
    const lastSync = sync.store.snapshot().lastSync;
    const gate = Promise.withResolvers(), started = Promise.withResolvers();
    const requests = [];
    let restarted = false;
    api.request = async (route, body) => {
        requests.push([route, body.request?.typePrefixes?.[0]]);
        if (route.endsWith('/addItem')) return { added: [album] };
        if (body.request?.typePrefixes?.[0] === 'AR' && !restarted) {
            started.resolve();
            await gate.promise;
        }
        return page(body, { AL: [album], TR: [track, ...extra], AR: [artist] });
    };
    const pending = sync.setCollected(album.pandoraId, true);
    await started.promise;
    await sync.close();
    gate.resolve();
    await pending;
    restarted = true;
    const read = (api, settings) => require('../library-reader').readLibrary(api, { ...settings, delayMs: 0 });
    const reopen = async (overrides = {}) => {
        const fresh = new LibrarySync({ ...options, read, ...overrides });
        await fresh.open();
        await fresh.pending;
        const data = fresh.store.snapshot();
        await fresh.close();
        return data;
    };
    const before = requests.length;
    api.hasPremiumAccess = () => false;
    assert.equal((await reopen({ premium: false })).albums.length, 0);
    api.hasPremiumAccess = () => true;
    assert.equal(requests.length, before);
    const restored = await reopen();
    assert.equal(restored.albums[0]?.id, 'AL:1');
    assert.equal(restored.songs.length, 3);
    assert.equal(restored.artists[0].id, 'AR:2');
    assert.equal(restored.liked[0].id, 'TR:11');
    assert.equal(restored.playlists[0].id, 'PL:5');
    assert.equal(restored.lastSync, lastSync);
    assert.deepEqual(await reopen(), restored);
    assert.deepEqual(requests.slice(before).sort(), ['AL', 'AR', 'TR'].map(type => ['/v6/collections/getSortedByTypes', type]));
});

test('a failed Songs refresh keeps the exact track changes Pandora confirmed for an album through a stale sync', async t => {
    const gate = Promise.withResolvers();
    const { sync, api, snapshot } = await setup(t, async (_, c) => {
        await gate.promise;
        c.onCollection('songs', [{ id: 'TR:90', name: 'Other' }]);
        return { complete: true };
    });
    let adding;
    api.request = async (route, body) => {
        if (route.endsWith('Item')) {
            adding = route.endsWith('/addItem');
            return { [adding ? 'added' : 'removed']: [album, track, ...extra,
                { pandoraId: 'TR:90', albumPandoraId: 'AL:50' }] };
        }
        if (body.request.typePrefixes[0] === 'TR') throw { status: 503 };
        return page(body, adding ? { AL: [album], AR: [artist] } : {});
    };
    assert.match((await sync.setCollected('AL:1', true)).warning, /Sync/);
    gate.resolve();
    await sync.pending;
    assert.deepEqual(snapshot().songs.map(s => s.id).sort(), ['TR:10', 'TR:11', 'TR:12', 'TR:90']);
    assert.equal(snapshot().artists[0]?.id, 'AR:2');
    assert.match((await sync.setCollected('AL:1', false)).warning, /Sync/);
    assert.deepEqual(snapshot().songs, [{ id: 'TR:90', name: 'Other' }]);
    assert.deepEqual(snapshot().artists, []);
});

test('a late collection response cannot roll back a newer Pandora version from a manual sync', async t => {
    const { sync, api, options, snapshot } = await setup(t);
    await sync.pending;
    sync.read = (api, settings) => require('../library-reader').readLibrary(api, { ...settings, delayMs: 0 });
    const gate = Promise.withResolvers(), started = Promise.withResolvers();
    let version = 2;
    api.request = async (route, body) => {
        if (route.endsWith('/getStations')) return { stations: [], totalStations: 0 };
        if (route.endsWith('/addItem')) return { version, added: [track] };
        const type = body.request.typePrefixes?.[0];
        const saved = version === 2 ? [{ ...track, artistId: 'AR:2' }]
            : [{ ...track, artistId: 'AR:3' }, { ...extra[0], artistId: 'AR:2' }];
        const reply = { ...list(type === 'TR' ? saved : []), version };
        if (version === 2 && type === 'AR') {
            started.resolve();
            await gate.promise;
        }
        return reply;
    };
    const edit = sync.setCollected('TR:10', true);
    await started.promise;
    version = 3;
    assert.ok(sync.start());
    await sync.pending;
    assert.equal(snapshot().songs.length, 2);
    gate.resolve();
    assert.deepEqual(await edit, { success: true });
    assert.deepEqual(snapshot().songs.map(s => s.id), ['TR:10', 'TR:11']);
    assert.deepEqual(snapshot().songs.map(s => s.artistId), ['AR:3', 'AR:2']);
    await sync.close();
    const fresh = new LibrarySync(options);
    await fresh.open();
    assert.deepEqual(fresh.store.snapshot().songs.map(s => s.artistId), ['AR:3', 'AR:2']);
    await fresh.close();
});

test('song writes settle through delayed listings without resending the edit or scanning ratings', async () => {
    for (const adding of [true, false]) {
        for (const echoed of [true, false]) {
            const calls = [], notices = [];
            let songs = 0;
            const api = { request: async (route, body) => {
                calls.push(route);
                if (route.endsWith('Item')) return { version: 100, [adding ? 'added' : 'removed']: echoed ? [track] : [] };
                if (body.request.typePrefixes[0] !== 'TR') return list([]);
                const stale = ++songs <= 2;
                return { ...list((stale ? !adding : adding) ? [track] : []), version: songs === 1 ? 99 : 100 };
            }};
            const result = await changeCollection(api, { id: 'TR:10', collected: adding,
                onSongConfirmed: () => notices.push(calls.length), delayMs: 0 });
            assert.deepEqual(result.lists?.songs?.map(row => row.id), adding ? ['TR:10'] : []);
            assert.equal(songs, 3);
            assert.deepEqual(notices, echoed ? [1] : [4]);
            assert.deepEqual(calls, ['/v6/collections/' + (adding ? 'addItem' : 'removeItem'),
                ...Array(5).fill('/v6/collections/getSortedByTypes')]);
        }
    }
});

test('a song change landing between pages restarts the listing without mixing old and new pages', async () => {
    const others = Array.from({ length: 41 }, (_, i) => ({ pandoraId: 'TR:' + (i + 100) }));
    for (const adding of [true, false]) {
        for (const mismatch of ['count', 'revision']) {
            let writes = 0;
            const offsets = [];
            const api = { request: async (route, { request }) => {
                if (route.endsWith('Item')) {
                    writes++;
                    return { [adding ? 'added' : 'removed']: [track] };
                }
                if (request.typePrefixes[0] !== 'TR') return list([]);
                offsets.push(request.offset);
                const first = offsets.length === 1;
                const rows = (first ? !adding : adding) ? [track, ...others] : others;
                const { offset, limit } = request;
                return { offset, items: rows.slice(offset, offset + limit), totalCount: rows.length,
                    version: first && mismatch === 'revision' ? 99 : 100 };
            } };
            const result = await changeCollection(api, { id: 'TR:10', collected: adding, delayMs: 0 });
            assert.equal(writes, 1);
            assert.deepEqual(offsets, [0, 40, 0, 40]);
            assert.deepEqual(result.lists.songs.map(row => row.id),
                (adding ? [track, ...others] : others).map(row => row.pandoraId));
        }
    }
});

test('a persistent disagreement is bounded and sign-out or a rate limit stops rechecking immediately', async () => {
    for (const stop of ['sign-out', 'rate limit', 'persistent']) {
        const cancel = new AbortController();
        let writes = 0, reads = 0;
        const api = { request: async route => {
            if (route.endsWith('Item')) { writes++; return { added: [track] }; }
            if (++reads === 2) {
                if (stop === 'sign-out') cancel.abort();
                if (stop === 'rate limit') throw { status: 429 };
            }
            return list([]);
        }};
        const result = await changeCollection(api, { id: 'TR:10', collected: true,
            signal: cancel.signal, delayMs: 0 });
        assert.equal(writes, 1);
        assert.equal(reads, stop === 'persistent' ? 7 : 2);
        if (stop === 'sign-out') assert.equal(result.reason, 'cancelled');
        else if (stop === 'persistent') assert.equal(result.reason, 'unconfirmed');
        else assert.equal(result.confirmed.id, 'TR:10');
    }
});
