const test = require('node:test');
const assert = require('node:assert/strict');
const { RecentSongs, options, validOptions } = require('../smart-shuffle');

const song = (id, rating, token = 'play-' + id) => ({
    pandoraId: 'TR:' + id, trackToken: token, artistName: 'Artist', songTitle: 'Song ' + id,
    audioURL: 'https://fixture.invalid/' + token, rating
});
const avoid = { avoidRecent: true };
const prefer = { preferUnrated: true };
const both = { ...avoid, ...prefer };

test('Smart Shuffle is opt-in and keeps only recognized boolean flags', () => {
    for (const value of [true, 'yes', null, [], { preload: 1 }, { unknown: true }]) assert.equal(validOptions(value), false);
    assert.deepEqual(options(undefined), {});
    assert.deepEqual(options({ preload: false, preferUnrated: true }), { smart: prefer });
    assert.deepEqual(options({ preload: true, authToken: 'unused' }), { smart: { preload: true } });
});

test('the same recording on another station stays recent for exactly eight hours', () => {
    const recent = new RecentSongs();
    const tracks = [song(42, 0, 'another-station'), song(43, 1)];
    const now = 100000000;
    recent.remember({ musicId: 'S42' }, now);
    assert.equal(recent.pick(tracks, 0, avoid, now + 28800000 - 1), 1);
    assert.equal(recent.pick(tracks, 0, avoid, now + 28800000), 0);
    recent.remember({ catalogId: 'TR:42' });
    assert.equal(recent.pick(tracks, 0, both), 1, 'a fresh rated song beats an immediate repeat');
    recent.clear();
    assert.equal(recent.pick(tracks, 0, both), 0);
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
