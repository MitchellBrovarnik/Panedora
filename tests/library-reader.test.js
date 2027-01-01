const test = require('node:test');
const assert = require('node:assert/strict');
const { readLibrary, lookupFeedback } = require('../library-reader');

const stations = (n, start = 0) => Array.from({ length: n }, (_, i) => ({ stationId: 'station-' + (start + i) }));
const entry = (id, stationId, extra) => ({ stationId, musicId: 'S' + id, feedbackId: 'private-' + id,
    songTitle: 'Song ' + id, artistName: 'Artist', albumTitle: 'Album', trackLength: 130, ...extra });
const empty = { feedback: [], total: 0 };
const firstStation = () => ({ stations: stations(1), totalStations: 1 });
const defaults = {
    getStations: firstStation,
    getStationFeedback: () => empty,
    getSortedByTypes: () => ({ totalCount: 0 }),
    getSortedPlaylists: () => ({ totalCount: 0 })
};

async function run(replies, options = {}) {
    const calls = [], updates = [], collections = {}, ratings = {};
    let stationIds;
    const api = { request(path, data, config) {
        calls.push({ path, data, config });
        const operation = path.split('/').at(-1);
        return (replies[operation] || defaults[operation])(data, config);
    } };
    const result = await readLibrary(api, {
        premium: false, listenerId: 'private-listener', delayMs: 0,
        progress: update => updates.push(update),
        onStations: ids => { stationIds = ids; },
        onCollection: (category, items) => { collections[category] = items; },
        onStation: (stationId, entries) => { ratings[stationId] = entries; },
        ...options
    });
    assert.ok(calls.every(c => c.config.background && c.config.signal && c.config.isCurrent));
    assert.ok(updates.every(u => u.stage && Number.isInteger(u.station) && Number.isInteger(u.totalStations)));
    assert.doesNotMatch(JSON.stringify({ result, updates }), /private|https?:|station-\d|TR:|AL:|AR:|PL:|Song \d/);
    assert.doesNotMatch(JSON.stringify({ ratings, collections }), /private|feedbackId|authToken|trackToken|listenerId|audioURL/);
    return { result, calls, updates, stationIds, ratings, collections };
}

test('Plus reads a fresh paged station list, skips Shuffle and Thumbprint and imports both signs per station', async () => {
    const { result, calls, stationIds, ratings } = await run({
        getStations: ({ startIndex }) => ({ totalStations: '254', stations: startIndex ? [
            { stationId: 'custom-shuffle', name: 'Shuffle Stations' }, { stationId: 'radio', isThumbprint: true },
            { stationId: 'thumbprint', stationType: 'THUMBPRINT' }, { stationId: 1234 }
        ] : stations(250) }),
        getStationFeedback: ({ positive, stationId }) => positive || stationId !== '1234' ? empty : {
            total: 1, feedback: [entry(1, 1234, { isPositive: false, musicId: null, pandoraId: 'TR:14',
                albumArt: [{ url: 'file:///private' }, { size: 250, url: 'http://fixture.invalid/art.jpg?token=private#private' }],
                authToken: 'private', audioURL: 'private', trackToken: 'private' })]
        }
    }, { isShuffleStation: s => s.name === 'Shuffle Stations' });
    assert.deepEqual(result, { complete: true });
    assert.deepEqual(calls.slice(0, 2).map(c => c.data), [{ startIndex: 0, pageSize: 250 }, { startIndex: 250, pageSize: 250 }]);
    assert.deepEqual([...new Set(calls.map(c => c.path))], ['/v1/station/getStations', '/v1/station/getStationFeedback']);
    assert.equal(stationIds.length, 254);
    assert.deepEqual(stationIds.slice(-4), ['custom-shuffle', 'radio', 'thumbprint', '1234']);
    assert.equal(Object.keys(ratings).length, 251);
    assert.deepEqual(ratings['station-0'], []);
    assert.deepEqual(ratings['1234'], [{ id: 'TR:14', name: 'Song 1', artist: 'Artist', album: 'Album',
        image: 'https://fixture.invalid/art.jpg', duration: 130, positive: false }]);
});

test('125 stations with more than 200 ratings, overlapping pages and a recording on multiple stations', async () => {
    const { result, ratings, calls, updates } = await run({
        getStations: () => ({ stations: stations(125), totalStations: 125 }),
        getStationFeedback: ({ stationId, positive, startIndex, pageSize }) => {
            const total = positive ? 203 : 101;
            const offset = startIndex ? startIndex - 1 : 0;
            return { total, startIndex, feedback: Array.from({ length: Math.min(pageSize, total - offset) },
                (_, i) => entry(offset + i + (positive ? 0 : 1000), stationId)) };
        }
    });
    assert.deepEqual(result, { complete: true });
    assert.equal(Object.keys(ratings).length, 125);
    for (const rows of Object.values(ratings)) {
        assert.equal(rows.filter(r => r.positive).length, 203);
        assert.equal(rows.filter(r => !r.positive).length, 101);
        assert.equal(new Set(rows.map(r => r.id)).size, 304);
    }
    assert.deepEqual(calls.slice(1, 6).map(c => [c.data.positive, c.data.startIndex, c.data.pageSize]),
        [[true, 0, 100], [true, 100, 100], [true, 200, 100], [false, 0, 100], [false, 100, 100]]);
    assert.deepEqual(updates[0], { stage: 'Reading stations', station: 0, totalStations: 0 });
    assert.deepEqual(updates.at(-1), { stage: 'Reading thumbs down', station: 125, totalStations: 125 });
});

test('Premium reads four saved lists before feedback and only uses annotations for listed metadata', async () => {
    const { result, calls, collections, ratings } = await run({
        getSortedByTypes: ({ request: { typePrefixes: [type], offset } }) => {
            const page = { version: 232, offset, listenerId: 'private-listener', listenerPandoraId: 'private-id' };
            if (type === 'AR') return { ...page, totalCount: '42',
                items: Array.from({ length: offset ? 2 : 40 }, (_, i) => ({ pandoraId: 'AR:' + (offset + i) })),
                annotations: { 'AR:0': { name: 'Artist', icon: { artUrl: 'images/artist.jpg' } }, 'AR:900': { name: 'private' } } };
            if (type === 'AL') return { ...page, totalCount: 1, items: [{ pandoraId: 'AL:2', addedTime: 1712645025631 }],
                annotations: { 'AL:2': { name: 'Record', artistName: 'Artist', tracks: ['TR:3', 'TR:4'] } } };
            return { ...page, totalCount: 1, items: [{ pandoraId: 'TR:3', albumPandoraId: 'AL:2', addedTime: '1712645025',
                trackToken: 'private', audioURL: 'private' }], annotations: {
                'TR:3': { name: 'Track', artistId: 'AR:1', duration: 185, artUrl: 'https://user:private@fixture.invalid/a.jpg' },
                'AR:1': { name: 'Artist' }, 'AL:2': { name: 'Record', icon: { artId: 'images/cover' } }
            } };
        },
        getSortedPlaylists: () => ({ totalCount: 1, items: [
            { pandoraId: 'PL:12:567', name: 'Playlist', totalTracks: 0, thorLayers: 'grid(a,b)' }
        ] }),
        getStationFeedback: ({ positive, stationId }) => positive ? { feedback: [entry(9, stationId)], total: 1 } : empty
    }, { premium: true });
    assert.deepEqual(result, { complete: true });
    assert.deepEqual(calls.filter(c => c.path === '/v6/collections/getSortedByTypes').map(c => c.data),
        [['AR', 0], ['AL', 0], ['TR', 0], ['AR', 40]].map(([type, offset]) => ({
            request: { typePrefixes: [type], sortOrder: type === 'AR' ? 'ALPHA' : 'MOST_RECENT_ADDED',
                offset, limit: 40, annotationLimit: 40 }
        })));
    assert.deepEqual(calls.find(c => c.path === '/v6/collections/getSortedPlaylists').data, {
        request: { sortOrder: 'MOST_RECENT_MODIFIED', offset: 0, limit: 40, annotationLimit: 40 },
        isRecentModifiedPlaylists: false, allowedTypes: ['TR', 'AM']
    });
    assert.equal(calls.findIndex(c => c.path === '/v1/station/getStationFeedback'), 6);
    assert.equal(collections.artists.length, 42);
    assert.equal(collections.artists[0].image, 'https://content-images.p-cdn.com/images/artist.jpg');
    assert.equal(collections.albums[0].trackCount, 2);
    assert.deepEqual(collections.albums[0].trackIds, ['TR:3', 'TR:4']);
    assert.equal(collections.albums[0].addedTime, 1712645025631);
    assert.equal(collections.playlists[0].trackCount, 0);
    assert.equal(new URL(collections.playlists[0].image).searchParams.get('l'), 'grid(a,b)');
    assert.deepEqual(collections.songs, [{ id: 'TR:3', name: 'Track', artist: 'Artist', artistId: 'AR:1', album: 'Record', albumId: 'AL:2',
        duration: 185, image: 'https://content-images.p-cdn.com/images/cover_500W_500H.jpg', addedTime: 1712645025000,
        trackCount: undefined }]);
    assert.equal(ratings['station-0'][0].id, 'TR:9');
});

test('collection artist IDs come from the recording or release, never from its parent or an unrelated annotation', async () => {
    const { collections, result } = await run({
        getSortedByTypes: ({ request }) => {
            const type = request.typePrefixes[0];
            if (type === 'AR') return { totalCount: 0 };
            const items = [
                { pandoraId: type + ':1', artistPandoraId: 'AR:1', artistId: 'AR:2' },
                { pandoraId: type + ':2', artistPandoraId: 2, artistId: 'AR:2' },
                { pandoraId: type + ':3', artistId: 'AL:1' },
                { pandoraId: type + ':4', artistId: ['AR:4'], albumId: 'AL:1' }
            ];
            return { totalCount: items.length, items, annotations: {
                [type + ':3']: { artistPandoraId: 'AR:3' }, [type + ':4']: { artistId: 'AR:private' },
                'AL:1': { artistId: 'AR:8' }, 'AR:3': { name: 'Echo' }
            } };
        }
    }, { premium: true });
    assert.equal(result.complete, true);
    for (const items of [collections.albums, collections.songs]) {
        assert.deepEqual(items.map(item => item.artistId), ['AR:1', 'AR:2', 'AR:3', undefined]);
        assert.equal(items[2].artist, 'Echo');
    }
    assert.deepEqual(collections.artists, []);
});

test('only confirmed empty lists may clear cached stations and saved categories', async () => {
    const { result, stationIds, collections, ratings } = await run({
        getStations: () => ({ stations: [], totalStations: '0' })
    }, { premium: true });
    assert.deepEqual(result, { complete: true });
    assert.deepEqual(stationIds, []);
    assert.deepEqual(collections, { artists: [], albums: [], playlists: [], songs: [] });
    assert.deepEqual(ratings, {});
    for (const reply of [{}, { stations: [] }, { stations: [{}], totalStations: 0 }, { stations: stations(1), totalStations: 2 },
        { stations: [{ stationId: 'bad/path' }], totalStations: 1 }, { stations: [{ stationId: -23 }], totalStations: 1 },
        { stations: stations(1), totalStations: -1 }, { stations: stations(1), totalStations: 0 }]) {
        const read = await run({ getStations: () => reply });
        assert.equal(read.result.complete, false);
        assert.equal(read.stationIds, undefined);
    }
});

test('rejected, changing or incomplete collections cannot replace previously synced rows', async () => {
    for (const malformed of [{}, { totalCount: 2 }, { items: [] }, { totalCount: 0, items: null },
        { totalCount: 1, items: [{ pandoraId: 'PL:1' }] }, { totalCount: 0, items: [null] },
        { totalCount: 0, offset: 4 }, { errorString: 'NO_ENTITLEMENTS', totalCount: 0 }]) {
        const { collections, result, ratings } = await run({
            getSortedByTypes: ({ request }) => request.typePrefixes[0] === 'TR' ? malformed : { totalCount: 0 }
        }, { premium: true });
        assert.equal(result.complete, false);
        assert.deepEqual(collections, { artists: [], albums: [], playlists: [] });
        assert.deepEqual(ratings, { 'station-0': [] });
    }
    const { collections, result } = await run({
        getSortedByTypes: ({ request: { typePrefixes: [type], offset } }) => ({
            totalCount: type === 'AR' ? 2 + offset : 2, version: type === 'AL' ? 1 + offset : 1,
            items: [{ pandoraId: type + ':' + (type === 'TR' ? 1 : offset) }]
        }),
        getSortedPlaylists: () => ({ totalCount: 1, items: [{ pandoraId: 'PL:bad' }] })
    }, { premium: true });
    assert.deepEqual(result, { complete: false, reason: 'incomplete' });
    assert.deepEqual(collections, {});
});

test('a partial, mismatched or failed direction never overwrites either sign for that station', async () => {
    for (const reply of [{}, { feedback: [] }, { total: 0 }, { total: 0, feedback: [entry(1)] },
        { total: 2, feedback: [entry(1)] }, { total: 1, feedback: [entry(1, 'other')] },
        { total: 1, feedback: [entry(1, null, { isPositive: true })] },
        { total: 1, feedback: [{ feedbackId: 'private', songTitle: 'No ID' }] },
        { ...empty, stationId: 'other' }, { ...empty, startIndex: 1 }, { ...empty, error: 'private' }]) {
        const { result, ratings } = await run({
            getStations: () => ({ stations: stations(2), totalStations: 2 }),
            getStationFeedback: ({ stationId, positive }) => positive ? { total: 1, feedback: [entry(1, stationId)] }
                : stationId === 'station-0' ? reply : empty
        });
        assert.equal(result.complete, false);
        assert.deepEqual(Object.keys(ratings), ['station-1']);
    }
});

test('a different listener stops the run before accepting the page or retrying a conflict', async () => {
    for (const reply of [{ listenerId: 'private-other' }, { listenerId: {} }, { listenerPandoraId: 'private-other' }]) {
        const { result, calls, collections, ratings } = await run({
            getStations: () => ({ ...firstStation(), listenerPandoraId: 'private-one' }),
            getSortedByTypes: () => ({ totalCount: 0, ...reply })
        }, { premium: true });
        assert.deepEqual(result, { complete: false, reason: 'listener changed' });
        assert.equal(calls.length, 2);
        assert.deepEqual(collections, {});
        assert.deepEqual(ratings, {});
    }
    const { result, calls, ratings } = await run({
        getStationFeedback: () => { throw { listenerId: 'private-other', status: 429 }; }
    }, { sleep: async () => {} });
    assert.deepEqual(result, { complete: false, reason: 'listener changed' });
    assert.equal(calls.length, 2);
    assert.deepEqual(ratings, {});
});

test('space responses and retry the exact throttled page after the full server cooldown', async () => {
    const waits = [], offsets = [];
    const { calls, updates, result, ratings } = await run({
        getStationFeedback: ({ stationId, positive, startIndex }) => {
            if (!positive) return empty;
            offsets.push(startIndex);
            if (offsets.length === 2) throw { status: 429, retryAfterMs: 122500 };
            return { total: 101, feedback: Array.from({ length: startIndex ? 1 : 100 },
                (_, i) => entry(startIndex + i, stationId)) };
        }
    }, { premium: true, delayMs: undefined, sleep: async ms => waits.push(ms) });
    assert.deepEqual(result, { complete: true });
    assert.deepEqual(waits.slice(0, 6), [250, 250, 250, 250, 1500, 1500]);
    assert.deepEqual(waits.slice(6), [...Array(122).fill(1000), 500, 1500]);
    assert.deepEqual(offsets, [0, 100, 100]);
    assert.deepEqual(calls[6].data, calls[7].data);
    assert.equal(ratings['station-0'].length, 101);
    const countdown = updates.filter(u => u.retryInSeconds);
    assert.equal(countdown[0].retryInSeconds, 123);
    assert.equal(countdown.at(-1).retryInSeconds, 1);
    assert.ok(countdown.every(u => u.station === 1 && u.totalStations === 1 && u.stage === 'Waiting for Pandora'));
});

test('after 60 feedback reads a 429 waits at station 31 and completes all 125 stations', async () => {
    let attempt = 0, elapsed = 0;
    const { calls, result, updates, ratings } = await run({
        getStations: () => ({ stations: stations(125), totalStations: 125 }),
        getStationFeedback: () => ++attempt === 61 ? { errorCode: 429, error: 'private' } : empty
    }, { sleep: async ms => { elapsed += ms; } });
    assert.deepEqual(result, { complete: true });
    assert.equal(attempt, 251);
    assert.equal(elapsed, 90000);
    assert.deepEqual(calls[61].data, calls[62].data);
    assert.equal(calls[61].data.stationId, 'station-30');
    assert.ok(updates.filter(u => u.retryInSeconds).every(u => u.station === 31 && u.totalStations === 125));
    assert.equal(Object.keys(ratings).length, 125);
});

test('stream conflicts, sign-in, entitlement and service failures stop feedback without a retry', async () => {
    for (const [error, reason] of [
        [{ status: 429, errorString: 'STREAM_VIOLATION' }, 'stream conflict'],
        [{ status: 429, errorCode: 1215 }, 'verification required'],
        [{ status: 401 }, 'sign-in required'], [{ errorCode: 1000 }, 'sign-in required'],
        [{ errorString: 'NO_ENTITLEMENTS' }, 'access denied'],
        [{ status: 503 }, 'service error'], [{ status: 429, retryAfterMs: 1200001 }, 'rate limited'],
        [{ status: 429, retryAfterMs: Infinity }, 'rate limited']
    ]) {
        const { result, calls, ratings } = await run({
            getStations: () => ({ stations: stations(125), totalStations: 125 }),
            getStationFeedback: () => { throw { ...error, message: 'private', body: 'private' }; }
        }, { sleep: async () => {} });
        assert.deepEqual(result, { complete: false, reason });
        assert.equal(calls.length, 2);
        assert.deepEqual(ratings, {});
    }
});

test('cooldowns are bounded to feedback, one per page and four per run', async () => {
    for (const [mode, attempts] of [['collection', 1], ['same page', 2], ['separate pages', 9]]) {
        let sent = 0;
        function reply() {
            if (++sent % 2 && mode === 'separate pages') return { status: 429 };
            if (mode === 'separate pages') return empty;
            throw { status: 429 };
        }
        const { result, ratings } = await run({
            getStations: () => ({ stations: stations(125), totalStations: 125 }),
            getStationFeedback: reply, getSortedByTypes: reply
        }, { premium: mode === 'collection', sleep: async () => {} });
        assert.deepEqual(result, { complete: false, reason: 'rate limited' });
        assert.equal(sent, attempts);
        assert.equal(Object.keys(ratings).length, mode === 'separate pages' ? 2 : 0);
    }
});

test('cancellation and sign-out interrupt cooldowns and discard late responses', async () => {
    for (const mode of ['cooldown', 'late response', 'sign-out']) {
        let current = true;
        const controller = new AbortController();
        const { result, calls, ratings } = await run({
            getStationFeedback: async () => {
                if (mode === 'cooldown') throw { status: 429 };
                if (mode === 'late response') controller.abort(new Error('private'));
                if (mode === 'sign-out') current = false;
                return empty;
            }
        }, { signal: controller.signal, isCurrent: () => current, sleep: async (_, __, { signal }) => {
            controller.abort();
            signal.throwIfAborted();
        } });
        assert.deepEqual(result, { complete: false, reason: 'cancelled' });
        assert.equal(calls.length, 2);
        assert.equal(calls[1].config.isCurrent(), false);
        assert.deepEqual(ratings, {});
    }
});

test('individual request timeouts and the overall deadline reject late station lists', async () => {
    for (const [option, reason] of [['requestMs', 'timeout'], ['deadlineMs', 'time limit']]) {
        const { result, calls, stationIds } = await run({
            getStations: async () => { await new Promise(resolve => setTimeout(resolve, 15)); return firstStation(); }
        }, { [option]: 1 });
        assert.deepEqual(result, { complete: false, reason });
        assert.equal(calls.length, 1);
        assert.equal(stationIds, undefined);
    }
});

test('per-list page caps and the total request budget leave oversized imports incomplete', async () => {
    const { result, calls, stationIds, ratings } = await run({
        getStations: ({ startIndex }) => ({ totalStations: 1500, stations: stations(250, startIndex) }),
        getStationFeedback: ({ stationId, startIndex }) => ({ total: 60, feedback: [entry(startIndex, stationId)] })
    });
    assert.deepEqual(result, { complete: false, reason: 'request limit' });
    assert.equal(calls.length, 1200);
    assert.equal(calls.filter(c => c.path === '/v1/station/getStations').length, 4);
    assert.equal(calls.filter(c => c.data.stationId === 'station-0').length, 100);
    assert.equal(stationIds, undefined);
    assert.deepEqual(ratings, {});
});

const target = { listenerId: 'user', stationId: '12', recordingId: 'TR:7', positive: false, delayMs: 0 };

test('targeted lookup reads only the chosen station and sign, preserving the exact feedback ID', async () => {
    for (const [positive, feedbackId] of [[true, 741], [false, '9007199254740993']]) {
        const calls = [];
        const api = { request(path, data, options) {
            calls.push({ path, data, options });
            return { stationId: 12, positive, startIndex: data.startIndex, total: 101, listenerId: 'user',
                feedback: data.startIndex ? [entry(7, '12', { isPositive: positive, feedbackId })]
                    : Array.from({ length: 100 }, (_, i) => entry(i + 20, 12, { songTitle: 'Song 7' })) };
        } };
        assert.deepEqual(await lookupFeedback(api, { ...target, positive }), { feedbackId });
        assert.deepEqual(calls.map(c => c.data), [0, 100].map(startIndex =>
            ({ stationId: '12', positive, startIndex, pageSize: 100 })));
        assert.ok(calls.every(c => c.path === '/v1/station/getStationFeedback' &&
            c.options.background && c.options.signal && c.options.isCurrent()));
    }
});

test('a destructive action cannot use a partial or ambiguous lookup, including a later page', async () => {
    for (const [second, reason] of [
        [{ total: 2, feedback: [entry(7, 12, { feedbackId: 'different' })] }, 'ambiguous'],
        [{ total: 2, feedback: [entry(8, 12, { feedbackId: 'private-7' })] }, 'incomplete'],
        [{ total: 1, feedback: [] }, 'incomplete'],
        [{ total: 2, feedback: [] }, 'incomplete'],
        [{ total: 2, startIndex: 0, feedback: [entry(8, 12)] }, 'incomplete'],
        [{ total: 2, feedback: [entry(8, 12)], listenerId: 'other' }, 'listener changed'],
        [{ total: 2, feedback: [entry(8, 12)], error: 'private' }, 'request failed']
    ]) {
        let pages = 0;
        const result = await lookupFeedback({ request: () => ++pages === 1
            ? { total: 2, feedback: [entry(7, 12)] } : second }, target);
        assert.equal(pages, 2);
        assert.deepEqual(result, { reason });
    }
    let pages = 0;
    const api = { request: () => ({ total: 2000, feedback: [entry(++pages, 12)] }) };
    assert.deepEqual(await lookupFeedback(api, target), { reason: 'incomplete' });
    assert.equal(pages, 15);
});

test('a lookup rejects mismatched station, sign, recording, feedback and listener details', async () => {
    for (const row of [entry(7, '13'), entry(7, 12, { positive: true }), entry(7, 12, { isPositive: true }),
        entry(7, 12, { pandoraId: 'TR:8' }), entry(8, 12, { catalogId: 'TR:7' }),
        entry(7, 12, { rating: 1 }), entry(7, 12, { songRating: '1' }),
        ...[undefined, '', ' ', {}, 12.5, -1, Number.MAX_SAFE_INTEGER + 1].map(feedbackId => entry(7, 12, { feedbackId }))]) {
        assert.deepEqual(await lookupFeedback({ request: () => ({ total: 1, feedback: [row] }) }, target), { reason: 'incomplete' });
    }
    for (const patch of [{ positive: true }, { isPositive: true }, { stationId: '13' }, { success: false }, { stat: 'fail' }]) {
        const api = { request: () => ({ total: 1, feedback: [entry(7, 12)], ...patch }) };
        assert.deepEqual(await lookupFeedback(api, target), { reason: 'incomplete' });
    }
    for (const reply of [empty, { total: 1, feedback: [entry(8, 12, { songTitle: 'Song 7' })] }]) {
        assert.deepEqual(await lookupFeedback({ request: () => reply }, target), { reason: 'not found' });
    }
    assert.deepEqual(await lookupFeedback({ request: () => ({ total: 1,
        feedback: [entry(7, 12, { listenerId: 'other' })] }) }, target), { reason: 'listener changed' });
    let sent = 0;
    for (const patch of [{ stationId: '' }, { recordingId: 'S7' }, { recordingId: ['TR:7'] }, { positive: 'false' }]) {
        assert.deepEqual(await lookupFeedback({ request: () => sent++ }, { ...target, ...patch }), { reason: 'invalid' });
    }
    assert.equal(sent, 0);
});

test('a foreground removal lookup fails closed on cancellation, timeout and server refusal', async () => {
    for (const [error, reason] of [[{ status: 401 }, 'sign-in required'], [{ status: 429 }, 'rate limited'],
        [{ status: 429, errorString: 'STREAM_VIOLATION' }, 'stream conflict'], [{ errorCode: 1215 }, 'verification required'],
        [{ status: 503 }, 'service error']]) {
        let attempts = 0;
        const api = { request() { attempts++; throw { ...error, message: 'private' }; } };
        assert.deepEqual(await lookupFeedback(api, target), { reason });
        assert.equal(attempts, 1);
    }
    for (const mode of ['timeout', 'sign-out', 'abort']) {
        const controller = new AbortController();
        let current = true;
        const api = { async request() {
            if (mode === 'timeout') await new Promise(resolve => setTimeout(resolve, 12));
            if (mode === 'sign-out') current = false;
            if (mode === 'abort') controller.abort();
            return { total: 1, feedback: [entry(7, 12)] };
        } };
        const result = await lookupFeedback(api, { ...target, requestMs: 1,
            isCurrent: () => current, signal: controller.signal });
        assert.deepEqual(result, { reason: mode === 'timeout' ? 'timeout' : 'cancelled' });
    }
});

test('an interactive lookup respects a concurrent sync cooldown without issuing another request', async () => {
    const paused = Promise.withResolvers();
    const controller = new AbortController();
    let calls = 0;
    const api = { request(path) {
        if (path.endsWith('/getStations')) return firstStation();
        calls++;
        return { status: 429, retryAfterMs: 120000 };
    } };
    const syncing = readLibrary(api, { premium: false, delayMs: 1, signal: controller.signal,
        onStations() {}, onStation() {}, progress: update => { if (update.retryInSeconds) paused.resolve(); } });
    await paused.promise;
    try {
        assert.deepEqual(await lookupFeedback(api, { ...target, delayMs: 1 }), { reason: 'rate limited' });
        assert.equal(calls, 1);
    } finally {
        controller.abort();
    }
    assert.deepEqual(await syncing, { complete: false, reason: 'cancelled' });
});
