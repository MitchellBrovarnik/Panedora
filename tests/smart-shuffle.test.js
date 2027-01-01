const test = require('node:test');
const assert = require('node:assert/strict');
const { RecentSongs, options, validOptions, reconcileRound, weightedOrder } = require('../smart-shuffle');

const song = (id, rating, token = 'play-' + id) => ({
    pandoraId: 'TR:' + id, trackToken: token, artistName: 'Artist', songTitle: 'Song ' + id,
    audioURL: 'https://fixture.invalid/' + token, rating
});
const avoid = { avoidRecent: true };
const prefer = { preferUnrated: true };
const both = { ...avoid, ...prefer };

test('removing the first station of a new saved round cannot cause an immediate repeat', () => {
    const round = { name: 'Trip', remaining: ['C', 'B', 'A'], completed: [], recent: ['B'], next: ['B', 'C', 'A'] };
    assert.deepEqual(reconcileRound(round, ['A', 'B']),
        { name: 'Trip', remaining: ['A', 'B'], completed: [], recent: ['B'] });
    assert.deepEqual(reconcileRound(round, ['A', 'B', 'C']), round);
});

test('damaged round data cannot duplicate a turn or inject an invalid next round', () => {
    const round = { name: 'Trip', remaining: ['B'], completed: ['A'], recent: ['A'] };
    const ids = ['A', 'B'];
    assert.equal(reconcileRound({ ...round, remaining: ['A', 'B'] }, ids), null);
    assert.equal(reconcileRound({ ...round, recent: null }, ids), null);
    assert.deepEqual(reconcileRound({ ...round, next: ['A', 'A'] }, ids), round);
    assert.deepEqual(reconcileRound({ ...round, next: ['A', 'C'] }, ids), round);
});

test('weighted draws honor each count and avoid adjacent stations whenever the round permits it', () => {
    // Exercise every two-, three- and four-station combination with each
    // possible preceding station, including an unavoidable 3:1 repeat.
    for (let size = 2; size <= 4; size++) {
        const ids = ['a', 'b', 'c', 'd'].slice(0, size);
        for (let pattern = 0; pattern < 3 ** size; pattern++) {
            const weights = Object.fromEntries(ids.map((id, i) => [id, 1 + Math.floor(pattern / 3 ** i) % 3]));
            const expected = ids.flatMap(id => Array(weights[id]).fill(id));
            for (const previous of [null, ...ids]) {
                const order = weightedOrder(ids, weights, previous);
                assert.deepEqual([...order].sort(), expected);
                const repeats = order.filter((id, i) => id === (i ? order[i - 1] : previous));
                const minimum = Math.max(0, ...ids.map(id =>
                    2 * weights[id] - expected.length - Number(previous !== id)));
                assert.equal(repeats.length, minimum, [previous, ...order].join(' '));
            }
        }
    }
});

test('weighted checkpoints reject extra draws and validate the full next round before reuse', () => {
    const ids = ['a', 'b', 'c'];
    const weights = { a: 3, b: 2 };
    const round = { name: 'Trip', completed: ['a', 'b'], remaining: ['a', 'c', 'b', 'a'], recent: ['b'] };
    const next = ['b', 'a', 'c', 'a', 'b', 'a'];
    assert.deepEqual(reconcileRound({ ...round, next }, ids, weights), { ...round, next });
    assert.equal(reconcileRound(round, ids), null);
    assert.equal(reconcileRound({ ...round, completed: ['a', 'a', 'b'] }, ids, weights), null);
    assert.deepEqual(reconcileRound({ ...round, next: ['c', 'a', 'c', 'a', 'b', 'a'] }, ids, weights), round);
    const reduced = reconcileRound(round, ids, { b: 2 }, weights);
    assert.deepEqual(reduced.remaining, ['c', 'b']);
    assert.deepEqual(reduced.completed, ['a', 'b']);
});

test('a saved preview must match the weights of awake stations and exclude snoozed ones', () => {
    const ids = ['a', 'b', 'c'];
    const weights = { a: 2, c: 3 };
    const awake = new Set(['a', 'b']);
    const next = ['a', 'b', 'a'];
    const round = { name: 'Trip', completed: ['a', 'a'], remaining: ['b', 'c', 'c', 'c'], recent: ['a'] };
    const save = turns => reconcileRound({ ...round, next: turns }, ids, weights, weights, awake);
    assert.deepEqual(save(next), { ...round, next });
    assert.deepEqual(reconcileRound(save(next), [...awake], weights).next, next);
    assert.equal(reconcileRound(save(next), ids, weights).next, undefined, 'waking c invalidates the preview');
    for (const invalid of [['b', 'a'], ['a', 'b', 'b'], ['a', 'c', 'a'], [...next, 'c', 'c', 'c']]) {
        assert.deepEqual(save(invalid), round);
    }
});

test('Smart Shuffle is opt-in and keeps only recognized boolean flags', () => {
    for (const value of [true, 'yes', null, [], { preload: 1 }, { unknown: true }]) assert.equal(validOptions(value), false);
    assert.deepEqual(options(undefined), {});
    assert.deepEqual(options({ preload: false, preferUnrated: true }), { smart: prefer });
    assert.deepEqual(options({ preload: true, authToken: 'unused' }), { smart: { preload: true } });
});

test('DevTools explains a preload and its playback pick without sharing track details', () => {
    const reports = [];
    const recent = new RecentSongs(report => reports.push(report));
    const tracks = [song(1, 0), song(2, 1), song(3, 0), song(4, undefined), { isAd: true }, song(5, 0)];
    recent.remember(tracks[0]);
    const smart = { ...both, preload: true };
    assert.equal(recent.pick(tracks, 0, smart, Date.now(), 'Preload'), 2);
    assert.deepEqual(reports[0], { phase: 'Preload', picked: 3, candidates: [
        { position: 1, recent: 'yes', rating: 'unthumbed' },
        { position: 2, recent: 'no', rating: 'thumbed' },
        { position: 3, recent: 'no', rating: 'unthumbed' },
        { position: 4, recent: 'no', rating: 'unknown' }
    ] });
    recent.prioritize(tracks, 0, both);
    assert.deepEqual(reports[1], { ...reports[0], phase: 'Playback' });
    assert.equal(tracks[0].pandoraId, 'TR:3');
    recent.pick(tracks, 1, avoid);
    assert.equal(reports[2].candidates[0].rating, 'off');
    recent.pick(tracks, 0, prefer);
    assert.equal(reports[3].candidates[0].recent, 'off');
    recent.pick(tracks, 0, {});
    assert.equal(reports.length, 4);
});

test('the same recording on another station stays recent for exactly 12 hours', () => {
    const recent = new RecentSongs();
    const tracks = [song(42, 0, 'another-station'), song(43, 1)];
    const now = 100000000;
    recent.remember({ musicId: 'S42' }, now);
    assert.equal(recent.pick(tracks, 0, avoid, now + 10 * 3600000), 1);
    assert.equal(recent.pick(tracks, 0, avoid, now + 12 * 3600000 - 1), 1);
    assert.equal(recent.pick(tracks, 0, avoid, now + 12 * 3600000), 0);
    recent.remember({ catalogId: 'TR:42' });
    assert.equal(recent.pick(tracks, 0, both), 1, 'a fresh rated song beats an immediate repeat');
    recent.clear();
    assert.equal(recent.pick(tracks, 0, both), 0);
});

test('restoring History preserves the original 12-hour boundary, including across stations', () => {
    const recent = new RecentSongs();
    const now = 100000000, cutoff = now - 12 * 3600000;
    const tracks = [{ ...song(42, 0, 'other-station'), pandoraId: undefined, musicId: 'S42' }, song(43, 0)];
    assert.equal(recent.restoreHistory([
        { catalogId: 'TR:42', started: cutoff + 1000 }, { catalogId: 'TR:42', started: cutoff + 500 },
        { catalogId: 'TR:43', started: cutoff }, { catalogId: 'TR:43', started: now + 1 }, null
    ], now), true);
    assert.equal(recent.pick(tracks, 0, avoid, now + 999), 1);
    assert.equal(recent.pick(tracks, 0, avoid, now + 1000), 0);
    assert.equal(recent.pick(tracks, 0, prefer, now), 0, 'mixes can still opt out of repeat avoidance');
    assert.equal(recent.restoreHistory(Array(2001), now), false);
    assert.equal(recent.restoreHistory({}, now), false);
    assert.equal(recent.pick(tracks, 0, avoid, now), 1);
});

test('older History rows use artist and title while distinct catalog recordings stay separate', () => {
    const recent = new RecentSongs();
    const tracks = [song(1, 0), song(2, 0)];
    const legacy = { artist: ' ARTIST ', title: 'song 1 ', started: Date.now() };
    recent.restoreHistory([legacy]);
    assert.equal(recent.pick(tracks, 0, avoid), 1);
    recent.restoreHistory([{ ...legacy, catalogId: 'TR:3' }]);
    assert.equal(recent.pick(tracks, 0, avoid), 0);
    recent.remember(tracks[0]);
    recent.restoreHistory([]);
    assert.equal(recent.pick(tracks, 0, avoid), 1, 'switching off saved History keeps session plays');
    recent.clear();
    assert.equal(recent.pick(tracks, 0, avoid), 0);
});

test('songs without stable IDs use artist and title, never a shared track token by itself', () => {
    const recent = new RecentSongs();
    recent.remember({ artistName: ' Artist ', songTitle: 'Song 1' });
    const tracks = [song(1, 0), song(1, 0)];
    for (const t of tracks) delete t.pandoraId;
    tracks[1].artistName = 'Cover artist';
    assert.equal(recent.pick(tracks, 0, avoid), 1);
});

test('choose an explicit zero before missing ratings and known thumbs, preserving ties', () => {
    const recent = new RecentSongs();
    const tracks = [song(1, 1), { ...song(2), songRating: '-1' }, song(3), song(4, '0'), song(5, 0)];
    assert.equal(recent.pick(tracks, 0, prefer), 3);
    assert.equal(recent.pick(tracks.slice(0, 3), 0, prefer), 2);
    assert.equal(recent.pick(tracks, 0, avoid), 0);
    assert.equal(recent.pick(tracks, 0, { preload: true }), 0);
    recent.prioritize(tracks, 1, prefer);
    assert.deepEqual(tracks.map(t => t.pandoraId), ['TR:1', 'TR:4', 'TR:2', 'TR:3', 'TR:5']);
});

test('all songs thumbed or heard falls back to the original first song, including a single candidate', () => {
    const recent = new RecentSongs();
    const rated = [song(1, -1), song(2, 1), song(3, -1)];
    rated.forEach(t => recent.remember(t));
    assert.equal(recent.pick(rated, 0, both), 0);
    assert.equal(recent.pick(rated.slice(0, 1), 0, both), 0);
    assert.equal(recent.pick([], 0, both), 0);
});

test('a non-music item, advertisement or malformed entry is never moved or crossed', () => {
    const recent = new RecentSongs();
    for (const barrier of [{ trackType: 'ArtistMessage' }, { isAd: true }, { adToken: 'X' }, { audioURL: '' }]) {
        assert.equal(recent.pick([song(1, 1), { ...song(2, 0), ...barrier }, song(3, 0)], 0, both), 0);
    }
});

test('simulated road trip with 3,277 rated songs and changing tokens across 160 station turns', () => {
    const recent = new RecentSongs();
    const rated = Array.from({ length: 3277 }, (_, i) => song(i + 1, i % 2 ? 1 : -1));
    const heard = new Set();
    for (let i = 0; i < 160; i++) {
        const now = 100000000 + i * 180000;
        const fragment = [rated[i], rated[rated.length - 1 - i], song(5000 + Math.max(0, i - 1), 0, 'new-' + i), song(5000 + i, 0)];
        const selected = fragment[recent.pick(fragment, 0, both, now)];
        assert.equal(selected.rating, 0);
        assert.equal(heard.has(selected.pandoraId), false);
        heard.add(selected.pandoraId);
        recent.remember(selected, now);
    }
    assert.equal(heard.size, 160);
});
