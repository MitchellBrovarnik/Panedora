/* Pandora's authenticated web catalog and Premium playback source. */
const TRACK = /^TR:\d+$/;
const ALBUM = /^AL:\d+$/;
const ARTIST = /^AR:\d+$/;

function catalogArtwork(item) {
    const artId = item?.icon?.artId || item?.artId;
    const layers = item?.thorLayers;
    const sources = [item?.artUrl, item?.icon?.artUrl, artId ? `${artId}_500W_500H.jpg` : null,
        typeof layers === 'string' && layers.trim()
            ? `https://dyn-images.p-cdn.com/?l=${encodeURIComponent(layers)}&w=500&h=500` : null];
    for (const source of sources) {
        if (typeof source !== 'string' || !source.trim()) continue;
        try {
            // Catalog annotations can contain CDN-relative paths. Resolving them
            // against the app's file URL leaves every Search cover unreadable.
            const url = new URL(source.trim(), 'https://content-images.p-cdn.com/');
            if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) continue;
            url.protocol = 'https:';
            return url.href;
        } catch { /* Try the other artwork supplied for this item. */ }
    }
    return null;
}

function catalogRows(ids, annotations) {
    const results = { songs: [], albums: [], artists: [], stations: [], onDemand: true };
    for (const entry of ids || []) {
        const id = typeof entry === 'string' ? entry : entry?.pandoraId;
        const item = annotations?.[id] || entry;
        if (!id || !item?.name) continue;
        const common = { id, name: item.name, image: catalogArtwork(item), artist: item.artistName || '' };
        if (TRACK.test(id)) results.songs.push({ ...common, type: 'song', title: item.name, duration: item.duration });
        else if (ALBUM.test(id)) results.albums.push({ ...common, type: 'album' });
        else if (ARTIST.test(id)) results.artists.push({ ...common, type: 'artist' });
        else if (/^(ST|SF):/.test(id)) results.stations.push({ ...common, type: 'station', stationId: item.stationId });
    }
    return results;
}

function streamViolation(item) {
    return item?.type === 'SimStreamViolation' || item?.type === 'SimStreamViolationItem';
}

function albumTracks(item) {
    if (!Array.isArray(item?.tracks) || !item.tracks.length ||
        !item.tracks.every(id => typeof id === 'string' && TRACK.test(id))) {
        throw new Error('Pandora did not supply the track list for this selection.');
    }
    return item.tracks;
}

// Keep album slots separate from playback positions. A recording can occur
// in more than one slot, and the album view always stays in release order.
function albumOrder(album, { startIndex, shuffle, trackId, repeat = false }) {
    const { tracks } = album;
    if (!Number.isInteger(startIndex) || startIndex < 0 || startIndex >= tracks.length ||
        typeof repeat !== 'boolean' || typeof shuffle !== 'boolean' || (shuffle && (startIndex !== 0 || trackId !== undefined)) ||
        (trackId !== undefined && tracks[startIndex].id !== trackId)) {
        throw new Error('Reopen the album and choose a track again.');
    }
    if ((trackId !== undefined || startIndex !== 0) && !tracks[startIndex].playable) {
        throw new Error('This recording is unavailable for on-demand playback.');
    }
    const slots = tracks.map((_, i) => i).filter(i => tracks[i].playable);
    if (!slots.length) throw new Error('This album is unavailable for on-demand playback.');
    if (shuffle) {
        for (let i = slots.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [slots[i], slots[j]] = [slots[j], slots[i]];
        }
    } else {
        const offset = slots.findIndex(index => index >= startIndex);
        if (offset > 0) slots.push(...slots.splice(0, offset));
    }
    return { albumId: album.id, ids: slots.map(i => tracks[i].id), slots, shuffle, repeat };
}

function playbackError(err) {
    if (err?.cancelled) return err;
    if (streamViolation(err?.item) || /STREAM_VIOLATION|SIMULTANEOUS/.test(err?.errorString || '')) {
        return new Error('Pandora is playing on another device. Pause it there and try this selection again.');
    }
    if (err?.errorString === 'SOURCE_ENDED') {
        return Object.assign(new Error('This selection has finished.'), { code: 'SOURCE_ENDED' });
    }
    if (err?.errorCode === 1215) return new Error('Pandora verification is required. Please try again.');
    if (err?.errorString === 'NO_ENTITLEMENTS' || err?.status === 403) {
        return new Error('Pandora did not grant on-demand playback for this selection on your account.');
    }
    return new Error('Pandora could not load this selection. Please try again.');
}

function readTrack(reply, selection, position) {
    const item = reply?.item;
    if (streamViolation(item)) throw playbackError(reply);
    const id = selection.ids[position];
    const metadata = reply?.annotations?.[id] || {};
    if (metadata.rightsInfo?.hasInteractive === false || item?.rightsInfo?.hasInteractive === false) {
        throw new Error('This recording is unavailable for on-demand playback.');
    }
    const sources = [item?.sourceId, reply?.source?.pandoraId].filter(Boolean);
    if (item?.type !== 'Track' || item.pandoraId !== id || !sources.length ||
        sources.some(source => source !== selection.albumId) ||
        item.playerStyle === 'NON_INTERACTIVE') {
        throw new Error('Pandora did not return the requested recording. Choose another track or try again.');
    }
    let url;
    try { url = new URL(item.audioUrl); } catch { /* Missing or invalid stream. */ }
    if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password ||
        !item.trackToken || !Number.isInteger(item.index) || item.index < 0) {
        throw new Error('Pandora did not provide playable audio for this recording.');
    }
    url.protocol = 'https:';
    const art = catalogArtwork(item) || catalogArtwork(metadata);
    return { catalogId: id, sourceIndex: item.index, songTitle: item.songName || metadata.name,
        albumTitle: item.albumName || metadata.albumName, artistName: item.artistName || metadata.artistName,
        trackLength: item.duration || metadata.duration || 0, albumArt: art ? [{ url: art }] : [],
        trackToken: item.trackToken, audioURL: url.href, interactions: Array.isArray(item.interactions) ? item.interactions : [] };
}

class PandoraCatalog {
    constructor(api, getDeviceId) {
        this.api = api;
        this.getDeviceId = getDeviceId;
        this.pending = Promise.resolve();
    }

    async request(path, data, isCurrent = () => true) {
        const beforeRequest = () => {
            if (!this.api.hasPremiumAccess()) throw new Error('On-demand playback requires Pandora Premium.');
        };
        beforeRequest();
        try {
            const reply = await this.api.request(path, data, { isCurrent, beforeRequest });
            beforeRequest();
            // Some web endpoints report an entitlement or playback error in a 200 response.
            if (!reply || reply.errorString || reply.error || reply.errors?.length || Number(reply.errorCode) > 0) {
                throw reply;
            }
            return reply;
        } catch (err) {
            if (err?.cancelled || !this.api.hasPremiumAccess()) throw err;
            throw playbackError(err);
        }
    }

    async search(query) {
        const reply = await this.request('/v3/sod/search', { query, types: ['TR', 'AL', 'AR', 'SF'], listener: null,
            start: 0, count: 50, annotate: true, annotationRecipe: 'CLASS_OF_2019', searchTime: null });
        return catalogRows(reply.results, reply.annotations);
    }

    async artist(id) {
        if (!ARTIST.test(id)) throw new Error('Select a Pandora artist.');
        const reply = await this.request('/v4/catalog/getDetailsWithCollaborations', { pandoraId: id, listener: null });
        const artist = reply.artistDetails || reply.composerDetails || {};
        const ids = [...(artist.topTracks || []), ...(artist.topAlbums || [])];
        const annotations = { ...reply.annotations };
        const missing = ids.filter(key => !annotations[key]);
        if (missing.length) Object.assign(annotations, await this.annotate(missing));
        return catalogRows(ids, annotations);
    }

    async annotate(ids, isCurrent) {
        const reply = await this.request('/v4/catalog/annotateObjects', { pandoraIds: ids, annotateAlbumTracks: false }, isCurrent);
        return reply.annotations || reply;
    }

    async album(id, isCurrent) {
        if (typeof id !== 'string' || !ALBUM.test(id)) throw new Error('Select a Pandora album.');
        const annotations = { ...await this.annotate([id], isCurrent) };
        const item = annotations[id];
        const ids = albumTracks(item);
        // Keep browsing independent of playback. Only fetch the public
        // display fields for missing tracks, in bounded catalog batches.
        const missing = [...new Set(ids.filter(key => !annotations[key]))];
        for (let i = 0; i < missing.length; i += 50) {
            Object.assign(annotations, await this.annotate(missing.slice(i, i + 50), isCurrent));
        }
        const image = catalogArtwork(item);
        const year = Number(item.releaseYear || String(item.releaseDate || '').match(/^\d{4}(?=-|$)/)?.[0]);
        const tracks = ids.map((key, index) => {
            const song = annotations[key];
            return { id: key, title: song?.name || 'Track ' + (index + 1),
                artist: song?.artistName || item.artistName || '', image: catalogArtwork(song) || image,
                duration: Number.isFinite(song?.duration) && song.duration > 0 ? song.duration : 0,
                playable: !!song && item.rightsInfo?.hasInteractive !== false && song.rightsInfo?.hasInteractive !== false };
        });
        return { id, name: item.name || '', artist: item.artistName || '', image,
            year: Number.isInteger(year) && year >= 1000 && year <= 9999 ? year : null, tracks };
    }

    async selection(id, isCurrent, albumOptions) {
        if (albumOptions) return albumOrder(await this.album(id, isCurrent), albumOptions);
        if (!TRACK.test(id) && !ALBUM.test(id)) throw new Error('Select a song or album from Search.');
        const item = (await this.annotate([id], isCurrent))[id];
        if (!item || item.rightsInfo?.hasInteractive === false) {
            throw new Error('This selection is unavailable for on-demand playback.');
        }
        const albumId = TRACK.test(id) ? item.albumId : id;
        const ids = TRACK.test(id) ? [id] : albumTracks(item);
        if (!ALBUM.test(albumId)) {
            throw new Error('Pandora did not supply the track list for this selection.');
        }
        return { albumId, ids };
    }

    // Source changes and cursor events share a device. Preserve their order at
    // Pandora as well as in the UI when the listener makes another selection.
    playback(path, data, isCurrent) {
        const run = this.pending.then(() => this.request(path, { ...data, deviceUuid: this.getDeviceId() }, isCurrent));
        this.pending = run.catch(() => {});
        return run;
    }

    async start(selection, position, isCurrent) {
        const reply = await this.playback('/v1/playback/source', { sourceId: selection.albumId,
            itemId: selection.ids[position], includeItem: true, includeSource: true }, isCurrent);
        return readTrack(reply, selection, position);
    }

    async current(selection, position, isCurrent) {
        const reply = await this.playback('/v1/playback/current', { sourceId: selection.albumId,
            includeItem: true, includeSource: true }, isCurrent);
        return readTrack(reply, selection, position);
    }

    async event(selection, track, action, elapsed, isCurrent, nextPosition) {
        const data = { sourceId: selection.albumId, index: track.sourceIndex,
            elapsedTime: Number.isFinite(elapsed) ? Math.max(0, Math.floor(elapsed)) : 0 };
        const paths = { started: '/v1/event/started', progress: '/v1/event/progress', ended: '/v1/event/ended',
            pause: '/v1/action/pause', next: '/v1/action/skip', previous: '/v1/action/previous' };
        if (action === 'ended') data.reason = 'NORMAL';
        if (action === 'pause') Object.assign(data, { pandoraId: track.catalogId, sync: false });
        if (action === 'next') data.checkOnly = false;
        if (nextPosition !== undefined) Object.assign(data, { includeItem: true, includeSource: true });
        let reply;
        try {
            reply = await this.playback(paths[action], data, isCurrent);
        } catch (error) {
            if ((action === 'ended' || action === 'next') && nextPosition === undefined && error.code === 'SOURCE_ENDED') return;
            throw error;
        }
        if (streamViolation(reply?.item)) throw playbackError(reply);
        if (nextPosition === undefined) return;
        // An acknowledgement can be empty after Pandora has advanced its cursor.
        return reply?.item ? readTrack(reply, selection, nextPosition) : this.current(selection, nextPosition, isCurrent);
    }
}
module.exports = { PandoraCatalog };
