const test = require('node:test');
const assert = require('node:assert/strict');
const { PandoraCatalog } = require('../pandora-catalog');

const id = 'PL:1234:5678';
const route = '/v7/playlists/getTracks';
const annotate = '/v4/catalog/annotateObjects';
const row = (n, itemId = n) => ({ itemId, trackPandoraId: 'TR:' + n, duration: 235 });
const track = n => ({ pandoraId: 'TR:' + n, name: 'Song ' + n, artistName: 'Artist ' + n,
    albumId: 'AL:' + n, duration: 91, rightsInfo: { hasInteractive: true }, trackToken: 'private',
    audioUrl: 'https://fixture.invalid/private' });

function setup(reply) {
    const calls = [];
    const api = {
        hasPremiumAccess: () => true,
        request: async (path, body) => {
            calls.push({ path, body });
            return reply(path, body, calls.length);
        }
    };
    return { api, calls, catalog: new PandoraCatalog(api, () => 'device') };
}

test('a saved playlist is paged in order, preserving repeated slots and batching only unique recordings', async () => {
    const rows = Array.from({ length: 100 }, (_, i) => row(100 - i));
    rows.push(row(100, 101), { itemId: 102, pandoraId: 'TR:101' });
    const { calls, catalog } = setup((path, { request, pandoraIds }) => {
        if (path === route) {
            return { offset: request.offset, version: '17', totalTracks: '102', tracks: rows.slice(request.offset, request.offset + 100) };
        }
        assert.equal(path, annotate);
        return { annotations: Object.fromEntries(pandoraIds.map(key => [key, track(key.slice(3))])) };
    });
    const summary = { id, name: 'Road trip', trackCount: 25 };
    const result = await catalog.playlist(id, undefined, summary);
    assert.equal(result.name, summary.name);
    assert.deepEqual(calls.slice(0, 2).map(c => c.body), [0, 100].map(offset =>
        ({ request: { pandoraId: id, limit: 100, offset } })));
    assert.deepEqual(calls.slice(2).map(c => c.body.pandoraIds.length), [50, 50, 1]);
    assert.deepEqual(result.tracks.map(t => t.id), rows.map(r => r.trackPandoraId || r.pandoraId));
    assert.equal(result.tracks[0].title, 'Song 100');
    assert.equal(result.tracks[0].duration, 91);
    assert.ok(result.tracks.every(t => t.playable));
    assert.doesNotMatch(JSON.stringify(result), /private|trackToken|audioUrl|itemId/);
    const again = await catalog.playlist(id, undefined, summary);
    assert.equal(result.revision, again.revision);
    rows.reverse();
    assert.notEqual((await catalog.playlist(id, undefined, summary)).revision, result.revision);
});

test('playlist slots with missing, mismatched, unavailable or non-song metadata never acquire playback rights', async () => {
    const rows = [row(1), row(2), row(3), row(4), row(5), row(6),
        { itemId: 7, pandoraId: 'AM:7' }, { ...row(8), rightsInfo: { hasInteractive: false } }];
    const { catalog, calls } = setup(path => path === route ? { tracks: rows, totalTracks: rows.length } : {
        'TR:1': track(1), 'TR:2': { ...track(2), rightsInfo: { hasInteractive: false } },
        'TR:3': track(4), 'TR:4': { ...track(4), albumId: 'AR:4' },
        'TR:6': { albumPandoraId: 'AL:6', name: 'Another song' }, 'TR:8': track(8)
    });
    const playlist = await catalog.playlist(id);
    assert.deepEqual(playlist.tracks.map(r => r.playable), [true, false, false, false, false, true, false, false]);
    assert.equal(playlist.tracks[5].duration, 235);
    assert.equal(playlist.tracks[6].id, null);
    assert.ok(!calls[1].body.pandoraIds.includes('AM:7'));
    const options = { playlist, revision: playlist.revision, shuffle: false, startIndex: 5, trackId: 'TR:6' };
    const pass = await catalog.selection(id, undefined, options);
    assert.deepEqual(pass.slots, [5, 0]);
    assert.deepEqual(pass.sources, ['AL:6', 'AL:1']);
    await assert.rejects(catalog.selection(id, undefined, { ...options, startIndex: 1, trackId: 'TR:2' }), /unavailable/);
    await assert.rejects(catalog.selection(id, undefined, { ...options, revision: 'stale' }), /Reopen/);
    assert.equal(calls.length, 2, 'starting a pass reuses the verified list');
});

test('empty lists and short pages are distinct from broken pagination and changing revisions', async () => {
    for (const reply of [{ totalTracks: 0 }, { tracks: [] }]) {
        const { catalog, calls } = setup(() => reply);
        const list = await catalog.playlist('PL:1');
        assert.deepEqual(list.tracks, []);
        assert.equal(calls.length, 1);
        await assert.rejects(catalog.selection('PL:1', undefined, {
            playlist: list, revision: list.revision, shuffle: false, startIndex: 0
        }));
    }
    const pages = setup((path, { request }) => path === route
        ? { totalTracks: 2, tracks: [row(request.offset + 1)] } : { 'TR:1': track(1), 'TR:2': track(2) });
    assert.equal((await pages.catalog.playlist(id)).tracks.length, 2);
    assert.equal(pages.calls[1].body.request.offset, 1);
    for (const second of [
        { tracks: [] }, { tracks: [row(1)] }, { tracks: [row(2)], version: 'new' },
        { tracks: [row(2)], offset: 0 }, { tracks: [row(2)], totalTracks: 3 },
        { tracks: [row(2)], pandoraId: 'PL:4' }, { tracks: [row(2), row(3)] },
        { tracks: [null] }, { tracks: {} }, { totalTracks: -1 }
    ]) {
        const { catalog, calls } = setup((_, __, n) => n === 1
            ? { version: 'old', totalTracks: 2, tracks: [row(1)] } : second);
        await assert.rejects(catalog.playlist(id), /incomplete/);
        assert.equal(calls.length, 2);
    }
});

test('abandoned, non-Premium, malformed and rate-limited playlist requests stop before further lookups', async () => {
    const { api, catalog, calls } = setup(() => ({ tracks: [row(1)], totalTracks: 3 }));
    for (const key of ['PL:', 'PL:1:2:3', 'PL:abc', 'AL:1', 'TR:3', null, [id]]) {
        await assert.rejects(catalog.playlist(key), /saved playlist/);
    }
    api.hasPremiumAccess = () => false;
    await assert.rejects(catalog.playlist(id), /Premium/);
    assert.equal(calls.length, 0);
    api.hasPremiumAccess = () => true;
    await assert.rejects(catalog.playlist(id, () => !calls.length), { cancelled: true });
    assert.equal(calls.length, 1);
    const limited = setup(() => { throw { status: 429, retryAfterMs: 180000, message: 'private account' }; });
    const now = Date.now();
    await assert.rejects(limited.catalog.playlist(id), /asked us to wait/);
    assert.ok(limited.catalog.playlistCooldown >= now + 180000);
    await assert.rejects(limited.catalog.playlist('PL:4'), /asked us to wait/);
    assert.equal(limited.calls.length, 1);
    limited.api.sessionGeneration = 1;
    await assert.rejects(limited.catalog.playlist('PL:4'), /asked us to wait/);
    assert.equal(limited.calls.length, 2, 'a new session does not inherit another account’s cooldown');
});

test('playback validates the actual source album and recording of every playlist slot', async () => {
    const selection = { albumId: id, ids: ['TR:2', 'TR:1'], sources: ['AL:2', 'AL:1'] };
    for (const overrides of [{ sourceId: id }, { sourceId: 'AL:2' }, { pandoraId: 'TR:2' },
        { playerStyle: 'NON_INTERACTIVE' }, { rightsInfo: { hasInteractive: false } }]) {
        const { catalog } = setup(() => ({ item: { type: 'Track', sourceId: 'AL:1', pandoraId: 'TR:1',
            audioUrl: 'https://fixture.invalid/valid', trackToken: 'token', index: 39, ...overrides } }));
        await assert.rejects(catalog.start(selection, 1), /requested recording|unavailable/);
        await assert.rejects(catalog.current(selection, 1), /requested recording|unavailable/);
    }
});
