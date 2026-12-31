// Temporary Library study. Keep Pandora payloads inside the main process. Only
// fixed fields, counters and broad outcomes can enter the renderer or clipboard.
const { setTimeout: wait } = require('node:timers/promises');
const { recordingId } = require('./smart-shuffle');
const { checkSavedCollections } = require('./library-collections');
const { checkCatalog } = require('./library-catalog-check');

function libraryAccess(login, premium) {
    const plus = login.config?.branding === 'PandoraPlus';
    const onDemandFlag = Array.isArray(login.config?.flags) && login.config.flags.includes('onDemand');
    return { plan: premium ? 'Premium' : plus && !onDemandFlag ? 'Plus' : 'Unconfirmed', onDemandFlag };
}

function failure(error, api) {
    const status = Number(error?.status);
    const code = Number(error?.errorCode);
    // Pandora can also use HTTP 429 for a concurrent stream. Never retry a
    // stream conflict, verification challenge or expired session in a check.
    if (error?.errorString === 'STREAM_VIOLATION' || api.constructor?.isStreamConflict?.(error)) return 'stream conflict';
    if (code === 1215) return 'verification required';
    if (status === 401 || code === 1000) return 'sign-in required';
    if (status === 403 || error?.errorString === 'NO_ENTITLEMENTS') return 'access denied';
    if (status === 429 || code === 429) return 'rate limited';
    if (status === 400 || status === 422) return 'invalid request';
    if (status === 404) return 'unavailable';
    if (status >= 500) return 'service error';
    if (error?.error === 'Request timed out' || error?.name === 'TimeoutError') return 'timeout';
    return 'request failed';
}

function counter(counts, key) {
    counts[key] = (counts[key] || 0) + 1;
}

function count(value) {
    if (typeof value === 'string' && /^\d+$/.test(value)) value = Number(value);
    return Number.isSafeInteger(value) && value >= 0 && value <= 1000000 ? value : null;
}

function present(value) {
    return typeof value === 'string' ? !!value.trim() : Number.isSafeInteger(value);
}

function artwork(value) {
    return Array.isArray(value) ? value.length > 0 : !!value;
}

// Page offsets count raw rows even if the service overlaps adjacent pages.
// A missing list, an empty list and a truncated list have different meanings.
async function pages({ load, list, total, pageSize, limit, accept }) {
    let reported = null, offset = 0, accepted = 0, received = 0;
    const finish = outcome => ({ outcome, reported, accepted, received });
    for (let page = 0; page < limit; page++) {
        const reply = await load({ startIndex: offset, pageSize });
        if (!reply) return finish('incomplete');
        const rows = reply[list];
        if (!Array.isArray(rows)) return finish('missing list');
        if (reply[total] != null) {
            const n = count(reply[total]);
            if (n === null || (reported !== null && n !== reported)) return finish('unreliable total');
            reported = n;
        }
        received++;
        const before = accepted;
        for (const row of rows) if (accept(row)) accepted++;
        offset += rows.length;
        if (reported !== null && (accepted > reported || (reported === 0 && rows.length))) return finish('unreliable total');
        if (accepted === reported) return finish(accepted ? 'complete' : 'empty');
        if (rows.length && accepted === before) return finish('no new rows');
        if (reported === null && rows.length < pageSize) return finish(accepted ? 'short page without total' : 'empty without total');
        if (!rows.length) return finish('incomplete');
    }
    return finish('page limit');
}

async function stations(read, isShuffleStation) {
    const unique = new Map();
    const summary = { missingId: 0, duplicateRows: 0, shuffle: 0, withArt: 0, withArtistSeed: 0, withTrackSeed: 0 };
    // Avoid getStations(), which invalidates any concurrent station refresh.
    const result = await pages({
        load: data => read('stations', '/v1/station/getStations', data),
        list: 'stations', total: 'totalStations', pageSize: 250, limit: 4,
        accept(row) {
            if (!present(row?.stationId)) { summary.missingId++; return false; }
            const id = String(row.stationId);
            if (unique.has(id)) { summary.duplicateRows++; return false; }
            unique.set(id, row);
            if (isShuffleStation(row)) summary.shuffle++;
            if (artwork(row.art)) summary.withArt++;
            const seed = row.initialSeed;
            if (/^AR:\d+$/.test(seed?.pandoraId) || /^R\d+$/.test(seed?.musicId)) summary.withArtistSeed++;
            if (recordingId(seed)) summary.withTrackSeed++;
            return true;
        }
    });
    const ids = [...unique.values()].filter(row => !isShuffleStation(row) && !row.isThumbprint &&
        row.stationType !== 'THUMBPRINT').map(row => row.stationId);
    return { summary: { ...result, ...summary, eligibleForFeedback: ids.length }, ids };
}

function feedbackGroup() {
    const recordings = new Map();
    const stats = { stationsAttempted: 0, stationResults: {}, pages: 0, totalsSupplied: 0, sumOfReportedTotals: 0,
        rows: 0, rejected: 0, duplicates: 0, withStationId: 0, withFeedbackId: 0, withRecordingId: 0,
        withTitleAndArtist: 0, withAlbumTitle: 0, withArtwork: 0, withArtistId: 0, withAlbumId: 0,
        withDuration: 0, withTimestamp: 0, recentMatchesByFeedbackId: 0 };
    async function checkStation(read, stationId, positive, currentId, recent, position) {
        const seen = new Set();
        const rejectedBefore = stats.rejected;
        stats.stationsAttempted++;
        const result = await pages({
            load: data => read(positive ? 'thumbsUp' : 'thumbsDown', '/v1/station/getStationFeedback',
                { stationId, positive, ...data }, position),
            list: 'feedback', total: 'total', pageSize: 100, limit: 50,
            accept(row) {
                const id = recordingId(row);
                if (!row || (!present(row.feedbackId) && !id && !present(row.songTitle)) ||
                    (row.stationId != null && String(row.stationId) !== String(stationId)) ||
                    (typeof row.isPositive === 'boolean' && row.isPositive !== positive)) {
                    stats.rejected++;
                    return false;
                }
                const key = present(row.feedbackId) ? 'feedback:' + row.feedbackId : id;
                if (key && seen.has(key)) { stats.duplicates++; return false; }
                if (key) seen.add(key);
                stats.rows++;
                if (present(row.stationId)) stats.withStationId++;
                if (present(row.feedbackId)) {
                    stats.withFeedbackId++;
                    if (recent.has(String(row.feedbackId))) stats.recentMatchesByFeedbackId++;
                }
                if (id) {
                    stats.withRecordingId++;
                    if (!recordings.has(id)) recordings.set(id, new Set());
                    recordings.get(id).add(stationId);
                }
                if (present(row.songTitle) && present(row.artistName)) stats.withTitleAndArtist++;
                if (present(row.albumTitle)) stats.withAlbumTitle++;
                if (artwork(row.albumArt || row.art)) stats.withArtwork++;
                if (/^AR:\d+$/.test(row.artistId)) stats.withArtistId++;
                if (/^AL:\d+$/.test(row.albumId)) stats.withAlbumId++;
                if (Number(row.trackLength) > 0) stats.withDuration++;
                if (present(row.dateCreated) || present(row.timestamp)) stats.withTimestamp++;
                return true;
            }
        });
        stats.pages += result.received;
        counter(stats.stationResults, result.outcome);
        if (String(stationId) === String(currentId)) stats.currentStation = result;
        if (result.reported !== null) {
            stats.totalsSupplied++;
            stats.sumOfReportedTotals += result.reported;
        }
        return ['empty', 'complete'].includes(result.outcome) && stats.rejected === rejectedBefore;
    }
    function finish() {
        stats.distinctRecordings = recordings.size;
        stats.onMultipleStations = [...recordings.values()].filter(set => set.size > 1).length;
        return { stats, ids: [...recordings.keys()] };
    }
    return { checkStation, finish };
}

const labels = {
    savedArtists: 'Reading saved artists', savedAlbums: 'Reading saved albums',
    savedPlaylists: 'Reading saved playlists', savedSongs: 'Reading saved songs',
    stations: 'Reading stations', thumbsUp: 'Checking thumbs up', thumbsDown: 'Checking thumbs down',
    fullSearch: 'Checking search results', premiumSearch: 'Checking Premium search', artistDetails: 'Checking artist details',
    albumDetails: 'Checking album details', albumTracks: 'Checking album tracks', playlistDetails: 'Checking playlist details',
    likedTracks: 'Looking up liked songs', currentTrack: 'Checking current song',
    currentAlbum: 'Checking current album', currentArtist: 'Checking current artist'
};

async function checkLibrary(api, { access, signal, isCurrent, progress, isShuffleStation, mixes,
    listenerId, currentId, currentTrack, recent = [], delayMs, sleep = wait, deadlineMs = 1200000, requestMs = 15000 }) {
    const expires = Date.now() + deadlineMs;
    const deadline = AbortSignal.timeout(deadlineMs);
    const run = AbortSignal.any([signal, deadline]);
    const premium = access.plan === 'Premium';
    const report = { format: 'Panedora library check v3', access, requests: 0, outcomes: {}, partial: false,
        feedbackPauses: 0, feedbackRetriesSucceeded: 0 };
    const consecutiveFailures = {};
    const valid = () => {
        signal.throwIfAborted();
        if (!isCurrent()) throw new Error('Check cancelled');
        if (deadline.aborted) report.stopped = 'time limit';
        return !report.stopped;
    };
    async function pause(ms) {
        try { await sleep(ms, undefined, { signal: run }); }
        catch (error) { if (!run.aborted) throw error; }
        return valid();
    }
    async function read(stage, path, data, position, retry = false) {
        if (!valid()) return null;
        if (report.requests >= 1200) { report.stopped = 'request limit'; return null; }
        const feedback = stage === 'thumbsUp' || stage === 'thumbsDown';
        // Space reads from the previous response, so a slow request can't
        // produce a catch-up burst. Only the diagnostic uses this schedule.
        const spacing = delayMs ?? (feedback ? 1500 : 250);
        if (!retry && report.requests && spacing && !await pause(spacing)) return null;
        progress({ stage: labels[stage], requests: ++report.requests, ...position });
        const outcomes = report.outcomes[stage] ??= {};
        const attempt = AbortSignal.any([run, AbortSignal.timeout(requestMs)]);
        try {
            const response = await api.request(path, data, {
                background: true, signal: attempt, isCurrent: () => !attempt.aborted && isCurrent()
            });
            attempt.throwIfAborted();
            if (!valid()) return null;
            if (!response || typeof response !== 'object' || response.error || response.errorString ||
                response.errors?.length || Number(response.errorCode) > 0) throw response;
            counter(outcomes, 'ok');
            if (retry) report.feedbackRetriesSucceeded++;
            consecutiveFailures[stage] = 0;
            return response;
        } catch (error) {
            valid();
            const reason = attempt.aborted ? 'timeout' : failure(error, api);
            counter(outcomes, reason);
            // Keep the same station, direction and page. A second rejection
            // of that page stops the check. Never shorten a server cooldown.
            if (feedback && reason === 'rate limited' && !retry && report.feedbackPauses < 4 &&
                report.requests < 1200) {
                const serverDelay = error?.status === 429 ? error.retryAfterMs : undefined;
                const cooldown = Math.max(90000, serverDelay ?? 0);
                if (cooldown < expires - Date.now()) {
                    report.feedbackPauses++;
                    for (let left = cooldown; left > 0; left -= 1000) {
                        const seconds = Math.ceil(left / 1000);
                        progress({ stage: 'Waiting for Pandora · Retrying in ' + seconds + 's',
                            requests: report.requests, retryInSeconds: seconds, ...position });
                        if (!await pause(Math.min(1000, left))) return null;
                    }
                    return read(stage, path, data, position, true);
                }
            }
            counter(consecutiveFailures, stage);
            report.partial = true;
            if (['rate limited', 'stream conflict', 'verification required', 'sign-in required', 'timeout', 'service error'].includes(reason)) {
                report.stopped ??= reason;
            }
            return null;
        }
    }
    if (!['Plus', 'Premium'].includes(access.plan)) return { ...report, partial: true, stopped: 'plan unconfirmed' };
    const { summary, ids } = await stations(read, isShuffleStation);
    report.stations = summary;
    const presets = mixes?.presets || [];
    report.localMixes = { presets: presets.length, weighted: presets.filter(p => p.weights).length,
        savedRounds: mixes?.rounds?.length || 0 };
    let saved;
    if (premium && valid()) {
        saved = await checkSavedCollections({ read, valid, listenerId });
        if (!saved) return { format: report.format, requests: report.requests, partial: true, stopped: 'collection listener changed' };
        report.savedCollectionLists = saved.summaries;
        if (Object.values(saved.summaries).some(list => !['complete', 'empty'].includes(list.outcome))) report.partial = true;
    } else {
        report.savedCollectionLists = { skipped: premium ? 'check stopped' : 'Premium only' };
    }

    // Use the station at the time Run was pressed, even if playback advances.
    // Pair both directions per station so interruptions leave useful results.
    const current = ids.findIndex(id => String(id) === String(currentId));
    if (current > 0) ids.unshift(...ids.splice(current, 1));
    const matches = new Set(recent.filter(present).map(String));
    report.recentFeedbackIdsAvailable = matches.size;
    // A station may disappear after the list was read. Continue past an
    // isolated error, but stop that direction on denied or repeated failures.
    const stopFeedback = stage => !valid() || report.outcomes[stage]?.['access denied'] ||
        consecutiveFailures[stage] >= 2;
    const positives = feedbackGroup(), negatives = feedbackGroup();
    let complete = 0;
    for (const [i, stationId] of ids.entries()) {
        if (stopFeedback('thumbsUp') && stopFeedback('thumbsDown')) break;
        const position = { station: i + 1, totalStations: ids.length };
        const liked = !stopFeedback('thumbsUp') &&
            await positives.checkStation(read, stationId, true, currentId, matches, position);
        const disliked = !stopFeedback('thumbsDown') &&
            await negatives.checkStation(read, stationId, false, currentId, matches, position);
        if (liked && disliked) complete++;
    }
    const up = positives.finish(), down = negatives.finish();
    report.thumbsUp = up.stats;
    report.thumbsDown = down.stats;
    report.feedbackCoverage = { eligible: ids.length, completeBothDirections: complete,
        incompleteOrUnchecked: ids.length - complete };
    if (complete !== ids.length || !['complete', 'empty'].includes(summary.outcome) || summary.missingId) report.partial = true;
    const downIds = new Set(down.ids);
    report.inBothDirections = up.ids.filter(id => downIds.has(id)).length;
    if (saved) {
        const overlap = { yes: 0, no: 0, unknown: 0 };
        for (const id of up.ids) {
            const listed = saved.listed('songs', id);
            overlap[listed === null ? 'unknown' : listed ? 'yes' : 'no']++;
        }
        report.likedRecordingsInSavedSongs = overlap;
    }
    if (valid()) report.catalog = await checkCatalog({ premium, read, likedIds: up.ids, currentTrack, listed: saved?.listed });
    if (!valid()) report.partial = true;
    return report;
}

module.exports = { checkLibrary, libraryAccess };
