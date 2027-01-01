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

// A named weighted preset stores only the stations with extra turns.
function stationTurns(id, weights) {
    const n = weights?.[id];
    return n === 2 || n === 3 ? n : 1;
}

// Keep the proposed order unless a repeat is imminent or one station needs
// every other remaining slot. In the latter case it must go first to fit.
// An unfinished turn can be pinned at index zero when editing a saved round.
function spaceTurns(order, previous, start = 0) {
    const left = counts(order.slice(start));
    for (let i = start; i < order.length; i++) {
        let pick = i;
        // With at most three turns per station only the final five slots
        // can have a strict majority. Earlier turns can follow the draw.
        if (order.length - i <= 5) {
            for (const [id, count] of left) {
                if (id !== previous && count * 2 > order.length - i) pick = order.indexOf(id, i);
            }
        }
        if (order[pick] === previous && left.size > 1) {
            while (order[pick] === previous) pick++;
        }
        if (pick !== i) order.splice(i, 0, order.splice(pick, 1)[0]);
        previous = order[i];
        const count = left.get(previous) - 1;
        if (count) left.set(previous, count);
        else left.delete(previous);
    }
    return order;
}

function weightedOrder(ids, weights, previous, prepared) {
    const turns = [];
    // Randomize each station's starting point, then spread its extra draws
    // around the round instead of putting duplicate tickets in a single bag.
    for (const id of ids) {
        const count = stationTurns(id, weights);
        const offset = Math.random();
        for (let i = 0; i < count; i++) turns.push({ id, position: (i + offset) / count });
    }
    turns.sort((a, b) => a.position - b.position);
    const order = turns.map(turn => turn.id);
    // Prefer the prepared station unless spacing needs a different opener.
    const index = order.indexOf(prepared);
    if (index > 0) order.unshift(...order.splice(index, 1));
    return spaceTurns(order, previous);
}

// Undefined is the original even shuffle. An empty map is a weighted
// preset with all stations at 1×. Never accept turns from outside the mix.
function validWeights(weights, ids) {
    if (weights === undefined) return true;
    if (Object.prototype.toString.call(weights) !== '[object Object]') return false;
    const members = new Set(ids);
    return Object.entries(weights).every(([id, count]) =>
        members.has(id) && (count === 2 || count === 3));
}

function turnsFor(ids, weights) {
    const turns = [];
    for (const id of ids) {
        for (let i = 0; i < stationTurns(id, weights); i++) turns.push(id);
    }
    return turns;
}

function counts(ids) {
    const result = new Map();
    for (const id of ids) result.set(id, (result.get(id) || 0) + 1);
    return result;
}

function matchesRound(turns, members, weights) {
    if (!Array.isArray(turns) || turns.length < members.size || turns.length > members.size * 3) return false;
    const actual = counts(turns);
    return actual.size === members.size && [...members].every(id => actual.get(id) === stationTurns(id, weights));
}

// Only station IDs belong in a saved round. The first remaining turn is the
// unfinished station, even if audio for the following station is already ready.
// Keep the live player's stacks independent from the stored copy.
function captureRound(mix, members, finished = false) {
    const bag = mix.deferred?.length ? mix.deferred.concat(mix.bag) : mix.bag;
    const remaining = bag.filter(id => members.has(id)).reverse();
    if (!finished && members.has(mix.currentId)) remaining.unshift(mix.currentId);
    const pending = counts(remaining);
    const completed = [];
    for (const id of members) {
        for (let i = pending.get(id) || 0; i < stationTurns(id, mix.weights); i++) completed.push(id);
    }
    return {
        name: mix.name, completed, remaining,
        recent: mix.recentIds.slice(finished ? 0 : 1).filter(id => members.has(id)),
        ...(mix.nextBag && { next: mix.nextBag.slice() })
    };
}

// Validate against the old quotas before applying edits. Keep completed turns
// first and retain the unfinished turn if that station still has one due.
function reconcileRound(round, ids, weights, oldWeights = weights, nextMembers) {
    if (!round || !Array.isArray(round.completed) || !Array.isArray(round.remaining) ||
        !Array.isArray(round.recent)) return null;
    const known = counts([...round.completed, ...round.remaining]);
    if (!known.size || round.recent.some(id => !known.has(id))) return null;
    for (const [id, n] of known) if (n !== stationTurns(id, oldWeights)) return null;

    const members = new Set(ids);
    const due = new Map([...members].map(id => [id, stationTurns(id, weights)]));
    const keep = id => {
        const n = due.get(id);
        if (!n) return false;
        due.set(id, n - 1);
        return true;
    };
    const completed = round.completed.filter(keep);
    const remaining = round.remaining.filter(keep);
    if (!completed.length && !remaining.length) return null;
    const first = remaining.length && remaining[0] === round.remaining[0] ? 1 : 0;
    let changed = known.size !== members.size;
    for (const [id, n] of due) {
        if (known.get(id) !== stationTurns(id, weights)) changed = true;
        for (let i = 0; i < n; i++) {
            const index = first + Math.floor(Math.random() * (remaining.length + 1 - first));
            remaining.splice(index, 0, id);
        }
    }
    const gap = Math.floor(members.size / 2);
    const recent = round.recent.filter(id => members.has(id)).slice(0, gap);
    if (changed && weights) {
        spaceTurns(remaining, first ? remaining[0] : recent[0], first);
    } else if (!first && remaining.length > 1 && remaining[0] === recent[0]) {
        const repeat = remaining.shift();
        remaining.splice(gap, 0, repeat);
    }
    const next = round.next;
    // The checkpoint includes deferred turns. The preview only contains
    // playable stations, so validate its full quotas against that set.
    const keepPreview = matchesRound(next, nextMembers ?? members, weights);
    return { name: round.name, completed, remaining, recent, ...(keepPreview && { next }) };
}

module.exports = { validOptions, options, isSong, recordingId, RecentSongs, captureRound, reconcileRound,
    validWeights, turnsFor, matchesRound, weightedOrder, spaceTurns };
