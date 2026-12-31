const test = require('node:test');
const assert = require('node:assert/strict');
const { checkLibrary, libraryAccess } = require('../library-diagnostics');

const premium = libraryAccess({ config: { branding: 'PandoraPremium', flags: ['onDemand', 'SECRET'] } }, true);
const plus = libraryAccess({ config: { branding: 'PandoraPlus' } }, false);
const stations = (n, start = 0) => Array.from({ length: n }, (_, i) => ({ stationId: 'SECRET-' + (start + i) }));
const empty = { feedback: [], total: 0 };
const entry = (id, stationId, extra) => ({ musicId: 'S' + id, feedbackId: 'SECRET-feedback-' + id, stationId,
    artistName: 'SECRET', songTitle: 'SECRET', albumTitle: 'SECRET', albumArt: [{ url: 'https://SECRET' }], ...extra });

async function run(replies, options = {}) {
    const calls = [], updates = [];
    const api = { request: async (path, data, config) => {
        calls.push({ path, data, config });
        return replies[path.split('/').pop()]?.(data, config) ?? { items: [] };
    } };
    const report = await checkLibrary(api, {
        access: premium, isCurrent: () => true, signal: new AbortController().signal,
        progress: update => updates.push(update), isShuffleStation: s => s.isShuffle,
        delayMs: 0, ...options
    });
    assert.equal(calls.length, report.requests);
    const requests = updates.filter(u => !u.retryInSeconds);
    assert.equal(requests.length, calls.length);
    assert.ok(calls.every(c => c.config.background && c.config.signal && c.config.isCurrent));
    assert.ok(requests.every((u, i) => u.stage && u.requests === i + 1));
    assert.doesNotMatch(JSON.stringify({ updates, report }), /SECRET|https?:|TR:\d|AR:\d|AL:\d|Katy Perry/);
    return { calls, report, updates };
}

test('count old station thumbs across overlapping pages, match known feedback and resolve distinct recordings', async () => {
    const { calls, report } = await run({
        getStations: () => ({ stations: [...stations(2), { stationId: 'SECRET-2', isShuffle: true },
            { stationId: 'SECRET-3', isThumbprint: true }], totalStations: '4' }),
        getStationFeedback: ({ stationId, positive, startIndex }) => {
            if (!positive) return stationId === 'SECRET-0' ? { feedback: [entry(2, stationId)], total: 1 } : empty;
            if (stationId === 'SECRET-1') return { feedback: [entry(1, stationId), entry(5, stationId, {
                pandoraId: 'TR:2', musicId: null, artistId: 'AR:15', albumId: 'AL:22', trackLength: 120
            })], total: '2' };
            return { feedback: (startIndex ? [3, 4] : [1, 3]).map(id => entry(id, stationId)), total: '3' };
        },
        annotateObjects: () => ({ annotations: { 'TR:2': { SECRET: 'SECRET', isCollected: true } } })
    }, { currentId: 'SECRET-1', recent: ['SECRET-feedback-5'], mixes: { presets: [{ name: 'SECRET', weights: {} }],
        rounds: [{ name: 'SECRET' }] } });
    assert.deepEqual(report.localMixes, { presets: 1, weighted: 1, savedRounds: 1 });
    assert.equal(report.stations.eligibleForFeedback, 2);
    assert.equal(report.thumbsUp.rows, 5);
    assert.deepEqual(report.thumbsUp.stationResults, { complete: 2 });
    assert.equal(report.thumbsUp.duplicates, 1);
    assert.equal(report.thumbsUp.pages, 3);
    assert.equal(report.thumbsUp.sumOfReportedTotals, 5);
    assert.equal(report.thumbsUp.currentStation.accepted, 2);
    assert.equal(report.thumbsUp.recentMatchesByFeedbackId, 1);
    assert.equal(report.thumbsUp.distinctRecordings, 4);
    assert.equal(report.thumbsUp.onMultipleStations, 1);
    assert.equal(report.thumbsUp.withArtistId, 1);
    assert.equal(report.thumbsUp.withAlbumId, 1);
    assert.equal(report.thumbsDown.rows, 1);
    assert.equal(report.inBothDirections, 1);
    assert.equal(report.catalog.likedTracks.markers.isCollected.yes, 1);
    assert.deepEqual(calls.filter(c => c.data.positive).map(c => c.data.startIndex), [0, 0, 2]);
    assert.deepEqual(calls.at(-1).data.pandoraIds, ['TR:1', 'TR:2', 'TR:3', 'TR:4']);
});

test('every eligible station is checked in both directions, including pages after the first 200 ratings', async () => {
    const { calls, report, updates } = await run({
        getStations: () => ({ stations: stations(125), totalStations: '125' }),
        getSortedByTypes: () => ({ totalCount: 0 }), getSortedPlaylists: () => ({ totalCount: 0 }),
        getStationFeedback: ({ stationId, positive, pageSize, startIndex }) => {
            const total = stationId === 'SECRET-104' ? (positive ? 5 : 0) : (positive ? 203 : 101);
            const feedback = Array.from({ length: Math.min(total - startIndex, pageSize) },
                (_, i) => entry(10000 + startIndex + i, stationId));
            return { total, feedback };
        }
    }, { currentId: 'SECRET-104' });
    assert.equal(report.format, 'Panedora library check v3');
    assert.equal(report.partial, false);
    assert.deepEqual(report.feedbackCoverage, { eligible: 125, completeBothDirections: 125, incompleteOrUnchecked: 0 });
    assert.equal(report.thumbsUp.currentStation.accepted, 5);
    assert.equal(report.thumbsDown.currentStation.accepted, 0);
    assert.equal(report.thumbsUp.rows, 124 * 203 + 5);
    assert.equal(report.thumbsDown.rows, 124 * 101);
    assert.equal(report.thumbsUp.pages, 124 * 3 + 1);
    assert.equal(report.thumbsDown.pages, 124 * 2 + 1);
    const reads = calls.filter(c => c.path === '/v1/station/getStationFeedback');
    assert.equal(reads[0].data.stationId, 'SECRET-104');
    for (const positive of [true, false]) {
        const firstPages = reads.map(c => c.data).filter(d => d.positive === positive && !d.startIndex);
        assert.equal(firstPages.length, 125);
        assert.equal(new Set(firstPages.map(d => d.stationId)).size, 125);
    }
    const progress = updates.filter(u => u.station !== undefined);
    assert.equal(progress.length, reads.length);
    assert.equal(progress[0].station, 1);
    assert.equal(progress.at(-1).station, 125);
    assert.ok(progress.every(u => u.totalStations === 125));
    assert.equal(calls.at(-1).data.pandoraIds.length, 20);
});

test('Plus pages through stations without any Premium calls', async () => {
    const { calls, report } = await run({
        getStations: ({ startIndex }) => ({ stations: stations(startIndex ? 15 : 250, startIndex), totalStations: 265 }),
        getStationFeedback: () => empty
    }, { access: plus, currentId: 'SECRET-260' });
    assert.equal(report.requests, 533);
    assert.deepEqual([...new Set(calls.map(c => c.path))],
        ['/v1/station/getStations', '/v1/station/getStationFeedback', '/v1/search/fullSearch']);
    assert.equal(report.stations.outcome, 'complete');
    assert.equal(report.stations.accepted, 265);
    assert.equal(report.feedbackCoverage.completeBothDirections, 265);
    assert.equal(report.savedCollectionLists.skipped, 'Premium only');
    assert.equal(calls[2].data.stationId, 'SECRET-260');
});

test('global request budget and per-station page cap keep unusually large checks bounded and partial', async () => {
    const { report } = await run({
        getStations: ({ startIndex }) => ({ stations: stations(250, startIndex), totalStations: 1500 }),
        getStationFeedback: ({ stationId, startIndex }) => ({ total: 6000, feedback: [entry(startIndex, stationId)] })
    }, { access: plus });
    assert.equal(report.requests, 1200);
    assert.equal(report.stopped, 'request limit');
    assert.equal(report.partial, true);
    assert.equal(report.stations.outcome, 'page limit');
    assert.equal(report.stations.accepted, 1000);
    assert.ok(report.thumbsUp.stationResults['page limit'] > 0);
    assert.equal(report.feedbackCoverage.completeBothDirections, 0);
});

test('repeated, unrelated, missing, invalid or partial feedback is distinct from confirmed empty', async () => {
    const { report } = await run({
        getStations: () => ({ stations: [...stations(7), ...stations(1), {}], totalStations: 8 }),
        getStationFeedback: ({ stationId, positive, startIndex }) => {
            if (!positive) return empty;
            switch (stationId) {
                case 'SECRET-0': return { feedback: [entry(1, stationId)], total: 2 };
                case 'SECRET-1': return { feedback: [entry(2, 'SECRET-other'), entry(3, stationId, { isPositive: false })] };
                case 'SECRET-2': return { feedback: [entry(4, stationId)], total: startIndex ? 4 : 2 };
                case 'SECRET-3': return { feedback: [entry(5, stationId, { musicId: null })] };
                case 'SECRET-4': return { feedback: [] };
                case 'SECRET-5': return { feedback: 'SECRET' };
                default: return { feedback: [], total: 3 };
            }
        }
    });
    assert.equal(report.stations.outcome, 'no new rows');
    assert.deepEqual(report.thumbsUp.stationResults, { 'no new rows': 2, 'unreliable total': 1,
        'short page without total': 1, 'empty without total': 1, 'missing list': 1, incomplete: 1 });
    assert.deepEqual(report.thumbsDown.stationResults, { empty: 7 });
    assert.equal(report.thumbsUp.rejected, 2);
    assert.equal(report.thumbsUp.withRecordingId, 2);
});

test('unconfirmed and conflicting plan signals stop before the first read', async () => {
    for (const config of [{ branding: 'SECRET' }, { branding: 'PandoraPlus', flags: ['onDemand'] }]) {
        const { report } = await run({}, { access: libraryAccess({ config }, false) });
        assert.equal(report.requests, 0);
        assert.equal(report.stopped, 'plan unconfirmed');
    }
});

test('halt on rate limits, expired sessions, verification, and service failures without copying errors', async () => {
    for (const [reason, error] of [['rate limited', { status: 429 }], ['sign-in required', { errorCode: 1000 }],
        ['verification required', { status: 403, errorCode: 1215 }], ['service error', { status: 503 }]]) {
        const { report } = await run({ getStations: () => {
            const raw = { ...error, errorString: 'SECRET', body: { SECRET: 'SECRET' } };
            if (error.status) throw raw;
            return raw;
        } });
        assert.equal(report.stopped, reason);
        assert.equal(report.requests, 1);
        assert.equal(report.stations.outcome, 'incomplete');
        assert.equal(report.outcomes.stations[reason], 1);
    }
});

test('denied thumbs request does not hammer the endpoint or turn untested stations into empty lists', async () => {
    const { report } = await run({
        getStations: () => ({ stations: stations(120) }),
        getStationFeedback: ({ positive }) => positive ? { errorString: 'NO_ENTITLEMENTS' } : empty,
        fullSearch: () => { throw new Error('SECRET'); }
    }, { access: plus });
    assert.equal(report.thumbsUp.stationsAttempted, 1);
    assert.equal(report.outcomes.thumbsUp['access denied'], 1);
    assert.equal(report.thumbsUp.stationResults.incomplete, 1);
    assert.equal(report.thumbsDown.stationResults.empty, 120);
    assert.equal(report.outcomes.fullSearch['request failed'], 1);
});

test('timeout, total deadline and cancellation interrupt work without accepting a late response', async () => {
    const replies = { getStations: async () => {
        await new Promise(resolve => setTimeout(resolve, 20));
        return { stations: stations(20) };
    } };
    for (const [option, reason] of [['requestMs', 'timeout'], ['deadlineMs', 'time limit']]) {
        const { report } = await run(replies, { [option]: 1 });
        assert.equal(report.stopped, reason);
        assert.equal(report.requests, 1);
        assert.equal(report.stations.accepted, 0);
    }
    const controller = new AbortController();
    const pending = run(replies, { signal: controller.signal });
    controller.abort();
    await assert.rejects(pending, { name: 'AbortError' });
});

const emptyStations = () => ({ stations: [], totalStations: 0 });
const collectionItem = id => ({ pandoraId: id, pandoraType: id.split(':')[0], name: 'SECRET',
    addedTime: 1712645025631, updatedTime: 1712645025631 });

test('Premium reads separate saved lists with pagination, excludes related catalog rows and compares current and liked songs', async () => {
    const { calls, report } = await run({
        getStations: () => ({ stations: stations(1), totalStations: 1 }),
        getStationFeedback: ({ positive, stationId }) => positive ?
            { total: 2, feedback: [entry(1, stationId), entry(2, stationId)] } : empty,
        getSortedByTypes: ({ request: { typePrefixes: [type], offset } }) => {
            const base = { listenerId: 'SECRET-listener', version: 9834002, offset };
            if (type === 'AR') return { ...base, totalCount: '42', items:
                Array.from({ length: offset ? 2 : 40 }, (_, i) => collectionItem('AR:' + (offset + i + 1))),
                annotations: { 'AR:1': { icon: { artUrl: 'https://SECRET' } }, 'AR:89': { name: 'SECRET' } } };
            if (type === 'AL') return { ...base, totalCount: 3, items: [
                { ...collectionItem('AL:1'), collectedTrackCount: 4 },
                { ...collectionItem('AL:2'), collectedTrackCount: 5 }, collectionItem('AL:3')
            ], annotations: { 'AL:1': { trackCount: 5 }, 'AL:2': { tracks: Array(5).fill('TR:1') } } };
            if (type === 'TR') return { ...base, totalCount: 1, items: [{ ...collectionItem('TR:2'), albumPandoraId: 'AL:1' }] };
        },
        getSortedPlaylists: ({ request: { offset } }) => ({
            listenerId: 'SECRET-listener', offset, totalCount: 2, version: 9834002, items: [
                { ...collectionItem('PL:71:7821334'), editable: true, totalTracks: 11 }, collectionItem('PL:90:7821334')
            ]
        }),
        annotateObjects: () => ({ annotations: { 'TR:1': { artistId: 'AR:42', albumId: 'AL:1' },
            'AR:42': { name: 'SECRET' }, 'AL:1': { name: 'SECRET' } } })
    }, { currentTrack: 'TR:1', listenerId: 'SECRET-listener' });
    assert.equal(report.partial, false);
    const lists = report.savedCollectionLists;
    assert.equal(lists.artists.accepted, 42);
    assert.equal(lists.artists.pages, 2);
    assert.equal(lists.artists.withArtwork, 1);
    assert.equal(lists.artists.withAnnotation, 1);
    assert.deepEqual(lists.albums.trackCoverage, { full: 1, partial: 1, unknown: 1 });
    assert.equal(lists.playlists.accepted, 2);
    assert.equal(lists.playlists.withName, 2);
    assert.equal(lists.playlists.withAnnotation, 0);
    assert.equal(lists.playlists.withTrackCount, 1);
    assert.deepEqual(lists.playlists.editable, { yes: 1, no: 0, unknown: 1 });
    assert.equal(lists.songs.withAlbumId, 1);
    assert.deepEqual(report.likedRecordingsInSavedSongs, { yes: 1, no: 1, unknown: 0 });
    assert.equal(report.catalog.currentTrack.inSavedList, false);
    assert.equal(report.catalog.currentAlbum.inSavedList, true);
    assert.equal(report.catalog.currentArtist.inSavedList, true);
    assert.doesNotMatch(JSON.stringify(report), /1712645025631|7821334|9834002|PL:/);
    assert.deepEqual(calls.filter(c => c.path === '/v6/collections/getSortedByTypes').map(c => c.data),
        [['AR', 0], ['AL', 0], ['TR', 0], ['AR', 40]].map(([type, offset]) => ({
            request: { sortOrder: type === 'AR' ? 'ALPHA' : 'MOST_RECENT_ADDED', typePrefixes: [type], offset, limit: 40, annotationLimit: 40 }
        })));
    assert.deepEqual(calls.find(c => c.path === '/v6/collections/getSortedPlaylists').data, {
        request: { sortOrder: 'MOST_RECENT_MODIFIED', offset: 0, limit: 40, annotationLimit: 40 },
        isRecentModifiedPlaylists: false, allowedTypes: ['TR', 'AM']
    });
    assert.deepEqual([...new Set(calls.map(c => c.path))], ['/v1/station/getStations',
        '/v6/collections/getSortedByTypes', '/v6/collections/getSortedPlaylists', '/v1/station/getStationFeedback',
        '/v1/search/fullSearch', '/v3/sod/search', '/v4/catalog/annotateObjects']);
});

test('confirmed empty, missing, failed and short saved lists stay distinct, including on a 200 response', async () => {
    const { report } = await run({
        getStations: () => ({ stations: stations(1), totalStations: 1 }),
        getStationFeedback: ({ stationId, positive }) => positive ? { total: 1, feedback: [entry(1, stationId)] } : empty,
        getSortedByTypes: ({ request: { typePrefixes: [type] } }) => {
            if (type === 'AR') return { totalCount: 0 };
            if (type === 'AL') return { totalCount: 20, annotations: { 'AL:1': { name: 'SECRET' } } };
            return { errorString: 'NO_ENTITLEMENTS', error: 'SECRET' };
        },
        getSortedPlaylists: () => ({ items: [collectionItem('PL:1:2')] }),
        annotateObjects: () => ({ 'TR:1': { artistId: 'AR:2', albumId: 'AL:3' } })
    }, { currentTrack: 'TR:1' });
    assert.equal(report.partial, true);
    assert.equal(report.savedCollectionLists.artists.outcome, 'empty');
    assert.equal(report.savedCollectionLists.albums.outcome, 'missing list');
    assert.equal(report.savedCollectionLists.playlists.outcome, 'no total');
    assert.equal(report.savedCollectionLists.songs.outcome, 'incomplete');
    assert.equal(report.outcomes.savedSongs['access denied'], 1);
    assert.equal(report.catalog.currentTrack.inSavedList, null);
    assert.equal(report.catalog.currentArtist.inSavedList, false);
    assert.equal(report.catalog.currentAlbum.inSavedList, null);
    assert.deepEqual(report.likedRecordingsInSavedSongs, { yes: 0, no: 0, unknown: 1 });
    assert.equal(report.feedbackCoverage.completeBothDirections, 1);
});

test('overlap, changing totals, malformed rows, repeated pages and changed versions cannot inflate collections', async () => {
    const { report } = await run({
        getStations: emptyStations,
        getSortedByTypes: ({ request: { typePrefixes: [type], offset } }) => {
            const items = [collectionItem(type + ':1')];
            if (type === 'AR') return { totalCount: 2, items: offset ? [...items, collectionItem('AR:2')] : items };
            if (type === 'AL') return { totalCount: 2, items, version: offset + 1 };
            return { totalCount: 2 + offset, items };
        },
        getSortedPlaylists: () => ({ totalCount: 3,
            items: [null, { pandoraId: 'SECRET' }, collectionItem('TR:1'), collectionItem('PL:112')] })
    });
    const { artists, albums, playlists, songs } = report.savedCollectionLists;
    assert.equal(artists.duplicates, 1);
    assert.equal(artists.accepted, 2);
    assert.equal(artists.outcome, 'complete');
    assert.equal(albums.outcome, 'collection changed');
    assert.equal(songs.outcome, 'unreliable total');
    assert.equal(playlists.rejected, 6);
    assert.equal(playlists.outcome, 'no new rows');
    assert.equal(playlists.accepted, 1);
    assert.equal(report.partial, true);
});

test('mismatched listener stops the run and drops previously read counts', async () => {
    const { calls, report } = await run({
        getStations: emptyStations, getSortedByTypes: () => ({ listenerId: 'SECRET-other', totalCount: 0 })
    }, { listenerId: 'SECRET-current' });
    assert.equal(calls.length, 2);
    assert.equal(report.stopped, 'collection listener changed');
    assert.equal(report.partial, true);
    assert.equal(report.savedCollectionLists, undefined);
    assert.equal(report.stations, undefined);
});

test('rate limit stops a multi-page saved list without retrying or starting feedback reads', async () => {
    const { calls, report } = await run({
        getStations: () => ({ stations: stations(125), totalStations: 125 }),
        getSortedByTypes: ({ request: { typePrefixes: [type], offset } }) => {
            if (offset) throw { status: 429, message: 'SECRET' };
            return { totalCount: 43, items: [collectionItem(type + ':1')] };
        }, getSortedPlaylists: () => ({ totalCount: 0 })
    });
    assert.equal(calls.length, 6);
    assert.equal(report.stopped, 'rate limited');
    assert.equal(report.savedCollectionLists.artists.accepted, 1);
    assert.equal(report.savedCollectionLists.artists.outcome, 'incomplete');
    assert.equal(report.savedCollectionLists.songs.outcome, 'incomplete');
    assert.equal(report.feedbackCoverage.incompleteOrUnchecked, 125);
    assert.equal(report.thumbsUp.stationsAttempted, 0);
});

test('one unavailable station leaves a gap while the other 124 stations still get both reads', async () => {
    const { report } = await run({
        getStations: () => ({ stations: stations(125), totalStations: 125 }),
        getStationFeedback: ({ stationId }) => {
            if (stationId === 'SECRET-41') throw { status: 404 };
            return empty;
        }
    }, { access: plus });
    assert.equal(report.partial, true);
    assert.equal(report.thumbsUp.stationsAttempted, 125);
    assert.equal(report.thumbsDown.stationsAttempted, 125);
    assert.equal(report.feedbackCoverage.completeBothDirections, 124);
    assert.equal(report.feedbackCoverage.incompleteOrUnchecked, 1);
});

test('mislabeled feedback cannot be counted as an empty station', async () => {
    const { report } = await run({
        getStations: () => ({ stations: stations(1), totalStations: 1 }),
        getStationFeedback: () => ({ feedback: [entry(1, 'SECRET-other')], total: 0 })
    }, { access: plus, currentId: 'SECRET-0' });
    assert.equal(report.partial, true);
    assert.equal(report.thumbsUp.currentStation.outcome, 'unreliable total');
    assert.equal(report.thumbsDown.currentStation.outcome, 'unreliable total');
});

test('a throttle after 60 feedback reads waits and continues at station 31 without double counting', async () => {
    let elapsed = 0;
    const times = [];
    const { calls, report, updates } = await run({
        getStations: () => ({ stations: stations(125), totalStations: 125 }),
        getSortedByTypes: () => ({ totalCount: 0 }),
        getSortedPlaylists: ({ request: { offset } }) => ({ totalCount: 50, offset,
            items: Array.from({ length: offset ? 10 : 40 }, (_, i) => collectionItem('PL:' + (offset + i + 1))) }),
        getStationFeedback: ({ positive, stationId }) => {
            times.push(elapsed);
            if (times.length === 61) throw { status: 429, errorString: 'SECRET' };
            return positive ? { total: 1, feedback: [entry(1, stationId)] } : empty;
        }
    }, { delayMs: undefined, sleep: async ms => { elapsed += ms; } });
    assert.equal(calls[66].data.stationId, 'SECRET-30');
    assert.equal(calls[66].data.positive, true);
    assert.deepEqual(calls[67].data, calls[66].data);
    assert.equal(calls[68].data.positive, false);
    assert.equal(times.length, 251);
    for (let i = 1; i < times.length; i++) assert.equal(times[i] - times[i - 1], i === 61 ? 90000 : 1500);
    const countdown = updates.filter(u => u.retryInSeconds);
    assert.equal(countdown[0].retryInSeconds, 90);
    assert.equal(countdown.at(-1).retryInSeconds, 1);
    assert.ok(countdown.every(u => u.station === 31 && u.totalStations === 125 && u.requests === 67));
    assert.equal(report.feedbackPauses, 1);
    assert.equal(report.feedbackRetriesSucceeded, 1);
    assert.equal(report.outcomes.thumbsUp['rate limited'], 1);
    assert.equal(report.partial, false);
    assert.equal(report.thumbsUp.rows, 125);
    assert.equal(report.thumbsUp.distinctRecordings, 1);
    assert.equal(report.feedbackCoverage.completeBothDirections, 125);
});

test('respect a longer server delay on a later page and keep the first page intact', async () => {
    const offsets = [];
    let elapsed = 0;
    const { report } = await run({
        getStations: () => ({ stations: stations(1), totalStations: 1 }),
        getStationFeedback: ({ startIndex, stationId, positive }) => {
            if (positive) return empty;
            offsets.push(startIndex);
            if (offsets.length === 2) throw { status: 429, retryAfterMs: 122500 };
            return { total: 101, feedback: Array.from({ length: startIndex ? 1 : 100 },
                (_, i) => entry(startIndex + i, stationId)) };
        }
    }, { access: plus, sleep: async ms => { elapsed += ms; } });
    assert.deepEqual(offsets, [0, 100, 100]);
    assert.equal(elapsed, 122500);
    assert.equal(report.thumbsDown.rows, 101);
    assert.equal(report.thumbsDown.duplicates, 0);
    assert.equal(report.partial, false);
});

test('stream conflicts, repeated throttles and waits outside the deadline stop safely', async () => {
    for (const [error, stopped, attempts] of [
        [{ status: 429, errorString: 'STREAM_VIOLATION' }, 'stream conflict', 1],
        [{ status: 429, errorCode: 1215 }, 'verification required', 1],
        [{ status: 429, retryAfterMs: Infinity }, 'rate limited', 1],
        [{ status: 429, retryAfterMs: 1200001 }, 'rate limited', 1],
        [{ status: 429 }, 'rate limited', 2]
    ]) {
        const { report, calls } = await run({
            getStations: () => ({ stations: stations(2), totalStations: 2 }),
            getStationFeedback: () => { throw error; }
        }, { access: plus, sleep: async () => {} });
        assert.equal(report.stopped, stopped);
        assert.equal(report.partial, true);
        assert.equal(calls.length, 1 + attempts);
        assert.equal(report.feedbackPauses, attempts - 1);
        assert.equal(report.feedbackRetriesSucceeded, 0);
        assert.equal(report.feedbackCoverage.incompleteOrUnchecked, 2);
    }
});

test('stop after four separate pauses even when each retry succeeded', async () => {
    let attempts = 0;
    const { report } = await run({
        getStations: () => ({ stations: stations(125), totalStations: 125 }),
        getStationFeedback: () => {
            if (++attempts % 2) throw { status: 429 };
            return empty;
        }
    }, { access: plus, sleep: async () => {} });
    assert.equal(report.stopped, 'rate limited');
    assert.equal(attempts, 9);
    assert.equal(report.feedbackPauses, 4);
    assert.equal(report.feedbackRetriesSucceeded, 4);
    assert.equal(report.feedbackCoverage.completeBothDirections, 2);
});

test('cancel and session replacement interrupt the cooldown with no subsequent request', async () => {
    for (const action of ['cancel', 'replace']) {
        const controller = new AbortController();
        let attempts = 0, current = true;
        const pending = run({
            getStations: () => ({ stations: stations(125), totalStations: 125 }),
            getStationFeedback: () => { attempts++; throw { status: 429 }; }
        }, { access: plus, signal: controller.signal, isCurrent: () => current,
            sleep: async (_ms, _, { signal }) => {
                if (action === 'cancel') controller.abort();
                else current = false;
                signal.throwIfAborted();
            } });
        await assert.rejects(pending, action === 'cancel' ? { name: 'AbortError' } : /Check cancelled/);
        assert.equal(attempts, 1);
    }
});
