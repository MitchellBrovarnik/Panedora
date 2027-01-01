const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const tick = () => new Promise(resolve => setImmediate(resolve));
function track(rating = 0, token = 'track-1') {
    return { trackToken: token, songRating: rating, songTitle: token, audioURL: 'https://fixture.invalid/' + token };
}

function modes(currentModeId = 0) {
    return { success: true, available: true, currentModeId, modes: [
        { id: 0, name: 'My Station', available: true },
        { id: 1091989, name: 'Energy Boost', available: true },
        { id: 5, name: 'Artist Only', available: false }
    ] };
}

function setup(config = { getRememberedShuffle: () => null, rememberShuffle() {} }, timers = { setTimeout, clearTimeout }) {
    const shuffleReturnModes = new Map();
    config = { getDefaultHomeLayout: () => 'classic', getStationRecency: () => ({}), rememberStationPlayed() {}, forgetStationRecency() {},
        homeStationOrder: stations => stations.map(station => station.id),
        getClassicMiniBounds: () => null, setClassicMiniBounds() {},
        getWideMiniBounds: () => null, setWideMiniBounds() {},
        getShuffleReturnMode: id => shuffleReturnModes.get(id) ?? null,
        setShuffleReturnMode: (id, mode) => { shuffleReturnModes.set(id, mode); return true; },
        ...config };
    const handlers = new Map();
    const prompts = [];
    const messages = [];
    const calls = [];
    const started = [];
    const playlists = [];
    let activeMode = 0;
    const appEvents = new Map();
    const electron = {
        app: { isPackaged: true, getVersion: () => '1.2.8', commandLine: { appendSwitch() {} },
            on: (event, fn) => appEvents.set(event, fn), emit: (event, ...args) => appEvents.get(event)?.(...args), whenReady: () => new Promise(() => {}) },
        shell: { openExternal: async url => { calls.push(['openExternal', url]); } },
        ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
        screen: { getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }) }
    };
    const api = {
        getPlaylist: async () => playlists.shift() || { tracks: [track()] },
        playbackResumed: async force => { calls.push(['resume', force]); return { success: true }; },
        playbackPaused: async () => { calls.push(['pause']); return true; },
        trackStarted: async (...args) => { started.push(args); },
        getStationModes: async stationId => { calls.push(['getModes', stationId]); return modes(activeMode); },
        setStationMode: async (stationId, modeId) => { calls.push(['setMode', stationId, modeId]); activeMode = modeId; return modes(activeMode); },
        addFeedback: async () => { calls.push(['addFeedback']); return { success: true, feedbackId: 'new-feedback' }; },
        deleteFeedback: async id => { calls.push(['deleteFeedback', id]); return { success: true }; },
        logout() { return true; }
    };
    const window = { isDestroyed: () => false, webContents: { send: (name, data) => {
        messages.push({ name, data });
        if (name === 'UI:PLAYER_STATE' && data.streamPrompt && !prompts.some(p => p.id === data.streamPrompt.id)) {
            const id = data.streamPrompt.id;
            prompts.push({ id, choose: takeOver => handlers.get('PLAYER:RESOLVE_STREAM_CONFLICT')(
                { sender: window.webContents }, { promptId: id, takeOver }) });
        }
    } } };
    const module = { exports: {} };
    const source = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8') + `
        api = testApi;
        diagnostics = testDiagnostics;
        uiWindow = testWindow;
        currentStations = [{stationId:'station-1'}, {stationId:'station-2'}];
        module.exports = { loadStations, playStation, showStreamConflict, getCurrentState, thumbUp, thumbDown, pausePlayer, resumePlayer, loadStationModes, changeStationMode, skipTrack,
            refreshStationAudio, saveMiniBoundsNow, scheduleMiniBoundsSave, beginMiniPlayerMove, endMiniPlayerMove,
            initRelease: version => { whatsNew = prepareWhatsNew(version); return whatsNew; },
            seedUpdateChecker: checker => { updateChecker = checker; },
            getLibrary: () => library,
            seedLibrary: value => { library = value; },
            seedTray: tray => { desktopTray = tray; },
            seedDiscord: presence => { discordPresence = presence; discordPresence.setPlayerState(getCurrentState()); },
            seed: (tracks, station = {}) => { currentStations[0] = { ...currentStations[0], ...station }; currentStation = currentStations[0]; currentPlaylist = tracks; currentTrackIndex = 0; isPaused = false; tracks.forEach(rememberTrack); }
        };`;
    vm.runInNewContext(source, {
        module, testApi: api, testWindow: window, testDiagnostics: timers.diagnostics ?? null,
        require: name => {
            if (name === 'electron') return electron;
            if (name === './pandora-api') return {
                getHighResArt: art => art?.[0]?.url || null,
                getArtUrls: art => (art || []).map(image => image.url).filter(Boolean)
            };
            if (name === './smart-shuffle') return require('../smart-shuffle');
            if (name === './pandora-catalog') return require('../pandora-catalog');
            if (name === './lyrics') return require('../lyrics');
            if (name === './update-checker') return require('../update-checker');
            if (name === './keyboard-shortcuts') return require('../keyboard-shortcuts');
            if (name === './discord-presence') return require('../discord-presence');
            if (name === './song-notifications') return require('../song-notifications');
            if (name === './diagnostics') return require('../diagnostics');
            if (name === './library-sync') return require('../library-sync');
            if (name === './library-reader') return require('../library-reader');
            if (name === './discord-config.json') return require('../discord-config.json');
            if (name === './config') return config;
            if (name === './pandora-verification') return { PandoraVerification: class { cancel() {} } };
            return require(name);
        },
        __dirname: path.join(__dirname, '..'), AbortController,
        process: timers.argv ? Object.create(process, { argv: { value: timers.argv } }) : process,
        setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, Date: timers.Date ?? Date, Math: timers.Math ?? Math,
        console: { log() {}, warn() {}, error() {} }
    });
    return { ...module.exports, api, handlers, prompts, window, messages, calls, started, playlists, electron };
}

function radioReplay(s) {
    const event = { sender: s.window.webContents };
    return {
        prepare: token => s.handlers.get('PLAYER:PREPARE_REPLAY')(event, token, s.getCurrentState()),
        preparePrevious: (expected = s.getCurrentState()) =>
            s.handlers.get('PLAYER:PREPARE_REPLAY')(event, null, { ...expected, previous: true }),
        play: id => s.handlers.get('PLAYER:REPLAY')(event, id)
    };
}

for (const premium of [false, true]) {
    test(`recent station replay keeps the next song, thumbs and queue on ${premium ? 'Premium' : 'Plus'}`, async () => {
        const s = setup();
        s.api.hasPremiumAccess = () => premium;
        const replay = radioReplay(s);
        const first = { ...track(1, 'first'), rights: ['allowReplay'], pandoraId: 'TR:11' };
        s.playlists.push({ tracks: [first, track(0, 'second'), track(0, 'third'), track(0, 'fourth')] });
        await s.playStation('station-1');
        assert.equal(s.getCurrentState().stationCanPrevious, false);
        assert.equal(replay.prepare('first'), null);
        await s.skipTrack();
        assert.equal(s.getCurrentState().stationCanPrevious, true);
        const recent = s.getCurrentState().history[0];
        assert.equal(recent.replay, 'station');
        assert.equal(recent.audioURL, undefined);
        const queue = s.handlers.get('CONTENT:QUEUE');
        if (premium) await queue({ sender: s.window.webContents }, 'add', { id: 'TR:900', title: 'Manual' });
        const pending = replay.preparePrevious();
        assert.equal(pending.audioURL, first.audioURL);
        assert.equal(s.getCurrentState().trackToken, 'second');
        assert.equal(await replay.play(pending.id), true);
        assert.equal(await replay.play(pending.id), false);
        assert.equal(s.getCurrentState().trackToken, 'first');
        assert.equal(s.getCurrentState().stationCanPrevious, false, 'already at the first song');
        assert.equal(s.getCurrentState().feedback, 'thumbUp');
        assert.deepEqual(s.started.at(-1), ['station-1', 'first']);
        assert.equal(s.getCurrentState().history.at(-1).replay, undefined);
        if (premium) {
            assert.equal(s.getCurrentState().queue[0].id, 'TR:900');
            await queue({ sender: s.window.webContents }, 'clear');
        }
        await s.skipTrack();
        assert.equal(s.getCurrentState().trackToken, 'third');
    });

    for (const mode of ['pandora', 'custom']) {
        test(`Previous preserves ${mode === 'custom' ? 'Custom' : 'Pandora'} Shuffle on ${premium ? 'Premium' : 'Plus'}`, async () => {
            const s = setup({ getLocalMix: () => ({ mode, ids: ['station-1', 'station-2'] }), rememberShuffle() {} });
            s.api.hasPremiumAccess = () => premium;
            s.api.getShuffleStation = async () => ({ stationId: 'shuffle' });
            let n = 1;
            s.api.getPlaylist = async () => ({ tracks: Array.from({ length: 4 }, () =>
                ({ ...track(0, 't' + n++), rights: ['allowReplay'] })) });
            const replay = radioReplay(s);
            await s.handlers.get('CONTENT:PLAY_SHUFFLE')();
            const first = s.getCurrentState();
            assert.equal(first.stationCanPrevious, false);
            await s.skipTrack();
            const next = s.getCurrentState();
            assert.equal(next.stationCanPrevious, true);
            assert.equal(next.catalogCanPrevious, false);
            if (mode === 'custom') assert.notEqual(next.stationId, first.stationId);
            const prepared = replay.preparePrevious();
            assert.equal(await replay.play(prepared.id), true);
            const restored = s.getCurrentState();
            assert.equal(restored.trackToken, first.trackToken);
            assert.deepEqual(s.started.at(-1), [first.stationId, first.trackToken]);
            assert.equal(restored.isShuffle, true);
            assert.equal(restored.stationId, next.stationId);
            if (mode === 'custom') assert.deepEqual([...restored.shuffleMix.stationOrder], [first.stationId, next.stationId]);
            else assert.equal(restored.shuffleMix, null);
            await s.skipTrack();
            assert.equal(s.getCurrentState().isShuffle, true);
            assert.equal(s.getCurrentState().stationId, first.stationId);
            if (mode === 'pandora') assert.equal(s.getCurrentState().trackToken, 't3');
        });
    }
}

test('a delayed Previous or History replay cannot interrupt a repeated station entry', async () => {
    for (const previous of [true, false]) {
        const s = setup();
        const replay = radioReplay(s);
        s.playlists.push({ tracks: [{ ...track(0, 'first'), rights: ['allowReplay'] },
            track(0, 'same'), track(0, 'same'), track(0, 'later'), track(0, 'last')] });
        await s.playStation('station-1');
        await s.skipTrack();
        const old = s.getCurrentState();
        const candidate = previous ? replay.preparePrevious() : replay.prepare('first');
        await s.handlers.get('PLAYER:CMD')({}, { action: 'next', value: { ...old, natural: true } });
        assert.equal(await replay.play(candidate.id), false);
        assert.equal(replay.preparePrevious(old), null);
        assert.equal(s.getCurrentState().trackIndex, 2);
        assert.equal(s.getCurrentState().trackToken, 'same');
        assert.equal(await replay.play(replay.preparePrevious().id), true);
    }
});

test('station Previous walks C to B to A, then retains A as the predecessor when D starts', async () => {
    const s = setup();
    const replay = radioReplay(s);
    const tracks = ['A', 'B', 'C', 'D', 'E', 'F'].map(token => ({ ...track(0, token), rights: ['allowReplay'] }));
    s.playlists.push({ tracks });
    await s.playStation('station-1');
    await s.skipTrack();
    const stale = s.getCurrentState();
    await s.skipTrack();
    assert.equal(s.getCurrentState().trackToken, 'C');
    assert.equal(replay.preparePrevious(stale), null);
    const previous = async expected => {
        assert.equal(s.getCurrentState().stationCanPrevious, true);
        const prepared = replay.preparePrevious();
        assert.equal(prepared.audioURL, 'https://fixture.invalid/' + expected);
        assert.equal(await replay.play(prepared.id), true);
        assert.equal(s.getCurrentState().trackToken, expected);
    };
    await previous('B');
    await previous('A');
    assert.equal(s.getCurrentState().stationCanPrevious, false);
    assert.equal(replay.preparePrevious(), null);
    await s.skipTrack();
    assert.equal(s.getCurrentState().trackToken, 'D');
    await previous('A');

    // Explicitly choosing any recent song starts a new traversal from that choice.
    assert.equal(await replay.play(replay.prepare('C').id), true);
    assert.equal(s.getCurrentState().trackToken, 'C');
    await previous('A');
});

test('station Previous never jumps over an ineligible song and rechecks expiry', async () => {
    let now = Date.now();
    const s = setup(undefined, { setTimeout, clearTimeout, Date: class extends Date { static now() { return now; } } });
    const replay = radioReplay(s);
    const eligible = token => ({ ...track(0, token), rights: ['allowReplay'] });
    s.playlists.push({ tracks: [eligible('first'), track(0, 'restricted'), eligible('third'), eligible('last')] });
    await s.playStation('station-1');
    await s.skipTrack();
    await s.skipTrack();
    assert.equal(s.getCurrentState().history[0].replay, 'station');
    assert.equal(s.getCurrentState().stationCanPrevious, false);
    assert.equal(replay.preparePrevious(), null);
    await s.skipTrack();
    assert.equal(s.getCurrentState().stationCanPrevious, true);
    now += 60 * 60 * 1000 - 1;
    const pending = replay.preparePrevious();
    now++;
    assert.equal(await replay.play(pending.id), false);
    assert.equal(s.getCurrentState().stationCanPrevious, false);
    assert.equal(replay.preparePrevious(), null);
    assert.equal(replay.prepare('third'), null);
});

test('recent radio replay checks rights, the last 20 songs and the active track at commit time', async () => {
    const s = setup();
    s.api.hasPremiumAccess = () => true;
    const replay = radioReplay(s);
    const songs = Array.from({ length: 26 }, (_, i) => ({ ...track(0, 't' + i),
        pandoraId: 'TR:' + (100 + i), rights: ['allowReplay'] }));
    delete songs[2].rights;
    songs[3].rights = ['allowReplay', 'replayRequiresReward'];
    songs[4].isAd = true;
    songs[5].rights = ['showReplayButton'];
    songs[6].audioURL = 'http://fixture.invalid/song';
    s.playlists.push({ tracks: songs });
    await s.playStation('station-1');
    for (let i = 0; i < 21; i++) await s.skipTrack();
    for (const token of ['t0', 't2', 't3', 't4', 't5', 't6', 't21', 't22', 'other']) {
        assert.equal(replay.prepare(token), null, token);
    }
    assert.equal(s.getCurrentState().history.filter(row => row.replay).length, 15);
    const older = replay.prepare('t1');
    const latest = replay.prepare('t20');
    assert.equal(await replay.play(older.id), false);
    await s.skipTrack();
    assert.equal(await replay.play(latest.id), false);
    assert.equal(replay.prepare('t1'), null);
    assert.equal(s.getCurrentState().trackToken, 't22');
    const paused = replay.prepare('t20');
    await s.pausePlayer();
    assert.equal(await replay.play(paused.id), false);
    assert.equal(s.getCurrentState().isPlaying, false);
    assert.equal(await replay.play(replay.prepare('t20').id), true);
    assert.equal(s.getCurrentState().isPlaying, true);
});

test('an album keeps Previous while individual Premium songs use Replay', async () => {
    const s = catalogPlayer();
    await s.select('album:AL:1');
    assert.equal(s.getCurrentState().albumPlayback, true);
    assert.equal(s.getCurrentState().catalogCanPrevious, false);
    await s.command('next', s.position(12));
    assert.equal(s.getCurrentState().catalogCanPrevious, true);
    assert.equal(s.getCurrentState().stationCanPrevious, false);
    assert.equal(s.getCurrentState().history[0].replay, 'catalog');
    await s.select('catalog-track:TR:22');
    assert.equal(s.getCurrentState().albumPlayback, false);
    assert.equal(s.getCurrentState().stationCanPrevious, false);
    assert.equal(s.getCurrentState().canRestart, true);
    await s.playStation('station-1');
    assert.equal(s.getCurrentState().history.at(-2).replay, 'catalog');
    assert.equal(s.getCurrentState().stationCanPrevious, false);
});

test('player state supplies only the next two queued covers before their songs start', async () => {
    const s = setup();
    s.seed(['a', 'b', 'c', 'd'].map(token => ({ ...track(0, token),
        albumArt: [{ size: 500, url: 'https://fixture.invalid/' + token + '.jpg' }] })));
    const urls = () => JSON.parse(JSON.stringify(s.getCurrentState().upcomingArtwork));
    assert.deepEqual(urls(), [['https://fixture.invalid/b.jpg'], ['https://fixture.invalid/c.jpg']]);
    assert.equal(s.getCurrentState().trackToken, 'a');
    await s.skipTrack();
    assert.deepEqual(urls(), [['https://fixture.invalid/c.jpg'], ['https://fixture.invalid/d.jpg']]);
    assert.equal(s.getCurrentState().trackToken, 'b');
});

test('history retains every supplied artwork size after playback advances', async () => {
    const s = setup();
    const urls = ['https://fixture.invalid/large.jpg', 'https://fixture.invalid/small.jpg'];
    s.playlists.push({ tracks: [{ ...track(0, 'first'), albumArt: urls.map(url => ({ url })) }, track(0, 'next')] });
    await s.playStation('station-1');
    await s.skipTrack();
    const previous = s.getCurrentState().history.find(item => item.trackToken === 'first');
    assert.equal(previous.coverArt, urls[0]);
    assert.deepEqual(Array.from(previous.coverArtSources || []), urls);
});

test('a background refill publishes upcoming cover sizes before the current song ends', async () => {
    const s = setup();
    s.seed([track(0, 'first'), track(0, 'last-queued')]);
    let finish;
    s.api.getPlaylist = () => new Promise(resolve => { finish = resolve; });
    await s.skipTrack();
    s.messages.length = 0;
    finish({ tracks: [{ ...track(0, 'refilled'), albumArt: [
        { size: 1080, url: 'https://fixture.invalid/large.jpg' },
        { size: 500, url: 'https://fixture.invalid/small.jpg' }
    ] }] });
    await tick();
    const update = s.messages.find(message => message.name === 'UI:PLAYER_STATE');
    assert.ok(update, 'Completing a refill must notify the renderer without waiting for a skip/play event');
    assert.equal(update.data.trackToken, 'last-queued');
    assert.deepEqual(JSON.parse(JSON.stringify(update.data.upcomingArtwork)), [[
        'https://fixture.invalid/large.jpg', 'https://fixture.invalid/small.jpg'
    ]]);
    assert.equal(s.started.some(([, token]) => token === 'refilled'), false);
});

test('startup shows the login form quietly unless an attempted login actually failed', async () => {
    for (const credentials of [null, { email: 'test@example.invalid', password: 'test' }]) {
        const s = setup({ getCredentials: () => credentials });
        let attempts = 0;
        s.api.login = async () => {
            attempts++;
            return { success: false, error: 'Sign-in rejected' };
        };
        const response = await s.handlers.get('APP:INIT')();
        assert.equal(response.status, 'needsLogin');
        assert.equal(attempts, credentials ? 1 : 0);
        assert.equal(s.messages.find(m => m.name === 'UI:LOGIN_STATUS').data.isLoggedIn, false);
        assert.deepEqual(s.messages.filter(m => m.name === 'UI:ERROR').map(m => m.data.message),
            credentials ? ['Sign-in rejected'] : []);
    }
});

test('sign-out survives a failed pause report and exposes a failed profile save until retry', async () => {
    let reads = 0;
    const s = setup({ getCredentials: () => { reads++; return null; } });
    s.seed([track()]);
    let attempts = 0;
    s.api.playbackPaused = async () => { throw new Error('offline'); };
    s.api.logout = () => ++attempts > 1;
    const logout = s.handlers.get('AUTH:LOGOUT');
    const status = () => s.messages.findLast(m => m.name === 'UI:LOGIN_STATUS').data;
    assert.equal((await logout()).success, false);
    assert.equal(attempts, 1);
    assert.equal(s.getCurrentState().trackToken, null);
    assert.equal(status().isLoggedIn, false);
    assert.equal(status().signOutUnsaved, true);
    await s.handlers.get('APP:INIT')();
    assert.equal(reads, 0, 'do not attempt to restore a login after failed sign-out');
    assert.equal(status().signOutUnsaved, true, 'the warning survives reloading the window');
    assert.equal((await logout()).success, true);
    assert.ok(!status().signOutUnsaved);
});

test('quit retries an unfinished sign-out but leaves a later successful login alone', async () => {
    let retries = 0;
    const s = setup({ clearAll() { retries++; } });
    const pause = Promise.withResolvers();
    s.seed([track()]);
    s.api.playbackPaused = () => pause.promise;
    s.api.logout = () => false;
    const logout = s.handlers.get('AUTH:LOGOUT');
    const pending = logout();
    assert.equal(logout(), pending);
    s.electron.app.emit('before-quit');
    assert.equal(retries, 1);
    pause.resolve(true);
    await pending;
    s.electron.app.emit('before-quit');
    assert.equal(retries, 2);
    s.api.login = async () => ({ success: true });
    s.api.getStations = async () => null;
    await s.handlers.get('AUTH:LOGIN')({}, { username: 'other@example.invalid', password: 'fixture' });
    s.electron.app.emit('before-quit');
    assert.equal(retries, 2);
});

test('retry and quit save the new account after a failed sign-out followed by a manual sign-in', async t => {
    const { loadModule } = require('./test-helpers');
    const directory = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'panedora-switch-'));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    let locked = false;
    function start() {
        const config = loadModule(path.join(__dirname, '../config.js'), {
            electron: { app: { getPath: () => directory }, safeStorage: { isAsyncEncryptionAvailable: async () => false } },
            fs: { ...fs, writeFileSync(...args) {
                if (locked) throw Object.assign(new Error('read-only'), { code: 'EROFS' });
                fs.writeFileSync(...args);
            } }
        });
        const API = loadModule(path.join(__dirname, '../pandora-api.js'), { './config': config });
        const api = new API();
        const s = setup(config);
        const attempts = [];
        api.request = async (endpoint, data) => {
            assert.equal(endpoint, '/v1/auth/login');
            attempts.push(data.username);
            return { authToken: 'fixture', config: { branding: 'PandoraPlus' } };
        };
        s.api.login = api.login.bind(api);
        s.api.logout = api.logout.bind(api);
        s.api.getStations = async () => null;
        const invoke = (name, data) => s.handlers.get(name)({ sender: s.window.webContents }, data);
        return { attempts, invoke, login: username => invoke('AUTH:LOGIN', { username, password: 'fixture' }),
            status: () => s.messages.findLast(m => m.name === 'UI:LOGIN_STATUS').data,
            quit: () => s.electron.app.emit('before-quit') };
    }
    for (const retry of [false, true]) {
        const s = start();
        assert.equal((await s.login('first@example.invalid')).success, true);
        locked = true;
        assert.equal((await s.invoke('AUTH:LOGOUT')).success, false);
        assert.equal(s.status().signOutUnsaved, true);
        assert.equal((await s.login('second@example.invalid')).success, true);
        assert.equal(s.status().profileUnsaved, true);
        assert.equal(s.invoke('AUTH:RETRY_SAVE'), false);
        locked = false;
        if (retry) assert.equal(s.invoke('AUTH:RETRY_SAVE'), true);
        s.quit();
        const reopened = start();
        assert.equal((await reopened.invoke('APP:INIT')).status, 'authenticated');
        assert.deepEqual(reopened.attempts, ['second@example.invalid']);
        assert.ok(!reopened.status().profileUnsaved);
    }
});

test('a stalled pause cannot block sign-out or allow a simultaneous startup to restore the old account', async () => {
    let timeout, saved = true;
    const s = setup({ getCredentials: () => saved ? { email: 'old@example.invalid', password: 'fixture' } : null },
        { setTimeout(fn) { timeout = fn; }, clearTimeout() {} });
    s.seed([track()]);
    s.api.playbackPaused = () => new Promise(() => {});
    s.api.logout = () => { saved = false; return true; };
    let signIns = 0;
    s.api.login = () => { signIns++; return { success: false }; };
    const logout = s.handlers.get('AUTH:LOGOUT')();
    const startup = s.handlers.get('APP:INIT')();
    assert.equal(typeof timeout, 'function');
    timeout();
    assert.equal((await logout).success, true);
    await startup;
    assert.equal(signIns, 0);
    assert.equal(saved, false);
});

test('station and player commands during a slow sign-out never start under the next account', async () => {
    const s = catalogPlayer({ getLocalMix: () => ({ mode: 'pandora', lastShuffle: 'pandora' }),
        getRememberedShuffle: () => null, rememberShuffle() {} });
    const invoke = (name, ...args) => s.handlers.get(name)({ sender: s.window.webContents }, ...args);
    const pause = Promise.withResolvers(), late = Promise.withResolvers();
    const requests = [];
    let pauses = 0;
    s.seed([track(0, 'first'), track(0, 'second')]);
    s.api.playbackPaused = () => ++pauses === 1 ? pause.promise : late.promise;
    s.api.getPlaylist = async id => { requests.push(id); return { tracks: [track()] }; };
    s.api.createStation = async () => { requests.push('create'); return null; };
    s.api.getShuffleStation = async () => { requests.push('shuffle'); return null; };
    s.api.catalog.selection = async () => { requests.push('catalog'); return { ids: ['TR:21'] }; };
    s.api.login = async () => ({ success: true });
    s.api.getStations = async () => [{ stationId: 'new' }];
    const logout = invoke('AUTH:LOGOUT');
    assert.equal(s.getCurrentState().trackToken, null, 'the player detaches before the pause report resolves');
    const choices = [
        s.select('station:station-2'), s.select('artist:AR:1'), s.select('catalog-track:TR:21'),
        invoke('CONTENT:PLAY_SHUFFLE'), invoke('CONTENT:PLAY_LAST_SHUFFLE'),
        s.command('next'), s.command('play'), invoke('PLAYER:GET_MORE_TRACKS')
    ];
    pause.resolve(true);
    await logout;
    assert.equal(s.getCurrentState().stationLoading, false);
    assert.equal((await s.select('station:station-2')).success, false, 'a click queued just before the login screen');
    assert.equal((await invoke('CONTENT:PLAY_SHUFFLE')).success, false);
    await invoke('AUTH:LOGIN', { username: 'new@example.invalid', password: 'fixture' });
    late.resolve(true);
    await Promise.all(choices);
    assert.equal(pauses, 1);
    assert.deepEqual(requests, []);
    assert.equal(s.getCurrentState().stationId, null);
    assert.equal(s.getCurrentState().isPlaying, false);
    assert.equal(s.messages.some(m => m.name === 'UI:ERROR'), false);
    await s.select('station:new');
    assert.deepEqual(requests, ['new']);
    assert.equal(s.getCurrentState().isPlaying, true);
});

test('sign-out keeps only the final catalog pause valid while the player is detached', async () => {
    const s = catalogPlayer();
    await s.select('album:AL:1');
    const gate = Promise.withResolvers();
    let current;
    s.api.catalog.event = (selection, track, action, elapsed, isCurrent) => {
        s.calls.push([action, track.catalogId]);
        current = isCurrent;
        return gate.promise;
    };
    const logout = s.handlers.get('AUTH:LOGOUT')();
    await tick();
    assert.equal(s.getCurrentState().trackToken, null);
    assert.deepEqual(s.calls, [['pause', 'TR:21']]);
    assert.equal(current(), true);
    gate.resolve();
    await logout;
    assert.equal(current(), false);
});

test('a late startup keychain read cannot sign back in or reset a newer login', async () => {
    for (const action of ['logout', 'manual login']) {
        const keychain = Promise.withResolvers();
        const s = setup({ getCredentials: () => keychain.promise });
        const attempts = [];
        s.api.loginGeneration = 0;
        s.api.login = async email => {
            attempts.push(email);
            s.api.loginGeneration++;
            return { success: false };
        };
        const startup = s.handlers.get('APP:INIT')();
        if (action === 'logout') await s.handlers.get('AUTH:LOGOUT')();
        else await s.handlers.get('AUTH:LOGIN')({}, { username: 'new@example.invalid', password: 'fixture' });
        s.messages.length = 0;
        keychain.resolve({ email: 'old@example.invalid', password: 'fixture' });
        assert.equal((await startup).status, 'cancelled');
        assert.deepEqual(attempts, action === 'logout' ? [] : ['new@example.invalid']);
        assert.deepEqual(s.messages, []);
    }
});

test('2.1 starts without What’s new and leaves the previous announcement marker alone', async () => {
    for (const hasProfile of [true, false]) {
        const s = setup({
            hasProfile: () => hasProfile,
            getWhatsNewVersion: () => hasProfile ? '2.0.0' : undefined,
            setWhatsNewVersion: () => assert.fail('An unannounced release must not write a marker')
        });
        const event = { sender: s.window.webContents };
        for (const version of ['2.1.0', '2.1.1', '2.1.10']) {
            s.electron.app.getVersion = () => version;
            assert.equal(s.initRelease(), null, version);
            s.handlers.get('APP:WHATS_NEW_SHOWN')(event);
            assert.equal(await s.handlers.get('APP:RELEASE_NOTES')(event), false);
        }
        assert.deepEqual(s.calls, []);
    }
});

test('upgrading straight to 3.0.1 shows the configured 3.0 highlights until acknowledged', async () => {
    let marker = '2.0.0';
    const s = setup({
        hasProfile: () => true,
        getWhatsNewVersion: () => marker,
        setWhatsNewVersion: version => { marker = version; }
    });
    s.electron.app.getVersion = () => '3.0.1';
    const shown = s.handlers.get('APP:WHATS_NEW_SHOWN');
    const event = { sender: s.window.webContents };
    const highlights = s.initRelease('3.0.0');
    assert.equal(highlights.version, '3.0.0');
    assert.equal(highlights.pending, true);
    shown({ sender: {} });
    shown({ ...event, senderFrame: {} });
    assert.equal(marker, '2.0.0');
    assert.equal(s.initRelease('3.0.0').pending, true, 'An unseen update is still pending on restart');
    shown(event);
    assert.equal(marker, '3.0.0');
    assert.equal(s.initRelease('3.0.0').pending, false);

    const notes = s.handlers.get('APP:RELEASE_NOTES');
    assert.equal(await notes({ sender: {} }), false);
    assert.equal(await notes(event, 'https://example.invalid'), true);
    assert.deepEqual(s.calls, [['openExternal', 'https://github.com/MitchellBrovarnik/Panedora/releases/tag/v3.0.0']]);
});

test('an enabled announcement follows an unacknowledged upgrade across patches without repeating after dismissal', () => {
    let marker;
    const s = setup({
        hasProfile: () => true,
        getWhatsNewVersion: () => marker,
        setWhatsNewVersion: version => { marker = version; }
    });
    s.electron.app.getVersion = () => '3.0.0';
    assert.equal(s.initRelease('3.0.0').pending, true);
    s.electron.app.getVersion = () => '3.0.1';
    assert.equal(s.initRelease('3.0.0').pending, true);
    s.handlers.get('APP:WHATS_NEW_SHOWN')({ sender: s.window.webContents });
    assert.equal(s.initRelease('3.0.0').pending, false, 'already acknowledged on 3.0.1');
    s.electron.app.getVersion = () => '3.0.10';
    assert.equal(s.initRelease('3.0.0').pending, false);
    assert.equal(marker, '3.0.0');
});

test('What’s new skips fresh installs and packaged versions outside an enabled release series', () => {
    const s = setup({
        hasProfile: () => true,
        getWhatsNewVersion: () => undefined,
        setWhatsNewVersion: () => assert.fail('Other releases must not record What’s new')
    });
    for (const version of ['1.2.9', '2.0.4', '3.0.0-beta.1', '3.0.1-dev', '2.1.0', '3.1.0', '3.10.0', 'malformed']) {
        s.electron.app.getVersion = () => version;
        assert.equal(s.initRelease('3.0.0'), null, `No highlights in ${version}`);
        s.handlers.get('APP:WHATS_NEW_SHOWN')({ sender: s.window.webContents });
    }

    const saved = [];
    const fresh = setup({ hasProfile: () => false, setWhatsNewVersion: version => saved.push(version) });
    fresh.electron.app.getVersion = () => '3.0.1';
    assert.equal(fresh.initRelease('3.0.0').pending, false);
    assert.deepEqual(saved, ['3.0.0']);
});

test('source previews never write an installed version', () => {
    const s = setup({ setWhatsNewVersion: () => assert.fail('Source runs must not record What’s new') });
    s.electron.app.isPackaged = false;
    assert.equal(s.initRelease().pending, false);
    s.handlers.get('APP:WHATS_NEW_SHOWN')({ sender: s.window.webContents });
    const preview = setup({ setWhatsNewVersion: () => assert.fail('Preview must not record What’s new') },
        { argv: ['panedora', '--preview-whats-new'], setTimeout, clearTimeout });
    preview.electron.app.isPackaged = false;
    assert.equal(preview.initRelease().pending, true);
    preview.handlers.get('APP:WHATS_NEW_SHOWN')({ sender: preview.window.webContents });
});

test('update checks and choices require the app renderer and a verified notice', async () => {
    const s = setup();
    const checker = {
        notice: { version: '1.2.0', currentVersion: '1.1.3' },
        check: async () => checker.notice,
        dismiss: version => { assert.equal(version, checker.notice.version); checker.notice = null; return true; }
    };
    s.seedUpdateChecker(checker);
    const trusted = { sender: s.window.webContents };
    const check = s.handlers.get('APP:CHECK_UPDATES');
    assert.equal(await check({ sender: {} }), null);
    s.electron.app.isPackaged = false;
    assert.equal(await check(trusted), null, 'Development launches must not check for updates');
    s.electron.app.isPackaged = true;
    assert.equal((await check(trusted)).version, '1.2.0');
    const answer = s.handlers.get('APP:UPDATE_RESPONSE');
    for (const [event, payload] of [
        [{ sender: {} }, { version: '1.2.0', action: 'download' }],
        [trusted, { version: '9.0.0', action: 'download' }],
        [trusted, { version: '1.2.0', action: 'https://untrusted.invalid' }]
    ]) assert.equal((await answer(event, payload)).success, false);
    assert.deepEqual(s.calls, []);
    assert.equal((await answer(trusted, { version: '1.2.0', action: 'download', url: 'https://untrusted.invalid' })).success, true);
    assert.deepEqual(s.calls, [['openExternal', 'https://github.com/MitchellBrovarnik/Panedora/releases/latest']]);
    assert.equal((await answer(trusted, { version: '1.2.0', action: 'download' })).success, false);
});

test('Discord IPC is limited to the app main frame and logout clears before network work', async () => {
    const saved = [];
    const s = setup({ setDiscordEnabled: value => saved.push(value) });
    s.seed([track()]);
    const updates = [];
    const reports = [];
    const presence = {
        configured: true,
        getStatus: () => ({ enabled: false, configured: true, status: 'disabled' }),
        setPlayerState: state => updates.push(state),
        setEnabled: enabled => ({ enabled }),
        reportPlayback: value => { reports.push(value); return true; }
    };
    s.seedDiscord(presence);
    const event = { sender: s.window.webContents };
    const set = s.handlers.get('DISCORD:SET_ENABLED');
    const report = s.handlers.get('DISCORD:PLAYBACK');
    assert.equal(set({ sender: {} }, true), null);
    assert.equal(set({ ...event, senderFrame: {} }, true), null);
    assert.equal(set(event, 'true'), null);
    assert.equal(report({ sender: {} }, {}), false);
    assert.equal(report({ ...event, senderFrame: {} }, {}), false);
    assert.deepEqual(saved, []); assert.deepEqual(reports, []);
    presence.configured = false;
    set(event, true); assert.deepEqual(saved, []);
    presence.configured = true;
    assert.equal(set(event, true).enabled, true);
    assert.deepEqual(saved, [true]);
    let finish;
    s.api.playbackPaused = () => new Promise(resolve => { finish = resolve; });
    const logout = s.handlers.get('AUTH:LOGOUT')();
    assert.equal(updates.at(-1), null, 'Clear even if Pandora pause stalls');
    finish(); await logout;
});

test('update download failures allow retry and duplicate clicks cannot open multiple browser tabs', async () => {
    const s = setup();
    const checker = { notice: { version: '1.2.0' }, dismiss: () => { checker.notice = null; return true; } };
    s.seedUpdateChecker(checker);
    const answer = s.handlers.get('APP:UPDATE_RESPONSE');
    const event = { sender: s.window.webContents };
    const choice = { version: '1.2.0', action: 'download' };
    s.electron.shell.openExternal = async () => { throw new Error('No browser'); };
    assert.match((await answer(event, choice)).error, /Could not open/);
    assert.ok(checker.notice);
    let finish;
    let opened = 0;
    s.electron.shell.openExternal = () => { opened++; return new Promise(resolve => { finish = resolve; }); };
    const pending = answer(event, choice);
    assert.equal((await answer(event, choice)).success, false);
    assert.equal(opened, 1);
    finish();
    assert.equal((await pending).success, true);
    assert.equal(checker.notice, null);
});

test('Later saves the update choice without opening a browser or changing playback', async () => {
    const s = setup();
    const checker = { notice: { version: '1.2.0' }, dismiss: () => { checker.notice = null; return true; } };
    s.seedUpdateChecker(checker);
    s.seed([track()]);
    const before = s.getCurrentState();
    const result = await s.handlers.get('APP:UPDATE_RESPONSE')({ sender: s.window.webContents }, { version: '1.2.0', action: 'later' });
    assert.equal(result.success, true);
    assert.deepEqual(s.calls, []);
    assert.deepEqual(s.getCurrentState(), before);
});

test('Shuffle survives a new app session and collection refreshes when Pandora omits it', async () => {
    let remembered = null;
    const config = { getRememberedShuffle: () => remembered && { ...remembered }, rememberShuffle: station => { remembered = { ...station }; } };
    const first = setup(config);
    first.api.getShuffleStation = async () => ({ stationId: 'shuffle-1', name: 'My Mix', lastPlayed: '2020-01-01T00:00:00.000Z' });
    await first.handlers.get('CONTENT:PLAY_SHUFFLE')();
    assert.equal(remembered.isShuffle, true);
    assert.ok(new Date(remembered.lastPlayed) > new Date('2020-01-01'));

    const restarted = setup(config);
    restarted.api.getStations = async () => [{ stationId: 'station-1', name: 'First Radio' }];
    for (let i = 0; i < 2; i++) {
        await restarted.loadStations();
        const collection = restarted.messages.filter(message => message.name === 'UI:COLLECTION_DATA').at(-1).data;
        assert.deepEqual(Array.from(collection, station => station.id), ['station-1', 'shuffle-1']);
        assert.equal(collection[1].isShuffle, true);
        assert.equal(collection[1].lastUpdated, remembered.lastPlayed);
    }
    assert.equal(restarted.getCurrentState().isPlaying, false, 'Restoring Home must not start playback');
    assert.equal(restarted.started.length, 0);
});

test('station collection dates stay independent of server and local playback recency', async () => {
    const played = '2026-10-01T00:00:00Z';
    const created = '2023-02-01T12:30:00.000-07:00';
    const s = setup({ getRememberedShuffle: () => null, getStationRecency: () => ({ first: played }) });
    s.api.getStations = async () => [
        { stationId: 'first', dateCreated: created },
        { stationId: 'second', addedTime: '1720000000', dateCreated: created, lastPlayed: played },
        { stationId: 'third', dateCreated: { time: 1700000000000 }, lastUpdated: played },
        { stationId: 'fourth', dateCreated: 'unknown', lastPlayed: played },
        { stationId: 'fifth', lastUpdated: played }
    ];
    await s.loadStations();
    const rows = s.messages.findLast(m => m.name === 'UI:COLLECTION_DATA').data;
    assert.deepEqual(Array.from(rows, row => row.addedTime),
        [Date.parse(created), 1720000000000, 1700000000000, undefined, undefined]);
    assert.ok(rows.every(row => row.lastUpdated === played));
});

test('selecting a station persists recency before network work and restores it over stale server dates', async () => {
    const recent = {};
    const config = { getRememberedShuffle: () => null, rememberShuffle() {},
        getStationRecency: () => ({ ...recent }),
        rememberStationPlayed: (id, date) => { recent[id] = date; } };
    const stations = () => [
        { stationId: 'station-1', name: 'First', lastPlayed: '2025-01-02T00:00:00Z' },
        { stationId: 'station-2', name: 'Second', lastPlayed: '2025-01-01T00:00:00Z' }
    ];
    const first = setup(config);
    first.api.getStations = async () => stations();
    await first.loadStations();
    let finish;
    first.api.getPlaylist = () => new Promise(resolve => { finish = resolve; });
    const playing = first.handlers.get('NAV:PLAY_URI')({}, 'station:station-2');
    assert.ok(recent['station-2'], 'Save as soon as the selection reaches main');
    const currentCollection = first.messages.filter(m => m.name === 'UI:COLLECTION_DATA').at(-1).data;
    assert.equal(currentCollection.find(s => s.id === 'station-2').lastUpdated, recent['station-2']);
    finish({ tracks: [track()] });
    await playing;

    const restarted = setup(config);
    restarted.api.getStations = async () => stations();
    for (let i = 0; i < 3; i++) {
        await restarted.loadStations();
        const collection = restarted.messages.filter(m => m.name === 'UI:COLLECTION_DATA').at(-1).data;
        assert.equal(collection.find(s => s.id === 'station-2').lastUpdated, recent['station-2']);
    }
    const newer = new Date(Date.parse(recent['station-2']) + 60000).toISOString();
    restarted.api.getStations = async () => [{ ...stations()[1], lastPlayed: newer }];
    await restarted.loadStations();
    const collection = restarted.messages.filter(m => m.name === 'UI:COLLECTION_DATA').at(-1).data;
    assert.equal(collection[0].lastUpdated, newer, 'Newer dates from another device still win');
    restarted.api.getStations = async () => [stations()[0]];
    await restarted.loadStations();
    assert.equal(restarted.messages.filter(m => m.name === 'UI:COLLECTION_DATA').at(-1).data.length, 1, 'Dates do not resurrect absent/deleted stations');
});

test('restored Shuffle cards resolve a fresh station and do not duplicate a server QuickMix entry', async () => {
    let remembered = { stationId: 'old-shuffle', isShuffle: true, lastPlayed: '2025-01-01T00:00:00.000Z' };
    const config = { getRememberedShuffle: () => ({ ...remembered }), rememberShuffle: station => { remembered = { ...station }; } };
    const s = setup(config);
    s.api.getStations = async () => [{ stationId: 'station-1' }, { stationId: 'server-shuffle', stationType: 'QUICKMIX', lastPlayed: '2020-01-01T00:00:00.000Z' }];
    await s.loadStations();
    assert.equal(remembered.stationId, 'server-shuffle');
    assert.equal(remembered.lastPlayed, '2025-01-01T00:00:00.000Z');
    const collection = () => s.messages.filter(message => message.name === 'UI:COLLECTION_DATA').at(-1).data;
    assert.equal(collection().filter(station => station.isShuffle).length, 1);
    let shuffleRequests = 0;
    const playlistRequests = [];
    s.api.getShuffleStation = async () => { shuffleRequests++; return { stationId: 'fresh-shuffle', name: 'Fresh Mix' }; };
    s.api.getPlaylist = async id => { playlistRequests.push(id); return { tracks: [track()] }; };
    await s.handlers.get('NAV:PLAY_URI')({}, { uri: 'station:server-shuffle' });
    assert.equal(shuffleRequests, 1);
    assert.deepEqual(playlistRequests, ['fresh-shuffle']);
    assert.equal(s.getCurrentState().isShuffle, true);
    assert.equal(remembered.stationId, 'fresh-shuffle');
    assert.deepEqual(Array.from(collection().filter(station => station.isShuffle), station => station.id), ['fresh-shuffle']);
    s.api.getShuffleStation = async () => null;
    assert.ok((await s.handlers.get('CONTENT:PLAY_SHUFFLE')()).error);
    assert.equal(remembered.stationId, 'fresh-shuffle', 'A failed request preserves the remembered entry');
});

test('a delayed Shuffle response cannot restore its card or start playback after logout', async () => {
    let remembered = null;
    const s = setup({ getRememberedShuffle: () => remembered, rememberShuffle: station => { remembered = station; } });
    let finish;
    s.api.getShuffleStation = () => new Promise(resolve => { finish = resolve; });
    const pending = s.handlers.get('CONTENT:PLAY_SHUFFLE')();
    await s.handlers.get('AUTH:LOGOUT')();
    assert.equal(s.messages.findLast(m => m.name === 'UI:LOADING').data.isLoading, false);
    finish({ stationId: 'old-account-shuffle' });
    await pending;
    assert.equal(remembered, null);
    assert.equal(s.getCurrentState().stationId, null);
    assert.equal(s.started.length, 0);
});

test('Pause at a natural mix ending cancels delayed radio creation, station refresh and Shuffle', async () => {
    for (const choice of ['artist:AR:1', 'song-radio:TR:1', 'station:SF:1', 'shuffle', 'last']) {
        for (const stage of choice === 'shuffle' || choice === 'last' ? ['lookup'] : ['lookup', 'refresh']) {
            const saved = { mode: 'custom', ids: ['station-1', 'station-2'], smart: { preload: true }, lastShuffle: 'pandora' };
            const s = catalogPlayer({ getLocalMix: () => saved, getRememberedShuffle: () => null, rememberShuffle() {} });
            const invoke = (name, ...args) => s.handlers.get(name)({ sender: s.window.webContents }, ...args);
            await invoke('CONTENT:PLAY_SHUFFLE');
            const before = s.position(180);
            const next = await invoke('PLAYER:PREPARE_MIX', { ...before, remaining: 100 });
            invoke('PLAYER:MIX_BUFFER', next.id, true);
            const gate = Promise.withResolvers();
            const station = { stationId: 'late' };
            s.api.createStation = s.api.getShuffleStation = async () => stage === 'lookup' ? gate.promise : station;
            s.api.getStations = async () => stage === 'refresh' ? gate.promise : [station];
            saved.mode = 'pandora';
            const selection = choice === 'shuffle' ? invoke('CONTENT:PLAY_SHUFFLE') :
                choice === 'last' ? invoke('CONTENT:PLAY_LAST_SHUFFLE') : s.select(choice);
            await tick();
            // Exercise the reverse order too, when the OS pause beats 'ended' to the main process.
            const pauseFirst = stage === 'refresh' || choice === 'last';
            if (pauseFirst) await s.command('pause');
            const ending = s.command('next', { ...before, natural: true });
            if (!pauseFirst) await s.command('pause');
            gate.resolve(stage === 'refresh' ? [station] : station);
            await Promise.all([selection, ending]);
            assert.equal(s.getCurrentState().isPlaying, false, choice + ' ' + stage);
            assert.equal(s.getCurrentState().trackToken, before.trackToken);
            assert.equal(s.getCurrentState().playbackGeneration, before.playbackGeneration);
            assert.equal(s.started.length, 1);
            assert.equal(s.messages.findLast(m => m.name === 'UI:LOADING').data.isLoading, false);
            assert.equal(s.messages.some(m => m.name === 'UI:ERROR'), false);
        }
    }
});

test('Pause just before the end event holds the finished song until Play advances once', async () => {
    for (const source of ['mix', 'fast mix', 'queue', 'fast queue', 'album']) {
        const s = catalogPlayer({
            getLocalMix: () => ({ mode: 'custom', ids: ['station-1', 'station-2'], smart: { preload: true } })
        });
        if (source === 'album') await s.select('album:AL:1');
        else await s.handlers.get('CONTENT:PLAY_SHUFFLE')();
        if (source.endsWith('queue')) editQueue(s, 'add', 'TR:33');
        const before = s.getCurrentState();
        const ending = { ...s.position(180), trackIndex: before.trackIndex, natural: true };
        await s.command('pause', s.position(180));
        await s.command('next', { ...ending, playbackGeneration: before.playbackGeneration - 1 });
        assert.equal(s.getCurrentState().trackEnded, false, 'ignore the late event from a previous source');
        const approval = Promise.withResolvers();
        s.api.playbackResumed = () => approval.promise;
        const earlyPlay = source.startsWith('fast') && s.command('play');
        await s.command('next', ending);
        await s.command('next', ending);
        assert.equal(s.getCurrentState().isPlaying, false);
        assert.equal(s.getCurrentState().trackEnded, true);
        assert.equal(s.getCurrentState().trackToken, before.trackToken);
        approval.resolve({ success: true });
        await (earlyPlay || s.command('play'));
        const after = s.getCurrentState();
        assert.equal(after.isPlaying, true, source);
        if (source.endsWith('queue')) assert.equal(after.trackToken, 'TR:33');
        else if (source === 'album') {
            assert.equal(after.trackToken, 'TR:22');
            assert.deepEqual(s.calls.filter(([event]) => event === 'ended'), [['ended', 'TR:21', 180]]);
        } else {
            assert.notEqual(after.stationId, before.stationId);
            assert.equal(s.started.length, 2);
        }
    }
});

test('a cancelled station lookup cannot hold up the next natural ending after Pause and Play', async () => {
    const s = catalogPlayer();
    s.seed([track(0, 'one'), track(0, 'two')]);
    const lookup = Promise.withResolvers();
    s.api.createStation = () => lookup.promise;
    const choice = s.select('song-radio:TR:1');
    await s.command('pause');
    assert.equal(s.messages.findLast(m => m.name === 'UI:LOADING').data.isLoading, false);
    await s.command('play');
    const end = s.command('next', { ...s.position(180), natural: true });
    await tick();
    assert.equal(s.getCurrentState().trackToken, 'two', 'advance before the cancelled response arrives');
    lookup.resolve({ stationId: 'old-lookup' });
    await Promise.all([choice, end]);
    assert.equal(s.getCurrentState().stationId, 'station-1');
    assert.deepEqual(s.started, [['station-1', 'two']]);
});

test('Shuffle cannot be removed through the station removal command', async () => {
    const s = setup();
    s.seed([track()], { isShuffle: true });
    s.api.removeStation = async id => { s.calls.push(['remove', id]); return true; };
    assert.equal(await s.handlers.get('CONTENT:REMOVE_STATION')({}, 'station-1'), false);
    assert.deepEqual(s.calls, []);
});

test('modes load on request, preserve zero, and reject unavailable or arbitrary selections', async () => {
    const s = setup();
    s.seed([track()]);
    assert.equal(s.getCurrentState().stationModes.status, 'idle');
    assert.deepEqual(s.calls, []);
    assert.equal((await s.changeStationMode('station-1', 1091989)).success, false);
    await s.loadStationModes('station-1');
    assert.equal(s.getCurrentState().stationModes.currentModeId, 0);
    for (const id of [5, 2, '1091989']) {
        assert.equal((await s.changeStationMode('station-1', id)).success, false);
    }
    assert.equal((await s.changeStationMode('station-2', 1091989)).success, false);
    assert.equal((await s.changeStationMode('station-1', 0)).success, true);
    assert.equal(s.calls.filter(c => c[0] === 'setMode').length, 0);
});

test('confirmed tuning immediately plays the first fresh song and resumes previously paused playback', async () => {
    for (const paused of [false, true]) {
        const s = setup();
        s.playlists.push({ tracks: [track(1, 'current'), track(0, 'old-next')] });
        await s.playStation('station-1');
        if (paused) await s.pausePlayer();
        await s.loadStationModes('station-1');
        const requests = [];
        s.api.getPlaylist = async (...args) => {
            requests.push(args);
            return { tracks: [track(1, 'tuned-next'), track(0, 'tuned-2'), track(0, 'tuned-3')] };
        };
        assert.equal((await s.changeStationMode('station-1', 1091989)).success, true);
        assert.deepEqual(requests, [['station-1', false]]);
        assert.equal(s.getCurrentState().trackToken, 'tuned-next');
        assert.equal(s.getCurrentState().feedback, 'thumbUp');
        assert.equal(s.getCurrentState().isPlaying, true);
        assert.deepEqual(s.calls.filter(call => call[0] === 'resume'), paused ? [['resume', false]] : []);
        assert.deepEqual(Array.from(s.getCurrentState().history, item => [item.trackToken, item.feedback]), [
            ['current', 'liked'], ['tuned-next', 'liked']
        ]);
        assert.deepEqual(s.started, [['station-1', 'current'], ['station-1', 'tuned-next']]);
        assert.equal(s.getCurrentState().stationModes.currentModeId, 1091989);
        await s.skipTrack();
        assert.equal(s.getCurrentState().trackToken, 'tuned-2');
        assert.equal(s.getCurrentState().feedback, null);
    }
});

test('a natural end sent before the renderer receives the tuning state survives rejected tuning only', async () => {
    for (const accepted of [true, false]) for (const delayed of [true, false]) for (const paused of [true, false]) {
        const s = setup();
        s.seed([track(0, 'original')]);
        await s.loadStationModes('station-1');
        const previous = s.getCurrentState();
        const gate = Promise.withResolvers(), setMode = s.api.setStationMode;
        s.api.setStationMode = async (...args) => {
            await gate.promise;
            return accepted ? setMode(...args) : { success: false, modeRequestSent: false };
        };
        // Even a successful switch can reuse the old token and URL.
        s.api.getPlaylist = async () => ({ tracks: [track(0, accepted ? 'original' : 'fresh'), track(0, 'later')] });
        const tuning = s.changeStationMode('station-1', 1091989);
        if (delayed) { gate.resolve(); await tuning; }
        if (paused) await s.pausePlayer();
        const ending = s.handlers.get('PLAYER:CMD')({}, { action: 'next', value: { ...previous, natural: true } });
        gate.resolve();
        await Promise.all([ending, tuning]);
        if (paused) {
            assert.equal(s.getCurrentState().trackEnded, !accepted);
            // An accepted mode starts its fresh song unless paused afterwards.
            assert.equal(s.getCurrentState().isPlaying, accepted && !delayed);
            await s.resumePlayer();
        }
        assert.equal(s.getCurrentState().trackIndex, 1);
        assert.equal(s.getCurrentState().isPlaying, true);
        assert.deepEqual(s.started, [['station-1', accepted ? 'original' : 'fresh']]);
    }
});

test('an old radio end, skip or audio error cannot skip a repeated entry in the same fragment', async () => {
    for (const stale of [{ natural: true }, { natural: false }, { audioRecovery: true }]) {
        const s = setup();
        s.seed([track(0, 'repeat'), track(0, 'repeat'), track(0, 'later'), track(0, 'last')]);
        const original = s.getCurrentState();
        const next = value => s.handlers.get('PLAYER:CMD')({}, { action: 'next', value });
        await next({ ...original, natural: !stale.natural });
        await next({ ...original, ...stale });
        assert.equal(s.getCurrentState().trackIndex, 1);
        assert.deepEqual(s.started, [['station-1', 'repeat']]);
        await next({ ...s.getCurrentState(), natural: true });
        assert.equal(s.getCurrentState().trackToken, 'later');
    }
});

test('a failed tuning change preserves a natural end before, during and after a stalled refill', async () => {
    for (const timing of ['pending', 'failed', 'pause before tuning', 'pause during tuning', 'tuning first', 'new station']) {
        const s = setup();
        s.seed([track(0, 'last')]);
        await s.loadStationModes('station-1');
        const refill = Promise.withResolvers(), mode = Promise.withResolvers();
        const end = () => s.handlers.get('PLAYER:CMD')({}, { action: 'next', value: { ...s.getCurrentState(), natural: true } });
        let reads = 0;
        s.api.getPlaylist = async id => {
            if (id === 'station-2') return { tracks: [track(0, 'other')] };
            return ++reads === 1 && timing !== 'tuning first' ? refill.promise : { tracks: [track(0, 'next')] };
        };
        s.api.setStationMode = () => mode.promise;
        let ending;
        if (timing !== 'tuning first') ending = end();
        if (timing === 'failed') {
            refill.resolve({ error: 'Offline' });
            await ending;
        }
        if (timing === 'pause before tuning') await s.pausePlayer();
        const changing = s.changeStationMode('station-1', 1091989);
        if (timing === 'tuning first') ending = end();
        if (timing === 'pause during tuning' || timing === 'tuning first') await s.pausePlayer();
        if (timing === 'new station') await s.playStation('station-2');
        mode.resolve({ success: false, modeRequestSent: false, error: 'Failed' });
        refill.resolve({ tracks: [track(0, 'stale')] });
        await Promise.all([ending, changing]);
        if (!['pending', 'new station'].includes(timing)) {
            assert.equal(s.getCurrentState().trackEnded, true, timing);
            assert.equal(s.getCurrentState().isPlaying, false, timing);
            await s.resumePlayer();
        }
        const token = timing === 'new station' ? 'other' : 'next';
        assert.equal(s.getCurrentState().trackToken, token, timing);
        assert.equal(s.getCurrentState().isPlaying, true, timing);
        assert.equal(s.getCurrentState().trackEnded, false, timing);
        assert.deepEqual(s.started.map(([, id]) => id), [token], timing);
    }
});

test('tuning during an end-of-song lookup preserves the end unless the new mode starts', async () => {
    for (const lookup of ['search', 'queue']) for (const outcome of ['accepted', 'rejected', 'paused', 'next']) {
        const s = catalogPlayer();
        s.seed([track(0, 'last')]);
        await s.loadStationModes('station-1');
        const gate = Promise.withResolvers();
        const select = s.api.catalog.selection;
        let reads = 0;
        s.api.catalog.selection = async id => {
            if (++reads === 1) await gate.promise;
            return select(id);
        };
        if (outcome !== 'accepted') s.api.setStationMode = async () => ({ success: false, modeRequestSent: false });
        let refills = 0;
        s.api.getPlaylist = async () => { refills++; return { tracks: [track(0, 'fresh')] }; };
        const search = lookup === 'search' && s.select('catalog-track:TR:55');
        if (!search) editQueue(s, 'add', 'TR:33');
        const ending = s.command('next', { ...s.getCurrentState(), natural: true });
        await tick();
        const tuning = s.changeStationMode('station-1', 1091989);
        if (outcome === 'paused') await s.command('pause');
        const next = outcome === 'next' && s.command('next', { ...s.getCurrentState(), natural: false });
        await Promise.all([tuning, next]);
        const queued = lookup === 'queue' && outcome !== 'accepted';
        if (outcome === 'paused') {
            assert.equal(s.getCurrentState().isPlaying, false);
            assert.equal(s.getCurrentState().trackEnded, true);
            await s.command('play');
        }
        const expected = queued ? 'TR:33' : 'fresh';
        assert.equal(s.getCurrentState().trackToken, expected, 'do not wait on the cancelled lookup');
        gate.resolve();
        await Promise.all([ending, search]);
        assert.equal(s.getCurrentState().trackToken, expected, 'a late response cannot replace the new song');
        assert.equal(s.getCurrentState().isPlaying, true);
        assert.equal(s.getCurrentState().queue.length, Number(lookup === 'queue' && !queued));
        assert.equal(refills, queued ? 0 : 1, 'Up next does not wait for an unnecessary station refill');
        assert.equal(s.started.length, queued ? 0 : 1);
    }
});

test('a confirmed mode reusing the same track and URL reloads a paused or ended element once', async () => {
    for (const natural of [true, false]) {
        const s = setup();
        s.seed([track(0, 'same')]);
        if (!natural) await s.pausePlayer();
        await s.loadStationModes('station-1');
        const fragment = Promise.withResolvers();
        s.api.getPlaylist = () => fragment.promise;
        const tuning = s.changeStationMode('station-1', 1091989);
        await tick();
        const ending = natural && s.handlers.get('PLAYER:CMD')({}, {
            action: 'next', value: { ...s.getCurrentState(), natural: true }
        });
        fragment.resolve({ tracks: [track(0, 'same'), track(0, 'after')] });
        assert.equal((await tuning).success, true);
        await ending;
        assert.equal(s.getCurrentState().trackToken, 'same');
        assert.equal(s.getCurrentState().isPlaying, true);
        assert.equal(s.messages.filter(m => m.data.reloadAudio).length, 1);
        assert.equal(s.messages.at(-1).data.reloadAudio, true);
        assert.deepEqual(s.started, [['station-1', 'same']]);
    }
});

test('a paused mode change waits for approval and starts the new song regardless of pauses on the old song', async () => {
    for (const pauseAgain of [false, true]) {
        const s = setup();
        s.seed([track(1, 'current')]);
        await s.pausePlayer();
        await s.loadStationModes('station-1');
        s.api.getPlaylist = async () => ({ tracks: [track(0, 'new')] });
        let approve;
        s.api.playbackResumed = async force => {
            s.calls.push(['resume', force]);
            return new Promise(resolve => { approve = resolve; });
        };
        const changing = s.changeStationMode('station-1', 1091989);
        await tick();
        assert.equal(s.getCurrentState().trackToken, 'current');
        assert.equal(s.getCurrentState().isPlaying, false);
        assert.equal(s.started.length, 0);
        if (pauseAgain) await s.pausePlayer();
        approve({ success: true });
        assert.equal((await changing).success, true);
        assert.equal(s.getCurrentState().trackToken, 'new');
        assert.equal(s.getCurrentState().isPlaying, true);
        assert.deepEqual(s.calls.filter(call => call[0] === 'resume'), [['resume', false]]);
        assert.equal(s.calls.filter(call => call[0] === 'pause').length, 1);
        await s.pausePlayer();
        assert.equal(s.getCurrentState().isPlaying, false, 'Pause applies normally to the new song');
        assert.equal(s.getCurrentState().trackToken, 'new');
    }
});

test('failed mode changes and denied resumes leave an already paused song untouched', async () => {
    for (const resumeDenied of [false, true]) {
        const s = setup();
        s.seed([track(1, 'current')]);
        await s.pausePlayer();
        await s.loadStationModes('station-1');
        if (!resumeDenied) s.api.setStationMode = async () => ({ ...modes(0), success: false, error: 'Mode rejected' });
        s.api.getPlaylist = async () => ({ tracks: [track(0, 'new')] });
        s.api.playbackResumed = async force => { s.calls.push(['resume', force]); return { success: false, error: 'Resume rejected' }; };
        assert.equal((await s.changeStationMode('station-1', 1091989)).success, false);
        assert.equal(s.getCurrentState().trackToken, 'current');
        assert.equal(s.getCurrentState().isPlaying, false);
        assert.equal(s.getCurrentState().feedback, 'thumbUp');
        assert.equal(s.started.length, 0);
        assert.deepEqual(s.calls.filter(call => call[0] === 'resume'), resumeDenied ? [['resume', false]] : []);
    }
});

test('Play during a mode change waits for the new song instead of resuming the old one in parallel', async () => {
    const s = setup();
    s.seed([track(1, 'current')]);
    await s.pausePlayer();
    await s.loadStationModes('station-1');
    let finishMode;
    const resumes = [];
    s.api.setStationMode = async () => new Promise(resolve => { finishMode = resolve; });
    s.api.getStationModes = async () => modes(1091989);
    s.api.getPlaylist = async () => ({ tracks: [track(0, 'new')] });
    s.api.playbackResumed = async force => new Promise(resolve => { resumes.push({ force, resolve }); });
    const changing = s.changeStationMode('station-1', 1091989);
    const play = s.resumePlayer();
    await tick();
    const prematureResumes = resumes.length;
    finishMode(modes(1091989));
    await tick();
    for (const resume of resumes) resume.resolve({ success: true });
    await Promise.all([changing, play]);
    assert.equal(prematureResumes, 0, 'Play must not resume the old song while its replacement is loading');
    assert.deepEqual(resumes.map(resume => resume.force), [false], 'Mode switching owns one normal resume request');
    assert.equal(s.getCurrentState().trackToken, 'new');
    assert.equal(s.getCurrentState().isPlaying, true);
});

test('a Next queued during a failed mode resume cannot start unapproved audio', async () => {
    const s = setup();
    s.seed([track(1, 'current')]);
    await s.pausePlayer();
    await s.loadStationModes('station-1');
    s.api.getPlaylist = async () => ({ tracks: [track(0, 'new')] });
    let finishResume;
    s.api.playbackResumed = async () => new Promise(resolve => { finishResume = resolve; });
    const changing = s.changeStationMode('station-1', 1091989);
    await tick();
    const next = s.skipTrack();
    finishResume({ success: false, error: 'Resume denied' });
    await Promise.all([changing, next]);
    assert.equal(s.getCurrentState().trackToken, 'current');
    assert.equal(s.getCurrentState().isPlaying, false);
    assert.equal(s.started.length, 0);
});

test('resuming through a mode change still asks before device takeover', async () => {
    const s = setup();
    s.seed([track(1, 'current')]);
    await s.pausePlayer();
    await s.loadStationModes('station-1');
    s.api.getPlaylist = async () => ({ tracks: [track(0, 'new')] });
    s.api.playbackResumed = async force => { s.calls.push(['resume', force]); return { success: false, streamConflict: true }; };
    const changing = s.changeStationMode('station-1', 1091989);
    await tick();
    assert.equal(s.prompts.length, 1);
    assert.equal(s.getCurrentState().streamBlocked, true);
    assert.deepEqual(s.calls.filter(call => call[0] === 'resume'), [['resume', false]]);
    s.prompts[0].choose(false);
    await changing;
    assert.equal(s.getCurrentState().isPlaying, false);
    assert.equal(s.started.length, 0);
});

test('late mode resume approvals cannot play after switching stations or signing out', async () => {
    for (const logout of [false, true]) {
        const s = setup();
        s.seed([track(1, 'current')]);
        await s.pausePlayer();
        await s.loadStationModes('station-1');
        s.api.getPlaylist = async stationId => ({ tracks: [track(0, stationId === 'station-1' ? 'new' : 'other')] });
        let approve;
        s.api.playbackResumed = async () => new Promise(resolve => { approve = resolve; });
        const changing = s.changeStationMode('station-1', 1091989);
        await tick();
        if (logout) await s.handlers.get('AUTH:LOGOUT')();
        else await s.playStation('station-2');
        approve({ success: true });
        await changing;
        assert.equal(s.getCurrentState().trackToken, logout ? null : 'other');
        assert.equal(s.started.some(call => call[1] === 'new'), false);
    }
});

test('an empty, failed or unplayable fresh playlist leaves the current song and thumb untouched', async () => {
    for (const playlist of [{ tracks: [] }, { tracks: [track(0, 'new')], error: 'Offline' },
        { tracks: [{ trackToken: 'no-audio' }] }]) {
        const s = setup();
        s.seed([track(1, 'current')]);
        await s.loadStationModes('station-1');
        s.api.getPlaylist = async () => playlist;
        assert.equal((await s.changeStationMode('station-1', 1091989)).success, false);
        assert.equal(s.getCurrentState().trackToken, 'current');
        assert.equal(s.getCurrentState().feedback, 'thumbUp');
        assert.equal(s.getCurrentState().isPlaying, true);
        assert.equal(s.getCurrentState().stationModes.currentModeId, 1091989);
        assert.ok(s.getCurrentState().stationModes.error);
        assert.equal(s.started.length, 0);
    }
});

test('a confirmed mode can start its first song when the station had no current track', async () => {
    const s = setup();
    s.seed([]);
    await s.loadStationModes('station-1');
    s.api.getPlaylist = async () => ({ tracks: [track(0, 'first'), track(0, 'second')] });
    await s.changeStationMode('station-1', 1091989);
    assert.equal(s.getCurrentState().trackToken, 'first');
});

test('a mode switch waits for confirmation and starts the new song even if the old song was paused while waiting', async () => {
    const s = setup();
    s.seed([track(1, 'current')]);
    await s.loadStationModes('station-1');
    let confirm;
    s.api.getStationModes = async () => new Promise(resolve => { confirm = resolve; });
    s.api.getPlaylist = async () => ({ tracks: [track(0, 'new')] });
    const changing = s.changeStationMode('station-1', 1091989);
    await tick();
    assert.equal(s.getCurrentState().trackToken, 'current');
    assert.equal(s.getCurrentState().stationModes.currentModeId, 0);
    await s.pausePlayer();
    confirm(modes(1091989));
    await changing;
    assert.equal(s.getCurrentState().trackToken, 'new');
    assert.equal(s.getCurrentState().isPlaying, true);
    assert.deepEqual(s.calls.filter(call => call[0] === 'resume'), [['resume', false]]);
});

test('Shuffle is identified from metadata or its endpoint and never requests station modes', async () => {
    for (const metadata of [{ isShuffle: true }, { isQuickMix: true }, { stationType: 'QUICKMIX' }, { name: 'QuickMix' }]) {
        const s = setup();
        s.seed([track()], metadata);
        assert.equal(s.getCurrentState().isShuffle, true);
        assert.equal((await s.loadStationModes('station-1')).success, false);
        assert.equal((await s.changeStationMode('station-1', 1091989)).success, false);
        assert.equal(s.calls.length, 0);
        await s.playStation('station-2');
        assert.equal(s.getCurrentState().isShuffle, false);
    }
    const s = setup();
    // Even a response without recognizable name/flags must be marked as Shuffle.
    s.api.getShuffleStation = async () => ({ stationId: 'station-1', name: 'A mix' });
    await s.handlers.get('CONTENT:PLAY_SHUFFLE')();
    assert.equal(s.getCurrentState().isShuffle, true);
    assert.equal((await s.loadStationModes('station-1')).success, false);
    assert.equal(s.calls.length, 0);
    assert.equal(s.messages.find(m => m.name === 'UI:COLLECTION_DATA').data[0].isShuffle, true);
});

test('a rejected change and a mode reset during playlist fetch never display the requested mode as active', async () => {
    for (const resetDuringFetch of [false, true]) {
        const s = setup();
        s.seed([track()]);
        await s.loadStationModes('station-1');
        s.api.setStationMode = async () => resetDuringFetch ? modes(1091989) : { ...modes(0), success: false, error: 'Not enabled' };
        s.api.getStationModes = async () => modes(0);
        assert.equal((await s.changeStationMode('station-1', 1091989)).success, false);
        assert.equal(s.getCurrentState().stationModes.currentModeId, 0);
        assert.ok(s.getCurrentState().stationModes.error);
        assert.equal(s.getCurrentState().trackToken, 'track-1');
    }
});

test('lost setter responses recover from confirmed read-back; failed verification clears the unconfirmed mode', async () => {
    const s = setup();
    s.seed([track()]);
    await s.loadStationModes('station-1');
    s.api.setStationMode = async () => ({ success: false, error: 'Timed out' });
    s.api.getStationModes = async () => modes(1091989);
    s.api.getPlaylist = async () => ({ tracks: [track(0, 'recovered-mode-song')] });
    assert.equal((await s.changeStationMode('station-1', 1091989)).success, true);
    assert.equal(s.getCurrentState().stationModes.currentModeId, 1091989, 'Read-back is authoritative even after a lost response');
    assert.equal(s.getCurrentState().trackToken, 'recovered-mode-song');
    assert.equal(s.getCurrentState().stationModes.error, null);
    s.api.setStationMode = async () => modes(0);
    s.api.getStationModes = async () => ({ success: false, error: 'Offline' });
    await s.changeStationMode('station-1', 0);
    assert.equal(s.getCurrentState().stationModes.currentModeId, null);
    assert.equal(s.getCurrentState().stationModes.status, 'error');
    assert.equal(s.getCurrentState().trackToken, 'recovered-mode-song');
});

test('mode read-back cannot start a song when station or account eligibility is revoked', async () => {
    for (const lostSetter of [false, true]) {
        for (const stationUnavailable of [false, true]) {
            const s = setup();
            s.seed([track()]);
            await s.loadStationModes('station-1');
            s.pausePlayer();
            const revoked = modes(1091989);
            if (stationUnavailable) revoked.available = false;
            else revoked.modes.find(mode => mode.id === 1091989).available = false;
            s.api.setStationMode = async () => lostSetter
                ? { success: false, error: 'Subscription verification failed' }
                : modes(1091989);
            s.api.getStationModes = async () => revoked;
            let playlists = 0;
            s.api.getPlaylist = async () => {
                playlists++;
                return { tracks: [track(0, 'unavailable-mode-song')] };
            };
            assert.equal((await s.changeStationMode('station-1', 1091989)).success, false);
            assert.equal(s.getCurrentState().trackToken, 'track-1');
            assert.equal(s.getCurrentState().isPlaying, false);
            assert.equal(s.started.length, 0);
            assert.equal(playlists, lostSetter ? 0 : 1);
            assert.ok(s.getCurrentState().stationModes.error);
        }
    }
});

test('a delayed pre-change playlist cannot overwrite tuning', async () => {
    const s = setup();
    s.seed([track()]);
    await s.loadStationModes('station-1');
    let oldPlaylist;
    let requests = 0;
    s.api.getPlaylist = async () => ++requests === 1
        ? new Promise(resolve => { oldPlaylist = resolve; })
        : { tracks: [track(0, 'tuned'), track(0, 'tuned-2'), track(0, 'tuned-3')] };
    const pending = s.handlers.get('PLAYER:GET_MORE_TRACKS')();
    await s.changeStationMode('station-1', 1091989);
    oldPlaylist({ tracks: [track(0, 'stale')], streamConflict: true });
    await pending;
    assert.equal(s.prompts.length, 0);
    assert.equal(s.getCurrentState().playlistLength, 4);
    assert.equal(s.getCurrentState().trackToken, 'tuned');
    await s.skipTrack();
    assert.equal(s.getCurrentState().trackToken, 'tuned-2');
});

test('a song ending waits for tuning; repeated changes and prefetch are blocked while it is pending', async () => {
    const s = setup();
    s.seed([track(1, 'current'), track(0, 'stale-next')]);
    await s.loadStationModes('station-1');
    let complete;
    s.api.setStationMode = async () => new Promise(resolve => { complete = resolve; });
    s.api.getStationModes = async () => modes(1091989);
    s.api.getPlaylist = async () => ({ tracks: [track(0, 'tuned'), track(0, 'tuned-2'), track(0, 'tuned-3')] });
    const changing = s.changeStationMode('station-1', 1091989);
    const ended = s.skipTrack();
    assert.equal(ended, s.skipTrack(), 'Duplicate Next must share the pending advance');
    assert.equal((await s.changeStationMode('station-1', 1091989)).success, false);
    assert.equal((await s.handlers.get('PLAYER:GET_MORE_TRACKS')()).tracks.length, 0);
    assert.equal(s.getCurrentState().stationModes.currentModeId, 0);
    assert.equal(s.getCurrentState().trackToken, 'current');
    await s.pausePlayer();
    complete(modes(1091989));
    await Promise.all([changing, ended]);
    assert.equal(s.getCurrentState().trackToken, 'tuned');
    assert.equal(s.getCurrentState().isPlaying, true, 'Completing the mode change starts the new song');
    assert.deepEqual(s.started, [['station-1', 'tuned']], 'The pending Next must not double-advance');
});

test('station switches and sign-out discard delayed mode reads and changes', async () => {
    for (const readOnly of [false, true]) {
        for (const logout of [false, true]) {
            const s = setup();
            s.seed([track()]);
            let complete;
            let pending;
            let isCurrent;
            if (readOnly) {
                s.api.getStationModes = async () => new Promise(resolve => { complete = resolve; });
                pending = s.loadStationModes('station-1');
            } else {
                await s.loadStationModes('station-1');
                s.api.setStationMode = async (stationId, modeId, options) => {
                    isCurrent = options.isCurrent;
                    return new Promise(resolve => { complete = resolve; });
                };
                pending = s.changeStationMode('station-1', 1091989);
                assert.equal(isCurrent(), true);
            }
            if (logout) await s.handlers.get('AUTH:LOGOUT')();
            else await s.playStation('station-2');
            if (!readOnly) assert.equal(isCurrent(), false, 'The API must be able to cancel before submitting the mode');
            complete(modes(1091989));
            await pending;
            assert.equal(s.getCurrentState().stationId, logout ? null : 'station-2');
            assert.equal(s.getCurrentState().stationModes.status, 'idle');
            assert.equal(s.getCurrentState().stationModes.currentModeId, null);
            assert.equal(s.getCurrentState().stationModes.changing, false);
        }
    }
});

test('a mode rejected before submission cannot recover through a matching read-back', async () => {
    const s = setup();
    s.seed([track(1, 'current')]);
    await s.pausePlayer();
    await s.loadStationModes('station-1');
    s.api.setStationMode = async () => ({ success: false, modeRequestSent: false, error: 'Subscription verification failed' });
    s.api.getStationModes = () => assert.fail('No lost-response recovery for a request that was never sent');
    s.api.getPlaylist = () => assert.fail('No fresh playlist for an unverified mode');
    assert.equal((await s.changeStationMode('station-1', 1091989)).success, false);
    assert.equal(s.getCurrentState().trackToken, 'current');
    assert.equal(s.getCurrentState().isPlaying, false);
    assert.equal(s.getCurrentState().stationModes.error, 'Subscription verification failed');
    assert.equal(s.started.length, 0);
});

test('mode change conflicts retain the explicit device choice and reset tuning after takeover', async () => {
    for (const response of [0, 1]) {
        const s = setup();
        s.seed([track()]);
        await s.loadStationModes('station-1');
        s.api.setStationMode = async () => ({ success: false, streamConflict: true });
        const pending = s.changeStationMode('station-1', 1091989);
        await tick();
        assert.equal(s.prompts.length, 1);
        assert.equal(s.calls.some(c => c[0] === 'resume'), false);
        assert.equal(s.getCurrentState().streamBlocked, true);
        s.prompts[0].choose(response === 0);
        await pending;
        assert.equal(s.getCurrentState().streamBlocked, response !== 0);
        if (response === 0) assert.equal(s.getCurrentState().stationModes.status, 'idle');
    }
});

test('a pending skip cannot advance the song or append its queue after tuning starts', async () => {
    const s = setup();
    s.seed([track(1, 'current')]);
    await s.loadStationModes('station-1');
    let oldResult;
    let count = 0;
    s.api.getPlaylist = async () => ++count === 1
        ? new Promise(resolve => { oldResult = resolve; })
        : { tracks: [track(0, 'tuned'), track(0, 'tuned-2'), track(0, 'tuned-3')] };
    const oldSkip = s.skipTrack();
    assert.equal(s.getCurrentState().trackToken, 'current');
    await s.changeStationMode('station-1', 1091989);
    oldResult({ tracks: [track(0, 'old-fetch')] });
    await oldSkip;
    assert.equal(s.getCurrentState().trackToken, 'tuned');
    await s.skipTrack();
    assert.equal(s.getCurrentState().trackToken, 'tuned-2');
});

test('queued songs play immediately while skips share a slow refill, then wait only when empty', async () => {
    const s = setup();
    s.seed([track(1, 'current'), track(0, 'queued-1'), track(0, 'queued-2')]);
    let finish;
    let requests = 0;
    s.api.getPlaylist = () => { requests++; return new Promise(resolve => { finish = resolve; }); };
    const first = s.skipTrack();
    assert.equal(s.getCurrentState().trackToken, 'queued-1', 'A ready song must not wait for the network');
    await first;
    await s.skipTrack();
    assert.equal(s.getCurrentState().trackToken, 'queued-2');
    const empty = s.skipTrack();
    assert.equal(empty, s.skipTrack(), 'Repeated skips while empty share one advance');
    assert.equal(requests, 1);
    finish({ tracks: [track(0, 'fresh-1'), track(0, 'fresh-2')] });
    await empty;
    assert.equal(s.getCurrentState().trackToken, 'fresh-1');
    assert.equal(s.getCurrentState().playlistLength, 5);
});

test('Up next takes priority when edited during a natural radio refill', async () => {
    for (const reply of ['songs', 'empty', 'failed']) {
        for (const change of ['add', 'reorder', 'clear', 'pause', 'choice', 'failed choice', 'unavailable']) {
            const s = catalogPlayer();
            s.seed([track(0, 'finished')]);
            const refill = Promise.withResolvers();
            s.api.getPlaylist = () => refill.promise;
            const ending = s.command('next', { ...s.position(180), natural: true });
            await tick();
            editQueue(s, 'add', 'TR:33');
            if (change === 'reorder') {
                editQueue(s, 'add', 'TR:44');
                editQueue(s, 'up', 'TR:44');
            }
            if (change === 'clear') editQueue(s, 'clear');
            if (change === 'pause') await s.command('pause');
            const selection = s.api.catalog.selection;
            const gate = Promise.withResolvers();
            const choosing = change.endsWith('choice');
            s.api.catalog.selection = id => {
                if (id === 'TR:55') return gate.promise;
                if (change === 'unavailable') throw new Error('unavailable');
                return selection(id);
            };
            const choice = choosing && s.select('catalog-track:TR:55');
            if (reply === 'failed') refill.reject(new Error('offline'));
            else refill.resolve({ tracks: reply === 'songs' ? [track(0, 'radio')] : [] });
            if (choosing) {
                await tick();
                assert.equal(s.getCurrentState().trackToken, 'finished', 'wait for the newer choice');
                if (change === 'choice') gate.resolve({ ids: ['TR:55'] });
                else gate.reject(new Error('offline'));
                await choice;
            }
            await ending;
            const state = s.getCurrentState();
            const expected = {
                add: 'TR:33', reorder: 'TR:44', clear: reply === 'songs' ? 'radio' : 'finished',
                pause: 'finished', choice: 'TR:55', 'failed choice': 'TR:33', unavailable: 'finished'
            };
            assert.equal(state.trackToken, expected[change], reply + ' / ' + change);
            assert.equal(state.isPlaying, expected[change] !== 'finished');
            assert.deepEqual(Array.from(state.queue, item => item.id),
                ['add', 'clear', 'failed choice'].includes(change) ? [] : ['TR:33']);
            if (change === 'unavailable' || change === 'pause') {
                s.api.catalog.selection = selection;
                await s.command('play');
                assert.equal(s.getCurrentState().trackToken, 'TR:33');
            }
        }
    }
});

test('renewing station audio preserves the playing or paused source and shares an in-flight refill', async () => {
    for (const state of ['playing', 'paused', 'ending']) {
        const s = setup();
        s.seed(state === 'ending' ? [track(0, 'current')] : [track(0, 'current'), track(0, 'old')]);
        if (state === 'paused') await s.pausePlayer();
        let requests = 0;
        const response = Promise.withResolvers();
        s.api.getPlaylist = () => { requests++; return response.promise; };
        const end = state === 'ending' && s.handlers.get('PLAYER:CMD')({}, {
            action: 'next', value: { ...s.getCurrentState(), natural: true }
        });
        s.refreshStationAudio();
        assert.equal(requests, 1);
        response.resolve({ tracks: [track(0, 'fresh'), track(0, 'later'), track(0, 'last'), track(0, 'final')] });
        await tick();
        if (!end) {
            assert.equal(s.getCurrentState().trackToken, 'current');
            assert.equal(s.getCurrentState().isPlaying, state === 'playing');
            assert.equal(s.started.length, 0);
            await s.skipTrack();
        } else await end;
        assert.equal(s.getCurrentState().trackToken, 'fresh');
        assert.deepEqual(s.started, [['station-1', 'fresh']]);
        assert.equal(requests, 1);
    }
});

test('renewing a Shuffle playlist releases old audio and lets the same turn preload again', async () => {
    const s = await smartMix({ preload: true });
    const original = s.getCurrentState();
    const old = await s.prepare();
    s.invoke('PLAYER:MIX_BUFFER', old.id, true);
    s.refreshStationAudio();
    assert.equal(s.getCurrentState().trackToken, original.trackToken);
    assert.equal(s.messages.at(-1).data.resetMixPreload, true);
    assert.equal(s.reads.length, 2);
    const fresh = await s.prepare();
    assert.equal(fresh.stationId, old.stationId);
    assert.notEqual(fresh.id, old.id);
    assert.equal(s.invoke('PLAYER:MIX_BUFFER', old.id, true), false);
    assert.equal(s.invoke('PLAYER:MIX_BUFFER', fresh.id, true), true);
    await s.invoke('PLAYER:CMD', { action: 'next', value: { ...s.identity(), natural: true } });
    assert.equal(s.messages.at(-1).data.preparedId, fresh.id);
    assert.equal(s.reads.length, 3);
    assert.equal(s.started.length, 2);
});

test('Pause and Play while a natural radio refill is pending never resume the ended source', async () => {
    for (const order of ['resume first', 'refill first', 'paused', 'denied']) {
        const s = setup();
        s.seed([track(0, 'old')]);
        const refill = Promise.withResolvers(), approval = Promise.withResolvers();
        s.api.getPlaylist = () => refill.promise;
        s.api.playbackResumed = () => approval.promise;
        const end = s.handlers.get('PLAYER:CMD')({}, { action: 'next', value: { ...s.getCurrentState(), natural: true } });
        await s.pausePlayer();
        const play = order !== 'paused' && s.resumePlayer();
        const fill = () => refill.resolve({ tracks: [track(0, 'fresh'), track(0, 'later')] });
        if (order === 'refill first') { fill(); await tick(); }
        approval.resolve({ success: order !== 'denied' });
        await tick();
        fill();
        await Promise.all([end, play]);
        assert.ok(!s.messages.some(m => m.data.trackToken === 'old' && m.data.resumePlayback), order);
        const approved = order === 'resume first' || order === 'refill first';
        assert.equal(s.getCurrentState().isPlaying, approved, order);
        assert.deepEqual(s.started.map(([, token]) => token), approved ? ['fresh'] : [], order);
        if (!approved) {
            s.api.playbackResumed = async () => ({ success: true });
            await s.resumePlayer();
        }
        assert.equal(s.getCurrentState().trackToken, 'fresh');
        assert.equal(s.getCurrentState().isPlaying, true);
    }
});

test('a late natural end after Next and Pause lets Play or Replay own the pending refill', async () => {
    const actions = ['play', 'replayCurrent', 'denied', 'none'];
    for (const pausedFirst of [false, true]) for (const fillFirst of [false, true]) for (const action of actions) {
        const s = catalogPlayer();
        s.seed([track(0, 'old')]);
        const refill = Promise.withResolvers(), approval = Promise.withResolvers();
        let reads = 0;
        s.api.getPlaylist = () => { reads++; return refill.promise; };
        s.api.playbackResumed = () => approval.promise;
        const source = s.getCurrentState();
        if (pausedFirst) await s.pausePlayer();
        const next = s.command('next', source);
        if (!pausedFirst) await s.pausePlayer();
        await s.command('next', { ...source, natural: true });
        const play = action !== 'none' && s.command(action === 'denied' ? 'play' : action, source);
        const fill = () => refill.resolve({ tracks: ['fresh', 'later', 'last', 'final'].map(id => track(0, id)) });
        if (fillFirst) { fill(); await tick(); }
        approval.resolve({ success: action !== 'denied' });
        await tick();
        fill();
        await Promise.all([next, play]);
        const advanced = action === 'play' || (action === 'none' && pausedFirst);
        const playing = advanced || action === 'replayCurrent';
        assert.equal(s.getCurrentState().isPlaying, playing, JSON.stringify({ pausedFirst, fillFirst, action }));
        assert.equal(s.getCurrentState().trackEnded, !playing);
        assert.equal(s.getCurrentState().trackToken, advanced ? 'fresh' : 'old');
        assert.equal(s.messages.filter(m => m.data.reloadAudio).length, Number(action === 'replayCurrent'));
        if (action === 'replayCurrent') await s.command('next', { ...source, natural: true });
        if (!playing) {
            s.api.playbackResumed = async () => ({ success: true });
            await s.resumePlayer();
        }
        assert.deepEqual(s.started, [['station-1', 'fresh']]);
        assert.equal(reads, 1);
    }
});

test('a second Pause and Play can reuse the pending refill for a finished song', async () => {
    for (const timing of ['before Play', 'before approval', 'after approval', 'paused']) {
        const s = setup();
        s.seed([track(0, 'old')]);
        const refill = Promise.withResolvers(), approval = Promise.withResolvers();
        let reads = 0;
        s.api.getPlaylist = () => { reads++; return refill.promise; };
        await s.pausePlayer();
        await s.handlers.get('PLAYER:CMD')({}, { action: 'next', value: { ...s.getCurrentState(), natural: true } });
        const first = s.resumePlayer();
        await tick();
        assert.equal(reads, 1);
        await s.pausePlayer();
        const fill = () => refill.resolve({ tracks: ['fresh', 'later', 'last'].map(id => track(0, id)) });
        if (timing === 'before Play') { fill(); await tick(); }
        s.api.playbackResumed = () => approval.promise;
        const second = timing !== 'paused' && s.resumePlayer();
        if (timing === 'before approval') { fill(); await tick(); }
        approval.resolve({ success: true });
        await tick();
        fill();
        await Promise.all([first, second]);
        if (timing === 'paused') {
            assert.equal(s.getCurrentState().isPlaying, false);
            assert.equal(s.getCurrentState().trackEnded, true);
            assert.deepEqual(s.started, []);
            await s.resumePlayer();
        }
        assert.equal(s.getCurrentState().isPlaying, true, timing);
        assert.equal(s.getCurrentState().trackToken, 'fresh', timing);
        assert.deepEqual(s.started, [['station-1', 'fresh']]);
        assert.equal(reads, 1);
    }
});

test('Replay can replace a pending station retry without a second resume or losing the refill', async () => {
    for (const timing of ['before approval', 'during refill', 'denied']) {
        const s = catalogPlayer();
        s.seed([track(0, 'finished')]);
        await s.pausePlayer();
        await s.command('next', { ...s.position(180), natural: true });
        const refill = Promise.withResolvers(), approval = Promise.withResolvers();
        let approvals = 0;
        s.api.getPlaylist = () => refill.promise;
        s.api.playbackResumed = () => { approvals++; return approval.promise; };
        const play = s.command('play');
        if (timing === 'during refill') { approval.resolve({ success: true }); await tick(); }
        const replay = s.command('replayCurrent', s.position());
        approval.resolve({ success: timing !== 'denied' });
        await tick();
        assert.equal(s.getCurrentState().isPlaying, timing !== 'denied', timing);
        refill.resolve({ tracks: [track(0, 'fresh'), track(0, 'later')] });
        await play;
        assert.equal((await replay).success, timing !== 'denied');
        assert.equal(approvals, 1);
        assert.equal(s.getCurrentState().trackToken, 'finished');
        assert.equal(s.getCurrentState().trackEnded, timing === 'denied');
        if (timing !== 'denied') {
            assert.equal(s.messages.filter(m => m.data.reloadAudio).length, 1);
            await s.command('next', { ...s.position(180), natural: true });
            assert.equal(s.getCurrentState().trackToken, 'fresh');
        }
    }
});

test('Replay wins over an older Search lookup before approval or during a station refill', async () => {
    for (const phase of ['paused', 'approval', 'refill']) {
        const s = catalogPlayer();
        s.seed([track(0, 'finished')]);
        await s.pausePlayer();
        await s.command('next', { ...s.position(180), natural: true });
        const lookup = Promise.withResolvers(), approval = Promise.withResolvers(), refill = Promise.withResolvers();
        s.api.getPlaylist = () => refill.promise;
        s.api.catalog.selection = () => lookup.promise;
        let approvals = 0;
        s.api.playbackResumed = () => { approvals++; return approval.promise; };
        const play = phase !== 'paused' && s.command('play');
        if (phase === 'refill') { approval.resolve({ success: true }); await tick(); }
        const choice = s.select('catalog-track:TR:55');
        const replay = s.command('replayCurrent', s.position());
        approval.resolve({ success: true });
        await tick();
        assert.equal(s.getCurrentState().isPlaying, true, phase);
        lookup.resolve({ ids: ['TR:55'] });
        refill.resolve({ tracks: [track(0, 'fresh')] });
        await Promise.all([play, choice]);
        assert.equal((await replay).success, true);
        assert.equal(approvals, 1);
        assert.equal(s.getCurrentState().trackToken, 'finished');
        assert.equal(s.messages.filter(m => m.data.reloadAudio).length, 1);
        assert.equal(s.messages.some(m => m.name === 'UI:ERROR'), false);
    }
});

test('a delayed dislike is saved without skipping an explicit Replay of the ended song', async () => {
    for (const early of [true, false]) {
        const s = catalogPlayer();
        s.seed([track(0, 'finished')]);
        const approval = Promise.withResolvers(), feedback = Promise.withResolvers();
        s.api.getPlaylist = async () => ({ tracks: [] });
        s.api.addFeedback = () => feedback.promise;
        const dislike = s.thumbDown();
        await s.command('next', { ...s.position(180), natural: true });
        s.api.getPlaylist = async () => ({ tracks: [track(0, 'later')] });
        s.api.playbackResumed = () => approval.promise;
        const replay = s.command('replayCurrent', s.position());
        if (early) { approval.resolve({ success: true }); await replay; }
        feedback.resolve({ success: true, feedbackId: 'saved' });
        await dislike;
        approval.resolve({ success: true });
        assert.equal((await replay).success, true);
        assert.equal(s.getCurrentState().trackToken, 'finished');
        assert.equal(s.getCurrentState().feedback, 'thumbDown');
    }
});

test('a pending station retry follows a newer Search choice or continues if it fails', async () => {
    for (const action of ['play', 'replayCurrent']) for (const success of [true, false]) {
        const s = catalogPlayer();
        s.seed([track(0, 'finished'), track(0, 'fresh')]);
        await s.pausePlayer();
        await s.command('next', { ...s.position(180), natural: true });
        const approval = Promise.withResolvers(), lookup = Promise.withResolvers();
        s.api.playbackResumed = () => approval.promise;
        s.api.catalog.selection = () => lookup.promise;
        const retry = s.command(action, s.position());
        const choice = s.select('catalog-track:TR:55');
        approval.resolve({ success: true });
        await tick();
        assert.equal(s.getCurrentState().isPlaying, false);
        if (success) lookup.resolve({ ids: ['TR:55'] });
        else lookup.reject(new Error('offline'));
        await Promise.all([choice, retry]);
        assert.equal(s.getCurrentState().trackToken, success ? 'TR:55' : action === 'play' ? 'fresh' : 'finished');
        assert.equal(s.getCurrentState().isPlaying, true);
    }
});

test('Play retries a failed radio refill after a natural ending without restarting the finished song', async () => {
    for (const first of ['natural', 'skip then natural', 'skip only']) {
        const s = setup();
        s.seed([track(0, 'last')]);
        const command = (action, value) => s.handlers.get('PLAYER:CMD')({ sender: s.window.webContents }, { action, value });
        const ending = { ...s.getCurrentState(), natural: true };
        const refill = Promise.withResolvers();
        s.api.getPlaylist = () => refill.promise;
        const pending = command('next', first === 'natural' ? ending : undefined);
        const late = first === 'skip then natural' && command('next', ending);
        refill.resolve({ tracks: [], error: 'Connection lost' });
        await Promise.all([pending, late]);
        assert.equal(s.getCurrentState().isPlaying, false);
        assert.equal(s.getCurrentState().trackEnded, first !== 'skip only');
        if (first === 'natural') {
            assert.equal(s.getCurrentState().canRestart, false, 'the ended replay command requires Premium');
            assert.equal((await command('play')).success, false, 'still offline');
            assert.equal(s.getCurrentState().trackEnded, true);
        }
        s.api.getPlaylist = async () => ({ tracks: [track(0, 'fresh')] });
        assert.equal((await command('play')).success, true);
        assert.equal(s.getCurrentState().trackToken, first === 'skip only' ? 'last' : 'fresh', first);
        assert.equal(s.getCurrentState().trackEnded, false);
        assert.deepEqual(s.calls.filter(([action]) => action === 'resume'),
            first === 'natural' ? [['resume', false], ['resume', false]] : [['resume', false]]);
    }
});

function recoverAudio(s, expected = s.getCurrentState()) {
    return s.handlers.get('PLAYER:RECOVER_AUDIO')({ sender: s.window.webContents }, expected);
}

test('audio recovery replaces the failed queue, preserves tuning and ignores an older refill', async () => {
    const s = setup();
    s.seed([track()]);
    await s.loadStationModes('station-1');
    await s.changeStationMode('station-1', 1091989);
    s.seed([track(0, 'failed-1'), track(0, 'failed-2'), track(0, 'stale-upcoming')]);
    let finishOld;
    s.api.getPlaylist = () => new Promise(resolve => { finishOld = resolve; });
    await s.skipTrack();
    let finishFresh;
    const requests = [];
    s.api.getPlaylist = (...args) => { requests.push(args); return new Promise(resolve => { finishFresh = resolve; }); };
    const oldGeneration = s.getCurrentState().playbackGeneration;
    const pending = recoverAudio(s);
    assert.equal(s.getCurrentState().stationLoading, true);
    assert.equal(s.getCurrentState().audioRecovery, true);
    assert.equal(s.getCurrentState().playbackGeneration, oldGeneration + 1);
    assert.equal(s.getCurrentState().playlistLength, 2, 'Discard unplayed cached songs');
    assert.equal(pending, recoverAudio(s), 'Duplicate recovery shares the request');
    finishOld({ tracks: [track(0, 'stale-refill')] });
    await tick();
    finishFresh({ tracks: [track(1, 'fresh-1'), track(0, 'fresh-2'), track(0, 'fresh-3')] });
    assert.equal((await pending).success, true);
    assert.equal(s.getCurrentState().trackToken, 'fresh-1');
    assert.equal(s.getCurrentState().feedback, 'thumbUp');
    assert.equal(s.getCurrentState().isPlaying, true);
    assert.equal(s.getCurrentState().stationLoading, false);
    assert.equal(s.getCurrentState().stationModes.currentModeId, 1091989);
    assert.deepEqual(JSON.parse(JSON.stringify(requests)), [['station-1', false]]);
    await s.skipTrack();
    assert.equal(s.getCurrentState().trackToken, 'fresh-2');
    assert.equal(s.getCurrentState().history.some(t => t.trackToken === 'stale-refill'), false);
});

test('audio recovery requires the current app source and active playback intent', async () => {
    const s = setup();
    s.seed([track()]);
    let requests = 0;
    s.api.getPlaylist = async () => { requests++; return { tracks: [track()] }; };
    const current = s.getCurrentState();
    const handler = s.handlers.get('PLAYER:RECOVER_AUDIO');
    for (const [event, expected] of [
        [{ sender: {} }, current],
        [{ sender: s.window.webContents, senderFrame: {} }, current],
        [{ sender: s.window.webContents }, { ...current, playbackGeneration: -1 }],
        [{ sender: s.window.webContents }, { ...current, trackToken: 'old-song' }],
        [{ sender: s.window.webContents }, null]
    ]) assert.equal((await handler(event, expected)).success, false);
    await s.pausePlayer();
    assert.equal((await recoverAudio(s)).success, false);
    assert.equal(requests, 0);
});

test('fresh audio stays paused when the user pauses during recovery', async () => {
    const s = setup();
    s.seed([track()]);
    let finish;
    s.api.getPlaylist = () => new Promise(resolve => { finish = resolve; });
    const pending = recoverAudio(s);
    await s.pausePlayer();
    finish({ tracks: [track(0, 'fresh')] });
    await pending;
    assert.equal(s.getCurrentState().trackToken, 'fresh');
    assert.equal(s.getCurrentState().isPlaying, false);
    assert.deepEqual(s.started, [], 'Do not announce fresh playback while paused');
    await s.resumePlayer();
    assert.equal(s.getCurrentState().isPlaying, true);
    assert.deepEqual(s.started, [['station-1', 'fresh']]);
    assert.equal(s.calls.some(c => c[0] === 'resume' && c[1] === false), true);
});

test('station changes and logout cancel a pending audio recovery, including a late failure', async () => {
    for (const action of ['station', 'logout']) {
        for (const fails of [false, true]) {
            const s = setup();
            s.seed([track()]);
            let finish;
            s.api.getPlaylist = () => new Promise(resolve => { finish = resolve; });
            const pending = recoverAudio(s);
            if (action === 'station') {
                s.api.getPlaylist = async () => ({ tracks: [track(0, 'different-station')] });
                await s.playStation('station-2');
            } else await s.handlers.get('AUTH:LOGOUT')();
            finish(fails ? { tracks: [], error: 'Old failure' } : { tracks: [track(0, 'late-recovery')] });
            assert.equal((await pending).success, false);
            assert.equal(s.getCurrentState().trackToken, action === 'station' ? 'different-station' : null);
            assert.equal(s.getCurrentState().audioRecovery, false);
            assert.equal(s.getCurrentState().stationLoading, false);
            assert.equal(s.messages.some(m => m.name === 'UI:ERROR'), false);
        }
    }
});

test('a failed fresh playlist stops cleanly without retrying the network forever', async () => {
    for (const failure of ['empty', 'error', 'throw']) {
        const s = setup();
        s.seed([track()]);
        let requests = 0;
        s.api.getPlaylist = async () => {
            requests++;
            if (failure === 'throw') throw new Error('offline');
            return { tracks: [], error: failure === 'error' ? 'offline' : null };
        };
        assert.equal((await recoverAudio(s)).success, false);
        assert.equal(s.getCurrentState().isPlaying, false);
        assert.equal(s.getCurrentState().stationLoading, false);
        assert.equal(requests, 1);
        assert.equal(s.messages.filter(m => m.name === 'UI:ERROR').length, 1);
    }
});

test('audio recovery keeps device takeover subject to the user’s consent', async () => {
    const s = setup();
    s.seed([track()]);
    s.playlists.push({ tracks: [], streamConflict: true });
    const pending = recoverAudio(s);
    await tick();
    assert.equal(s.getCurrentState().streamBlocked, true);
    assert.equal(s.getCurrentState().stationLoading, false);
    assert.equal(s.calls.some(c => c[0] === 'resume'), false);
    s.prompts[0].choose(false);
    await pending;
    assert.equal(s.getCurrentState().isPlaying, false);
    assert.equal(s.calls.some(c => c[0] === 'resume'), false);
});

test('a background refill from the old mode cannot restore its queue after tuning', async () => {
    const s = setup();
    s.seed([track(1, 'current'), track(0, 'queued')]);
    await s.loadStationModes('station-1');
    let finish;
    s.api.getPlaylist = () => new Promise(resolve => { finish = resolve; });
    await s.skipTrack();
    s.api.getPlaylist = async () => ({ tracks: [track(0, 'tuned'), track(0, 'tuned-2')] });
    await s.changeStationMode('station-1', 1091989);
    finish({ tracks: [track(0, 'stale')] });
    await tick();
    assert.equal(s.getCurrentState().trackToken, 'tuned');
    assert.equal(s.getCurrentState().playlistLength, 4);
    assert.equal(s.getCurrentState().history.some(t => t.trackToken === 'stale'), false);
});

test('late end/error commands cannot skip a newer song and an empty queue respects a later pause', async () => {
    const s = setup();
    s.seed([track(0, 'first'), track(0, 'second')]);
    let finish;
    s.api.getPlaylist = () => new Promise(resolve => { finish = resolve; });
    const expected = { trackToken: 'first', playbackGeneration: s.getCurrentState().playbackGeneration };
    await s.handlers.get('PLAYER:CMD')({}, { action: 'next', value: expected });
    assert.equal(s.getCurrentState().trackToken, 'second');
    await s.handlers.get('PLAYER:CMD')({}, { action: 'next', value: expected });
    assert.equal(s.getCurrentState().trackToken, 'second');
    const waiting = s.skipTrack();
    await s.pausePlayer();
    finish({ tracks: [track(0, 'third')] });
    await waiting;
    assert.equal(s.getCurrentState().trackToken, 'third');
    assert.equal(s.getCurrentState().isPlaying, false);
    assert.deepEqual(s.started, [['station-1', 'second']]);
    await s.resumePlayer();
    assert.deepEqual(s.started, [['station-1', 'second'], ['station-1', 'third']]);
});

test('an older resume response cannot pause or restart the next song in the same playlist', async () => {
    for (const result of [{ success: false, error: 'Offline' }, { success: true }]) {
        const s = setup();
        s.seed([track(0, 'first'), track(0, 'second'), track(0, 'third'), track(0, 'fourth')]);
        await s.pausePlayer();
        const approval = Promise.withResolvers();
        s.api.playbackResumed = () => approval.promise;
        const pending = s.resumePlayer();
        await s.skipTrack();
        const count = s.messages.length;
        approval.resolve(result);
        await pending;
        assert.equal(s.getCurrentState().isPlaying, true);
        assert.deepEqual(s.started, [['station-1', 'second']]);
        assert.equal(s.messages.length, count);
    }
});

test('a delayed thumbs-down updates the old song without skipping the new mode’s first song', async () => {
    const s = setup();
    s.seed([track(0, 'current')]);
    await s.loadStationModes('station-1');
    let finishFeedback;
    s.api.addFeedback = async () => new Promise(resolve => { finishFeedback = resolve; });
    const thumb = s.thumbDown();
    s.api.getPlaylist = async () => ({ tracks: [track(0, 'tuned'), track(0, 'tuned-2'), track(0, 'tuned-3')] });
    await s.changeStationMode('station-1', 1091989);
    finishFeedback({ success: true, feedbackId: 'new-thumb' });
    await thumb;
    assert.equal(s.getCurrentState().trackToken, 'tuned');
    assert.equal(s.getCurrentState().history[0].feedback, 'disliked');
    assert.deepEqual(s.started, [['station-1', 'tuned']]);
});

test('a skip conflict followed by takeover releases the queue refill guard', async () => {
    const s = setup();
    s.seed([track()]);
    s.playlists.push({ tracks: [], streamConflict: true }, { tracks: [track(0, 'reclaimed')] });
    const skip = s.skipTrack();
    await tick();
    s.prompts[0].choose(true);
    await skip;
    s.playlists.push({ tracks: [track(0, 'next-after-takeover')] });
    await s.skipTrack();
    assert.equal(s.getCurrentState().trackToken, 'next-after-takeover');
});

test('Let them listen pauses without sending a takeover request', async () => {
    const s = setup();
    s.playlists.push({ tracks: [], streamConflict: true });
    const pending = s.playStation('station-1');
    await tick();
    assert.equal(s.prompts.length, 1);
    assert.equal(s.getCurrentState().streamBlocked, true);
    assert.equal(s.getCurrentState().audioURL, null);
    assert.deepEqual(s.calls, []);
    assert.deepEqual(JSON.parse(JSON.stringify(s.getCurrentState().streamPrompt)), { id: s.prompts[0].id, pending: false });
    s.prompts[0].choose(false);
    await pending;
    assert.equal(s.getCurrentState().isPlaying, false);
    assert.deepEqual(s.calls, []);
});

test('Let me listen takes over once and loads the new queue with saved feedback', async () => {
    const s = setup();
    s.playlists.push({ tracks: [], streamConflict: true }, { tracks: [track(1)] });
    const pending = s.playStation('station-1');
    await tick();
    s.prompts[0].choose(true);
    await pending;
    assert.deepEqual(s.calls, [['resume', true]]);
    assert.equal(s.getCurrentState().streamBlocked, false);
    assert.equal(s.getCurrentState().isPlaying, true);
    assert.equal(s.getCurrentState().feedback, 'thumbUp');
});

test('in-app takeover requires the current prompt, the app renderer, and an explicit boolean choice', async () => {
    const s = setup();
    s.seed([track()]);
    const pending = s.showStreamConflict('station-1');
    const handler = s.handlers.get('PLAYER:RESOLVE_STREAM_CONFLICT');
    const promptId = s.prompts[0].id;
    for (const [sender, payload] of [
        [{}, { promptId, takeOver: true }],
        [s.window.webContents, { promptId: promptId + 1, takeOver: true }],
        [s.window.webContents, { promptId, takeOver: 'true' }]
    ]) assert.equal(handler({ sender }, payload).success, false);
    assert.equal(s.calls.length, 0);
    assert.equal(s.prompts[0].choose(false).success, true);
    assert.equal(s.prompts[0].choose(true).success, false, 'A answered prompt cannot be reused');
    await pending;
    assert.equal(s.calls.length, 0);
    assert.equal(s.getCurrentState().streamPrompt, null);
    assert.equal(s.getCurrentState().isPlaying, false);
});

test('switching stations cancels the pending in-app prompt without waiting for a response', async () => {
    const s = setup();
    s.seed([track()]);
    const pending = s.showStreamConflict('station-1');
    await s.playStation('station-2');
    await pending;
    assert.equal(s.getCurrentState().streamPrompt, null);
    assert.equal(s.prompts[0].choose(true).success, false);
    assert.equal(s.calls.length, 0);
});

test('concurrent detections share one choice and rejected takeover does not loop', async () => {
    const s = setup();
    s.seed([track()]);
    s.api.playbackResumed = async () => { s.calls.push(['resume', true]); return { success: false, error: 'Still blocked' }; };
    const first = s.showStreamConflict('station-1');
    const second = s.showStreamConflict('station-1');
    assert.equal(first, second);
    assert.equal(s.prompts.length, 1);
    s.prompts[0].choose(true);
    await first;
    assert.equal(s.prompts.length, 1);
    assert.equal(s.getCurrentState().isPlaying, false);
    assert.equal(s.calls.length, 1);
});

test('a repeated playlist conflict after takeover stays paused without another popup', async () => {
    const s = setup();
    s.playlists.push({ tracks: [], streamConflict: true }, { tracks: [], streamConflict: true, error: 'Still blocked' });
    const pending = s.playStation('station-1');
    await tick();
    s.prompts[0].choose(true);
    await pending;
    assert.equal(s.prompts.length, 1);
    assert.equal(s.getCurrentState().streamBlocked, true);
    assert.equal(s.getCurrentState().isPlaying, false);
});

test('a late pre-takeover playlist conflict cannot stop successfully reclaimed playback', async () => {
    const s = setup();
    s.seed([track()]);
    let finishOldRequest;
    let requests = 0;
    s.api.getPlaylist = async () => {
        if (++requests === 1) return new Promise(resolve => { finishOldRequest = resolve; });
        return { tracks: [track(1, 'reclaimed-track')] };
    };
    const oldRequest = s.handlers.get('PLAYER:GET_MORE_TRACKS')();
    const choice = s.showStreamConflict('station-1');
    s.prompts[0].choose(true);
    await choice;
    finishOldRequest({ tracks: [], streamConflict: true });
    await tick();
    // Clean up the unexpected dialog on the unfixed implementation before asserting.
    if (s.prompts[1]) s.prompts[1].choose(false);
    await oldRequest;
    assert.equal(s.prompts.length, 1);
    assert.equal(s.getCurrentState().trackToken, 'reclaimed-track');
    assert.equal(s.getCurrentState().isPlaying, true);
});

test('an old popup cannot reclaim playback after switching stations', async () => {
    const s = setup();
    s.seed([track()]);
    const pending = s.showStreamConflict('station-1');
    await s.playStation('station-2');
    s.prompts[0].choose(true);
    await pending;
    assert.equal(s.getCurrentState().stationId, 'station-2');
    assert.deepEqual(s.calls, []);
});

test('a conflict on the newly selected station gets its own choice after an old popup closes', async () => {
    const s = setup();
    s.seed([track()]);
    const oldPrompt = s.showStreamConflict('station-1');
    s.playlists.push({ tracks: [], streamConflict: true }, { tracks: [track(1)] });
    const nextStation = s.playStation('station-2');
    await tick();
    s.prompts[0].choose(true);
    await oldPrompt;
    await tick();
    assert.deepEqual(s.calls, [], 'The old choice must not reclaim the new station');
    assert.equal(s.prompts.length, 2);
    s.prompts[1].choose(true);
    await nextStation;
    assert.equal(s.getCurrentState().stationId, 'station-2');
    assert.equal(s.getCurrentState().isPlaying, true);
    assert.deepEqual(s.calls, [['resume', true]]);
});

test('an old popup cannot reclaim playback after sign-out', async () => {
    const s = setup();
    s.seed([track()]);
    const pending = s.showStreamConflict('station-1');
    await s.handlers.get('AUTH:LOGOUT')();
    s.prompts[0].choose(true);
    await pending;
    assert.deepEqual(s.calls, []);
    assert.equal(s.getCurrentState().trackToken, null);
});

test('ordinary playlist errors do not open a device conflict popup', async () => {
    const s = setup();
    s.playlists.push({ tracks: [], error: 'Network error' });
    await s.playStation('station-1');
    assert.equal(s.prompts.length, 0);
    assert.equal(s.getCurrentState().streamBlocked, false);
});

test('a station ID outside the loaded collection can play, and a rejected ID leaves the player usable', async () => {
    const s = setup();
    const play = id => s.handlers.get('NAV:PLAY_URI')({}, 'station:ST:' + id);
    const created = [];
    s.api.createStation = async id => { created.push(id); };
    await play('251');
    assert.equal(s.getCurrentState().stationId, '251');
    assert.equal(s.getCurrentState().isPlaying, true);
    s.playlists.push({ tracks: [], error: 'Failed to load playlist. Please try again.' });
    await play('252');
    assert.equal(s.getCurrentState().isPlaying, false);
    assert.ok(s.messages.some(m => m.name === 'UI:ERROR' && /Failed to load playlist/.test(m.data.message)));
    assert.deepEqual(created, []);
    await s.playStation('station-1');
    assert.equal(s.getCurrentState().isPlaying, true);
});

test('normal pause and resume notify Pandora without forcing takeover', async () => {
    const s = setup();
    s.seed([track(1)]);
    await s.pausePlayer();
    await s.pausePlayer();
    await s.resumePlayer();
    assert.deepEqual(s.calls, [['pause'], ['resume', false]]);
    assert.equal(s.prompts.length, 0);
    assert.equal(s.getCurrentState().feedback, 'thumbUp');
});

test('the tray shows Play immediately even when Pandora is slow to acknowledge a pause', async () => {
    const s = setup();
    s.seed([track()]);
    const updates = [];
    s.seedTray({ update: state => updates.push(state.isPlaying) });
    let acknowledge;
    s.api.playbackPaused = () => new Promise(resolve => { acknowledge = resolve; });
    const paused = s.handlers.get('PLAYER:CMD')({ sender: s.window.webContents }, { action: 'pause' });
    assert.deepEqual(updates, [false]);
    acknowledge(true);
    await paused;
    await s.resumePlayer();
    assert.deepEqual(updates, [false, true]);
});

test('a pause during a slow resume keeps the player paused and concurrent resumes share a request', async () => {
    const s = setup();
    s.seed([track()]);
    await s.pausePlayer();
    s.calls.length = 0;
    let complete;
    s.api.playbackResumed = async force => {
        s.calls.push(['resume', force]);
        return new Promise(resolve => { complete = resolve; });
    };
    const first = s.resumePlayer();
    const second = s.resumePlayer();
    await s.pausePlayer();
    complete({ success: true });
    await Promise.all([first, second]);
    assert.equal(s.getCurrentState().isPlaying, false);
    assert.deepEqual(s.calls, [['resume', false], ['pause']]);
    assert.equal(s.messages.some(m => m.data.resumePlayback), false);
});

test('resuming a newly loaded song follows the latest Pause, Play or device conflict', async () => {
    for (const action of ['play', 'conflict', 'skip']) {
        const s = setup();
        const loading = Promise.withResolvers();
        s.api.getPlaylist = () => loading.promise;
        const station = s.playStation('station-1');
        await s.pausePlayer();
        loading.resolve({ tracks: [track(0, 'first'), track(0, 'second'), track(0, 'third'), track(0, 'fourth')] });
        await station;
        const approval = Promise.withResolvers();
        const resume = s.api.playbackResumed;
        s.api.playbackResumed = () => approval.promise;
        const first = s.resumePlayer();
        s.api.playbackResumed = resume;
        let latest;
        if (action === 'conflict') {
            const conflict = s.showStreamConflict('station-1');
            s.prompts[0].choose(false);
            await conflict;
        } else {
            if (action === 'skip') await s.skipTrack();
            await s.pausePlayer();
            latest = s.resumePlayer();
        }
        approval.resolve({ success: true });
        await Promise.all([first, latest]);
        assert.equal(s.getCurrentState().isPlaying, action !== 'conflict', action);
        assert.deepEqual(s.started, action === 'conflict' ? [] : [['station-1', action === 'skip' ? 'second' : 'first']], action);
    }
});

test('saved ratings are authoritative and an already liked song is not submitted again', async () => {
    const s = setup();
    s.seed([track('1')]);
    assert.equal(s.getCurrentState().feedback, 'thumbUp');
    await s.thumbUp();
    assert.deepEqual(s.calls, []);
});

test('REST playlist ratings highlight historical likes on first load and skip without re-submitting', async () => {
    const s = setup();
    const restTrack = (rating, token) => {
        const item = track(0, token);
        delete item.songRating;
        return { ...item, rating };
    };
    s.playlists.push({ tracks: [restTrack(1, 'rest-1'), restTrack('1', 'rest-2'), restTrack(0, 'rest-3')] });
    await s.playStation('station-1');
    assert.equal(s.getCurrentState().feedback, 'thumbUp');
    assert.equal(s.getCurrentState().history[0].feedback, 'liked');
    await s.thumbUp();
    await s.handlers.get('PLAYER:CMD')({}, { action: 'next' });
    assert.equal(s.getCurrentState().feedback, 'thumbUp');
    assert.equal(s.getCurrentState().history[1].feedback, 'liked');
    await s.thumbUp();
    assert.deepEqual(s.calls, []);
});

test('REST rating takes precedence over the legacy field and confirmed undo clears both', async () => {
    const s = setup();
    s.seed([{ ...track(1), rating: -1, feedbackId: 'rest-feedback' }]);
    assert.equal(s.getCurrentState().feedback, 'thumbDown');
    assert.equal(s.getCurrentState().history[0].feedback, 'disliked');
    const result = await s.handlers.get('PLAYER:UNDO_FEEDBACK')({}, { trackToken: 'track-1' });
    assert.equal(result.success, true);
    assert.equal(s.getCurrentState().feedback, null);
    await s.thumbUp();
    assert.equal(s.getCurrentState().feedback, 'thumbUp');
    assert.deepEqual(s.calls, [['deleteFeedback', 'rest-feedback'], ['addFeedback']]);
});

test('a failed write preserves a saved REST rating and its history', async () => {
    const s = setup();
    s.seed([{ ...track(0), rating: 1, feedbackId: 'rest-feedback' }]);
    s.api.addFeedback = async () => ({ success: false });
    s.api.deleteFeedback = async () => ({ success: false });
    assert.equal((await s.thumbDown()).success, false);
    assert.equal((await s.handlers.get('PLAYER:UNDO_FEEDBACK')({}, { trackToken: 'track-1' })).success, false);
    assert.equal(s.getCurrentState().feedback, 'thumbUp');
    assert.equal(s.getCurrentState().history[0].feedback, 'liked');
});

test('a failed thumb write does not change the track rating or history', async () => {
    const s = setup();
    s.seed([track()]);
    s.api.addFeedback = async () => ({ success: false });
    assert.equal((await s.thumbUp()).success, false);
    assert.equal(s.getCurrentState().feedback, null);
    assert.equal(s.getCurrentState().history[0].feedback, null);
});

test('undo uses a saved feedback ID and clears confirmed feedback in both track and history', async () => {
    const s = setup();
    s.seed([{ ...track(1), feedbackId: 'saved-feedback' }]);
    const result = await s.handlers.get('PLAYER:UNDO_FEEDBACK')({}, { trackToken: 'track-1' });
    assert.equal(result.success, true);
    assert.deepEqual(s.calls, [['deleteFeedback', 'saved-feedback']]);
    assert.equal(s.getCurrentState().feedback, null);
    assert.equal(s.getCurrentState().history[0].feedback, null);
});

test('an inherited thumb without an undo ID remains highlighted and is not re-added', async () => {
    const s = setup();
    s.seed([track(1)]);
    const result = await s.handlers.get('PLAYER:UNDO_FEEDBACK')({}, { trackToken: 'track-1' });
    assert.equal(result.success, false);
    assert.equal(s.getCurrentState().feedback, 'thumbUp');
    assert.deepEqual(s.calls, []);
});

test('thumbing a Recently Played song saves it without skipping or changing the current song', async () => {
    const s = setup();
    s.seed([track(0, 'past'), track(0, 'current'), track(0, 'next')]);
    await s.skipTrack();
    const sent = [];
    s.api.addFeedback = async (token, positive) => { sent.push([token, positive]); return { success: true, feedbackId: 'past-feedback' }; };
    const cmd = s.handlers.get('PLAYER:CMD');
    for (const [action, positive, feedback] of [['thumbUp', true, 'liked'], ['thumbDown', false, 'disliked']]) {
        assert.equal((await cmd({}, { action, value: 'past' })).success, true);
        assert.deepEqual(sent.at(-1), ['past', positive]);
        assert.equal(s.getCurrentState().history.find(h => h.trackToken === 'past').feedback, feedback);
        assert.equal(s.getCurrentState().trackToken, 'current', 'A past thumb never skips');
        assert.equal(s.getCurrentState().feedback, null, 'The playing song is unaffected');
    }
    assert.equal(s.getCurrentState().history.find(h => h.trackToken === 'current').feedback, null);
    // The saved thumb can be removed like any other, by its feedback ID.
    assert.equal((await s.handlers.get('PLAYER:UNDO_FEEDBACK')({}, { trackToken: 'past' })).success, true);
    assert.deepEqual(s.calls.at(-1), ['deleteFeedback', 'past-feedback']);
    assert.equal(s.getCurrentState().history.find(h => h.trackToken === 'past').feedback, null);
});

test('thumbing a history song twice in the same direction does not re-submit', async () => {
    const s = setup();
    s.seed([track(0, 'past'), track(0, 'current')]);
    await s.skipTrack();
    assert.equal((await s.thumbUp('past')).success, true);
    assert.equal((await s.thumbUp('past')).success, true);
    assert.equal(s.calls.filter(call => call[0] === 'addFeedback').length, 1);
});

test('a failed or unknown history thumb changes nothing', async () => {
    const s = setup();
    s.seed([track(0, 'past'), track(0, 'current')]);
    await s.skipTrack();
    s.api.addFeedback = async () => ({ success: false });
    assert.equal((await s.thumbUp('past')).success, false);
    assert.equal(s.getCurrentState().history.find(h => h.trackToken === 'past').feedback, null);
    assert.equal((await s.thumbDown('not-in-history')).success, false);
    assert.equal(s.getCurrentState().trackToken, 'current');
});

test('passing the current song token behaves like the normal thumb, including the skip', async () => {
    const s = setup();
    s.seed([track(0, 'current'), track(0, 'next')]);
    assert.equal((await s.thumbDown('current')).success, true);
    assert.equal(s.getCurrentState().trackToken, 'next');
    assert.equal(s.getCurrentState().history.find(h => h.trackToken === 'current').feedback, 'disliked');
});

test('volume settings IPC only answers the app window and validates its inputs', async () => {
    const saved = [];
    const s = setup({
        getVolumeSettings: () => ({ volume: 42 }),
        setVolume: volume => saved.push(['volume', volume])
    });
    const app = { sender: s.window.webContents };
    const stranger = { sender: {} };
    const call = (name, event, ...args) => s.handlers.get(name)(event, ...args);
    assert.deepEqual({ ...await call('SETTINGS:GET_VOLUME', app) }, { volume: 42 });
    assert.equal(await call('SETTINGS:GET_VOLUME', stranger), null);
    assert.equal(s.handlers.has('SETTINGS:SET_REMEMBER_VOLUME'), false, 'Volume memory cannot be disabled');
    assert.equal(await call('SETTINGS:SAVE_VOLUME', app, 61), true);
    assert.equal(await call('SETTINGS:SAVE_VOLUME', app, '61'), false);
    assert.equal(await call('SETTINGS:SAVE_VOLUME', app, NaN), false);
    assert.equal(await call('SETTINGS:SAVE_VOLUME', app, Infinity), false);
    assert.equal(await call('SETTINGS:SAVE_VOLUME', app, 0), true);
    assert.equal(await call('SETTINGS:SAVE_VOLUME', stranger, 61), false);
    assert.deepEqual(saved, [['volume', 61], ['volume', 0]]);
});

test('a profile lock reports unsaved settings, blocks new sharing and still stops Discord immediately', () => {
    const s = setup({
        setLegacyMiniplayer: () => false, getLegacyMiniplayer: () => true,
        setVolume: () => false, setDiscordEnabled: () => false
    });
    const applied = [];
    s.seedDiscord({ configured: true, setPlayerState() {}, setEnabled(enabled) {
        applied.push(enabled);
        return { enabled };
    } });
    const call = (name, value) => s.handlers.get(name)({ sender: s.window.webContents }, value);
    assert.equal(call('DISCORD:SET_ENABLED', true), null);
    assert.equal(call('DISCORD:SET_ENABLED', false).enabled, false);
    assert.deepEqual(applied, [false]);
    assert.equal(call('SETTINGS:SET_LEGACY_MINIPLAYER', true), true);
    assert.equal(call('SETTINGS:SAVE_VOLUME', 30), false);
    const warnings = s.messages.filter(m => m.name === 'UI:ERROR' && m.data.preferenceUnsaved);
    assert.equal(warnings.length, 3);
    assert.match(warnings[0].data.message, /Discord/);
    assert.match(warnings[1].data.message, /miniplayer/);
    assert.match(warnings[2].data.message, /volume/);
});

test('legacy miniplayer IPC only answers the app window and accepts only booleans', async () => {
    let stored = false;
    const s = setup({
        getLegacyMiniplayer: () => stored,
        setLegacyMiniplayer: enabled => { stored = enabled; }
    });
    const app = { sender: s.window.webContents };
    const stranger = { sender: {} };
    const call = (name, event, ...args) => s.handlers.get(name)(event, ...args);
    assert.equal(await call('SETTINGS:GET_LEGACY_MINIPLAYER', app), false);
    assert.equal(await call('SETTINGS:GET_LEGACY_MINIPLAYER', stranger), null);
    assert.equal(await call('SETTINGS:SET_LEGACY_MINIPLAYER', app, true), true);
    assert.equal(await call('SETTINGS:SET_LEGACY_MINIPLAYER', app, 'false'), null);
    assert.equal(await call('SETTINGS:SET_LEGACY_MINIPLAYER', app, 0), null);
    assert.equal(await call('SETTINGS:SET_LEGACY_MINIPLAYER', stranger, false), null);
    assert.equal(stored, true, 'Rejected requests change nothing');
    assert.equal(await call('SETTINGS:SET_LEGACY_MINIPLAYER', app, false), false);
});

function miniWindow(s) {
    const log = [];
    const state = { bounds: { x: 10, y: 20, width: 1200, height: 800 } };
    Object.assign(s.window, {
        getBounds: () => state.bounds, getMaximumSize: () => [0, 0],
        setBounds: value => { state.bounds = { ...value }; log.push(['bounds', { ...value }]); },
        setMenuBarVisibility() {}, setAutoHideMenuBar() {}, setResizable: value => log.push(['resizable', value]),
        setAlwaysOnTop: (...args) => log.push(['onTop', ...args]),
        setMinimumSize: (...size) => log.push(['min', ...size]),
        setMaximumSize: (...size) => log.push(['max', ...size]),
        setSize: (width, height) => { state.bounds = { ...state.bounds, width, height }; log.push(['size', width, height]); }
    });
    return { log, state, toggle: () => s.handlers.get('WINDOW:TOGGLE_MINI')({}) };
}

for (const layout of ['full', 'wide', 'classic']) {
    test(`renderer initialization restores the active ${layout} window layout before sign-in`, async () => {
        let legacy = layout === 'classic';
        const s = setup({
            getLegacyMiniplayer: () => legacy,
            getCredentials: () => ({ email: 'fixture@example.invalid', password: 'fixture' })
        });
        const { log, state, toggle } = miniWindow(s);
        const fullBounds = { ...state.bounds };
        if (layout !== 'full') await toggle();
        const activeBounds = { ...state.bounds };
        legacy = !legacy; // A changed preference must not reinterpret an already-open mini player.

        for (let reload = 0; reload < 2; reload++) {
            const { promise, resolve: finishLogin } = Promise.withResolvers();
            s.api.login = () => promise;
            s.messages.length = 0;
            log.length = 0;
            const initialized = s.handlers.get('APP:INIT')({ sender: s.window.webContents });
            try {
                assert.equal(s.messages[0]?.name, 'UI:MINI_MODE', 'Restore the native layout before waiting for sign-in');
                assert.deepEqual(JSON.parse(JSON.stringify(s.messages[0])), {
                    name: 'UI:MINI_MODE', data: { isMini: layout !== 'full', legacy: layout === 'classic' }
                }, 'Send the actual native layout before authentication can delay or fail');
                assert.deepEqual(state.bounds, activeBounds, 'Restoring the UI must not resize or toggle the native window');
                assert.deepEqual(log, [], 'Keep the original full-window bounds and constraints intact');
            } finally {
                finishLogin({ success: false, error: 'Fixture offline' });
                await initialized;
            }
        }
        if (layout !== 'full') {
            assert.deepEqual({ ...await toggle() }, { isMini: false, legacy: false });
            assert.deepEqual(state.bounds, fullBounds, 'One click still expands to the original full window after repeated reloads');
        }
    });
}

test('toggling the mini player sizes the window for the classic or wide layout and restores it', async () => {
    let legacy = true;
    const saved = [];
    const s = setup({ getLegacyMiniplayer: () => legacy, setClassicMiniBounds: bounds => saved.push({ ...bounds }) });
    const { log, state, toggle } = miniWindow(s);
    const miniMessages = () => s.messages.filter(m => m.name === 'UI:MINI_MODE').map(m => ({ ...m.data }));
    const fullBounds = { ...state.bounds };

    assert.deepEqual({ ...await toggle() }, { isMini: true, legacy: true });
    assert.deepEqual(log.filter(c => ['min', 'size'].includes(c[0])), [['min', 280, 500]]);
    assert.deepEqual(log.find(c => c[0] === 'bounds')[1], { x: 10, y: 20, width: 280, height: 500 },
        'The first time it opens from the full player\u2019s top-left corner');
    const max = log.find(c => c[0] === 'max');
    assert.deepEqual(max, ['max', 280, 500], 'The classic player keeps its compact dimensions');
    assert.deepEqual(log.find(c => c[0] === 'resizable'), ['resizable', true], 'Native constraints remain active');
    assert.ok(log.some(c => c[0] === 'onTop' && c[1] === true), 'Stays on top like the wide mini player');

    log.length = 0;
    legacy = false; // The saved setting is read when entering, so leaving is unaffected by it.
    state.bounds = { x: 33, y: 44, width: 280, height: 500 }; // Where the classic player was left
    assert.deepEqual({ ...await toggle() }, { isMini: false, legacy: false });
    assert.deepEqual(saved, [{ x: 33, y: 44, width: 280, height: 500 }], 'Its position is remembered on the way out');
    assert.deepEqual(log.find(c => c[0] === 'resizable'), ['resizable', true], 'The full player remains resizable');
    assert.ok(log.some(c => c[0] === 'min' && c[1] === 900 && c[2] === 600), 'Full player minimum restored');
    assert.deepEqual(log.find(c => c[0] === 'bounds')[1], fullBounds, 'Original full player bounds restored');

    log.length = 0;
    assert.deepEqual({ ...await toggle() }, { isMini: true, legacy: false });
    assert.deepEqual(log.filter(c => ['min', 'max', 'size'].includes(c[0])), [['min', 540, 72], ['max', 900, 72], ['size', 540, 72]]);
    assert.deepEqual(log.find(c => c[0] === 'resizable'), ['resizable', true], 'The wide mini player remains resizable');
    assert.equal(log.some(c => c[0] === 'bounds'), false, 'The wide mini player still keeps the full player\u2019s corner');
    await toggle();
    assert.equal(saved.length, 1, 'The wide mini player never overwrites the classic player\u2019s remembered spot');
    assert.deepEqual(miniMessages(), [{ isMini: true, legacy: true }, { isMini: false, legacy: false },
        { isMini: true, legacy: false }, { isMini: false, legacy: false }]);
});

test('wide mini returns to its own monitor and width after expanding, switching layouts or restarting', async () => {
    let legacy = false, wide = null, classic = null;
    const config = {
        getLegacyMiniplayer: () => legacy,
        getWideMiniBounds: () => wide, setWideMiniBounds: value => { wide = { ...value }; },
        getClassicMiniBounds: () => classic, setClassicMiniBounds: value => { classic = { ...value }; }
    };
    const primary = { x: 0, y: 0, width: 1920, height: 1040 };
    const left = { x: -1600, y: -200, width: 1600, height: 900 };
    const start = () => {
        const s = setup(config);
        s.electron.screen.getDisplayMatching = rect => ({ workArea: rect.x < 0 ? left : primary });
        return { ...miniWindow(s), s };
    };
    const { state, toggle } = start();
    const full = { ...state.bounds };
    await toggle();
    const moved = { x: -1580, y: -180, width: 750, height: 72 };
    state.bounds = { ...moved };
    // Expand immediately, before the delayed move/resize save runs.
    await toggle();
    assert.deepEqual(state.bounds, full);
    assert.deepEqual(wide, moved);
    await toggle();
    assert.deepEqual(state.bounds, moved);
    await toggle();
    legacy = true;
    await toggle();
    state.bounds = { x: 150, y: 80, width: 280, height: 500 };
    await toggle();
    legacy = false;
    const reopened = start();
    await reopened.toggle();
    assert.deepEqual(reopened.state.bounds, moved);
    assert.deepEqual(classic, { x: 150, y: 80, width: 280, height: 500 });
    reopened.s.electron.screen.getDisplayMatching = () => ({ workArea: primary });
    reopened.s.saveMiniBoundsNow();
    assert.deepEqual(reopened.state.bounds, { x: 0, y: 0, width: 750, height: 72 });
    reopened.s.electron.screen.getDisplayMatching = () => ({ workArea: { ...primary, width: 700 } });
    reopened.s.saveMiniBoundsNow();
    assert.equal(reopened.state.bounds.width, 700, 'Fits a narrower work area after a scale change');
    await reopened.toggle();
    assert.deepEqual(reopened.state.bounds, full);
});

test('wide mini clamps old dimensions and positions to the available work area', async () => {
    for (const [width, expected] of [[200, 540], [4000, 900]]) {
        const s = setup({ getLegacyMiniplayer: () => false,
            getWideMiniBounds: () => ({ x: 3900, y: 3000, width, height: 600 }) });
        const { state, toggle } = miniWindow(s);
        await toggle();
        assert.deepEqual(state.bounds, { x: 1920 - expected, y: 1008, width: expected, height: 72 });
        await toggle();
    }
});

test('the classic mini player reopens where it was left, kept fully on screen', async () => {
    const remembered = { value: { x: 300, y: 200, width: 400, height: 700 } };
    const s = setup({ getLegacyMiniplayer: () => true, getClassicMiniBounds: () => remembered.value });
    const { log, toggle } = miniWindow(s);
    const opened = async () => {
        log.length = 0;
        await toggle();
        const bounds = log.find(c => c[0] === 'bounds')[1];
        await toggle();
        return bounds;
    };
    assert.deepEqual(await opened(), { x: 300, y: 200, width: 280, height: 500 }, 'Position comes back; an old enlarged size does not');
    // A monitor that was unplugged, or a layout change, must not strand it off screen (display is 1920x1080).
    remembered.value = { x: 5000, y: 4000, width: 400, height: 700 };
    assert.deepEqual(await opened(), { x: 1640, y: 580, width: 280, height: 500 }, 'Pulled back inside the display');
    remembered.value = { x: -900, y: -700, width: 400, height: 700 };
    assert.deepEqual(await opened(), { x: 0, y: 0, width: 280, height: 500 });
    // Restore the same compact size regardless of dimensions saved by an older version.
    remembered.value = { x: 50, y: 60, width: 100, height: 100 };
    assert.deepEqual(await opened(), { x: 50, y: 60, width: 280, height: 500 });
    remembered.value = { x: 0, y: 0, width: 3000, height: 3000 };
    assert.deepEqual(await opened(), { x: 0, y: 0, width: 280, height: 500 });
});

for (const legacy of [false, true]) {
    test(`${legacy ? 'classic' : 'wide'} mini player returns inside every screen edge after moving`, async () => {
        const saved = [];
        const s = setup({ getLegacyMiniplayer: () => legacy, setClassicMiniBounds: bounds => saved.push({ ...bounds }) });
        const { state, toggle } = miniWindow(s);
        const fullBounds = { ...state.bounds };
        await toggle();
        const { width, height } = state.bounds;
        for (const [x, y, expectedX, expectedY] of [
            [-80, 200, 0, 200],
            [1920 - width + 80, 200, 1920 - width, 200],
            [100, -50, 100, 0],
            [100, 1080 - height + 50, 100, 1080 - height],
            [-900, -700, 0, 0]
        ]) {
            state.bounds = { x, y, width, height };
            s.endMiniPlayerMove();
            assert.deepEqual(state.bounds, { x: expectedX, y: expectedY, width, height });
            if (legacy) assert.deepEqual(saved.at(-1), state.bounds, 'Only the corrected position is saved');
        }
        await toggle();
        assert.deepEqual(state.bounds, fullBounds, 'Returning to the full player restores its original bounds');
        if (!legacy) assert.deepEqual(saved, [], 'The wide player does not overwrite the classic position');
    });
}

test('mini players can move between monitors and keep valid negative coordinates', async () => {
    const s = setup({ getLegacyMiniplayer: () => false });
    const { state, toggle } = miniWindow(s);
    const left = { x: -1600, y: -200, width: 1600, height: 900 };
    const primary = { x: 0, y: 0, width: 1920, height: 1040 };
    s.electron.screen.getDisplayMatching = bounds => ({ workArea: bounds.x + bounds.width / 2 < 0 ? left : primary });
    await toggle();
    for (const [x, y, expectedX, expectedY] of [
        [-600, -120, -600, -120],
        [-1800, -240, -1600, -200],
        [-600, 680, -600, 628],
        [100, 100, 100, 100],
        [100, 1000, 100, 968]
    ]) {
        state.bounds = { ...state.bounds, x, y };
        s.beginMiniPlayerMove();
        s.scheduleMiniBoundsSave();
        assert.equal(state.bounds.x, x, 'Dragging to another display is not interrupted');
        s.endMiniPlayerMove();
        assert.deepEqual(state.bounds, { x: expectedX, y: expectedY, width: 540, height: 72 });
    }
    await toggle();
});

for (const legacy of [true, false]) {
    test(`expanding the ${legacy ? 'classic' : 'wide'} mini player recovers a disconnected full display`, async () => {
        const s = setup({ getLegacyMiniplayer: () => legacy });
        const { toggle, state } = miniWindow(s);
        const left = { x: -1600, y: -200, width: 1600, height: 1000 };
        const primary = { x: 0, y: 30, width: 1024, height: 700 };
        const full = { x: -1500, y: -100, width: 1200, height: 800 };
        let connected = true;
        s.electron.screen.getDisplayMatching = rect => ({ workArea: connected && rect.x < 0 ? left : primary });
        state.bounds = { ...full };
        for (const attached of [true, false]) {
            await toggle();
            state.bounds = { ...state.bounds, x: 80, y: 90 };
            connected = attached;
            s.saveMiniBoundsNow();
            await toggle();
            assert.deepEqual(state.bounds, attached ? full : primary);
        }
        state.bounds = { ...full, x: -120, y: 80 };
        await toggle();
        await toggle();
        assert.deepEqual(state.bounds, { ...full, x: -120, y: 80 }, 'A reachable title bar preserves intentional placement');
    });
}

test('screen correction waits for drag release or a settled move and never moves the full player', async () => {
    const pending = new Map();
    let nextTimer = 0;
    const timers = {
        setTimeout: (callback, delay) => { pending.set(++nextTimer, { callback, delay }); return nextTimer; },
        clearTimeout: id => pending.delete(id)
    };
    const s = setup({ getLegacyMiniplayer: () => false }, timers);
    const { state, toggle } = miniWindow(s);
    const fullBounds = { ...state.bounds };
    await toggle();
    state.bounds.x = -80;
    s.scheduleMiniBoundsSave();
    assert.equal(pending.size, 1);
    s.beginMiniPlayerMove();
    assert.equal(pending.size, 0, 'Starting a Windows drag cancels the earlier deadline');
    s.scheduleMiniBoundsSave();
    assert.equal(pending.size, 0, 'A held drag cannot trigger a correction');
    s.endMiniPlayerMove();
    assert.equal(state.bounds.x, 0, 'Release applies the correction immediately');

    state.bounds.x = -50;
    s.scheduleMiniBoundsSave();
    s.scheduleMiniBoundsSave();
    assert.equal(pending.size, 1, 'Other platforms use one debounced correction');
    const timer = [...pending.values()][0];
    assert.equal(timer.delay, 400);
    assert.equal(state.bounds.x, -50, 'The window is not moved while events are still arriving');
    timer.callback();
    assert.equal(state.bounds.x, 0);
    assert.equal(pending.size, 0);

    s.scheduleMiniBoundsSave();
    const lateCallback = [...pending.values()][0].callback;
    await toggle();
    assert.equal(pending.size, 0, 'Leaving mini mode cancels the pending correction');
    state.bounds = { ...fullBounds, x: -300, y: -50 };
    lateCallback();
    assert.deepEqual(state.bounds, { ...fullBounds, x: -300, y: -50 });
});

function catalogPlayer(config, timers) {
    const s = setup(config, timers);
    s.api.hasPremiumAccess = () => true;
    const ids = ['TR:21', 'TR:22'];
    function song(id) {
        return { ...track(0, id), catalogId: id, sourceIndex: ids.indexOf(id), interactions: ['SKIP', 'PREVIOUS', 'SEEK'] };
    }
    s.api.catalog = {
        selection: async id => ({ albumId: 'AL:1', ids: id.startsWith('AL:') ? ids : [id] }),
        start: async (selection, index) => song(selection.ids[index]),
        current: async (selection, index) => song(selection.ids[index]),
        event: async (selection, item, action, elapsed, isCurrent, next) => {
            s.calls.push([action, item.catalogId, elapsed]);
            if (next !== undefined) return song(selection.ids[next]);
        }
    };
    const sender = { sender: s.window.webContents };
    s.select = uri => s.handlers.get('NAV:PLAY_URI')(sender, uri);
    s.command = (action, value) => s.handlers.get('PLAYER:CMD')(sender, { action, value });
    s.position = elapsed => ({ trackToken: s.getCurrentState().trackToken, playbackGeneration: s.getCurrentState().playbackGeneration, elapsed });
    return s;
}

test('artist lookup uses the current Premium song and leaves playback and global Search untouched', async () => {
    const s = catalogPlayer();
    const sender = { sender: s.window.webContents };
    const playing = s.handlers.get('CONTENT:PLAYING_ARTISTS');
    const find = s.handlers.get('CONTENT:FIND_ARTISTS');
    const song = { ...track(), artistName: 'A', musicId: 'S42' };
    const artists = [{ id: 'AR:1', type: 'artist', name: 'A' }];
    const calls = [];
    s.api.catalog.playingArtists = async (item, id, current) => {
        assert.equal(item, song);
        assert.ok(current());
        calls.push(id);
        return { artists };
    };
    s.api.catalog.findArtists = async query => { calls.push(query); return artists; };
    s.seed([song]);
    const before = s.getCurrentState();
    assert.equal((await playing(sender, 'stale')).artists.length, 0);
    assert.equal((await playing({}, song.trackToken)).artists.length, 0);
    assert.equal((await find({}, 'A')).artists.length, 0);
    assert.equal((await find(sender, {})).artists.length, 0);
    assert.equal((await find(sender, '  ')).artists.length, 0);
    s.api.hasPremiumAccess = () => false;
    assert.equal((await playing(sender, song.trackToken)).artists.length, 0);
    assert.equal((await find(sender, 'A')).artists.length, 0);
    s.api.hasPremiumAccess = () => true;
    assert.equal((await playing(sender, song.trackToken)).artists, artists);
    assert.equal((await find(sender, ' A ')).artists, artists);
    assert.deepEqual(calls, ['TR:42', 'A']);
    assert.deepEqual(s.getCurrentState(), before);
    assert.equal(s.messages.length, 0);
    s.api.catalog.findArtists = async () => { throw new Error('private response'); };
    const failure = await find(sender, 'A');
    assert.match(failure.error, /Try again/);
    assert.doesNotMatch(failure.error, /private/);
});

test('recent artist lookup uses the requested play even for repeated tokens, without replay access', async () => {
    const s = catalogPlayer();
    const sender = { sender: s.window.webContents };
    const lookup = s.handlers.get('CONTENT:RECENT_ARTISTS');
    const requests = [];
    s.api.catalog.playingArtists = async (credit, id, current) => {
        assert.ok(current());
        requests.push([credit.artistName, id, Array.from(credit.artists, a => a.id)]);
        return { artists: credit.artists };
    };
    s.seed([{ ...track(0, 'same'), artistName: 'Band & Co', artistId: 'AR:1', musicId: 'S42' }]);
    s.seed([{ ...track(0, 'ad'), artistName: 'Sponsor', isAd: true }]);
    s.seed([{ ...track(0, 'same'), artistName: 'A feat. B', catalogId: 'TR:2',
        artists: [{ name: 'A', pandoraId: 'AR:2' }], featuredArtists: [{ name: 'B', artistId: 'AR:3' }] }]);
    s.seed([{ ...track(0, 'live'), artistName: 'Current' }]);
    const before = s.getCurrentState();
    const [first, ad, collab, live] = before.history;
    assert.equal(first.replay, undefined);
    assert.equal(ad.artistRef, undefined);
    assert.notEqual(first.artistRef, collab.artistRef);
    assert.doesNotMatch(JSON.stringify(before.history), /audioURL|AR:3/);
    for (const invalid of [null, 'same', {}, -1, live.artistRef]) {
        assert.equal((await lookup(sender, invalid)).artists.length, 0);
    }
    await lookup({}, first.artistRef);
    s.api.hasPremiumAccess = () => false;
    await lookup(sender, first.artistRef);
    s.api.hasPremiumAccess = () => true;
    assert.deepEqual(requests, []);
    await lookup(sender, collab.artistRef);
    await lookup(sender, first.artistRef);
    assert.deepEqual(requests, [['A feat. B', 'TR:2', ['AR:2', 'AR:3']], ['Band & Co', 'TR:42', ['AR:1']]]);
    assert.deepEqual(s.getCurrentState(), before);
    assert.equal(s.messages.length, 0);
});

test('a pending recent artist stays tied to its row until it ages out or the account changes', async () => {
    for (const change of ['next', 'drop', 'logout']) {
        const s = catalogPlayer();
        const gate = Promise.withResolvers();
        s.api.catalog.playingArtists = () => gate.promise;
        s.seed([{ ...track(0, 'old'), artistName: 'Earlier' }]);
        s.seed([track(0, 'live')]);
        const ref = s.getCurrentState().history[0].artistRef;
        const pending = s.handlers.get('CONTENT:RECENT_ARTISTS')({ sender: s.window.webContents }, ref);
        if (change === 'logout') await s.handlers.get('AUTH:LOGOUT')();
        else for (let i = 0; i < (change === 'drop' ? 20 : 1); i++) s.seed([track(0, 'new-' + i)]);
        gate.resolve({ artists: [{ id: 'AR:1', name: 'Earlier' }] });
        assert.equal((await pending).artists.length, change === 'next' ? 1 : 0);
    }
});

test('a late artist lookup is discarded on track change, loss of access or sign-out', async () => {
    for (const change of ['next', 'access', 'logout']) {
        const s = catalogPlayer();
        const gate = Promise.withResolvers();
        let current;
        s.api.catalog.playingArtists = (item, id, isCurrent) => { current = isCurrent; return gate.promise; };
        const song = { ...track(), artistName: 'A' };
        s.seed([song]);
        const pending = s.handlers.get('CONTENT:PLAYING_ARTISTS')({ sender: s.window.webContents }, song.trackToken);
        assert.ok(current());
        if (change === 'next') s.seed([{ ...song, artistName: 'B' }]); // same token, different entry
        if (change === 'access') s.api.hasPremiumAccess = () => false;
        if (change === 'logout') await s.handlers.get('AUTH:LOGOUT')();
        assert.equal(current(), false);
        gate.resolve({ artists: [{ id: 'AR:1', name: 'A' }] });
        assert.equal((await pending).artists.length, 0);
    }
});

test('the tray accepts station Previous changes only for the current player and track', async () => {
    const s = setup();
    const reports = [];
    s.seedTray({ update() {}, setPrevious: value => reports.push(value) });
    s.playlists.push({ tracks: ['one', 'two', 'three', 'four'].map(token => ({ ...track(0, token), rights: ['allowReplay'] })) });
    await s.playStation('station-1');
    await s.skipTrack();
    const report = s.handlers.get('TRAY:PREVIOUS');
    const sender = { sender: s.window.webContents };
    const { trackToken, playbackGeneration } = s.getCurrentState();
    const second = { trackToken, playbackGeneration, previous: false };
    report({}, second);
    report(sender, { ...second, playbackGeneration: playbackGeneration - 1 });
    report(sender, second);
    report(sender, { ...second, previous: true });
    await s.skipTrack();
    report(sender, second);
    assert.deepEqual(reports, [false, true]);
});

test('tray album button reports are limited to the current player and track', async () => {
    const s = catalogPlayer();
    const reports = [];
    s.seedTray({ update() {}, setPrevious: previous => reports.push(previous) });
    const report = s.handlers.get('TRAY:PREVIOUS');
    const sender = { sender: s.window.webContents };
    await s.select('album:AL:1');
    await s.command('next', s.position(5));
    const second = { ...s.position(2), previous: true };
    report({}, second);
    report(sender, { ...second, previous: 'true' });
    report(sender, { ...second, playbackGeneration: second.playbackGeneration - 1 });
    report(sender, second);
    report(sender, { ...second, previous: false });
    await s.command('prev', s.position(1));
    report(sender, second);
    assert.deepEqual(reports, [true, false]);
});

test('a single search song plays exactly once, reports completion and never opens or refills a station', async () => {
    const s = catalogPlayer();
    await s.select('catalog-track:TR:22');
    const state = s.getCurrentState();
    assert.equal(state.trackToken, 'TR:22');
    assert.equal(state.stationId, null);
    assert.equal(state.catalogCanSkip, false);
    assert.equal(state.history[0].stationFeedback, false);
    assert.equal((await s.thumbUp()).success, false);
    assert.equal((await s.command('next', { ...s.position(20), natural: false })).success, false);
    await s.command('next', { ...s.position(180), natural: true });
    assert.equal(s.getCurrentState().isPlaying, false);
    assert.deepEqual(s.calls, [['ended', 'TR:22', 180]]);
    await s.command('play');
    assert.equal(s.getCurrentState().trackToken, 'TR:22');
    assert.equal(s.getCurrentState().isPlaying, true);
    assert.deepEqual(Array.from((await s.handlers.get('PLAYER:GET_MORE_TRACKS')()).tracks), []);
});

test('album transport preserves the selected order, pauses the active catalog item and returns to radio', async () => {
    const s = catalogPlayer();
    await s.select('album:AL:1');
    assert.equal(s.getCurrentState().catalogCanSkip, true);
    await s.command('pause', s.position(37));
    assert.deepEqual(s.calls.at(-1), ['pause', 'TR:21', 37]);
    await s.command('play');
    const resumed = s.messages.filter(m => m.data.resumePlayback).at(-1);
    assert.equal(resumed.data.resumeAt, 37);
    const old = s.position(181);
    await s.command('next', { ...old, natural: true });
    assert.equal(s.getCurrentState().trackToken, 'TR:22');
    await s.command('next', { ...old, natural: true });
    assert.equal(s.calls.filter(c => c[0] === 'ended').length, 1);
    await s.command('prev', s.position(1));
    assert.equal(s.getCurrentState().trackToken, 'TR:21');
    await s.command('next', s.position(18));
    await s.command('next', { ...s.position(180), natural: true });
    assert.equal(s.getCurrentState().isPlaying, false);
    const station = await s.select('station:station-2');
    assert.equal(station.stationId, 'station-2');
    assert.equal(station.onDemand, false);
    assert.equal(station.isPlaying, true);
});

test('Previous after a failed queue start restores album order without repeating the last track', async () => {
    for (const retry of [false, true]) {
        const s = catalogPlayer({ getAfterPlayback: () => 'stop' });
        const end = () => s.command('next', { ...s.position(180), natural: true });
        const select = s.api.catalog.selection;
        s.api.catalog.selection = async id => id === 'AL:1'
            ? { albumId: id, ids: ['TR:21', 'TR:22', 'TR:23'] } : select(id);
        await s.select('album:AL:1');
        await end();
        editQueue(s, 'add', 'TR:42');
        const start = s.api.catalog.start;
        s.api.catalog.start = async () => { throw new Error('Unavailable queue item'); };
        assert.equal((await end()).success, false);
        s.api.catalog.start = start;
        if (!retry) assert.equal(editQueue(s, 'remove', 'TR:42'), true);

        assert.equal((await s.command('prev', s.position(1))).success, true);
        const order = retry ? ['TR:21', 'TR:42', 'TR:22', 'TR:23'] : ['TR:21', 'TR:22', 'TR:23'];
        for (const token of order) {
            assert.equal(s.getCurrentState().trackToken, token);
            assert.equal(s.getCurrentState().isPlaying, true);
            await end();
        }
        assert.equal(s.getCurrentState().isPlaying, false);
        assert.equal(s.getCurrentState().queue.length, 0);
    }
});

test('Replay starts the finished album track again while Play restarts the album', async () => {
    const s = catalogPlayer({ getAfterPlayback: () => 'stop' });
    const end = () => s.command('next', { ...s.position(180), natural: true });
    await s.select('album:AL:1');
    const first = s.position(0);
    await end();
    assert.equal((await s.command('replayCurrent', s.position(20))).success, false, 'still playing');
    await end();
    const last = s.position(180);
    assert.equal(s.getCurrentState().trackEnded, true);
    assert.equal((await s.command('replayCurrent', first)).success, false, 'stale request');
    assert.equal((await s.command('replayCurrent', last)).success, true);
    assert.equal(s.getCurrentState().trackToken, 'TR:22');
    assert.equal(s.getCurrentState().isPlaying, true);
    assert.equal(s.getCurrentState().trackEnded, false);
    assert.equal(s.messages.at(-1).data.reloadAudio, true);
    assert.equal(s.messages.at(-1).data.resumeAt, 0);
    await end();
    assert.equal((await s.command('replayCurrent', last)).success, false, 'same token, older playback');
    await s.command('play');
    assert.equal(s.getCurrentState().trackToken, 'TR:21');
});

test('a finished recording without seek rights cannot be replayed through the renderer bridge', async () => {
    const s = catalogPlayer();
    const start = s.api.catalog.start;
    s.api.catalog.start = async (...args) => ({ ...await start(...args), interactions: [] });
    await s.select('catalog-track:TR:21');
    await s.command('next', { ...s.position(180), natural: true });
    assert.equal((await s.command('replayCurrent', s.position(180))).success, false);
    assert.equal(s.getCurrentState().isPlaying, false);
});

test('a slow catalog selection cannot take over after a newer station choice or logout', async () => {
    for (const cancel of ['station', 'logout']) {
        const s = catalogPlayer();
        let finish;
        s.api.catalog.start = () => new Promise(resolve => { finish = resolve; });
        const pending = s.select('catalog-track:TR:21');
        await tick();
        if (cancel === 'station') await s.select('station:station-2');
        else await s.handlers.get('AUTH:LOGOUT')();
        finish({ ...track(0, 'late'), catalogId: 'TR:21' });
        await pending;
        assert.equal(s.getCurrentState().onDemand, false);
        assert.notEqual(s.getCurrentState().trackToken, 'late');
    }
});

test('catalog read or playback denial keeps radio available and never creates a fallback station', async () => {
    const s = catalogPlayer();
    s.seed([track()]);
    s.api.catalog.selection = async () => { throw new Error('This track is unavailable.'); };
    const before = s.getCurrentState();
    await s.select('catalog-track:TR:21');
    assert.equal(s.getCurrentState().isPlaying, true);
    assert.equal(s.getCurrentState().playbackGeneration, before.playbackGeneration);
    s.api.catalog.selection = async () => ({ albumId: 'AL:1', ids: ['TR:21'] });
    s.api.catalog.start = async () => { throw new Error('Pandora did not grant on-demand playback.'); };
    await s.select('catalog-track:TR:21');
    assert.equal(s.getCurrentState().stationId, 'station-1');
    assert.equal(s.getCurrentState().isPlaying, false);
    assert.equal(s.messages.at(-2).data.message, 'Pandora did not grant on-demand playback.');
    assert.equal(s.started.length, 0);
});

test('refreshing expired catalog audio reloads the same track and honors a pause while waiting', async () => {
    const s = catalogPlayer();
    await s.select('album:AL:1');
    let finish;
    s.api.catalog.start = () => new Promise(resolve => { finish = resolve; });
    const recovering = s.handlers.get('PLAYER:RECOVER_AUDIO')({ sender: s.window.webContents }, s.position(12));
    await tick();
    await s.command('pause');
    finish({ ...track(0, 'renewed'), catalogId: 'TR:21', interactions: ['SEEK'] });
    await recovering;
    assert.equal(s.getCurrentState().isPlaying, false);
    assert.equal(s.getCurrentState().trackToken, 'renewed');
    assert.equal(s.messages.at(-1).data.resumeAt, 12);
});

test('only direct radio choices update Home, including after a retry or automatic album return', async () => {
    for (const mode of ['return', 'radio']) {
        const picks = [];
        const s = catalogPlayer({ getAfterPlayback: () => mode, getRememberedShuffle: () => null,
            rememberStationPlayed: id => picks.push(id) });
        s.api.getStations = async () => ['station-1', 'station-2', 'radio'].map(stationId => ({ stationId }));
        s.api.createStation = async () => ({ stationId: 'radio' });
        s.playlists.push({ tracks: [] });
        await s.select('station:station-2');
        await s.command('play');
        assert.equal(s.getCurrentState().isPlaying, true);
        assert.deepEqual(picks, ['station-2']);
        await s.select('album:AL:1');
        for (let i = 0; i < 2; i++) await s.command('next', { ...s.position(180), natural: true });
        assert.equal(s.getCurrentState().stationId, mode === 'radio' ? 'radio' : 'station-2');
        assert.deepEqual(picks, ['station-2']);
        await s.select('artist:AR:1');
        assert.deepEqual(picks, ['station-2', 'radio']);
    }
});

test('return to the selected station only at natural end of the last album song', async () => {
    const s = catalogPlayer({getAfterPlayback: () => 'return'});
    s.seed([track(0,'original')]);
    await s.select('album:AL:1');
    const end = () => s.command('next',{...s.position(100),natural:true});
    await end();
    assert.equal(s.getCurrentState().trackToken,'TR:22');
    await end();
    assert.equal(s.getCurrentState().stationId,'station-1');
    assert.equal(s.getCurrentState().isPlaying,true);
});

test('song radio after completion uses the last recording, never taking over a newer selection', async () => {
    for (const cancel of [false,true]) {
        const s = catalogPlayer({getAfterPlayback: () => 'radio',getRememberedShuffle: () => null});
        await s.select('catalog-track:TR:22');
        let finish;
        s.api.createStation = id => {
            assert.equal(id,'TR:22');
            return new Promise(resolve => { finish = resolve; });
        };
        s.api.getStations = async () => [{stationId:'radio'}];
        const end = s.command('next',{...s.position(123),natural:true});
        await tick();
        if (cancel) await s.select('station:station-2');
        finish({stationId:'radio'});
        await end;
        assert.equal(s.getCurrentState().stationId,cancel ? 'station-2' : 'radio');
    }
});

test('return to previous station restarts local shuffle after an on-demand song', async () => {
    const s = catalogPlayer({
        getAfterPlayback: () => 'return',
        getLocalMix: () => ({ mode: 'custom', ids: ['station-1', 'station-2'] })
    });
    s.api.getPlaylist = async id => ({ tracks: [track(0, id)] });
    await s.handlers.get('CONTENT:PLAY_SHUFFLE')();
    assert.equal(s.getCurrentState().isShuffle, true);
    await s.select('catalog-track:TR:21');
    assert.equal(s.getCurrentState().isShuffle, false);
    await s.command('next', { ...s.position(100), natural: true });
    assert.equal(s.getCurrentState().isShuffle, true);
    assert.ok(['station-1', 'station-2'].includes(s.getCurrentState().stationId));
    assert.equal(s.getCurrentState().isPlaying, true);
});

test('local shuffle cycles eligible stations without changing Pandora Shuffle, and manual selection ends it', async () => {
    const s = setup({getLocalMix: () => ({mode:'custom',ids:['station-1','station-2','missing']})});
    s.api.getPlaylist = async id => ({ tracks:[track(0,id),track(0,id+'-next')] });
    await s.handlers.get('CONTENT:PLAY_SHUFFLE')({});
    const first = s.getCurrentState().stationId;
    assert.equal(s.getCurrentState().isShuffle,true);
    await s.skipTrack();
    assert.notEqual(s.getCurrentState().stationId,first);
    await s.skipTrack();
    assert.equal(s.getCurrentState().stationId,first);
    await s.playStation('station-1');
    assert.equal(s.getCurrentState().isShuffle,false);
    await s.skipTrack();
    assert.equal(s.getCurrentState().trackToken,'station-1-next');
});

test('local Shuffle covers predict the next distinct stations without consuming the round or fetching playlists', async () => {
    for (const size of [1, 2, 3, 4, 6]) {
        const ids = Array.from({ length: size }, (_, i) => 'station-' + i);
        const s = setup({ getLocalMix: () => ({ mode: 'custom', ids }), getRememberedShuffle: () => null });
        s.api.getStations = async () => ids.map(stationId => ({ stationId }));
        await s.loadStations();
        let requests = 0;
        s.api.getPlaylist = async id => ({ tracks: [track(0, id + '-' + ++requests), track(0, id + '-next')] });
        await s.handlers.get('CONTENT:PLAY_SHUFFLE')();
        const played = [], previews = [];
        for (let i = 0; i < (size === 1 ? 1 : size * 3); i++) {
            if (i) await s.skipTrack();
            const { stationId, shuffleMix } = s.getCurrentState();
            played.push(stationId);
            previews.push([...shuffleMix.stationOrder]);
            assert.equal(shuffleMix.stationOrder[0], stationId);
            assert.equal(shuffleMix.stationOrder.length, Math.min(4, size));
            if (i) assert.notEqual(stationId, played[i - 1]);
            if ((i + 1) % size === 0) assert.deepEqual(new Set(played.slice(-size)), new Set(ids));
            await s.loadStations();
            assert.deepEqual(s.getCurrentState().shuffleMix.stationOrder, shuffleMix.stationOrder);
            assert.equal(requests, i + 1);
        }
        for (let i = 0; i < Math.min(played.length, 2 * size); i++) {
            assert.deepEqual(previews[i], [...new Set(played.slice(i))].slice(0, 4));
        }
    }
});

test('local mixes keep half a round between turns from the same station, including across previews', async () => {
    for (const size of [2, 3, 4, 5, 10, 11, 100]) {
        const ids = Array.from({ length: size }, (_, i) => 'station-' + i);
        const s = setup({ getLocalMix: () => ({ mode: 'custom', ids }), getRememberedShuffle: () => null });
        s.api.getStations = async () => ids.map(stationId => ({ stationId }));
        s.api.getPlaylist = async id => ({ tracks: [track(0, id)] });
        await s.loadStations();
        await s.handlers.get('CONTENT:PLAY_SHUFFLE')();
        const last = new Map();
        for (let round = 0; round < 5; round++) {
            const seen = new Set();
            for (let pos = 0; pos < size; pos++) {
                const turn = round * size + pos;
                if (turn) {
                    const expected = s.getCurrentState().shuffleMix.stationOrder[1];
                    await s.skipTrack();
                    assert.equal(s.getCurrentState().stationId, expected);
                }
                const id = s.getCurrentState().stationId;
                if (last.has(id)) {
                    assert.ok(turn - last.get(id) - 1 >= Math.floor(size / 2),
                        'Repeated ' + id + ' too early at turn ' + turn + ' of mix size ' + size);
                }
                seen.add(id);
                last.set(id, turn);
            }
            assert.deepEqual(seen, new Set(ids));
        }
    }
});

test('a one-station mix that regains eligible members delays the last station without losing it', async () => {
    const ids = ['a', 'b', 'c', 'd', 'e'];
    const s = setup({ getLocalMix: () => ({ mode: 'custom', ids }), getRememberedShuffle: () => null });
    let available = ['a'];
    s.api.getStations = async () => available.map(stationId => ({ stationId }));
    s.api.getPlaylist = async id => ({ tracks: [track(0, id)] });
    await s.loadStations();
    await s.handlers.get('CONTENT:PLAY_SHUFFLE')();
    assert.equal(s.getCurrentState().stationId, 'a');
    available = ids;
    await s.loadStations();
    const round = [];
    for (let i = 0; i < ids.length; i++) {
        await s.skipTrack();
        round.push(s.getCurrentState().stationId);
    }
    assert.deepEqual(new Set(round), new Set(ids));
    assert.ok(round.indexOf('a') >= 2);
});

test('a collection refresh replaces the removed station in the cover preview and in playback', async () => {
    const ids = ['station-1', 'station-2', 'station-3'];
    const s = setup({ getLocalMix: () => ({ mode: 'custom', ids }), getRememberedShuffle: () => null });
    let available = ids;
    s.api.getStations = async () => available.map(stationId => ({ stationId }));
    await s.loadStations();
    s.api.getPlaylist = async id => ({ tracks: [track(0, id), track(0, id + '-next')] });
    await s.handlers.get('CONTENT:PLAY_SHUFFLE')();
    await s.skipTrack();
    await s.skipTrack();
    const [current, removed, remaining] = s.getCurrentState().shuffleMix.stationOrder;
    available = ids.filter(id => id !== removed);
    await s.loadStations();
    assert.deepEqual([...s.getCurrentState().shuffleMix.stationOrder], [current, remaining]);
    await s.skipTrack();
    assert.equal(s.getCurrentState().stationId, remaining);
});

test('a confirmed removal retires a Shuffle preload before a slow, failed or stale collection refresh', async () => {
    for (const stale of [false, true]) {
        const ids = ['a', 'b', 'c'];
        const s = setup({ getLocalMix: () => ({ mode: 'custom', ids, smart: { preload: true } }), getRememberedShuffle: () => null });
        const event = { sender: s.window.webContents };
        const stations = ids.map(stationId => ({ stationId }));
        s.api.getStations = async () => stations;
        await s.loadStations();
        s.api.getPlaylist = async id => ({ tracks: [track(0, id)] });
        await s.handlers.get('CONTENT:PLAY_SHUFFLE')();
        const { trackToken, playbackGeneration, shuffleMix } = s.getCurrentState();
        const [, removed, remaining] = shuffleMix.stationOrder;
        const prepare = () => s.handlers.get('PLAYER:PREPARE_MIX')(event, { trackToken, playbackGeneration, remaining: 60 });
        const candidate = await prepare();
        assert.equal(candidate.stationId, removed);
        s.handlers.get('PLAYER:MIX_BUFFER')(event, candidate.id, true);
        await s.loadStations();
        assert.ok(!s.messages.at(-1).data.resetMixPreload, 'an unchanged refresh keeps the buffer');
        const refresh = Promise.withResolvers();
        s.api.removeStation = async () => true;
        s.api.getStations = () => refresh.promise;
        const deleting = s.handlers.get('CONTENT:REMOVE_STATION')(event, removed);
        await tick();
        assert.equal(s.getCurrentState().shuffleMix.stationOrder[1], remaining);
        assert.equal(s.messages.at(-1).data.resetMixPreload, true);
        const next = await prepare();
        assert.equal(next.stationId, remaining);
        s.handlers.get('PLAYER:MIX_BUFFER')(event, next.id, true);
        refresh.resolve(stale ? stations : null);
        assert.equal(await deleting, true);
        const collection = s.messages.findLast(m => m.name === 'UI:COLLECTION_DATA').data;
        assert.equal(collection.some(item => item.id === removed), false);
        await s.skipTrack();
        assert.equal(s.messages.at(-1).data.preparedId, next.id);
        assert.equal(s.getCurrentState().stationId, remaining);
    }
});

test('consecutive removals keep both stations out of Shuffle through stale reads and allow re-adding one', async () => {
    for (const firstRead of ['stale', 'failed']) {
        const ids = ['a', 'b', 'c'];
        const s = setup({ getRememberedShuffle: () => null, getLocalMix: () => ({
            mode: 'custom', ids, smart: { preload: true }
        }) });
        const event = { sender: s.window.webContents };
        const list = () => Array.from(s.messages.findLast(m => m.name === 'UI:COLLECTION_DATA').data, row => row.id);
        const remove = id => s.handlers.get('CONTENT:REMOVE_STATION')(event, id);
        const stale = async () => ids.map(stationId => ({ stationId }));
        s.api.getStations = stale;
        s.api.removeStation = async () => true;
        await s.loadStations();
        if (firstRead === 'failed') s.api.getStations = async () => null;
        assert.equal(await remove('a'), true);
        assert.deepEqual(list(), ['b', 'c']);
        s.api.getStations = stale;
        assert.equal(await remove('b'), true);
        assert.deepEqual(list(), ['c']);
        await s.handlers.get('CONTENT:PLAY_SHUFFLE')();
        assert.deepEqual(Array.from(s.getCurrentState().shuffleMix.stationOrder), ['c']);
        s.api.createStation = async () => ({ stationId: 'a' });
        await s.handlers.get('NAV:PLAY_URI')(event, 'artist:AR:1');
        assert.deepEqual(list(), ['a', 'c'], 'explicit re-add wins while b is still stale');
        s.api.getStations = async () => [{ stationId: 'a' }, { stationId: 'c' }];
        await s.loadStations();
        s.api.getStations = stale;
        await s.loadStations();
        assert.deepEqual(list(), ids, 'a later re-add on another device is visible once removal was observed');
    }
});

test('pending station removals are scoped to the current login', async () => {
    const s = setup({ getRememberedShuffle: () => null });
    s.api.getStations = async () => [{ stationId: 'station-1' }, { stationId: 'station-2' }];
    s.api.removeStation = async () => true;
    await s.handlers.get('CONTENT:REMOVE_STATION')({ sender: s.window.webContents }, 'station-1');
    await s.handlers.get('AUTH:LOGOUT')();
    s.api.login = async () => ({ success: true });
    await s.handlers.get('AUTH:LOGIN')({}, { username: 'another' });
    const rows = s.messages.findLast(m => m.name === 'UI:COLLECTION_DATA').data;
    assert.deepEqual(Array.from(rows, row => row.id), ['station-1', 'station-2']);
});

test('a collection request from before removal cannot restore the last member of an empty mix', async () => {
    for (const natural of [true, false]) {
        const s = setup({ getRememberedShuffle: () => null, getLocalMix: () => ({
            mode: 'custom', ids: ['station-1'], smart: { preload: true }
        }) });
        const event = { sender: s.window.webContents };
        await s.handlers.get('CONTENT:PLAY_SHUFFLE')();
        const old = Promise.withResolvers();
        s.api.getStations = () => old.promise;
        const pending = s.loadStations();
        s.api.removeStation = async () => true;
        s.api.getStations = async () => null;
        assert.equal(await s.handlers.get('CONTENT:REMOVE_STATION')(event, 'station-1'), true);
        old.resolve([{ stationId: 'station-1' }, { stationId: 'station-2' }]);
        await pending;
        const stations = s.messages.findLast(m => m.name === 'UI:COLLECTION_DATA').data;
        assert.deepEqual(Array.from(stations, station => station.id), ['station-2']);
        assert.equal(s.getCurrentState().isPlaying, true, 'removal leaves the current song alone');
        await s.handlers.get('PLAYER:CMD')(event, { action: 'next', value: { ...s.getCurrentState(), natural } });
        const state = s.messages.findLast(m => m.name === 'UI:PLAYER_STATE').data;
        assert.equal(state.pausePlayback, true);
        assert.equal(state.isPlaying, false);
        assert.equal(s.started.length, 1);
        assert.match(s.messages.findLast(m => m.name === 'UI:ERROR').data.message, /No stations left/);
        assert.equal(state.trackEnded, natural);
        if (natural) {
            await s.handlers.get('PLAYER:CMD')(event, { action: 'play' });
            assert.equal(s.getCurrentState().isPlaying, false, 'Play cannot restart a finished track from a removed station');
            assert.equal(s.calls.some(([action]) => action === 'resume'), false);
        }
    }
});

test('Play after an empty Shuffle response never retries a station removed before the retry', async () => {
    for (const size of [1, 2, 5]) {
        const ids = Array.from({ length: size }, (_, i) => 'station-' + i);
        const s = setup({ getRememberedShuffle: () => null,
            getLocalMix: () => ({ mode: 'custom', ids, smart: { preload: true } }) });
        const event = { sender: s.window.webContents };
        s.api.getStations = async () => ids.map(stationId => ({ stationId }));
        await s.loadStations();
        const reads = [];
        s.api.getPlaylist = async id => {
            reads.push(id);
            return reads.length === 1 ? { tracks: [], error: 'Offline' } : { tracks: [track(0, id)] };
        };
        await s.handlers.get('CONTENT:PLAY_SHUFFLE')();
        const { stationId, shuffleMix } = s.getCurrentState();
        const next = shuffleMix.stationOrder[1];
        s.api.removeStation = async () => true;
        assert.equal(await s.handlers.get('CONTENT:REMOVE_STATION')(event, stationId), true);
        const result = await s.handlers.get('PLAYER:CMD')(event, { action: 'play' });
        assert.equal(result.success, !!next);
        assert.deepEqual(reads, next ? [stationId, next] : [stationId]);
        assert.deepEqual(s.started, next ? [[next, next]] : []);
        if (!next) assert.match(s.messages.findLast(m => m.name === 'UI:ERROR').data.message, /No stations left/);
    }
});

test('a natural Shuffle handoff never starts a station removed while the next song is loading', async () => {
    for (const phase of ['pause', 'mode', 'playlist', 'only', 'remaining', 'paused']) {
        const ids = phase === 'only' ? ['a'] : phase === 'remaining' ? ['a', 'b'] : ['a', 'b', 'c'];
        const s = setup({ getLocalMix: () => ({ mode: 'custom', ids, smart: { preload: true } }), getRememberedShuffle: () => null });
        const invoke = (name, ...args) => s.handlers.get(name)({ sender: s.window.webContents }, ...args);
        s.api.getStations = async () => ids.map(stationId => ({ stationId }));
        await s.loadStations();
        let reads = 0;
        s.api.getPlaylist = async id => ({ tracks: [track(0, id + ++reads)] });
        await invoke('CONTENT:PLAY_SHUFFLE');
        const initial = s.getCurrentState();
        const [source, target, following] = initial.shuffleMix.stationOrder;
        const removed = target ?? source;
        if (target && phase !== 'playlist') {
            const slot = await invoke('PLAYER:PREPARE_MIX', { ...initial, remaining: 60 });
            assert.equal(slot.stationId, target);
            invoke('PLAYER:MIX_BUFFER', slot.id, true);
        }
        const wait = Promise.withResolvers();
        const method = phase === 'pause' ? 'playbackPaused' : phase === 'playlist' || phase === 'only' ? 'getPlaylist' : 'getStationModes';
        const read = s.api[method];
        s.api[method] = async (...args) => { await wait.promise; return read(...args); };
        const ending = invoke('PLAYER:CMD', { action: 'next', value: { ...initial, natural: true } });
        await tick();
        s.api.removeStation = async () => true;
        await invoke('CONTENT:REMOVE_STATION', removed);
        if (phase === 'paused') await s.pausePlayer();
        wait.resolve();
        await ending;
        const state = s.getCurrentState();
        assert.equal(state.stationLoading, false, phase);
        assert.equal(state.isPlaying, !['only', 'paused'].includes(phase), phase);
        if (target) assert.equal(state.stationId, following ?? source, phase);
        else assert.match(s.messages.findLast(m => m.name === 'UI:ERROR').data.message, /No stations left/);
        assert.deepEqual(s.started.map(([id]) => id), state.isPlaying ? [source, following ?? source] : [source], phase);
        assert.equal(s.messages.at(-1).data.preparedId, undefined, phase);
    }
});

test('Play rechecks an unstarted Shuffle station after Pause during a natural handoff', async () => {
    for (const timing of ['paused', 'resuming', 'empty', 'cancelled', 'already playing']) {
        const ids = ['a', 'b', 'c'];
        const s = setup({ getLocalMix: () => ({ mode: 'custom', ids, smart: { preload: true } }), getRememberedShuffle: () => null });
        const invoke = (name, ...args) => s.handlers.get(name)({ sender: s.window.webContents }, ...args);
        s.api.getStations = async () => ids.map(stationId => ({ stationId }));
        s.api.getPlaylist = async id => ({ tracks: [track(0, id)] });
        s.api.removeStation = async () => true;
        await s.loadStations();
        await invoke('CONTENT:PLAY_SHUFFLE');
        const initial = s.getCurrentState();
        const [first, target, following] = initial.shuffleMix.stationOrder;
        const slot = await invoke('PLAYER:PREPARE_MIX', { ...initial, remaining: 60 });
        invoke('PLAYER:MIX_BUFFER', slot.id, true);
        const handoff = invoke('PLAYER:CMD', { action: 'next', value: { ...initial, natural: true } });
        if (timing === 'already playing') await handoff;
        await s.pausePlayer();
        await handoff;
        assert.equal(s.getCurrentState().stationId, target);
        assert.equal(s.getCurrentState().isPlaying, false);
        const approval = Promise.withResolvers();
        s.api.playbackResumed = () => approval.promise;
        const play = timing !== 'paused' && s.resumePlayer();
        for (const id of timing === 'empty' ? ids : [target]) await invoke('CONTENT:REMOVE_STATION', id);
        if (timing === 'cancelled') await s.pausePlayer();
        approval.resolve({ success: true });
        const result = await (play || s.resumePlayer());
        const expected = timing === 'already playing' ? target : ['empty', 'cancelled'].includes(timing) ? null : following;
        assert.equal(result.success, !!expected, timing);
        assert.equal(s.getCurrentState().isPlaying, !!expected, timing);
        if (expected) assert.equal(s.getCurrentState().stationId, expected, timing);
        assert.deepEqual(s.started.map(([id]) => id), expected ? [first, expected] : [first], timing);
    }
});

test('losing the last unplayed member during a handoff cannot repeat the station that just ended', async () => {
    const ids = ['a', 'b', 'c'];
    const s = setup({ getLocalMix: () => ({ mode: 'custom', ids }), getRememberedShuffle: () => null });
    const event = { sender: s.window.webContents };
    s.api.getStations = async () => ids.map(stationId => ({ stationId }));
    await s.loadStations();
    s.api.getPlaylist = async id => ({ tracks: [track(0, id)] });
    await s.handlers.get('CONTENT:PLAY_SHUFFLE')();
    const first = s.getCurrentState().stationId;
    await s.skipTrack();
    const [second, last] = s.getCurrentState().shuffleMix.stationOrder;
    const pause = Promise.withResolvers();
    s.api.playbackPaused = () => pause.promise;
    const ending = s.skipTrack();
    s.api.removeStation = async () => true;
    await s.handlers.get('CONTENT:REMOVE_STATION')(event, last);
    pause.resolve();
    await ending;
    await s.skipTrack();
    assert.deepEqual(s.started.map(([id]) => id), [first, second, first, second]);
});

test('losing a preloaded first turn in a new round cannot repeat the just-finished station', async () => {
    const ids = ['a', 'b', 'c'];
    // The first round ends on a. The next round initially offers c, a, b.
    const s = setup({ getLocalMix: () => ({ mode: 'custom', ids, smart: { preload: true } }),
        getRememberedShuffle: () => null }, {
        setTimeout, clearTimeout, Math: Object.assign(Object.create(Math), { random: () => 0.9 })
    });
    const invoke = (name, ...args) => s.handlers.get(name)({ sender: s.window.webContents }, ...args);
    s.api.getStations = async () => ids.map(stationId => ({ stationId }));
    s.api.getPlaylist = async id => ({ tracks: [track(0, id)] });
    await s.loadStations();
    await invoke('CONTENT:PLAY_SHUFFLE');
    await s.skipTrack();
    await s.skipTrack();
    const before = s.getCurrentState();
    assert.equal(before.stationId, 'a');
    const slot = await invoke('PLAYER:PREPARE_MIX', { ...before, remaining: 60 });
    assert.equal(slot.stationId, 'c');
    assert.equal(invoke('PLAYER:MIX_BUFFER', slot.id, true), true);
    const pause = Promise.withResolvers();
    s.api.playbackPaused = () => pause.promise;
    const ending = invoke('PLAYER:CMD', { action: 'next', value: { ...before, natural: true } });
    await tick();
    s.api.removeStation = async () => true;
    await invoke('CONTENT:REMOVE_STATION', 'c');
    pause.resolve();
    await ending;
    assert.equal(s.messages.at(-1).data.preparedId, undefined);
    assert.equal(s.getCurrentState().stationId, 'b');
    await s.skipTrack();
    assert.deepEqual(s.started.map(([id]) => id), ['c', 'b', 'a', 'b', 'a']);
});

test('a removed station cannot strand audio recovery or override a newer pause or station choice', async () => {
    for (const action of ['recover', 'pause', 'choose', 'empty']) {
        const ids = action === 'empty' ? ['a'] : ['a', 'b', 'c'];
        const s = setup({ getLocalMix: () => ({ mode: 'custom', ids }), getRememberedShuffle: () => null });
        const event = { sender: s.window.webContents };
        s.api.getStations = async () => [...ids, 'other'].map(stationId => ({ stationId }));
        await s.loadStations();
        const wait = Promise.withResolvers();
        s.api.getPlaylist = async (id, start) => start ? { tracks: [track(0, id)] } : wait.promise;
        await s.handlers.get('CONTENT:PLAY_SHUFFLE')();
        const [first, second] = s.getCurrentState().shuffleMix.stationOrder;
        const recovery = recoverAudio(s);
        s.api.removeStation = async () => true;
        await s.handlers.get('CONTENT:REMOVE_STATION')(event, first);
        if (action === 'pause') await s.pausePlayer();
        if (action === 'choose') await s.playStation('other');
        wait.resolve({ tracks: [track(0, 'retired')] });
        assert.equal((await recovery).success, action === 'recover', action);
        const next = action === 'choose' ? 'other' : action === 'recover' ? second : null;
        assert.equal(s.getCurrentState().isPlaying, !!next, action);
        assert.equal(s.getCurrentState().stationLoading, false, action);
        assert.deepEqual(s.started, next ? [[first, first], [next, next]] : [[first, first]], action);
        if (action === 'recover') {
            const generation = s.getCurrentState().playbackGeneration;
            assert.equal(s.messages.find(m => m.data.playbackGeneration === generation).data.audioRecovery, true);
        }
    }
});

test('an approved takeover follows the remaining mix if a station becomes ineligible during the request', async () => {
    const ids = ['a', 'b', 'c'];
    const s = setup({ getLocalMix: () => ({ mode: 'custom', ids, smart: { preload: true } }), getRememberedShuffle: () => null });
    let retired = null;
    s.api.getStations = async () => ids.map(stationId => ({ stationId, canShuffleStation: stationId !== retired }));
    await s.loadStations();
    s.api.getPlaylist = async id => ({ tracks: [track(0, id)] });
    await s.handlers.get('CONTENT:PLAY_SHUFFLE')();
    const [first, second, third] = s.getCurrentState().shuffleMix.stationOrder;
    const wait = Promise.withResolvers();
    const modes = s.api.getStationModes;
    s.api.getStationModes = async (...args) => { await wait.promise; return modes(...args); };
    const prompt = s.showStreamConflict(first);
    s.prompts[0].choose(true);
    await tick();
    retired = first;
    await s.loadStations();
    wait.resolve();
    await prompt;
    const state = s.getCurrentState();
    assert.equal(state.stationId, second);
    assert.equal(state.trackToken, second);
    assert.equal(state.streamBlocked, false);
    assert.equal(state.shuffleMix.stationOrder[1], third);
    assert.deepEqual(s.started, [[first, first], [second, second]]);
    assert.deepEqual(s.calls.filter(([action]) => action === 'resume'), [['resume', true]]);
});

test('changing the following station leaves the current handoff alone', async () => {
    const ids = ['a', 'b', 'c'];
    const s = setup({ getLocalMix: () => ({ mode: 'custom', ids, smart: { preload: true } }), getRememberedShuffle: () => null });
    const event = { sender: s.window.webContents };
    s.api.getStations = async () => ids.map(stationId => ({ stationId }));
    await s.loadStations();
    s.api.getPlaylist = async id => ({ tracks: [track(0, id)] });
    await s.handlers.get('CONTENT:PLAY_SHUFFLE')();
    const { trackToken, playbackGeneration, shuffleMix } = s.getCurrentState();
    const candidate = await s.handlers.get('PLAYER:PREPARE_MIX')(event, { trackToken, playbackGeneration, remaining: 30 });
    s.handlers.get('PLAYER:MIX_BUFFER')(event, candidate.id, true);
    const pause = Promise.withResolvers();
    s.api.playbackPaused = () => pause.promise;
    const skipping = s.skipTrack();
    ids.splice(ids.indexOf(shuffleMix.stationOrder[2]), 1);
    await s.loadStations();
    assert.ok(!s.messages.at(-1).data.resetMixPreload);
    pause.resolve();
    await skipping;
    assert.equal(s.messages.at(-1).data.preparedId, candidate.id);
});

test('a late station removal cannot clear another account’s recently played list or refresh it', async () => {
    const forgotten = [];
    const s = setup({ getRememberedShuffle: () => null, forgetStationRecency: id => forgotten.push(id) });
    const removal = Promise.withResolvers();
    s.api.removeStation = () => removal.promise;
    const pending = s.handlers.get('CONTENT:REMOVE_STATION')({ sender: s.window.webContents }, 'station-1');
    await s.handlers.get('AUTH:LOGOUT')();
    let reads = 0;
    s.api.login = async () => ({ success: true });
    s.api.getStations = async () => { reads++; return [{ stationId: 'station-1' }]; };
    await s.handlers.get('AUTH:LOGIN')({}, { username: 'another' });
    removal.resolve(true);
    await pending;
    assert.deepEqual(forgotten, []);
    assert.equal(reads, 1);
});

test('mix tuning uses each station’s offer and leaves the original mode intact when opened directly', async () => {
    for (const reset of [true, false]) {
        const ids = ['station-1', 'station-2'];
        const s = setup({ getLocalMix: () => ({ mode: 'custom', ids, tuneMode: 'Discovery' }) });
        const current = new Map([[ids[0], 0], [ids[1], 3]]);
        const offer = id => ({ success: true, available: true, currentModeId: current.get(id), modes: [
            { id: 0, name: 'My Station', available: true },
            { id: 3, name: 'Deep Cuts', available: true },
            { id: 47, name: 'Discovery', available: id === ids[0] }
        ] });
        s.api.getStationModes = async id => offer(id);
        s.api.setStationMode = async (id, mode) => {
            assert.ok(offer(id).modes.some(m => m.id === mode && m.available));
            current.set(id, mode);
            return offer(id);
        };
        s.api.getPlaylist = async (id, start) => {
            const item = track(0, id + '-' + current.get(id));
            if (reset && start) current.set(id, 0);
            return { tracks: [item] };
        };
        await s.handlers.get('CONTENT:PLAY_SHUFFLE')();
        for (let i = 0; i < 3; i++) await s.skipTrack();
        assert.deepEqual(s.started.map(([, token]) => token).sort(),
            ['station-1-47', 'station-1-47', 'station-2-0', 'station-2-0']);
        assert.equal(s.getCurrentState().shuffleMix.tuneMode, 'Discovery');
        await s.playStation(ids[0]);
        assert.equal(s.getCurrentState().trackToken, 'station-1-0');
        await s.playStation(ids[1]);
        assert.equal(s.getCurrentState().trackToken, 'station-2-3');
    }
});

test('Energy Boost and Relax save per mix and use the mode offered by each station', async () => {
    const ids = ['station-1', 'station-2'];
    const presets = [{ name: 'Workout', ids, tuneMode: 'Energy Boost' }, { name: 'Evening', ids, tuneMode: 'Relax' }];
    let saved;
    const config = { getLocalMix: () => saved, setLocalMix: value => { saved = value; return true; } };
    for (const preset of presets) {
        const editor = setup(config);
        const event = { sender: editor.window.webContents };
        assert.equal(editor.handlers.get('MIX:SAVE')(event, { mode: 'custom', ids, presets,
            activePreset: preset.name, tuneMode: preset.tuneMode }), true);
        const s = setup(config);
        const sender = { sender: s.window.webContents };
        const restored = s.handlers.get('MIX:GET')(sender);
        assert.equal(restored.tuneMode, preset.tuneMode);
        assert.deepEqual(Array.from(restored.presets, p => p.tuneMode), ['Energy Boost', 'Relax']);

        // Only the first station offers this mode. Use its advertised ID.
        let active = 0;
        s.api.hasPremiumAccess = () => false;
        s.api.getStationModes = async id => ({
            success: true, available: true, currentModeId: id === ids[0] ? active : 0,
            modes: [{ id: 0, name: 'My Station', available: true },
                { id: 71, name: preset.tuneMode, available: id === ids[0] }]
        });
        s.api.setStationMode = async (id, mode) => {
            assert.equal(id, ids[0]);
            active = mode;
            return s.api.getStationModes(id);
        };
        s.api.getPlaylist = async id => ({ tracks: [track(0, id + '-' + (id === ids[0] ? active : 0))] });
        await s.handlers.get('CONTENT:PLAY_SHUFFLE')(sender);
        for (let turn = 0; turn < 2; turn++) {
            if (turn) await s.skipTrack();
            const state = s.getCurrentState();
            assert.equal(state.shuffleMix.tuneMode, preset.tuneMode);
            const notice = s.handlers.get('PLAYER:HEARD')(sender, state);
            assert.equal(notice, state.stationId === ids[0] ? undefined :
                preset.tuneMode + ' is unavailable on this station. Playing My Station instead.');
        }
        assert.deepEqual(s.started.map(([, token]) => token).sort(), ['station-1-71', 'station-2-0']);
        await s.playStation(ids[0]);
        assert.equal(active, 0, 'direct playback restores My Station');
    }
});

test('Artist Only falls back on an ineligible station or account, including a change during preflight', async () => {
    for (const scenario of ['eligible', 'plus', 'missing', 'unavailable', 'lost', 'no modes']) {
        const s = setup({ getLocalMix: () => ({ mode: 'custom', ids: ['station-1'], tuneMode: 'Artist Only' }) });
        s.api.hasPremiumAccess = () => scenario !== 'plus';
        let current = 0, lost = false;
        const changes = [];
        s.api.getStationModes = async () => {
            if (scenario === 'no modes') return { success: true, available: false, modes: [], currentModeId: null };
            const result = modes(current);
            if (scenario === 'missing') result.modes = result.modes.filter(m => m.id !== 5);
            else result.modes.find(m => m.id === 5).available = !lost && scenario !== 'unavailable';
            return result;
        };
        s.api.setStationMode = async (_, mode) => {
            changes.push(mode);
            if (scenario === 'lost') {
                lost = true;
                return { ...await s.api.getStationModes(), success: false, modeRequestSent: false };
            }
            current = mode;
            return s.api.getStationModes();
        };
        s.api.getPlaylist = async () => ({ tracks: [track(0, current ? 'artist' : 'normal')] });
        await s.handlers.get('CONTENT:PLAY_SHUFFLE')();
        assert.deepEqual(changes, ['eligible', 'lost'].includes(scenario) ? [5] : [], scenario);
        assert.deepEqual(s.started, [['station-1', scenario === 'eligible' ? 'artist' : 'normal']], scenario);
        const { trackToken, playbackGeneration } = s.getCurrentState();
        const notice = s.handlers.get('PLAYER:HEARD')({ sender: s.window.webContents }, { trackToken, playbackGeneration });
        assert.equal(notice, scenario === 'eligible' ? undefined :
            'Artist Only is unavailable on this station. Playing My Station instead.', scenario);
    }
});

test('a late Shuffle mode withdrawal discards the unverified songs and confirms a fresh My Station fragment', async () => {
    for (const tuneMode of ['Discovery', 'Deep Cuts', 'Newly Released', 'Crowd Faves', 'Artist Only', 'Energy Boost', 'Relax']) {
        const saved = { mode: 'custom', ids: ['station-1'], tuneMode };
        const s = setup({ getLocalMix: () => saved });
        s.api.hasPremiumAccess = () => true;
        const requested = tuneMode === 'Artist Only' ? 5 : 47;
        const offer = (currentModeId, available) => ({
            success: true, available: true, currentModeId,
            modes: [{ id: 0, name: 'My Station', available: true }, { id: requested, name: tuneMode, available }]
        });
        const checks = [offer(0, true), offer(0, true), offer(0, false), offer(0, false)];
        s.api.getStationModes = async () => checks.shift();
        s.api.setStationMode = async (_, id) => {
            assert.equal(id, requested);
            return offer(id, true);
        };
        s.playlists.push(...['initial', 'stale', 'verified'].map(token => ({ tracks: [track(0, token)] })));
        await s.handlers.get('CONTENT:PLAY_SHUFFLE')();
        assert.deepEqual(s.started, [['station-1', 'verified']], tuneMode);
        assert.equal(checks.length, 0);
        assert.equal(s.getCurrentState().shuffleMix.tuneMode, tuneMode);
        assert.equal(saved.tuneMode, tuneMode);
        const heard = () => s.handlers.get('PLAYER:HEARD')({ sender: s.window.webContents }, s.getCurrentState());
        assert.equal(heard(), tuneMode + ' is unavailable on this station. Playing My Station instead.');
        assert.equal(heard(), undefined);
        assert.ok(!s.messages.some(message => message.name === 'UI:ERROR'));
    }
});

test('late Shuffle fallback needs an explicit reset and cannot retry again or play an unconfirmed replacement', async () => {
    const withdrawn = { ...modes(), modes: [modes().modes[0]] };
    for (const finalChecks of [
        [{ success: false }], [modes()], [{ ...withdrawn, currentModeId: null }],
        [withdrawn, { success: false }], [withdrawn, modes(1091989)]
    ]) {
        const s = setup({ getLocalMix: () => ({ mode: 'custom', ids: ['station-1'], tuneMode: 'Energy Boost' }) });
        const checks = [modes(), modes(), ...finalChecks];
        s.api.getStationModes = async () => checks.shift();
        const fragments = [];
        s.api.getPlaylist = async (_, start) => {
            fragments.push(start);
            return { tracks: [track()] };
        };
        await s.handlers.get('CONTENT:PLAY_SHUFFLE')();
        assert.deepEqual(fragments, finalChecks.length === 2 ? [true, false, false] : [true, false]);
        assert.deepEqual(s.started, []);
        assert.ok(s.messages.some(message => message.name === 'UI:ERROR'));
    }
});

test('playing older mixes resolves the same name as Home while explicitly unnamed mixes stay unnamed', async () => {
    const presets = [{ name: 'Earlier', ids: ['station-1', 'station-2'] },
        { name: 'Road Trip', ids: ['station-2', 'station-1'] }];
    for (const activePreset of [undefined, null, 'Earlier']) {
        const saved = { mode: 'custom', ids: ['station-1', 'station-2'], presets, activePreset };
        const s = setup({ getLocalMix: () => saved });
        await s.handlers.get('CONTENT:PLAY_SHUFFLE')();
        assert.equal(s.getCurrentState().shuffleMix.name, activePreset === undefined ? 'Road Trip' : activePreset);
    }
});

test('Home remembers only heard Shuffle playback and plays that mix independently of the picker', async () => {
    const evening = { name: 'Evening', ids: ['station-1'], smart: { preload: true } };
    const morning = { name: 'Morning', ids: ['station-2'] };
    const draft = (active, presets = [evening, morning]) =>
        ({ mode: 'custom', activePreset: active.name, ids: active.ids, presets });
    let saved, writes = 0;
    const config = { getLocalMix: () => saved, setLocalMix: value => { saved = value; writes++; return true; } };
    const s = setup(config);
    const event = { sender: s.window.webContents };
    const save = options => s.handlers.get('MIX:SAVE')(event, options);
    const heard = s.handlers.get('PLAYER:HEARD');
    assert.equal(save({ ...draft(evening), lastShuffle: 'preset:Morning' }), true);
    await s.handlers.get('CONTENT:PLAY_SHUFFLE')();
    const first = s.getCurrentState();
    heard({}, first);
    heard(event, { ...first, trackToken: 'stale' });
    assert.equal(saved.lastShuffle, undefined);
    heard(event, first);
    heard(event, first);
    assert.equal(writes, 2);
    assert.equal(save(draft(morning)), true);
    const restarted = catalogPlayer({ ...config, getAfterPlayback: () => 'return' });
    const sender = { sender: restarted.window.webContents };
    const last = restarted.handlers.get('MIX:GET')(sender).lastShuffle;
    assert.equal(last.activePreset, 'Evening');
    assert.deepEqual([...last.ids], ['station-1']);
    assert.equal(restarted.started.length, 0);
    const play = restarted.handlers.get('CONTENT:PLAY_LAST_SHUFFLE');
    assert.ok((await play({})).error);
    assert.equal(restarted.started.length, 0);
    await play(sender);
    const state = restarted.getCurrentState();
    assert.equal(state.stationId, 'station-1');
    assert.equal(state.shuffleMix.name, 'Evening');
    assert.equal(state.shuffleMix.smart.preload, true);
    assert.equal(saved.activePreset, 'Morning');
    // An intervening queue item must return to the mix we played from Home.
    editQueue(restarted, 'add', 'TR:31');
    await restarted.command('next', restarted.position(5));
    assert.equal(restarted.getCurrentState().trackToken, 'TR:31');
    await restarted.command('next', { ...restarted.position(180), natural: true });
    assert.equal(restarted.getCurrentState().shuffleMix.name, 'Evening');
    await restarted.playStation('station-2');
    restarted.handlers.get('PLAYER:HEARD')(sender, restarted.getCurrentState());
    assert.equal(saved.lastShuffle, undefined);
    assert.ok((await play(sender)).error);
    assert.equal(restarted.getCurrentState().stationId, 'station-2');
});

test('the last mix follows renames and is forgotten on deletion even while playing', async () => {
    const before = { name: 'Before', ids: ['station-1'] };
    const after = { ...before, name: 'After' };
    let saved = { mode: 'custom', activePreset: before.name, ids: before.ids, presets: [before] };
    const s = setup({ getLocalMix: () => saved, setLocalMix: next => { saved = next; return true; } });
    const event = { sender: s.window.webContents };
    const last = () => s.handlers.get('MIX:GET')(event).lastShuffle;
    const heard = () => s.handlers.get('PLAYER:HEARD')(event, s.getCurrentState());
    await s.handlers.get('CONTENT:PLAY_SHUFFLE')();
    heard();
    assert.equal(s.handlers.get('MIX:SAVE')(event, { mode: 'custom', activePreset: after.name, ids: after.ids,
        renamedFrom: before.name, presets: [after] }), true);
    assert.equal(last().activePreset, after.name);
    heard();
    assert.equal(last().activePreset, after.name);
    assert.equal(s.handlers.get('MIX:SAVE')(event, { mode: 'pandora', ids: [], presets: [] }), true);
    assert.equal(last(), undefined);
    heard();
    assert.equal(last(), undefined);
});

for (const queued of [false, true]) {
    test(`reusing a deleted mix name never redirects ${queued ? 'suspended' : 'live'} playback or Last mix`, async () => {
        const old = { name: 'Evening', ids: ['station-1', 'missing'] };
        let saved = { mode: 'custom', activePreset: old.name, ids: old.ids, presets: [old] };
        const config = { getAfterPlayback: () => 'return', getLocalMix: () => saved,
            setLocalMix: value => { saved = value; return true; } };
        const s = catalogPlayer(config);
        const event = { sender: s.window.webContents };
        const save = options => s.handlers.get('MIX:SAVE')(event, options);
        const heard = () => s.handlers.get('PLAYER:HEARD')(event, s.getCurrentState());
        await s.handlers.get('CONTENT:PLAY_SHUFFLE')();
        heard();
        assert.equal(saved.lastShuffle, 'preset:Evening');
        if (queued) {
            editQueue(s, 'add', 'TR:31');
            await s.command('next', s.position(5));
            assert.equal(s.getCurrentState().trackToken, 'TR:31');
            assert.equal(save({ mode: 'pandora', ids: [], presets: [], removedPresets: [old.name] }), true);
        }
        const replacement = { name: old.name, ids: ['station-2'], tuneMode: 'Discovery' };
        assert.equal(save({ mode: 'custom', ids: replacement.ids, activePreset: old.name,
            presets: [replacement], removedPresets: queued ? [] : [old.name] }), true);
        assert.equal(saved.lastShuffle, undefined);
        assert.deepEqual([...saved.ids], replacement.ids);
        await s.command('next', { ...s.position(180), natural: true });
        heard();
        assert.equal(s.getCurrentState().stationId, 'station-1');
        assert.equal(s.getCurrentState().shuffleMix.name, null);
        assert.equal(s.getCurrentState().shuffleMix.tuneMode, null);
        const restarted = catalogPlayer(config);
        assert.equal(restarted.handlers.get('MIX:GET')({ sender: restarted.window.webContents }).lastShuffle, undefined);
        await restarted.handlers.get('CONTENT:PLAY_SHUFFLE')();
        assert.equal(restarted.getCurrentState().stationId, 'station-2');
    });
}

test('rename onto a removed name carries only the original mix’s missing stations and playback reference', async () => {
    const morning = { name: 'Morning', ids: ['station-1', 'absent'] };
    const evening = { name: 'Evening', ids: ['station-2', 'missing'] };
    let saved = { mode: 'custom', ids: evening.ids, activePreset: evening.name, presets: [morning, evening] };
    const s = setup({ getLocalMix: () => saved, setLocalMix: next => { saved = next; return true; } });
    const event = { sender: s.window.webContents };
    await s.handlers.get('CONTENT:PLAY_SHUFFLE')();
    s.handlers.get('PLAYER:HEARD')(event, s.getCurrentState());
    const save = removedPresets => s.handlers.get('MIX:SAVE')(event, {
        mode: 'custom', ids: ['station-2'], activePreset: morning.name, renamedFrom: evening.name,
        presets: [{ name: morning.name, ids: ['station-2'] }], removedPresets
    });
    assert.equal(save([]), false);
    assert.equal(save(['Unknown']), false);
    assert.equal(save([morning.name]), true);
    assert.deepEqual([...saved.ids], evening.ids);
    assert.equal(saved.lastShuffle, 'preset:Morning');
    assert.equal(s.getCurrentState().shuffleMix.name, morning.name);
});

for (const source of ['queue', 'album']) {
    test(`a mix renamed during an interrupted round keeps its new name after the ${source} and restart`, async () => {
        const before = { name: 'Evening', ids: ['station-1', 'station-2'] };
        const after = { ...before, name: 'Night', tuneMode: 'Energy Boost' };
        let saved = { mode: 'custom', ids: before.ids, activePreset: before.name, presets: [before] };
        const config = { getAfterPlayback: () => 'return', getLocalMix: () => saved,
            setLocalMix: mix => { saved = mix; return true; } };
        const s = catalogPlayer(config);
        const event = { sender: s.window.webContents };
        const heard = () => s.handlers.get('PLAYER:HEARD')(event, s.getCurrentState());
        const finish = () => s.command('next', { ...s.position(180), natural: true });
        await s.handlers.get('CONTENT:PLAY_SHUFFLE')();
        heard();
        const first = s.getCurrentState().stationId;
        if (source === 'album') await s.select('album:AL:1');
        else {
            editQueue(s, 'add', 'TR:31');
            await s.command('next', s.position(5));
        }
        heard();
        const interruptedBy = s.getCurrentState().trackToken;
        assert.equal(interruptedBy, source === 'album' ? 'TR:21' : 'TR:31');
        const save = options => s.handlers.get('MIX:SAVE')(event, { mode: 'custom', ...options });
        assert.equal(save({ ids: after.ids, activePreset: after.name, renamedFrom: before.name, presets: [after] }), true);
        if (source === 'queue') {
            // Reusing the old name must not redirect Home to the new preset.
            const other = { name: before.name, ids: ['station-1'] };
            assert.equal(save({ ids: other.ids, activePreset: other.name, presets: [after, other] }), true);
        }
        assert.equal(s.getCurrentState().trackToken, interruptedBy);
        if (source === 'album') await finish();
        await finish();
        heard();
        assert.notEqual(s.getCurrentState().stationId, first);
        assert.equal(s.getCurrentState().shuffleMix.name, after.name);
        assert.equal(s.getCurrentState().shuffleMix.tuneMode, after.tuneMode);
        assert.ok(s.calls.some(([action, , mode]) => action === 'setMode' && mode === 1091989));
        const restarted = catalogPlayer(config);
        const last = restarted.handlers.get('MIX:GET')({ sender: restarted.window.webContents }).lastShuffle;
        assert.equal(last.activePreset, after.name);
        assert.deepEqual([...last.ids], after.ids);
    });
}

test('Pandora Shuffle can be the last mix even if the picker now shows a local preset', async () => {
    let saved = { mode: 'pandora', ids: [] };
    const s = setup({ getLocalMix: () => saved, setLocalMix: next => { saved = next; return true; }, rememberShuffle() {} });
    const event = { sender: s.window.webContents };
    let calls = 0;
    s.api.getShuffleStation = async () => ({ stationId: 'shuffle-' + (++calls) });
    await s.handlers.get('CONTENT:PLAY_SHUFFLE')();
    s.handlers.get('PLAYER:HEARD')(event, s.getCurrentState());
    assert.equal(s.handlers.get('MIX:SAVE')(event, { mode: 'custom', activePreset: 'Local', ids: ['station-1'],
        presets: [{ name: 'Local', ids: ['station-1'] }] }), true);
    assert.equal(s.handlers.get('MIX:GET')(event).lastShuffle.mode, 'pandora');
    assert.equal(calls, 1);
    await s.handlers.get('CONTENT:PLAY_LAST_SHUFFLE')(event);
    assert.equal(calls, 2);
    assert.equal(s.getCurrentState().stationId, 'shuffle-2');
    assert.equal(saved.activePreset, 'Local');
});

test('saving a different preset leaves the running mix alone across recovery and the next station', async () => {
    const presets = [{ name: 'Daily', ids: ['station-1'], tuneMode: 'Deep Cuts' }];
    let saved;
    const s = setup({ getLocalMix: () => saved, setLocalMix: value => { saved = value; return true; } });
    const save = options => s.handlers.get('MIX:SAVE')({ sender: s.window.webContents }, options);
    const draft = { mode: 'custom', ids: ['station-1'], activePreset: 'Daily', presets };
    assert.equal(save({ ...draft, tuneMode: 'Unknown' }), false);
    assert.equal(save({ ...draft, presets: [{ ...presets[0], tuneMode: 5 }] }), false);
    assert.equal(save(draft), true);
    assert.equal(saved.tuneMode, 'Deep Cuts');
    let current = 0;
    const offer = () => ({ ...modes(current), modes: [
        { id: 0, name: 'My Station', available: true }, { id: 3, name: 'Deep Cuts', available: true },
        { id: 4, name: 'Newly Released', available: true }
    ] });
    s.api.getStationModes = async () => offer();
    s.api.setStationMode = async (_, mode) => { current = mode; return offer(); };
    s.api.getPlaylist = async () => ({ tracks: [track(0, 'mode-' + current)] });
    await s.handlers.get('CONTENT:PLAY_SHUFFLE')();
    assert.equal(s.getCurrentState().trackToken, 'mode-3');
    const releases = { name: 'Releases', ids: draft.ids, tuneMode: 'Newly Released' };
    assert.equal(save({ mode: 'custom', ids: draft.ids, activePreset: releases.name, presets: [...presets, releases] }), true);
    assert.equal(saved.tuneMode, 'Newly Released');
    assert.equal(saved.presets[0].tuneMode, 'Deep Cuts');
    current = 0;
    await recoverAudio(s);
    assert.equal(s.getCurrentState().trackToken, 'mode-3');
    current = 0;
    await s.skipTrack();
    assert.equal(s.getCurrentState().trackToken, 'mode-3');
    await s.handlers.get('CONTENT:PLAY_SHUFFLE')();
    assert.equal(s.getCurrentState().trackToken, 'mode-4');
    assert.equal(save({ mode: 'pandora', ids: [], presets }), true);
    assert.equal(saved.tuneMode, undefined);
    assert.equal(saved.presets[0].tuneMode, 'Deep Cuts');
});

test('saving My Station on the playing mix retires Artist Only preloads without rerolling the next station', async () => {
    const ids = ['station-1', 'station-2'];
    const preset = { name: 'Daily', ids, smart: { preload: true }, tuneMode: 'Artist Only' };
    const draft = item => ({ mode: 'custom', activePreset: item.name, ids,
        smart: item.smart, tuneMode: item.tuneMode, presets: [item] });
    let saved = draft(preset), writable = false;
    const s = setup({ getLocalMix: () => saved, setLocalMix: value => {
        if (!writable) return false;
        saved = value;
        return true;
    } });
    const invoke = (name, ...args) => s.handlers.get(name)({ sender: s.window.webContents }, ...args);
    const tuning = new Map(ids.map(id => [id, 5]));
    s.api.hasPremiumAccess = () => true;
    s.api.getStationModes = async id => {
        const result = modes(tuning.get(id));
        result.modes.find(m => m.id === 5).available = true;
        return result;
    };
    s.api.setStationMode = async (id, mode) => { tuning.set(id, mode); return s.api.getStationModes(id); };
    s.api.getPlaylist = async id => ({ tracks: [track(0, id + '-' + tuning.get(id))] });
    await invoke('CONTENT:PLAY_SHUFFLE');
    const before = s.getCurrentState();
    const next = await invoke('PLAYER:PREPARE_MIX', { ...before, remaining: 60 });
    invoke('PLAYER:MIX_BUFFER', next.id, true);
    const changed = draft({ ...preset, tuneMode: undefined });
    assert.equal(invoke('MIX:SAVE', changed), false);
    assert.equal(s.getCurrentState().shuffleMix.tuneMode, 'Artist Only');
    writable = true;
    assert.equal(invoke('MIX:SAVE', changed), true);
    const after = s.getCurrentState();
    assert.equal(after.playbackGeneration, before.playbackGeneration);
    assert.equal(after.trackToken, before.trackToken);
    assert.equal(after.isPlaying, true);
    assert.equal(after.shuffleMix.tuneMode, null);
    assert.equal(s.messages.at(-1).data.shuffleMix.tuneMode, null);
    assert.deepEqual(after.shuffleMix.stationOrder, before.shuffleMix.stationOrder);
    assert.deepEqual(s.started, [[before.stationId, before.trackToken]]);
    invoke('PLAYER:MIX_BUFFER', next.id, true);
    for (let i = 0; i < 4; i++) {
        await s.skipTrack();
        const id = i % 2 === 0 ? next.stationId : before.stationId;
        assert.deepEqual(s.started.at(-1), [id, id + '-0']);
    }
});

test('a mode save discards an in-flight handoff or single-station refill even if both modes fall back', async () => {
    for (const single of [true, false]) {
        const ids = single ? ['station-1'] : ['station-1', 'station-2'];
        const draft = tuneMode => ({ mode: 'custom', activePreset: 'Daily', ids, tuneMode,
            presets: [{ name: 'Daily', ids, tuneMode }] });
        let saved = draft('Discovery');
        const s = setup({ getLocalMix: () => saved, setLocalMix: value => { saved = value; return true; } });
        const invoke = (name, ...args) => s.handlers.get(name)({ sender: s.window.webContents }, ...args);
        s.playlists.push({ tracks: [track(0, 'current'), track(0, 'queued')] });
        await invoke('CONTENT:PLAY_SHUFFLE');
        const first = s.getCurrentState();
        assert.match(invoke('PLAYER:HEARD', first), /Discovery/);
        const wait = Promise.withResolvers();
        s.playlists.push(wait.promise, { tracks: [track(0, 'new')] });
        const pending = single ? invoke('PLAYER:GET_MORE_TRACKS') : s.skipTrack();
        await tick();
        assert.equal(invoke('MIX:SAVE', draft('Deep Cuts')), true);
        assert.equal(invoke('PLAYER:HEARD', first), undefined);
        wait.resolve({ tracks: [track(0, 'stale')] });
        await pending;
        if (single) await s.skipTrack();
        assert.equal(s.getCurrentState().stationId, first.shuffleMix.stationOrder.at(-1));
        assert.equal(s.getCurrentState().trackToken, 'new');
        assert.match(invoke('PLAYER:HEARD', s.getCurrentState()), /Deep Cuts/);
        assert.equal(invoke('PLAYER:HEARD', s.getCurrentState()), undefined);
    }
});

function modeTracePlayer(t, enabled = true, smart = { preload: true }, config = {}) {
    const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'panedora-modes-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const diagnostics = new (require('../diagnostics').Diagnostics)(dir, { version: 'test' });
    const ids = ['station-1', 'station-2'];
    const preset = { name: 'Private mix', ids, smart };
    const mix = { mode: 'custom', ids, smart: preset.smart, activePreset: preset.name, presets: [preset] };
    const s = setup({ getLocalMix: () => mix, setLocalMix: () => true, clearAll: () => true,
        getRememberedShuffle: () => null, ...config },
        { diagnostics, argv: enabled === 'advance' ? ['--preload-station-mode'] :
            enabled ? ['--shuffle-diagnostics'] : [], setTimeout, clearTimeout });
    const call = (name, ...args) => s.handlers.get(name)({ sender: s.window.webContents }, ...args);
    const report = () => JSON.parse(call('DIAGNOSTICS:REPORT').text);
    const heard = (state, usedPreloadedAudio = false) => call('PLAYER:HEARD', { ...state, usedPreloadedAudio });
    return { ...s, call, report, heard, diagnostics };
}

async function preloadPlayer(t, config = {}, smart = { preload: true }, trace = 'advance') {
    const s = modeTracePlayer(t, trace, smart, config);
    const live = new Map(), writes = [], reads = [];
    s.api.getStationModes = async id => {
        const offer = modes(live.get(id) ?? 0);
        offer.modes.find(mode => mode.id === 5).available = true;
        return offer;
    };
    s.api.setStationMode = async (id, mode, options) => {
        if (options.background && !options.onModeRequest()) return { success: false, modeRequestSent: false };
        writes.push([id, mode, !!options.background]);
        live.set(id, mode);
        return s.api.getStationModes(id);
    };
    s.api.getPlaylist = async (id, start, _, options) => {
        reads.push([id, start, !!options?.background]);
        return { tracks: [{ ...track(0, 'private-' + reads.length), modeId: live.get(id) ?? 0 }] };
    };
    await s.call('CONTENT:PLAY_SHUFFLE');
    const first = s.getCurrentState();
    s.heard(first);
    const next = first.stationId === 'station-1' ? 'station-2' : 'station-1';
    live.set(next, 5);
    const prepare = (fields = {}) => s.call('PLAYER:PREPARE_MIX', { ...first, remaining: 180, ...fields });
    const advance = natural => s.call('PLAYER:CMD', { action: 'next',
        value: { ...first, natural, elapsed: natural ? 180 : 4 } });
    return { ...s, live, writes, reads, first, next, prepare, advance };
}

test('preload saves before the write, checks the warmed station on skip and end, and restores on direct play', async t => {
    for (const natural of [true, false]) {
        const s = await preloadPlayer(t);
        const ready = await s.prepare();
        assert.deepEqual(s.writes, [[s.next, 0, true]]);
        assert.deepEqual(s.reads, [[s.first.stationId, true, false], [s.next, false, true]]);
        assert.equal(s.getCurrentState().stationId, s.first.stationId);
        assert.equal(s.started.length, 1);
        assert.equal(s.call('PLAYER:MIX_BUFFER', ready.id, true), true);
        await s.advance(natural);
        if (natural) await s.advance(true);
        assert.equal(s.getCurrentState().trackToken, ready.trackToken);
        s.heard(s.getCurrentState(), true);
        const { events, summary } = s.report().shuffleModes;
        assert.equal(events.length, 2);
        const row = events[1];
        assert.equal(row.trigger, natural ? 'natural' : 'skip');
        assert.equal(row.beforeStart, 'My Station');
        assert.equal(row.reported, 'My Station');
        assert.equal(row.savedReturnMode, 'Artist Only');
        assert.equal(row.preload[0].before, 'Artist Only');
        assert.equal(row.preload[0].change, 'confirmed');
        assert.equal(row.preload[0].status, 'ready');
        assert.ok(row.preload[0].readyMs >= row.preload[0].changeMs);
        assert.ok(row.switchToPlayingMs >= 0);
        assert.equal(summary.modeChangesConfirmedAhead, 1);
        assert.equal(summary.usedBufferedAudio, 1);
        assert.equal(summary[natural ? 'naturalEndMs' : 'skipMs'].count, 1);
        assert.doesNotMatch(JSON.stringify(events), /private-|station-\d|fixture\.invalid/i);
        await s.playStation(s.next);
        assert.deepEqual(s.writes, [[s.next, 0, true], [s.next, 5, false]]);
        assert.equal(s.live.get(s.next), 5);
    }
});

for (const preload of [false, true]) for (const incomplete of [false, true]) {
    const problem = incomplete ? 'missing mode ID' : 'failed request';
    test(`a natural Shuffle end retries the mode lookup after a ${problem} (preload ${preload})`, async t => {
        // Match Artist Only when preloading so no background write has
        // already saved the original mode before the handoff.
        const mix = { mode: 'custom', ids: ['station-1', 'station-2'], smart: { preload },
            tuneMode: preload ? 'Artist Only' : null };
        const s = await preloadPlayer(t, { getLocalMix: () => mix }, mix.smart);
        s.api.hasPremiumAccess = () => true;
        const ready = preload && await s.prepare();
        if (preload) assert.equal(s.call('PLAYER:MIX_BUFFER', ready.id, true), true);

        const read = s.api.getStationModes;
        s.api.getStationModes = async id => {
            assert.equal(id, s.next);
            s.api.getStationModes = read;
            return incomplete ? modes(null) : { success: false, error: 'Offline' };
        };
        const playlist = s.api.getPlaylist;
        s.api.getPlaylist = async (id, start, ...args) => {
            const result = await playlist(id, start, ...args);
            if (start) s.live.set(id, 0);
            return result;
        };
        await s.advance(true);
        assert.equal(s.getCurrentState().stationId, s.next);
        assert.equal(s.started.length, 2);
        if (preload) assert.equal(s.getCurrentState().trackToken, ready.trackToken);
        else assert.equal(s.live.get(s.next), 0);
        await s.playStation(s.next);
        assert.equal(s.live.get(s.next), 5);
    });
}

test('Shuffle stops before a station reset when the original mode cannot be read', async t => {
    const s = await preloadPlayer(t);
    const read = s.api.getStationModes;
    let attempts = 0;
    s.api.getStationModes = async () => {
        attempts++;
        return attempts === 1 ? { success: false, error: 'Offline' } : modes(null);
    };
    await s.advance(true);
    assert.equal(attempts, 2);
    assert.deepEqual(s.reads, [[s.first.stationId, true, false]]);
    assert.equal(s.started.length, 1);
    assert.ok(s.messages.some(m => m.name === 'UI:ERROR'));
    s.api.getStationModes = read;
    assert.equal((await s.resumePlayer()).success, true);
    assert.equal(s.getCurrentState().stationId, s.next);
    await s.playStation(s.next);
    assert.equal(s.live.get(s.next), 5);
});

test('a skip or direct open waits only for a dispatched advance write, then reads the live mode', async t => {
    for (const direct of [false, true]) {
        const s = await preloadPlayer(t);
        const write = s.api.setStationMode;
        let complete;
        s.api.setStationMode = async (id, mode, opts) => {
            if (!opts.background) return write(id, mode, opts);
            if (!opts.onModeRequest()) return { success: false };
            await new Promise(resolve => { complete = resolve; });
            s.live.set(id, mode);
            return s.api.getStationModes(id);
        };
        const preparing = s.prepare();
        await tick();
        const playing = direct ? s.playStation(s.next) : s.advance(false);
        await tick();
        assert.equal(s.reads.length, 1);
        complete();
        assert.equal(await preparing, null);
        await playing;
        assert.equal(s.getCurrentState().stationId, s.next);
        assert.equal(s.live.get(s.next), direct ? 5 : 0);
        assert.ok(!s.reads.some(([, , background]) => background));
        if (!direct) {
            s.heard(s.getCurrentState());
            const row = s.report().shuffleModes.events[1];
            assert.equal(row.preload[0].change, 'confirmed');
            assert.equal(row.usedPreloadedAudio, false);
            assert.match(row.fallback, /pending/);
        }
    }
});

test('advance mode changes stop on cancellation, failed saves and manual queue edits', async t => {
    for (const action of ['pause', 'queue', 'logout', 'save failure', 'direct']) {
        const s = await preloadPlayer(t, action === 'save failure' ? { setShuffleReturnMode: () => false } : {});
        const write = s.api.setStationMode;
        let complete;
        s.api.setStationMode = async (...args) => {
            await new Promise(resolve => { complete = resolve; });
            return write(...args);
        };
        const pending = s.prepare();
        await tick();
        if (action === 'queue') {
            s.api.hasPremiumAccess = () => true;
            assert.equal(s.call('CONTENT:QUEUE', 'add', { id: 'TR:900', title: 'Manual' }), true);
        }
        if (action === 'pause') await s.pausePlayer();
        if (action === 'logout') await s.call('AUTH:LOGOUT');
        if (action === 'direct') await s.playStation(s.next);
        complete();
        assert.equal(await pending, null);
        assert.deepEqual(s.writes, []);
        assert.equal(s.live.get(s.next), 5);
        if (action === 'logout') assert.equal(s.report().shuffleModes.events.length, 0);
        if (action === 'save failure') {
            await s.advance(true);
            const row = s.report().shuffleModes.events.at(-1);
            assert.equal(row.event, 'failed');
            assert.equal(row.preload[0].change, 'could not save individual mode');
        }
    }
    const off = await preloadPlayer(t, {}, {});
    assert.equal(await off.prepare(), null);
    assert.deepEqual(off.writes, []);
});

test('failed or conflicting advance replies do not buffer unconfirmed songs or change mode twice in background', async t => {
    for (const result of [{ success: false, modeRequestSent: true }, { ...modes(5), success: false },
        { success: false, streamConflict: true }]) {
        const s = await preloadPlayer(t);
        let calls = 0;
        const write = s.api.setStationMode;
        s.api.setStationMode = async (id, target, opts) => {
            if (!opts.background) return write(id, target, opts);
            if (opts.onModeRequest()) calls++;
            return { ...result, error: 'private error' };
        };
        assert.equal(await s.prepare(), null);
        assert.equal(await s.prepare({ remaining: 15 }), null);
        assert.equal(calls, 1);
        assert.equal(s.reads.length, 1);
        assert.equal(s.getCurrentState().shuffleMix.canPreload, !result.streamConflict);
        await s.advance(true);
        s.heard(s.getCurrentState());
        const row = s.report().shuffleModes.events[1];
        assert.equal(row.reported, 'My Station');
        assert.equal(row.playlist, 'fresh');
        assert.equal(row.usedPreloadedAudio, false);
        assert.equal(row.preload[0].change, result.modes ? 'rejected' : 'unconfirmed');
        assert.doesNotMatch(JSON.stringify(row), /private error/);
    }
});

test('preload timing keeps the natural end time when the next station is removed during handoff', async t => {
    const s = await preloadPlayer(t);
    const ready = await s.prepare();
    s.call('PLAYER:MIX_BUFFER', ready.id, true);
    const pause = Promise.withResolvers();
    s.api.playbackPaused = () => pause.promise;
    const playing = s.advance(true);
    await tick();
    s.api.getStations = async () => [{ stationId: s.first.stationId }];
    await s.loadStations();
    pause.resolve(true);
    await playing;
    const state = s.getCurrentState();
    assert.equal(state.stationId, s.first.stationId);
    s.heard(state);
    const row = s.report().shuffleModes.events[1];
    assert.equal(row.trigger, 'natural');
    assert.ok(row.switchToPlayingMs >= 0);
    assert.deepEqual(row.preload, []);
    assert.match(row.fallback, /removed/);
});

test('preload discards a stale buffer if the mode changes again before the handoff', async t => {
    const s = await preloadPlayer(t);
    const ready = await s.prepare();
    s.call('PLAYER:MIX_BUFFER', ready.id, true);
    s.live.set(s.next, 1091989);
    await s.advance(true);
    assert.notEqual(s.getCurrentState().trackToken, ready.trackToken);
    s.heard(s.getCurrentState());
    const row = s.report().shuffleModes.events[1];
    assert.equal(row.beforeStart, 'Energy Boost');
    assert.equal(row.reported, 'My Station');
    assert.equal(row.playlist, 'fresh');
    assert.equal(row.savedReturnMode, 'Artist Only');
    await s.playStation(s.next);
    assert.equal(s.live.get(s.next), 5);
});

test('Save toggles advance mode changes on the playing mix without restarting the round', async t => {
    const s = await preloadPlayer(t, {}, { preload: true, avoidRecent: true }, false);
    const save = preload => {
        const preset = { name: 'Private mix', ids: ['station-1', 'station-2'], smart: { preload, avoidRecent: true } };
        assert.equal(s.call('MIX:SAVE', { mode: 'custom', activePreset: preset.name, ids: preset.ids,
            smart: preset.smart, presets: [preset] }), true);
        assert.equal(!!s.getCurrentState().shuffleMix.canPreload, preload);
        assert.equal(s.messages.at(-1).data.resetMixPreload, true);
        assert.equal(s.getCurrentState().shuffleMix.smart.avoidRecent, true);
        assert.deepEqual(s.getCurrentState().shuffleMix.stationOrder, s.first.shuffleMix.stationOrder);
        assert.equal(s.getCurrentState().trackToken, s.first.trackToken);
    };
    const gate = Promise.withResolvers();
    const write = s.api.setStationMode;
    s.api.setStationMode = async (...args) => { await gate.promise; return write(...args); };
    const pending = s.prepare();
    await tick();
    save(false);
    gate.resolve();
    assert.equal(await pending, null);
    assert.equal(await s.prepare(), null);
    assert.deepEqual(s.writes, []);
    save(true);
    const prepared = await s.prepare();
    assert.deepEqual(s.writes, [[s.next, 0, true]]);
    assert.equal(s.call('PLAYER:MIX_BUFFER', prepared.id, true), true);
    save(false);
    assert.equal(s.call('PLAYER:MIX_BUFFER', prepared.id, true), false);
    await s.advance(true);
    assert.notEqual(s.getCurrentState().trackToken, prepared.trackToken);
});

test('resume can preload after a pause cancelled the last mode check before dispatch', async t => {
    const s = await preloadPlayer(t, {}, { preload: true }, false);
    const gate = Promise.withResolvers();
    const write = s.api.setStationMode;
    s.api.setStationMode = async (...args) => { await gate.promise; return write(...args); };
    const pending = s.prepare();
    await tick();
    await s.pausePlayer();
    gate.resolve();
    assert.equal(await pending, null);
    assert.deepEqual(s.writes, []);
    await s.resumePlayer();
    assert.equal((await s.prepare()).stationId, s.next);
    assert.deepEqual(s.writes, [[s.next, 0, true]]);
});

test('Shuffle uses a requested mode that becomes available at the final check before a My Station fallback', async t => {
    const { loadModule } = require('./test-helpers');
    const API = loadModule(path.join(__dirname, '../pandora-api.js'), {
        './config': { getAuthToken: () => null, setCsrfToken() {} }
    });
    for (const preload of [true, false]) {
        const ids = ['station-1', 'station-2'];
        const mix = { mode: 'custom', ids, smart: { preload: true }, tuneMode: 'Energy Boost' };
        const s = modeTracePlayer(t, 'advance', mix.smart, { getLocalMix: () => mix });
        const service = new API();
        const boost = 1091989;
        let next, current = 5;
        const writes = [];
        // The preliminary offer lacks Energy Boost. The setter's preflight
        // sees it return, with Artist Only still active on the station.
        s.api.getStationModes = async id => {
            if (id !== next) return modes(boost);
            const result = modes(current);
            result.modes.find(m => m.id === boost).available = writes.length > 0;
            result.modes.find(m => m.id === 5).available = true;
            return result;
        };
        service.getStationModes = async () => modes(current);
        service.request = async (_, body, options) => {
            options.beforeRequest();
            writes.push(body.modeId);
            current = body.modeId;
            return { interactiveRadioAvailable: true, currentModeId: current,
                availableModes: modes().modes.map(m => ({ modeId: m.id, modeName: m.name, isModeAvailable: true })) };
        };
        s.api.setStationMode = service.setStationMode.bind(service);
        s.api.getPlaylist = async id => ({ tracks: [track(0, id + '-' + current)] });
        await s.call('CONTENT:PLAY_SHUFFLE');
        const first = s.getCurrentState();
        s.heard(first);
        next = first.shuffleMix.stationOrder[1];
        if (preload) {
            const ready = await s.call('PLAYER:PREPARE_MIX', { ...first, remaining: 120 });
            assert.ok(ready?.id);
            s.call('PLAYER:MIX_BUFFER', ready.id, true);
        }
        await s.call('PLAYER:CMD', { action: 'next', value: { ...first, natural: true, elapsed: 180 } });
        assert.deepEqual(writes, [boost]);
        assert.equal(s.getCurrentState().trackToken, next + '-' + boost);
    }
});

test('a confirmed manual choice supersedes a pending restore after a failed direct start', async t => {
    for (const accepted of [true, false]) {
        const pending = new Map();
        const s = await preloadPlayer(t, {
            getShuffleReturnMode: id => pending.get(id) ?? null,
            setShuffleReturnMode(id, mode) { pending.set(id, mode); return true; }
        });
        await s.prepare();
        assert.equal(pending.get(s.next), 5);
        const playlist = s.api.getPlaylist;
        s.api.getPlaylist = async () => ({ error: 'Station temporarily unavailable' });
        await s.call('NAV:PLAY_URI', 'station:' + s.next);
        assert.equal(s.getCurrentState().isPlaying, false);
        s.api.getPlaylist = playlist;
        await s.loadStationModes(s.next);
        const write = s.api.setStationMode;
        if (!accepted) s.api.setStationMode = async () => ({ success: false, modeRequestSent: false });
        const choice = await s.call('PLAYER:SET_STATION_MODE', { stationId: s.next, modeId: 1091989 });
        assert.equal(choice.success, accepted);
        s.api.setStationMode = write;
        await s.call('NAV:PLAY_URI', 'station:' + s.next);
        assert.equal(s.live.get(s.next), accepted ? 1091989 : 5);
    }
});

test('opening a station during a foreground Shuffle switch waits for the sent change', async t => {
    for (const natural of [false, true]) {
        const s = await preloadPlayer(t);
        const write = s.api.setStationMode;
        const pending = Promise.withResolvers();
        s.api.setStationMode = async (id, mode, options) => {
            if (options.onModeRequest?.() === false) return { success: false };
            if (mode === 0) await pending.promise;
            return write(id, mode, options);
        };
        const advance = s.advance(natural);
        await tick();
        const direct = s.call('NAV:PLAY_URI', 'station:' + s.next);
        await tick();
        pending.resolve();
        await Promise.all([advance, direct]);
        assert.equal(s.getCurrentState().stationId, s.next);
        assert.equal(s.live.get(s.next), 5);
        assert.deepEqual(s.writes, [[s.next, 0, false], [s.next, 5, false]]);
    }
});

test('sent mode changes survive sign-out and serialize direct playback only for the same account', async t => {
    for (const preload of [true, false]) {
        await t.test(preload ? 'preload' : 'first station', subtest => checkModeWriteAcrossLogin(subtest, preload));
    }
});

async function checkModeWriteAcrossLogin(t, preload) {
    const { loadModule } = require('./test-helpers');
    const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'panedora-mode-login-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const config = loadModule(path.join(__dirname, '../config.js'), { electron: {
        app: { getPath: () => dir }, safeStorage: { isAsyncEncryptionAvailable: async () => false }
    } });
    const s = setup(config);
    const call = (name, ...args) => s.handlers.get(name)({ sender: s.window.webContents }, ...args);
    const ids = ['station-1', 'station-2'];
    const first = 'first@example.invalid', second = 'second@example.invalid';
    const live = new Map([[first, new Map(ids.map(id => [id, 5]))], [second, new Map(ids.map(id => [id, 0]))]]);
    const pending = Promise.withResolvers();
    let account;
    s.api.login = async username => {
        account = username.trim().toLowerCase();
        await config.setCredentials(username, 'fixture');
        return { success: true };
    };
    s.api.logout = () => config.clearAll();
    s.api.getStations = async () => ids.map(stationId => ({ stationId }));
    s.api.getStationModes = async id => {
        const result = modes(live.get(account).get(id));
        result.modes.find(mode => mode.id === 5).available = true;
        return result;
    };
    s.api.setStationMode = async (id, mode, options) => {
        const owner = account;
        if (options.onModeRequest?.() === false) return { success: false };
        if (mode === 0 && !!options.background === preload) {
            await pending.promise;
        }
        live.get(owner).set(id, mode);
        return s.api.getStationModes(id);
    };
    const login = async username => {
        await call('AUTH:LOGIN', { username, password: 'fixture' });
        const status = s.messages.findLast(m => m.name === 'UI:LOGIN_STATUS').data;
        call('PLAYER:SHUFFLE_HISTORY', status.historySession, []);
    };
    await login(first);
    const preset = { name: 'Mix', ids, smart: { preload: true } };
    config.setLocalMix({ mode: 'custom', activePreset: preset.name, presets: [preset], ids, smart: preset.smart });
    const starting = call('CONTENT:PLAY_SHUFFLE');
    if (preload) await starting;
    else await tick();
    const source = s.getCurrentState();
    const next = preload ? source.shuffleMix.stationOrder[1] : source.stationId;
    const preparing = preload ? call('PLAYER:PREPARE_MIX', { ...source, remaining: 180 }) : starting;
    await tick();
    assert.equal(config.getShuffleReturnMode(next), 5);
    await call('AUTH:LOGOUT');
    await login(second);
    assert.equal(config.getShuffleReturnMode(next), null);
    await s.playStation(next);
    assert.equal(s.getCurrentState().isPlaying, true);
    assert.equal(live.get(second).get(next), 0);
    await call('AUTH:LOGOUT');
    await login(first.toUpperCase());
    const direct = s.playStation(next);
    await tick();
    assert.equal(config.getShuffleReturnMode(next), 5);
    assert.equal(s.getCurrentState().isPlaying, false);
    pending.resolve();
    await direct;
    const result = await preparing;
    if (preload) assert.equal(result, null);
    assert.equal(live.get(first).get(next), 5);
    assert.equal(config.getShuffleReturnMode(next), null);
    assert.equal(s.getCurrentState().isPlaying, true);
}

test('shuffle diagnostics report only the heard recording after switching Artist Only to My Station', async t => {
    const s = modeTracePlayer(t);
    let current = 5;
    const operations = [];
    s.api.getStationModes = async () => { operations.push('check ' + current); return modes(current); };
    s.api.setStationMode = async (_, id) => { operations.push('set ' + id); current = id; return modes(id); };
    s.api.getPlaylist = async (_, start) => {
        operations.push(start ? 'start' : 'continue');
        const selected = { ...track(0, start ? 'secret-before' : 'secret-after'), artistName: 'Private artist',
            pandoraId: start ? 'S10001' : 'TR:10001', modeId: 5 };
        return { modeHint: 0, tracks: [selected, { ...track(0, 'secret-other'), artistName: 'Another artist' }] };
    };
    await s.call('CONTENT:PLAY_SHUFFLE');
    const state = s.getCurrentState();
    assert.equal(state.trackToken, 'secret-after');
    assert.deepEqual(operations, ['check 5', 'start', 'check 5', 'set 0', 'continue', 'check 0']);
    assert.equal(s.handlers.get('DIAGNOSTICS:REPORT')({}), null);
    s.heard({ ...state, playbackGeneration: state.playbackGeneration - 1 });
    assert.equal(s.report().shuffleModes.events.length, 0);
    s.heard(state);
    s.heard(state);
    const report = s.call('DIAGNOSTICS:REPORT');
    assert.equal(report.shuffleSongs, 1);
    const [row] = s.report().shuffleModes.events;
    assert.equal(row.savedReturnMode, null, 'this turn saved Artist Only after its initial check');
    assert.equal(row.requested, 'My Station');
    assert.equal(row.beforeStart, 'Artist Only');
    assert.equal(row.afterFirstPlaylist, 'Artist Only');
    assert.deepEqual(row.changes, [{ target: 'My Station', result: 'accepted', reported: 'My Station' }]);
    assert.equal(row.reported, 'My Station');
    assert.equal(row.trackModeHint, 'Artist Only');
    assert.equal(row.playlistModeHint, 'My Station');
    assert.equal(row.playlist, 'fresh');
    assert.equal(row.sameAsDiscardedFirstSong, true);
    assert.equal(row.distinctArtists, 2);
    assert.equal(row.usedPreloadedAudio, false);
    assert.doesNotMatch(report.text, /secret-|Private|station-|TR:|10001|fixture\.invalid/i);
    assert.doesNotMatch(fs.readFileSync(s.diagnostics.file, 'utf8'), /shuffle|artist/i);
    await s.call('AUTH:LOGOUT');
    assert.equal(s.report().shuffleModes.events.length, 0);
});

test('shuffle diagnostics distinguish a saved Artist Only restore from the live My Station mode', async t => {
    const s = modeTracePlayer(t);
    const modesByStation = new Map();
    s.api.getStationModes = async id => modes(modesByStation.get(id) ?? 5);
    s.api.setStationMode = async (id, mode, options) => {
        if (options.background && !options.onModeRequest()) return { success: false };
        modesByStation.set(id, mode);
        return modes(mode);
    };
    let reads = 0;
    s.api.getPlaylist = async () => ({ tracks: [track(0, 'private-' + ++reads)] });
    await s.call('CONTENT:PLAY_SHUFFLE');
    for (let i = 0; i < 2; i++) {
        const state = s.getCurrentState();
        s.heard(state);
        const pending = await s.call('PLAYER:PREPARE_MIX', { ...state, remaining: 120 });
        assert.equal(s.call('PLAYER:MIX_BUFFER', pending.id, true), true);
        await s.call('PLAYER:CMD', { action: 'next', value: { ...state, natural: true, elapsed: 180 } });
    }
    s.heard(s.getCurrentState(), true);
    const rows = s.report().shuffleModes.events;
    assert.deepEqual(rows.map(row => row.savedReturnMode), [null, 'Artist Only', 'Artist Only']);
    assert.deepEqual(rows.map(row => row.beforeStart), ['Artist Only', 'My Station', 'My Station']);
    assert.equal(rows[1].preloadMode, 'Artist Only');
    assert.equal(rows[1].playlist, 'preloaded');
    assert.equal(rows[2].reported, 'My Station');
    assert.equal(rows[2].playlist, 'preloaded');
    assert.equal(rows[2].selection.reason, 'Only eligible song');
});

test('shuffle diagnostics preserve saved mode zero and resolve other modes from the station offer', async t => {
    for (const [id, name] of [[0, 'My Station'], [1091989, 'Energy Boost'], [null, null]]) {
        const s = modeTracePlayer(t, true, {}, { getShuffleReturnMode: () => id });
        await s.call('CONTENT:PLAY_SHUFFLE');
        s.heard(s.getCurrentState());
        const [row] = s.report().shuffleModes.events;
        assert.equal(row.savedReturnMode, name);
        assert.equal(row.stationArtistPositions, null);
        assert.equal(row.artistMatchesStationName, null);
        assert.equal(row.selection.changedPick, false);
        assert.equal(row.selection.avoidRecent, false);
        assert.equal(row.selection.preferUnthumbed, false);
    }
});

test('shuffle diagnostics explain the final pick from the original playlist with both preferences enabled', async t => {
    const s = modeTracePlayer(t, true, { preload: true, avoidRecent: true, preferUnrated: true });
    s.api.getStations = async () => ['station-1', 'station-2'].map(stationId =>
        ({ stationId, name: 'Private Artist Radio' }));
    await s.loadStations();
    const song = (n, id, artistName, rating) => ({ ...track(rating, 'token-' + n),
        artistName, pandoraId: 'TR:' + id });
    s.playlists.push({ tracks: [song(0, 9001, 'Other', 0)] }, { tracks: [
        song(1, 9001, 'Other', 0), song(2, 9002, 'Private Artist', 1),
        song(3, 9003, 'Other', 0), song(4, 9004, 'private  artist', 0),
        { ...track(0, 'ad'), isAd: true }, song(5, 9005, 'Private Artist', 0)
    ] });
    await s.call('CONTENT:PLAY_SHUFFLE');
    const first = s.getCurrentState();
    // The preload picked the first song. Listening history changes before the handoff.
    const ready = await s.call('PLAYER:PREPARE_MIX', { ...first, remaining: 120 });
    assert.equal(ready.trackToken, 'token-1');
    s.call('PLAYER:MIX_BUFFER', ready.id, true);
    s.heard(first);
    await s.call('PLAYER:CMD', { action: 'next', value: { ...first, natural: true, elapsed: 180 } });
    assert.equal(s.getCurrentState().trackToken, 'token-3');
    s.heard(s.getCurrentState());
    const row = s.report().shuffleModes.events[1];
    assert.equal(row.playlist, 'preloaded');
    assert.equal(row.usedPreloadedAudio, false);
    assert.equal(row.pick, 3);
    assert.equal(row.artistMatchesStationName, false);
    assert.deepEqual(row.stationArtistPositions, [2, 4, 5], 'the ad is not a song');
    assert.deepEqual(row.selection, {
        avoidRecent: true, preferUnthumbed: true, changedPick: true,
        reason: "Avoid recent repeats → Prefer unthumbed songs → Pandora's order",
        considered: [1, 2, 3, 4], recentPositions: [1], thumbedPositions: [2],
        unknownRatingPositions: [], tiedPositions: [3, 4]
    });
    assert.doesNotMatch(JSON.stringify(row), /token-|Private|TR:|900[1-5]|fixture\.invalid/i);
});

test('shuffle diagnostics distinguish playlist reuse from actual audio on natural endings and skips', async t => {
    for (const enabled of [false, true]) {
        const s = modeTracePlayer(t, enabled);
        let reads = 0;
        s.api.getPlaylist = async () => ({ tracks: [track(0, 'candidate-' + ++reads)] });
        await s.call('CONTENT:PLAY_SHUFFLE');
        s.heard(s.getCurrentState());
        for (const natural of [true, false]) {
            const now = s.getCurrentState();
            const pending = await s.call('PLAYER:PREPARE_MIX', { ...now, remaining: 120 });
            s.call('PLAYER:MIX_BUFFER', pending.id, true);
            if (enabled) assert.equal(s.report().shuffleModes.songsHeard, reads - 1);
            const next = { action: 'next', value: { ...now, natural, elapsed: natural ? 180 : 10 } };
            await s.call('PLAYER:CMD', next);
            if (natural) await s.call('PLAYER:CMD', next);
            assert.equal(s.getCurrentState().trackToken, pending.trackToken);
            s.heard(s.getCurrentState(), natural);
        }
        assert.equal(reads, 3);
        if (!enabled) {
            assert.equal(s.getCurrentState().shuffleMix.traceModes, undefined);
            assert.equal(s.report().shuffleModes, undefined);
            continue;
        }
        const rows = s.report().shuffleModes.events;
        assert.deepEqual(rows.map(row => row.station), [1, 2, 1]);
        assert.deepEqual(rows.map(row => row.playlist), ['start', 'preloaded', 'preloaded']);
        assert.deepEqual(rows.map(row => row.usedPreloadedAudio), [false, true, false]);
        assert.equal(rows[1].preloadModeMatched, true);
    }
});

test('shuffle diagnostics expose a refused mode change without reporting a song or logging the error text', async t => {
    const s = modeTracePlayer(t);
    s.api.getStationModes = async () => modes(5);
    s.api.setStationMode = async () => ({ success: false, modeRequestSent: false, error: 'secret failure' });
    await s.call('CONTENT:PLAY_SHUFFLE');
    const { songsHeard, events } = s.report().shuffleModes;
    assert.equal(songsHeard, 0);
    assert.equal(events.length, 1);
    assert.equal(events[0].event, 'failed');
    assert.equal(events[0].changes[0].result, 'not sent');
    assert.doesNotMatch(JSON.stringify(events), /secret/);
});

test('local shuffle resets a tuned station and discards its old queue before playing', async () => {
    const s = setup({ getLocalMix: () => ({ mode: 'custom', ids: ['station-1', 'station-2'] }) });
    const modeByStation = new Map([['station-1', 5], ['station-2', 0]]);
    const operations = [];
    s.api.getPlaylist = async (id, start) => {
        operations.push(['playlist', id, start]);
        const token = modeByStation.get(id) ? 'artist-only' : id + '-my-station';
        return { tracks: [track(0, token)] };
    };
    s.api.getStationModes = async id => modes(modeByStation.get(id));
    s.api.setStationMode = async (id, mode) => {
        operations.push(['mode', id, mode]);
        modeByStation.set(id, mode);
        return modes(mode);
    };

    await s.handlers.get('CONTENT:PLAY_SHUFFLE')();
    await s.skipTrack();

    assert.deepEqual(operations.filter(call => call[1] === 'station-1'), [
        ['playlist', 'station-1', true], ['mode', 'station-1', 0], ['playlist', 'station-1', false]
    ]);
    assert.deepEqual(operations.filter(call => call[1] === 'station-2'), [['playlist', 'station-2', true]]);
    assert.deepEqual(s.started.map(([, token]) => token).sort(), ['station-1-my-station', 'station-2-my-station']);
});

test('local shuffle waits for confirmation of My Station, while direct playback can use Artist Only', async () => {
    const s = setup({ getLocalMix: () => ({ mode: 'custom', ids: ['station-1'] }) });
    s.api.getPlaylist = async () => ({ tracks: [track(0, 'artist-only')] });
    s.api.getStationModes = async () => modes(5);
    s.api.setStationMode = async () => modes(0);
    await s.handlers.get('CONTENT:PLAY_SHUFFLE')();
    assert.equal(s.getCurrentState().isPlaying, false);
    assert.deepEqual(s.started, []);
    assert.ok(s.messages.some(message => message.name === 'UI:ERROR' && /My Station/.test(message.data.message)));

    await s.playStation('station-1');
    assert.equal(s.getCurrentState().isPlaying, true);
    assert.deepEqual(s.started, [['station-1', 'artist-only']]);
});

test('opening a station directly restores its pre-shuffle tune after Pandora starts a fresh default session', async () => {
    const s = setup({ getLocalMix: () => ({ mode: 'custom', ids: ['station-1'] }) });
    let mode = 0;
    const available = () => ({ ...modes(mode), modes: [
        { id: 0, name: 'My Station', available: true }, { id: 5, name: 'Artist Only', available: true }
    ] });
    s.api.getPlaylist = async (_id, freshStation) => {
        if (freshStation) mode = 0;
        return { tracks: [track(0, mode === 5 ? 'artist-only' : 'my-station')] };
    };
    s.api.getStationModes = async () => available();
    s.api.setStationMode = async (_id, next) => { mode = next; return available(); };

    await s.playStation('station-1');
    await s.loadStationModes('station-1');
    assert.equal((await s.changeStationMode('station-1', 5)).success, true);
    await s.handlers.get('CONTENT:PLAY_SHUFFLE')();
    assert.equal(s.getCurrentState().isShuffle, true);
    assert.equal(s.getCurrentState().trackToken, 'my-station');
    await s.playStation('station-1');
    assert.equal(s.getCurrentState().trackToken, 'artist-only');
    assert.equal(s.getCurrentState().isShuffle, false);
});

test('shuffle discards a first fragment built before a station start reset and restores the original mode', async () => {
    const s = setup({ getLocalMix: () => ({ mode: 'custom', ids: ['station-1'] }) });
    let current = 5;
    const available = () => {
        const result = modes(current);
        result.modes.find(m => m.id === 5).available = true;
        return result;
    };
    s.api.getStationModes = async () => available();
    s.api.setStationMode = async (_, id) => { current = id; return available(); };
    s.api.getPlaylist = async (_, start) => {
        const song = track(0, current === 5 ? 'artist-only' : 'my-station');
        if (start) current = 0;
        return { tracks: [song] };
    };
    await s.handlers.get('CONTENT:PLAY_SHUFFLE')();
    assert.equal(s.getCurrentState().trackToken, 'my-station');
    assert.deepEqual(s.started, [['station-1', 'my-station']]);
    await s.playStation('station-1');
    assert.equal(s.getCurrentState().trackToken, 'artist-only');
});

test('local shuffle also verifies My Station on queue refill and expired audio recovery', async () => {
    for (const recovery of [false, true]) {
        const s = setup({ getLocalMix: () => ({ mode: 'custom', ids: ['station-1'] }) });
        let current = 0;
        s.api.getStationModes = async () => modes(current);
        s.api.setStationMode = async (_, id) => { current = id; return modes(id); };
        s.api.getPlaylist = async (_, start) => ({
            tracks: [track(0, start ? 'first' : current === 5 ? 'artist-only' : 'fresh')]
        });
        await s.handlers.get('CONTENT:PLAY_SHUFFLE')();
        current = 5;
        if (recovery) await recoverAudio(s);
        else await s.skipTrack();
        assert.equal(s.getCurrentState().trackToken, 'fresh');
        assert.deepEqual(s.started, [['station-1', 'first'], ['station-1', 'fresh']]);
    }
});

test('missing mode information cannot silently pass a previously tuned station through shuffle', async () => {
    for (const offered of [false, true]) {
        const s = setup({ getLocalMix: () => ({ mode: 'custom', ids: ['station-1'] }) });
        const reads = [modes(5), offered ? modes(null) : { success: true, available: false, currentModeId: null }];
        s.api.getStationModes = async () => reads.shift() || modes(0);
        s.api.getPlaylist = async (_, start) => ({ tracks: [track(0, start ? 'artist-only' : 'fresh')] });
        await s.handlers.get('CONTENT:PLAY_SHUFFLE')();
        assert.deepEqual(s.started, offered ? [['station-1', 'fresh']] : []);
    }
});

test('local shuffle never plays a fragment when confirmation failed, even after a lost mode response', async () => {
    for (const accepted of [false, true]) {
        const s = setup({ getLocalMix: () => ({ mode: 'custom', ids: ['station-1'] }) });
        let current = 5;
        s.api.getStationModes = async () => modes(current);
        s.api.setStationMode = async () => {
            if (accepted) current = 0;
            return { success: false, modeRequestSent: true };
        };
        s.api.getPlaylist = async () => ({ tracks: [track(0, current ? 'artist-only' : 'fresh')] });
        await s.handlers.get('CONTENT:PLAY_SHUFFLE')();
        assert.deepEqual(s.started, accepted ? [['station-1', 'fresh']] : []);
    }
});

test('leaving local shuffle while checking the old tuning prevents a late station start', async () => {
    const s = setup({ getLocalMix: () => ({ mode: 'custom', ids: ['station-1'] }) });
    let finish;
    s.api.getStationModes = () => new Promise(resolve => { finish = resolve; });
    const requests = [];
    s.api.getPlaylist = async id => { requests.push(id); return { tracks: [track(0, id)] }; };
    const pending = s.handlers.get('CONTENT:PLAY_SHUFFLE')();
    await tick();
    await s.playStation('station-2');
    finish(modes(5));
    await pending;
    assert.deepEqual(requests, ['station-2']);
    assert.deepEqual(s.started, [['station-2', 'station-2']]);
    assert.equal(s.getCurrentState().isShuffle, false);
});

test('taking over a local shuffle stream checks the mode before starting audio', async () => {
    const s = setup({ getLocalMix: () => ({ mode: 'all' }) });
    let activeMode = 5;
    s.api.getPlaylist = async () => {
        if (!s.calls.some(call => call[0] === 'resume' && call[1] === true)) return { streamConflict: true };
        return { tracks: [track(0, activeMode ? 'artist-only' : 'my-station')] };
    };
    s.api.getStationModes = async () => modes(activeMode);
    s.api.setStationMode = async (_id, mode) => {
        activeMode = mode;
        return modes(mode);
    };
    const pending = s.handlers.get('CONTENT:PLAY_SHUFFLE')();
    await tick();
    assert.equal(s.prompts.length, 1);
    assert.deepEqual(s.started, []);
    s.prompts[0].choose(true);
    await pending;
    assert.equal(s.getCurrentState().trackToken, 'my-station');
    assert.equal(s.getCurrentState().isPlaying, true);
});

test('stations beyond the first page reach the library, import, named mixes and playback', async () => {
    let saved;
    const s = setup({
        getRememberedShuffle: () => null, rememberShuffle() {},
        getLocalMix: () => saved, setLocalMix: mix => { saved = mix; return true; }
    });
    const ids = Array.from({ length: 264 }, (_, i) => 'station-' + (i + 1));
    s.api.getStations = async () => [...ids.map(stationId => ({ stationId })),
        { stationId: 'shuffle', isShuffle: true }, { stationId: 'excluded', canShuffleStation: false }];
    await s.loadStations();
    const collection = s.messages.find(message => message.name === 'UI:COLLECTION_DATA');
    assert.equal(collection.data[263].stationId, 'station-264');
    s.api.getStations = async () => null;
    assert.equal(await s.loadStations(), null);
    assert.equal(s.messages.filter(message => message.name === 'UI:COLLECTION_DATA').length, 1);
    const event = { sender: s.window.webContents };
    s.api.getShuffleStation = async () => ({ shuffleStationIds: [...ids, 'shuffle', 'excluded'] });
    const imported = await s.handlers.get('MIX:IMPORT')(event);
    assert.deepEqual(Array.from(imported), ids);
    const save = s.handlers.get('MIX:SAVE');
    const preset = { name: 'All stations', ids: imported };
    assert.equal(save(event, { mode: 'custom', ids: imported, presets: [preset], activePreset: preset.name }), true);
    assert.equal(saved.activePreset, preset.name);
    assert.deepEqual(Array.from(saved.presets[0].ids), ids);
    assert.equal(s.started.length, 0);
    const last = { name: 'Last', ids: ['station-264'] };
    assert.equal(save(event, { mode: 'custom', ids: last.ids, presets: [preset, last], activePreset: last.name }), true);
    await s.handlers.get('CONTENT:PLAY_SHUFFLE')();
    assert.equal(s.getCurrentState().stationId, 'station-264');
});

test('switching from a stale Home picker cannot undo a rename or newer preload settings', () => {
    const daily = { name: 'Daily', ids: ['station-1'] };
    const other = { name: 'Other', ids: ['station-2'] };
    const renamed = { ...daily, name: 'Renamed', smart: { preload: true } };
    let saved = { mode: 'custom', ids: daily.ids, activePreset: daily.name, presets: [daily, other] };
    const s = setup({ getLocalMix: () => saved, setLocalMix: value => { saved = value; return true; } });
    const save = draft => s.handlers.get('MIX:SAVE')({ sender: s.window.webContents }, draft);
    const stale = { ...saved, selectOnly: true };
    assert.equal(save({ ...saved, renamedFrom: daily.name, activePreset: renamed.name, presets: [other, renamed] }), true);
    assert.equal(save(stale), false, 'a removed shortcut cannot recreate the old preset');
    assert.equal(save({ ...stale, activePreset: other.name, ids: other.ids }), true);
    assert.equal(saved.activePreset, other.name);
    assert.deepEqual(structuredClone(saved.presets), [other, renamed]);
    assert.equal(save({ ...stale, mode: 'pandora' }), true);
    assert.equal(saved.activePreset, null);
    assert.deepEqual(structuredClone(saved.presets), [other, renamed]);
});

test('saving a different mix or switching to Pandora keeps missing and ineligible preset members', async () => {
    const originals = [
        { name: 'Evening', ids: ['missing', 'station-1', 'blocked'] },
        { name: 'Offline', ids: ['absent'] }
    ];
    let saved = { mode: 'custom', ids: originals[0].ids, activePreset: 'Evening', presets: structuredClone(originals) };
    const s = setup({
        getRememberedShuffle: () => null, rememberShuffle() {},
        getLocalMix: () => saved, setLocalMix: mix => { saved = mix; return true; }
    });
    const event = { sender: s.window.webContents };
    const save = settings => s.handlers.get('MIX:SAVE')(event, settings);
    s.api.getStations = async () => [
        { stationId: 'station-1' }, { stationId: 'station-2' },
        { stationId: 'blocked', canShuffleStation: false }
    ];
    await s.loadStations();
    const other = { name: 'Morning', ids: ['station-2'] };
    assert.equal(save({ mode: 'custom', ids: other.ids, presets: [...saved.presets, other], activePreset: other.name }), true);
    assert.deepEqual(structuredClone(saved.presets), [...originals, other]);
    assert.equal(save({ mode: 'pandora', ids: [], presets: saved.presets }), true);
    assert.deepEqual(structuredClone(saved.presets), [...originals, other]);
    assert.equal(saved.activePreset, null);
    assert.equal(save({ mode: 'custom', ids: ['station-1'], presets: saved.presets, activePreset: 'Evening' }), true);
    assert.equal(saved.activePreset, 'Evening');
    assert.deepEqual(Array.from(saved.ids), originals[0].ids);
    assert.equal(s.started.length, 0);
    await s.handlers.get('CONTENT:PLAY_SHUFFLE')();
    assert.equal(s.getCurrentState().stationId, 'station-1');
    s.api.getStations = async () => [{ stationId: 'missing' }];
    await s.loadStations();
    await s.handlers.get('CONTENT:PLAY_SHUFFLE')();
    assert.equal(s.getCurrentState().stationId, 'missing');
});

test('editing a preset changes visible members, honors deletion and never imports unknown ids from a draft', () => {
    let saved = { presets: [{ name: 'Night', ids: ['hidden', 'station-1'] }] };
    const s = setup({ getLocalMix: () => saved, setLocalMix: mix => { saved = mix; return true; } });
    const save = presets => s.handlers.get('MIX:SAVE')({ sender: s.window.webContents },
        { mode: 'custom', ids: ['station-2'], activePreset: 'Night', presets });
    const edits = [{ name: 'Night', ids: ['station-2', 'unknown'] }];
    assert.equal(save(edits), true);
    assert.deepEqual(Array.from(saved.ids), ['hidden', 'station-2']);
    assert.deepEqual(structuredClone(saved.presets), [{ name: 'Night', ids: ['hidden', 'station-2'] }]);
    assert.equal(s.handlers.get('MIX:SAVE')({ sender: s.window.webContents },
        { mode: 'pandora', ids: [], presets: [] }), true);
    assert.equal(saved.presets.length, 0);
    assert.equal(saved.activePreset, null);
    assert.equal(save(edits), true);
    assert.deepEqual(Array.from(saved.presets[0].ids), ['station-2']);
    saved = { presets: [{ name: 'Night', ids: ['second-account-only'] }] };
    assert.equal(save(edits), true);
    assert.deepEqual(Array.from(saved.ids), ['second-account-only', 'station-2']);
});

test('rename preserves unavailable stations and changes the playing name without restarting playback', async () => {
    const preset = { name: 'Evening', ids: ['missing', 'station-1'] };
    let saved = { mode: 'custom', ids: preset.ids, presets: [preset], activePreset: preset.name };
    const s = setup({ getLocalMix: () => saved, setLocalMix: mix => { saved = mix; return true; } });
    await s.handlers.get('CONTENT:PLAY_SHUFFLE')();
    const before = s.getCurrentState();
    const save = options => s.handlers.get('MIX:SAVE')({ sender: s.window.webContents }, options);
    const ids = ['station-1'];
    const rename = { mode: 'custom', ids, activePreset: 'Night', renamedFrom: 'Evening',
        presets: [{ name: 'Night', ids, editableIds: ids }] };
    assert.equal(save({ ...rename, renamedFrom: 'Unknown' }), false);
    assert.equal(save({ ...rename, presets: [preset, ...rename.presets] }), false);
    assert.equal(save(rename), true);
    assert.deepEqual(structuredClone(saved.presets), [{ name: 'Night', ids: preset.ids }]);
    assert.equal(s.getCurrentState().shuffleMix.name, 'Night');
    assert.equal(s.getCurrentState().trackToken, before.trackToken);
    assert.equal(s.started.length, 1);
});

test('a station returning mid-edit is kept until the user can explicitly uncheck it', async () => {
    let saved = { presets: [{ name: 'Study', ids: ['first', 'second', 'returning'] }] };
    const s = setup({
        getRememberedShuffle: () => null, rememberShuffle() {},
        getLocalMix: () => saved, setLocalMix: mix => { saved = mix; return true; }
    });
    const ids = ['first', 'second', 'returning'];
    s.api.getStations = async () => ids.map(stationId => ({ stationId }));
    await s.loadStations();
    const submit = editableIds => s.handlers.get('MIX:SAVE')({ sender: s.window.webContents }, {
        mode: 'custom', ids: ['first'], activePreset: 'Study',
        presets: [{ name: 'Study', ids: ['first', 'unavailable'], editableIds }]
    });
    assert.equal(submit(['first', 'second']), true);
    assert.deepEqual(Array.from(saved.presets[0].ids), ['first', 'returning']);
    assert.deepEqual(Array.from(saved.ids), ['first', 'returning']);
    assert.equal(submit(ids), true);
    assert.deepEqual(Array.from(saved.presets[0].ids), ['first']);
    assert.equal(submit('first'), false);
});

test('saving a named mix still works if the collection shrinks while the editor is open', async () => {
    const members = ['first', 'second', 'third'];
    let saved = { presets: [{ name: 'Study', ids: members }] };
    const s = setup({
        getRememberedShuffle: () => null, rememberShuffle() {},
        getLocalMix: () => saved, setLocalMix: mix => { saved = mix; return true; }
    });
    s.api.getStations = async () => members.map(stationId => ({ stationId }));
    await s.loadStations();
    const submit = ids => s.handlers.get('MIX:SAVE')({ sender: s.window.webContents }, {
        mode: 'custom', ids, activePreset: 'Study',
        presets: [{ name: 'Study', ids, editableIds: members }]
    });
    s.api.getStations = async () => [{ stationId: 'first' }];
    await s.loadStations();
    assert.equal(submit(['first', 'second']), true);
    assert.deepEqual(Array.from(saved.ids), ['first', 'second']);
    assert.equal(saved.activePreset, 'Study');
    assert.equal(s.started.length, 0);
    await s.handlers.get('CONTENT:PLAY_SHUFFLE')();
    assert.equal(s.getCurrentState().stationId, 'first');
    assert.equal(submit(['second']), false);
    s.api.getStations = async () => [];
    await s.loadStations();
    assert.equal(s.handlers.get('MIX:SAVE')({ sender: s.window.webContents },
        { mode: 'pandora', ids: [], presets: [] }), false);
    assert.deepEqual(Array.from(saved.ids), ['first', 'second']);
});

test('unchecking a station before it disappears keeps it out when the collection recovers', async () => {
    let saved = { presets: [{ name: 'Morning', ids: ['first', 'second', 'hidden'] }] };
    const s = setup({
        getRememberedShuffle: () => null, rememberShuffle() {},
        getLocalMix: () => saved, setLocalMix: mix => { saved = mix; return true; }
    });
    s.api.getStations = async () => [{ stationId: 'first' }];
    await s.loadStations();
    assert.equal(s.handlers.get('MIX:SAVE')({ sender: s.window.webContents }, {
        mode: 'custom', ids: ['first'], activePreset: 'Morning',
        presets: [{ name: 'Morning', ids: ['first', 'unknown'], editableIds: ['first', 'second'] }]
    }), true);
    assert.deepEqual(Array.from(saved.presets[0].ids), ['first', 'hidden']);
    s.api.getStations = async () => [{ stationId: 'second' }, { stationId: 'first' }];
    await s.loadStations();
    await s.handlers.get('CONTENT:PLAY_SHUFFLE')();
    assert.equal(s.getCurrentState().stationId, 'first');
});

test('Copy from Pandora survives a natural queue transition but rejects a lost member or sign-out', async () => {
    const s = catalogPlayer();
    s.seed([track()]);
    editQueue(s, 'add', 'TR:22');
    const pending = () => {
        const read = Promise.withResolvers();
        s.api.getShuffleStation = () => read.promise;
        const result = s.handlers.get('MIX:IMPORT')({ sender: s.window.webContents });
        return (second = 'missing') => {
            read.resolve({ shuffleStationIds: ['station-1', second] });
            return result;
        };
    };
    const duringEnd = pending();
    await s.command('next', { ...s.position(180), natural: true });
    assert.equal(s.getCurrentState().trackToken, 'TR:22');
    assert.deepEqual(structuredClone(await duringEnd()), ['station-1']);
    const duringRemoval = pending();
    s.api.getStations = async () => [{ stationId: 'station-1' }];
    await s.loadStations();
    assert.equal(await duringRemoval('station-2'), null, 'never replace a draft with a partial selection');
    const duringLogout = pending();
    await s.handlers.get('AUTH:LOGOUT')();
    assert.equal(await duringLogout(), null);
});

test('mix editing rejects invalid station selections and imports only known ids', async () => {
    const saved = [];
    const s = setup({setLocalMix: settings => { saved.push(settings); return true; }});
    const event = {sender:s.window.webContents};
    const save = s.handlers.get('MIX:SAVE');
    assert.equal(save(event,{mode:'custom',ids:['bad'],presets:[]}),false);
    assert.equal(save(event,{mode:'custom',ids:['station-1'],presets:[]}),false);
    assert.equal(save(event,{mode:'custom',ids:['station-1'],activePreset:null,presets:[]}),false);
    assert.equal(save(event,{mode:'custom',ids:['station-1'],activePreset:'   ',presets:[{name:'   ',ids:['station-1']}]}),false);
    assert.equal(saved.length,0);
    const presets = [{ name: 'Test 1', ids: ['station-1'] }, { name: 'Test 2', ids: ['station-1'] }];
    assert.equal(save(event,{mode:'custom',ids:['station-1'],presets,activePreset:'Test 1'}),true);
    assert.equal(saved.at(-1).activePreset, 'Test 1');
    assert.equal(save(event,{mode:'custom',ids:['station-2'],presets,activePreset:'Test 1'}),false);
    assert.equal(saved.at(-1).activePreset, 'Test 1');
    assert.equal(save(event,{mode:'all',ids:[],presets:[]}),false);
    assert.equal(save({},{mode:'custom',ids:['station-1'],presets:[]}),false);
    s.api.getShuffleStation = async () => ({shuffleStationIds:['station-1','absent']});
    assert.deepEqual(Array.from(await s.handlers.get('MIX:IMPORT')(event)),['station-1']);
});

test('the playback source follows the selected recording even after the queue empties', async () => {
    const s = catalogPlayer();
    const source = () => s.getCurrentState().onDemandSource;
    await s.select('catalog-track:TR:21');
    editQueue(s, 'add', 'TR:22');
    assert.equal(source(), 'song');
    await s.command('next', { ...s.position(180), natural: true });
    assert.equal(s.getCurrentState().queue.length, 0);
    assert.equal(source(), 'queue');
    await s.command('pause', s.position(10));
    await s.command('play');
    assert.equal(source(), 'queue');
    await s.select('album:AL:1');
    await s.command('next', s.position(10));
    assert.equal(source(), 'album');
    await s.select('catalog-track:TR:22');
    assert.equal(source(), 'song');
    await s.playStation('station-1');
    assert.equal(source(), null);
});

test('playing a queued recording directly consumes only its row and preserves the remaining order', async () => {
    const s = catalogPlayer();
    for (const id of ['TR:31', 'TR:21', 'TR:32']) editQueue(s, 'add', id);
    await s.select('album:AL:1');
    assert.equal(s.getCurrentState().queue.length, 3, 'Starting an album is not a direct track selection');
    await s.select('catalog-track:TR:21');
    assert.equal(s.getCurrentState().onDemandSource, 'song');
    assert.deepEqual(Array.from(s.getCurrentState().queue, item => item.id), ['TR:31', 'TR:32']);
    for (const id of ['TR:31', 'TR:32']) {
        await s.command('next', { ...s.position(180), natural: true });
        assert.equal(s.getCurrentState().trackToken, id);
    }
    assert.equal(s.getCurrentState().catalogCanSkip, false, 'A direct selection replaces the album bookmark');
});

test('a failed direct selection keeps the queued recording, while deliberately queuing it again still works', async () => {
    const s = catalogPlayer();
    editQueue(s, 'add', 'TR:21');
    const start = s.api.catalog.start;
    s.api.catalog.start = async () => { throw new Error('Unavailable'); };
    assert.equal((await s.select('catalog-track:TR:21')).success, false);
    assert.equal(s.getCurrentState().queue[0].id, 'TR:21');
    s.api.catalog.start = start;
    await s.select('catalog-track:TR:21');
    assert.equal(s.getCurrentState().queue.length, 0);
    assert.equal(editQueue(s, 'add', 'TR:21'), true);
    await s.command('pause', s.position(12));
    await s.command('play');
    assert.equal(s.getCurrentState().queue[0].id, 'TR:21');
});

test('a pending direct selection cannot consume a later addition of the same recording', async () => {
    const s = catalogPlayer();
    editQueue(s, 'add', 'TR:21');
    const select = s.api.catalog.selection;
    let release;
    s.api.catalog.selection = id => new Promise(resolve => { release = () => resolve(select(id)); });
    const pending = s.select('catalog-track:TR:21');
    assert.equal(editQueue(s, 'remove', 'TR:21'), true);
    assert.equal(editQueue(s, 'add', 'TR:21'), true);
    release();
    assert.equal((await pending).success, true);
    assert.equal(s.getCurrentState().queue[0].id, 'TR:21');
});

test('Premium queue edits keep playback intact and advance once per natural end before after-playback', async () => {
    const s = catalogPlayer();
    const queue = (action, id) => s.handlers.get('CONTENT:QUEUE')({ sender: s.window.webContents }, action, { id, title: id });
    await s.select('catalog-track:TR:21');
    const first = { ...s.position(180), natural: true };
    assert.equal(queue('add', 'TR:22'), true);
    assert.equal(queue('add', 'TR:22'), false);
    assert.equal(queue('add', 'TR:23'), true);
    assert.equal(queue('up', 'TR:23'), true);
    assert.equal(s.getCurrentState().trackToken, 'TR:21');
    assert.equal(s.getCurrentState().catalogCanSkip, true);
    assert.deepEqual(s.calls, []);
    await Promise.all([s.command('next', first), s.command('next', first)]);
    assert.deepEqual(s.calls, [['ended', 'TR:21', 180]]);
    assert.equal(s.getCurrentState().trackToken, 'TR:23');
    await s.command('next', first);
    assert.equal(s.getCurrentState().queue.length, 1);
    await s.command('next', { ...s.position(150), natural: true });
    assert.equal(s.getCurrentState().trackToken, 'TR:22');
    assert.equal(s.getCurrentState().queue.length, 0);
    assert.equal(s.getCurrentState().catalogCanSkip, false);
    await s.command('next', { ...s.position(190), natural: true });
    assert.equal(s.getCurrentState().isPlaying, false);
    assert.deepEqual(s.calls.map(call => call[0]), ['ended', 'ended', 'ended']);
});

test('queue accepts only Premium track IDs from the app and clears on sign-out', async () => {
    const s = catalogPlayer();
    const edit = s.handlers.get('CONTENT:QUEUE');
    const sender = { sender: s.window.webContents };
    const entry = { id: 'TR:46', title: 'Test', audioURL: 'untrusted' };
    assert.equal(edit({}, 'add', entry), false);
    assert.equal(edit(sender, 'add', { ...entry, id: 'AL:11' }), false);
    s.api.hasPremiumAccess = () => false;
    assert.equal(edit(sender, 'add', entry), false);
    s.api.hasPremiumAccess = () => true;
    assert.equal(edit(sender, 'add', entry), true);
    assert.equal(s.getCurrentState().queue[0].audioURL, undefined);
    await s.handlers.get('AUTH:LOGOUT')();
    assert.equal(s.getCurrentState().queue.length, 0);
});

test('the Premium queue can follow station playback and retains an unavailable track for retry', async () => {
    const s = catalogPlayer();
    s.seed([{ ...track(), musicId: 'S42' }]);
    assert.equal(s.getCurrentState().history[0].catalogId, 'TR:42');
    const edit = s.handlers.get('CONTENT:QUEUE');
    edit({ sender: s.window.webContents }, 'add', { id: 'TR:33', title: 'Test' });
    const select = s.api.catalog.selection;
    s.api.catalog.selection = async () => { throw new Error('Unavailable'); };
    await s.command('next', s.position(10));
    assert.equal(s.getCurrentState().trackToken, 'track-1');
    assert.equal(s.getCurrentState().queue.length, 1);
    s.api.catalog.selection = select;
    await s.command('next', s.position(20));
    assert.equal(s.getCurrentState().trackToken, 'TR:33');
    assert.equal(s.getCurrentState().queue.length, 0);
});

function editQueue(s, action, id) {
    return s.handlers.get('CONTENT:QUEUE')({ sender: s.window.webContents }, action, { id, title: id });
}

test('Play starts a queued song when idle or finished but resumes a paused song first', async () => {
    const s = catalogPlayer();
    editQueue(s, 'add', 'TR:31');
    assert.equal((await s.command('play')).success, true);
    assert.equal(s.getCurrentState().trackToken, 'TR:31');
    await s.command('pause', s.position(10));
    editQueue(s, 'add', 'TR:32');
    await s.command('play');
    assert.equal(s.getCurrentState().trackToken, 'TR:31');
    assert.equal(s.getCurrentState().queue.length, 1);
    for (const id of ['TR:32', 'TR:33']) {
        await s.command('next', { ...s.position(180), natural: true });
        if (id === 'TR:33') {
            editQueue(s, 'add', id);
            await s.command('play');
        }
        assert.equal(s.getCurrentState().trackToken, id);
        assert.equal(s.getCurrentState().queue.length, 0);
    }
});

test('a queued natural end cannot replace a new song the listener is still opening', async () => {
    const s = catalogPlayer();
    await s.select('catalog-track:TR:21');
    editQueue(s, 'add', 'TR:22');
    const select = s.api.catalog.selection;
    let release;
    s.api.catalog.selection = id => id === 'TR:31' ? new Promise(resolve => { release = () => resolve(select(id)); }) : select(id);
    const choice = s.select('catalog-track:TR:31');
    await tick();
    const end = s.command('next', { ...s.position(180), natural: true });
    await tick();
    release();
    await Promise.all([choice, end]);
    assert.equal(s.getCurrentState().trackToken, 'TR:31');
    assert.equal(s.getCurrentState().queue[0].id, 'TR:22');
});

test('switching songs frees queue editing while the old lookup is pending', async () => {
    const s = catalogPlayer();
    await s.select('catalog-track:TR:21');
    editQueue(s, 'add', 'TR:22');
    const select = s.api.catalog.selection;
    let release;
    s.api.catalog.selection = id => id === 'TR:22' ? new Promise(resolve => { release = () => resolve(select(id)); }) : select(id);
    const pending = s.command('next', s.position(15));
    await tick();
    await s.select('catalog-track:TR:31');
    const added = editQueue(s, 'add', 'TR:32');
    release();
    await pending;
    assert.equal(added, true);
    assert.equal(s.getCurrentState().trackToken, 'TR:31');
    assert.deepEqual(Array.from(s.getCurrentState().queue, item => item.id), ['TR:22', 'TR:32']);
});

test('a delayed collection cannot restore stations or overwrite mixes after sign-out', async () => {
    const s = setup({ getRememberedShuffle: () => null, setLocalMix: () => true });
    let release;
    s.api.getStations = () => new Promise(resolve => { release = resolve; });
    const pending = s.loadStations();
    await s.handlers.get('AUTH:LOGOUT')();
    release([{ stationId: 'previous' }]);
    await pending;
    assert.equal(s.messages.some(event => event.name === 'UI:COLLECTION_DATA'), false);
    assert.equal(s.handlers.get('MIX:SAVE')({ sender: s.window.webContents },
        { mode: 'pandora', ids: [], presets: [{ name: 'Work', ids: ['previous'] }] }), false);
});

test('Play retries a queue lookup or stream failure after a natural end and reports that end only once', async () => {
    for (const step of ['selection', 'start']) {
        const s = catalogPlayer();
        await s.select('catalog-track:TR:21');
        editQueue(s, 'add', 'TR:22');
        const original = s.api.catalog[step];
        s.api.catalog[step] = async () => { throw new Error('Temporary failure'); };
        await s.command('next', { ...s.position(180), natural: true });
        assert.equal(s.getCurrentState().isPlaying, false);
        assert.equal(s.getCurrentState().queue.length, 1);
        s.api.catalog[step] = original;
        await s.command('play');
        assert.equal(s.getCurrentState().trackToken, 'TR:22');
        assert.equal(s.getCurrentState().isPlaying, true);
        assert.equal(s.getCurrentState().queue.length, 0);
        assert.deepEqual(s.calls, [['ended', 'TR:21', 180]]);
    }
});

async function failQueueAtEnd(s, step, edit = 'remove') {
    editQueue(s, 'add', 'TR:42');
    const original = s.api.catalog[step];
    s.api.catalog[step] = async () => { throw new Error('Unavailable queue item'); };
    const ending = { ...s.position(180), natural: true };
    await s.command('next', ending);
    s.api.catalog[step] = original;
    assert.equal(s.getCurrentState().isPlaying, false);
    assert.equal(s.getCurrentState().queue[0].id, 'TR:42');
    if (edit) assert.equal(editQueue(s, edit, 'TR:42'), true);
    assert.equal(s.getCurrentState().isPlaying, false, 'editing should not start playback');
    return ending;
}

test('station Replay takes precedence over a slow queue retry, even while awaiting approval', async () => {
    for (const fail of [false, true]) {
        for (const early of [false, true]) {
            const s = catalogPlayer();
            s.seed([track(0, 'A'), track(0, 'B')]);
            await failQueueAtEnd(s, 'selection', null);
            s.messages.length = 0;
            const lookup = Promise.withResolvers();
            const approval = Promise.withResolvers();
            const select = s.api.catalog.selection;
            s.api.catalog.selection = () => lookup.promise;
            s.api.playbackResumed = () => approval.promise;
            const retry = s.command('play');
            await tick();
            const replay = s.command('replayCurrent', s.position());
            if (!early) {
                approval.resolve({ success: true });
                await replay;
            }
            if (fail) lookup.reject(new Error('Expired queue lookup'));
            else lookup.resolve(await select('TR:42'));
            await retry;
            if (early) approval.resolve({ success: true });
            assert.equal((await replay).success, true);
            assert.equal(s.getCurrentState().trackToken, 'A');
            assert.equal(s.getCurrentState().isPlaying, true);
            assert.equal(s.getCurrentState().trackEnded, false);
            assert.equal(s.messages.some(m => m.name === 'UI:ERROR'), false);
            assert.equal(s.getCurrentState().queue[0].id, 'TR:42');
            s.api.catalog.selection = select;
            await s.command('next', { ...s.position(180), natural: true });
            assert.equal(s.getCurrentState().trackToken, 'TR:42', 'the next natural end still plays the queue');
        }
    }
});

test('Replay reports the actual natural end once after a failed queue lookup or start', async () => {
    for (const step of ['selection', 'start']) {
        const s = catalogPlayer();
        await s.select('album:AL:1');
        await s.handlers.get('PLAYER:CATALOG_EVENT')({ sender: s.window.webContents },
            { kind: 'progress', ...s.position(150) });
        await failQueueAtEnd(s, step);
        await s.command('replayCurrent', s.position());
        assert.deepEqual(s.calls.filter(([action]) => action === 'ended'), [['ended', 'TR:21', 180]]);
        assert.equal(s.getCurrentState().trackToken, 'TR:21');
        assert.equal(s.getCurrentState().isPlaying, true);
    }
});

test('removing a failed queue item advances a station only once and leaves later pauses resumable', async () => {
    for (const step of ['selection', 'start']) {
        const s = catalogPlayer();
        s.seed([track(0, 'A'), track(0, 'B'), track(0, 'C')]);
        const stale = await failQueueAtEnd(s, step, 'clear');
        await s.command('next', stale);
        assert.equal(s.getCurrentState().isPlaying, false);
        await Promise.all([s.command('play'), s.command('play')]);
        await s.command('next', stale);
        assert.equal(s.getCurrentState().trackToken, 'B');
        assert.equal(s.getCurrentState().isPlaying, true);
        await s.command('pause', s.position(12));
        await s.command('play');
        assert.equal(s.getCurrentState().trackToken, 'B');
    }
});

test('explicit Replay after a queue failure reloads the displayed song and then advances normally', async () => {
    for (const source of ['station', 'album']) {
        for (const step of ['selection', 'start']) {
            const s = catalogPlayer();
            if (source === 'station') s.seed([track(0, 'A'), track(0, 'B'), track(0, 'C')]);
            else await s.select('album:AL:1');
            const token = s.getCurrentState().trackToken;
            await failQueueAtEnd(s, step);
            assert.equal(s.getCurrentState().trackEnded, true);
            assert.equal((await s.command('replayCurrent', s.position(180))).success, true);
            assert.equal(s.getCurrentState().trackToken, token);
            assert.equal(s.getCurrentState().trackEnded, false);
            assert.equal(s.messages.at(-1).data.reloadAudio, true);
            await s.command('next', { ...s.position(180), natural: true });
            assert.equal(s.getCurrentState().trackToken, source === 'station' ? 'B' : 'TR:22');
            if (source === 'album') {
                await s.command('next', { ...s.position(180), natural: true });
                assert.equal(s.getCurrentState().isPlaying, false, 'no stale album bookmark');
            }
        }
    }
});

test('a pause during failed queue recovery wins and local Shuffle advances on the next Play', async () => {
    const s = catalogPlayer({ getLocalMix: () => ({ mode: 'custom', ids: ['station-1', 'station-2'] }) });
    s.api.getPlaylist = async id => ({ tracks: [track(0, id)] });
    await s.handlers.get('CONTENT:PLAY_SHUFFLE')();
    const first = s.getCurrentState().stationId;
    await failQueueAtEnd(s, 'start');
    const resume = s.api.playbackResumed;
    let finish;
    s.api.playbackResumed = () => new Promise(resolve => { finish = resolve; });
    const play = s.command('play');
    await s.command('pause', s.position(180));
    finish({ success: true });
    await play;
    assert.equal(s.getCurrentState().isPlaying, false);
    assert.equal(s.getCurrentState().stationId, first);
    s.api.playbackResumed = resume;
    await s.command('play');
    assert.notEqual(s.getCurrentState().stationId, first);
    assert.equal(s.getCurrentState().isShuffle, true);
    assert.equal(s.getCurrentState().isPlaying, true);
});

test('a discarded queue failure continues an album at its next track without a second end event', async () => {
    for (const step of ['selection', 'start']) {
        const s = catalogPlayer();
        const select = s.api.catalog.selection;
        s.api.catalog.selection = async id => id === 'AL:1'
            ? { albumId: id, ids: ['TR:21', 'TR:22', 'TR:23'] } : select(id);
        await s.select('album:AL:1');
        await s.command('next', { ...s.position(180), natural: true });
        const stale = await failQueueAtEnd(s, step);
        assert.equal(s.getCurrentState().catalogCanSkip, true);
        await s.command('play');
        await s.command('next', stale);
        assert.equal(s.getCurrentState().trackToken, 'TR:23');
        assert.equal(s.getCurrentState().trackIndex, 2);
        assert.equal(s.getCurrentState().onDemandSource, 'album');
        assert.equal(s.getCurrentState().isPlaying, true);
        assert.deepEqual(s.calls, [['ended', 'TR:21', 180], ['ended', 'TR:22', 180]]);
    }
});

test('discarding a failed queue item retains an interrupted album even if its return needs a retry', async () => {
    const s = catalogPlayer();
    await s.select('album:AL:1');
    editQueue(s, 'add', 'TR:31');
    await s.command('next', { ...s.position(180), natural: true });
    await failQueueAtEnd(s, 'selection');
    const start = s.api.catalog.start;
    s.api.catalog.start = async () => { throw new Error('Album unavailable'); };
    await s.command('play');
    assert.equal(s.getCurrentState().isPlaying, false);
    s.api.catalog.start = start;
    await s.command('play');
    assert.equal(s.getCurrentState().trackToken, 'TR:22');
    assert.deepEqual(s.calls, [['ended', 'TR:21', 180], ['ended', 'TR:31', 180]]);
});

test('clearing a failed queue after the final song follows the after-playback preference once', async () => {
    for (const mode of ['stop', 'return', 'radio']) {
        for (const step of ['selection', 'start']) {
            const s = catalogPlayer({ getAfterPlayback: () => mode, getRememberedShuffle: () => null });
            s.seed([track()]);
            s.api.createStation = async id => { assert.equal(id, 'TR:21'); return { stationId: 'radio' }; };
            s.api.getStations = async () => [{ stationId: 'radio' }];
            await s.select('catalog-track:TR:21');
            await failQueueAtEnd(s, step, 'clear');
            await s.command('play');
            assert.equal(s.getCurrentState().stationId, mode === 'return' ? 'station-1' : mode === 'radio' ? 'radio' : null);
            assert.equal(s.getCurrentState().isPlaying, mode !== 'stop');
            assert.deepEqual(s.calls.filter(([action]) => action === 'ended'), [['ended', 'TR:21', 180]]);
        }
    }
});

test('a successful Play now or Search lookup reports a natural ending during selection exactly once', async () => {
    for (const queued of [true, false]) {
        const s = catalogPlayer();
        await s.select('album:AL:1');
        editQueue(s, 'add', 'TR:33');
        editQueue(s, 'add', 'TR:44');
        const lookup = Promise.withResolvers();
        const { selection } = s.api.catalog;
        s.api.catalog.selection = () => lookup.promise;
        const choice = queued ? editQueue(s, 'play', 'TR:44') : s.select('catalog-track:TR:44');
        const end = s.command('next', { ...s.position(180), natural: true });
        lookup.resolve(await selection('TR:44'));
        await Promise.all([choice, end]);
        assert.deepEqual(s.calls, [['ended', 'TR:21', 180]]);
        assert.equal(s.getCurrentState().trackToken, 'TR:44');
        assert.deepEqual(Array.from(s.getCurrentState().queue, row => row.id), ['TR:33']);
    }
});

test('opening a station reports the real album ending after a delayed station or queue lookup', async () => {
    for (const mode of ['station pending', 'queue pending', 'queue failed', 'normal']) {
        const s = catalogPlayer();
        await s.select('album:AL:1');
        const lookup = Promise.withResolvers();
        const finish = () => s.command('next', { ...s.position(180), natural: true });
        if (mode === 'station pending') {
            s.api.createStation = () => lookup.promise;
            s.api.getStations = async () => null;
            const choice = s.select('song-radio:TR:66');
            const end = finish();
            lookup.resolve({ stationId: 'station-2' });
            await Promise.all([choice, end]);
        } else if (mode === 'normal') await s.select('station:station-2');
        else {
            editQueue(s, 'add', 'TR:33');
            s.api.catalog.selection = () => lookup.promise;
            const end = finish();
            if (mode === 'queue failed') {
                lookup.reject(new Error('Unavailable'));
                await end;
            }
            await s.select('station:station-2');
            lookup.resolve({ ids: ['TR:33'] });
            await end;
        }
        assert.deepEqual(s.calls, mode === 'normal' ? [['pause', 'TR:21', 0]] : [['ended', 'TR:21', 180]], mode);
        assert.equal(s.getCurrentState().stationId, 'station-2');
        assert.equal(s.getCurrentState().isPlaying, true);
    }
});

test('Search takes over a natural end during or after an unavailable queue lookup', async () => {
    for (const during of [true, false]) {
        const s = catalogPlayer();
        await s.select('album:AL:1');
        editQueue(s, 'add', 'TR:33');
        const lookup = Promise.withResolvers();
        const { selection } = s.api.catalog;
        s.api.catalog.selection = id => id === 'TR:33' ? lookup.promise : selection(id);
        const end = s.command('next', { ...s.position(180), natural: true });
        if (!during) {
            lookup.reject(new Error('Unavailable'));
            await end;
        }
        await s.select('catalog-track:TR:44');
        if (during) {
            lookup.resolve(await selection('TR:33'));
            await end;
        }
        assert.deepEqual(s.calls, [['ended', 'TR:21', 180]]);
        assert.equal(s.getCurrentState().trackToken, 'TR:44');
        assert.equal(s.getCurrentState().queue[0].id, 'TR:33');
    }
});

test('a failed Search stream at a natural end lets Play continue radio, an album or its interrupted queue', async () => {
    for (const source of ['station', 'album', 'queued', 'queue pending']) {
        const s = catalogPlayer();
        if (source === 'station') s.seed([track(0, 'A'), track(0, 'B')]);
        else await s.select('album:AL:1');
        if (source === 'queued' || source === 'queue pending') editQueue(s, 'add', 'TR:33');
        if (source === 'queued') await s.command('next', { ...s.position(170), natural: true });
        const lookup = Promise.withResolvers();
        const { selection, start } = s.api.catalog;
        const queueFirst = source === 'queue pending';
        s.api.catalog.selection = id => id === (queueFirst ? 'TR:33' : 'TR:44') ? lookup.promise : selection(id);
        s.api.catalog.start = async (item, index) => {
            if (item.ids[index] === 'TR:44') throw new Error('Unavailable audio');
            return start(item, index);
        };
        const choose = () => s.select('catalog-track:TR:44');
        const finish = () => s.command('next', { ...s.position(180), natural: true });
        const first = queueFirst ? finish() : choose();
        const second = queueFirst ? choose() : finish();
        if (queueFirst) await second;
        lookup.resolve(await selection(queueFirst ? 'TR:33' : 'TR:44'));
        await Promise.all([first, second]);
        assert.equal(s.getCurrentState().trackEnded, true, source);
        assert.equal(s.getCurrentState().isPlaying, false);
        await s.command('play');
        assert.equal(s.getCurrentState().trackToken, queueFirst ? 'TR:33' : source === 'station' ? 'B' : 'TR:22', source);
        assert.equal(s.getCurrentState().isPlaying, true);
        if (source !== 'station') assert.deepEqual(s.calls, source === 'queued'
            ? [['ended', 'TR:21', 170], ['ended', 'TR:33', 180]] : [['ended', 'TR:21', 180]]);
    }
});

test('a failed selection during a radio refill keeps the ending for Play', async () => {
    for (const queued of [false, true]) {
        const s = catalogPlayer();
        s.seed([track(0, 'old')]);
        const refill = Promise.withResolvers();
        s.api.getPlaylist = () => refill.promise;
        const end = s.command('next', { ...s.position(180), natural: true });
        const { start } = s.api.catalog;
        s.api.catalog.start = async () => { throw new Error('Unavailable audio'); };
        if (queued) {
            editQueue(s, 'add', 'TR:33');
            await editQueue(s, 'play', 'TR:33');
        } else await s.select('catalog-track:TR:44');
        refill.resolve({ tracks: [track(0, 'stale')] });
        await end;
        assert.equal(s.getCurrentState().trackEnded, true);
        assert.equal(s.getCurrentState().isPlaying, false);
        s.api.catalog.start = start;
        s.api.getPlaylist = async () => ({ tracks: [track(0, 'fresh')] });
        await s.command('play');
        assert.equal(s.getCurrentState().trackToken, queued ? 'TR:33' : 'fresh');
        assert.equal(s.getCurrentState().isPlaying, true);
    }
});

test('a second Search choice failing during the handoff cannot lose the radio or album end', async () => {
    for (const radio of [false, true]) for (const queued of [false, true]) for (const waiting of ['end', 'start']) {
        const s = catalogPlayer();
        if (radio) s.seed([track(0, 'first'), track(0, 'second')]);
        else await s.select('album:AL:1');
        const gate = Promise.withResolvers();
        const { start, event } = s.api.catalog;
        s.api.catalog.start = async (item, index) => {
            if (item.ids[index] === 'TR:44') throw new Error('Unavailable');
            if (waiting === 'start') await gate.promise;
            return start(item, index);
        };
        if (waiting === 'end') {
            s.api.playbackPaused = () => gate.promise;
            s.api.catalog.event = async (...args) => { await gate.promise; return event(...args); };
        }
        if (queued) editQueue(s, 'add', 'TR:33');
        const choice = !queued && s.select('catalog-track:TR:33');
        const end = s.command('next', { ...s.position(180), natural: true });
        await tick();
        assert.equal(s.getCurrentState().stationLoading, true);
        await s.select('catalog-track:TR:44');
        gate.resolve();
        await Promise.all([choice, end]);
        assert.equal(s.getCurrentState().isPlaying, false);
        assert.equal(s.getCurrentState().trackEnded, true);
        await s.command('play');
        assert.equal(s.getCurrentState().trackToken, queued ? 'TR:33' : radio ? 'second' : 'TR:22');
        assert.equal(s.getCurrentState().isPlaying, true);
        assert.equal(s.getCurrentState().trackEnded, false);
        if (!radio) assert.deepEqual(s.calls, [['ended', 'TR:21', 180]]);
    }
});

test('Pause and Play during a queue lookup at natural end must not resume the ended source', async () => {
    for (const radio of [true, false]) {
        for (const manual of [true, false]) {
            const s = catalogPlayer();
            if (radio) s.seed([track(0, 'radio')]);
            else await s.select('album:AL:1');
            editQueue(s, 'add', 'TR:33');
            const lookup = Promise.withResolvers();
            const { selection } = s.api.catalog;
            s.api.catalog.selection = () => lookup.promise;
            const choice = manual && editQueue(s, 'play', 'TR:33');
            const end = s.command('next', { ...s.position(180), natural: true });
            await s.command('pause', s.position(180));
            assert.equal(s.getCurrentState().trackEnded, true);
            s.api.catalog.selection = selection;
            await s.command('play');
            assert.equal(s.getCurrentState().trackToken, 'TR:33');
            lookup.resolve(await selection('TR:33'));
            await Promise.all([end, choice]);
            assert.equal(s.getCurrentState().trackToken, 'TR:33');
            assert.equal(s.getCurrentState().isPlaying, true);
            assert.equal(s.getCurrentState().queue.length, 0);
            if (!radio) assert.deepEqual(s.calls, [['ended', 'TR:21', 180]]);
        }
    }
});

test('a failed choice cannot strand an acknowledged manual album or queued skip', async () => {
    for (const transport of ['next', 'prev', 'queue']) {
        const s = catalogPlayer();
        await s.select('album:AL:1');
        if (transport === 'prev') await s.command('next', s.position(40));
        if (transport === 'queue') editQueue(s, 'add', 'TR:33');
        const response = Promise.withResolvers();
        const { selection, start, event } = s.api.catalog;
        s.api.catalog.selection = async id => {
            if (id === 'TR:66') throw new Error('Unavailable');
            return selection(id);
        };
        const op = transport === 'queue' ? 'start' : 'event';
        s.api.catalog[op] = async (...args) => {
            const song = await (op === 'start' ? start : event)(...args);
            await response.promise;
            if (!args[op === 'start' ? 2 : 4]()) throw new Error('Superseded');
            return song;
        };
        const skip = s.command(transport === 'prev' ? 'prev' : 'next', s.position(3));
        await tick();
        await s.select('catalog-track:TR:66');
        response.resolve();
        await skip;
        assert.equal(s.getCurrentState().trackToken, { next: 'TR:22', prev: 'TR:21', queue: 'TR:33' }[transport]);
        assert.equal(s.getCurrentState().isPlaying, true);
        assert.equal(s.getCurrentState().queue.length, 0);
    }
});

test('a failed Play now lookup does not swallow the current song ending during the request', async () => {
    const s = catalogPlayer();
    await s.select('catalog-track:TR:21');
    editQueue(s, 'add', 'TR:22');
    editQueue(s, 'add', 'TR:31');
    const select = s.api.catalog.selection;
    let rejectChoice;
    s.api.catalog.selection = id => id === 'TR:31' ? new Promise((_, reject) => { rejectChoice = reject; }) : select(id);
    const choice = editQueue(s, 'play', 'TR:31');
    const end = s.command('next', { ...s.position(180), natural: true });
    rejectChoice(new Error('Unavailable'));
    assert.equal(await choice, false);
    await end;
    assert.equal(s.getCurrentState().trackToken, 'TR:22');
    assert.deepEqual(Array.from(s.getCurrentState().queue, item => item.id), ['TR:31']);
    assert.deepEqual(s.calls, [['ended', 'TR:21', 180]]);
});

test('a failed manual search lookup leaves the pending natural queue advance intact', async () => {
    const s = catalogPlayer();
    await s.select('catalog-track:TR:21');
    editQueue(s, 'add', 'TR:22');
    const select = s.api.catalog.selection;
    let rejectChoice;
    s.api.catalog.selection = id => id === 'TR:31' ? new Promise((_, reject) => { rejectChoice = reject; }) : select(id);
    const choice = s.select('catalog-track:TR:31');
    await tick();
    const end = s.command('next', { ...s.position(180), natural: true });
    rejectChoice(new Error('Unavailable'));
    await Promise.all([choice, end]);
    assert.equal(s.getCurrentState().trackToken, 'TR:22');
    assert.equal(s.getCurrentState().queue.length, 0);
});

test('an acknowledged album transition survives a failed lookup and yields to a valid newer choice', async () => {
    for (const stage of ['album end', 'queued end', 'queued start']) {
        for (const outcome of ['choice fails first', 'choice fails last', 'new choice wins']) {
            const s = catalogPlayer();
            await s.select('album:AL:1');
            const queued = stage !== 'album end';
            if (queued) editQueue(s, 'add', 'TR:33');
            const response = Promise.withResolvers(), choice = Promise.withResolvers();
            const { event, start, selection } = s.api.catalog;
            s.api.catalog.selection = id => id === 'TR:66' ? choice.promise : selection(id);
            const calls = [];
            s.api.catalog.event = async (album, item, action, elapsed, current, next) => {
                calls.push(action);
                const track = await event(album, item, action, elapsed, current, next);
                if (stage !== 'queued start') await response.promise;
                if (!current()) throw new Error('Playback changed');
                return track;
            };
            s.api.catalog.start = async (item, index, current) => {
                calls.push(item.ids[index]);
                if (stage === 'queued start') await response.promise;
                if (!current()) throw new Error('Playback changed');
                return start(item, index);
            };
            const end = s.command('next', { ...s.position(180), natural: true });
            await tick();
            const manual = s.select('catalog-track:TR:66');
            if (outcome !== 'choice fails first') {
                response.resolve();
                await tick();
                assert.equal(s.getCurrentState().trackToken, 'TR:21', 'wait for the newer choice');
                if (stage === 'queued end') assert.deepEqual(calls, ['ended']);
            }
            const selected = outcome === 'new choice wins';
            if (selected) choice.resolve(await selection('TR:66'));
            else choice.reject(new Error('Unavailable'));
            await manual;
            response.resolve();
            await end;
            const expected = ['ended'];
            if (queued && (!selected || stage === 'queued start')) expected.push('TR:33');
            if (selected) expected.push('TR:66');
            assert.deepEqual(calls, expected, stage);
            assert.equal(s.getCurrentState().trackToken, selected ? 'TR:66' : queued ? 'TR:33' : 'TR:22');
            assert.equal(s.getCurrentState().isPlaying, true);
            assert.equal(s.getCurrentState().queue.length, queued && selected ? 1 : 0);
        }
    }
});

test('a failed playback request is not retried automatically after a concurrent failed lookup', async () => {
    const s = catalogPlayer();
    await s.select('album:AL:1');
    editQueue(s, 'add', 'TR:33');
    const response = Promise.withResolvers();
    const { selection, start } = s.api.catalog;
    let attempts = 0;
    s.api.catalog.selection = async id => {
        if (id === 'TR:66') throw new Error('Unavailable');
        return selection(id);
    };
    s.api.catalog.start = async () => { attempts++; return response.promise; };
    const end = s.command('next', { ...s.position(180), natural: true });
    await tick();
    await s.select('catalog-track:TR:66');
    response.reject(new Error('Failed to start'));
    await end;
    assert.equal(attempts, 1);
    assert.equal(s.getCurrentState().trackEnded, true);
    assert.equal(s.getCurrentState().queue[0].id, 'TR:33');
    s.api.catalog.start = start;
    await s.command('play');
    assert.equal(s.getCurrentState().trackToken, 'TR:33');
    assert.deepEqual(s.calls, [['ended', 'TR:21', 180]]);
});

test('pausing cancels a slow manual choice without losing the next album track', async () => {
    const s = catalogPlayer();
    await s.select('album:AL:1');
    const completion = Promise.withResolvers(), choice = Promise.withResolvers();
    const { event, selection } = s.api.catalog;
    s.api.catalog.event = async (...args) => { await completion.promise; return event(...args); };
    s.api.catalog.selection = () => choice.promise;
    const end = s.command('next', { ...s.position(180), natural: true });
    const manual = s.select('catalog-track:TR:66');
    completion.resolve();
    await tick();
    await s.command('pause');
    await tick();
    assert.equal(s.getCurrentState().trackToken, 'TR:22');
    assert.equal(s.getCurrentState().isPlaying, false);
    await s.command('play');
    choice.resolve(await selection('TR:66'));
    await Promise.all([end, manual]);
    assert.equal(s.getCurrentState().trackToken, 'TR:22');
    assert.equal(s.getCurrentState().isPlaying, true);
    assert.deepEqual(s.calls, [['ended', 'TR:21', 180]]);
});

test('a cancelled Play now lookup cannot block the next natural queue advance after resuming', async () => {
    const s = catalogPlayer();
    await s.select('album:AL:1');
    editQueue(s, 'add', 'TR:33');
    editQueue(s, 'add', 'TR:44');
    const choice = Promise.withResolvers();
    const { selection } = s.api.catalog;
    s.api.catalog.selection = id => id === 'TR:44' ? choice.promise : selection(id);
    const pending = editQueue(s, 'play', 'TR:44');
    await s.command('pause', s.position(10));
    await s.command('play');
    await s.command('next', { ...s.position(180), natural: true });
    assert.equal(s.getCurrentState().trackToken, 'TR:33');
    choice.resolve(await selection('TR:44'));
    await pending;
    assert.equal(s.getCurrentState().trackToken, 'TR:33');
    assert.equal(s.getCurrentState().queue[0].id, 'TR:44');
});

test('a superseded slow lookup cannot hold a prepared Shuffle song after the latest lookup fails', async () => {
    const s = await smartMix({ preload: true });
    const prepared = await s.prepare({ remaining: 200 });
    s.invoke('PLAYER:MIX_BUFFER', prepared.id, true);
    s.api.hasPremiumAccess = () => true;
    const first = Promise.withResolvers();
    s.api.catalog = { selection: async id => {
        if (id === 'TR:31') return first.promise;
        throw new Error('Unavailable');
    } };
    const stale = s.invoke('NAV:PLAY_URI', 'catalog-track:TR:31');
    const end = s.invoke('PLAYER:CMD', { action: 'next', value: { ...s.identity(), natural: true } });
    await tick();
    await s.invoke('NAV:PLAY_URI', 'catalog-track:TR:32');
    await tick();
    assert.equal(s.messages.at(-1).data.preparedId, prepared.id);
    first.resolve({ ids: ['TR:31'] });
    await Promise.all([stale, end]);
    assert.equal(s.reads.length, 2);
    assert.equal(s.started.length, 2);
});

test('a later failed choice cannot strand the queue after a natural Shuffle end', async () => {
    for (const outcome of ['choice first', 'queue first', 'played', 'pause', 'removed', 'retry failed', 'play now',
        'reorder', 'remove first']) {
        const s = catalogPlayer({ getLocalMix: () => ({ mode: 'custom', ids: ['station-1', 'station-2'] }) });
        s.api.getPlaylist = async id => ({ tracks: [track(0, id)] });
        await s.handlers.get('CONTENT:PLAY_SHUFFLE')();
        const before = s.position(240);
        editQueue(s, 'add', 'TR:34');
        const queued = Promise.withResolvers(), choice = Promise.withResolvers();
        let queueReads = 0;
        s.api.catalog.selection = async id => {
            if (id === 'TR:61') return choice.promise;
            if (id === 'TR:32') throw new Error('Unavailable');
            if (++queueReads === 1) return queued.promise;
            if (outcome === 'retry failed') throw new Error('Unavailable');
            return { ids: [id] };
        };
        const end = s.command('next', { ...before, natural: true });
        assert.equal(queueReads, 1);
        const newer = s.select('catalog-track:TR:61');
        if (outcome === 'pause') await s.pausePlayer();
        if (outcome === 'play now') {
            editQueue(s, 'add', 'TR:32');
            assert.equal(await editQueue(s, 'play', 'TR:32'), false);
        }
        if (outcome === 'removed') assert.equal(editQueue(s, 'remove', 'TR:34'), true);
        if (outcome === 'reorder' || outcome === 'remove first') {
            editQueue(s, 'add', 'TR:35');
            assert.equal(editQueue(s, outcome === 'reorder' ? 'down' : 'remove', 'TR:34'), true);
        }
        if (outcome !== 'choice first') {
            queued.resolve({ ids: ['TR:34'] });
            await tick();
            assert.equal(s.getCurrentState().trackToken, before.trackToken);
        }
        if (outcome === 'played' || outcome === 'pause') choice.resolve({ ids: ['TR:61'] });
        else choice.reject(new Error('Unavailable'));
        await newer;
        if (outcome === 'choice first') queued.resolve({ ids: ['TR:34'] });
        await end;
        const state = s.getCurrentState();
        if (outcome === 'played') {
            assert.equal(state.trackToken, 'TR:61');
            assert.equal(state.queue[0].id, 'TR:34');
            assert.equal(queueReads, 1);
        } else if (outcome === 'reorder' || outcome === 'remove first') {
            assert.equal(state.trackToken, 'TR:35', outcome);
            assert.equal(state.isPlaying, true);
            assert.deepEqual(Array.from(state.queue, song => song.id), outcome === 'reorder' ? ['TR:34'] : []);
            assert.equal(queueReads, 2);
        } else if (['pause', 'removed', 'retry failed', 'play now'].includes(outcome)) {
            assert.equal(state.isPlaying, false, outcome);
            assert.equal(state.trackEnded, true);
            assert.equal(queueReads, outcome === 'retry failed' ? 2 : 1);
            if (outcome === 'pause' || outcome === 'play now') {
                await s.command('play');
                assert.equal(s.getCurrentState().trackToken, 'TR:34');
            }
        } else {
            assert.equal(state.trackToken, 'TR:34', outcome);
            assert.equal(state.queue.length, 0);
            assert.equal(state.isPlaying, true);
        }
    }
});

test('a failed catalog lookup still permits a valid Shuffle buffer to finish loading and play', async () => {
    for (const ready of ['before', 'during', 'prepare during']) {
        const s = await smartMix({ preload: true });
        let prepared = ready === 'prepare during' ? null : await s.prepare({ remaining: 200 });
        if (ready === 'before') s.invoke('PLAYER:MIX_BUFFER', prepared.id, true);
        s.api.hasPremiumAccess = () => true;
        const choice = Promise.withResolvers();
        s.api.catalog = { selection: () => choice.promise };
        const selection = s.invoke('NAV:PLAY_URI', 'catalog-track:TR:31');
        prepared ??= await s.prepare({ remaining: 200 });
        if (ready !== 'before') s.invoke('PLAYER:MIX_BUFFER', prepared.id, true);
        choice.reject(new Error('Unavailable'));
        await selection;
        await s.invoke('PLAYER:CMD', { action: 'next', value: { ...s.identity(), natural: true } });
        assert.equal(s.messages.at(-1).data.preparedId, prepared.id);
        assert.equal(s.reads.length, 2);
    }
});

test('the queue accepts more than 100 distinct recordings and still validates moves and duplicates', async () => {
    const s = catalogPlayer();
    for (let i = 1; i <= 275; i++) assert.equal(editQueue(s, 'add', 'TR:' + i), true);
    assert.equal(editQueue(s, 'add', 'TR:101'), false);
    assert.equal(editQueue(s, 'add', 'AL:276'), false);
    const event = { sender: s.window.webContents };
    const move = s.handlers.get('CONTENT:QUEUE');
    assert.equal(move(event, 'move', { id: 'TR:275', index: 0, targetId: 'TR:2' }), false);
    assert.equal(move(event, 'move', { id: 'TR:275', index: 0, targetId: 'TR:1' }), true);
    await s.command('play');
    assert.equal(s.getCurrentState().trackToken, 'TR:275');
    assert.equal(s.getCurrentState().queue.length, 274);
    assert.equal(editQueue(s, 'remove', 'TR:101'), true);
    await s.handlers.get('AUTH:LOGOUT')();
    assert.equal(s.getCurrentState().queue.length, 0);
});

test('queued songs interrupt an album once, then continue at the next track before after-playback', async () => {
    for (const natural of [true, false]) {
        const s = catalogPlayer({ getAfterPlayback: () => 'return' });
        s.seed([track()]);
        await s.select('album:AL:1');
        const advance = () => s.command('next', { ...s.position(180), natural });
        editQueue(s, 'add', 'TR:31');
        editQueue(s, 'add', 'TR:32');
        await advance();
        assert.equal(s.getCurrentState().trackToken, 'TR:31');
        await s.command('pause', s.position(10));
        await s.command('play');
        await advance();
        assert.equal(s.getCurrentState().trackToken, 'TR:32');
        assert.equal(s.getCurrentState().onDemandSource, 'queue');
        assert.equal(s.getCurrentState().queue.length, 0);
        assert.equal(s.getCurrentState().catalogCanSkip, true);
        const stale = s.position(180);
        await advance();
        assert.equal(s.getCurrentState().trackToken, 'TR:22');
        assert.equal(s.getCurrentState().trackIndex, 1);
        assert.equal(s.getCurrentState().onDemandSource, 'album');
        assert.equal(s.getCurrentState().playlistLength, 2);
        assert.equal(s.getCurrentState().isPlaying, true);
        await s.command('next', { ...stale, natural: true });
        assert.equal(s.getCurrentState().trackToken, 'TR:22');
        await advance();
        assert.equal(s.getCurrentState().stationId, 'station-1');
    }
});

test('queue Play now returns to the album with Stop selected, subject to skip rights', async () => {
    const s = catalogPlayer();
    const start = s.api.catalog.start;
    s.api.catalog.start = async (selection, index) => {
        const song = await start(selection, index);
        if (song.catalogId === 'TR:32') song.interactions = [];
        return song;
    };
    await s.select('album:AL:1');
    editQueue(s, 'add', 'TR:32');
    assert.equal(await editQueue(s, 'play', 'TR:32'), true);
    assert.equal(s.getCurrentState().catalogCanSkip, false);
    assert.equal((await s.command('next', s.position(5))).success, false);
    await s.command('next', { ...s.position(180), natural: true });
    assert.equal(s.getCurrentState().trackToken, 'TR:22');
    assert.equal(s.getCurrentState().isPlaying, true);
    await s.command('next', { ...s.position(180), natural: true });
    assert.equal(s.getCurrentState().isPlaying, false);
});

test('an explicit song selection supersedes the interrupted album, and a final album track never wraps', async () => {
    for (const direct of [true, false]) {
        const s = catalogPlayer();
        await s.select('album:AL:1');
        if (!direct) await s.command('next', s.position(15));
        editQueue(s, 'add', 'TR:31');
        await s.command('next', { ...s.position(180), natural: true });
        if (direct) await s.select('catalog-track:TR:44');
        await s.command('next', { ...s.position(180), natural: true });
        assert.equal(s.getCurrentState().trackToken, direct ? 'TR:44' : 'TR:31');
        assert.equal(s.getCurrentState().isPlaying, false);
    }
});

test('an unavailable next album stream preserves the natural end for Play, queue and Replay', async () => {
    for (const retry of ['play', 'queue', 'replayCurrent', 'search']) {
        const s = catalogPlayer();
        await s.select('album:AL:1');
        const { event, start } = s.api.catalog;
        const response = Promise.withResolvers();
        s.api.catalog.event = async (...args) => {
            await event(...args);
            // The end was acknowledged but loading the next recording failed.
            return response.promise;
        };
        const end = () => s.command('next', { ...s.position(180), natural: true });
        const pending = end();
        if (retry === 'search') {
            s.api.catalog.start = async () => { throw new Error('Search stream unavailable'); };
            await s.select('catalog-track:TR:44');
            s.api.catalog.start = start;
        }
        response.reject(new Error('Next recording unavailable'));
        await pending;
        assert.equal(s.getCurrentState().isPlaying, false);
        assert.equal(s.getCurrentState().trackEnded, true);
        s.api.catalog.event = event;
        if (retry === 'queue') editQueue(s, 'add', 'TR:33');
        if (retry === 'replayCurrent') await s.command('replayCurrent', s.position(0));
        else await s.command('play');
        assert.equal(s.getCurrentState().trackToken, retry === 'replayCurrent' ? 'TR:21' : retry === 'queue' ? 'TR:33' : 'TR:22');
        assert.equal(s.getCurrentState().isPlaying, true);
        assert.deepEqual(s.calls, [['ended', 'TR:21', 180]]);
        if (retry === 'queue' || retry === 'replayCurrent') {
            await end();
            assert.equal(s.getCurrentState().trackToken, 'TR:22');
        }
        await end();
        assert.equal(s.getCurrentState().isPlaying, false);
    }
});

test('a failed album return can be retried without replaying the queue or reporting the same end twice', async () => {
    const s = catalogPlayer();
    await s.select('album:AL:1');
    editQueue(s, 'add', 'TR:31');
    await s.command('next', { ...s.position(180), natural: true });
    const start = s.api.catalog.start;
    s.api.catalog.start = async () => { throw new Error('Temporarily unavailable'); };
    await s.command('next', { ...s.position(180), natural: true });
    assert.equal(s.getCurrentState().isPlaying, false);
    s.api.catalog.start = start;
    await s.command('play');
    assert.equal(s.getCurrentState().trackToken, 'TR:22');
    assert.equal(s.getCurrentState().isPlaying, true);
    assert.deepEqual(s.calls, [['ended', 'TR:21', 180], ['ended', 'TR:31', 180]]);
});

test('the last queued song can skip back to the album with Stop selected', async () => {
    const s = catalogPlayer();
    await s.select('album:AL:1');
    editQueue(s, 'add', 'TR:31');
    await s.command('next', s.position(30));
    assert.equal(s.getCurrentState().catalogCanSkip, true);
    await s.command('next', s.position(15));
    assert.equal(s.getCurrentState().trackToken, 'TR:22');
    assert.equal(s.getCurrentState().catalogCanSkip, false);
    assert.equal(s.getCurrentState().onDemandSource, 'album');
});

test('a delayed album return respects pause, sign-out and a new selection', async () => {
    for (const action of ['pause', 'logout', 'select']) {
        const s = catalogPlayer();
        await s.select('album:AL:1');
        editQueue(s, 'add', 'TR:31');
        await s.command('next', s.position(20));
        const start = s.api.catalog.start;
        let release;
        s.api.catalog.start = (selection, index) => index === 1
            ? new Promise(resolve => { release = () => resolve(start(selection, index)); })
            : start(selection, index);
        const pending = s.command('next', { ...s.position(180), natural: true });
        await tick();
        if (action === 'pause') await s.pausePlayer();
        if (action === 'logout') await s.handlers.get('AUTH:LOGOUT')();
        if (action === 'select') await s.select('catalog-track:TR:45');
        release();
        await pending;
        const state = s.getCurrentState();
        assert.equal(state.trackToken, action === 'pause' ? 'TR:22' : action === 'logout' ? null : 'TR:45');
        assert.equal(state.isPlaying, action === 'select');
    }
});

test('Edit Mix receives the suspended round only when playback can return to it', async () => {
    const preset = { name: 'Morning', ids: ['station-1', 'station-2'], tuneMode: 'Discovery', smart: { preload: true } };
    const saved = { mode: 'custom', ids: preset.ids, activePreset: preset.name, presets: [preset],
        tuneMode: preset.tuneMode, smart: preset.smart };
    let after = 'return';
    const s = catalogPlayer({ getAfterPlayback: () => after, getLocalMix: () => saved, getRememberedShuffle: () => null });
    const read = () => s.handlers.get('MIX:GET')({ sender: s.window.webContents });
    await s.handlers.get('CONTENT:PLAY_SHUFFLE')();
    assert.equal(read().returnMix, undefined);
    await s.select('catalog-track:TR:31');
    assert.equal(s.getCurrentState().shuffleMix, null);
    assert.deepEqual(structuredClone(read().returnMix), preset);
    assert.equal(saved.returnMix, undefined, 'transient playback details never go into the saved settings');
    after = 'stop';
    assert.equal(read().returnMix, undefined);
    after = 'return';
    s.api.getStations = async () => [{ stationId: 'station-3' }];
    await s.loadStations();
    assert.equal(read().returnMix, undefined);
});

test('return to Shuffle continues the interrupted round and mode even after another mix is saved', async () => {
    let saved = { mode: 'custom', ids: ['station-1', 'station-2'], activePreset: 'Morning', tuneMode: 'Discovery' };
    const s = catalogPlayer({ getAfterPlayback: () => 'return', getLocalMix: () => saved });
    s.api.getPlaylist = async id => ({ tracks: [track(0, id)] });
    await s.handlers.get('CONTENT:PLAY_SHUFFLE')();
    const first = s.getCurrentState().stationId;
    const mix = s.getCurrentState().shuffleMix;
    editQueue(s, 'add', 'TR:31');
    await s.command('next', s.position(5));
    saved = { mode: 'custom', ids: [first], activePreset: 'Evening' };
    await s.command('next', { ...s.position(180), natural: true });
    assert.equal(s.getCurrentState().isShuffle, true);
    assert.notEqual(s.getCurrentState().stationId, first);
    assert.equal(s.getCurrentState().stationId, mix.stationOrder[1]);
    assert.deepEqual({ ...s.getCurrentState().shuffleMix }, { ...mix, stationOrder: mix.stationOrder.slice().reverse() });
    await s.handlers.get('CONTENT:PLAY_SHUFFLE')();
    assert.equal(s.getCurrentState().shuffleMix.name, 'Evening');
});

test('an unavailable interrupted mix cannot silently switch to another saved mix', async () => {
    let saved = { mode: 'custom', ids: ['station-1'] };
    const s = catalogPlayer({
        getRememberedShuffle: () => null, getAfterPlayback: () => 'return', getLocalMix: () => saved
    });
    await s.handlers.get('CONTENT:PLAY_SHUFFLE')();
    await s.select('catalog-track:TR:31');
    saved = { mode: 'custom', ids: ['station-2'] };
    s.api.getStations = async () => [{ stationId: 'station-2' }];
    await s.loadStations();
    assert.equal(s.getCurrentState().catalogCanSkip, false);
    await s.command('next', { ...s.position(180), natural: true });
    assert.equal(s.getCurrentState().isPlaying, false);
    assert.equal(s.getCurrentState().stationId, null);
});

test('Pandora Shuffle stays the return destination after switching the saved choice to local', async () => {
    let saved = { mode: 'pandora' };
    const s = catalogPlayer({ getAfterPlayback: () => 'return', getLocalMix: () => saved, rememberShuffle() {} });
    let loads = 0;
    s.api.getShuffleStation = async () => ({ stationId: 'shuffle-' + (++loads), isShuffle: true });
    await s.handlers.get('CONTENT:PLAY_SHUFFLE')();
    await s.select('catalog-track:TR:31');
    saved = { mode: 'custom', ids: ['station-1'], activePreset: 'After' };
    await s.command('next', { ...s.position(180), natural: true });
    assert.equal(s.getCurrentState().stationId, 'shuffle-2');
    assert.equal(s.getCurrentState().shuffleMix, null);
});

test('a delayed natural end survives a failed Search or Play now stream, but never skips its replacement', async () => {
    for (const via of ['search', 'queue']) for (const outcome of ['old', 'updated', 'success', 'stale', 'paused',
        'after failure', 'after success', 'two failures', 'stale before both']) {
        const s = catalogPlayer();
        await s.select('album:AL:1');
        const ending = { ...s.position(180), natural: true };
        const gate = Promise.withResolvers();
        const { start } = s.api.catalog;
        s.api.catalog.start = () => gate.promise;
        const id = outcome === 'after success' ? 'TR:21' : 'TR:33';
        if (via === 'queue') editQueue(s, 'add', id);
        const pending = via === 'queue' ? editQueue(s, 'play', id) : s.select('catalog-track:' + id);
        await tick();
        assert.equal(s.getCurrentState().stationLoading, true);
        const twice = outcome === 'two failures' || outcome === 'stale before both';
        const another = twice && s.select('catalog-track:TR:44');
        if (twice) await tick();
        if (outcome === 'updated') Object.assign(ending, s.position(180));
        if (outcome.startsWith('stale')) ending.playbackGeneration--;
        if (outcome === 'paused') await s.command('pause');
        const late = outcome.startsWith('after');
        const success = outcome.endsWith('success');
        if (!late) await s.command('next', ending);
        if (success) gate.resolve(await start({ ids: [id] }, 0));
        else gate.reject(new Error('Stream unavailable'));
        await Promise.all([pending, another]);
        if (success && late) await s.command('pause');
        await s.command('next', ending);
        s.api.catalog.start = start;
        if (via === 'queue') editQueue(s, 'clear');
        const ended = !success && !outcome.startsWith('stale');
        assert.equal(s.getCurrentState().trackEnded, ended, via + ' / ' + outcome);
        assert.equal(s.getCurrentState().isPlaying, success && !late);
        if (!success || late) await s.command('play');
        assert.equal(s.getCurrentState().trackToken, ended ? 'TR:22' : outcome === 'success' ? 'TR:33' : 'TR:21');
        assert.equal(s.getCurrentState().isPlaying, true);
        assert.equal(s.calls.filter(([event]) => event === 'ended').length, Number(ended));
    }
});

test('Play retries the queued song if Next fails after the old audio ends', async () => {
    for (const radio of [true, false]) {
        const s = catalogPlayer();
        if (radio) s.seed([track(), track(0, 'other')]);
        else await s.select('catalog-track:TR:21');
        editQueue(s, 'add', 'TR:22');
        const select = s.api.catalog.selection;
        let fail;
        s.api.catalog.selection = () => new Promise((_, reject) => { fail = reject; });
        const next = s.command('next', s.position(179));
        const end = s.command('next', { ...s.position(180), natural: true });
        fail(new Error('Temporary failure'));
        await Promise.all([next, end]);
        assert.equal(s.getCurrentState().isPlaying, false);
        assert.equal(s.getCurrentState().queue[0].id, 'TR:22');
        s.api.catalog.selection = select;
        await s.command('play');
        assert.equal(s.getCurrentState().trackToken, 'TR:22');
        assert.equal(s.getCurrentState().isPlaying, true);
        assert.equal(s.getCurrentState().queue.length, 0);
        if (!radio) assert.deepEqual(s.calls, [['ended', 'TR:21', 180]]);
    }
});

test('an end during Next uses the same lookup and reports completion instead of a pause', async () => {
    const s = catalogPlayer();
    await s.select('catalog-track:TR:21');
    editQueue(s, 'add', 'TR:22');
    editQueue(s, 'add', 'TR:23');
    const select = s.api.catalog.selection;
    let lookups = 0;
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    s.api.catalog.selection = async id => { lookups++; await gate; return select(id); };
    const next = s.command('next', s.position(179));
    const end = s.command('next', { ...s.position(180), natural: true });
    release();
    await Promise.all([next, end]);
    assert.equal(lookups, 1);
    assert.deepEqual(s.calls, [['ended', 'TR:21', 180]]);
    assert.equal(s.getCurrentState().trackToken, 'TR:22');
    assert.deepEqual(Array.from(s.getCurrentState().queue, item => item.id), ['TR:23']);
});

test('a successful current station dislike plays the queued recording first and can return to radio', async () => {
    const s = catalogPlayer({ getAfterPlayback: () => 'return' });
    s.seed([track(0, 'disliked')]);
    editQueue(s, 'add', 'TR:22');
    assert.equal((await s.thumbDown()).success, true);
    assert.equal(s.getCurrentState().trackToken, 'TR:22');
    assert.equal(s.getCurrentState().history[0].feedback, 'disliked');
    assert.equal(s.getCurrentState().queue.length, 0);
    await s.command('next', { ...s.position(180), natural: true });
    assert.equal(s.getCurrentState().stationId, 'station-1');
    assert.equal(s.getCurrentState().isPlaying, true);
});

test('a failed dislike keeps playing and an unavailable queued song survives the station skip', async () => {
    const s = catalogPlayer();
    s.seed([track(0, 'first'), track(0, 'second')]);
    editQueue(s, 'add', 'TR:22');
    let lookups = 0;
    s.api.catalog.selection = async () => { lookups++; throw new Error('Unavailable'); };
    s.api.addFeedback = async () => ({ success: false });
    assert.equal((await s.thumbDown()).success, false);
    assert.equal(lookups, 0);
    assert.equal(s.getCurrentState().trackToken, 'first');
    s.api.addFeedback = async () => ({ success: true });
    await s.thumbDown();
    assert.equal(lookups, 1);
    assert.equal(s.getCurrentState().trackToken, 'second');
    assert.equal(s.getCurrentState().queue[0].id, 'TR:22');
});

test('a failed stream start after a dislike leaves the song queued and moves off the disliked track', async () => {
    const s = catalogPlayer();
    s.seed([track(0, 'first'), track(0, 'second')]);
    editQueue(s, 'add', 'TR:22');
    s.api.catalog.start = async () => { throw new Error('Unavailable'); };
    await s.thumbDown();
    assert.equal(s.getCurrentState().trackToken, 'second');
    assert.equal(s.getCurrentState().isPlaying, true);
    assert.equal(s.getCurrentState().queue[0].id, 'TR:22');
});

test('a delayed dislike never takes the queue ahead of a newer selection or pause', async () => {
    for (const pause of [true, false]) {
        const s = catalogPlayer();
        s.seed([track()]);
        editQueue(s, 'add', 'TR:22');
        let done;
        s.api.addFeedback = () => new Promise(resolve => { done = resolve; });
        const dislike = s.thumbDown();
        let choice;
        let release;
        if (pause) await s.pausePlayer();
        else {
            const select = s.api.catalog.selection;
            s.api.catalog.selection = id => id === 'TR:31'
                ? new Promise(resolve => { release = () => resolve(select(id)); }) : select(id);
            choice = s.select('catalog-track:TR:31');
        }
        done({ success: true });
        await dislike;
        if (choice) { release(); await choice; }
        assert.equal(s.getCurrentState().trackToken, pause ? 'track-1' : 'TR:31');
        assert.equal(s.getCurrentState().isPlaying, !pause);
        assert.equal(s.getCurrentState().queue[0].id, 'TR:22');
    }
});

test('a five-song queue respects reordering, removal and return to the original station', async () => {
    const s = catalogPlayer({ getAfterPlayback: () => 'return' });
    s.seed([track()]);
    for (const id of ['TR:1', 'TR:2', 'TR:3', 'TR:4', 'TR:5', 'TR:6']) editQueue(s, 'add', id);
    editQueue(s, 'remove', 'TR:2');
    editQueue(s, 'down', 'TR:3');
    for (const id of ['TR:1', 'TR:4', 'TR:3', 'TR:5', 'TR:6']) {
        await s.command('next', { ...s.position(180), natural: true });
        assert.equal(s.getCurrentState().trackToken, id);
        assert.equal(s.getCurrentState().isPlaying, true);
    }
    assert.equal(s.getCurrentState().queue.length, 0);
    await s.command('next', { ...s.position(180), natural: true });
    assert.equal(s.getCurrentState().stationId, 'station-1');
    assert.equal(s.getCurrentState().onDemand, false);
    assert.equal(s.getCurrentState().isPlaying, true);
});

test('Play after Pause during the final queue return continues to the destination without repeating the song', async () => {
    for (const [mode, stage] of [['custom', 'event'], ['shuffle', 'event'], ['shuffle', 'getShuffleStation'],
        ['radio', 'event'], ['radio', 'createStation'], ['radio', 'getStations']]) {
        const s = catalogPlayer({
            getAfterPlayback: () => mode === 'radio' ? 'radio' : 'return',
            getLocalMix: () => ({ mode: mode === 'custom' ? mode : 'pandora',
                ids: ['station-1', 'station-2'], smart: { preload: true } }),
            getRememberedShuffle: () => null, rememberShuffle() {}
        });
        let created = 0;
        s.api.getShuffleStation = async () => ({ stationId: 'shuffle' });
        s.api.createStation = async () => { created++; return { stationId: 'radio' }; };
        s.api.getStations = async () => [{ stationId: 'radio' }];
        if (mode !== 'radio') await s.handlers.get('CONTENT:PLAY_SHUFFLE')();
        const nextStation = s.getCurrentState().shuffleMix?.stationOrder[1] ?? mode;
        editQueue(s, 'add', 'TR:33');
        await editQueue(s, 'play', 'TR:33');
        const gate = Promise.withResolvers();
        const target = stage === 'event' ? s.api.catalog : s.api;
        const read = target[stage];
        target[stage] = async (...args) => { await gate.promise; return read(...args); };
        const ending = s.command('next', { ...s.position(180), natural: true });
        await tick();
        await s.command('pause');
        gate.resolve();
        await ending;
        assert.equal(s.getCurrentState().isPlaying, false);
        assert.equal(s.getCurrentState().trackToken, 'TR:33');
        await s.command('play');
        assert.equal(s.getCurrentState().stationId, nextStation, mode + ' ' + stage);
        assert.equal(s.getCurrentState().isPlaying, true);
        assert.equal(created, Number(mode === 'radio'));
        assert.deepEqual(s.calls.filter(([event]) => event === 'ended'), [['ended', 'TR:33', 180]]);
    }
});

test('Play retries a failed station return without restarting the final queued recording', async () => {
    for (const lookup of ['shuffle', 'radio', 'collection']) {
        for (const failure of ['empty', 'rejected']) {
            if (lookup === 'collection' && failure === 'empty') continue;
            const s = catalogPlayer({
                getAfterPlayback: () => lookup === 'shuffle' ? 'return' : 'radio',
                getLocalMix: () => ({ mode: 'pandora' }),
                getRememberedShuffle: () => null, rememberShuffle() {}
            });
            let created = 0;
            s.api.getShuffleStation = async () => ({ stationId: 'shuffle' });
            if (lookup === 'shuffle') await s.handlers.get('CONTENT:PLAY_SHUFFLE')();
            s.api.createStation = async () => { created++; return { stationId: 'radio' }; };
            s.api.getStations = async () => [{ stationId: 'radio' }];
            editQueue(s, 'add', 'TR:33');
            await editQueue(s, 'play', 'TR:33');
            const method = { shuffle: 'getShuffleStation', radio: 'createStation', collection: 'getStations' }[lookup];
            const read = s.api[method];
            s.api[method] = async () => {
                if (failure === 'rejected') throw new Error('Offline');
                return null;
            };
            await s.command('next', { ...s.position(180), natural: true });
            assert.equal(s.getCurrentState().isPlaying, false);
            assert.equal(s.getCurrentState().trackEnded, true);
            await s.command('play');
            assert.equal(s.getCurrentState().isPlaying, false, 'a second failure still waits for Play');
            s.api[method] = read;
            await s.command('play');
            assert.equal(s.getCurrentState().stationId, lookup === 'shuffle' ? 'shuffle' : 'radio');
            assert.equal(s.getCurrentState().isPlaying, true);
            assert.equal(created, lookup === 'shuffle' ? 0 : 1);
            assert.deepEqual(s.calls.filter(([action]) => action === 'ended'), [['ended', 'TR:33', 180]]);
        }
    }
});

test('a failed Search stream during a station return does not make Play repeat the finished song', async () => {
    for (const stage of ['ending', 'shuffle', 'radio']) {
        const s = catalogPlayer({
            getAfterPlayback: () => stage === 'radio' ? 'radio' : 'return',
            getLocalMix: () => ({ mode: 'pandora' }),
            getRememberedShuffle: () => null, rememberShuffle() {}
        });
        s.api.getShuffleStation = async () => ({ stationId: 'shuffle' });
        s.api.createStation = async () => ({ stationId: 'radio' });
        s.api.getStations = async () => [{ stationId: 'radio' }];
        if (stage !== 'radio') await s.handlers.get('CONTENT:PLAY_SHUFFLE')();
        await s.select('catalog-track:TR:33');
        const gate = Promise.withResolvers();
        const target = stage === 'ending' ? s.api.catalog : s.api;
        const method = { ending: 'event', shuffle: 'getShuffleStation', radio: 'createStation' }[stage];
        const read = target[method];
        target[method] = async (...args) => { await gate.promise; return read(...args); };
        const ending = s.command('next', { ...s.position(180), natural: true });
        await tick();
        const { start } = s.api.catalog;
        s.api.catalog.start = async () => { throw new Error('Stream unavailable'); };
        await s.select('catalog-track:TR:44');
        gate.resolve();
        await ending;
        assert.equal(s.getCurrentState().isPlaying, false);
        s.api.catalog.start = start;
        await s.command('play');
        assert.equal(s.getCurrentState().stationId, stage === 'radio' ? 'radio' : 'shuffle');
        assert.equal(s.getCurrentState().isPlaying, true);
        assert.deepEqual(s.calls.filter(([action]) => action === 'ended'), [['ended', 'TR:33', 180]]);
    }
});

test('retrying an interrupted song-radio return shares the pending station creation', async () => {
    for (const outcome of ['play', 'next', 'failure', 'pause', 'queue', 'replacement']) {
        const s = catalogPlayer({ getAfterPlayback: () => 'radio', getRememberedShuffle: () => null });
        const gate = Promise.withResolvers();
        let requests = 0;
        s.api.createStation = async () => ++requests === 1 ? gate.promise : { stationId: 'retry' };
        s.api.getStations = async () => [{ stationId: 'radio' }, { stationId: 'retry' }];
        await s.select('catalog-track:TR:33');
        const end = s.command('next', { ...s.position(180), natural: true });
        await tick();
        const { start } = s.api.catalog;
        s.api.catalog.start = async () => { throw new Error('Stream unavailable'); };
        await s.select('album:AL:1');
        s.api.catalog.start = start;
        const retry = s.command(outcome === 'next' ? 'next' : 'play', s.position());
        await tick();
        assert.equal(requests, 1);
        if (outcome === 'pause') await s.command('pause');
        if (outcome === 'queue') editQueue(s, 'add', 'TR:44');
        if (outcome === 'replacement') await s.select('catalog-track:TR:55');
        if (outcome === 'failure') gate.reject(new Error('Offline'));
        else gate.resolve({ stationId: 'radio' });
        await Promise.all([end, retry]);
        if (outcome === 'failure' || outcome === 'pause') {
            assert.equal(s.getCurrentState().isPlaying, false);
            await s.command('play');
        }
        const state = s.getCurrentState();
        if (outcome === 'queue') assert.equal(state.trackToken, 'TR:44');
        else if (outcome === 'replacement') assert.equal(state.trackToken, 'TR:55');
        else assert.equal(state.stationId, outcome === 'failure' ? 'retry' : 'radio');
        assert.equal(state.isPlaying, true);
        assert.equal(requests, outcome === 'failure' ? 2 : 1);
        assert.deepEqual(s.calls.filter(([action]) => action === 'ended'), [['ended', 'TR:33', 180]]);
    }
});

test('a confirmed removal cancels an automatic song-radio return even across Pause and Play', async () => {
    for (const stage of ['creation', 'collection', 'paused']) {
        const s = catalogPlayer({ getAfterPlayback: () => 'radio', getRememberedShuffle: () => null });
        const gate = Promise.withResolvers();
        let created = 0;
        s.api.createStation = async () => {
            created++;
            if (stage === 'creation') await gate.promise;
            return { stationId: 'station-2' };
        };
        s.api.getStations = async () => { await gate.promise; return []; };
        s.api.removeStation = async () => true;
        await s.select('catalog-track:TR:21');
        const pending = s.command('next', { ...s.position(180), natural: true });
        await tick();
        if (stage === 'paused') await s.command('pause');
        const remove = s.handlers.get('CONTENT:REMOVE_STATION')({ sender: s.window.webContents }, 'station-2');
        await tick();
        gate.resolve();
        assert.equal(await remove, true);
        await pending;
        if (stage === 'paused') await s.command('play');
        assert.equal(created, 1);
        assert.equal(s.getCurrentState().stationId, null);
        assert.equal(s.getCurrentState().isPlaying, false);
        assert.equal(s.started.length, 0);
    }
});

test('a song added while the final end report is pending plays before an automatic return or stop', async () => {
    for (const destination of ['stop', 'return', 'radio', 'album']) {
        const s = catalogPlayer({
            getAfterPlayback: () => destination === 'album' ? 'stop' : destination,
            getLocalMix: () => ({ mode: 'custom', ids: ['station-1', 'station-2'], smart: { preload: true } }),
            getRememberedShuffle: () => null
        });
        const end = () => s.command('next', { ...s.position(180), natural: true });
        const radio = [];
        s.api.createStation = async id => { radio.push(id); return { stationId: 'radio' }; };
        s.api.getStations = async () => [{ stationId: 'radio' }];
        if (destination === 'return') await s.handlers.get('CONTENT:PLAY_SHUFFLE')();
        const station = s.getCurrentState().stationId;
        if (destination === 'album') {
            await s.select('album:AL:1');
            editQueue(s, 'add', 'TR:31');
            await end();
        } else await s.select('catalog-track:TR:31');
        const gate = Promise.withResolvers();
        const { event } = s.api.catalog;
        s.api.catalog.event = async (...args) => { await gate.promise; return event(...args); };
        const pending = end();
        await tick();
        assert.equal(editQueue(s, 'add', 'TR:32'), true);
        gate.resolve();
        await pending;
        assert.equal(s.getCurrentState().trackToken, 'TR:32', destination);
        assert.equal(s.getCurrentState().isPlaying, true);
        assert.equal(s.getCurrentState().queue.length, 0);
        assert.deepEqual(radio, []);
        await end();
        assert.deepEqual(s.calls.filter(([action, token]) => action === 'ended' && token === 'TR:31'), [['ended', 'TR:31', 180]]);
        if (destination === 'stop') assert.equal(s.getCurrentState().isPlaying, false);
        if (destination === 'album') assert.equal(s.getCurrentState().trackToken, 'TR:22');
        if (destination === 'radio') assert.deepEqual(radio, ['TR:32']);
        if (destination === 'return') {
            assert.notEqual(s.getCurrentState().stationId, station);
            assert.equal(s.getCurrentState().shuffleMix.canPreload, true);
        }
    }
});

test('Up next still wins during automatic Shuffle and song radio lookups after a natural end', async () => {
    const expected = {
        reorder: 'TR:44', unavailable: 'TR:33', rejected: 'TR:33', pause: 'TR:21', remove: 'station-song',
        replace: 'TR:77', retry: 'TR:33', failedChoice: 'TR:33', failedChoiceEmpty: 'station-song'
    };
    for (const lookup of ['shuffle', 'radio', 'collection']) {
        for (const action of Object.keys(expected)) {
            const scenario = `${lookup} / ${action}`;
            const s = catalogPlayer({
                getAfterPlayback: () => lookup === 'shuffle' ? 'return' : 'radio',
                getLocalMix: () => ({ mode: 'pandora' }),
                getRememberedShuffle: () => null, rememberShuffle() {}
            });
            const end = () => s.command('next', { ...s.position(180), natural: true });
            s.api.getShuffleStation = async () => ({ stationId: 'shuffle' });
            if (lookup === 'shuffle') await s.handlers.get('CONTENT:PLAY_SHUFFLE')();
            await s.select('catalog-track:TR:21');
            const gate = Promise.withResolvers();
            let waiting = false;
            const lookupStation = () => { waiting = true; return gate.promise; };
            const station = { stationId: lookup === 'shuffle' ? 'shuffle' : 'radio' };
            s.api.getShuffleStation = lookupStation;
            s.api.createStation = async () => lookup === 'radio' ? lookupStation() : station;
            s.api.getStations = async () => lookup === 'collection' ? lookupStation() : [station];
            s.api.getPlaylist = async () => ({ tracks: [track(0, 'station-song')] });
            if (action === 'retry') await failQueueAtEnd(s, 'selection');
            const pending = action === 'retry' ? s.command('play') : end();
            await tick();
            assert.equal(waiting, true, scenario);
            if (action !== 'failedChoiceEmpty') assert.equal(editQueue(s, 'add', 'TR:33'), true);
            if (action === 'reorder') {
                editQueue(s, 'add', 'TR:44');
                editQueue(s, 'up', 'TR:44');
            }
            if (action === 'pause') await s.command('pause');
            if (action === 'remove') editQueue(s, 'remove', 'TR:33');
            const choice = Promise.withResolvers();
            let requested;
            if (['replace', 'failedChoice', 'failedChoiceEmpty'].includes(action)) {
                const { selection } = s.api.catalog;
                s.api.catalog.selection = id => id === 'TR:77' ? choice.promise : selection(id);
                requested = s.select('catalog-track:TR:77');
            }
            if (action === 'rejected') gate.reject(new Error('Station lookup failed'));
            else gate.resolve(action === 'unavailable' ? null : lookup === 'collection' ? [station] : station);
            if (requested) {
                await tick();
                assert.equal(s.getCurrentState().trackToken, 'TR:21', 'allow the newer choice to finish');
                if (action === 'replace') choice.resolve({ ids: ['TR:77'] });
                else choice.reject(new Error('Selection unavailable'));
                await requested;
            }
            await pending;
            const state = s.getCurrentState();
            assert.equal(state.trackToken, expected[action], scenario);
            assert.equal(state.isPlaying, action !== 'pause', scenario);
            assert.equal(state.stationLoading, false, scenario);
            const remaining = ['reorder', 'pause', 'replace'].includes(action) ? ['TR:33'] : [];
            assert.deepEqual(Array.from(state.queue, item => item.id), remaining, scenario);
            if (lookup === 'shuffle') assert.equal(s.messages.findLast(m => m.name === 'UI:LOADING').data.isLoading, false, scenario);
            if (action === 'reorder') {
                await end();
                assert.equal(s.getCurrentState().trackToken, 'TR:33', scenario);
                await end();
                assert.equal(s.getCurrentState().trackToken, 'station-song', scenario);
            }
            assert.deepEqual(s.calls.filter(([event, token]) => event === 'ended' && token === 'TR:21'), [['ended', 'TR:21', 180]]);
        }
    }
});

test('adding another song while the next one loads preserves both the transition and the new entry', async () => {
    const s = catalogPlayer();
    await s.select('catalog-track:TR:21');
    editQueue(s, 'add', 'TR:22');
    const select = s.api.catalog.selection;
    let release;
    s.api.catalog.selection = id => new Promise(resolve => { release = () => resolve(select(id)); });
    const next = s.command('next', { ...s.position(180), natural: true });
    await tick();
    const added = editQueue(s, 'add', 'TR:23');
    release();
    await next;
    assert.equal(added, true);
    assert.equal(s.getCurrentState().trackToken, 'TR:22');
    assert.deepEqual(Array.from(s.getCurrentState().queue, item => item.id), ['TR:23']);
});

test('queue drag commits one validated move and rejects a stale or invalid destination', () => {
    const s = catalogPlayer();
    const ids = () => Array.from(s.getCurrentState().queue, song => song.id);
    const move = (id, index, targetId) => s.handlers.get('CONTENT:QUEUE')(
        { sender: s.window.webContents }, 'move', { id, index, targetId });
    for (const id of ['TR:1', 'TR:2', 'TR:3', 'TR:4']) editQueue(s, 'add', id);
    assert.equal(move('TR:1', 3, 'TR:4'), true);
    assert.deepEqual(ids(), ['TR:2', 'TR:3', 'TR:4', 'TR:1']);
    assert.equal(move('TR:2', 3, 'TR:4'), false);
    assert.equal(move('TR:2', -1, 'TR:1'), false);
    assert.equal(move('TR:2', 5, 'TR:1'), false);
    assert.equal(move('TR:4', 0, 'TR:2'), true);
    assert.deepEqual(ids(), ['TR:4', 'TR:2', 'TR:3', 'TR:1']);
    assert.deepEqual(s.calls, []);
});

test('the final queued song can skip to a station or song radio and respects live preference changes', async () => {
    for (const mode of ['return', 'radio']) {
        let choice = 'stop';
        const s = catalogPlayer({ getRememberedShuffle: () => null, getAfterPlayback: () => choice, setAfterPlayback(value) { choice = value; return true; } });
        const tray = [];
        s.seedTray({ update: state => tray.push(state) });
        s.seed([track()]);
        s.api.createStation = async id => { assert.equal(id, 'TR:42'); return { stationId: 'radio' }; };
        s.api.getStations = async () => [{ stationId: 'radio' }];
        editQueue(s, 'add', 'TR:42');
        await s.command('next', s.position(15));
        assert.equal(s.getCurrentState().catalogCanSkip, false);
        assert.equal((await s.command('next', s.position(17))).success, false);
        for (const value of [mode, 'stop', mode]) {
            s.handlers.get('SETTINGS:AFTER_PLAYBACK')({ sender: s.window.webContents }, value);
            assert.equal(s.messages.at(-1).data.catalogCanSkip, value !== 'stop');
            assert.equal(tray.at(-1).catalogCanSkip, value !== 'stop');
            assert.equal(tray.at(-1).trackToken, 'TR:42');
        }
        assert.equal((await s.command('next', s.position(20))).success, true);
        assert.equal(s.getCurrentState().stationId, mode === 'return' ? 'station-1' : 'radio');
        assert.equal(s.getCurrentState().isPlaying, true);
        assert.deepEqual(s.calls.filter(([event]) => event === 'next' || event === 'ended'), [['next', 'TR:42', 20]]);
    }
});

test('removing the return station updates Next in the tray and player while the last song keeps playing', async () => {
    const s = catalogPlayer({ getAfterPlayback: () => 'return' });
    const tray = [];
    s.seedTray({ update: state => tray.push(state) });
    s.seed([track()]);
    await s.select('catalog-track:TR:21');
    assert.equal(tray.at(-1).catalogCanSkip, true);
    const state = () => s.messages.findLast(message => message.name === 'UI:PLAYER_STATE').data;
    assert.equal(state().catalogCanSkip, true);
    s.api.removeStation = async () => true;
    s.api.getStations = async () => null;
    await s.handlers.get('CONTENT:REMOVE_STATION')({ sender: s.window.webContents }, 'station-1');
    assert.equal(state().catalogCanSkip, false);
    assert.equal(tray.at(-1).catalogCanSkip, false);
    assert.equal(tray.at(-1).trackToken, 'TR:21');
    assert.equal(tray.at(-1).isPlaying, true);
    assert.equal(Object.hasOwn(state(), 'audioURL'), false);
});

test('the final song requires both an available destination and permission to skip', async () => {
    const s = catalogPlayer({ getAfterPlayback: () => 'return' });
    await s.select('catalog-track:TR:21');
    assert.equal(s.getCurrentState().catalogCanSkip, false);
    assert.equal((await s.command('next', s.position(5))).success, false);
    const blocked = catalogPlayer({ getAfterPlayback: () => 'radio' });
    blocked.api.catalog.start = async () => ({ ...track(), catalogId: 'TR:21', interactions: [] });
    await blocked.select('catalog-track:TR:21');
    assert.equal(blocked.getCurrentState().catalogCanSkip, false);
    assert.equal((await blocked.command('next', blocked.position(4))).success, false);
    assert.deepEqual(blocked.calls, []);
});

async function smartMix(smart = { avoidRecent: true, preferUnrated: true, preload: true }, options = {}, timers) {
    const { getStationModes, ...extra } = options;
    const saved = { mode: 'custom', ids: ['station-1', 'station-2'], smart, ...extra };
    const s = setup({ getLocalMix: () => saved }, timers);
    if (getStationModes) s.api.getStationModes = getStationModes;
    const reads = [];
    const event = { sender: s.window.webContents };
    const invoke = (name, ...args) => s.handlers.get(name)(event, ...args);
    const identity = () => {
        const { trackToken, playbackGeneration } = s.getCurrentState();
        return { trackToken, playbackGeneration };
    };
    const read = async (id, start, _, options) => {
        reads.push({ id, start, options });
        return { tracks: [{ ...track(0, 'live-' + reads.length), pandoraId: 'TR:42' }] };
    };
    s.api.getPlaylist = read;
    await s.handlers.get('CONTENT:PLAY_SHUFFLE')();
    return { ...s, reads, invoke, event, identity, saved,
        prepare: overrides => invoke('PLAYER:PREPARE_MIX', { ...identity(), remaining: 17, ...overrides }) };
}

test('a paused Shuffle handoff reports the new song only on the first approved Play', async () => {
    for (const preload of [true, false]) {
        const s = await smartMix({ preload });
        if (preload) {
            const slot = await s.prepare();
            s.invoke('PLAYER:MIX_BUFFER', slot.id, true);
        }
        const gate = Promise.withResolvers();
        s.api.playbackPaused = () => gate.promise;
        const ending = s.invoke('PLAYER:CMD', { action: 'next', value: { ...s.identity(), natural: true } });
        await tick();
        await s.pausePlayer();
        gate.resolve(true);
        await ending;
        const next = s.getCurrentState();
        assert.equal(next.isPlaying, false);
        assert.equal(next.trackToken, 'live-2');
        assert.equal(s.started.length, 1);
        const resume = s.api.playbackResumed;
        s.api.playbackResumed = async () => ({ success: false, error: 'Offline' });
        await s.resumePlayer();
        assert.equal(s.started.length, 1);
        s.api.playbackResumed = resume;
        await Promise.all([s.resumePlayer(), s.resumePlayer()]);
        assert.deepEqual(s.started.slice(1), [[next.stationId, next.trackToken]]);
        await s.pausePlayer();
        await s.resumePlayer();
        assert.equal(s.started.length, 2);
    }
});

test('all custom modes notify once per affected station in each session, including a preloaded switch', async () => {
    const getStationModes = async () => ({ ...modes(), modes: [{ id: 0, name: 'My Station', available: true }] });
    for (const tuneMode of ['Discovery', 'Deep Cuts', 'Newly Released', 'Crowd Faves', 'Artist Only', 'Energy Boost', 'Relax']) {
        const s = await smartMix({ preload: true }, { tuneMode, getStationModes });
        const message = tuneMode + ' is unavailable on this station. Playing My Station instead.';
        const heard = () => s.invoke('PLAYER:HEARD', s.identity());
        const first = s.identity();
        assert.equal(s.invoke('PLAYER:HEARD', { ...first, trackToken: 'stale' }), undefined);
        assert.equal(heard(), message);
        assert.equal(heard(), undefined);
        const prepared = await s.prepare();
        assert.ok(prepared);
        s.invoke('PLAYER:MIX_BUFFER', prepared.id, true);
        assert.equal(heard(), undefined, 'preparing another station cannot notify');
        await s.skipTrack();
        assert.equal(s.getCurrentState().trackToken, prepared.trackToken);
        assert.equal(s.invoke('PLAYER:HEARD', first), undefined);
        assert.equal(heard(), message, 'each station has its own notice');
        for (let i = 0; i < 4; i++) {
            await s.skipTrack();
            assert.equal(heard(), undefined);
        }
        await s.invoke('CONTENT:PLAY_SHUFFLE');
        assert.equal(heard(), message, 'starting Shuffle again starts a new session');
        await s.playStation('station-1');
        assert.equal(heard(), undefined, 'opening a station directly is not a fallback');
    }
    const ordinary = await smartMix();
    assert.equal(ordinary.invoke('PLAYER:HEARD', ordinary.identity()), undefined, 'My Station was selected explicitly');
});

test('neither mini layout displays or consumes a Shuffle fallback notice', async () => {
    for (const legacy of [false, true]) {
        const s = setup({ getLegacyMiniplayer: () => legacy,
            getLocalMix: () => ({ mode: 'custom', ids: ['station-1'], tuneMode: 'Discovery' }) });
        const { toggle } = miniWindow(s);
        const heard = () => s.handlers.get('PLAYER:HEARD')({ sender: s.window.webContents }, s.getCurrentState());
        const trackName = 'Example Radio';
        s.seed([track()], { name: trackName });
        await toggle();
        await s.handlers.get('CONTENT:PLAY_SHUFFLE')();
        assert.equal(heard(), undefined);
        await toggle();
        await s.skipTrack();
        assert.equal(heard(), 'Discovery is unavailable on Example Radio. Playing My Station instead.');
    }
});

test('smart shuffle peeks once without advancing the bag, changing playback or sending thumbs', async () => {
    const s = await smartMix();
    const first = s.getCurrentState();
    const requests = [];
    s.invoke('PLAYER:HEARD', s.identity());
    s.api.getPlaylist = async (station, start, _, options) => {
        requests.push({ station, start, options });
        return { tracks: [
            { ...track(0, 'new-token'), musicId: 'S42' }, track(1, 'rated'), track(-1, 'down'),
            { ...track(0, 'unrated'), albumArt: [{ url: 'https://fixture.invalid/new.png' }] }
        ] };
    };
    for (const remaining of [-1, 0, NaN, Infinity, '21']) assert.equal(await s.prepare({ remaining }), null);
    assert.equal(await s.prepare({ trackToken: 'old' }), null);
    assert.equal(await s.prepare({ playbackGeneration: -1 }), null);
    assert.equal(await s.handlers.get('PLAYER:PREPARE_MIX')({ sender: {} }, { ...s.identity(), remaining: 15 }), null);
    assert.equal(requests.length, 0);
    const [ready, again] = await Promise.all([s.prepare(), s.prepare()]);
    assert.equal(again, null);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].start, false);
    assert.equal(requests[0].options.background, true);
    assert.notEqual(ready.stationId, first.stationId);
    assert.equal(ready.stationId, first.shuffleMix.stationOrder[1]);
    assert.deepEqual(s.getCurrentState().shuffleMix.stationOrder, first.shuffleMix.stationOrder);
    assert.equal(ready.trackToken, 'unrated');
    assert.deepEqual(Array.from(ready.artwork), ['https://fixture.invalid/new.png']);
    assert.equal(s.getCurrentState().trackToken, first.trackToken);
    assert.equal(s.getCurrentState().history.length, first.history.length);
    assert.equal(s.started.length, 1);
    assert.equal(s.calls.some(([op]) => op !== 'getModes'), false);
    s.invoke('PLAYER:MIX_BUFFER', ready.id, true);
    await s.skipTrack();
    assert.equal(requests.length, 1);
    assert.equal(s.getCurrentState().stationId, ready.stationId);
    assert.equal(s.getCurrentState().trackToken, ready.trackToken);
    assert.deepEqual(Array.from(s.getCurrentState().history, song => song.trackToken), [first.trackToken, ready.trackToken]);
    assert.equal(s.started.length, 2);
    assert.equal(s.messages.at(-1).data.preparedId, ready.id);
});

test('preloading is opt-in, ignores a single station and never outranks a manual queue', async () => {
    for (const s of [await smartMix({}), await smartMix({ preload: true }, { ids: ['station-1'] })]) {
        assert.equal(await s.prepare(), null);
        assert.equal(s.reads.length, 1);
    }
    const s = await smartMix();
    s.api.hasPremiumAccess = () => true;
    const prepared = await s.prepare();
    assert.ok(prepared);
    assert.equal(s.invoke('CONTENT:QUEUE', 'add', { id: 'TR:900', title: 'Manual selection' }), true);
    assert.equal(s.reads[1].options.signal.aborted, true);
    assert.equal(await s.prepare(), null);
    assert.equal(s.getCurrentState().queue[0].title, 'Manual selection');
    assert.equal(s.started.length, 1);
});

test('a failed background read is quiet and falls back once, including stream conflicts', async () => {
    for (const response of [{ tracks: [] }, { error: 'offline' }, { streamConflict: true }, new Error('timeout')]) {
        const s = await smartMix();
        const read = s.api.getPlaylist;
        s.api.getPlaylist = async (id, start, ...rest) => {
            if (start) return read(id, start, ...rest);
            if (response instanceof Error) throw response;
            return response;
        };
        s.messages.length = 0;
        assert.equal(await s.prepare(), null);
        assert.equal(s.getCurrentState().isPlaying, true);
        assert.equal(s.messages.length, 0);
        assert.equal(s.prompts.length, 0);
        await s.skipTrack();
        assert.equal(s.started.length, 2);
        assert.equal(s.started[1][1], 'live-2');
        assert.equal(s.prompts.length, 0);
        const reason = s.messages.at(-1).data.preloadReason;
        if (response.streamConflict) assert.match(reason, /another stream/);
        else if (response.tracks) assert.match(reason, /empty playlist/);
        else assert.match(reason, /request failed/);
    }
});

test('late mix responses cannot play after a skip, pause, new mix, station change or logout', async () => {
    for (const action of ['next', 'pause', 'mix', 'station', 'logout']) {
        const s = await smartMix();
        let finish, signal;
        const read = s.api.getPlaylist;
        s.api.getPlaylist = (id, start, at, options) => {
            if (start) return read(id, start, at, options);
            signal = options.signal;
            return new Promise(resolve => { finish = resolve; });
        };
        const pending = s.prepare();
        await tick();
        if (action === 'next') await s.skipTrack();
        if (action === 'pause') await s.pausePlayer();
        if (action === 'mix') await s.handlers.get('CONTENT:PLAY_SHUFFLE')();
        if (action === 'station') await s.playStation('station-1');
        if (action === 'logout') await s.invoke('AUTH:LOGOUT');
        assert.equal(signal.aborted, true, action);
        finish({ tracks: [track(0, 'late')] });
        assert.equal(await pending, null);
        assert.equal(s.started.some(([, id]) => id === 'late'), false);
        assert.equal(s.prompts.length, 0);
    }
});

test('stale preloads expire and a new login or a mode change forces a fresh playlist', async () => {
    for (const reason of ['time', 'mode', 'login']) {
        const timers = new Set();
        const s = await smartMix({ preload: true }, {}, {
            setTimeout(fn) { timers.add(fn); return fn; }, clearTimeout(fn) { timers.delete(fn); }
        });
        const ready = await s.prepare();
        assert.ok(ready);
        s.invoke('PLAYER:MIX_BUFFER', ready.id, true);
        if (reason === 'time') for (const fn of timers) fn();
        if (reason === 'login') s.api.loginGeneration = 12;
        if (reason === 'mode') await s.api.setStationMode(ready.stationId, 1091989);
        await s.skipTrack();
        assert.ok(s.reads[2].start);
        assert.notEqual(s.getCurrentState().trackToken, ready.trackToken);
        assert.equal(s.messages.at(-1).data.preparedId, undefined);
    }
});

test('a local mix recovers its preferred mode when the station offers it again, even after preloading My Station', async () => {
    for (const tuneMode of ['Artist Only', 'Discovery', 'Energy Boost', 'Relax']) {
        for (const preload of [false, true]) {
            const s = await smartMix({ preload }, { tuneMode });
            const original = s.getCurrentState().stationId;
            const other = original === 'station-1' ? 'station-2' : 'station-1';
            const current = new Map([[original, 0], [other, 0]]);
            const target = tuneMode === 'Artist Only' ? 5 : 47;
            let available = true;
            s.api.hasPremiumAccess = () => true;
            s.api.getStationModes = async id => ({
                success: true, available: true, currentModeId: current.get(id),
                modes: [{ id: 0, name: 'My Station', available: true },
                    { id: target, name: tuneMode, available: id === original || available }]
            });
            s.api.setStationMode = async (id, mode) => {
                assert.ok(mode === 0 || id === original || available);
                current.set(id, mode);
                return s.api.getStationModes(id);
            };
            s.api.getPlaylist = async id => ({ tracks: [track(0, id + '-' + current.get(id))] });
            const next = async (id, mode) => {
                await s.skipTrack();
                assert.equal(s.getCurrentState().trackToken, id + '-' + mode);
                assert.equal(s.getCurrentState().shuffleMix.tuneMode, tuneMode);
                assert.equal(s.saved.tuneMode, tuneMode);
            };
            await next(other, target);
            await next(original, target);
            available = false;
            await next(other, 0);
            await next(original, target);
            if (preload) {
                const fallback = await s.prepare();
                assert.equal(fallback.trackToken, other + '-0');
                s.invoke('PLAYER:MIX_BUFFER', fallback.id, true);
            }
            available = true;
            await next(other, target);
            assert.equal(s.messages.at(-1).data.preparedId, undefined);
            assert.equal(s.invoke('PLAYER:HEARD', s.identity()), undefined,
                'a discarded fallback never notifies after the requested mode returns');
        }
    }
});

test('ordinary launch changes the upcoming mode only with preload enabled and keeps diagnostics off', async t => {
    for (const preload of [false, true]) {
        const s = await preloadPlayer(t, {}, { preload }, false);
        s.live.set(s.next, 1091989);
        const prepared = await s.prepare();
        assert.equal(!!prepared, preload);
        assert.equal(s.live.get(s.next), preload ? 0 : 1091989);
        if (prepared) assert.equal(s.call('PLAYER:MIX_BUFFER', prepared.id, true), true);
        await s.advance(true);
        assert.deepEqual(s.writes, [[s.next, 0, preload]]);
        assert.equal(s.getCurrentState().stationId, s.next);
        if (prepared) assert.equal(s.getCurrentState().trackToken, prepared.trackToken);
        s.heard(s.getCurrentState(), preload);
        assert.equal(s.report().shuffleModes, undefined);
        await s.playStation(s.next);
        assert.equal(s.live.get(s.next), 1091989);
    }
});

test('custom Shuffle exposes only the chosen cover at a natural station change', async () => {
    const song = (rating, token) => ({ ...track(rating, token),
        albumArt: [{ url: 'https://fixture.invalid/' + token + '.jpg' }] });
    for (const smart of [{}, { preferUnrated: true }, { preferUnrated: true, preload: true }]) {
        const s = await smartMix(smart);
        const original = s.getCurrentState().stationId;
        s.api.getPlaylist = async () => ({ tracks: [song(1, 'rated'), song(0, 'fresh'), song(1, 'other')] });
        const cover = 'https://fixture.invalid/' + (smart.preferUnrated ? 'fresh' : 'rated') + '.jpg';
        const prepared = await s.prepare();
        if (smart.preload) {
            assert.deepEqual(Array.from(prepared.artwork), [cover]);
            s.invoke('PLAYER:MIX_BUFFER', prepared.id, true);
        } else assert.equal(prepared, null);

        await s.invoke('PLAYER:CMD', { action: 'next', value: { ...s.identity(), natural: true } });
        const state = s.getCurrentState();
        assert.notEqual(state.stationId, original);
        assert.equal(state.coverArt, cover);
        assert.equal(state.upcomingArtwork.length, 0);
    }
});

test('single-station mixes preview queued covers only with preload enabled', async () => {
    for (const preload of [false, true]) {
        const s = setup({ getLocalMix: () => ({ mode: 'custom', ids: ['station-1'], smart: { preload } }) });
        const url = 'https://fixture.invalid/queued.jpg';
        s.playlists.push({ tracks: [track(0, 'current'), { ...track(0, 'queued'), albumArt: [{ url }] }] });
        await s.handlers.get('CONTENT:PLAY_SHUFFLE')();
        const state = s.getCurrentState();
        assert.equal(state.upcomingArtwork.length, preload ? 1 : 0);
        if (preload) assert.equal(state.upcomingArtwork[0][0], url);
        await s.skipTrack();
        assert.equal(s.getCurrentState().coverArt, url);
    }
});

test('smart preferences still select songs with preloading off and no repeat history crosses logout', async () => {
    const s = await smartMix({ avoidRecent: true, preferUnrated: true });
    const same = () => ({ ...track(0, 'same'), musicId: 'S42' });
    s.invoke('PLAYER:HEARD', s.identity());
    s.api.getPlaylist = async () => ({ tracks: [same(), track(1, 'rated'), track(0, 'new')] });
    assert.equal(await s.prepare(), null);
    await s.skipTrack();
    assert.equal(s.getCurrentState().trackToken, 'new');
    await s.invoke('AUTH:LOGOUT');
    s.api.login = async () => ({ success: true });
    s.api.getStations = async () => null;
    await s.invoke('AUTH:LOGIN', { username: 'next@example.invalid', password: 'fixture' });
    const status = s.messages.findLast(m => m.name === 'UI:LOGIN_STATUS').data;
    s.invoke('PLAYER:SHUFFLE_HISTORY', status.historySession, []);
    s.seed([track(0, 'temporary')], { stationId: 'station-1' });
    await s.handlers.get('CONTENT:PLAY_SHUFFLE')();
    assert.equal(s.getCurrentState().trackToken, 'same');
});

test('the first mix waits for its own History and rejects stale or foreign replies', async () => {
    const saved = { mode: 'custom', ids: ['station-1', 'station-2'], smart: { avoidRecent: true, preload: true } };
    const s = setup({ getLocalMix: () => saved, getRememberedShuffle: () => null });
    const invoke = (name, ...args) => s.handlers.get(name)({ sender: s.window.webContents }, ...args);
    s.api.login = async () => ({ success: true });
    s.api.getStations = async () => saved.ids.map(stationId => ({ stationId }));
    const login = async username => {
        assert.equal((await invoke('AUTH:LOGIN', { username, password: 'fixture' })).success, true);
        return s.messages.findLast(m => m.name === 'UI:LOGIN_STATUS').data;
    };
    s.api.getPlaylist = async () => ({ tracks: [
        { ...track(0, 'repeat'), musicId: 'S1' }, { ...track(0, 'new'), pandoraId: 'TR:2' }
    ] });
    const rows = [{ catalogId: 'TR:1', started: Date.now() - 3600000 }];
    const first = await login('first@example.invalid');
    const starting = invoke('CONTENT:PLAY_SHUFFLE');
    await tick();
    assert.equal(s.started.length, 0, 'an immediate start must not outrun a pending IndexedDB read');
    assert.equal(s.handlers.get('PLAYER:SHUFFLE_HISTORY')({ sender: {} }, first.historySession, rows), false);
    assert.equal(invoke('PLAYER:SHUFFLE_HISTORY', first.historySession, rows), true);
    await starting;
    const state = s.getCurrentState();
    assert.equal(state.trackToken, 'new');
    assert.equal(state.catalogId, 'TR:2');
    const next = await invoke('PLAYER:PREPARE_MIX', { trackToken: state.trackToken,
        playbackGeneration: state.playbackGeneration, remaining: 19 });
    assert.equal(next.trackToken, 'new', 'preloading applies the same restored History');
    await invoke('AUTH:LOGOUT');
    assert.equal(invoke('PLAYER:SHUFFLE_HISTORY', first.historySession, rows), false);
    const second = await login('second@example.invalid');
    assert.notEqual(first.historyKey, second.historyKey);
    assert.equal(invoke('PLAYER:SHUFFLE_HISTORY', second.historySession, []), true);
    assert.equal(invoke('PLAYER:SHUFFLE_HISTORY', first.historySession, rows), false);
    await invoke('CONTENT:PLAY_SHUFFLE');
    assert.equal(s.getCurrentState().trackToken, 'repeat');
    await invoke('AUTH:LOGOUT');
    const returned = await login('FIRST@example.invalid');
    assert.equal(returned.historyKey, first.historyKey);
    assert.equal(invoke('PLAYER:SHUFFLE_HISTORY', first.historySession, rows), false);
    assert.equal(invoke('PLAYER:SHUFFLE_HISTORY', returned.historySession, rows), true);
    await invoke('CONTENT:PLAY_SHUFFLE');
    assert.equal(s.getCurrentState().trackToken, 'new');
    assert.equal(invoke('PLAYER:SHUFFLE_HISTORY', returned.historySession, []), true);
    await invoke('CONTENT:PLAY_SHUFFLE');
    assert.equal(s.getCurrentState().trackToken, 'repeat', 'clearing History drops previous sessions immediately');
});

test('a stalled History read cannot block playback and a late result can help the next turn', async () => {
    let deadline;
    const s = setup({
        getLocalMix: () => ({ mode: 'custom', ids: ['station-1', 'station-2'], smart: { avoidRecent: true } }),
        getRememberedShuffle: () => null
    }, {
        setTimeout(fn, delay) { if (delay === 1000) deadline = fn; return 1; },
        clearTimeout() {}
    });
    s.api.login = async () => ({ success: true });
    s.api.getStations = async () => [{ stationId: 'station-1' }, { stationId: 'station-2' }];
    s.api.getPlaylist = async () => ({ tracks: [ { ...track(0, 'old'), musicId: 'S1' }, track(0, 'new') ] });
    const invoke = (name, ...args) => s.handlers.get(name)({ sender: s.window.webContents }, ...args);
    await invoke('AUTH:LOGIN', { username: 'fixture@example.invalid', password: 'fixture' });
    const starting = invoke('CONTENT:PLAY_SHUFFLE');
    await tick();
    deadline();
    await starting;
    assert.equal(s.getCurrentState().trackToken, 'old');
    const { historySession } = s.messages.find(m => m.name === 'UI:LOGIN_STATUS').data;
    invoke('PLAYER:SHUFFLE_HISTORY', historySession, [{ catalogId: 'TR:1', started: Date.now() }]);
    assert.equal(s.getCurrentState().trackToken, 'old', 'never interrupt a playing song');
    await s.skipTrack();
    assert.equal(s.getCurrentState().trackToken, 'new');
});

test('mix input rejects unrecognized smart options and preserves preferences per saved preset', async () => {
    let saved;
    const s = setup({ setLocalMix(value) { saved = value; return true; } });
    const ids = ['station-1'];
    const smart = { preferUnrated: true, preload: true };
    const presets = [{ name: 'First', ids, smart }, { name: 'Second', ids, smart: { avoidRecent: true } }];
    const save = overrides => s.handlers.get('MIX:SAVE')({ sender: s.window.webContents },
        { mode: 'custom', ids, activePreset: 'First', presets, ...overrides });
    assert.equal(save({ smart: { arbitrary: true } }), false);
    assert.equal(save({ presets: [{ ...presets[0], smart: { preload: 1 } }] }), false);
    assert.equal(save({}), true);
    assert.deepEqual(structuredClone(saved.smart), smart);
    assert.deepEqual(structuredClone(saved.presets), presets);
    assert.equal(save({ mode: 'pandora', ids: [], smart }), true);
    assert.equal(saved.smart, undefined);
    assert.deepEqual(structuredClone(saved.presets), presets);
});

test('stalled or failed audio preloads and stale ready signals use normal station startup', async () => {
    for (const reason of ['stalled', 'bad-url', 'stale', 'untrusted']) {
        const s = await smartMix();
        const ready = await s.prepare();
        if (reason === 'bad-url') {
            s.invoke('PLAYER:MIX_BUFFER', ready.id, true);
            s.invoke('PLAYER:MIX_BUFFER', ready.id, false);
        }
        if (reason === 'stale') s.invoke('PLAYER:MIX_BUFFER', ready.id - 1, true);
        if (reason === 'untrusted') s.handlers.get('PLAYER:MIX_BUFFER')({ sender: {} }, ready.id, true);
        await s.skipTrack();
        assert.equal(s.reads.length, 3, reason);
        assert.equal(s.reads[2].start, true);
        assert.equal(s.getCurrentState().trackToken, 'live-3');
        assert.match(s.messages.at(-1).data.preloadReason, reason === 'bad-url' ? /failed to buffer/ : /not ready yet/);
    }
});

test('only automatic audio-error skips preserve the recovery budget on a Shuffle switch', async () => {
    const s = await smartMix();
    for (const reason of [{ audioRecovery: true }, {}, { natural: true }]) {
        const before = s.getCurrentState();
        const index = s.messages.length;
        await s.invoke('PLAYER:CMD', { action: 'next', value: { ...s.identity(), ...reason } });
        const first = s.messages.slice(index).find(m => m.name === 'UI:PLAYER_STATE' &&
            m.data.playbackGeneration !== before.playbackGeneration);
        assert.ok(first?.data.stationLoading);
        assert.equal(first.data.audioRecovery, !!reason.audioRecovery);
        assert.notEqual(s.getCurrentState().stationId, before.stationId);
    }
});

test('a late Shuffle refresh survives a slow natural handoff without consuming a second turn', async () => {
    for (const [duration, stall] of [[240, 14], [600, 0]]) {
        let now = 1000;
        const s = await smartMix({ preload: true }, {}, {
            setTimeout, clearTimeout, Date: class extends Date { static now() { return now; } }
        });
        const first = await s.prepare({ remaining: duration - 1 });
        s.invoke('PLAYER:MIX_BUFFER', first.id, true);
        now = (duration + stall - 20) * 1000;
        const request = { remaining: 20, refreshId: first.id };
        assert.equal(await s.prepare({ ...request, refreshId: -1 }), null);
        const replacement = await s.prepare(request);
        assert.equal(await s.prepare(request), null, 'only one refresh can be in flight');
        assert.equal(replacement.stationId, first.stationId);
        assert.equal(s.reads[1].options.signal.aborted, false);
        s.invoke('PLAYER:MIX_BUFFER', replacement.id, true);
        assert.equal(s.reads[1].options.signal.aborted, true);
        s.invoke('PLAYER:MIX_BUFFER', first.id, false);
        now += 20000;
        s.api.playbackPaused = async () => { now += 1800; };
        s.api.getStationModes = async () => { now += 150; return modes(); };
        s.api.getPlaylist = async () => ({ tracks: [] });
        await s.invoke('PLAYER:CMD', { action: 'next', value: { ...s.identity(), natural: true } });
        assert.equal(s.messages.at(-1).data.preparedId, replacement.id);
        assert.equal(s.getCurrentState().trackToken, replacement.trackToken);
        assert.equal(s.getCurrentState().isPlaying, true);
        assert.equal(s.started.length, 2);
    }
});

test('an unfinished, failed or cancelled replacement cannot displace ready audio or start another stream', async () => {
    for (const outcome of ['download', 'error', 'empty', 'pending', 'pause', 'conflict']) {
        const s = await smartMix({ preload: true });
        const first = await s.prepare({ remaining: 599 });
        s.invoke('PLAYER:MIX_BUFFER', first.id, true);
        const delayed = Promise.withResolvers();
        const read = s.api.getPlaylist;
        s.api.getPlaylist = async (...args) => {
            if (args[1]) return read(...args);
            if (outcome === 'pending') return delayed.promise;
            if (outcome === 'empty') return { tracks: [] };
            if (outcome === 'conflict') return { streamConflict: true };
            return read(...args);
        };
        const pending = s.prepare({ remaining: 15, refreshId: first.id });
        await tick();
        const replacement = outcome === 'pending' ? null : await pending;
        if (outcome === 'error') s.invoke('PLAYER:MIX_BUFFER', replacement.id, false);
        if (outcome === 'pause') {
            await s.pausePlayer();
            assert.equal(s.reads[1].options.signal.aborted, true);
            assert.equal(s.reads[2].options.signal.aborted, true);
            assert.equal(s.started.length, 1);
            continue;
        }
        await s.skipTrack();
        delayed.resolve({ tracks: [track(0, 'too-late')] });
        await pending;
        if (replacement) s.invoke('PLAYER:MIX_BUFFER', replacement.id, true);
        if (outcome === 'conflict') {
            assert.equal(s.getCurrentState().shuffleMix.canPreload, false);
            assert.equal(s.messages.at(-1).data.preparedId, undefined);
        } else assert.equal(s.messages.at(-1).data.preparedId, first.id, outcome);
        assert.equal(s.started.length, 2);
    }
});

test('only transient first reads request a late retry and an empty foreground result offers Play', async () => {
    for (const reply of [{ error: 'offline' }, { tracks: [] }, { streamConflict: true }, { cancelled: true }]) {
        const s = await smartMix({ preload: true });
        const read = s.api.getPlaylist;
        s.api.getPlaylist = async () => reply;
        const result = await s.prepare({ remaining: 235 });
        assert.equal(result?.retry === true, !reply.streamConflict && !reply.cancelled);
        const firstLate = await s.prepare({ remaining: 18, firstAttempt: true });
        assert.equal(firstLate?.retry === true, !reply.streamConflict && !reply.cancelled);
        assert.equal(await s.prepare({ remaining: 18 }), null);
        if (reply.streamConflict || reply.cancelled) continue;
        s.api.getPlaylist = async () => ({ tracks: [] });
        await s.skipTrack();
        const station = s.getCurrentState().stationId;
        assert.equal(s.getCurrentState().isPlaying, false);
        assert.match(s.messages.find(m => m.name === 'UI:ERROR').data.message, /Press Play/);
        s.api.getPlaylist = read;
        assert.equal((await s.resumePlayer()).success, true);
        assert.equal(s.getCurrentState().stationId, station);
    }
});

test('a stalled pause report cannot consume a prepared song at a natural ending', async () => {
    for (const pauseDuringSwitch of [false, true]) {
        let now = 1000;
        const timers = new Map();
        const s = await smartMix({ preload: true }, {}, {
            Date: class extends Date { static now() { return now; } },
            setTimeout(fn, delay) { timers.set(fn, delay); return fn; },
            clearTimeout(fn) { timers.delete(fn); }
        });
        const slot = await s.prepare({ remaining: 200 });
        assert.equal(s.invoke('PLAYER:MIX_BUFFER', slot.id, true), true);
        now += 209000; // includes nine seconds spent buffering
        const stalled = Promise.withResolvers();
        let signal, checks = 0;
        s.api.playbackPaused = (id, token, cancel) => { signal = cancel; return stalled.promise; };
        const checkMode = s.api.getStationModes;
        s.api.getStationModes = (...args) => {
            checks++;
            now += 29500;
            return checkMode(...args);
        };
        const ending = s.invoke('PLAYER:CMD', { action: 'next', value: { ...s.identity(), natural: true } });
        await tick();
        if (pauseDuringSwitch) await s.pausePlayer();
        const timeout = [...timers].find(([, delay]) => delay === 2000);
        assert.ok(timeout, 'bound the outgoing report even when the request never settles');
        now += timeout[1];
        timeout[0]();
        assert.equal(signal.aborted, true);
        await ending;
        assert.equal(checks, 1);
        assert.equal(s.reads.length, 2, 'no extra foreground playlist');
        assert.equal(s.messages.at(-1).data.preparedId, slot.id);
        stalled.resolve(false);
        await tick();
        assert.equal(s.getCurrentState().isPlaying, !pauseDuringSwitch);
        assert.equal(s.started.length, pauseDuringSwitch ? 1 : 2);
    }
});

test('sleep during an early Shuffle lookup permits one late retry for the same song only', async () => {
    for (const step of ['mode', 'playlist']) for (const timerFirst of [true, false]) {
        for (const change of ['none', 'pause', 'station', 'logout']) {
            let now = 1000;
            const timers = new Map();
            const s = await smartMix({ preload: true }, {}, {
                Date: class extends Date { static now() { return now; } },
                setTimeout(fn, delay) { timers.set(fn, delay); return fn; },
                clearTimeout(fn) { timers.delete(fn); }
            });
            const call = step === 'mode' ? 'getStationModes' : 'getPlaylist';
            const read = s.api[call];
            const waiting = Promise.withResolvers();
            s.api[call] = async (...args) => { await waiting.promise; return read(...args); };
            const pending = s.prepare({ remaining: 180 });
            await tick();
            const expire = [...timers].find(([, ms]) => ms === 225000)[0];
            s.api[call] = read;
            now += 3600000;
            if (timerFirst) expire();
            if (change === 'station') await s.playStation('station-2');
            if (change === 'pause') await s.pausePlayer();
            if (change === 'logout') await s.handlers.get('AUTH:LOGOUT')();
            waiting.resolve();
            const reply = await pending;
            if (change !== 'none') {
                assert.equal(reply, null, change);
                continue;
            }
            assert.equal(reply?.retry, true, step);
            const fresh = await s.prepare({ remaining: 18 });
            assert.equal(s.invoke('PLAYER:MIX_BUFFER', fresh.id, true), true);
            await s.invoke('PLAYER:CMD', { action: 'next', value: { ...s.identity(), natural: true } });
            assert.equal(s.messages.at(-1).data.preparedId, fresh.id);
            assert.equal(s.started.length, 2);
        }
    }
});

test('a repeated radio entry reloads its source even with the same token and URL', async () => {
    const s = await smartMix({ preload: true }, { ids: ['station-1'] });
    const first = s.getCurrentState();
    s.api.getPlaylist = async () => ({ tracks: [track(0, first.trackToken)] });
    await s.invoke('PLAYER:CMD', { action: 'next', value: { ...first, natural: true } });
    assert.equal(s.getCurrentState().trackIndex, 1);
    assert.equal(s.messages.at(-1).data.reloadAudio, true);
    assert.equal((await recoverAudio(s, first)).success, false, 'a stale refresh cannot replace the second entry');
    assert.equal(s.started.length, 2);
});

test('an early Shuffle skip uses the one paused candidate and never starts a second stream', async () => {
    const s = await smartMix();
    const initial = s.getCurrentState();
    s.invoke('PLAYER:HEARD', s.identity());
    const before = Date.now();
    const prepared = await s.prepare({ remaining: 239 });
    assert.ok(prepared);
    assert.ok(prepared.expires >= before + 239000, 'retain it through the natural end');
    s.invoke('PLAYER:MIX_BUFFER', prepared.id, true);
    for (const remaining of [230, 210, 110, 20, 4]) assert.equal(await s.prepare({ remaining }), null);
    assert.equal(s.reads.length, 2);
    assert.equal(s.started.length, 1);
    assert.equal(s.reads[1].start, false);
    assert.ok(s.reads[1].options.background);
    assert.equal(s.getCurrentState().stationId, initial.stationId);
    assert.ok(!s.calls.some(([op]) => op !== 'getModes'));
    await s.invoke('PLAYER:CMD', { action: 'next', value: s.identity() });
    assert.equal(s.messages.at(-1).data.preparedId, prepared.id);
    assert.equal(s.getCurrentState().stationId, prepared.stationId);
    assert.equal(s.started.length, 2);
    assert.equal(s.reads.length, 2);
});

test('only a successful, explicitly approved takeover restores preloading for the current mix', async () => {
    for (const choice of ['decline', 'failed', 'empty', 'approve']) {
        const s = await smartMix({ preload: true });
        const read = s.api.getPlaylist;
        s.api.getPlaylist = async () => ({ tracks: [], streamConflict: true });
        assert.equal(await s.prepare({ remaining: 190 }), null);
        assert.equal(s.getCurrentState().shuffleMix.canPreload, false);
        const end = s.invoke('PLAYER:CMD', { action: 'next', value: { ...s.identity(), natural: true } });
        await tick();
        assert.equal(s.prompts.length, 1);
        if (choice === 'failed') s.api.playbackResumed = async () => ({ success: false, error: 'offline' });
        s.api.getPlaylist = choice === 'empty' ? async () => ({ tracks: [] }) : read;
        s.prompts[0].choose(choice !== 'decline');
        await end;
        const approved = choice === 'approve';
        assert.equal(s.getCurrentState().isPlaying, approved, choice);
        assert.equal(s.getCurrentState().shuffleMix.canPreload, approved, choice);
        assert.equal(!!(await s.prepare({ remaining: 190 })), approved, choice);
        assert.equal(s.started.length, approved ? 2 : 1);
    }
});

test('failed track-start reports do not block buffered natural endings or force a takeover', async () => {
    const s = await smartMix();
    const late = Promise.withResolvers();
    let reports = 0;
    // trackStarted resolves false on STREAM_VIOLATION. Let one response
    // arrive after the following song has already started and buffered.
    s.api.trackStarted = async () => ++reports === 1 ? late.promise : false;
    for (let i = 0; i < 4; i++) {
        const ready = await s.prepare({ remaining: 180 });
        assert.equal(s.invoke('PLAYER:MIX_BUFFER', ready.id, true), true);
        if (i === 2) {
            late.resolve(false);
            await tick();
        }
        await s.invoke('PLAYER:CMD', { action: 'next', value: { ...s.identity(), natural: true } });
        const state = s.getCurrentState();
        assert.equal(s.messages.at(-1).data.preparedId, ready.id);
        assert.equal(state.trackToken, ready.trackToken);
        assert.equal(state.isPlaying, true);
        assert.equal(state.shuffleMix.canPreload, true);
    }
    assert.equal(reports, 4);
    assert.equal(s.prompts.length, 0);
    assert.equal(s.calls.some(([op]) => op === 'resume'), false);
});

test('one background conflict suspends preloading until a fresh station is actually heard', async () => {
    for (const prompt of [true, false]) for (const natural of [true, false]) for (const stage of ['mode', 'playlist']) {
        const s = await smartMix();
        const next = () => natural ? s.invoke('PLAYER:CMD', { action: 'next', value: { ...s.identity(), natural } }) : s.skipTrack();
        const conflict = { success: false, tracks: [], streamConflict: true };
        if (prompt) {
            const read = s.api.getPlaylist;
            s.api.getPlaylist = async () => conflict;
            const pending = next();
            await tick();
            s.api.getPlaylist = read;
            s.prompts[0].choose(true);
            await pending;
        }
        const method = stage === 'mode' ? 'getStationModes' : 'getPlaylist';
        const original = s.api[method];
        let backgroundReads = 0;
        s.api[method] = async (...args) => {
            if (args.at(-1)?.background && ++backgroundReads === 1) return conflict;
            return original(...args);
        };
        const previous = s.identity();
        assert.equal(await s.prepare({ remaining: 190 }), null);
        s.invoke('PLAYER:HEARD', previous);
        assert.equal(s.getCurrentState().shuffleMix.canPreload, false);
        assert.equal(await s.prepare({ remaining: 10 }), null);
        assert.equal(backgroundReads, 1, 'no background retry on the same song');
        await next();
        assert.match(s.messages.at(-1).data.preloadReason, /another stream/);
        s.invoke('PLAYER:HEARD', previous);
        assert.equal(await s.prepare(), null, 'a delayed event cannot reopen preloading');
        s.invoke('PLAYER:HEARD', s.identity());
        assert.equal(s.messages.at(-1).data.shuffleMix.canPreload, true);
        for (let i = 0; i < 3; i++) {
            assert.equal(s.getCurrentState().shuffleMix.canPreload, true);
            const ready = await s.prepare({ remaining: 190 });
            assert.equal(s.invoke('PLAYER:MIX_BUFFER', ready.id, true), true);
            await next();
            assert.equal(s.messages.at(-1).data.preparedId, ready.id);
            assert.equal(s.getCurrentState().trackToken, ready.trackToken);
        }
        assert.equal(s.prompts.length, Number(prompt));
        assert.equal(s.calls.filter(([op]) => op === 'resume').length, Number(prompt));
    }
});

test('a failed station start after a background conflict leaves preloads suspended until Play succeeds', async () => {
    const s = await smartMix();
    const read = s.api.getPlaylist;
    s.api.getPlaylist = async () => ({ streamConflict: true, tracks: [] });
    assert.equal(await s.prepare(), null);
    s.api.getPlaylist = async () => ({ error: 'Offline', tracks: [] });
    await s.skipTrack();
    assert.equal(s.getCurrentState().shuffleMix.canPreload, false);
    assert.equal(await s.prepare(), null);
    s.api.getPlaylist = read;
    assert.equal((await s.resumePlayer()).success, true);
    assert.equal(await s.prepare(), null);
    s.invoke('PLAYER:HEARD', s.identity());
    assert.ok(await s.prepare());
    assert.equal(s.prompts.length, 0);
    assert.equal(s.calls.some(([op]) => op === 'resume'), false);
});

test('a malformed station reply cannot leave Shuffle silent or report a start for missing audio', async () => {
    for (const tracks of [[null], [{ trackToken: 'missing-audio' }], [{ audioURL: ' ' }], { invalid: true }]) {
        const s = await smartMix({ preload: true });
        const read = s.api.getPlaylist;
        s.api.getPlaylist = async () => ({ tracks });
        assert.equal(await s.prepare(), null);
        await s.invoke('PLAYER:CMD', { action: 'next', value: { ...s.identity(), natural: true } });
        assert.equal(s.started.length, 1);
        assert.equal(s.getCurrentState().stationLoading, false);
        assert.equal(s.getCurrentState().isPlaying, false);
        assert.equal(s.getCurrentState().trackToken, null);
        assert.match(s.messages.findLast(m => m.name === 'UI:ERROR').data.message, /Play/);
        const station = s.getCurrentState().stationId;
        s.api.getPlaylist = read;
        assert.equal((await s.resumePlayer()).success, true);
        assert.equal(s.getCurrentState().stationId, station);
    }
});

test('radio preserves the playable prefix and never advances past a broken playlist entry', async () => {
    const s = setup();
    s.api.getPlaylist = async () => ({ tracks: [track(0, 'first'), track(0, 'second'), null, track(0, 'later')] });
    await s.playStation('station-1');
    assert.equal(s.getCurrentState().playlistLength, 2);
    s.api.getPlaylist = async () => ({ tracks: [track(0, 'fresh')] });
    await s.skipTrack();
    await tick();
    await s.skipTrack();
    assert.deepEqual(s.started.map(([, token]) => token), ['first', 'second', 'fresh']);
});

test('a long track has a bounded preload lifetime and a stream conflict disables further speculation', async () => {
    const s = await smartMix();
    const prepared = await s.prepare({ remaining: 3600 });
    assert.ok(prepared);
    assert.ok(prepared.expires <= Date.now() + 600000);
    await s.pausePlayer();
    assert.ok(s.reads[1].options.signal.aborted);
    const t = await smartMix();
    const getModes = t.api.getStationModes;
    t.api.getStationModes = async (id, options) => options?.background
        ? { success: false, streamConflict: true } : getModes(id);
    assert.equal(await t.prepare({ remaining: 205 }), null);
    assert.equal(t.getCurrentState().shuffleMix.canPreload, false);
    await t.skipTrack();
    assert.equal(await t.prepare({ remaining: 10 }), null);
    t.invoke('PLAYER:HEARD', t.identity());
    assert.equal(t.getCurrentState().shuffleMix.canPreload, true);
    assert.equal(await t.prepare({ remaining: 10 }), null);
    assert.equal(t.getCurrentState().shuffleMix.canPreload, false);
    assert.equal(t.calls.some(([op]) => op === 'resume'), false);
    assert.equal(t.prompts.length, 0);
});

test('a natural Shuffle end survives two failed song choices but respects a newer choice or pause', async () => {
    for (const outcome of ['failed', 'played', 'paused']) {
        const s = catalogPlayer({ getLocalMix: () => ({
            mode: 'custom', ids: ['station-1', 'station-2'], smart: { preload: true }
        }) });
        s.api.getPlaylist = async id => ({ tracks: [track(0, id)] });
        const invoke = (name, ...args) => s.handlers.get(name)({ sender: s.window.webContents }, ...args);
        await invoke('CONTENT:PLAY_SHUFFLE');
        const before = s.position(180);
        const next = await invoke('PLAYER:PREPARE_MIX', { ...before, remaining: 100 });
        invoke('PLAYER:MIX_BUFFER', next.id, true);

        const first = Promise.withResolvers(), second = Promise.withResolvers();
        s.api.catalog.selection = id => id === 'TR:31' ? first.promise : second.promise;
        const older = s.select('catalog-track:TR:31');
        const end = s.command('next', { ...before, natural: true });
        const newer = s.select('catalog-track:TR:32');
        first.reject(new Error('Unavailable'));
        await older;
        await tick();
        assert.equal(s.started.length, 1, 'wait for the latest choice');
        if (outcome === 'paused') await s.pausePlayer();
        if (outcome === 'played') second.resolve({ ids: ['TR:32'] });
        else second.reject(new Error('Unavailable'));
        await Promise.all([end, newer]);

        const state = s.getCurrentState();
        assert.equal(state.isPlaying, outcome !== 'paused');
        assert.equal(s.started.length, outcome === 'failed' ? 2 : 1);
        if (outcome === 'failed') assert.equal(state.stationId, next.stationId);
        else assert.equal(state.trackToken, outcome === 'paused' ? before.trackToken : 'TR:32');
    }
});

// A fresh main process sees only the serialized mix settings. Each playlist
// request returns different audio, including after restoring the same station.
async function roundPlayer(profile, timers) {
    const s = catalogPlayer({
        getAfterPlayback: () => 'return',
        getRememberedShuffle: () => null,
        getLocalMix: () => profile.json && JSON.parse(profile.json),
        setLocalMix: mix => {
            if (profile.failSave) return false;
            profile.json = JSON.stringify(mix);
            return true;
        }
    }, timers);
    const ids = ['a', 'b', 'c', 'd', 'e'];
    s.api.getStations = async () => ids.map(stationId => ({ stationId }));
    await s.loadStations();
    s.api.getPlaylist = async () => ({ tracks: [{ ...track(0, 'stream-' + ++profile.reads), rights: ['allowReplay'] }] });
    const invoke = (name, ...args) => s.handlers.get(name)({ sender: s.window.webContents }, ...args);
    const save = (preset, others = [], extra = {}) => assert.equal(invoke('MIX:SAVE', {
        mode: 'custom', ids: preset.ids, activePreset: preset.name, presets: [preset, ...others], ...extra
    }), true);
    const play = async () => {
        await invoke('CONTENT:PLAY_SHUFFLE');
        invoke('PLAYER:HEARD', s.getCurrentState());
        return s.getCurrentState();
    };
    const progress = name => invoke('MIX:GET').presets.find(p => p.name === name)?.progress;
    return { ...s, invoke, save, play, progress };
}

// Model Pandora's release-order cursor independently of Panedora's album order.
// A non-adjacent transition has to request a specific recording.
function albumFixture(s, { duplicate = false } = {}) {
    const { PandoraCatalog } = require('../pandora-catalog');
    const ids = Array.from({ length: 10 }, (_, i) => 'TR:' + (i + 1));
    if (duplicate) ids[4] = ids[1];
    const annotations = { 'AL:42': { tracks: ids }, 'TR:99': { albumId: 'AL:99', name: 'Queued' } };
    for (const id of ids) annotations[id] = { albumId: 'AL:42', name: id };
    const events = [];
    let cursor;
    const item = () => ({ item: { type: 'Track', sourceId: annotations[cursor].albumId, pandoraId: cursor,
        trackToken: cursor, audioUrl: 'https://fixture.invalid/' + cursor, index: Math.max(0, ids.indexOf(cursor)),
        interactions: ['SKIP', 'PREVIOUS', 'SEEK'] } });
    const transport = {
        hasPremiumAccess: s.api.hasPremiumAccess,
        async request(path, body) {
            if (path === '/v4/catalog/annotateObjects') return { annotations };
            events.push([path, cursor, body.itemId]);
            if (path === '/v1/playback/source') {
                cursor = body.itemId;
                return item();
            }
            if (path === '/v1/playback/current') return item();
            if (['/v1/event/ended', '/v1/action/skip', '/v1/action/previous'].includes(path)) {
                cursor = ids[body.index + (path.endsWith('previous') ? -1 : 1)];
                if (!cursor || body.sourceId === 'AL:99') return { errorString: 'SOURCE_ENDED' };
            }
            return {};
        }
    };
    s.api.catalog = new PandoraCatalog(transport, () => 'fixture');
    const play = (startIndex, shuffle = false, repeat = false) => s.select({ uri: 'album:AL:42', startIndex, shuffle,
        trackId: shuffle ? undefined : ids[startIndex], repeat });
    const end = async () => {
        const outgoing = { ...s.position(180), natural: true };
        await s.command('next', outgoing);
        await s.command('next', outgoing);
    };
    return { play, end, events, transport };
}

// Deliberately make the album cursor line up with the first two playlist
// slots. Following it instead of selecting the next song would play an
// unrelated album track. The same song also occupies two distinct slots.
function savedPlaylist(s) {
    const { PandoraCatalog } = require('../pandora-catalog');
    const id = 'PL:1:2', revision = 'rev1';
    const tracks = [1, 2, 1, 3, 4].map(n => ({
        id: 'TR:' + n, title: 'Song ' + n, albumId: 'AL:' + n, playable: n !== 3
    }));
    const summary = { id, name: 'Saved playlist', trackCount: tracks.length };
    const store = { playlist: key => key === id ? summary : null };
    s.seedLibrary({ premium: true, store, close: async () => {} });
    const events = [];
    let item;
    const transport = {
        hasPremiumAccess: () => s.api.hasPremiumAccess(),
        async request(path, body) {
            if (path === '/v4/catalog/annotateObjects') return { annotations: { 'TR:99': { albumId: 'AL:99' } } };
            events.push({ path, ...body });
            if (path === '/v1/playback/source') {
                item = { type: 'Track', sourceId: body.itemId.replace('TR:', 'AL:'), pandoraId: body.itemId,
                    trackToken: body.itemId, audioUrl: 'https://fixture.invalid/' + body.itemId,
                    index: Math.max(0, tracks.findIndex(t => t.id === body.itemId)), interactions: ['SKIP', 'PREVIOUS', 'SEEK'] };
                return { item };
            }
            if (path === '/v1/playback/current') return { item };
            if (path === '/v1/event/ended' || path === '/v1/action/skip') return { errorString: 'SOURCE_ENDED' };
            return {};
        }
    };
    s.api.catalog = new PandoraCatalog(transport, () => 'fixture');
    s.api.catalog.playlist = async () => ({ ...summary, revision, tracks });
    const read = () => s.handlers.get('CONTENT:CATALOG_PLAYLIST')({ sender: s.window.webContents }, id);
    const play = (options = {}) => s.select({ uri: 'playlist:' + id, startIndex: 0, shuffle: false,
        repeat: false, revision, ...options });
    const end = () => s.command('next', { ...s.position(180), natural: true });
    return { id, tracks, revision, read, play, end, events, transport, store };
}

test('saved playlist playback visits each playable slot once and resumes the saved weighted mix after Up next', async () => {
    for (const shuffle of [false, true]) for (const preload of [false, true]) {
        const profile = { reads: 0 };
        const s = await roundPlayer(profile);
        const list = savedPlaylist(s);
        s.save({ name: 'Trip', ids: ['a', 'b', 'c', 'd'], weights: { a: 3, b: 2 }, smart: { preload } });
        const first = await s.play();
        const [, two, three] = JSON.parse(profile.json).rounds[0].remaining;
        const prepare = async state => {
            const ready = await s.invoke('PLAYER:PREPARE_MIX', { ...state, remaining: 120 });
            if (preload) assert.equal(s.invoke('PLAYER:MIX_BUFFER', ready.id, true), true);
            else assert.equal(ready, null);
            return ready;
        };
        await prepare(first);
        assert.equal((await list.read()).tracks.length, 5);
        assert.equal(s.getCurrentState().trackToken, first.trackToken);
        assert.deepEqual(list.events, []);
        if (!shuffle) editQueue(s, 'add', 'TR:1');
        const result = await list.play(shuffle ? { shuffle } : { startIndex: 2, trackId: 'TR:1' });
        assert.equal(result.success, true);
        assert.equal(s.getCurrentState().queue.length, 0);
        const seen = [], sources = [];
        for (let i = 0; i < 4; i++) {
            const state = s.getCurrentState();
            assert.equal(state.onDemandSource, 'playlist');
            assert.equal(state.albumId, list.id);
            assert.equal(state.playlistRevision, list.revision);
            assert.equal(state.albumShuffle, shuffle);
            assert.equal(state.trackToken, list.tracks[state.albumIndex].id);
            seen.push(state.albumIndex);
            sources.push(list.tracks[state.albumIndex].albumId);
            if (i === 1) editQueue(s, 'add', 'TR:99');
            const outgoing = { ...s.position(180), natural: true };
            await s.command('next', outgoing);
            await s.command('next', outgoing);
            if (i === 1) {
                assert.equal(s.getCurrentState().trackToken, 'TR:99');
                assert.equal(s.getCurrentState().repeatAlbumId, list.id);
                sources.push('AL:99');
                await list.end();
            }
        }
        if (!shuffle) assert.deepEqual(seen, [2, 4, 0, 1]);
        assert.deepEqual(seen.sort(), [0, 1, 2, 4]);
        for (const path of ['/v1/playback/source', '/v1/event/ended']) {
            assert.deepEqual(list.events.filter(e => e.path === path).map(e => e.sourceId), sources);
        }
        const returned = s.getCurrentState();
        assert.equal(returned.stationId, two);
        s.invoke('PLAYER:HEARD', returned);
        assert.equal(s.progress('Trip').completed, 1);
        const ready = await prepare(returned);
        await list.end();
        assert.equal(s.getCurrentState().stationId, three);
        if (preload) assert.equal(s.getCurrentState().trackToken, ready.trackToken);
        const restarted = await roundPlayer(profile);
        assert.equal((await restarted.play()).stationId, three);
    }
});

test('playlist Repeat survives a queue interruption and turning it off finishes only the current pass', async () => {
    const s = catalogPlayer({ getAfterPlayback: () => 'stop' });
    const list = savedPlaylist(s);
    await list.read();
    await list.play({ shuffle: true, repeat: true });
    const slots = [];
    for (let i = 0; i < 8; i++) {
        const state = s.getCurrentState();
        if (i < 4) slots.push(state.albumIndex);
        else assert.equal(state.albumIndex, slots[i - 4]);
        if (i === 3) editQueue(s, 'add', 'TR:99');
        if (i === 4) {
            assert.equal(state.albumRepeat, true);
            const repeat = s.handlers.get('CONTENT:REPEAT_ALBUM');
            const sender = { sender: s.window.webContents };
            assert.equal(repeat(sender, 'AL:1', false), false);
            assert.equal(repeat(sender, list.id, false), true);
        }
        await list.end();
        if (i === 3) {
            assert.equal(s.getCurrentState().trackToken, 'TR:99');
            await list.end();
        }
    }
    assert.equal(s.getCurrentState().trackEnded, true);
    assert.equal(s.getCurrentState().isPlaying, false);
    assert.equal(list.events.filter(e => e.path === '/v1/event/ended').length, 9);
});

test('saved playlist controls use the correct source even when the album cursor matches the playlist slot', async () => {
    const s = catalogPlayer({ getAfterPlayback: () => 'stop' });
    const list = savedPlaylist(s);
    await list.read();
    await list.play();
    await s.command('next', s.position(5));
    assert.equal(s.getCurrentState().albumIndex, 1);
    await s.command('pause', s.position(37));
    await s.command('play');
    assert.equal(s.getCurrentState().trackToken, 'TR:2');
    assert.equal(s.getCurrentState().catalogCanPrevious, true);
    await s.command('prev', s.position(1));
    assert.equal(s.getCurrentState().albumIndex, 0);
    assert.deepEqual(list.events.map(e => [e.path, e.sourceId]), [
        ['/v1/playback/source', 'AL:1'], ['/v1/action/skip', 'AL:1'], ['/v1/playback/source', 'AL:2'],
        ['/v1/action/pause', 'AL:2'], ['/v1/playback/current', 'AL:2'], ['/v1/action/pause', 'AL:2'],
        ['/v1/playback/source', 'AL:1']
    ]);
});

test('a denied saved playlist transition stops at the completed song and Play retries only the requested track', async () => {
    const s = catalogPlayer({ getAfterPlayback: () => 'stop' });
    const list = savedPlaylist(s);
    await list.read();
    await list.play();
    const request = list.transport.request;
    list.transport.request = async (path, body) => body.itemId === 'TR:2'
        ? { errorString: 'NO_ENTITLEMENTS' } : request(path, body);
    await list.end();
    assert.equal(s.getCurrentState().isPlaying, false);
    assert.equal(s.getCurrentState().trackEnded, true);
    assert.equal(s.getCurrentState().trackToken, 'TR:1');
    list.transport.request = request;
    await s.command('play');
    assert.equal(s.getCurrentState().trackToken, 'TR:2');
    assert.equal(s.getCurrentState().albumIndex, 1);
    assert.equal(s.getCurrentState().onDemandSource, 'playlist');
    assert.equal(list.events.filter(e => e.path === '/v1/event/ended').length, 1);
});

test('a saved playlist cannot replace playback with a stale revision, restricted song or removed list', async () => {
    const s = catalogPlayer();
    const list = savedPlaylist(s);
    s.seed([track()]);
    await list.read();
    for (const invalid of [{ revision: 'old' }, { startIndex: 3, trackId: 'TR:3' }, { startIndex: 1, trackId: 'TR:1' }]) {
        assert.ok(!(await list.play(invalid)).success);
    }
    list.store.playlist = () => null;
    assert.ok(!(await list.play()).success);
    assert.equal(s.getCurrentState().trackToken, 'track-1');
    assert.deepEqual(list.events, []);
});

test('a late saved playlist read cannot replace the visible revision or change the playing order', async () => {
    const s = catalogPlayer({ getAfterPlayback: () => 'stop' });
    const list = savedPlaylist(s);
    const original = await list.read();
    const gate = Promise.withResolvers();
    s.api.catalog.playlist = () => gate.promise;
    const late = list.read();
    s.api.catalog.playlist = async () => ({ ...original, revision: 'rev2', tracks: original.tracks.toReversed() });
    const updated = await list.read();
    gate.resolve(original);
    assert.equal(await late, null);
    assert.ok(!(await list.play()).success);
    assert.equal((await list.play({ revision: updated.revision })).success, true);
    assert.equal(s.getCurrentState().trackToken, 'TR:4');
    s.api.catalog.playlist = async () => original;
    await list.read();
    await list.end();
    assert.equal(s.getCurrentState().playlistRevision, updated.revision);
    assert.equal(s.getCurrentState().trackToken, 'TR:1');
    assert.equal(s.getCurrentState().albumIndex, 2);
});

test('leaving a pending playlist stops further reads without clearing a different Library view', async () => {
    const s = catalogPlayer();
    const list = savedPlaylist(s);
    const browse = s.handlers.get('CONTENT:CATALOG_PLAYLIST');
    const cancel = s.handlers.get('CONTENT:CANCEL_PLAYLIST');
    const event = { sender: s.window.webContents };
    const sidebar = await list.read();
    const gate = Promise.withResolvers();
    let pending;
    list.store.playlist = key => ({ id: key, name: 'Test' });
    s.api.catalog.playlist = async (id, current) => {
        pending = current;
        return gate.promise;
    };
    const reading = browse(event, 'PL:2');
    cancel({ sender: {} }, 'PL:2');
    cancel(event, list.id);
    assert.equal(pending(), true);
    cancel(event, 'PL:2');
    assert.equal(pending(), false);
    gate.resolve({ ...sidebar, id: 'PL:2' });
    assert.equal(await reading, null);
    s.api.catalog.playlist = async id => ({ ...sidebar, id });
    await browse(event, 'PL:3');
    assert.ok((await list.play()).success, 'fullscreen browsing preserves the sidebar playlist');
});

test('saved playlist browsing checks Premium and collection membership and drops replies after sign-out', async t => {
    const s = catalogPlayer();
    const list = savedPlaylist(s);
    const lookup = t.mock.method(s.api.catalog, 'playlist');
    const browse = s.handlers.get('CONTENT:CATALOG_PLAYLIST');
    await browse({ sender: {} }, list.id);
    await browse({ sender: s.window.webContents }, 'PL:4:5');
    s.api.hasPremiumAccess = () => false;
    await list.read();
    assert.equal(lookup.mock.callCount(), 0);
    s.api.hasPremiumAccess = () => true;
    const gate = Promise.withResolvers();
    lookup.mock.mockImplementation(() => gate.promise);
    const pending = list.read();
    const current = lookup.mock.calls[0].arguments[1];
    assert.equal(current(), true);
    await s.handlers.get('AUTH:LOGOUT')();
    assert.equal(current(), false);
    gate.resolve({ id: list.id, tracks: list.tracks, revision: list.revision });
    assert.equal(await pending, null);
    assert.ok(!(await list.play()).success);
    assert.deepEqual(list.events, []);
});

test('rotated and shuffled albums finish once, then resume the weighted round and its preloader', async () => {
    for (const shuffle of [false, true]) for (const preload of [false, true]) {
        const profile = { reads: 0 };
        const s = await roundPlayer(profile);
        const album = albumFixture(s);
        s.save({ name: 'Trip', ids: ['a', 'b', 'c', 'd'], weights: { a: 3, b: 2 }, smart: { preload } });
        const first = await s.play();
        // Artwork lists unique stations only. A weighted turn may repeat.
        const [, two, three] = JSON.parse(profile.json).rounds[0].remaining;
        const prepare = async state => {
            const ready = await s.invoke('PLAYER:PREPARE_MIX', { ...state, remaining: 120 });
            if (preload) {
                assert.equal(ready.stationId, state.shuffleMix.stationOrder[1]);
                assert.equal(s.invoke('PLAYER:MIX_BUFFER', ready.id, true), true);
            } else assert.equal(ready, null);
            return ready;
        };
        await prepare(first);
        const preview = await s.invoke('CONTENT:CATALOG_ALBUM', 'AL:42');
        assert.equal(preview.tracks.length, 10);
        assert.equal(s.getCurrentState().trackToken, first.trackToken);
        assert.equal(album.events.length, 0);
        if (!shuffle) editQueue(s, 'add', 'TR:5');
        assert.equal((await album.play(shuffle ? 0 : 4, shuffle)).success, true);
        assert.equal(s.getCurrentState().queue.length, 0);
        const seen = [];
        for (let i = 0; i < 10; i++) {
            const state = s.getCurrentState();
            assert.equal(state.albumId, 'AL:42');
            assert.equal(state.albumShuffle, shuffle);
            assert.equal(state.trackToken, 'TR:' + (state.albumIndex + 1));
            seen.push(state.albumIndex + 1);
            if (i === 2) editQueue(s, 'add', 'TR:99');
            await album.end();
            if (i === 2) {
                assert.equal(s.getCurrentState().trackToken, 'TR:99');
                assert.equal(s.getCurrentState().albumId, null);
                await album.end();
            }
        }
        if (!shuffle) assert.deepEqual(seen, [5, 6, 7, 8, 9, 10, 1, 2, 3, 4]);
        assert.deepEqual(seen.sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
        assert.equal(album.events.filter(([path]) => path.endsWith('/ended')).length, 11);
        const returned = s.getCurrentState();
        assert.equal(returned.stationId, two);
        s.invoke('PLAYER:HEARD', returned);
        assert.equal(s.progress('Trip').completed, 1);
        assert.equal(s.progress('Trip').total, 7);
        const ready = await prepare(returned);
        await album.end();
        const next = s.getCurrentState();
        assert.equal(next.stationId, three);
        if (preload) assert.equal(next.trackToken, ready.trackToken);
        const restarted = await roundPlayer(profile);
        assert.equal((await restarted.play()).stationId, three);
    }
});

test('Repeat album loops the chosen order until turned off, including with a queue at the boundary', async () => {
    for (const shuffle of [false, true]) {
        const s = await roundPlayer({ reads: 0 });
        const album = albumFixture(s);
        s.save({ name: 'Trip', ids: ['a', 'b', 'c'], weights: { a: 2 }, smart: { preload: true } });
        const next = (await s.play()).shuffleMix.stationOrder[1];
        const repeat = enabled => s.invoke('CONTENT:REPEAT_ALBUM', 'AL:42', enabled);
        assert.equal(repeat(true), false);
        await album.play(shuffle ? 0 : 4, shuffle, shuffle);
        const first = s.getCurrentState();
        assert.equal(first.albumRepeat, shuffle);
        assert.equal(s.invoke('CONTENT:REPEAT_ALBUM', 'AL:23', true), false);
        assert.equal(repeat('yes'), false);
        if (!shuffle) assert.equal(repeat(true), true);
        assert.equal(s.getCurrentState().playbackGeneration, first.playbackGeneration);
        const order = [];
        for (let turn = 0; turn < 20; turn++) {
            const current = s.getCurrentState();
            assert.equal(current.albumRepeat, turn < 11);
            if (turn < 10) order.push(current.albumIndex);
            else assert.equal(current.albumIndex, order[turn - 10]);
            if (turn === 9) editQueue(s, 'add', 'TR:99');
            if (turn === 10) assert.equal(repeat(false), true);
            await album.end();
            if (turn === 9) {
                assert.equal(s.getCurrentState().trackToken, 'TR:99');
                assert.equal(s.getCurrentState().repeatAlbumId, 'AL:42');
                await album.end();
            }
        }
        assert.equal(s.getCurrentState().stationId, next);
        assert.equal(s.getCurrentState().repeatAlbumId, null);
        assert.equal(s.progress('Trip').completed, 1);
    }
});

for (const queued of [false, true]) {
    test(`Play after a failed final ${queued ? 'queue' : 'album'} end report respects the after-playback choice`, async () => {
        for (const choice of ['stop', 'return']) {
            const s = choice === 'return' ? await roundPlayer({ reads: 0 }) : catalogPlayer({ getAfterPlayback: () => choice });
            let nextStation;
            if (choice === 'return') {
                s.save({ name: 'Trip', ids: ['a', 'b', 'c'], weights: { a: 2 }, smart: { preload: true } });
                nextStation = (await s.play()).shuffleMix.stationOrder[1];
            }
            const album = albumFixture(s);
            await album.play(4);
            for (let i = 0; i < 9; i++) await album.end();
            assert.equal(s.getCurrentState().trackToken, 'TR:4');
            if (queued) {
                editQueue(s, 'add', 'TR:99');
                await album.end();
                assert.equal(s.getCurrentState().trackToken, 'TR:99');
            }
            // Pandora may have advanced before the reply was lost. Do not
            // send the same end again or start radio without an explicit Play.
            const request = album.transport.request;
            let attempts = 0;
            album.transport.request = async (path, body) => {
                if (path === '/v1/event/ended' && ++attempts === 1) throw new Error('Connection dropped');
                return request(path, body);
            };
            await album.end();
            assert.equal(s.getCurrentState().isPlaying, false);
            assert.equal(s.getCurrentState().trackEnded, true);
            assert.equal(s.getCurrentState().stationId, null);
            assert.equal((await s.command('play')).success, true);
            assert.equal(attempts, 1);
            const resumed = s.getCurrentState();
            assert.equal(resumed.isPlaying, true);
            if (choice === 'return') {
                assert.equal(resumed.stationId, nextStation);
                s.invoke('PLAYER:HEARD', resumed);
                assert.equal(s.progress('Trip').completed, 1);
            } else {
                assert.equal(resumed.trackToken, queued ? 'TR:99' : 'TR:5');
            }
        }
    });
}

test('turning repeat off between passes cancels the loop while Up next finishes', async () => {
    const s = catalogPlayer({ getAfterPlayback: () => 'stop' });
    const album = albumFixture(s);
    await album.play(4, false, true);
    for (let i = 0; i < 9; i++) await album.end();
    assert.equal(s.getCurrentState().catalogCanSkip, true);
    editQueue(s, 'add', 'TR:99');
    await album.end();
    assert.equal(s.getCurrentState().trackToken, 'TR:99');
    assert.equal(s.handlers.get('CONTENT:REPEAT_ALBUM')({ sender: s.window.webContents }, 'AL:42', false), true);
    assert.equal(s.getCurrentState().catalogCanSkip, false);
    await album.end();
    assert.equal(s.getCurrentState().trackEnded, true);
    assert.equal(s.getCurrentState().trackToken, 'TR:99');
});

test('song radio uses the final song of the chosen pass', async () => {
    const s = catalogPlayer({ getAfterPlayback: () => 'radio', getRememberedShuffle: () => null });
    const album = albumFixture(s);
    const radio = [];
    s.api.createStation = async id => { radio.push(id); return { stationId: 'radio' }; };
    s.api.getStations = async () => [{ stationId: 'radio' }];
    await album.play(4);
    for (let i = 0; i < 9; i++) await album.end();
    assert.deepEqual(radio, []);
    await album.end();
    assert.deepEqual(radio, ['TR:4']);
    assert.equal(s.getCurrentState().stationId, 'radio');
});

test('a late album read cannot cross sign-out', async () => {
    const s = catalogPlayer();
    const pending = Promise.withResolvers();
    s.api.catalog.album = () => pending.promise;
    const read = s.handlers.get('CONTENT:CATALOG_ALBUM')({ sender: s.window.webContents }, 'AL:42');
    await s.handlers.get('AUTH:LOGOUT')();
    pending.resolve({ id: 'AL:42' });
    assert.equal(await read, null);
});

test('selecting a repeated recording keeps the chosen album slot even when Pandora starts its first copy', async () => {
    const s = catalogPlayer({ getAfterPlayback: () => 'stop' });
    const album = albumFixture(s, { duplicate: true });
    await album.play(4);
    assert.equal(s.getCurrentState().trackToken, 'TR:2');
    for (const index of [4, 5, 6, 7, 8, 9, 0, 1, 2, 3]) {
        assert.equal(s.getCurrentState().albumIndex, index);
        await album.end();
    }
    assert.equal(s.getCurrentState().trackEnded, true);
});

test('a failed wrap retries only the missing recording, and transport follows the rotated order', async () => {
    const s = catalogPlayer({ getAfterPlayback: () => 'stop' });
    const album = albumFixture(s);
    await album.play(9);
    const request = album.transport.request;
    album.transport.request = async (path, body) => {
        if (body.itemId === 'TR:1') return { errorString: 'NO_ENTITLEMENTS' };
        return request(path, body);
    };
    await album.end();
    assert.equal(s.getCurrentState().isPlaying, false);
    album.transport.request = request;
    await s.command('play');
    assert.equal(s.getCurrentState().albumIndex, 0);
    assert.equal(album.events.filter(([path]) => path.endsWith('/ended')).length, 1);
    await s.command('prev', s.position(1));
    assert.equal(s.getCurrentState().albumIndex, 9);
    await s.command('next', s.position(5));
    assert.equal(s.getCurrentState().albumIndex, 0);
    await s.command('pause', s.position(37));
    await s.command('play');
    assert.equal(s.getCurrentState().albumIndex, 0);
    for (let i = 0; i < 9; i++) await album.end();
    assert.equal(s.getCurrentState().albumIndex, 8);
    assert.equal(s.getCurrentState().trackEnded, true);
    await s.command('play');
    assert.equal(s.getCurrentState().albumIndex, 9);
});

test('saved rounds keep unfinished stations across preloads, natural ends, skips and restarts', async () => {
    const profile = { reads: 0 };
    const s = await roundPlayer(profile);
    s.save({ name: 'Trip', ids: ['a', 'b', 'c', 'd'], smart: { preload: true } });
    const first = await s.play();
    const [one, two, three, four] = first.shuffleMix.stationOrder;
    const candidate = await s.invoke('PLAYER:PREPARE_MIX', { ...first, remaining: 120 });
    assert.equal(candidate.stationId, two);
    s.invoke('PLAYER:MIX_BUFFER', candidate.id, true);
    assert.equal(s.progress('Trip').completed, 0);
    assert.equal(s.progress('Trip').stationId, one);
    const end = { ...first, natural: true };
    await s.command('next', end);
    await s.command('next', end);
    const second = s.getCurrentState();
    assert.equal(second.stationId, two);
    assert.equal(second.trackToken, candidate.trackToken);
    assert.equal(profile.reads, 2, 'natural end used the prepared song once');
    s.invoke('PLAYER:HEARD', second);
    await s.pausePlayer();
    assert.equal(s.progress('Trip').completed, 1);
    assert.doesNotMatch(profile.json, /stream-|fixture\.invalid/);

    const restarted = await roundPlayer(profile);
    await restarted.invoke('CONTENT:PLAY_LAST_SHUFFLE');
    const resumed = restarted.getCurrentState();
    assert.equal(resumed.stationId, two);
    assert.notEqual(resumed.trackToken, second.trackToken);
    assert.equal(resumed.shuffleMix.stationOrder[1], three);
    await restarted.command('next', restarted.position(5));
    assert.equal(restarted.progress('Trip').completed, 2);
    const again = await roundPlayer(profile);
    assert.equal((await again.play()).stationId, three);
    await again.command('next', { ...again.position(180), natural: true });
    assert.equal(again.getCurrentState().stationId, four);
    assert.equal(again.progress('Trip').completed, 3);
    await again.command('next', { ...again.position(180), natural: true });
    assert.equal(again.progress('Trip').completed, 0);
    assert.ok([one, two].includes(again.getCurrentState().stationId), 'spacing survives a round boundary');
});

test('Home previews the saved turn and distinct upcoming stations without drawing or loading a song', async () => {
    const ids = ['a', 'b', 'c', 'd', 'e'];
    for (const { remaining, completed = [], next, weights, snoozes, expected } of [
        { remaining: ['e', 'd', 'a', 'b', 'c'], expected: ['e', 'd', 'a', 'b'] },
        { remaining: ['b', 'b', 'c', 'b', 'e', 'd', 'a'], weights: { b: 3 }, expected: ['b', 'c', 'e', 'd'] },
        { remaining: ['e'], completed: ['a', 'b', 'c', 'd'], next: ['b', 'e', 'c', 'd', 'a'],
            expected: ['e', 'a', 'd', 'c'] },
        { remaining: ['e', 'd', 'b', 'c', 'a'], snoozes: { d: 0 }, expected: ['e', 'b', 'c', 'a'] }
    ]) {
        const profile = { reads: 0, json: JSON.stringify({
            mode: 'custom', ids, activePreset: 'Trip', lastShuffle: 'preset:Trip',
            presets: [{ name: 'Trip', ids, weights, snoozes }, { name: 'Other', ids, rememberProgress: false }],
            rounds: [{ name: 'Trip', completed, remaining, recent: [], next },
                { name: 'Other', completed: [], remaining: ids, recent: [] }]
        }) };
        const s = await roundPlayer(profile);
        const original = profile.json;
        for (let i = 0; i < 2; i++) {
            const settings = s.invoke('MIX:GET');
            assert.deepEqual(Array.from(settings.presets[0].stationOrder), expected);
            assert.equal(settings.presets[1].stationOrder, undefined);
            assert.equal(settings.rounds, undefined);
            assert.equal(profile.reads, 0);
            assert.equal(profile.json, original);
        }
        await s.invoke('CONTENT:PLAY_LAST_SHUFFLE');
        assert.deepEqual(Array.from(s.getCurrentState().shuffleMix.stationOrder), expected);
    }
});

test('a snoozed station does not discard next-round covers or change the next draw on restart', async () => {
    for (const weights of [undefined, { b: 2, d: 3 }]) {
        const profile = { reads: 0 };
        const s = await roundPlayer(profile);
        const preset = { name: 'Trip', ids: ['a', 'b', 'c', 'd', 'e'], snoozes: { d: 0 }, weights };
        s.save(preset);
        let live = await s.play();
        const turns = weights ? 5 : 4;
        for (let i = 1; i < turns; i++) {
            await s.command('next', { ...s.position(180), natural: true });
            live = s.getCurrentState();
            s.invoke('PLAYER:HEARD', live);
        }
        assert.equal(s.progress('Trip').completed, turns - 1);
        const expected = Array.from(live.shuffleMix.stationOrder);
        assert.equal(expected.length, 4);
        assert.ok(!expected.includes('d'));
        s.save({ ...preset, smart: { preload: true } });
        const restarted = await roundPlayer(profile);
        const idle = restarted.invoke('MIX:GET').presets[0];
        assert.deepEqual(Array.from(idle.stationOrder), expected);
        assert.deepEqual(Array.from((await restarted.play()).shuffleMix.stationOrder), expected);
        await restarted.command('next', { ...restarted.position(180), natural: true });
        assert.equal(restarted.getCurrentState().stationId, expected[1]);
        assert.equal(restarted.progress('Trip').completed, 0);
        assert.equal(restarted.progress('Trip').total, turns);
    }
});

test('Save and play keeps the live song and replaces only a snoozed next turn', async () => {
    for (const rememberProgress of [true, false]) {
        const profile = { reads: 0 };
        const s = await roundPlayer(profile);
        const preset = { name: 'Trip', ids: ['a', 'b', 'c', 'd'], weights: { a: 2 },
            smart: { preload: true, preferUnrated: true }, rememberProgress };
        s.save(preset);
        const first = await s.play();
        const prepare = () => s.invoke('PLAYER:PREPARE_MIX', { ...first, remaining: 120 });
        const ready = await prepare();
        s.invoke('PLAYER:MIX_BUFFER', ready.id, true);
        const saveAndPlay = async edit => {
            s.save({ ...preset, ...edit });
            await s.invoke('CONTENT:PLAY_SHUFFLE', preset.name);
            assert.equal(s.getCurrentState().trackToken, first.trackToken);
            assert.equal(s.getCurrentState().playbackGeneration, first.playbackGeneration);
        };
        await saveAndPlay();
        assert.deepEqual(s.getCurrentState().shuffleMix.stationOrder, first.shuffleMix.stationOrder);
        assert.equal(await prepare(), null, 'the ready song still occupies the preload slot');
        assert.equal(profile.reads, 2);
        await saveAndPlay({ snoozes: { [ready.stationId]: 0 } });
        const next = await prepare();
        assert.notEqual(next.stationId, ready.stationId);
        s.invoke('PLAYER:MIX_BUFFER', next.id, true);
        await s.command('next', { ...first, natural: true });
        const second = s.getCurrentState();
        assert.equal(second.trackToken, next.trackToken);
        assert.equal(s.progress('Trip').completed, 1);
        assert.equal(profile.reads, 3);
        s.invoke('PLAYER:HEARD', second);
        await s.pausePlayer();
        s.save({ ...preset, snoozes: { [second.stationId]: 0 } });
        await s.invoke('CONTENT:PLAY_SHUFFLE', preset.name);
        assert.equal(s.getCurrentState().isPlaying, true);
        assert.equal(s.getCurrentState().trackToken, second.trackToken);
        assert.equal(profile.reads, 3);
        s.save({ ...preset, weights: { b: 3 } });
        await s.invoke('CONTENT:PLAY_SHUFFLE', preset.name);
        assert.notEqual(s.getCurrentState().trackToken, second.trackToken);
        assert.deepEqual(s.getCurrentState().shuffleMix.weights, { b: 3 });
    }
});

test('Confirm restart starts a fresh round immediately, checkpoints it and ignores the previous ending', async () => {
    for (const preload of [false, true]) for (const weighted of [false, true]) {
        const profile = { reads: 0 };
        const s = await roundPlayer(profile);
        const preset = { name: 'Trip', ids: ['a', 'b', 'c', 'd'], smart: { preload },
            ...(weighted && { weights: { a: 2 } }) };
        s.save(preset);
        await s.command('next', { ...await s.play(), natural: true });
        const old = s.getCurrentState();
        s.invoke('PLAYER:HEARD', old);
        assert.equal(s.progress('Trip').completed, 1);
        if (preload) {
            const ready = await s.invoke('PLAYER:PREPARE_MIX', { ...old, remaining: 120 });
            s.invoke('PLAYER:MIX_BUFFER', ready.id, true);
        } else await s.pausePlayer();
        const reset = { ...preset, resetRound: true };
        profile.failSave = true;
        assert.equal(s.invoke('MIX:SAVE', { mode: 'custom', activePreset: preset.name,
            ids: preset.ids, presets: [reset] }), false);
        assert.equal(s.getCurrentState().trackToken, old.trackToken);
        assert.equal(s.progress('Trip').completed, 1);
        profile.failSave = false;
        s.save(reset);
        assert.equal(s.progress('Trip').completed, 0);
        assert.equal(s.progress('Trip').total, weighted ? 5 : 4);
        await tick();
        const fresh = s.getCurrentState();
        assert.equal(fresh.isPlaying, true);
        assert.notEqual(fresh.trackToken, old.trackToken);
        assert.equal(fresh.playbackGeneration, old.playbackGeneration + 1);
        await s.command('next', { ...old, natural: true });
        assert.equal(s.getCurrentState().trackToken, fresh.trackToken);
        s.invoke('PLAYER:HEARD', fresh);
        const ready = await s.invoke('PLAYER:PREPARE_MIX', { ...fresh, remaining: 120 });
        if (preload) s.invoke('PLAYER:MIX_BUFFER', ready.id, true);
        await s.command('next', { ...fresh, natural: true });
        const second = s.getCurrentState();
        if (preload) assert.equal(second.trackToken, ready.trackToken);
        assert.equal(s.progress('Trip').completed, 1);
        const reopened = await roundPlayer(profile);
        assert.equal((await reopened.play()).stationId, second.stationId);
        assert.equal(reopened.progress('Trip').completed, 1);
    }
});

test('weights belong to the saved mix, reject invalid counts and survive a stale Home selection', async () => {
    const profile = { reads: 0 };
    const s = await roundPlayer(profile);
    const trip = { name: 'Trip', ids: ['a', 'b'], weights: { b: 2 } };
    s.save(trip);
    const original = profile.json;
    const save = (weights, selectOnly = false) => s.invoke('MIX:SAVE', {
        mode: 'custom', ids: trip.ids, activePreset: trip.name, presets: [{ ...trip, weights }], selectOnly
    });
    for (const value of [null, [], true, new Map(), { a: 0 }, { a: '2' }, { a: 2.5 }, { b: 4 }, { c: 2 }]) {
        assert.equal(save(value), false);
        assert.equal(profile.json, original);
    }
    assert.equal(save({ a: 3 }, true), true);
    assert.deepEqual(s.invoke('MIX:GET').presets[0].weights, trip.weights);
    assert.deepEqual((await s.play()).shuffleMix.weights, trip.weights);
    assert.equal(s.progress('Trip').total, 3);
});

test('Save keeps removed stations asleep in the playing mix and never strands a round with only new stations awake', async () => {
    for (const preload of [true, false]) {
        const profile = { reads: 0 };
        const s = await roundPlayer(profile);
        const pair = { name: 'Drive', ids: ['a', 'b'], weights: { a: 3 }, smart: { preload } };
        s.save({ ...pair, snoozes: { b: 0 } });
        const first = await s.play();
        s.save({ ...pair, ids: ['a'] });
        assert.equal(JSON.parse(profile.json).presets[0].snoozes, undefined);
        assert.equal(await s.invoke('PLAYER:PREPARE_MIX', { ...first, remaining: 60 }), null);
        await s.command('next', { ...first, natural: true });
        const current = s.getCurrentState();
        assert.equal(current.stationId, 'a');
        assert.deepEqual(Array.from(current.shuffleMix.stationOrder), ['a']);

        s.save({ ...pair, ids: ['a', 'b', 'c'], snoozes: { a: 0, b: 0 } });
        assert.equal(s.getCurrentState().trackToken, current.trackToken);
        const ready = await s.invoke('PLAYER:PREPARE_MIX', { ...current, remaining: 60 });
        if (preload) {
            assert.equal(ready.stationId, 'c');
            assert.equal(s.invoke('PLAYER:MIX_BUFFER', ready.id, true), true);
        }
        await s.command('next', { ...current, natural: true });
        assert.equal(s.getCurrentState().isPlaying, true);
        assert.equal(s.getCurrentState().stationId, 'c');
        if (preload) assert.equal(s.getCurrentState().trackToken, ready.trackToken);
        const reopened = await roundPlayer(profile);
        assert.equal((await reopened.play()).stationId, 'c');
    }
});

test('a song that already started separates the previous station from its preload even when snoozed', async () => {
    const profile = { reads: 0 };
    const s = await roundPlayer(profile);
    const preset = { name: 'Road', ids: ['a', 'b', 'c'], smart: { preload: true } };
    s.save(preset);
    profile.json = JSON.stringify({ ...JSON.parse(profile.json), rounds: [
        { name: preset.name, completed: [], remaining: ['c', 'b', 'a'], recent: ['b'] }
    ] });
    const current = await s.play();
    const ready = await s.invoke('PLAYER:PREPARE_MIX', { ...current, remaining: 80 });
    assert.equal(s.invoke('PLAYER:MIX_BUFFER', ready.id, true), true);
    s.save({ ...preset, snoozes: { c: 0 } });
    await s.command('next', { ...current, natural: true });
    assert.equal(s.getCurrentState().trackToken, ready.trackToken);
    assert.equal(profile.reads, 2);
});

test('station snoozes are validated, scoped to the saved mix and survive a stale Home selection', async () => {
    const profile = { reads: 0 };
    const s = await roundPlayer(profile);
    const day = { name: 'Day', ids: ['a', 'b'], snoozes: { b: 0 } };
    const night = { ...day, name: 'Night', snoozes: { a: 0 } };
    s.save(day, [night]);
    const original = profile.json;
    for (const snoozes of [null, [], true, { a: -1 }, { a: '0' }, { a: Infinity }, { c: 0 }, { a: 0, b: 0 }]) {
        assert.equal(s.invoke('MIX:SAVE', {
            mode: 'custom', ids: day.ids, activePreset: day.name, presets: [{ ...day, snoozes }, night]
        }), false);
        assert.equal(profile.json, original);
    }
    assert.equal((await s.play()).stationId, 'a');
    await s.playStation('b');
    assert.equal(s.getCurrentState().stationId, 'b', 'individual playback stays available');
    s.save({ ...night, snoozes: {} }, [day], { selectOnly: true });
    assert.equal((await s.play()).stationId, 'b');
    assert.deepEqual(JSON.parse(profile.json).presets.map(p => p.snoozes), [day.snoozes, night.snoozes]);
});

test('a snoozed station that played after takeover spends its turn at the buffered natural ending', async () => {
    const profile = { reads: 0 };
    const s = await roundPlayer(profile);
    const preset = { name: 'Trip', ids: ['a', 'b', 'c', 'd'], smart: { preload: true } };
    s.save(preset);
    const read = s.api.getPlaylist;
    s.api.getPlaylist = async () => ({ tracks: [], streamConflict: true });
    const playing = s.play();
    await tick();
    s.api.getPlaylist = read;
    s.prompts[0].choose(true);
    const first = await playing;
    const ready = await s.invoke('PLAYER:PREPARE_MIX', { ...first, remaining: 180 });
    assert.equal(s.invoke('PLAYER:MIX_BUFFER', ready.id, true), true);
    s.save({ ...preset, snoozes: { [first.stationId]: 0 } });
    await s.command('next', { ...first, natural: true });
    assert.equal(s.getCurrentState().trackToken, ready.trackToken);
    s.save(preset);
    assert.equal(s.progress('Trip').completed, 1);
    assert.deepEqual(JSON.parse(profile.json).rounds[0].completed, [first.stationId]);
    assert.equal(s.started.length, 2);
});

test('snoozing the next station retires its pending or ready preload without cutting off the current song', async () => {
    for (const pending of [true, false]) {
        const profile = { reads: 0 };
        const s = await roundPlayer(profile);
        const preset = { name: 'Trip', ids: ['a', 'b', 'c', 'd'], smart: { preload: true } };
        s.save(preset);
        const first = await s.play();
        const [current, target, replacement] = first.shuffleMix.stationOrder;
        const gate = Promise.withResolvers();
        const getPlaylist = s.api.getPlaylist;
        s.api.getPlaylist = async () => { await gate.promise; return getPlaylist(); };
        const prepare = () => s.invoke('PLAYER:PREPARE_MIX', { ...first, remaining: 90 });
        const old = prepare();
        await tick();
        if (!pending) {
            gate.resolve();
            assert.equal(s.invoke('PLAYER:MIX_BUFFER', (await old).id, true), true);
        }
        s.save({ ...preset, snoozes: { [target]: 0 } });
        gate.resolve();
        if (pending) assert.equal((await old)?.trackToken, undefined);
        else assert.equal(s.invoke('PLAYER:MIX_BUFFER', (await old).id, true), false);
        const ready = await prepare();
        assert.equal(ready.stationId, replacement);
        assert.equal(s.invoke('PLAYER:MIX_BUFFER', ready.id, true), true);
        s.save({ ...preset, snoozes: { [current]: 0, [target]: 0 } });
        assert.equal(s.getCurrentState().trackToken, first.trackToken);
        assert.equal(s.getCurrentState().isPlaying, true);
        await s.command('next', { ...first, natural: true });
        assert.equal(s.getCurrentState().trackToken, ready.trackToken);
        s.save(preset);
        assert.equal(s.progress('Trip').completed, 1, 'only the station that played spent a turn');
        assert.ok(JSON.parse(profile.json).rounds[0].remaining.includes(target));
    }
});

test('waking a skipped station before the next song preserves the replacement across restarts', async () => {
    for (const preload of [false, true]) for (const weighted of [false, true]) {
        const profile = { reads: 0 };
        const s = await roundPlayer(profile);
        const trip = { name: 'Trip', ids: ['a', 'b', 'c', 'd', 'e'], smart: { preload },
            ...(weighted && { weights: { a: 2 } }) };
        s.save(trip);
        const remaining = ['b', 'c', 'd', 'e', ...(weighted ? ['a'] : [])];
        profile.json = JSON.stringify({ ...JSON.parse(profile.json), rounds: [
            { name: trip.name, completed: ['a'], remaining, recent: ['a'] }
        ] });
        const current = await s.play();
        assert.equal(current.stationId, 'b');
        s.save({ ...trip, snoozes: { c: 0 } });
        const next = await s.invoke('PLAYER:PREPARE_MIX', { ...current, remaining: 90 });
        if (preload) {
            assert.equal(next.stationId, 'd');
            s.invoke('PLAYER:MIX_BUFFER', next.id, true);
        }
        s.save(trip);
        assert.equal(s.getCurrentState().shuffleMix.stationOrder[1], 'd');
        assert.equal(s.progress('Trip').completed, 1);
        const reopened = await roundPlayer({ ...profile });
        const restored = await reopened.play();
        assert.equal(restored.stationId, 'b');
        assert.equal(restored.shuffleMix.stationOrder[1], 'd');
        await reopened.command('next', { ...restored, natural: true });
        assert.equal(reopened.getCurrentState().stationId, 'd');
        assert.equal(reopened.progress('Trip').completed, 2);
        await s.command('next', { ...current, natural: true });
        assert.equal(s.getCurrentState().stationId, 'd');
        if (preload) assert.equal(s.getCurrentState().trackToken, next.trackToken);
    }
});

test('weighted snoozes keep deferred turns through natural ends, restart and manual wake', async () => {
    for (const preload of [false, true]) {
        const profile = { reads: 0 };
        const s = await roundPlayer(profile);
        const pair = { name: 'Pair', ids: ['a', 'b'], weights: { a: 3, b: 2 }, smart: { preload } };
        s.save({ ...pair, snoozes: { b: 0 } });
        const first = await s.play();
        assert.equal(first.stationId, 'a');
        assert.equal(s.progress('Pair').total, 3);
        assert.equal(await s.invoke('PLAYER:PREPARE_MIX', { ...first, remaining: 90 }), null);
        const end = { ...first, natural: true, elapsed: 180 };
        await s.command('next', end);
        await s.command('next', end);
        assert.notEqual(s.getCurrentState().trackToken, first.trackToken);
        assert.equal(s.progress('Pair').completed, 1);

        const reopened = await roundPlayer(profile);
        assert.equal((await reopened.play()).stationId, 'a');
        assert.equal(reopened.progress('Pair').total, 3);
        reopened.save(pair);
        const played = [];
        for (let turn = 1; turn < 5; turn++) {
            const current = reopened.getCurrentState();
            played.push(current.stationId);
            assert.equal(reopened.progress('Pair').completed, turn);
            assert.equal(reopened.progress('Pair').total, 5);
            await reopened.command('next', { ...current, natural: true });
        }
        assert.deepEqual(played, ['a', 'b', 'a', 'b']);
        assert.equal(reopened.progress('Pair').completed, 0);
    }
});

test('waking a spent station keeps the next round’s eligible preloaded song', async () => {
    const s = await roundPlayer({ reads: 0 }, {
        Math: Object.assign(Object.create(Math), { random: () => 0 }), setTimeout, clearTimeout
    });
    const trip = { name: 'Trip', ids: ['a', 'b', 'c'], smart: { preload: true } };
    s.save(trip);
    const first = await s.play();
    for (let i = 0; i < 2; i++) await s.command('next', { ...s.getCurrentState(), natural: true });
    const last = s.getCurrentState();
    s.save({ ...trip, snoozes: { [first.stationId]: 0 } });
    const ready = await s.invoke('PLAYER:PREPARE_MIX', { ...last, remaining: 140 });
    assert.equal(s.invoke('PLAYER:MIX_BUFFER', ready.id, true), true);
    s.save(trip);
    await s.command('next', { ...last, natural: true });
    assert.equal(s.getCurrentState().trackToken, ready.trackToken);
    assert.equal(s.progress('Trip').completed, 0);
    assert.equal(s.progress('Trip').total, 3);
});

test('a snooze expiring during the wake callback can still preload before the song ends', async () => {
    let now = Date.now();
    const timers = new Map();
    const s = await roundPlayer({ reads: 0 }, {
        Date: class extends Date { static now() { return now; } },
        setTimeout(fn, ms) { timers.set(fn, ms); return fn; },
        clearTimeout(fn) { timers.delete(fn); }
    });
    const hour = 3600000;
    const until = now + hour;
    s.save({ name: 'Pair', ids: ['a', 'b'], smart: { preload: true }, snoozes: { b: until } });
    const current = await s.play();
    const wake = [...timers].find(([, ms]) => ms === hour)[0];
    // Fire a millisecond early and cross the deadline while publishing the update.
    now = until - 1;
    const send = s.window.webContents.send;
    s.window.webContents.send = (...args) => { send(...args); now = until; };
    wake();
    const retry = [...timers].find(([, ms]) => ms === 1)?.[0];
    assert.ok(retry);
    retry();
    assert.equal(s.getCurrentState().shuffleMix.canPreload, true);
    assert.equal(s.getCurrentState().shuffleMix.snoozes, undefined);
    const ready = await s.invoke('PLAYER:PREPARE_MIX', { ...current, remaining: 60 });
    assert.equal(ready.stationId, 'b');
    s.invoke('PLAYER:MIX_BUFFER', ready.id, true);
    await s.command('next', { ...current, natural: true });
    assert.equal(s.getCurrentState().trackToken, ready.trackToken);
});

test('the next snooze timer updates the live mix and is cancelled on individual station playback', async () => {
    let now = Date.now();
    const timers = new Map();
    const s = await roundPlayer({ reads: 0 }, {
        Date: class extends Date { static now() { return now; } },
        setTimeout(fn, delay) { timers.set(fn, delay); return fn; },
        clearTimeout(fn) { timers.delete(fn); }
    });
    const timerFor = delay => [...timers].find(([, ms]) => ms === delay)?.[0];
    const hour = 3600000;
    s.save({ name: 'Trip', ids: ['a', 'b', 'c', 'd'], smart: { preload: true },
        snoozes: { b: now + hour, c: now + 6 * hour, d: 0 } });
    const first = await s.play();
    assert.equal(first.stationId, 'a');
    assert.equal(first.shuffleMix.canPreload, false);
    const wake = timerFor(hour);
    assert.ok(wake);
    now += hour;
    wake();
    const live = s.messages.at(-1).data.shuffleMix;
    assert.equal(live.canPreload, true);
    assert.deepEqual(Array.from(live.stationOrder), ['a', 'b']);
    assert.equal(s.getCurrentState().trackToken, first.trackToken);
    const later = timerFor(5 * hour);
    assert.ok(later);
    await s.playStation('d');
    assert.equal(timers.has(later), false);
    const count = s.messages.length;
    now += 5 * hour;
    later();
    assert.equal(s.messages.length, count, 'a stale timer cannot publish the old mix');
});

test('a delayed wake before or during a weighted refill plays the station recorded in the checkpoint', async t => {
    let now = Date.now();
    t.mock.method(Date, 'now', () => now);
    for (const preload of [false, true]) for (const timing of ['before', 'during', 'failed', 'paused']) {
        const profile = { reads: 0 };
        const s = await roundPlayer(profile);
        s.save({ name: 'Pair', ids: ['a', 'b'], smart: { preload }, weights: { a: 2 }, snoozes: { b: now + 3600000 } });
        const start = await s.play();
        const gate = Promise.withResolvers();
        const playlist = s.api.getPlaylist;
        s.api.getPlaylist = async id => {
            if (id === 'a') {
                await gate.promise;
                if (timing === 'failed') return { tracks: [], error: 'Offline' };
            }
            return playlist();
        };
        if (timing === 'before') now += 3600000;
        const end = s.command('next', { ...start, natural: true, elapsed: 180 });
        await tick();
        if (timing === 'paused') await s.pausePlayer();
        if (timing !== 'before') now += 3600000;
        gate.resolve();
        await end;
        if (timing === 'paused') {
            assert.equal(s.getCurrentState().isPlaying, false);
            await s.resumePlayer();
        }
        assert.equal(s.getCurrentState().stationId, 'b');
        assert.equal(s.getCurrentState().isPlaying, true);
        assert.equal(s.progress('Pair').stationId, 'b');
        assert.equal(s.progress('Pair').completed, 1);
        const again = await roundPlayer(profile);
        assert.equal((await again.play()).stationId, 'b');
    }
});

test('a natural end checks expired snoozes even before a delayed timer can run', async () => {
    let now = Date.now();
    const profile = { reads: 0 };
    const s = await roundPlayer(profile, {
        Date: class extends Date { static now() { return now; } }, setTimeout, clearTimeout
    });
    const wake = now + 3600000;
    s.save({ name: 'Trip', ids: ['a', 'b', 'c', 'd', 'e'], weights: { a: 3 },
        smart: { preload: true }, snoozes: { a: wake } });
    const first = await s.play();
    assert.equal(s.progress('Trip').total, 4);
    now = wake - 1000;
    const ready = await s.invoke('PLAYER:PREPARE_MIX', { ...first, remaining: 30 });
    assert.equal(s.invoke('PLAYER:MIX_BUFFER', ready.id, true), true);
    now = wake;
    await s.command('next', { ...first, natural: true });
    assert.equal(s.getCurrentState().trackToken, ready.trackToken);
    assert.equal(s.progress('Trip').total, 7);
    assert.equal(s.progress('Trip').completed, 1);
    const heard = [first.stationId, ready.stationId];
    for (let i = 2; i < 7; i++) {
        await s.command('next', { ...s.getCurrentState(), natural: true });
        heard.push(s.getCurrentState().stationId);
    }
    assert.deepEqual(heard.sort(), ['a', 'a', 'a', 'b', 'c', 'd', 'e']);
});

test('changing weights preserves completed and unfinished turns without replacing the playing round', async () => {
    const profile = { reads: 0 };
    const s = await roundPlayer(profile);
    const trip = { name: 'Trip', ids: ['a', 'b', 'c', 'd'], smart: { preload: true } };
    s.save(trip);
    const [first, current, next] = (await s.play()).shuffleMix.stationOrder;
    await s.skipTrack();
    const prepared = await s.invoke('PLAYER:PREPARE_MIX', { ...s.getCurrentState(), remaining: 90 });
    assert.equal(s.invoke('PLAYER:MIX_BUFFER', prepared.id, true), true);
    const edited = { ...trip, name: 'Road', weights: { [first]: 3, [current]: 2 } };
    s.save(edited, [], { renamedFrom: trip.name });
    assert.equal(s.getCurrentState().shuffleMix.weights, undefined);
    assert.equal(s.progress('Road').stationId, current);
    assert.equal(s.progress('Road').completed, 1);
    assert.equal(s.progress('Road').total, 7);
    await s.command('next', { ...s.position(180), natural: true });
    assert.equal(s.getCurrentState().trackToken, prepared.trackToken);
    assert.equal(s.progress('Road').completed, 2);
    const restarted = await roundPlayer(profile);
    assert.equal((await restarted.play()).stationId, next);
    assert.deepEqual(JSON.parse(profile.json).rounds[0].remaining.sort(),
        [...trip.ids, first].sort());
    restarted.save({ ...trip, name: 'Road' });
    assert.equal(restarted.progress('Road').total, 4);
    assert.equal(restarted.progress('Road').completed, 2);
    assert.equal(restarted.progress('Road').stationId, next);
});

test('weighted rounds count each turn once across buffered endings, duplicate ends, skips and round boundaries', async () => {
    for (const preload of [false, true]) {
        const profile = { reads: 0 };
        const s = await roundPlayer(profile);
        const preset = { name: 'Trip', ids: ['a', 'b', 'c', 'd'], weights: { a: 3, b: 2 }, smart: { preload } };
        s.save(preset);
        let current = await s.play();
        for (let round = 0; round < 3; round++) {
            const heard = [];
            for (let turn = 0; turn < 7; turn++) {
                heard.push(current.stationId);
                const reads = profile.reads;
                const ready = await s.invoke('PLAYER:PREPARE_MIX', { ...current, remaining: 120 });
                if (preload) {
                    assert.equal(ready.stationId, current.shuffleMix.stationOrder[1]);
                    assert.equal(s.invoke('PLAYER:MIX_BUFFER', ready.id, true), true);
                } else assert.equal(ready, null);
                assert.equal(profile.reads, reads + Number(preload));
                const progress = s.progress('Trip');
                assert.equal(progress.total, 7);
                assert.equal(progress.completed, turn);
                assert.equal(progress.stationId, current.stationId);

                const natural = turn % 3 !== 1;
                const outgoing = { ...current, natural, elapsed: natural ? 180 : 5 };
                await s.command('next', outgoing);
                if (natural) await s.command('next', outgoing);
                current = s.getCurrentState();
                assert.equal(current.isPlaying, true);
                assert.notEqual(current.stationId, outgoing.stationId);
                assert.equal(profile.reads, reads + 1);
                if (preload) {
                    assert.equal(current.stationId, ready.stationId);
                    assert.equal(current.trackToken, ready.trackToken);
                    assert.equal(s.messages.at(-1).data.preparedId, ready.id);
                }
                s.invoke('PLAYER:HEARD', current);
            }
            assert.deepEqual(heard.sort(), ['a', 'a', 'a', 'b', 'b', 'c', 'd']);
            assert.equal(s.progress('Trip').completed, 0);
        }
    }
});

test('switching mixes and restarting restores the exact remaining weighted turns, including repeated stations', async () => {
    const profile = { reads: 0 };
    const s = await roundPlayer(profile);
    const day = { name: 'Day', ids: ['a', 'b', 'c'], weights: { a: 3, b: 2 }, smart: { preload: true } };
    const night = { name: 'Night', ids: ['a', 'd', 'e'], weights: { a: 2 } };
    s.save(day, [night]);
    await s.play();
    await s.command('next', s.position(5));
    const current = s.getCurrentState();
    const pending = JSON.parse(profile.json).rounds.find(r => r.name === day.name).remaining;
    assert.equal(pending.length, 5);
    const ready = await s.invoke('PLAYER:PREPARE_MIX', { ...current, remaining: 120 });
    assert.equal(s.invoke('PLAYER:MIX_BUFFER', ready.id, true), true);
    s.save(night, [day]);
    const other = await s.play();
    s.save(day, [night]);
    const reopened = await roundPlayer(profile);
    assert.equal(reopened.progress('Night').stationId, other.stationId);
    assert.equal(reopened.progress('Night').total, 4);
    const resumed = await reopened.play();
    assert.equal(resumed.stationId, current.stationId);
    assert.notEqual(resumed.trackToken, current.trackToken);
    assert.equal(pending[1], ready.stationId);
    for (const [index, expected] of pending.entries()) {
        assert.equal(reopened.getCurrentState().stationId, expected);
        assert.equal(reopened.progress('Day').completed, index + 1);
        await reopened.command('next', { ...reopened.position(180), natural: true });
    }
    assert.equal(reopened.progress('Day').completed, 0);
    assert.equal(reopened.progress('Night').completed, 0);
    assert.doesNotMatch(profile.json, /stream-|fixture\.invalid/);
});

test('a 3:1 weighted mix advances to a new song when consecutive turns share a station', async () => {
    const s = await roundPlayer({ reads: 0 });
    s.save({ name: 'Pair', ids: ['a', 'b'], weights: { a: 3 }, smart: { preload: true } });
    let current = await s.play();
    const heard = [];
    for (let turn = 0; turn < 4; turn++) {
        heard.push(current.stationId);
        const ready = await s.invoke('PLAYER:PREPARE_MIX', { ...current, remaining: 120 });
        if (ready) assert.equal(s.invoke('PLAYER:MIX_BUFFER', ready.id, true), true);
        const end = { ...current, natural: true, elapsed: 180 };
        await s.command('next', end);
        await s.command('next', end);
        current = s.getCurrentState();
        assert.equal(current.isPlaying, true);
        assert.notEqual(current.trackToken, end.trackToken);
        if (current.stationId === end.stationId) assert.equal(ready, null);
        else assert.equal(current.trackToken, ready.trackToken);
        assert.equal(s.progress('Pair').completed, (turn + 1) % 4);
    }
    assert.deepEqual(heard.sort(), ['a', 'a', 'a', 'b']);
});

test('a takeover while waiting for a repeated weighted turn consumes it once and preloads the next station', async () => {
    for (const natural of [true, false]) for (const decline of [true, false]) {
        const profile = { reads: 0 };
        const s = await roundPlayer(profile, {
            Math: Object.assign(Object.create(Math), { random: () => 0 }), setTimeout, clearTimeout
        });
        s.save({ name: 'Pair', ids: ['a', 'b'], weights: { a: 3 }, smart: { preload: true } });
        await s.play();
        await s.skipTrack();
        await s.skipTrack();
        const remaining = () => JSON.parse(profile.json).rounds[0].remaining;
        assert.deepEqual(remaining(), ['a', 'a']);
        const read = s.api.getPlaylist;
        s.api.getPlaylist = async () => ({ tracks: [], streamConflict: true });
        let pending = s.command('next', { ...s.position(180), natural });
        await tick();
        if (decline) {
            s.prompts[0].choose(false);
            await pending;
            assert.equal(s.getCurrentState().isPlaying, false);
            assert.equal(s.started.length, 3);
            pending = s.resumePlayer();
            await tick();
        }
        s.api.getPlaylist = read;
        s.prompts.at(-1).choose(true);
        await pending;
        assert.deepEqual(remaining(), ['a']);
        const current = s.getCurrentState();
        assert.equal(current.shuffleMix.canPreload, true);
        const ready = await s.invoke('PLAYER:PREPARE_MIX', { ...current, remaining: 120 });
        assert.equal(ready.stationId, 'b');
        assert.equal(s.invoke('PLAYER:MIX_BUFFER', ready.id, true), true);
        await s.command('next', { ...current, natural: true });
        assert.equal(s.getCurrentState().trackToken, ready.trackToken);
        assert.deepEqual(s.started.map(([id]) => id), ['a', 'b', 'a', 'a', 'b']);
        assert.equal(s.progress('Pair').completed, 0);
    }
});

test('a station waking during a weighted takeover gets its turn even if the old refill was already requested', async () => {
    const s = await roundPlayer({ reads: 0 });
    const preset = { name: 'Pair', ids: ['a', 'b'], weights: { a: 3 }, smart: { preload: true } };
    s.save({ ...preset, snoozes: { b: 0 } });
    const first = await s.play();
    const read = s.api.getPlaylist;
    s.api.getPlaylist = async () => ({ tracks: [], streamConflict: true });
    const ending = s.command('next', { ...first, natural: true });
    await tick();
    const gate = Promise.withResolvers();
    s.api.getPlaylist = async id => {
        if (id === 'a') await gate.promise;
        return read(id);
    };
    s.prompts[0].choose(true);
    await tick();
    s.save(preset);
    gate.resolve();
    await ending;
    assert.deepEqual(s.started.map(([id]) => id), ['a', 'b']);
    assert.equal(s.progress('Pair').completed, 1);
    assert.equal(s.progress('Pair').stationId, 'b');
});

test('a failed refill between consecutive weighted turns leaves the unheard turn available on Play and restart', async () => {
    const profile = { reads: 0 };
    const s = await roundPlayer(profile);
    s.save({ name: 'Pair', ids: ['a', 'b'], weights: { a: 3 }, smart: { preload: true } });
    await s.play();
    const pending = () => JSON.parse(profile.json).rounds[0].remaining;
    // Every 3:1 order contains two consecutive turns at station A.
    for (let i = 0; i < 2 && pending()[1] !== pending()[0]; i++) await s.skipTrack();
    assert.deepEqual(pending().slice(0, 2), ['a', 'a']);
    const remaining = pending().slice(1);
    const getPlaylist = s.api.getPlaylist;
    s.api.getPlaylist = async () => ({ error: 'Offline', tracks: [] });
    await s.command('next', { ...s.position(180), natural: true });
    assert.equal(s.getCurrentState().isPlaying, false);
    assert.deepEqual(pending(), remaining);

    const reopened = await roundPlayer({ ...profile });
    assert.equal((await reopened.play()).stationId, 'a');
    assert.equal(reopened.progress('Pair').completed, 4 - remaining.length);
    s.api.getPlaylist = getPlaylist;
    await s.resumePlayer();
    assert.equal(s.getCurrentState().isPlaying, true);
    assert.equal(s.getCurrentState().stationId, 'a');
    assert.deepEqual(pending(), remaining);
});

test('an end during a pending Next saves the finished weighted turn before the refill resolves', async () => {
    for (const preload of [true, false]) {
        const profile = { reads: 0 };
        const s = await roundPlayer(profile);
        s.save({ name: 'Pair', ids: ['a', 'b'], weights: { a: 3 }, smart: { preload } });
        await s.play();
        const pending = () => JSON.parse(profile.json).rounds[0].remaining;
        for (let i = 0; i < 2 && pending()[1] !== pending()[0]; i++) await s.skipTrack();
        assert.deepEqual(pending().slice(0, 2), ['a', 'a']);
        const before = pending();
        const gate = Promise.withResolvers();
        const getPlaylist = s.api.getPlaylist;
        s.api.getPlaylist = async () => { await gate.promise; return getPlaylist(); };
        const skip = s.command('next', s.position(179));
        await tick();
        assert.deepEqual(pending(), before, 'Next alone has not finished this song');
        const end = { ...s.position(180), natural: true };
        const finished = s.command('next', end);
        const duplicate = s.command('next', end);
        await tick();
        const snapshot = { ...profile };
        gate.resolve();
        await Promise.all([skip, finished, duplicate]);
        assert.deepEqual(pending(), before.slice(1), 'only one turn spent when the refill finishes');
        const reopened = await roundPlayer(snapshot);
        assert.equal((await reopened.play()).stationId, 'a');
        assert.deepEqual(JSON.parse(snapshot.json).rounds[0].remaining, before.slice(1));
    }
});

test('a 3× station available again on restart is spaced around the unfinished weighted round', async () => {
    for (const preload of [true, false]) {
        const profile = { reads: 0 };
        const s = await roundPlayer(profile);
        const ids = ['a', 'b', 'c', 'd', 'e'];
        s.save({ name: 'Trip', ids, weights: { a: 3 }, smart: { preload } });
        s.api.getStations = async () => ids.map(stationId => ({ stationId, canShuffleStation: stationId !== 'a' }));
        await s.loadStations();
        const first = await s.play();
        await s.command('next', { ...first, natural: true });
        const unfinished = s.getCurrentState().stationId;
        const reopened = await roundPlayer(profile);
        let current = await reopened.play();
        assert.equal(current.stationId, unfinished);
        const heard = [first.stationId, unfinished];
        for (let completed = 1; completed < 6; completed++) {
            assert.equal(reopened.progress('Trip').completed, completed);
            const ready = await reopened.invoke('PLAYER:PREPARE_MIX', { ...current, remaining: 120 });
            if (preload) {
                assert.ok(ready);
                assert.equal(reopened.invoke('PLAYER:MIX_BUFFER', ready.id, true), true);
            } else assert.equal(ready, null);
            await reopened.command('next', { ...current, natural: true });
            current = reopened.getCurrentState();
            if (preload) assert.equal(current.trackToken, ready.trackToken);
            assert.equal(current.stationId === 'a', completed % 2 === 1, 'alternate the three returning turns');
            heard.push(current.stationId);
        }
        assert.deepEqual([...heard].sort(), ['a', 'a', 'a', 'b', 'c', 'd', 'e']);
    }
});

test('a returning 3× station cannot displace a weighted preload in flight or ready at a natural ending', async () => {
    for (const pending of [true, false]) {
        const profile = { reads: 0 };
        const s = await roundPlayer(profile);
        const ids = ['a', 'b', 'c'];
        s.save({ name: 'Trip', ids, weights: { a: 3 }, smart: { preload: true } });
        const refresh = async hidden => {
            s.api.getStations = async () => ids.map(stationId => ({ stationId, canShuffleStation: stationId !== hidden }));
            await s.loadStations();
        };
        await refresh('a');
        const first = await s.play();
        const expected = first.shuffleMix.stationOrder[1];
        const gate = Promise.withResolvers();
        const getPlaylist = s.api.getPlaylist;
        s.api.getPlaylist = async () => { await gate.promise; return getPlaylist(); };
        const preparing = s.invoke('PLAYER:PREPARE_MIX', { ...first, remaining: 120 });
        await tick();
        if (pending) await refresh(null);
        gate.resolve();
        const ready = await preparing;
        assert.equal(ready?.stationId, expected);
        assert.equal(s.invoke('PLAYER:MIX_BUFFER', ready.id, true), true);
        if (!pending) await refresh(null);
        await s.command('next', { ...first, natural: true });
        assert.equal(s.getCurrentState().trackToken, ready.trackToken);
        assert.equal(profile.reads, 2);
        assert.equal(s.progress('Trip').completed, 1);
        assert.equal(s.progress('Trip').total, 5);
    }
});

test('renaming and retuning a saved mix replaces its preload without spending a turn', async () => {
    const profile = { reads: 0 };
    const s = await roundPlayer(profile);
    const preset = { name: 'Trip', ids: ['a', 'b', 'c', 'd'], smart: { preload: true } };
    s.save(preset);
    const first = await s.play();
    const [one, two, three, four] = first.shuffleMix.stationOrder;
    const prepare = () => s.invoke('PLAYER:PREPARE_MIX', { ...s.getCurrentState(), remaining: 120 });
    const old = await prepare();
    assert.equal(s.invoke('PLAYER:MIX_BUFFER', old.id, true), true);

    const writes = [];
    const setMode = s.api.setStationMode;
    s.api.setStationMode = async (id, mode, options) => {
        if (!options.onModeRequest()) return { success: false, modeRequestSent: false };
        writes.push([id, mode, options.background]);
        return setMode(id, mode);
    };
    s.save({ ...preset, name: 'Road', tuneMode: 'Energy Boost' }, [], { renamedFrom: preset.name });
    assert.equal(s.invoke('PLAYER:MIX_BUFFER', old.id, true), false);
    const fresh = await prepare();
    assert.deepEqual(writes, [[two, 1091989, true]]);
    assert.equal(fresh.stationId, two);
    assert.notEqual(fresh.trackToken, old.trackToken);
    assert.equal(s.invoke('PLAYER:MIX_BUFFER', fresh.id, true), true);
    assert.equal(s.progress('Road').stationId, one);
    assert.equal(s.progress('Road').completed, 0);
    assert.equal(s.getCurrentState().trackToken, first.trackToken);

    await s.command('next', { ...first, natural: true });
    assert.equal(s.getCurrentState().trackToken, fresh.trackToken);
    assert.equal(s.progress('Road').completed, 1);
    const reopened = await roundPlayer(profile);
    await reopened.invoke('CONTENT:PLAY_LAST_SHUFFLE');
    const resumed = reopened.getCurrentState();
    assert.equal(resumed.shuffleMix.name, 'Road');
    assert.equal(resumed.shuffleMix.tuneMode, 'Energy Boost');
    assert.deepEqual(Array.from(resumed.shuffleMix.stationOrder).slice(0, 3), [two, three, four]);
});

test('saved rounds retry an unavailable next station without losing a turn to a failed preload', async () => {
    const profile = { reads: 0 };
    const s = await roundPlayer(profile);
    s.save({ name: 'Trip', ids: ['a', 'b', 'c'], smart: { preload: true } });
    const first = await s.play();
    const [, next, last] = first.shuffleMix.stationOrder;
    s.api.getPlaylist = async () => ({ error: 'Offline', tracks: [] });
    await s.invoke('PLAYER:PREPARE_MIX', { ...first, remaining: 120 });
    assert.equal(s.progress('Trip').completed, 0);
    await s.command('next', { ...first, natural: true });
    assert.equal(s.getCurrentState().isPlaying, false);
    const restarted = await roundPlayer(profile);
    const resumed = await restarted.play();
    assert.equal(resumed.stationId, next);
    assert.equal(resumed.shuffleMix.stationOrder[1], last);
    assert.equal(restarted.progress('Trip').completed, 1);
});

test('saved rounds isolate mixes, follow renames and preserve unfinished turns through member changes', async () => {
    const profile = { reads: 0 };
    const s = await roundPlayer(profile);
    const first = { name: 'Day', ids: ['a', 'b', 'c', 'd'] };
    const other = { name: 'Night', ids: ['c', 'd', 'e'] };
    s.save(first, [other]);
    const [done, current, keep] = (await s.play()).shuffleMix.stationOrder;
    await s.skipTrack();
    s.save(other, [first]);
    const night = await s.play();
    const renamed = { name: 'Morning', ids: [done, current, keep, 'e'] };
    s.save(renamed, [other], { renamedFrom: first.name });
    const restarted = await roundPlayer(profile);
    assert.equal((await restarted.play()).stationId, current);
    assert.equal(restarted.progress('Morning').completed, 1);
    assert.equal(restarted.progress('Morning').total, 4);
    assert.equal(restarted.progress('Night').stationId, night.stationId);
    const remaining = [];
    for (let i = 0; i < 2; i++) {
        await restarted.skipTrack();
        remaining.push(restarted.getCurrentState().stationId);
    }
    assert.deepEqual(new Set(remaining), new Set([keep, 'e']));
});

test('saved rounds keep advancing when a completed station disappears from the collection', async () => {
    const profile = { reads: 0 };
    const s = await roundPlayer(profile);
    const ids = ['a', 'b', 'c', 'd', 'e'];
    s.save({ name: 'Trip', ids, smart: { preload: true } });
    const [done, current, next] = (await s.play()).shuffleMix.stationOrder;
    await s.skipTrack();
    assert.equal(s.getCurrentState().stationId, current);
    s.api.getStations = async () => ids.filter(id => id !== done).map(stationId => ({ stationId }));
    await s.loadStations();
    await s.command('next', { ...s.position(180), natural: true });
    assert.equal(s.getCurrentState().stationId, next);
    assert.equal(s.progress('Trip').stationId, next);
    assert.equal(s.progress('Trip').completed, 1);
    const reopened = await roundPlayer(profile);
    assert.equal((await reopened.play()).stationId, next);
    assert.equal(reopened.progress('Trip').completed, 2, 'the returning station already had its turn');
});

test('a temporarily unavailable station keeps its turn without replacing a buffered song', async () => {
    for (const missingAtStart of [false, true]) {
        const profile = { reads: 0 };
        const s = await roundPlayer(profile);
        const ids = ['a', 'b', 'c', 'd', 'e'];
        s.save({ name: 'Trip', ids, smart: { preload: true } });
        const refresh = async hidden => {
            s.api.getStations = async () => ids.map(stationId => ({ stationId, canShuffleStation: stationId !== hidden }));
            await s.loadStations();
        };
        if (missingAtStart) await refresh('e');
        const first = await s.play();
        const missing = missingAtStart ? 'e' : first.shuffleMix.stationOrder[3];
        if (!missingAtStart) await refresh(missing);
        const ready = await s.invoke('PLAYER:PREPARE_MIX', { ...first, remaining: 120 });
        assert.equal(s.invoke('PLAYER:MIX_BUFFER', ready.id, true), true);
        await refresh(null);
        await s.command('next', { ...first, natural: true, elapsed: 180 });
        assert.equal(s.getCurrentState().trackToken, ready.trackToken);
        assert.equal(s.progress('Trip').completed, 1);

        const reopened = await roundPlayer(profile);
        const resumed = await reopened.play();
        assert.equal(resumed.stationId, ready.stationId);
        assert.deepEqual(new Set([first.stationId, ...resumed.shuffleMix.stationOrder]), new Set(ids));
    }
});

test('losing a station during a natural handoff only completes the song that started', async () => {
    for (const paused of [false, true]) {
        const profile = { reads: 0 };
        const s = await roundPlayer(profile);
        const ids = ['a', 'b', 'c', 'd'];
        s.save({ name: 'Trip', ids, smart: { preload: true } });
        const first = await s.play();
        const [, target, replacement] = first.shuffleMix.stationOrder;
        const ready = await s.invoke('PLAYER:PREPARE_MIX', { ...first, remaining: 60 });
        assert.equal(s.invoke('PLAYER:MIX_BUFFER', ready.id, true), true);
        const outgoing = Promise.withResolvers();
        s.api.playbackPaused = () => outgoing.promise;
        const end = s.command('next', { ...first, natural: true, elapsed: 180 });
        await tick();
        const hideTarget = async () => {
            s.api.getStations = async () => ids.filter(id => id !== target).map(stationId => ({ stationId }));
            await s.loadStations();
        };
        if (paused) await s.pausePlayer();
        else await hideTarget();
        outgoing.resolve();
        await end;
        if (paused) {
            assert.equal(s.getCurrentState().stationId, target);
            assert.equal(s.getCurrentState().isPlaying, false);
            await hideTarget();
            await s.resumePlayer();
        }
        assert.equal(s.getCurrentState().stationId, replacement);
        const reopened = await roundPlayer(profile);
        assert.equal((await reopened.play()).stationId, replacement);
        assert.equal(reopened.progress('Trip').completed, 1);
    }
});

test('an empty collection during mode confirmation leaves the current round available to retry', async () => {
    const profile = { reads: 0 };
    const s = await roundPlayer(profile);
    const ids = ['a', 'b', 'c', 'd', 'e'];
    s.save({ name: 'Trip', ids, smart: { preload: true } });
    const first = await s.play();
    const ready = await s.invoke('PLAYER:PREPARE_MIX', { ...first, remaining: 60 });
    assert.equal(s.invoke('PLAYER:MIX_BUFFER', ready.id, true), true);
    const check = Promise.withResolvers();
    const modes = s.api.getStationModes;
    s.api.getStationModes = async id => { await check.promise; return modes(id); };
    const end = s.command('next', { ...first, natural: true, elapsed: 180 });
    await tick();
    const remaining = JSON.parse(profile.json).rounds[0].remaining;
    assert.equal(remaining[0], ready.stationId);
    s.api.getStations = async () => [];
    await s.loadStations();
    check.resolve();
    await end;
    assert.equal(s.getCurrentState().isPlaying, false);
    s.api.getStations = async () => ids.map(stationId => ({ stationId }));
    await s.loadStations();
    await s.resumePlayer();
    assert.deepEqual(Array.from(s.getCurrentState().shuffleMix.stationOrder), remaining);
    await s.command('next', { ...s.position(180), natural: true });
    assert.equal(s.getCurrentState().stationId, remaining[1]);
    assert.equal(s.progress('Trip').completed, 2);
});

test('saved rounds respect reset, opt-out and deletion even when reusing a preset name', async () => {
    const preset = { name: 'Trip', ids: ['a', 'b', 'c'] };
    for (const edit of [{ resetRound: true }, { rememberProgress: false }, { removedPresets: ['Trip'] }]) {
        const profile = { reads: 0 };
        const s = await roundPlayer(profile);
        s.save(preset);
        await s.play();
        await s.skipTrack();
        assert.equal(s.progress('Trip').completed, 1);
        if (edit.removedPresets) s.save(preset, [], edit);
        else s.save({ ...preset, ...edit });
        const restarted = await roundPlayer(profile);
        await restarted.play();
        assert.equal(restarted.progress('Trip')?.completed ?? 0, 0);
        await restarted.skipTrack();
        if (edit.rememberProgress === false) {
            const fresh = await roundPlayer(profile);
            assert.equal(fresh.progress('Trip')?.completed ?? 0, 0);
        } else assert.equal(restarted.progress('Trip').completed, 1);
    }
});

test('saved rounds do not advance twice on Previous or a detour through Up next', async () => {
    const s = await roundPlayer({ reads: 0 });
    s.save({ name: 'Trip', ids: ['a', 'b', 'c', 'd'] });
    const [one, two, three] = (await s.play()).shuffleMix.stationOrder;
    await s.skipTrack();
    const replay = radioReplay(s);
    const previous = replay.preparePrevious();
    assert.equal(await replay.play(previous.id), true);
    assert.equal(s.getCurrentState().shuffleMix.stationOrder[0], one);
    s.invoke('PLAYER:HEARD', s.getCurrentState());
    assert.equal(s.progress('Trip').stationId, two);
    assert.equal(s.progress('Trip').completed, 1);
    editQueue(s, 'add', 'TR:31');
    await s.command('next', { ...s.position(180), natural: true });
    assert.equal(s.getCurrentState().trackToken, 'TR:31');
    await s.command('next', { ...s.position(180), natural: true });
    assert.equal(s.getCurrentState().stationId, three);
    assert.equal(s.progress('Trip').completed, 2);
});

test('saved rounds distinguish an interrupted song from a completed turn when quitting during on-demand playback', async () => {
    for (const action of ['select', 'skip', 'end']) {
        const profile = { reads: 0 };
        const s = await roundPlayer(profile);
        s.save({ name: 'Trip', ids: ['a', 'b', 'c'] });
        const [current, next] = (await s.play()).shuffleMix.stationOrder;
        if (action === 'select') await s.select('catalog-track:TR:31');
        else {
            editQueue(s, 'add', 'TR:31');
            await s.command('next', { ...s.position(180), natural: action === 'end' });
        }
        assert.equal(s.getCurrentState().trackToken, 'TR:31');
        const restarted = await roundPlayer(profile);
        assert.equal((await restarted.play()).stationId, action === 'select' ? current : next, action);
        assert.equal(restarted.progress('Trip').completed, action === 'select' ? 0 : 1, action);
    }
});

test('saved rounds record an ending before a pending station or Up next lookup can replace the mix', async () => {
    for (const queue of [false, true]) {
        const profile = { reads: 0 };
        const s = await roundPlayer(profile);
        s.save({ name: 'Trip', ids: ['a', 'b', 'c'], smart: { preload: true } });
        const [current, next] = (await s.play()).shuffleMix.stationOrder;
        const lookup = Promise.withResolvers();
        let selection;
        if (queue) {
            editQueue(s, 'add', 'TR:31');
            s.api.catalog.selection = () => lookup.promise;
        } else {
            s.api.createStation = () => lookup.promise;
            selection = s.select('song-radio:TR:66');
        }
        assert.equal(s.progress('Trip').stationId, current);
        const end = s.command('next', { ...s.position(180), natural: true });
        await tick();
        assert.equal(s.getCurrentState().stationId, current);
        const restarted = await roundPlayer({ ...profile });
        assert.equal((await restarted.play()).stationId, next);
        lookup.resolve(queue ? { ids: ['TR:31'] } : { stationId: 'e' });
        await Promise.all([selection, end]);
        assert.equal(s.progress('Trip').stationId, next);
        assert.equal(s.progress('Trip').completed, 1);
    }
});

test('saved rounds honor a late natural end after Pause without starting audio before quit', async () => {
    const profile = { reads: 0 };
    const s = await roundPlayer(profile);
    s.save({ name: 'Trip', ids: ['a', 'b', 'c'], smart: { preload: true } });
    const first = await s.play();
    const prepared = await s.invoke('PLAYER:PREPARE_MIX', { ...first, remaining: 120 });
    s.invoke('PLAYER:MIX_BUFFER', prepared.id, true);
    const end = { ...s.position(180), natural: true };
    await s.command('pause', s.position(180));
    await s.command('next', { ...end, playbackGeneration: end.playbackGeneration - 1 });
    assert.equal(s.progress('Trip').completed, 0);
    await s.command('next', end);
    await s.command('next', end);
    assert.equal(s.getCurrentState().isPlaying, false);
    assert.equal(s.started.length, 1);
    const restarted = await roundPlayer(profile);
    const resumed = await restarted.play();
    assert.equal(resumed.stationId, prepared.stationId);
    assert.notEqual(resumed.trackToken, prepared.trackToken);
    assert.equal(restarted.progress('Trip').completed, 1);
});

async function libraryPlayer(t) {
    const directory = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'panedora-player-library-'));
    const ids = ['12', '13'];
    const s = setup({ getRememberedShuffle: () => null, clearAll() {},
        getLocalMix: () => ({ mode: 'custom', ids, smart: { preload: true } }) });
    s.electron.app.getPath = () => directory;
    const event = { sender: s.window.webContents };
    const invoke = (name, ...args) => s.handlers.get(name)(event, ...args);
    s.api.login = async () => ({ success: true, listenerId: '9' });
    s.api.hasPremiumAccess = () => false;
    s.api.isAuthenticated = () => true;
    s.api.request = async () => ({ totalStations: 0, stations: [] });
    s.api.getStations = async () => ids.map(stationId => ({ stationId }));
    assert.equal((await invoke('AUTH:LOGIN', { username: 'test@example.invalid', password: 'fixture' })).success, true);
    const sync = s.getLibrary();
    t.after(async () => {
        await sync.close();
        fs.rmSync(directory, { recursive: true, force: true });
    });
    await sync.store.load();
    await tick();
    await sync.pending;
    return { s, sync, invoke, ids };
}

test('only the active desktop session can submit collection edits and Plus never sends a write', async t => {
    const { s, sync, invoke } = await libraryPlayer(t);
    const session = s.messages.findLast(m => m.name === 'UI:LOGIN_STATUS').data.historySession;
    const action = 'LIBRARY:SET_COLLECTED';
    const item = { id: 'TR:7', collected: true };
    const edit = t.mock.method(sync, 'setCollected');
    const request = t.mock.method(s.api, 'request');
    assert.equal((await s.handlers.get(action)({ sender: {} }, session, item)).success, false);
    assert.equal((await invoke(action, session + 1, item)).success, false);
    assert.equal(edit.mock.callCount(), 0);
    assert.equal((await invoke(action, session, item)).success, false);
    assert.deepEqual([...edit.mock.calls[0].arguments], ['TR:7', true]);
    assert.equal(request.mock.callCount(), 0);
});

test('library receives only confirmed thumbs on the originating station and rejects stale sync requests', async t => {
    const { s, sync, invoke } = await libraryPlayer(t);
    const { historySession } = s.messages.findLast(m => m.name === 'UI:LOGIN_STATUS').data;
    assert.equal(s.handlers.get('LIBRARY:SYNC')({ sender: {} }, historySession), false);
    assert.equal(invoke('LIBRARY:SYNC', historySession + 1), false);
    assert.equal(invoke('LIBRARY:SYNC', historySession), true);
    assert.equal(invoke('LIBRARY:CANCEL', historySession + 1), false);
    await sync.pending;
    const snapshot = () => sync.store.snapshot();
    s.seed([{ ...track(0, 'first'), musicId: 'S42', artistName: 'Artist' }], { stationId: '12' });
    const gate = Promise.withResolvers();
    s.api.addFeedback = () => gate.promise;
    const saved = s.thumbUp();
    assert.equal(snapshot().liked.length, 0);
    s.seed([{ ...track(0, 'second'), musicId: 'S42' }], { stationId: '13' });
    gate.resolve({ success: true, feedbackId: 'first-feedback' });
    await saved;
    assert.deepEqual(snapshot().liked[0].stationIds, ['12']);
    s.api.addFeedback = async () => ({ success: false });
    await s.thumbUp();
    assert.deepEqual(snapshot().liked[0].stationIds, ['12']);
    s.api.addFeedback = async () => ({ success: true, feedbackId: 'second-feedback' });
    await s.thumbUp();
    assert.deepEqual(snapshot().liked[0].stationIds, ['12', '13']);
    await s.thumbDown('first');
    assert.deepEqual(snapshot().disliked[0].stationIds, ['12']);
    assert.deepEqual(snapshot().liked[0].stationIds, ['13']);
    await invoke('PLAYER:UNDO_FEEDBACK', { trackToken: 'first' });
    assert.equal(snapshot().disliked.length, 0);
    assert.deepEqual(snapshot().liked[0].stationIds, ['13']);
});

test('a thumb during a custom Shuffle replay belongs to the replayed station, even during sync', async t => {
    const { s, sync, invoke, ids } = await libraryPlayer(t);
    const gate = Promise.withResolvers();
    sync.read = async (_, { onStation }) => {
        await gate.promise;
        for (const id of ids) onStation(id, []);
        return { complete: true };
    };
    assert.equal(sync.start(), true);
    s.playlists.push({ tracks: [{ ...track(0, 'first'), rights: ['allowReplay'], musicId: 'S42' }] },
        { tracks: [{ ...track(0, 'second'), musicId: 'S43' }] });
    await invoke('CONTENT:PLAY_SHUFFLE');
    const first = s.getCurrentState();
    const slot = await invoke('PLAYER:PREPARE_MIX', { ...first, remaining: 17 });
    invoke('PLAYER:MIX_BUFFER', slot.id, true);
    await s.skipTrack();
    assert.notEqual(first.stationId, s.getCurrentState().stationId);
    const replay = radioReplay(s);
    assert.equal(await replay.play(replay.prepare('first').id), true);
    assert.equal((await s.thumbUp('first')).success, true);
    gate.resolve();
    await sync.pending;
    assert.deepEqual(sync.store.snapshot().liked[0].stationIds, [first.stationId]);
    assert.equal((await invoke('PLAYER:UNDO_FEEDBACK', { trackToken: 'first' })).success, true);
    assert.equal(sync.store.snapshot().liked.length, 0);
});

test('undo on a replayed song clears its active playlist slot as well as history', async () => {
    const s = setup();
    s.playlists.push({ tracks: [{ ...track(0, 'first'), rights: ['allowReplay'] },
        track(0, 'second'), track(0, 'third')] });
    await s.playStation('station-1');
    await s.skipTrack();
    const replay = radioReplay(s);
    assert.equal(await replay.play(replay.prepare('first').id), true);
    assert.equal((await s.thumbUp()).success, true);
    assert.equal(s.getCurrentState().feedback, 'thumbUp');
    assert.equal((await s.handlers.get('PLAYER:UNDO_FEEDBACK')({ sender: s.window.webContents }, { trackToken: 'first' })).success, true);
    assert.equal(s.getCurrentState().history.at(-1).feedback, null);
    assert.equal(s.getCurrentState().feedback, null);
});

test('a late thumb on a song that has since been replayed reaches the playing copy without skipping it', async () => {
    const s = setup();
    s.playlists.push({ tracks: [{ ...track(0, 'first'), rights: ['allowReplay'] },
        track(0, 'second'), track(0, 'third')] });
    await s.playStation('station-1');
    const gate = Promise.withResolvers();
    s.api.addFeedback = () => gate.promise;
    const saving = s.thumbDown();
    await s.skipTrack();
    const replay = radioReplay(s);
    assert.equal(await replay.play(replay.prepare('first').id), true);
    gate.resolve({ success: true, feedbackId: 'saved' });
    assert.equal((await saving).success, true);
    assert.equal(s.getCurrentState().trackToken, 'first');
    assert.equal(s.getCurrentState().history.at(-1).feedback, 'disliked');
    assert.equal(s.getCurrentState().feedback, 'thumbDown');
});

test('undo after switching a replayed thumb removes the newest saved feedback ID', async () => {
    const s = setup();
    s.playlists.push({ tracks: [
        { ...track(1, 'first'), rights: ['allowReplay'], feedbackId: 'old-like' },
        track(0, 'second'), track(0, 'third'), track(0, 'fourth')
    ] });
    await s.playStation('station-1');
    await s.skipTrack();
    const replay = radioReplay(s);
    assert.equal(await replay.play(replay.prepare('first').id), true);
    assert.equal((await s.thumbDown('first')).success, true);
    assert.equal(s.getCurrentState().trackToken, 'third');
    assert.equal(s.getCurrentState().history.at(-2).feedbackId, 'new-feedback');
    assert.equal((await s.handlers.get('PLAYER:UNDO_FEEDBACK')({ sender: s.window.webContents }, { trackToken: 'first' })).success, true);
    assert.deepEqual(s.calls.at(-1), ['deleteFeedback', 'new-feedback']);
});

test('rating a past song also updates a preloaded repeat on its own station, without leaking to another station', async () => {
    for (const timing of ['buffered', 'handoff', 'playing']) {
        const s = await smartMix({ preload: true });
        const first = s.getCurrentState();
        await s.skipTrack();
        const other = s.getCurrentState();
        assert.notEqual(other.stationId, first.stationId);
        assert.equal(first.catalogId, other.catalogId);
        const slot = await s.prepare();
        assert.equal(slot.stationId, first.stationId);
        s.invoke('PLAYER:MIX_BUFFER', slot.id, true);
        const pause = Promise.withResolvers();
        s.api.playbackPaused = () => pause.promise;
        const saving = Promise.withResolvers();
        s.api.addFeedback = () => saving.promise;
        const saved = s.thumbUp(first.trackToken);
        const end = () => s.invoke('PLAYER:CMD', { action: 'next', value: { ...s.identity(), natural: true } });
        const advance = timing !== 'buffered' && end();
        if (timing === 'playing') {
            pause.resolve(true);
            await advance;
        }
        saving.resolve({ success: true, feedbackId: 'live-thumb' });
        assert.equal((await saved).success, true);
        if (timing === 'buffered') assert.equal(s.getCurrentState().feedback, null);
        pause.resolve(true);
        await (advance || end());
        const now = s.getCurrentState();
        assert.equal(now.trackToken, slot.trackToken);
        assert.notEqual(now.trackToken, first.trackToken);
        assert.equal(now.catalogId, first.catalogId);
        assert.equal(now.feedback, 'thumbUp', timing);
        assert.equal(now.history.at(-1).feedback, 'liked');
        assert.equal((await s.invoke('PLAYER:UNDO_FEEDBACK', { trackToken: now.trackToken })).success, true);
        assert.deepEqual(s.calls.at(-1), ['deleteFeedback', 'live-thumb']);
        assert.equal(s.getCurrentState().history[0].feedback, null);
    }
});

test('undo removes the stale saved thumb on an already buffered repeat of the same station song', async () => {
    const s = await smartMix({ preload: true });
    const first = s.getCurrentState();
    await s.thumbUp();
    await s.skipTrack();
    s.api.getPlaylist = async () => ({ tracks: [
        { ...track(1, 'next-play'), musicId: 'S42', feedbackId: 'new-feedback' }
    ] });
    const ready = await s.prepare();
    assert.equal(ready.stationId, first.stationId);
    s.invoke('PLAYER:MIX_BUFFER', ready.id, true);
    assert.equal((await s.invoke('PLAYER:UNDO_FEEDBACK', { trackToken: first.trackToken })).success, true);
    await s.skipTrack();
    assert.equal(s.getCurrentState().trackToken, ready.trackToken);
    assert.equal(s.getCurrentState().feedback, null);
    assert.equal(s.getCurrentState().history.at(-1).feedback, null);
});

test('a playlist read started before a History thumb cannot lose that rating at Shuffle handoff', async () => {
    const s = await smartMix({ preload: true });
    const first = s.getCurrentState();
    await s.skipTrack();
    const read = Promise.withResolvers(), started = Promise.withResolvers();
    s.api.getPlaylist = () => {
        started.resolve();
        return read.promise;
    };
    const preparing = s.prepare();
    await started.promise;
    assert.equal((await s.thumbDown(first.trackToken)).success, true);
    assert.equal(s.getCurrentState().feedback, null);
    read.resolve({ tracks: [{ ...track(0, 'third'), musicId: 'S42' }] });
    const ready = await preparing;
    assert.equal(ready.stationId, first.stationId);
    s.invoke('PLAYER:MIX_BUFFER', ready.id, true);
    await s.skipTrack();
    assert.equal(s.getCurrentState().trackToken, 'third');
    assert.equal(s.getCurrentState().feedback, 'thumbDown');
});

test('a running two-station custom Shuffle and real library reader keep live thumbs and undo through stale replies', async t => {
    const { s, sync, invoke } = await libraryPlayer(t);
    const gate = Promise.withResolvers(), reading = Promise.withResolvers();
    sync.read = (api, options) => require('../library-reader').readLibrary(api, { ...options, delayMs: 0 });
    s.playlists.push({ tracks: [{ ...track(0, 'first'), musicId: 'S42' }] },
        { tracks: [{ ...track(0, 'second'), musicId: 'S42' }] });
    await invoke('CONTENT:PLAY_SHUFFLE');
    const first = s.getCurrentState();
    const station = first.stationId;
    s.api.request = async (path, params, options) => {
        assert.equal(options.background, true);
        if (path.endsWith('/getStations')) return { totalStations: 2, stations: await s.api.getStations() };
        assert.equal(path, '/v1/station/getStationFeedback');
        reading.resolve();
        await gate.promise;
        const feedback = params.stationId === station && params.positive ? [{ musicId: 'S42' }] : [];
        return { total: feedback.length, feedback };
    };
    assert.equal(sync.start(), true);
    await reading.promise;
    const slot = await invoke('PLAYER:PREPARE_MIX', { ...first, remaining: 17 });
    invoke('PLAYER:MIX_BUFFER', slot.id, true);
    const snapshot = () => sync.store.snapshot();
    await s.thumbUp(first.trackToken);
    assert.deepEqual(snapshot().liked[0].stationIds, [station]);
    await s.thumbDown(first.trackToken);
    assert.equal(s.getCurrentState().trackToken, 'second');
    assert.equal(s.getCurrentState().feedback, null);
    assert.deepEqual(snapshot().disliked[0].stationIds, [station]);
    assert.equal(snapshot().liked.length, 0);
    await s.thumbUp('second');
    assert.deepEqual(snapshot().liked[0].stationIds, [slot.stationId]);
    assert.equal((await invoke('PLAYER:UNDO_FEEDBACK', { trackToken: first.trackToken })).success, true);
    gate.resolve();
    await sync.pending;
    assert.equal(sync.status.error, null);
    assert.deepEqual(snapshot().liked[0].stationIds, [slot.stationId]);
    assert.equal(snapshot().disliked.length, 0);
    assert.equal(s.getCurrentState().feedback, 'thumbUp');
    assert.equal(s.getCurrentState().isPlaying, true);
    assert.equal(s.started.length, 2);
});

for (const duringLogout of [false, true]) {
    test('quit waits for confirmed thumbs to reach disk' + (duringLogout ? ' after logout started' : ''), async t => {
        const entered = Promise.withResolvers(), release = Promise.withResolvers();
        t.after(() => release.resolve());
        const { s, sync } = await libraryPlayer(t);
        const app = s.electron.app;
        const fsp = require('node:fs/promises');
        const rename = fsp.rename;
        t.mock.method(fsp, 'rename', async (...args) => {
            entered.resolve();
            await release.promise;
            return rename(...args);
        });
        s.seed([{ ...track(0, 'first'), musicId: 'S42' }], { stationId: '12' });
        await s.thumbUp();
        await entered.promise;
        if (duringLogout) await s.handlers.get('AUTH:LOGOUT')();
        let prevented = false, resumes = 0;
        app.quit = () => { resumes++; };
        app.emit('before-quit', { preventDefault() { prevented = true; } });
        assert.equal(prevented, true);
        assert.equal(resumes, 0);
        release.resolve();
        await sync.close();
        await tick();
        assert.equal(resumes, 1);
        const cache = JSON.parse(fs.readFileSync(sync.store.file, 'utf8'));
        assert.equal(cache.stations['12'][0].id, 'TR:42');
        assert.equal(cache.stations['12'][0].positive, true);
    });
}

test('a History thumb during a foreground Shuffle playlist request survives the natural ending', async () => {
    const s = await smartMix({ preload: false });
    const first = s.getCurrentState();
    await s.skipTrack();
    const read = Promise.withResolvers(), started = Promise.withResolvers();
    s.api.getPlaylist = () => {
        started.resolve();
        return read.promise;
    };
    const ending = s.invoke('PLAYER:CMD', { action: 'next', value: { ...s.identity(), natural: true } });
    await started.promise;
    assert.equal((await s.thumbUp(first.trackToken)).success, true);
    read.resolve({ tracks: [{ ...track(0, 'third'), musicId: 'S42' }] });
    await ending;
    const now = s.getCurrentState();
    assert.equal(now.stationId, first.stationId);
    assert.equal(now.trackToken, 'third');
    assert.equal(now.feedback, 'thumbUp');
    assert.equal(now.history.at(-1).feedback, 'liked');
});

async function libraryRemoval(t) {
    const { s, sync, invoke } = await libraryPlayer(t);
    const session = s.messages.findLast(m => m.name === 'UI:LOGIN_STATUS').data.historySession;
    const target = { stationId: '12', recordingId: 'TR:42', positive: false };
    const remove = (rating = target, owner = session) => invoke('LIBRARY:REMOVE_RATING', owner, rating);
    const snapshot = () => sync.store.snapshot();
    const song = { id: target.recordingId, name: 'Shared recording' };
    const replies = (rating = target) => ({ total: 1, feedback: [{ musicId: 'S42',
        stationId: rating.stationId, positive: rating.positive, feedbackId: 'fresh-id' }] });
    const requests = [];
    s.api.request = async (route, params, options) => {
        requests.push({ route, params, background: options.background });
        return replies(params);
    };
    return { s, sync, invoke, session, target, remove, song, snapshot, requests, replies };
}

for (const positive of [true, false]) {
    test('remove ' + (positive ? 'like' : 'dislike') + ' verifies the exact station and leaves other ratings and playback intact', async t => {
        const { s, sync, target, remove, song, snapshot, requests } = await libraryRemoval(t);
        target.positive = positive;
        sync.rate('12', song, positive);
        sync.rate('13', song, positive);
        sync.rate('14', song, !positive);
        s.seed([{ ...track(positive ? 1 : -1, 'here'), musicId: 'S42', feedbackId: 'old-id' }], { stationId: '12' });
        const before = s.getCurrentState();
        const result = await remove({ ...target, feedbackId: 'untrusted-id' });
        assert.equal(result.success, true);
        assert.deepEqual(requests, [{ route: '/v1/station/getStationFeedback', background: true,
            params: { stationId: '12', positive, startIndex: 0, pageSize: 100 } }]);
        assert.deepEqual(s.calls, [['deleteFeedback', 'fresh-id']]);
        assert.equal(JSON.stringify(result).includes('fresh-id'), false);
        const after = s.getCurrentState();
        assert.equal(after.feedback, null);
        assert.equal(after.history.at(-1).feedbackId, null);
        assert.equal(after.trackToken, before.trackToken);
        assert.equal(after.isPlaying, before.isPlaying);
        assert.deepEqual(snapshot()[positive ? 'liked' : 'disliked'][0].stationIds, ['13']);
        assert.deepEqual(snapshot()[positive ? 'disliked' : 'liked'][0].stationIds, ['14']);
        await sync.store.flush();
        const data = fs.readFileSync(sync.store.file, 'utf8');
        assert.doesNotMatch(data, /fresh-id|old-id|untrusted-id/);
        assert.deepEqual(Object.keys(JSON.parse(data).stations), ['13', '14']);
        assert.equal((await remove()).success, false);
        assert.equal(requests.length, 1);
    });
}

test('Library cannot remove a stale, unlisted, wrong-sign or unverified rating', async t => {
    const { s, sync, session, target, remove, song, snapshot, requests } = await libraryRemoval(t);
    sync.rate('12', song, false);
    assert.equal((await s.handlers.get('LIBRARY:REMOVE_RATING')({ sender: {} }, session, target)).success, false);
    assert.equal((await remove(target, session + 1)).success, false);
    for (const patch of [{ recordingId: 'TR:1' }, { positive: true }, { positive: 'false' }, { stationId: '13' }]) {
        assert.equal((await remove({ ...target, ...patch })).success, false);
    }
    assert.equal(requests.length, 0);
    s.api.request = async () => ({ total: 0, feedback: [] });
    assert.equal((await remove()).success, false);
    assert.deepEqual(s.calls, []);
    assert.deepEqual(snapshot().disliked[0].stationIds, ['12']);
});

test('a failed removal keeps the cached rating and hides remote error details', async t => {
    const { s, sync, remove, song, snapshot } = await libraryRemoval(t);
    sync.rate('12', song, false);
    s.api.deleteFeedback = async () => ({ success: false, error: 'private' });
    const result = await remove();
    assert.equal(result.success, false);
    assert.doesNotMatch(JSON.stringify(result), /private|fresh-id/);
    assert.equal(snapshot().disliked.length, 1);
});

test('removing a Library rating while syncing clears an unheard preloaded song on natural handoff', async t => {
    const { s, sync, invoke, remove, song, snapshot, target } = await libraryRemoval(t);
    s.playlists.push({ tracks: [{ ...track(1, 'first'), musicId: 'S42' }] },
        { tracks: [{ ...track(-1, 'prepared'), musicId: 'S42', feedbackId: 'old' }] });
    await invoke('CONTENT:PLAY_SHUFFLE');
    const first = s.getCurrentState();
    const slot = await invoke('PLAYER:PREPARE_MIX', { ...first, remaining: 60 });
    assert.equal(invoke('PLAYER:MIX_BUFFER', slot.id, true), true);
    assert.notEqual(first.stationId, slot.stationId);
    target.stationId = slot.stationId;
    sync.rate(slot.stationId, song, false);
    sync.rate(first.stationId, song, true);
    const gate = Promise.withResolvers();
    sync.read = async (_, { onStation }) => {
        await gate.promise;
        onStation(slot.stationId, [{ ...song, positive: false }]);
        return { complete: true };
    };
    assert.ok(sync.start());
    assert.equal((await remove()).success, true);
    assert.equal(s.getCurrentState().feedback, 'thumbUp');
    assert.equal(s.started.length, 1);
    await invoke('PLAYER:CMD', { action: 'next', value: { ...first, natural: true } });
    gate.resolve();
    await sync.pending;
    const next = s.getCurrentState();
    assert.equal(next.trackToken, slot.trackToken);
    assert.equal(next.feedback, null);
    assert.equal(next.history.at(-1).feedbackId, null);
    assert.equal(next.history.at(-2).feedback, 'liked');
    assert.equal(s.started.length, 2);
    assert.deepEqual(snapshot().liked[0].stationIds, [first.stationId]);
    assert.equal(snapshot().disliked.length, 0);
});

test('a pending removal blocks duplicate edits for that station and recording but lets other songs be rated', async t => {
    const { s, sync, remove, song, snapshot, replies } = await libraryRemoval(t);
    sync.rate('12', song, false);
    s.seed([{ ...track(-1, 'one'), musicId: 'S42' }], { stationId: '12' });
    const gate = Promise.withResolvers();
    s.api.request = () => gate.promise;
    const removing = remove();
    assert.equal((await remove()).success, false);
    assert.equal((await s.thumbUp('one')).success, false);
    s.seed([{ ...track(0, 'two'), musicId: 'S42' }], { stationId: '13' });
    assert.equal((await s.thumbUp('two')).success, true);
    gate.resolve(replies());
    assert.equal((await removing).success, true);
    assert.equal(s.getCurrentState().feedback, 'thumbUp');
    assert.deepEqual(snapshot().liked[0].stationIds, ['13']);
    assert.deepEqual(s.calls, [['addFeedback'], ['deleteFeedback', 'fresh-id']]);
});

test('logging out while resolving a Library removal never deletes feedback on the next account', async t => {
    const { s, sync, remove, song, replies } = await libraryRemoval(t);
    sync.rate('12', song, false);
    const gate = Promise.withResolvers();
    let signal;
    s.api.request = (_, __, options) => {
        signal = options.signal;
        return gate.promise;
    };
    const pending = remove();
    await tick();
    await s.handlers.get('AUTH:LOGOUT')();
    assert.equal(signal.aborted, true);
    gate.resolve(replies());
    assert.equal((await pending).success, false);
    assert.ok(!s.calls.some(([name]) => name === 'deleteFeedback'));
});

test('a station mode playlist already in flight cannot restore a thumb just removed from the Library', async t => {
    const { s, sync, remove, song, snapshot } = await libraryRemoval(t);
    sync.rate('12', song, false);
    s.seed([{ ...track(0, 'first'), musicId: 'S43' }], { stationId: '12' });
    const gate = Promise.withResolvers(), started = Promise.withResolvers();
    s.api.getPlaylist = async () => {
        started.resolve();
        await gate.promise;
        return { tracks: [{ ...track(-1, 'late'), musicId: 'S42', feedbackId: 'old-id' }] };
    };
    await s.loadStationModes('12');
    const tuning = s.changeStationMode('12', 1091989);
    await started.promise;
    assert.equal((await remove()).success, true);
    gate.resolve();
    assert.equal((await tuning).success, true);
    assert.equal(snapshot().disliked.length, 0);
    assert.equal(s.getCurrentState().trackToken, 'late');
    assert.equal(s.getCurrentState().feedback, null);
    assert.equal(s.getCurrentState().history.at(-1).feedbackId, null);
});

for (const seen of ['before dispatch', 'after dispatch', 'opposite rating']) {
    test('a concurrent sync updates the Library during removal, ' + seen, async t => {
        const { s, sync, remove, song, snapshot } = await libraryRemoval(t);
        sync.rate('12', song, false);
        s.seed([{ ...track(-1, 'first'), musicId: 'S42', feedbackId: 'old-id' }], { stationId: '12' });
        const entered = Promise.withResolvers(), resume = Promise.withResolvers();
        let sent = false;
        s.api.deleteFeedback = async (_, options) => {
            entered.resolve();
            if (seen === 'before dispatch') await resume.promise;
            if (!options.isCurrent()) return { success: false };
            options.beforeRequest?.();
            sent = true;
            await resume.promise;
            return { success: options.isCurrent() };
        };
        sync.read = async (_, { onStation }) => {
            await entered.promise;
            onStation('12', seen === 'opposite rating' ? [{ ...song, positive: true }] : []);
            return { complete: true };
        };
        assert.ok(sync.start());
        const pending = remove();
        await sync.pending;
        resume.resolve();
        const result = await pending;
        assert.equal(sent, seen !== 'before dispatch');
        assert.equal(result.success, sent);
        assert.equal(snapshot().disliked.length, 0);
        if (!sent) return;
        assert.equal(snapshot().liked.length, Number(seen === 'opposite rating'));
        assert.equal(s.getCurrentState().feedback, seen === 'opposite rating' ? 'thumbUp' : null);
        assert.equal(s.getCurrentState().history.at(-1).feedbackId, null);
    });
}
