// Main process only. A completed list can replace a cached list, including
// when it is empty. Neither a failed read nor a partial page can do that.
const { setTimeout: wait } = require('node:timers/promises');
const { recordingId } = require('./smart-shuffle');
const { catalogArtwork } = require('./pandora-catalog');
const { stationKey, artwork, compareVersions, albumTrackIds, isArtistId } = require('./library-store');

const categories = { artists: 'AR', albums: 'AL', playlists: 'PL', songs: 'TR' };
const scalar = value => (typeof value === 'string' && !!value.trim()) || Number.isSafeInteger(value);

function count(value) {
    if (typeof value === 'string' && /^\d+$/.test(value)) value = Number(value);
    return Number.isSafeInteger(value) && value >= 0 && value <= 1000000 ? value : null;
}

function text(...values) {
    return values.find(v => typeof v === 'string' && v.trim())?.trim().slice(0, 512) || '';
}

function imageFor(...sources) {
    for (const source of sources) {
        if (!source) continue;
        const image = artwork(catalogArtwork(source));
        if (image) return image;
        const covers = [source.albumArt, source.art].filter(Array.isArray).flat()
            .sort((a, b) => Number(b?.size) - Number(a?.size));
        for (const cover of covers) {
            const image = artwork(catalogArtwork({ artUrl: cover?.url }));
            if (image) return image;
        }
    }
    return null;
}

function addedTime(value) {
    if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value)) value = Date.parse(value);
    if (typeof value === 'string' && /^\d+$/.test(value)) value = Number(value);
    if (!Number.isSafeInteger(value) || value <= 0 || value > 8640000000000000) return;
    return value < 1e11 ? value * 1000 : value;
}

function duration(value) {
    if (typeof value !== 'string' && typeof value !== 'number') return 0;
    const seconds = Number(value);
    return Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
}

function collected(type, item, { annotations }) {
    const id = item?.pandoraId;
    if (typeof id !== 'string' || !id.startsWith(type + ':') ||
        !(type === 'PL' ? /^PL:\d{1,20}(:\d{1,20})?$/ : /^(AR|AL|TR):\d{1,20}$/).test(id)) return;
    // Annotations include related artists and albums that may not be saved.
    const meta = annotations?.[id] || {};
    if (meta.pandoraId != null && meta.pandoraId !== id) return;
    const albumId = [item.albumPandoraId, item.albumId, meta.albumPandoraId, meta.albumId]
        .find(v => typeof v === 'string' && /^AL:\d{1,20}$/.test(v));
    const artistId = [item.artistPandoraId, item.artistId, meta.artistPandoraId, meta.artistId].find(isArtistId);
    const album = albumId && annotations?.[albumId];
    const artist = artistId && annotations?.[artistId];
    const trackCount = count(meta.totalTracks ?? item.totalTracks ?? meta.trackCount ?? item.trackCount ??
        (Array.isArray(meta.tracks) ? meta.tracks.length : undefined));
    const savedCount = count(item.collectedTrackCount ?? meta.collectedTrackCount);
    const trackIds = type === 'AL' && albumTrackIds(meta.tracks ?? item.tracks, trackCount);
    return {
        id, name: text(item.name, meta.name), image: imageFor(item, meta, album),
        ...(trackIds && { trackIds }),
        ...(type === 'AL' && trackCount && savedCount !== null && savedCount <= trackCount
            ? { partial: savedCount < trackCount } : {}),
        ...((type === 'TR' || type === 'AL') && artistId && { artistId }),
        artist: text(item.artistName, meta.artistName, artist?.name),
        album: text(item.albumName, meta.albumName, item.albumTitle, meta.albumTitle, album?.name), albumId,
        duration: duration(item.duration ?? meta.duration ?? item.trackLength ?? meta.trackLength),
        addedTime: addedTime(item.addedTime), trackCount: trackCount ?? undefined
    };
}

function matchesFeedback(row, stationId, positive) {
    return (row.stationId == null || stationKey(row.stationId) === stationId) &&
        (row.isPositive == null || row.isPositive === positive) &&
        (row.positive == null || row.positive === positive);
}

function rating(row, stationId, positive) {
    const id = recordingId(row);
    if (!id || !matchesFeedback(row, stationId, positive)) return;
    return { id, positive, name: text(row.songTitle, row.name), artist: text(row.artistName),
        album: text(row.albumTitle, row.albumName), image: imageFor(row), duration: duration(row.trackLength ?? row.duration) };
}

// Advance by raw page length, but verify the reported total against distinct
// rows. Overlapping pages must not inflate the total or stall the reader.
function pages({ load, list, total, size, limit = 50, normalize, category }) {
    const rows = new Map();
    let offset = 0, reported, version, page = 0;
    const result = { rows, category, complete: false, changedDuringRead: false, next };
    async function next() {
        const reply = await load(offset, size);
        if (!reply) return false;
        const start = category ? reply.offset : reply.startIndex;
        if (start != null && count(start) !== offset) return false;
        if (category && reply.version != null) {
            if (!scalar(reply.version)) return false;
            if (version !== undefined && version !== String(reply.version)) {
                result.changedDuringRead = true;
                return false;
            }
            version = String(reply.version);
            result.version = version;
        }
        if (reply[total] != null) {
            const n = count(reply[total]);
            if (n === null) return false;
            if (reported !== undefined && n !== reported) {
                result.changedDuringRead = true;
                return false;
            }
            reported = n;
        }
        // Only the collection endpoints omit the array on confirmed empty.
        const items = category && reply[list] === undefined && reported === 0 ? [] : reply[list];
        if (!Array.isArray(items) || items.length > size) return false;
        const before = rows.size;
        for (const item of items) {
            const row = normalize(item, reply);
            if (!row) return false;
            const key = list === 'feedback' && scalar(item.feedbackId) ? 'feedback:' + item.feedbackId : row.id;
            const prior = rows.get(key);
            if (prior && (prior.id !== row.id || prior.eligible !== row.eligible)) return false;
            if (!prior) rows.set(key, row);
        }
        offset += items.length;
        page++;
        result.complete = rows.size === reported;
        return rows.size > before && page < limit &&
            (reported === undefined ? items.length >= size : rows.size < reported);
    }
    return result;
}

function savedList(category, type, read) {
    const playlist = type === 'PL';
    return pages({ category, list: 'items', total: 'totalCount', size: 40,
        normalize: (item, reply) => collected(type, item, reply),
        load(offset, limit) {
            const request = { offset, limit, annotationLimit: limit,
                sortOrder: playlist ? 'MOST_RECENT_MODIFIED' : type === 'AR' ? 'ALPHA' : 'MOST_RECENT_ADDED' };
            const stage = 'Reading saved ' + category;
            return playlist ? read(stage, '/v6/collections/getSortedPlaylists',
                { request, isRecentModifiedPlaylists: false, allowedTypes: ['TR', 'AM'] })
                : read(stage, '/v6/collections/getSortedByTypes', { request: { ...request, typePrefixes: [type] } });
        }
    });
}

class Stop extends Error {}

function failure(error, api) {
    const status = Number(error?.status), code = Number(error?.errorCode);
    if (error?.cancelled) return 'cancelled';
    if (error?.errorString === 'STREAM_VIOLATION' || api.constructor?.isStreamConflict?.(error)) return 'stream conflict';
    if (code === 1215) return 'verification required';
    if (status === 401 || code === 1000) return 'sign-in required';
    if (status === 403 || error?.errorString === 'NO_ENTITLEMENTS') return 'access denied';
    if (status === 429 || code === 429) return 'rate limited';
    if (status >= 500) return 'service error';
    if (error?.error === 'Request timed out' || error?.name === 'TimeoutError') return 'timeout';
    return 'request failed';
}

// Import and interactive removal both read the same rate-limited endpoint.
// Share the next allowed start for this client without holding up playback.
const nextFeedbackRead = new WeakMap();

function requestsFor(api, { signal, isCurrent = () => true, progress = () => {}, onPartial,
    delayMs, sleep = wait, deadlineMs = 1200000, requestMs = 15000 }) {
    const expires = Date.now() + deadlineMs;
    const deadline = AbortSignal.timeout(deadlineMs);
    const run = signal ? AbortSignal.any([signal, deadline]) : deadline;
    const identity = { listenerId: null, listenerPandoraId: null };
    let requests = 0, pauses = 0;
    const failures = {};
    const reader = Symbol();
    function check() {
        if (signal?.aborted || !isCurrent()) throw new Stop('cancelled');
        if (deadline.aborted) throw new Stop('time limit');
    }
    function checkListener(reply) {
        for (const key of Object.keys(identity)) {
            if (reply?.[key] == null) continue;
            if (!scalar(reply[key])) throw new Stop('listener changed');
            identity[key] ??= String(reply[key]);
            if (identity[key] !== String(reply[key])) throw new Stop('listener changed');
        }
    }
    async function pause(ms) {
        try { await sleep(ms, undefined, { signal: run }); }
        finally { check(); }
    }
    async function read(stage, path, data, feedback = false) {
        check();
        if (requests >= 1200) throw new Stop('request limit');
        const spacing = delayMs ?? (feedback ? 1500 : 250);
        if (requests && spacing) await pause(spacing);
        for (let retry = false; ; retry = true) {
            if (feedback && spacing) {
                // Consecutive pages of this reader are already spaced above.
                // Other readers may have started or been throttled meanwhile.
                let prior = nextFeedbackRead.get(api);
                while (prior && prior.reader !== reader && prior.after > Date.now()) {
                    if (prior.after >= expires) throw new Stop('rate limited');
                    await pause(prior.after - Date.now());
                    prior = nextFeedbackRead.get(api);
                }
                nextFeedbackRead.set(api, { reader, after: Date.now() + spacing });
            }
            progress({ stage });
            check();
            requests++;
            const attempt = AbortSignal.any([run, AbortSignal.timeout(requestMs)]);
            try {
                const reply = await api.request(path, data, {
                    background: true, signal: attempt, isCurrent: () => !attempt.aborted && isCurrent()
                });
                check();
                attempt.throwIfAborted();
                checkListener(reply);
                if (!reply || typeof reply !== 'object' || (!feedback && (reply.stat === 'fail' || reply.success === false)) ||
                    reply.error || reply.errorString || reply.errors?.length ||
                    Number(reply.errorCode) > 0 || Number(reply.status) >= 400 || api.constructor?.isStreamConflict?.(reply)) throw reply;
                failures[stage] = 0;
                return reply;
            } catch (error) {
                if (error instanceof Stop) throw error;
                check();
                checkListener(error);
                // net.fetch can return a successful write with no body. Let
                // the song edit verify against Songs just as for an empty
                // object. Never accept empty pages or swallow HTTP errors.
                if (!attempt.aborted && data?.request?.pandoraId?.startsWith('TR:') &&
                    error?.status >= 200 && error.status < 300 && error.error === 'Invalid JSON' && error.body === '') return {};
                const reason = attempt.aborted ? 'timeout' : failure(error, api);
                // Reissue only this exact feedback page. A 429 can also be a
                // stream conflict or verification challenge, never retry those.
                if (feedback && reason === 'rate limited') {
                    const cooldown = Math.max(90000, error?.status === 429 ? error.retryAfterMs ?? 0 : 0);
                    if (spacing) {
                        const after = Date.now() + (Number.isFinite(cooldown) ? cooldown : 90000);
                        if (after >= (nextFeedbackRead.get(api)?.after ?? 0)) nextFeedbackRead.set(api, { reader, after });
                    }
                    if (!retry && pauses < 4 && requests < 1200 && cooldown < expires - Date.now()) {
                        pauses++;
                        for (let left = cooldown; left > 0; left -= 1000) {
                            progress({ stage: 'Waiting for Pandora', retryInSeconds: Math.ceil(left / 1000) });
                            await pause(Math.min(1000, left));
                        }
                        continue;
                    }
                }
                // One deleted station or inaccessible list needn't invalidate
                // others. Don't keep polling an endpoint that is refusing us.
                failures[stage] = (failures[stage] || 0) + 1;
                if ((reason === 'request failed' && failures[stage] < 2) || (!feedback && reason === 'access denied')) {
                    if (!onPartial) throw new Stop(reason);
                    onPartial(reason);
                    return null;
                }
                throw new Stop(reason);
            }
        }
    }
    return { read, check, checkListener, pause };
}

// The album metadata used for playback has release order even when the
// collection listing omits it. No playback source, audio or rights prompt.
async function readAlbumOrder(api, id, { listenerId, ...options }) {
    const reader = requestsFor(api, { ...options, deadlineMs: 15000 });
    reader.checkListener({ listenerId });
    const reply = await reader.read('Reading album order', '/v4/catalog/annotateObjects',
        { pandoraIds: [id], annotateAlbumTracks: false });
    const album = (reply.annotations || reply)[id];
    if (!album || (album.pandoraId != null && album.pandoraId !== id)) return;
    return albumTrackIds(album.tracks, count(album.totalTracks ?? album.trackCount));
}

// A successful edit can reach Songs and Albums at different times.
// Restart reads at offset zero so pages never mix revisions. All attempts
// share the edit's deadline. The mutation itself is never retried.
async function readAfterEdit(category, refresh, reader, matches, retries, delayMs) {
    const delays = [350, 900, 2100, 3500, 5500, 8000];
    let retriedServiceError = false;
    for (let attempt = 0; ; attempt++) {
        const list = savedList(category, categories[category], refresh);
        try {
            while (await list.next()) reader.check();
            list.disagrees = list.complete && !matches(list.rows);
            if (attempt >= retries || (!list.changedDuringRead && !list.disagrees)) return list;
        } catch (error) {
            if (!(error instanceof Stop)) throw error;
            // One failed read after a successful write could leave the old
            // release beside its replacement indefinitely. Retry a 5xx once,
            // never an authorization error, cancellation or rate limit.
            if (error.message === 'service error' && !retriedServiceError && category !== 'artists') {
                retriedServiceError = true;
            } else if (error.message !== 'stale' || attempt >= retries) throw error;
        }
        if (delayMs !== 0) await reader.pause(delays[attempt] ?? 350);
    }
}

// Share one deadline and one account check across the write and all reads.
async function changeCollection(api, { id, collected: adding, listenerId, onSongConfirmed, previousAlbumId, ...options }) {
    if (typeof id !== 'string' || !/^(TR|AL):\d{1,20}$/.test(id) || typeof adding !== 'boolean') {
        return { reason: 'invalid' };
    }
    const album = id.startsWith('AL:');
    const target = album ? 'albums' : 'songs';
    const reader = requestsFor(api, { ...options, deadlineMs: 30000 });
    const { read: request, checkListener } = reader;
    let confirmed, version, tracks, incomplete = false;
    const lists = {}, versions = {};
    try {
        checkListener({ listenerId });
        const reply = await request('Updating collection', adding ? '/v6/collections/addItem' : '/v6/collections/removeItem',
            { request: { pandoraId: id } });
        const delta = adding ? reply.added : reply.removed;
        const opposite = adding ? reply.removed : reply.added;
        const changes = Array.isArray(delta) ? delta : [delta];
        version = reply.version;
        for (const item of changes) checkListener(item);
        const oppositeSongs = [];
        for (const item of [opposite].flat()) {
            checkListener(item);
            const songId = item?.pandoraId ?? item;
            if (typeof songId === 'string' && /^TR:\d{1,20}$/.test(songId)) oppositeSongs.push(songId);
        }
        // A song write can return no track objects at all, or only related
        // album/artist changes. Verify against Songs, never trust a bare 2xx.
        // Reject explicit refusals and changes targeting a different song.
        if (!album) {
            const songIds = changes.map(item => item?.pandoraId ?? item)
                .filter(value => typeof value === 'string' && value.startsWith('TR:'));
            if (delta === false || (songIds.length && !songIds.includes(id)) || oppositeSongs.includes(id)) {
                return { reason: 'conflicting change' };
            }
        }
        const match = Array.isArray(delta) && changes.find(item => item?.pandoraId === id);
        if (match) {
            confirmed = collected(categories[target], match, reply);
            if (adding && confirmed?.partial) return { reason: 'unconfirmed' };
        }
        // An album operation may report individual tracks. Require the
        // requested album's own listing before accepting such a response.
        let expectedSongs = [id];
        if (album) {
            if (!Array.isArray(delta)) return { reason: 'unconfirmed' };
            const songs = changes.map(item => collected('TR', item, reply)).filter(Boolean);
            tracks = songs.filter(row => row.albumId === id);
            if (!confirmed && !tracks.length) return { reason: 'unconfirmed' };
            // Bare IDs can tell us to recheck Songs. Only tracks explicitly
            // tied to this album can be applied if that read fails.
            expectedSongs = songs.filter(row => row.albumId === id || (confirmed && !row.albumId)).map(row => row.id);
        }
        if (!album && confirmed) onSongConfirmed?.();
        const refresh = async (...args) => {
            const page = await request(...args);
            if (compareVersions(page.version, version) < 0) throw new Stop('stale');
            return page;
        };
        // A single song can add or remove an artist or turn an album into a
        // partial album. Refresh just these lists, never playlists or thumbs.
        let serviceFailure = false, albumCount, songAlbumId;
        function songsMatch(rows) {
            // A release replacement can explicitly name both IDs. Wait for
            // both changes, without inferring equivalence from song titles.
            if (!expectedSongs.every(key => rows.has(key) === adding) ||
                !oppositeSongs.every(key => rows.has(key) !== adding)) return false;
            if (albumCount == null) return true;
            let count = 0;
            for (const song of rows.values()) if (song.albumId === id) count++;
            return count === albumCount;
        }
        function albumsMatch(rows) {
            if (album) {
                const row = rows.get(id);
                return adding ? !!row && !row.partial && (!!confirmed || row.partial === false) : !row;
            }
            const row = rows.get(songAlbumId);
            if (row?.partial == null || !lists.songs) return true;
            const linked = lists.songs.filter(song => song.albumId === songAlbumId).length;
            // Missing release IDs can explain a short count. Do not guess
            // which album those recordings belong to.
            if (row.partial) return linked < row.trackCount;
            return linked >= row.trackCount || lists.songs.some(song => !song.albumId);
        }
        for (const category of [target, album ? 'songs' : 'albums', 'artists']) {
            let list;
            try {
                const matches = category === 'songs' ? songsMatch : category === 'albums' ? albumsMatch : () => true;
                const retries = category === 'songs' && expectedSongs.length ? 6 : category === 'artists' ? 0 : 2;
                list = await readAfterEdit(category, refresh, reader, matches, retries, options.delayMs);
            } catch (error) {
                // An isolated failed page needn't strand the other lists.
                // Stop immediately on throttling or logout.
                if (serviceFailure || !(error instanceof Stop) || error.message !== 'service error') throw error;
                serviceFailure = true;
                continue;
            }
            if (!list.complete) {
                if (category === target && !confirmed) return { reason: 'incomplete' };
                continue;
            }
            if (category === target) {
                const row = list.rows.get(id);
                // Never override a complete, current listing that contradicts
                // the write, particularly an album that is still partial.
                if (adding !== !!row || row?.partial) return { reason: 'unconfirmed', conflictingVersion: list.version };
                if (album) {
                    if (list.disagrees) return { reason: 'unconfirmed', conflictingVersion: list.version };
                    if (!expectedSongs.length && (!adding || row.partial === false)) albumCount = adding ? row.trackCount : 0;
                } else {
                    songAlbumId = row?.albumId || confirmed?.albumId || previousAlbumId;
                    if (!confirmed) onSongConfirmed?.();
                }
            }
            if (list.disagrees) {
                incomplete = true;
                // Don't let a stale snapshot undo exact changes confirmed by
                // an album write. A count alone cannot identify any track.
                if (category === 'songs' && album && expectedSongs.length) continue;
            }
            lists[category] = [...list.rows.values()];
            versions[category] = list.version;
        }
    } catch (error) {
        const reason = error instanceof Stop ? error.message : 'request failed';
        if (reason === 'cancelled' || reason === 'listener changed' || (!confirmed && !lists[target])) return { reason };
        // A confirmed mutation still stands if a follow-up read failed.
    }
    if (!confirmed && !lists[target]) return { reason: 'unconfirmed' };
    return { lists, target, confirmed, tracks, versions, version, incomplete };
}

function feedbackList(read, stationId, positive, normalize = row => rating(row, stationId, positive), limit) {
    return pages({ list: 'feedback', total: 'total', size: 100, limit, normalize,
        async load(startIndex, pageSize) {
            const reply = await read(positive ? 'Reading thumbs up' : 'Reading thumbs down',
                '/v1/station/getStationFeedback', { stationId, positive, startIndex, pageSize }, true);
            if (!reply || reply.stat === 'fail' || (reply.success !== undefined && reply.success !== true)) return null;
            return matchesFeedback(reply, stationId, positive) ? reply : null;
        }
    });
}

// Resolve only the confirmed station and sign. An early match is insufficient:
// another page could contain a second feedback ID for the same recording.
// Never persist this ID, expose it to the renderer or reuse a playback token.
async function lookupFeedback(api, { stationId, recordingId: wanted, positive, listenerId,
    signal, isCurrent, delayMs, requestMs } = {}) {
    stationId = stationKey(stationId);
    if (!stationId || typeof positive !== 'boolean' || typeof wanted !== 'string' ||
        !/^TR:\d{1,20}$/.test(wanted)) return { reason: 'invalid' };
    try {
        const { read, check, checkListener } = requestsFor(api, {
            signal, isCurrent, delayMs, requestMs, deadlineMs: 30000
        });
        checkListener({ listenerId });
        const list = feedbackList(read, stationId, positive, row => {
            const id = recordingId(row);
            if (!id || !matchesFeedback(row, stationId, positive)) return;
            checkListener(row);
            const expected = positive ? 1 : -1;
            for (const value of [row.rating, row.songRating]) {
                if (value != null && value !== expected && value !== String(expected)) return;
            }
            const feedbackId = row.feedbackId;
            if (!scalar(feedbackId) || /\s/.test(feedbackId) || (typeof feedbackId === 'number' && feedbackId < 0)) return;
            for (const value of [row.catalogId, row.pandoraId, row.musicId]) {
                const other = recordingId({ musicId: value });
                if (other && other !== id) return;
            }
            return { id, feedbackId };
        }, 15);
        while (await list.next()) check();
        check();
        if (!list.complete) return { reason: 'incomplete' };
        const matches = [...list.rows.values()].filter(row => row.id === wanted);
        if (matches.length !== 1) return { reason: matches.length ? 'ambiguous' : 'not found' };
        return { feedbackId: matches[0].feedbackId };
    } catch (error) {
        return { reason: error instanceof Stop ? error.message : 'request failed' };
    }
}

async function readLibrary(api, { premium, listenerId, musicOnly = false,
    isShuffleStation = s => s.isShuffle || s.isQuickMix || s.stationType === 'QUICKMIX',
    progress = () => {}, onCollection, onStation, onStations, ...options }) {
    let station = 0, totalStations = 0, partial;
    const { read, check, checkListener } = requestsFor(api, {
        ...options,
        progress: update => progress({ ...update, station, totalStations }),
        onPartial: reason => { partial ??= reason; }
    });
    async function readLists(pending) {
        // Read one page of each saved category before resuming large lists.
        while (pending.length) {
            const more = [];
            for (const list of pending) {
                if (await list.next()) more.push(list);
                else if (!list.complete) partial ??= 'incomplete';
                else if (list.category) {
                    check();
                    await onCollection(list.category, [...list.rows.values()], list.version);
                }
            }
            pending = more;
        }
    }
    try {
        checkListener({ listenerId });
        if (musicOnly) {
            // Finish an interrupted edit without replaying the mutation or
            // repeating the full station-by-station feedback import.
            if (!premium) return { complete: false, reason: 'access denied' };
            await readLists(['songs', 'albums', 'artists'].map(key => savedList(key, categories[key], read)));
            check();
            return partial ? { complete: false, reason: partial } : { complete: true };
        }
        // getStations() would invalidate a concurrent playback refresh.
        const stations = pages({ list: 'stations', total: 'totalStations', size: 250, limit: 4,
            load: (startIndex, pageSize) => read('Reading stations', '/v1/station/getStations', { startIndex, pageSize }),
            normalize(row) {
                const id = stationKey(row?.stationId);
                return id && { id, eligible: !isShuffleStation(row) && !row.isThumbprint && row.stationType !== 'THUMBPRINT' };
            }
        });
        await readLists([stations]);
        check();
        // Prune only missing stations. Shuffle and Thumbprint can have live
        // ratings even though we skip their feedback requests.
        if (stations.complete) await onStations([...stations.rows.keys()]);
        if (premium === true) await readLists(Object.entries(categories).map(([category, type]) => savedList(category, type, read)));
        const ids = [...stations.rows.values()].filter(row => row.eligible).map(row => row.id);
        totalStations = ids.length;
        for (const stationId of ids) {
            station++;
            const ratings = [];
            let complete = true;
            for (const positive of [true, false]) {
                const list = feedbackList(read, stationId, positive);
                await readLists([list]);
                if (list.complete) ratings.push(...list.rows.values());
                else complete = false;
            }
            check();
            if (complete) await onStation(stationId, ratings);
        }
        check();
        return partial ? { complete: false, reason: partial } : { complete: true };
    } catch (error) {
        return { complete: false, reason: error instanceof Stop ? error.message : 'request failed' };
    }
}

module.exports = { readLibrary, readAlbumOrder, lookupFeedback, changeCollection, addedTime };
