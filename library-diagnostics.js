// Temporary Library study. Keep Pandora payloads inside the main process. Only
// fixed fields, counters and broad outcomes can enter the renderer or clipboard.
const { setTimeout: wait } = require('node:timers/promises');
const { recordingId } = require('./smart-shuffle');
const { checkCatalog } = require('./library-catalog-check');

function libraryAccess(login, premium) {
    const plus = login.config?.branding === 'PandoraPlus';
    const onDemandFlag = Array.isArray(login.config?.flags) && login.config.flags.includes('onDemand');
    return { plan: premium ? 'Premium' : plus && !onDemandFlag ? 'Plus' : 'Unconfirmed', onDemandFlag };
}

function failure(error) {
    const status = Number(error?.status);
    const code = Number(error?.errorCode);
    if (status === 429 || code === 429) return 'rate limited';
    if (code === 1215) return 'verification required';
    if (status === 401 || code === 1000) return 'sign-in required';
    if (status === 403 || error?.errorString === 'NO_ENTITLEMENTS') return 'access denied';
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
        if (reported !== null && accepted > reported) return finish('unreliable total');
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
    return { summary: { ...result, ...summary, eligibleForSample: ids.length }, ids };
}

// Include the current radio station when possible so the tester can compare it
// with a known station. Spread the remaining reads across the station list.
function sample(ids, currentId) {
    const current = ids.find(id => String(id) === String(currentId));
    const chosen = current == null ? [] : [current];
    const others = ids.filter(id => id !== current);
    const n = Math.min(8 - chosen.length, others.length);
    for (let i = 0; i < n; i++) chosen.push(others[Math.floor(i * (others.length - 1) / Math.max(1, n - 1))]);
    return chosen;
}

async function feedback(read, ids, positive, currentId, recent, stopped) {
    const recordings = new Map();
    const stats = { stationsAttempted: 0, stationResults: {}, pages: 0, totalsSupplied: 0, sumOfReportedTotals: 0,
        rows: 0, rejected: 0, duplicates: 0, withStationId: 0, withFeedbackId: 0, withRecordingId: 0,
        withTitleAndArtist: 0, withAlbumTitle: 0, withArtwork: 0, withArtistId: 0, withAlbumId: 0,
        withDuration: 0, withTimestamp: 0, recentMatchesByFeedbackId: 0 };
    for (const stationId of ids) {
        if (stopped()) break;
        const seen = new Set();
        stats.stationsAttempted++;
        const result = await pages({
            load: data => read(positive ? 'thumbsUp' : 'thumbsDown', '/v1/station/getStationFeedback',
                { stationId, positive, ...data }),
            list: 'feedback', total: 'total', pageSize: 100, limit: 2,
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
    }
    stats.distinctRecordings = recordings.size;
    stats.onMultipleStations = [...recordings.values()].filter(set => set.size > 1).length;
    return { stats, ids: [...recordings.keys()] };
}

const labels = {
    stations: 'Reading stations', thumbsUp: 'Checking thumbs up', thumbsDown: 'Checking thumbs down',
    fullSearch: 'Checking search results', premiumSearch: 'Checking Premium search', artistDetails: 'Checking artist details',
    albumDetails: 'Checking album details', albumTracks: 'Checking album tracks', playlistDetails: 'Checking playlist details',
    likedTracks: 'Looking up liked songs', currentTrack: 'Checking current song',
    currentAlbum: 'Checking current album', currentArtist: 'Checking current artist'
};

async function checkLibrary(api, { access, signal, isCurrent, progress, isShuffleStation, mixes,
    currentId, currentTrack, recent = [], delayMs = 180, deadlineMs = 60000, requestMs = 8000 }) {
    const deadline = AbortSignal.timeout(deadlineMs);
    const run = AbortSignal.any([signal, deadline]);
    const report = { format: 'Panedora library check v1', access, requests: 0, outcomes: {},
        savedCollectionLists: 'No connected reader for saved artists, albums, songs or playlists. Catalog results are samples only.' };
    const valid = () => {
        signal.throwIfAborted();
        if (!isCurrent()) throw new Error('Check cancelled');
        if (deadline.aborted) report.stopped = 'time limit';
        return !report.stopped;
    };
    async function read(stage, path, data) {
        if (!valid()) return null;
        if (report.requests >= 46) { report.stopped = 'request limit'; return null; }
        if (report.requests && delayMs) await wait(delayMs, undefined, { signal: run }).catch(() => {});
        if (!valid()) return null;
        progress({ stage: labels[stage], requests: ++report.requests });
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
            return response;
        } catch (error) {
            valid();
            const reason = attempt.aborted ? 'timeout' : failure(error);
            counter(outcomes, reason);
            if (['rate limited', 'verification required', 'sign-in required', 'timeout', 'service error'].includes(reason)) {
                report.stopped ??= reason;
            }
            return null;
        }
    }
    if (!['Plus', 'Premium'].includes(access.plan)) return { ...report, stopped: 'plan unconfirmed' };
    const { summary, ids } = await stations(read, isShuffleStation);
    report.stations = summary;
    const presets = mixes?.presets || [];
    report.localMixes = { presets: presets.length, weighted: presets.filter(p => p.weights).length,
        savedRounds: mixes?.rounds?.length || 0 };
    const chosen = sample(ids, currentId);
    report.stationsSelectedForSample = chosen.length;
    const matches = new Set(recent.filter(present).map(String));
    report.recentFeedbackIdsAvailable = matches.size;
    const stopFeedback = stage => !valid() || report.outcomes[stage]?.['access denied'] ||
        report.outcomes[stage]?.unavailable || report.outcomes[stage]?.['request failed'] >= 2;
    const up = await feedback(read, chosen, true, currentId, matches, () => stopFeedback('thumbsUp'));
    const down = await feedback(read, chosen, false, currentId, matches, () => stopFeedback('thumbsDown'));
    report.thumbsUp = up.stats;
    report.thumbsDown = down.stats;
    const negatives = new Set(down.ids);
    report.inBothDirections = up.ids.filter(id => negatives.has(id)).length;
    if (valid()) report.catalog = await checkCatalog({ premium: access.plan === 'Premium', read, likedIds: up.ids, currentTrack });
    valid();
    return report;
}

module.exports = { checkLibrary, libraryAccess };
