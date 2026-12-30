const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { Diagnostics, ShuffleModeTrace } = require('../diagnostics');
const { RecentSongs } = require('../smart-shuffle');

function directoryFor(t) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'panedora-diagnostics-'));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    return directory;
}

test('shuffle traces expire in memory, preserve unknowns and never reveal names, IDs or raw replies', t => {
    const dir = directoryFor(t);
    const log = new Diagnostics(dir, {});
    const trace = new ShuffleModeTrace(new Set(['Discovery']));
    const mix = { tuneMode: 'Discovery', smart: { preload: true } };
    const missing = { currentModeId: null, available: false, modes: [] };
    for (let i = 0; i < 63; i++) {
        const track = { artistName: 'Private artist', songTitle: 'Secret song', modeId: { toString: 'Private' },
            audioURL: 'https://private.invalid/stream', trackToken: 'Secret token' };
        const check = trace.begin(mix, 'Private ID ' + i, true);
        trace.playlist(check, { tracks: [track] }, missing, { tracks: [track] }, 0);
        trace.heard(track, 'Private Artist Radio', false);
        trace.heard(track, 'Private Artist Radio', true);
    }
    const report = log.report(trace.report());
    const { events } = JSON.parse(report.text).shuffleModes;
    assert.equal(report.shuffleSongs, 60);
    assert.equal(events[0].station, 4);
    assert.equal(events[0].artistMatchesStationName, true);
    assert.equal(events[0].reported, 'Unknown');
    assert.equal(events[0].target, 'My Station');
    assert.equal(events[0].sameAsDiscardedFirstSong, null);
    assert.equal(events[0].inDiscardedPlaylist, null);
    assert.doesNotMatch(report.text, /Private|Secret|https:/i);
    log.close();
    assert.doesNotMatch(fs.readFileSync(log.file, 'utf8'), /shuffleModes|Discovery|artistMatches/i);
    assert.equal(JSON.parse(new Diagnostics(dir, {}).report().text).shuffleModes, undefined);
});

test('a shuffle refill keeps artist positions separate from the remaining queue and preserves unknowns', () => {
    const trace = new ShuffleModeTrace(new Set());
    const recent = new RecentSongs(null, trace.selection.bind(trace));
    const smart = { avoidRecent: true, preferUnrated: true };
    const song = (artistName, rating) => ({ artistName, rating, songTitle: 'Secret song',
        audioURL: 'https://private.invalid/stream', trackToken: 'Secret token' });
    const first = [song('Other', -1)];
    const refill = [song(undefined, 0), song('Private', undefined), song('private', 0)];
    for (const tracks of [first, refill]) {
        trace.playlist(trace.begin({ smart }, 'station', false), { tracks }, { currentModeId: 0 }, null, 0);
    }
    const queue = first.concat(refill);
    recent.prioritize(queue, 0, smart);
    trace.heard(queue[0], 'Private Radio', false);
    const [row] = trace.report().events;
    assert.equal(row.pick, 1);
    assert.deepEqual(row.stationArtistPositions, [2, 3]);
    assert.deepEqual(row.artistUnknownPositions, [1]);
    assert.equal(row.artistMatchesStationName, null);
    assert.deepEqual(row.selection, {
        avoidRecent: true, preferUnthumbed: true, changedPick: true,
        reason: "Prefer unthumbed songs → Pandora's order", positionBasis: 'remaining queue', queuePick: 2,
        considered: [1, 2, 3, 4], recentPositions: [], thumbedPositions: [1],
        unknownRatingPositions: [3], tiedPositions: [2, 4]
    });
    assert.doesNotMatch(JSON.stringify(row), /Secret|private|https:/i);
});

test('preload timing trace copies two 126-station rounds, measures playback separately and excludes pauses', t => {
    const log = new Diagnostics(directoryFor(t), {});
    const trace = new ShuffleModeTrace(new Set(), true);
    let clock = 0;
    trace.now = () => clock;
    const mix = { smart: { preload: true }, modeRevision: 1 };
    for (let i = 0; i < 252; i++) {
        const stationId = 'hidden-station-' + (i % 126);
        const prep = trace.prepare({ mix, stationId, playbackGeneration: i, modeRevision: 1 });
        clock += 380;
        Object.assign(prep.attempt, { status: 'ready', readyMs: trace.elapsed(prep.started) });
        const transition = trace.transition(mix, stationId, i, i % 2 ? 'natural' : 'skip', undefined, 1);
        const check = trace.begin(mix, stationId, true, transition);
        const song = { songTitle: 'private song', audioURL: 'https://fixture.invalid', trackToken: 'private' };
        trace.playlist(check, { tracks: [song], preparedId: i }, { currentModeId: 0 }, null, 0);
        clock += i === 0 ? 50000 : i % 2 ? 60 : 100;
        trace.heard(song, 'private', true, i === 0 ? 2 : 1);
    }
    const copy = log.report(trace.report());
    const { events, summary } = JSON.parse(copy.text).shuffleModes;
    assert.equal(events.length, 252);
    assert.equal(summary.stationsHeard, 126);
    assert.equal(summary.preloadToReadyMs.median, 380);
    assert.equal(summary.naturalEndMs.median, 60);
    assert.equal(summary.skipMs.median, 100);
    assert.equal(summary.bufferedSwitchMs.max, 100);
    assert.equal(summary.bufferedSwitchMs.count, 251);
    assert.equal(events[0].pausedDuringSwitch, true);
    assert.equal(events[0].switchToPlayingMs, undefined);
    assert.doesNotMatch(copy.text, /private|fixture|hidden-station/);
    log.close();
    assert.doesNotMatch(fs.readFileSync(log.file, 'utf8'), /switchToPlayingMs|shuffleModes/);
    trace.clear();
    assert.equal(trace.report().events.length, 0);
});

test('on reopening after a force-kill, the prior session remains available for export', t => {
    const directory = directoryFor(t);
    const result = spawnSync(process.execPath, ['-e', `
        const { Diagnostics } = require(process.argv[1]);
        const diagnostics = new Diagnostics(process.argv[2], { version: 'fixture' });
        diagnostics.record('Appearance restored', { theme: 'saved', effect: 'saved' });
        diagnostics.record('Window became unresponsive');
        process.kill(process.pid, 'SIGKILL');
    `, require.resolve('../diagnostics'), directory], { timeout: 10000 });
    assert.ifError(result.error);
    assert.notEqual(result.status, 0);

    const current = new Diagnostics(directory, { version: 'fixture' });
    current.record('Appearance restored', { theme: 'missing', effect: 'missing' });
    const report = current.report();
    assert.equal(report.previousInterrupted, true);
    assert.equal(current.takeStartupNotice(), true);
    assert.equal(current.takeStartupNotice(), false, 'renderer reload does not repeat the notice');
    const { sessions } = JSON.parse(report.text);
    const previous = sessions.find(session => session.events.some(event => event.event === 'Window became unresponsive'));
    assert.equal(previous.closedAt, null);
    assert.equal(previous.events[0].theme, 'saved');
    assert.ok(sessions.some(session => session.events[0]?.theme === 'missing'));
    assert.ok(sessions.every(session => !('pid' in session)));
    current.close();
    const reopenedNormally = new Diagnostics(directory, { version: 'fixture' });
    assert.equal(reopenedNormally.report().previousInterrupted, false);
    assert.equal(reopenedNormally.takeStartupNotice(), false);
});

test('the log retains recent sessions and events and reports clean exits', t => {
    const directory = directoryFor(t);
    for (let i = 0; i < 7; i++) {
        const diagnostics = new Diagnostics(directory, { version: 'fixture' });
        diagnostics.close();
    }
    const diagnostics = new Diagnostics(directory, { version: 'fixture' });
    for (let i = 0; i < 75; i++) diagnostics.record('Window started loading');
    diagnostics.record('Window recovered');

    const report = diagnostics.report();
    assert.equal(report.previousInterrupted, false);
    const { sessions } = JSON.parse(report.text);
    assert.ok(sessions.length <= 4);
    assert.equal(fs.readdirSync(directory).length, sessions.length);
    const current = sessions.find(session => session.closedAt === null);
    assert.equal(current.events.length, 60);
    assert.equal(current.events.at(-1).event, 'Window recovered');
    assert.ok(sessions.every(session => session.startedAt));
});
