const test = require('node:test');
const assert = require('node:assert/strict');
const { checkCatalog } = require('../library-catalog-check');

async function run(replies, { premium = true, likedIds = [], currentTrack } = {}) {
    const calls = [];
    const report = await checkCatalog({ premium, likedIds, currentTrack, read: async (label, endpoint, data) => {
        calls.push({ label, endpoint, data });
        assert.ok(Object.hasOwn(replies, label), 'unexpected request ' + label);
        return replies[label];
    } });
    assert.ok(calls.length <= 10);
    assert.doesNotMatch(JSON.stringify(report), /private|Katy Perry|https?:|(?:TR|AL|PL|AR|SF|ST):/i);
    return { report, calls };
}

test('non-Premium sees raw search capabilities and never sends liked IDs to the catalog', async () => {
    const { calls, report } = await run({ fullSearch: { items: [
        { type: 'song', name: 'private', musicId: 'S45', trackToken: 'private', isCollected: false },
        { type: 'artist', musicId: 'R89', isCollected: true }, { type: 'station', pandoraId: 'ST:12' },
        { type: 'AL', pandoraId: 'AL:1' }, { type: 'playlist', pandoraId: 'PL:2' },
        { type: 'private', private: true }, null
    ] } }, { premium: false, likedIds: ['TR:45'], currentTrack: 'TR:123' });
    assert.deepEqual(calls, [{ label: 'fullSearch', endpoint: '/v1/search/fullSearch', data: {
        query: 'Katy Perry', types: ['TR', 'AR', 'SF', 'AL', 'PL'], listener: null, start: 0, count: 50
    } }]);
    assert.deepEqual(Object.keys(report), ['fullSearch']);
    for (const category of ['tracks', 'artists', 'stations', 'albums', 'playlists']) {
        assert.equal(report.fullSearch[category].distinctIds, 1);
    }
    assert.deepEqual(report.fullSearch.tracks.markers.isCollected, { yes: 0, no: 1, unknown: 0 });
    assert.equal(report.fullSearch.artists.markers.isCollected.yes, 1);
});

test('Premium uses bounded metadata requests, supports both annotation formats and counts only requested rows', async () => {
    const tracks = Array.from({ length: 25 }, (_, index) => 'TR:' + (100 + index));
    const likes = Array.from({ length: 25 }, (_, index) => 'TR:' + (300 + index));
    const { calls, report } = await run({
        fullSearch: { playlists: [{ pandoraId: 'PL:42:12', name: 'private' }], albums: [{ pandoraId: 'AL:11' }] },
        premiumSearch: { results: ['AR:10', 'AL:12', 'TR:22', 'SF:32'], annotations: {
            'AR:10': { name: 'private', inCollection: false },
            'TR:22': { rightsInfo: { hasInteractive: false }, artUrl: 'https://private' },
            'AL:12': { name: 'private', icon: { artId: 'private' }, releaseYear: 2024 }
        } },
        artistDetails: { artistDetails: { biography: 'private', similarArtists: [], topTracks: ['TR:10', 'TR:10'],
            topAlbums: [{ pandoraId: 'AL:15' }], isFollowing: true } },
        albumDetails: { annotations: { 'AL:15': { tracks: [...tracks, 'TR:100', 'private'], year: 'private' } } },
        albumTracks: { 'TR:100': { duration: 240, albumId: 'AL:15' }, 'TR:124': { name: 'private' } },
        playlistDetails: { 'PL:42:12': { items: [{ pandoraId: 'TR:12' }, 'TR:12'], isSaved: false } },
        likedTracks: { annotations: {
            'TR:300': { artistId: 'AR:13', albumId: 'AL:14', isCollected: false, private: true,
                rightsInfo: { hasInteractive: true } },
            'TR:301': { artist: { pandoraId: 'AR:13' }, album: { pandoraId: 'AL:15' }, isCollected: true,
                rightsInfo: { hasInteractive: false } },
            'TR:302': { artistName: 'private', albumName: 'private', artistId: 'private', isCollected: 'private' },
            'TR:999': { isCollected: true }
        } },
        currentTrack: { annotations: { 'TR:888': { artistId: 'AR:333', album: { pandoraId: 'AL:777' }, isSaved: true } } },
        currentAlbum: { 'AL:777': { name: 'private', isCollected: false } },
        currentArtist: { annotations: { 'AR:333': { name: 'private', isFollowing: true } } }
    }, { currentTrack: 'TR:888', likedIds: ['private', 'TR:300', 'TR:300', 'AR:12', 'S22', null, ['TR:13'], ...likes] });
    assert.equal(calls.length, 10);
    assert.equal(calls[1].endpoint, '/v3/sod/search');
    assert.deepEqual(calls[1].data, { query: 'Katy Perry', types: ['TR', 'AL', 'AR', 'SF'], listener: null,
        start: 0, count: 50, annotate: true, annotationRecipe: 'CLASS_OF_2019', searchTime: null });
    assert.equal(calls[2].endpoint, '/v4/catalog/getDetailsWithCollaborations');
    assert.deepEqual(calls[2].data, { pandoraId: 'AR:10', listener: null });
    const requests = [['AL:15'], tracks.slice(0, 20), ['PL:42:12'], likes.slice(0, 20),
        ['TR:888'], ['AL:777'], ['AR:333']];
    calls.slice(3).forEach(({ endpoint, data }, i) => {
        assert.equal(endpoint, '/v4/catalog/annotateObjects');
        assert.deepEqual(data, { pandoraIds: requests[i], annotateAlbumTracks: false });
    });
    assert.equal(report.premiumSearch.artists.markers.inCollection.no, 1);
    assert.equal(report.premiumSearch.albums.artwork, 1);
    assert.equal(report.premiumSearch.albums.releaseDates, 1);
    assert.equal(report.premiumSearch.tracks.interactive.no, 1);
    assert.equal(report.artistDetails.topTracks, 2);
    assert.equal(report.artistDetails.trackIds, 1);
    assert.equal(report.artistDetails.biography, true);
    assert.equal(report.artistDetails.similarArtists, 0);
    assert.equal(report.artistDetails.discography, null);
    assert.equal(report.albumDetails.tracks, 27);
    assert.equal(report.albumDetails.distinctTrackIds, 25);
    assert.equal(report.albumTracks.rows, 1);
    assert.equal(report.playlistDetails.tracks, 2);
    assert.equal(report.playlistDetails.distinctTrackIds, 1);
    assert.equal(report.likedTracks.rows, 3);
    assert.equal(report.likedTracks.bothIds, 2);
    assert.equal(report.likedTracks.distinctArtistIds, 1);
    assert.equal(report.likedTracks.distinctAlbumIds, 2);
    assert.deepEqual(report.likedTracks.interactive, { yes: 1, no: 1, unknown: 1 });
    assert.deepEqual(report.likedTracks.markers, { isCollected: { yes: 1, no: 1, unknown: 1 } });
    assert.equal(report.currentTrack.markers.isSaved.yes, 1);
    assert.equal(report.currentAlbum.markers.isCollected.no, 1);
    assert.equal(report.currentArtist.markers.isFollowing.yes, 1);
});

test('falls back to typed search results and composer metadata without inventing missing lists', async () => {
    const { calls, report } = await run({
        fullSearch: { tracks: [], artists: [{ musicId: 'R10' }], albums: [{ pandoraId: 'AL:8' }] },
        premiumSearch: null, artistDetails: { composerDetails: { topTracks: [] } },
        albumDetails: { 'AL:8': { tracks: 'private' } }
    });
    assert.equal(calls[2].data.pandoraId, 'AR:10');
    assert.deepEqual(calls[3].data.pandoraIds, ['AL:8']);
    assert.equal(report.artistDetails.topTracks, 0);
    assert.equal(report.artistDetails.topAlbums, null);
    assert.equal(report.albumDetails.tracks, null);
    assert.equal(report.premiumSearch, undefined);
    assert.equal(report.fullSearch.tracks.listPresent, true);
    assert.equal(report.fullSearch.stations.listPresent, false);
});

test('malformed IDs never reach follow-up requests, isolated failures do not suppress liked track checks', async () => {
    const { calls, report } = await run({
        fullSearch: { items: [null, { type: 'PL', pandoraId: 'PL:1/private' }, { type: 'album', pandoraId: ['AL:9'] }] },
        premiumSearch: { results: [{ pandoraId: 'AR:4' }, 'AL:12-private', null] },
        artistDetails: null, likedTracks: null
    }, { likedIds: ['TR:5', 'TR:1/private', {}, 'TR:1\n'], currentTrack: 'TR:1/private' });
    assert.deepEqual(calls.map(call => call.label), ['fullSearch', 'premiumSearch', 'artistDetails', 'likedTracks']);
    assert.deepEqual(calls[3].data.pandoraIds, ['TR:5']);
    assert.equal(report.likedTracks, undefined);
});

test('only related IDs of the requested current recording lead to additional reads', async () => {
    const { calls, report } = await run({
        fullSearch: null, premiumSearch: {},
        currentTrack: { 'TR:123': { artistId: 'AR:4/private', albumId: 12, album: { pandoraId: 'AL:8' } },
            'TR:2': { artistId: 'AR:8' } },
        currentAlbum: null
    }, { currentTrack: 'TR:123' });
    assert.equal(calls.length, 4);
    assert.deepEqual(calls.at(-1).data.pandoraIds, ['AL:8']);
    assert.equal(report.currentTrack.rows, 1);
    assert.equal(report.currentTrack.albumIds, 1);
    assert.equal(report.currentArtist, undefined);
    assert.equal(report.premiumSearch.tracks.listPresent, false);
});

test('stop signal from the read boundary prevents any more requests', async () => {
    const stop = new Error('cancelled');
    let calls = 0;
    await assert.rejects(checkCatalog({ premium: true, likedIds: ['TR:8'], read: async () => {
        calls++;
        throw stop;
    } }), error => error === stop);
    assert.equal(calls, 1);
});
