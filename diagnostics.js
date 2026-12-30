'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { isSong, recordingId } = require('./smart-shuffle');

const SESSION_FILE = /^\d{13}-[\da-f-]{36}\.json$/;
const MAX_SESSIONS = 4;
const MAX_EVENTS = 60;
// Two complete 126-station rounds plus room for retries. Memory only.
const MAX_TRIAL_EVENTS = 300;
const MAX_FILE_BYTES = 32 * 1024;

// Only enabled for an explicit troubleshooting run. Keep playback out of
// session files, including on shutdown. Export labels, counts and comparisons
// only, never a raw API response, station ID, title, artist or play token.
class ShuffleModeTrace {
    constructor(tunes, advance = false) {
        this.tunes = tunes;
        this.advance = advance;
        this.now = () => performance.now();
        this.clear();
    }

    clear() {
        this.stations = new Map();
        this.preloads = new WeakMap();
        this.turns = new WeakMap();
        this.tracks = new WeakMap();
        this.events = [];
    }

    mode(offer, id) {
        if (id === 0 || id === '0') return 'My Station';
        if (id === 5 || id === '5') return 'Artist Only';
        if (!Number.isSafeInteger(id) && !(typeof id === 'string' && /^\d+$/.test(id))) return 'Unknown';
        const name = offer?.modes?.find(mode => String(mode.id) === String(id))?.name;
        return this.tunes.has(name) ? name : 'Other';
    }

    preload(mix, stationId, offer, matches) {
        this.preloads.set(mix, { stationId, revision: mix.modeRevision,
            reported: this.mode(offer, offer.currentModeId), matches });
    }

    elapsed(start) {
        return Math.max(0, Math.round(this.now() - start));
    }

    // Keep retries on the same turn. A replacement download may fail while
    // the earlier buffer is still good. Never export slot IDs or track data.
    prepare(slot) {
        const { mix, stationId, playbackGeneration, modeRevision } = slot;
        let turn = this.turns.get(mix);
        if (!turn || turn.stationId !== stationId || turn.generation !== playbackGeneration ||
            turn.revision !== modeRevision) {
            turn = { stationId, generation: playbackGeneration, revision: modeRevision, attempts: [] };
            this.turns.set(mix, turn);
        }
        const attempt = { status: 'checking mode' };
        turn.attempts.push(attempt);
        return { attempt, started: this.now(), turn };
    }

    transition(mix, stationId, generation, trigger, fallback, pauseRevision) {
        const turn = this.turns.get(mix);
        this.turns.delete(mix);
        const attempts = turn?.stationId === stationId && turn.generation === generation &&
            turn.revision === mix.modeRevision ? turn.attempts : [];
        return { started: this.now(), trigger, fallback, attempts, pauseRevision };
    }

    begin(mix, stationId, start, transition) {
        if (!this.stations.has(stationId)) this.stations.set(stationId, this.stations.size + 1);
        const check = { station: this.stations.get(stationId),
            requested: this.tunes.has(mix.tuneMode) ? mix.tuneMode : 'My Station',
            playlist: start ? 'start' : 'refill', preloadEnabled: !!mix.smart?.preload, changes: [] };
        if (start) {
            if (transition) check.transition = transition;
            const preload = this.preloads.get(mix);
            this.preloads.delete(mix);
            if (preload?.stationId === stationId && preload.revision === mix.modeRevision) {
                check.preloadMode = preload.reported;
                check.preloadModeMatched = preload.matches;
            }
        }
        return check;
    }

    change(check, target, offer, reply) {
        check.changes.push({ target: this.mode(offer, target),
            result: reply.success ? 'accepted' : reply.modeRequestSent === false ? 'not sent' :
                reply.modeRequestSent ? 'unconfirmed' : 'rejected',
            reported: this.mode(reply, reply.currentModeId) });
    }

    // The playlist can be reordered after validation. Associate the check
    // with each candidate, and only report the one that actually played.
    playlist(check, result, offer, initial, targetMode) {
        const songs = (result.tracks || []).filter(isSong);
        if (!songs.length) return;
        if (result.preparedId != null) check.playlist = 'preloaded';
        if (initial) check.playlist = 'fresh';
        check.target = this.mode(offer, targetMode);
        check.reported = this.mode(offer, offer.currentModeId);
        check.modesAvailable = !!offer.available;
        if (result.modeHint != null) check.playlistModeHint = this.mode(offer, result.modeHint);
        const discarded = initial?.tracks?.filter(isSong).map(recordingId);
        const artists = songs.map(track => normalize(track.artistName));
        check.distinctArtists = new Set(artists.filter(Boolean)).size;
        songs.forEach((track, index) => {
            const row = { ...check, pick: index + 1, songsInPlaylist: songs.length };
            if (discarded?.length) {
                const id = recordingId(track);
                row.sameAsDiscardedFirstSong = discarded[0] && id ? discarded[0] === id : null;
                row.inDiscardedPlaylist = !id ? null : discarded.includes(id) ? true :
                    discarded.includes(null) ? null : false;
            }
            const hint = track.currentModeId ?? track.modeId;
            if (hint != null) row.trackModeHint = this.mode(offer, hint);
            // Keep the original order in memory until the station name is
            // known. Only positions, never these strings, reach the report.
            this.tracks.set(track, { row, artists });
        });
    }

    selection(choices, picked, smart) {
        const winner = choices[picked];
        const entry = this.tracks.get(winner.song);
        if (!entry) return;
        // A refill can join two fragments. Fall back to queue positions
        // when the candidates don't all belong to the same playlist.
        const entries = choices.map(choice => this.tracks.get(choice.song));
        const samePlaylist = entries.every(item => item?.artists === entry.artists);
        const considered = entries.map((item, i) => samePlaylist ? item.row.pick : i + 1);
        const positions = matches => considered.filter((_, i) => matches(choices[i]));
        const tied = positions(choice => choice.penalty === winner.penalty);
        const reasons = [];
        // The recent penalty outweighs every rating penalty. Explain the
        // criteria that narrowed the field, then how an equal score was settled.
        if (choices.some(choice => choice.recent !== winner.recent)) reasons.push('Avoid recent repeats');
        if (choices.some(choice => choice.recent === winner.recent && choice.thumb !== winner.thumb)) {
            reasons.push('Prefer unthumbed songs');
        }
        if (choices.length === 1) reasons.push('Only eligible song');
        if (tied.length > 1) reasons.push("Pandora's order");
        entry.row.selection = {
            avoidRecent: !!smart?.avoidRecent, preferUnthumbed: !!smart?.preferUnrated,
            reason: reasons.join(' → '), changedPick: picked !== 0, considered,
            ...(!samePlaylist && { positionBasis: 'remaining queue', queuePick: picked + 1 }),
            ...(smart?.avoidRecent && { recentPositions: positions(choice => choice.recent) }),
            ...(smart?.preferUnrated && {
                thumbedPositions: positions(choice => choice.thumb === 2),
                unknownRatingPositions: positions(choice => choice.thumb === 1)
            }),
            ...(tied.length > 1 && { tiedPositions: tied })
        };
    }

    heard(track, stationName, usedPreloadedAudio, pauseRevision) {
        const entry = this.tracks.get(track);
        if (!entry) return;
        this.tracks.delete(track);
        // A name match is a clue only. Stations can be renamed or have many seeds.
        const { row, artists } = entry;
        const station = normalize(stationName);
        const withoutRadio = station.replace(/ radio$/, '');
        row.stationArtistPositions = station ? artists.flatMap((artist, i) =>
            artist && (artist === station || artist === withoutRadio) ? [i + 1] : []) : null;
        if (artists.includes('')) row.artistUnknownPositions = artists.flatMap((artist, i) => artist ? [] : [i + 1]);
        row.artistMatchesStationName = station && artists[row.pick - 1] ?
            row.stationArtistPositions.includes(row.pick) : null;
        row.usedPreloadedAudio = typeof usedPreloadedAudio === 'boolean' ? usedPreloadedAudio : null;
        // Only the first heard song from a playlist can be the station switch.
        if (row.transition?.heard) delete row.transition;
        if (row.transition) {
            row.transition.heard = true;
            // An intentional pause must not look like a slow song change.
            if (pauseRevision === row.transition.pauseRevision) row.switchToPlayingMs = this.elapsed(row.transition.started);
            else row.pausedDuringSwitch = true;
        }
        this.add('heard', row);
    }

    add(event, row) {
        const at = new Date().toISOString();
        if (this.advance) {
            const { station, requested, savedReturnMode, beforeStart, target, reported, trackModeHint,
                changes, playlist, usedPreloadedAudio, switchToPlayingMs, pausedDuringSwitch, transition } = row;
            this.events.push({ at, event, station, trigger: transition?.trigger ?? 'refill',
                requested, savedReturnMode, beforeStart, target, reported, trackModeHint,
                ...(changes.length && { changes }), playlist, usedPreloadedAudio, switchToPlayingMs, pausedDuringSwitch,
                preload: transition?.attempts, fallback: row.conflict ? 'Another stream' :
                    usedPreloadedAudio ? undefined : transition?.fallback });
        } else {
            this.events.push({ at, event, ...row });
        }
        if (this.events.length > (this.advance ? MAX_TRIAL_EVENTS : MAX_EVENTS)) this.events.shift();
    }

    report() {
        const heard = this.events.filter(row => row.event === 'heard');
        const events = this.events.slice();
        if (!this.advance) return { songsHeard: heard.length, events };
        const switches = heard.filter(row => ['skip', 'natural'].includes(row.trigger));
        const warm = switches.filter(row => row.usedPreloadedAudio);
        const cold = switches.filter(row => row.usedPreloadedAudio === false);
        const attempts = events.flatMap(row => row.preload ?? []);
        return { songsHeard: heard.length, summary: {
            stationsHeard: new Set(heard.map(row => row.station)).size,
            failed: events.length - heard.length,
            modeChangesSentAhead: attempts.filter(a => a.sent).length,
            modeChangesConfirmedAhead: attempts.filter(a => a.change === 'confirmed').length,
            switches: switches.length, usedBufferedAudio: warm.length,
            preloadToReadyMs: timings(attempts.map(a => a.readyMs)),
            bufferedSwitchMs: timings(warm.map(row => row.switchToPlayingMs)),
            unbufferedSwitchMs: timings(cold.map(row => row.switchToPlayingMs)),
            naturalEndMs: timings(switches.filter(row => row.trigger === 'natural').map(row => row.switchToPlayingMs)),
            skipMs: timings(switches.filter(row => row.trigger === 'skip').map(row => row.switchToPlayingMs))
        }, events };
    }
}

function timings(values) {
    const times = values.filter(Number.isFinite).sort((a, b) => a - b);
    if (!times.length) return { count: 0 };
    const percentile = p => times[Math.ceil(p * times.length) - 1];
    const mid = Math.floor(times.length / 2);
    const median = times.length % 2 ? times[mid] : (times[mid - 1] + times[mid]) / 2;
    return { count: times.length, median, p95: percentile(0.95), max: times.at(-1) };
}

// Keep the summary readable and each transition on a single line. Pretty
// printing hundreds of nested attempts makes a full round hard to share.
function reportText(shuffleModes, sessions) {
    const format = 'Panedora diagnostics';
    if (!shuffleModes?.summary) return JSON.stringify({ format, shuffleModes, sessions }, null, 2);
    const { songsHeard, summary, events } = shuffleModes;
    return [
        `{ "format": "${format}", "shuffleModes": {`,
        `"songsHeard": ${songsHeard}, "summary": ${JSON.stringify(summary, null, 2)},`,
        '"events": [',
        events.map(row => JSON.stringify(row)).join(',\n'),
        '] },',
        `"sessions": ${JSON.stringify(sessions)} }`
    ].join('\n');
}

function normalize(value) {
    return typeof value === 'string' ? value.trim().toLowerCase().replace(/\s+/g, ' ') : '';
}

function isRunning(pid) {
    if (!Number.isSafeInteger(pid) || pid <= 0) return false;
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        return error.code === 'EPERM';
    }
}

class Diagnostics {
    constructor(directory, environment) {
        this.directory = directory;
        this.file = path.join(directory, `${Date.now()}-${randomUUID()}.json`);
        this.session = {
            pid: process.pid, ...environment, startedAt: new Date().toISOString(),
            closedAt: null, events: []
        };
        this.previousInterrupted = false;
        this.startupNoticeShown = false;
        try {
            fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
            const previous = this.files().map(file => this.read(file))
                .find(session => session && (session.closedAt || !isRunning(session.pid)));
            this.previousInterrupted = !!previous && !previous.closedAt;
            if (this.save()) {
                const olderFiles = this.files().filter(file => file !== this.file).slice(MAX_SESSIONS - 1);
                for (const file of olderFiles) {
                    const session = this.read(file);
                    if (session && (session.closedAt || !isRunning(session.pid))) fs.rmSync(file, { force: true });
                }
            }
        } catch {
            // Diagnostics must never prevent startup.
        }
    }

    files() {
        return fs.readdirSync(this.directory).filter(name => SESSION_FILE.test(name))
            .sort().reverse().map(name => path.join(this.directory, name));
    }

    read(file) {
        try {
            if (fs.statSync(file).size > MAX_FILE_BYTES) return null;
            return JSON.parse(fs.readFileSync(file, 'utf8'));
        } catch {
            return null;
        }
    }

    save() {
        // Replace the previous snapshot only after the new one has been written.
        // A process exit during a write leaves the earlier snapshot readable.
        const temporary = this.file + '.tmp';
        try {
            fs.writeFileSync(temporary, JSON.stringify(this.session), { mode: 0o600 });
            fs.renameSync(temporary, this.file);
            return true;
        } catch {
            return false;
        }
    }

    record(event, details) {
        this.session.events.push({ at: new Date().toISOString(), event, ...details });
        if (this.session.events.length > MAX_EVENTS) this.session.events.shift();
        this.save();
    }

    close() {
        this.session.closedAt = new Date().toISOString();
        this.save();
    }

    takeStartupNotice() {
        if (!this.previousInterrupted || this.startupNoticeShown) return false;
        this.startupNoticeShown = true;
        return true;
    }

    report(shuffleModes) {
        const sessions = [];
        try {
            const files = this.files();
            const recent = files.filter(file => file !== this.file).slice(0, MAX_SESSIONS - 1).reverse();
            if (files.includes(this.file)) recent.push(this.file);
            for (const file of recent) {
                const session = this.read(file);
                if (!session) continue;
                const { pid, ...report } = session;
                sessions.push(report);
            }
        } catch {
            // An in-memory trace is still available if session files are unreadable.
        }
        return sessions.length || shuffleModes ? {
            previousInterrupted: this.previousInterrupted,
            ...(shuffleModes && { shuffleSongs: shuffleModes.songsHeard }),
            text: reportText(shuffleModes, sessions)
        } : null;
    }
}

module.exports = { Diagnostics, ShuffleModeTrace };
