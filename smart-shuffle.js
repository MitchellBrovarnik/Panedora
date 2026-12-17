// Only song identifiers and timestamps live here. No URLs, account data or disk cache.
const WINDOW_MS = 8 * 60 * 60 * 1000;
const OPTION_KEYS = ['avoidRecent', 'preferUnrated', 'preload'];

function validOptions(value) {
    return value === undefined || (value !== null && typeof value === 'object' && !Array.isArray(value) &&
        Object.keys(value).every(key => OPTION_KEYS.includes(key) && typeof value[key] === 'boolean'));
}

function options(value) {
    const enabled = OPTION_KEYS.filter(key => value?.[key] === true);
    return enabled.length ? { smart: Object.fromEntries(enabled.map(key => [key, true])) } : {};
}

function songKey(track) {
    // A trackToken identifies a particular play and can change between stations.
    const id = [track.catalogId, track.pandoraId, track.musicId].find(value => /^(TR:|S)\d+$/.test(value));
    if (id) return String(id).replace(/^S/, 'TR:');
    if (track.musicId) return 'music:' + track.musicId;
    if (typeof track.artistName !== 'string' || !track.artistName.trim() ||
        typeof track.songTitle !== 'string' || !track.songTitle.trim()) return null;
    return JSON.stringify([track.artistName, track.songTitle].map(s => s.trim().toLowerCase()));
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
    constructor() {
        this.played = new Map();
    }

    clear() {
        this.played.clear();
    }

    remember(track, now = Date.now()) {
        const key = songKey(track);
        if (!key) return;
        this.played.delete(key);
        this.played.set(key, now);
        for (const [id, time] of this.played) {
            if (time > now - WINDOW_MS && this.played.size <= 2000) break;
            this.played.delete(id);
        }
    }

    // Choose from this fragment only. Ties preserve Pandora's order and a
    // non-song entry ends the search. Never loop, send skips or write feedback.
    pick(tracks, start, smart, now = Date.now()) {
        if (!smart?.avoidRecent && !smart?.preferUnrated) return start;
        let best = start, lowest = Infinity;
        for (let i = start; i < tracks.length && isSong(tracks[i]); i++) {
            const song = tracks[i];
            const recentlyPlayed = smart.avoidRecent && this.played.get(songKey(song)) > now - WINDOW_MS;
            const penalty = (recentlyPlayed ? 3 : 0) + (smart.preferUnrated ? thumbPenalty(song) : 0);
            if (penalty < lowest) {
                best = i;
                lowest = penalty;
                if (!penalty) break;
            }
        }
        return best;
    }

    prioritize(tracks, start, smart) {
        const best = this.pick(tracks, start, smart);
        if (best !== start) tracks.splice(start, 0, ...tracks.splice(best, 1));
    }
}

module.exports = { validOptions, options, isSong, RecentSongs };
