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
    assert.equal(updates.length, calls.length);
    assert.ok(calls.every(c => c.config.background && c.config.signal && c.config.isCurrent));
    assert.ok(updates.every((u, i) => u.stage && u.requests === i + 1));
    assert.doesNotMatch(JSON.stringify({ updates, report }), /SECRET|https?:|TR:\d|AR:\d|AL:\d|Katy Perry/);
    return { calls, report };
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
    assert.equal(report.stations.eligibleForSample, 2);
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

test('Plus checks a bounded sample even for >1,000 stations and large feedback lists, without Premium calls', async () => {
    const { calls, report } = await run({
        getStations: ({ startIndex }) => ({ stations: stations(250, startIndex), totalStations: 1500 }),
        getStationFeedback: ({ stationId, startIndex }) => ({ total: 401, feedback:
            Array.from({ length: 100 }, (_, i) => entry(i + startIndex, stationId)) })
    }, { access: plus, currentId: 'SECRET-126' });
    assert.equal(report.requests, 37);
    assert.deepEqual([...new Set(calls.map(c => c.path))],
        ['/v1/station/getStations', '/v1/station/getStationFeedback', '/v1/search/fullSearch']);
    assert.equal(report.stations.outcome, 'page limit');
    assert.equal(report.stations.accepted, 1000);
    assert.equal(report.thumbsUp.currentStation.accepted, 200);
    assert.equal(report.thumbsDown.rows, 1600);
    assert.deepEqual(report.thumbsUp.stationResults, { 'page limit': 8 });
    const selected = calls.filter(c => c.data.positive && !c.data.startIndex).map(c => c.data.stationId);
    assert.equal(new Set(selected).size, 8);
    assert.equal(selected[0], 'SECRET-126');
    assert.equal(selected.at(-1), 'SECRET-999');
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

test('denied sample does not hammer the endpoint or turn untested stations into empty lists', async () => {
    const { report } = await run({
        getStations: () => ({ stations: stations(120) }),
        getStationFeedback: ({ positive }) => positive ? { errorString: 'NO_ENTITLEMENTS' } : empty,
        fullSearch: () => { throw new Error('SECRET'); }
    }, { access: plus });
    assert.equal(report.thumbsUp.stationsAttempted, 1);
    assert.equal(report.outcomes.thumbsUp['access denied'], 1);
    assert.equal(report.thumbsUp.stationResults.incomplete, 1);
    assert.equal(report.thumbsDown.stationResults.empty, 8);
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
