// Read a fixed catalog sample. A collection flag on a search result can only
// describe that result. This does not enumerate a listener's saved items.
const categories = {
    tracks: ['TR', 'track', 'song'], artists: ['AR', 'artist'], albums: ['AL', 'album'],
    stations: ['SF', 'ST', 'station'], playlists: ['PL', 'playlist']
};
const list = value => Array.isArray(value) ? value : [];
const length = value => Array.isArray(value) ? value.length : null;
const text = value => typeof value === 'string' && !!value.trim();
const object = value => !!value && typeof value === 'object' && !Array.isArray(value);
const trackId = id => typeof id === 'string' && /^TR:\d{1,20}$/.test(id);

function catalogId(entry) {
    const id = typeof entry === 'string' ? entry : entry?.pandoraId || entry?.musicId;
    if (typeof id !== 'string') return null;
    if (/^(?:(?:TR|AR|AL|ST|SF):\d{1,20}|PL:\d{1,20}(?::\d{1,20})?)$/.test(id)) return id;
    if (/^[SR]\d{1,20}$/.test(id)) return (id[0] === 'S' ? 'TR:' : 'AR:') + id.slice(1);
    return null;
}

function ids(entries, type) {
    return [...new Set(list(entries).map(catalogId).filter(id => id?.startsWith(type + ':')))];
}

const artistIdFor = row => ids([row.artistId, row.artist], 'AR')[0];
const albumIdFor = row => ids([row.albumId, row.album], 'AL')[0];

// Only fixed labels and counts leave this module. Missing flags must not be
// interpreted as an explicit denial or a negative collection status.
function coverage(rows) {
    const count = predicate => rows.filter(predicate).length;
    function flag(get) {
        const yes = count(row => get(row) === true);
        const no = count(row => get(row) === false);
        return { yes, no, unknown: rows.length - yes - no };
    }
    const markers = {};
    for (const key of ['isCollected', 'collected', 'isInCollection', 'inCollection', 'isSaved',
        'isBookmarked', 'isFavorite', 'isFollowing', 'isThumbedUp']) {
        const values = flag(row => row[key]);
        if (values.yes || values.no) markers[key] = values;
    }
    const artists = rows.map(artistIdFor);
    const albums = rows.map(albumIdFor);
    return {
        rows: rows.length,
        names: count(row => [row.name, row.songTitle, row.albumTitle, row.title].some(text)),
        artwork: count(row => [row.artUrl, row.artId, row.icon?.artUrl, row.icon?.artId, row.thorLayers].some(text)
            || list(row.albumArt).length || list(row.art).length),
        artistNames: count(row => text(row.artistName)), albumNames: count(row => text(row.albumName) || text(row.albumTitle)),
        artistIds: artists.filter(Boolean).length, albumIds: albums.filter(Boolean).length,
        bothIds: artists.filter((id, i) => id && albums[i]).length,
        durations: count(row => Number.isFinite(row.duration) || Number.isFinite(row.trackLength)),
        releaseDates: count(row => [row.year, row.releaseYear, row.releaseDate].some(v => text(v) || Number.isFinite(v))),
        interactive: flag(row => row.rightsInfo?.hasInteractive), markers
    };
}

function searchSample(reply) {
    const sample = {}, candidates = {};
    const results = Array.isArray(reply.results) ? reply.results : reply.items;
    for (const [category, types] of Object.entries(categories)) {
        const entries = Array.isArray(results)
            ? results.filter(item => types.includes(catalogId(item)?.split(':')[0] || item?.type))
            : list(reply[category]);
        const rows = entries.map(entry => {
            const id = catalogId(entry);
            return (id && reply.annotations?.[id]) || entry;
        }).filter(object);
        const keys = ids(entries, types[0]);
        if (category === 'stations') keys.push(...ids(entries, 'ST'));
        candidates[category] = keys[0];
        sample[category] = { listPresent: Array.isArray(results) || Array.isArray(reply[category]),
            matches: entries.length, distinctIds: keys.length, ...coverage(rows) };
    }
    return { sample, candidates };
}

async function checkCatalog({ premium, read, likedIds, currentTrack, listed }) {
    const report = {};
    const query = { query: 'Katy Perry', listener: null, start: 0, count: 50 };
    const full = await read('fullSearch', '/v1/search/fullSearch', { ...query, types: ['TR', 'AR', 'SF', 'AL', 'PL'] });
    const general = full && searchSample(full);
    if (general) report.fullSearch = general.sample;
    if (!premium) return report;

    const sod = await read('premiumSearch', '/v3/sod/search', { ...query, types: ['TR', 'AL', 'AR', 'SF'],
        annotate: true, annotationRecipe: 'CLASS_OF_2019', searchTime: null });
    const catalog = sod && searchSample(sod);
    if (catalog) report.premiumSearch = catalog.sample;
    const first = category => catalog?.candidates[category] || general?.candidates[category];

    const artistId = first('artists');
    let albumId = first('albums');
    if (artistId) {
        const reply = await read('artistDetails', '/v4/catalog/getDetailsWithCollaborations',
            { pandoraId: artistId, listener: null });
        const artist = reply?.artistDetails || reply?.composerDetails;
        if (object(artist)) {
            const albums = ids(artist.topAlbums, 'AL');
            albumId = albums[0] || albumId;
            report.artistDetails = {
                biography: text(artist.biography) || text(artist.bio), similarArtists: length(artist.similarArtists),
                discography: length(artist.discography), topAlbums: length(artist.topAlbums), albumIds: albums.length,
                topTracks: length(artist.topTracks), trackIds: ids(artist.topTracks, 'TR').length,
                metadata: coverage([artist])
            };
        }
    }

    async function annotate(label, keys) {
        const pandoraIds = keys.filter(Boolean).slice(0, 20);
        if (!pandoraIds.length) return;
        const reply = await read(label, '/v4/catalog/annotateObjects', { pandoraIds, annotateAlbumTracks: false });
        if (!reply) return;
        const annotations = reply.annotations || reply;
        const rows = pandoraIds.map(id => annotations[id]).filter(object);
        report[label] = { requested: pandoraIds.length, ...coverage(rows) };
        const category = { currentTrack: 'songs', currentArtist: 'artists', currentAlbum: 'albums' }[label];
        if (listed && category) report[label].inSavedList = listed(category, pandoraIds[0]);
        if (label === 'likedTracks') {
            report.likedTracks.distinctArtistIds = new Set(rows.map(artistIdFor).filter(Boolean)).size;
            report.likedTracks.distinctAlbumIds = new Set(rows.map(albumIdFor).filter(Boolean)).size;
        }
        return rows[0];
    }
    if (albumId) {
        const album = await annotate('albumDetails', [albumId]);
        if (album) {
            const tracks = ids(album.tracks, 'TR');
            report.albumDetails.tracks = length(album.tracks);
            report.albumDetails.distinctTrackIds = tracks.length;
            await annotate('albumTracks', tracks);
        }
    }
    const playlistId = first('playlists');
    if (playlistId) {
        const playlist = await annotate('playlistDetails', [playlistId]);
        if (playlist) {
            const tracks = playlist.tracks || playlist.items;
            report.playlistDetails.tracks = length(tracks);
            report.playlistDetails.distinctTrackIds = ids(tracks, 'TR').length;
        }
    }
    await annotate('likedTracks', [...new Set(list(likedIds).filter(trackId))]);
    if (trackId(currentTrack)) {
        const playing = await annotate('currentTrack', [currentTrack]);
        if (playing) {
            await annotate('currentAlbum', [albumIdFor(playing)]);
            await annotate('currentArtist', [artistIdFor(playing)]);
        }
    }
    return report;
}

module.exports = { checkCatalog };
