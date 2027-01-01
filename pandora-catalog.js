/* Pandora's authenticated web catalog and Premium playback source. */
const { createHash } = require('node:crypto');
const TRACK = /^TR:\d+$/;
const ALBUM = /^AL:\d+$/;
const ARTIST = /^AR:\d+$/;
const PLAYLIST = /^PL:\d{1,20}(:\d{1,20})?$/;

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

const artistKey = name => typeof name === 'string' ? name.trim().normalize().replace(/\s+/g, ' ').toLowerCase() : '';
const artistId = id => typeof id === 'string' && /^AR:\d{1,20}$/.test(id);

// Only follow IDs attached to this recording. A response can also contain
// annotations for an album artist, other tracks, or unrelated search hits.
function artistCredits(sources, annotations = {}) {
    const credits = new Map();
    function add(id, entry) {
        if (!artistId(id)) return;
        const details = annotations?.[id];
        const valid = !details?.pandoraId || details.pandoraId === id;
        const name = [valid && details?.name, entry?.name, entry?.artistName, credits.get(id)?.name]
            .find(value => artistKey(value));
        const image = (valid && catalogArtwork(details)) || catalogArtwork(entry) ||
            catalogArtwork({ artUrl: entry?.image }) || credits.get(id)?.image;
        credits.set(id, { id, type: 'artist', name: name?.trim(), image });
    }
    for (const source of sources) {
        if (!source) continue;
        add(source.artistPandoraId);
        add(source.artistId);
        for (const references of [source.artists, source.artistIds, source.artistPandoraIds, source.featuredArtists]) {
            if (!Array.isArray(references)) continue;
            for (const ref of references) {
                if (typeof ref === 'string') add(ref);
                else add([ref?.pandoraId, ref?.artistId, ref?.artistPandoraId, ref?.id].find(artistId), ref);
            }
        }
    }
    return [...credits.values()];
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

// Queue interruptions, repeat and shuffle operate on positions in a pass.
// Display slots stay in the original order, including repeated recordings.
function playbackOrder(list, { startIndex, shuffle, trackId, repeat = false }) {
    const { tracks } = list;
    const playlist = PLAYLIST.test(list.id);
    const kind = playlist ? 'playlist' : 'album';
    if (!Number.isInteger(startIndex) || startIndex < 0 || startIndex >= tracks.length ||
        typeof repeat !== 'boolean' || typeof shuffle !== 'boolean' || (shuffle && (startIndex !== 0 || trackId !== undefined)) ||
        (trackId !== undefined && tracks[startIndex].id !== trackId)) {
        throw new Error(`Reopen the ${kind} and choose a track again.`);
    }
    if ((trackId !== undefined || startIndex !== 0) && !tracks[startIndex].playable) {
        throw new Error('This recording is unavailable for on-demand playback.');
    }
    const slots = tracks.map((_, i) => i).filter(i => tracks[i].playable);
    if (!slots.length) throw new Error(`This ${kind} is unavailable for on-demand playback.`);
    if (shuffle) {
        for (let i = slots.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [slots[i], slots[j]] = [slots[j], slots[i]];
        }
    } else {
        const offset = slots.findIndex(index => index >= startIndex);
        if (offset > 0) slots.push(...slots.splice(0, offset));
    }
    return { albumId: list.id, ids: slots.map(i => tracks[i].id), slots, shuffle, repeat,
        ...(playlist && { playlistRevision: list.revision, sources: slots.map(i => tracks[i].albumId) }) };
}

// A playlist is a local order of ordinary Premium selections. A playlist
// position is never an index in the remote album's playback cursor.
function sourceAt(selection, position) {
    return selection.sources ? selection.sources[position] : selection.albumId;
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
    if (err?.status === 429 || Number(err?.errorCode) === 429) {
        return Object.assign(new Error('Pandora asked us to wait. Please try again later.'),
            { code: 'RATE_LIMITED', retryAfterMs: err.retryAfterMs });
    }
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
        sources.some(source => source !== sourceAt(selection, position)) ||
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
        ...(selection.sources && { catalogSourceId: sources[0] }),
        albumTitle: item.albumName || metadata.albumName, artistName: item.artistName || metadata.artistName,
        artists: artistCredits([item, !metadata.pandoraId || metadata.pandoraId === id ? metadata : null], reply.annotations),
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

    async search(query, isCurrent) {
        const reply = await this.request('/v3/sod/search', { query, types: ['TR', 'AL', 'AR', 'SF'], listener: null,
            start: 0, count: 50, annotate: true, annotationRecipe: 'CLASS_OF_2019', searchTime: null }, isCurrent);
        return catalogRows(reply.results, reply.annotations);
    }

    async findArtists(query, isCurrent) {
        const { artists } = await this.search(query, isCurrent);
        const matches = new Map();
        for (const { id, name, image } of artists) {
            if (artistId(id) && artistKey(name)) matches.set(id, { id, name: name.trim(), image, type: 'artist' });
        }
        return [...matches.values()];
    }

    async playingArtists(track, recordingId, isCurrent) {
        const query = track.artistName.trim();
        const key = artistKey(query);
        let credits = artistCredits([track]);
        // A primary ID next to a combined display name doesn't prove it
        // belongs to the whole credit. Never split a band's name on "&".
        const compound = /[&,;+/]|\b(?:feat(?:uring)?|ft|with|and|vs|x)\b/i.test(query);
        if (recordingId && (!credits.length || (compound && credits.length === 1 && artistKey(credits[0].name) !== key))) {
            const annotations = await this.annotate([recordingId], isCurrent);
            const song = annotations[recordingId];
            if (!song?.pandoraId || song.pandoraId === recordingId) {
                credits = artistCredits([track, song], annotations);
            }
        }
        if (!compound && credits.length === 1 && !credits[0].name) credits[0].name = query;
        const missing = credits.filter(credit => !credit.name).map(credit => credit.id);
        if (missing.length) {
            const annotations = await this.annotate(missing, isCurrent);
            credits = artistCredits([{ artists: credits }], annotations);
        }
        const known = credits.filter(credit => credit.name);
        if (known.length === credits.length && (known.length > 1 || artistKey(known[0]?.name) === key)) {
            return { artists: known };
        }
        const matches = await this.findArtists(query, isCurrent);
        const exact = matches.filter(artist => artistKey(artist.name) === key);
        if (exact.length === 1 && (!credits.length || (credits.length === 1 && credits[0].id === exact[0].id))) {
            return { artists: exact };
        }
        const ids = new Set(known.map(credit => credit.id));
        return { artists: [], query, matches: [...known, ...matches.filter(artist => !ids.has(artist.id))] };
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

    async playlist(id, isCurrent = () => true, summary = {}) {
        if (typeof id !== 'string' || !PLAYLIST.test(id)) throw new Error('Select a saved playlist.');
        if (this.playlistCooldown > Date.now() && this.cooldownSession === this.api.sessionGeneration) {
            throw new Error('Pandora asked us to wait. Please try again later.');
        }
        try {
            return await this.readPlaylist(id, isCurrent, summary);
        } catch (error) {
            if (error.code === 'RATE_LIMITED' && isCurrent()) {
                this.cooldownSession = this.api.sessionGeneration;
                this.playlistCooldown = Date.now() + Math.max(90000, error.retryAfterMs || 0);
            }
            throw error;
        }
    }

    async readPlaylist(id, isCurrent, summary) {
        // Keep the raw offset independent of either the number of unique
        // recordings or the number of playable rows. Only deduplicate lookups.
        const entries = [], seenItems = new Set();
        const limit = 100;
        const incomplete = () => new Error('Pandora returned an incomplete playlist. Try opening it again.');
        const integer = n => typeof n === 'string' && /^\d+$/.test(n) ? Number(n) : n;
        let total, version;
        for (let page = 0; ; page++) {
            if (!isCurrent()) throw Object.assign(new Error('Playlist closed.'), { cancelled: true });
            if (page >= 100) throw incomplete();
            const offset = entries.length;
            const reply = await this.request('/v7/playlists/getTracks', {
                request: { pandoraId: id, limit, offset }
            }, isCurrent);
            if ((reply.offset != null && integer(reply.offset) !== offset) ||
                (reply.pandoraId != null && reply.pandoraId !== id)) throw incomplete();
            if (reply.version != null) {
                if (version != null && version !== String(reply.version)) throw incomplete();
                version = String(reply.version);
            }
            const reported = integer(reply.totalTracks ?? reply.totalCount);
            if (reported != null) {
                if (!Number.isSafeInteger(reported) || reported < 0 || reported > 10000 ||
                    (total != null && total !== reported)) throw incomplete();
                total = reported;
            }
            const rows = reply.tracks ?? (total === 0 ? [] : null);
            if (!Array.isArray(rows) || rows.length > limit) throw incomplete();
            for (const row of rows) {
                if (!row || typeof row !== 'object') throw incomplete();
                // itemId identifies an occurrence, unlike trackPandoraId.
                if (row.itemId != null) {
                    const key = String(row.itemId);
                    if (seenItems.has(key)) throw incomplete();
                    seenItems.add(key);
                }
                const ref = row.trackPandoraId ?? row.pandoraId;
                entries.push({ id: typeof ref === 'string' && /^TR:\d{1,20}$/.test(ref) ? ref : null,
                    message: typeof ref === 'string' && ref.startsWith('AM:'),
                    duration: row.duration, allowed: row.rightsInfo?.hasInteractive !== false });
            }
            const expected = total ?? summary.trackCount;
            if (expected == null && rows.length < limit) break;
            if (entries.length === expected) break;
            if (!rows.length || entries.length > expected) throw incomplete();
        }
        const ids = [...new Set(entries.map(row => row.id).filter(Boolean))];
        const annotations = new Map();
        for (let i = 0; i < ids.length; i += 50) {
            if (!isCurrent()) throw Object.assign(new Error('Playlist closed.'), { cancelled: true });
            const batch = ids.slice(i, i + 50);
            const result = await this.annotate(batch, isCurrent);
            for (const key of batch) {
                const song = result[key];
                if (song && (song.pandoraId == null || song.pandoraId === key)) annotations.set(key, song);
            }
        }
        const label = value => typeof value === 'string' ? value.trim().slice(0, 512) : '';
        const tracks = entries.map(({ id, duration, allowed, message }) => {
            const song = annotations.get(id);
            const albumId = [song?.albumId, song?.albumPandoraId].find(key =>
                typeof key === 'string' && /^AL:\d{1,20}$/.test(key));
            const seconds = Number(song?.duration ?? duration ?? song?.durationMillis / 1000);
            return { id, albumId, title: label(song?.name) || (message ? 'Audio message' : 'Unknown track'),
                artist: label(song?.artistName),
                image: catalogArtwork(song), duration: Number.isFinite(seconds) && seconds > 0 ? seconds : 0,
                playable: !!albumId && allowed && song.rightsInfo?.hasInteractive !== false };
        });
        // Match the displayed order on reopen, even if playback is in a
        // shuffled pass. The player keeps its own immutable copy of the order.
        const revision = createHash('sha256').update(JSON.stringify(tracks.map(t => [t.id, t.albumId, t.playable]))).digest('hex');
        return { id, name: summary.name, image: summary.image, tracks, revision };
    }

    async selection(id, isCurrent, albumOptions) {
        if (PLAYLIST.test(id)) {
            if (!this.api.hasPremiumAccess()) throw new Error('On-demand playback requires Pandora Premium.');
            const list = albumOptions?.playlist;
            if (!list || list.id !== id || !list.revision || list.revision !== albumOptions.revision) {
                throw new Error('Reopen the playlist and choose a track again.');
            }
            return playbackOrder(list, albumOptions);
        }
        if (albumOptions) return playbackOrder(await this.album(id, isCurrent), albumOptions);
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
        const reply = await this.playback('/v1/playback/source', { sourceId: sourceAt(selection, position),
            itemId: selection.ids[position], includeItem: true, includeSource: true }, isCurrent);
        return readTrack(reply, selection, position);
    }

    async current(selection, position, isCurrent) {
        const reply = await this.playback('/v1/playback/current', { sourceId: sourceAt(selection, position),
            includeItem: true, includeSource: true }, isCurrent);
        return readTrack(reply, selection, position);
    }

    async event(selection, track, action, elapsed, isCurrent, nextPosition) {
        const data = { sourceId: selection.sources ? track.catalogSourceId : selection.albumId, index: track.sourceIndex,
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
module.exports = { PandoraCatalog, catalogArtwork, artistCredits };
