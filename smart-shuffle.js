// Session plays and the current login's History snapshot stay in memory.
const WINDOW_MS = 12 * 60 * 60 * 1000;
const MAX_RECENT = 2000;
const OPTION_KEYS = ['avoidRecent', 'preferUnrated', 'preload'];

function validOptions(value) {
    return value === undefined || (value !== null && typeof value === 'object' && !Array.isArray(value) &&
        Object.keys(value).every(key => OPTION_KEYS.includes(key) && typeof value[key] === 'boolean'));
}

function options(value) {
    const enabled = OPTION_KEYS.filter(key => value?.[key] === true);
    return enabled.length ? { smart: Object.fromEntries(enabled.map(key => [key, true])) } : {};
}

// A trackToken identifies a particular play and must never enter saved History.
function recordingId(track) {
    if (!track) return null;
    const id = [track.catalogId, track.pandoraId, track.musicId]
        .find(value => typeof value === 'string' && /^(TR:|S)\d{1,20}$/.test(value));
    return id ? id.replace(/^S/, 'TR:') : null;
}

function titleKey(artist, title) {
    if (typeof artist !== 'string' || !artist.trim() || typeof title !== 'string' || !title.trim()) return null;
    return JSON.stringify([artist.trim().toLowerCase(), title.trim().toLowerCase()]);
}

function songKey(track) {
    const id = recordingId(track);
    if (id) return id;
    if (track.musicId) return 'music:' + track.musicId;
    return titleKey(track.artistName, track.songTitle);
}

function isSong(track) {
    return !!(track?.audioURL && track.trackToken && track.songTitle && !track.isAd && !track.adToken &&
        (!track.trackType || /^(song|track|music)(item)?$/i.test(track.trackType)));
}

function thumbPenalty(track) {
    const rating = track.rating ?? track.songRating;
    if (rating === 0 || rating === '0') return 0;
    // Missing feedback is weaker evidence than an explicit zero.
    return [1, -1, '1', '-1'].includes(rating) ? 2 : 1;
}

class RecentSongs {
    constructor(reportSelection = null, traceSelection = null) {
        this.reportSelection = reportSelection;
        this.traceSelection = traceSelection;
        this.played = new Map();
        this.saved = new Map();
    }

    clear() {
        this.played.clear();
        this.saved.clear();
    }

    // Replace only the archive. Turning History off must preserve this session's plays.
    restoreHistory(rows, now = Date.now()) {
        if (!Array.isArray(rows) || rows.length > MAX_RECENT) return false;
        this.saved.clear();
        for (const row of rows) {
            if (!Number.isSafeInteger(row?.started) || row.started <= now - WINDOW_MS || row.started > now) continue;
            const key = recordingId(row) || (row.artist?.length <= 512 && row.title?.length <= 512
                ? titleKey(row.artist, row.title) : null);
            if (key) this.saved.set(key, Math.max(row.started, this.saved.get(key) ?? -Infinity));
        }
        return true;
    }

    isRecent(track, now) {
        const key = songKey(track);
        const cutoff = now - WINDOW_MS;
        // Older archive rows only have artist and title, even for tracks with a catalog ID.
        return this.played.get(key) > cutoff || this.saved.get(key) > cutoff ||
            (this.saved.size > 0 && this.saved.get(titleKey(track.artistName, track.songTitle)) > cutoff);
    }

    remember(track, now = Date.now()) {
        const key = songKey(track);
        if (!key) return;
        this.played.delete(key);
        this.played.set(key, now);
        for (const [id, time] of this.played) {
            if (time > now - WINDOW_MS && this.played.size <= MAX_RECENT) break;
            this.played.delete(id);
        }
    }

    // Choose from this fragment only. Ties preserve Pandora's order and a
    // non-song entry ends the search. Never loop, send skips or write feedback.
    pick(tracks, start, smart, now = Date.now(), phase = 'Playback') {
        const report = this.reportSelection && (smart?.avoidRecent || smart?.preferUnrated || smart?.preload);
        // A background pick can change at handoff. Observe only the final
        // scoring pass, before prioritize moves the winner to the front.
        const choices = this.traceSelection && phase === 'Playback' ? [] : null;
        if (!report && !choices && !smart?.avoidRecent && !smart?.preferUnrated) return start;
        const candidates = report ? [] : null;
        let best = start, lowest = Infinity;
        for (let i = start; i < tracks.length && isSong(tracks[i]); i++) {
            const song = tracks[i];
            const recentlyPlayed = smart?.avoidRecent && this.isRecent(song, now);
            const thumb = smart?.preferUnrated ? thumbPenalty(song) : 0;
            const penalty = (recentlyPlayed ? 3 : 0) + thumb;
            choices?.push({ song, recent: !!recentlyPlayed, thumb, penalty });
            // Only report the criteria used. Never pass track data, tokens or URLs to the console.
            if (candidates) candidates.push({
                position: i - start + 1,
                recent: smart.avoidRecent ? (recentlyPlayed ? 'yes' : 'no') : 'off',
                rating: smart.preferUnrated ? ['unthumbed', 'unknown', 'thumbed'][thumb] : 'off'
            });
            if (penalty < lowest) {
                best = i;
                lowest = penalty;
                if (!penalty && !candidates && !choices) break;
            }
        }
        if (candidates?.length) this.reportSelection({ phase, picked: best - start + 1, candidates });
        if (choices?.length) this.traceSelection(choices, best - start, smart);
        return best;
    }

    prioritize(tracks, start, smart) {
        const best = this.pick(tracks, start, smart);
        if (best !== start) tracks.splice(start, 0, ...tracks.splice(best, 1));
    }
}

// Only station IDs belong in a saved round. The first remaining turn is the
// unfinished station, even if audio for the following station is already ready.
// Keep the live player's stacks independent from the stored copy.
function captureRound(mix, members, finished = false) {
    const bag = mix.deferred?.length ? mix.deferred.concat(mix.bag) : mix.bag;
    const remaining = bag.filter(id => members.has(id)).reverse();
    if (!finished && members.has(mix.currentId)) remaining.unshift(mix.currentId);
    const pending = new Set(remaining);
    return {
        name: mix.name,
        completed: [...members].filter(id => !pending.has(id)),
        remaining,
        recent: mix.recentIds.slice(finished ? 0 : 1).filter(id => members.has(id)),
        ...(mix.nextBag && { next: mix.nextBag.slice() })
    };
}

// Existing members keep their relative order. Drop removed stations and
// insert new ones randomly after the unfinished station. Never trust a
// saved preview after a membership change.
function reconcileRound(round, ids) {
    if (!round || !Array.isArray(round.completed) || !Array.isArray(round.remaining) ||
        !Array.isArray(round.recent)) return null;
    const known = new Set([...round.completed, ...round.remaining]);
    if (!known.size || known.size !== round.completed.length + round.remaining.length ||
        round.recent.some(id => !known.has(id))) return null;
    const members = new Set(ids);
    const completed = round.completed.filter(id => members.has(id));
    const remaining = round.remaining.filter(id => members.has(id));
    if (!completed.length && !remaining.length) return null;
    const first = members.has(round.remaining[0]) ? 1 : 0;
    for (const id of members) {
        if (!known.has(id)) {
            const index = first + Math.floor(Math.random() * (remaining.length + 1 - first));
            remaining.splice(index, 0, id);
        }
    }
    const gap = Math.floor(members.size / 2);
    const recent = round.recent.filter(id => members.has(id)).slice(0, gap);
    // As in syncMixRounds, a missing first draw of a new round never
    // separated the following station from the last station we played.
    if (!first && remaining.length > 1 && remaining[0] === recent[0]) {
        const repeat = remaining.shift();
        remaining.splice(gap, 0, repeat);
    }
    const next = round.next;
    const keepPreview = Array.isArray(next) && known.size === members.size &&
        next.length === members.size && new Set(next).size === members.size &&
        next.every(id => members.has(id) && known.has(id));
    return { name: round.name, completed, remaining, recent, ...(keepPreview && { next }) };
}

module.exports = { validOptions, options, isSong, recordingId, RecentSongs, captureRound, reconcileRound };
