const test = require('node:test');
const assert = require('node:assert/strict');
const { createLyricsLookup } = require('../lyrics');

const record = { artistName: 'Test Singer', trackName: 'Title (Part II)', albumName: 'Album', duration: 181 };
const timed = { ...record, syncedLyrics: '[0:02]First line' };
const plain = { ...record, plainLyrics: 'Plain text' };
function fixture(...responses) {
    const calls = [];
    const lookup = createLyricsLookup('1.2.8', async (url, options) => {
        calls.push({ url: new URL(url), options });
        const response = responses.shift();
        if (response instanceof Error) throw response;
        return typeof response === 'number'
            ? { status: response, headers: new Headers({ 'Retry-After': '5' }) }
            : { ok: true, json: async () => response };
    });
    return { calls, lookup: (title = record.trackName) => lookup(record.artistName, title, record.albumName, 180) };
}

test('keeps meaningful parentheticals and never sends album or duration to LRCLIB', async () => {
    const { calls, lookup } = fixture(timed);
    assert.equal((await lookup()).lyrics, timed.syncedLyrics);
    assert.equal(calls.length, 1);
    assert.deepEqual(Object.fromEntries(calls[0].url.searchParams), { artist_name: record.artistName, track_name: record.trackName });
    assert.match(calls[0].options.headers['User-Agent'], /Panedora\/1.2.8 .*panedora.app/);
});

test('plain exact matches still search for timing and skip unrelated tracks and mismatched edits', async () => {
    const { calls, lookup } = fixture(plain, [
        { ...timed, artistName: 'Someone else', syncedLyrics: '[0:01]Different artist' },
        { ...timed, duration: 205, syncedLyrics: '[0:01]Long edit' },
        { ...timed, trackName: 'Title (Part II) - Live', syncedLyrics: '[0:01]Live' },
        { ...timed, albumName: 'Other', syncedLyrics: '[0:01]Other' },
        timed
    ]);
    assert.equal((await lookup()).lyrics, timed.syncedLyrics);
    assert.equal(calls.length, 2);
});

test('searches without release tags on a miss, keeping the actual song title', async () => {
    const { lookup, calls } = fixture(404, [timed]);
    assert.equal((await lookup('Title (Part II) (Album Version)')).lyrics, timed.syncedLyrics);
    assert.equal(calls[1].url.searchParams.get('track_name'), record.trackName);
});

test('keeps usable plain text if the follow-up fails and reports absence separately', async () => {
    assert.equal((await fixture(plain, new Error('offline')).lookup()).lyrics, plain.plainLyrics);
    assert.match((await fixture({}, []).lookup()).error, /not found/);
});

test('a rate limit stops further lookups during Retry-After', async () => {
    const { lookup, calls } = fixture(429);
    assert.match((await lookup()).error, /limited/);
    assert.match((await lookup()).error, /limited/);
    assert.equal(calls.length, 1);
});
