const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { loadModule, challenge } = require('./test-helpers');

function setup(responses, logger) {
    const state = { authToken: 'expired-token', credentials: { email: 'test@example.invalid', password: 'test-password' } };
    const cookies = [];
    const calls = [];
    const electron = {
        session: { defaultSession: {
            getUserAgent: () => 'Panedora actual browser agent',
            cookies: {
                get: async () => cookies.filter(c => c.name === 'csrftoken'),
                set: async cookie => { cookies.push(cookie); }
            }
        } },
        net: { fetch: async (url, options) => {
            calls.push({ url, ...options });
            const fixture = responses.shift();
            const next = typeof fixture === 'function' ? await fixture() : fixture;
            assert.ok(next, 'Unexpected extra request');
            if (next instanceof Error) throw next;
            return { ok: next.status === 200, status: next.status, headers: new Headers(next.headers),
                text: async () => next.raw ?? JSON.stringify(next.body) };
        } }
    };
    const config = {
        getAuthToken: () => state.authToken,
        getPlaybackDeviceId: () => 'test-device',
        getCsrfToken: () => state.csrfToken,
        getCredentials: () => state.credentials,
        setAuthToken: value => { state.authToken = value; },
        setCsrfToken: value => { state.csrfToken = value; },
        setCredentials: (email, password) => { state.credentials = { email, password }; },
        setListenerId: value => { state.listenerId = value; },
        clearAll: () => { state.authToken = null; state.credentials = null; }
    };
    const API = loadModule(path.join(__dirname, '..', 'pandora-api.js'), { electron, './config': config }, logger);
    return { api: new API(), state, cookies, calls, electron, config };
}

const blocked = () => ({ status: 403, body: { ...challenge } });
const paid = () => ({ status: 200, body: { authToken: 'new-token', listenerId: 'listener', config: { branding: 'PandoraPlus' } } });
const premium = (token = 'premium-token') => ({ status: 200, body: { authToken: token, config: { branding: 'PandoraPremium', flags: ['onDemand'] } } });

function stationPage(start, count, totalStations) {
    const stations = Array.from({ length: count }, (_, i) => ({ stationId: String(start + i) }));
    return { status: 200, body: { stations, totalStations } };
}

test('stream warnings log only the operation, status and conflict label for each playback report', async () => {
    const errors = [];
    const warning = { status: 429, body: {
        errorString: 'STREAM_VIOLATION', errorCode: 0, trackType: 'SimStreamViolation',
        message: 'Private playback data', audioWarningTrack: {
            trackToken: 'private-token', audioURL: 'https://fixture.invalid/private',
            adUrls: { nowPlayingStationAdTargeting: 'private targeting'.repeat(500) }
        }
    } };
    const { api, calls } = setup([warning, warning, warning], { error: (...args) => errors.push(args) });
    assert.equal(await api.trackStarted('station', 'first'), false);
    assert.equal(await api.trackStarted('station', 'second'), false);
    assert.equal(await api.playbackPaused('station', 'second'), false);
    assert.equal(calls.length, 3, 'logging a conflict never retries or requests a takeover');
    assert.deepEqual(errors, [
        ['[API] Failed to report track started (HTTP 429, STREAM_VIOLATION)'],
        ['[API] Failed to report track started (HTTP 429, STREAM_VIOLATION)'],
        ['[API] Failed to report pause (HTTP 429, STREAM_VIOLATION)']
    ]);
});

test('untrusted error fields never enter API logs and an ordinary 429 is distinct from a stream conflict', async () => {
    const output = [];
    const record = (...args) => output.push(args);
    const sensitive = 'private data\nhttps://fixture.invalid/station';
    const bad = { status: 429, body: { message: sensitive, errorString: sensitive,
        errorCode: sensitive, tracks: {}, audioWarningTrack: { trackToken: sensitive } } };
    const { api } = setup([...Array(9).fill(bad),
        new Error(sensitive), { status: 403, body: { ...challenge, message: sensitive } }],
        { log: record, error: record, warn: record });
    await api.getStations();
    await api.getShuffleStation();
    await api.createStation('seed');
    await api.removeStation('station');
    await api.search('test');
    await api.addFeedback('first', true);
    await api.deleteFeedback('feedback');
    await api.trackStarted('station', 'first');
    await api.playbackPaused('station', 'first');
    await api.getPlaylist('station');
    await api.login('test@example.invalid', 'test-password');
    for (const args of output) {
        assert.equal(args.length, 1);
        assert.equal(typeof args[0], 'string');
        assert.doesNotMatch(args[0], /private|fixture|STREAM_VIOLATION|[\r\n]/);
    }
    assert.ok(output.some(([line]) => line === '[API] Failed to report track started (HTTP 429)'));
    assert.match(output.at(-1)[0], /HTTP 403.*1215/);
});

test('cancelling one outgoing pause report also cancels its fetch and ignores late success', async () => {
    const delayed = Promise.withResolvers();
    const { api, calls } = setup([() => delayed.promise, { status: 200, body: {} }]);
    const controller = new AbortController();
    const pending = api.playbackPaused('station', 'first', controller.signal);
    await new Promise(resolve => setImmediate(resolve));
    controller.abort();
    delayed.resolve({ status: 200, body: {} });
    assert.equal(calls[0].signal.aborted, true);
    assert.equal(await pending, false);
    assert.equal(await api.playbackPaused('station', 'second'), true);
    assert.equal(calls[1].signal.aborted, false);
});

test('station collections continue past 250 in order and stop at the reported total', async () => {
    for (const count of [0, 249, 250, 251, 264, 500, 501]) {
        const pages = [];
        for (let offset = 0; offset < Math.max(1, count); offset += 250) {
            pages.push(stationPage(offset, Math.min(250, count - offset), count));
        }
        const { api, calls } = setup(pages);
        const stations = await api.getStations();
        assert.deepEqual(Array.from(stations, s => s.stationId), Array.from({ length: count }, (_, i) => String(i)));
        assert.equal(calls.length, Math.max(1, Math.ceil(count / 250)));
        calls.forEach((call, i) => {
            assert.ok(call.url.endsWith('/station/getStations'));
            assert.deepEqual(JSON.parse(call.body), { pageSize: 250, startIndex: i * 250 });
        });
    }
});

test('station offsets count returned rows even on short, overlapping pages', async () => {
    const { api, calls } = setup([stationPage(0, 2, 4), stationPage(1, 2), stationPage(3, 1)]);
    const stations = await api.getStations();
    assert.deepEqual(Array.from(stations, s => s.stationId), ['0', '1', '2', '3']);
    assert.deepEqual(calls.map(call => JSON.parse(call.body).startIndex), [0, 2, 4]);
});

test('a short page can still leave stations to fetch within the 250-station account limit', async () => {
    const { api, calls } = setup([stationPage(0, 200, '250'), stationPage(200, 50, 250)]);
    const stations = await api.getStations();
    assert.equal(stations.length, 250);
    assert.equal(stations.at(-1).stationId, '249');
    assert.deepEqual(calls.map(call => JSON.parse(call.body).startIndex), [0, 200]);
});

test('without a station total, a short or empty page finishes the collection', async () => {
    for (const tail of [0, 14]) {
        const { api, calls } = setup([stationPage(0, 250), stationPage(250, tail)]);
        assert.equal((await api.getStations()).length, 250 + tail);
        assert.equal(calls.length, 2);
    }
});

test('repeated, missing or failed pages never publish an incomplete station collection', async () => {
    for (const last of [stationPage(0, 250, 264), stationPage(250, 0), stationPage(250, 12, 262),
        { status: 200, body: { stations: [{}] } }, { status: 200, body: {} },
        { status: 500, body: {} }, new Error('offline')]) {
        const { api, calls } = setup([stationPage(0, 250, 264), last]);
        assert.equal(await api.getStations(), null);
        assert.equal(calls.length, 2);
    }
});

test('sign-out or a newer refresh cancels a pending second station page', async () => {
    for (const logout of [true, false]) {
        let release;
        const pending = new Promise(resolve => { release = resolve; });
        const { api, calls } = setup([stationPage(0, 250, 501), () => pending, stationPage(999, 1)]);
        const stale = api.getStations();
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(calls.length, 2);
        if (logout) api.logout();
        else assert.equal((await api.getStations())[0].stationId, '999');
        release(stationPage(250, 250, 501));
        assert.equal(await stale, null);
        assert.equal(calls.length, logout ? 2 : 3);
    }
});

test('artwork ignores missing URLs and retains valid resolutions in descending size order', () => {
    const API = setup([]).api.constructor;
    const art = [null, { size: 1080 }, { size: 900, url: ' ' }, { size: '100', url: 'https://fixture.invalid/small.jpg' },
        { size: 500, url: 'https://fixture.invalid/large.jpg' }, { size: 50, url: 'https://fixture.invalid/small.jpg' }];
    assert.equal(API.getHighResArt(art), 'https://fixture.invalid/large.jpg');
    assert.deepEqual(Array.from(API.getArtUrls(art)), ['https://fixture.invalid/large.jpg', 'https://fixture.invalid/small.jpg']);
    assert.equal(API.getHighResArt(null), null);
    assert.equal(art[0], null, 'The original API array is not reordered');
});

function modeResponse(currentModeId = 0) {
    return {
        interactiveRadioAvailable: true,
        currentModeId,
        availableModes: [
            { modeId: 0, modeName: 'My Station', isModeAvailable: true },
            { modeId: 1091989, modeName: 'Energy Boost', modeDescription: 'More energy.', isModeAvailable: true },
            { modeId: 5, modeName: 'Artist Only', isModeAvailable: false, isPremiumOnly: true }
        ]
    };
}

test('repeated Artist Only changes keep the active listening session', async () => {
    const { api, electron, calls } = setup([]);
    let logins = 0;
    let owner = null;
    let mode = 0;
    electron.net.fetch = async (url, options) => {
        calls.push({ url, ...options });
        const endpoint = new URL(url).pathname;
        const body = JSON.parse(options.body);
        const token = options.headers['X-AuthToken'];
        let status = 200;
        let response = {};
        if (endpoint.endsWith('/auth/login')) {
            response = { authToken: `premium-session-${++logins}`, config: { branding: 'PandoraPremium', flags: ['onDemand'] } };
        } else if (endpoint.endsWith('/playbackResumed') && !owner) owner = token;
        else if (token !== owner) {
            status = 429;
            response = { errorString: 'STREAM_VIOLATION' };
        } else if (endpoint.endsWith('/getAvailableModesSimple') || endpoint.endsWith('/setAndGetAvailableModes')) {
            if (endpoint.endsWith('/setAndGetAvailableModes')) mode = body.modeId;
            response = modeResponse(mode);
            response.availableModes.find(item => item.modeId === 5).isModeAvailable = true;
        } else if (endpoint.endsWith('/getFragment')) response = { tracks: [] };
        else assert.fail(`Unexpected endpoint: ${endpoint}`);
        return { ok: status === 200, status, text: async () => JSON.stringify(response) };
    };
    assert.equal((await api.login('test@example.invalid', 'test-password')).success, true);
    assert.equal((await api.playbackResumed(false)).success, true);
    for (const modeId of [5, 1091989, 5, 0, 5]) {
        const changed = await api.setStationMode('station-1', modeId);
        assert.equal(changed.success, true, `Mode ${modeId} must reuse the session that owns playback`);
        assert.equal(changed.streamConflict, undefined);
        assert.equal((await api.getPlaylist('station-1', false)).streamConflict, undefined);
        assert.equal(api.authToken, owner);
    }
    assert.equal(logins, 1, 'Changing modes must not sign in again');
    assert.equal(calls.some(call => JSON.parse(call.body).forceActive === true), false);
});

test('station modes use the interactive-radio endpoint and normalize actual IDs and restrictions', async () => {
    for (const nested of [false, true]) {
        const data = modeResponse('0');
        data.availableModes.push({ modeId: null, modeName: 'Invalid' }, { modeId: 0, modeName: 'Duplicate' });
        const { api, calls } = setup([{ status: 200, body: nested ? { result: data, stat: 'ok' } : data }]);
        const result = await api.getStationModes('station-1');
        assert.equal(result.success, true);
        assert.equal(result.currentModeId, 0);
        assert.equal(result.modes.length, 3);
        assert.equal(result.modes[1].id, 1091989);
        assert.equal(result.modes[2].available, false);
        assert.equal(result.modes[2].premiumOnly, true);
        assert.equal(calls[0].url, 'https://www.pandora.com/api/v1/interactiveradio/getAvailableModesSimple');
        assert.deepEqual(JSON.parse(calls[0].body), { stationId: 'station-1' });
        assert.equal(calls[0].headers['X-AuthToken'], 'expired-token');
    }
});

test('setting a mode sends its numeric API ID and requires the returned mode to match', async () => {
    for (const currentModeId of [1091989, '1091989', 0, null]) {
        const { api, calls } = setup([
            { status: 200, body: modeResponse() },
            { status: 200, body: modeResponse(currentModeId) }
        ]);
        const result = await api.setStationMode('station-1', 1091989);
        assert.equal(result.success, Number(currentModeId) === 1091989);
        assert.equal(calls[1].url, 'https://www.pandora.com/api/v1/interactiveradio/setAndGetAvailableModes');
        assert.deepEqual(JSON.parse(calls[1].body), { stationId: 'station-1', modeId: 1091989 });
    }
});

test('a station with no modes is distinguished from a malformed or failed modes response', async () => {
    const { api } = setup([
        { status: 200, body: { interactiveRadioAvailable: false } },
        { status: 200, body: {} },
        { status: 200, body: { stat: 'fail', result: modeResponse() } }
    ]);
    assert.equal((await api.getStationModes('shuffle')).available, false);
    assert.equal((await api.getStationModes('station-1')).success, false);
    assert.equal((await api.getStationModes('station-1')).success, false);
});

test('invalid IDs are rejected without requests and mode conflicts never force takeover', async () => {
    const { api, calls } = setup([{ status: 429, body: { errorString: 'STREAM_VIOLATION' } }]);
    for (const id of [null, -1, '5', NaN, 1.5]) {
        assert.equal((await api.setStationMode('station-1', id)).success, false);
    }
    assert.equal(calls.length, 0);
    const result = await api.setStationMode('station-1', 1091989);
    assert.equal(result.streamConflict, true);
    assert.equal(calls.length, 1);
});

test('Artist Only is hidden for Plus, unknown and stored-token accounts even when offered by the station', async () => {
    for (const login of [null, paid(), {
        status: 200, body: { authToken: 'plus-token', config: {
            branding: 'PandoraPlus', flags: ['onDemand', 'adFreeSkip', 'highQualityStreamingAvailable']
        }, highQualityStreamingEnabled: true }
    }, { status: 200, body: { authToken: 'unknown-token', config: { branding: 'UnknownPaidPlan' } } }]) {
        const available = modeResponse();
        available.availableModes.find(mode => mode.modeId === 5).isModeAvailable = true;
        const { api, calls } = setup([
            ...(login ? [login] : []),
            { status: 200, body: available },
            { status: 200, body: available }
        ]);
        if (login) assert.equal((await api.login('test@example.invalid', 'test-password')).success, true);
        const modes = await api.getStationModes('station-1');
        assert.equal(modes.modes.find(mode => mode.id === 5).available, false);
        assert.equal(modes.modes.find(mode => mode.id === 1091989).available, true);
        assert.equal((await api.setStationMode('station-1', 5)).success, false);
        assert.equal(calls.some(call => call.url.endsWith('/setAndGetAvailableModes')), false);
    }
});

test('verified Premium still requires an eligible station and does not depend on the premium-only flag', async () => {
    for (const eligible of [true, false]) {
        const available = modeResponse();
        const artistOnly = available.availableModes.find(mode => mode.modeId === 5);
        artistOnly.isModeAvailable = eligible;
        delete artistOnly.isPremiumOnly;
        const { api } = setup([premium(), { status: 200, body: available }]);
        await api.login('test@example.invalid', 'test-password');
        const result = await api.getStationModes('station-1');
        assert.equal(result.modes.find(mode => mode.id === 5).available, eligible);
        assert.equal(result.modes.find(mode => mode.id === 5).premiumOnly, true);
    }
});

test('Premium-only selections reuse the verified login and require Pandora to confirm the mode', async () => {
    const available = modeResponse();
    available.availableModes.find(mode => mode.modeId === 5).isModeAvailable = true;
    const confirmed = { ...available, currentModeId: 5 };
    const { api, calls } = setup([
        premium(), { status: 200, body: available }, { status: 200, body: confirmed }
    ]);
    await api.login('test@example.invalid', 'test-password');
    assert.equal((await api.setStationMode('station-1', 5)).success, true);
    assert.deepEqual(calls.slice(1).map(call => new URL(call.url).pathname), [
        '/api/v1/interactiveradio/getAvailableModesSimple',
        '/api/v1/interactiveradio/setAndGetAvailableModes'
    ]);
    assert.equal(calls[2].headers['X-AuthToken'], 'premium-token');
});

test('verified Premium mode changes do not require another copy of the saved password', async () => {
    const available = modeResponse();
    available.availableModes.find(mode => mode.modeId === 5).isModeAvailable = true;
    const { api, state, calls } = setup([premium(), { status: 200, body: available }, { status: 200, body: { ...available, currentModeId: 5 } }]);
    await api.login('test@example.invalid', 'test-password');
    state.credentials = null;
    assert.equal((await api.setStationMode('station-1', 5)).success, true);
    assert.equal(calls.filter(call => call.url.endsWith('/auth/login')).length, 1);
});

test('failed or unavailable renewal cannot retry an expired Premium mode request', async () => {
    const available = modeResponse();
    available.availableModes.find(mode => mode.modeId === 5).isModeAvailable = true;
    for (const nextLogin of [{ status: 401, body: { message: 'Session expired' } }, null]) {
        const { api, state, calls } = setup([
            premium(), { status: 200, body: available }, { status: 401, body: { errorCode: 1000 } }, ...(nextLogin ? [nextLogin] : [])
        ]);
        await api.login('test@example.invalid', 'test-password');
        if (!nextLogin) state.credentials = null;
        api.onSessionExpired = async options => state.credentials
            ? (await api.login(state.credentials.email, state.credentials.password, { ...options, refreshSession: true })).success
            : false;
        assert.equal((await api.setStationMode('station-1', 5)).success, false);
        assert.equal(calls.filter(call => call.url.endsWith('/setAndGetAvailableModes')).length, 1);
        assert.equal(calls.filter(call => call.url.endsWith('/auth/login')).length, nextLogin ? 2 : 1);
    }
});

test('unoffered, unavailable and unconfirmed modes cannot succeed through a direct API call', async () => {
    for (const id of [5, 987654]) {
        const { api, calls } = setup([{ status: 200, body: modeResponse() }]);
        assert.equal((await api.setStationMode('station-1', id)).success, false);
        assert.equal(calls.length, 1);
    }
    for (const stationUnavailable of [false, true]) {
        const revoked = modeResponse(1091989);
        if (stationUnavailable) revoked.interactiveRadioAvailable = false;
        else revoked.availableModes.find(mode => mode.modeId === 1091989).isModeAvailable = false;
        const { api } = setup([{ status: 200, body: modeResponse() }, { status: 200, body: revoked }]);
        assert.equal((await api.setStationMode('station-1', 1091989)).success, false);
    }
});

test('logout clears the live session and reports whether the saved login was removed', async () => {
    const { api, config } = setup([premium()]);
    await api.login('test@example.invalid', 'test-password');
    config.clearAll = () => false;
    assert.equal(api.logout(), false);
    assert.equal(api.isAuthenticated(), false);
    assert.equal(api.hasPremiumAccess(), false);
    config.clearAll = () => true;
    assert.equal(api.logout(), true);
});

test('Premium proof is cleared when logging out or restoring a saved token', async () => {
    const { api } = setup([premium(), premium()]);
    await api.login('test@example.invalid', 'test-password');
    assert.equal(api.hasPremiumAccess(), true);
    api.restoreAuth();
    assert.equal(api.hasPremiumAccess(), false);
    await api.login('test@example.invalid', 'test-password');
    assert.equal(api.hasPremiumAccess(), true);
    api.logout();
    assert.equal(api.hasPremiumAccess(), false);
});

test('an expired Premium mode request cannot retry after reauthentication downgrades the account', async () => {
    const available = modeResponse();
    available.availableModes.find(mode => mode.modeId === 5).isModeAvailable = true;
    const { api, calls } = setup([
        premium(), { status: 200, body: available },
        { status: 401, body: { errorCode: 1000 } }, paid(),
        { status: 200, body: { ...available, currentModeId: 5 } }
    ]);
    await api.login('test@example.invalid', 'test-password');
    api.onSessionExpired = async options => (await api.login('test@example.invalid', 'test-password', { ...options, refreshSession: true })).success;
    const result = await api.setStationMode('station-1', 5);
    assert.equal(result.success, false);
    assert.equal(result.cancelled, false, 'The Premium gate, not session cancellation, must stop the retry');
    assert.equal(api.isAuthenticated(), true);
    assert.equal(api.hasPremiumAccess(), false);
    assert.equal(calls.filter(call => call.url.endsWith('/setAndGetAvailableModes')).length, 1);
});

test('an eligible Premium mode still retries successfully after session renewal or CAPTCHA', async () => {
    for (const verification of [false, true]) {
        const available = modeResponse();
        available.availableModes.find(mode => mode.modeId === 5).isModeAvailable = true;
        const { api, calls } = setup([
            premium(), { status: 200, body: available },
            verification ? blocked() : { status: 401, body: { errorCode: 1000 } },
            ...(verification ? [] : [premium('renewed-premium-token')]),
            { status: 200, body: { ...available, currentModeId: 5 } }
        ]);
        await api.login('test@example.invalid', 'test-password');
        api.onSessionExpired = async options => (await api.login('test@example.invalid', 'test-password', { ...options, refreshSession: true })).success;
        api.onVerificationRequired = async () => true;
        assert.equal((await api.setStationMode('station-1', 5)).success, true);
        assert.equal(calls.filter(call => call.url.endsWith('/setAndGetAvailableModes')).length, 2);
        assert.equal(api.hasPremiumAccess(), true);
        assert.equal(calls.at(-1).headers['X-AuthToken'], verification ? 'premium-token' : 'renewed-premium-token');
    }
});

test('logging out during an expired Premium request cannot restore credentials or retry the setter', async () => {
    const available = modeResponse();
    available.availableModes.find(mode => mode.modeId === 5).isModeAvailable = true;
    let completeLogin;
    let loginStarted;
    const checking = new Promise(resolve => { loginStarted = resolve; });
    const { api, state, calls } = setup([
        premium(), { status: 200, body: available },
        { status: 401, body: { errorCode: 1000 } },
        () => { loginStarted(); return new Promise(resolve => { completeLogin = resolve; }); },
        { status: 200, body: { ...available, currentModeId: 5 } }
    ]);
    await api.login('test@example.invalid', 'test-password');
    api.onSessionExpired = async options => (await api.login('test@example.invalid', 'test-password', { ...options, refreshSession: true })).success;
    const change = api.setStationMode('station-1', 5);
    await checking;
    api.logout();
    completeLogin(premium());
    await change;
    assert.equal(api.isAuthenticated(), false);
    assert.equal(api.hasPremiumAccess(), false);
    assert.equal(state.credentials, null);
    assert.equal(calls.filter(call => call.url.endsWith('/setAndGetAvailableModes')).length, 1);
});

test('a cancelled station change stops after preflight, session renewal or CAPTCHA', async () => {
    for (const stage of ['preflight', 'renewal', 'captcha']) {
        const available = modeResponse();
        available.availableModes.find(mode => mode.modeId === 5).isModeAvailable = true;
        let complete;
        let started;
        const waiting = new Promise(resolve => { started = resolve; });
        const deferred = () => { started(); return new Promise(resolve => { complete = resolve; }); };
        const { api, calls } = setup([
            premium(),
            stage === 'preflight' ? deferred : { status: 200, body: available },
            stage === 'renewal' ? { status: 401, body: { errorCode: 1000 } } : blocked(),
            ...(stage === 'renewal' ? [deferred] : [])
        ]);
        await api.login('test@example.invalid', 'test-password');
        api.onSessionExpired = async options => (await api.login('test@example.invalid', 'test-password', { ...options, refreshSession: true })).success;
        api.onVerificationRequired = deferred;
        let current = true;
        const changing = api.setStationMode('station-1', 5, { isCurrent: () => current });
        await waiting;
        current = false;
        complete(stage === 'preflight' ? { status: 200, body: available } : stage === 'renewal' ? premium() : true);
        const result = await changing;
        assert.equal(result.success, false);
        assert.equal(result.cancelled, true);
        assert.equal(calls.filter(call => call.url.endsWith('/setAndGetAvailableModes')).length, stage === 'preflight' ? 0 : 1);
        assert.equal(api.hasPremiumAccess(), true, 'Station cancellation must not erase the existing account proof');
    }
});

test('eligibility and cancellation are checked again after asynchronous cookie access', async () => {
    for (const cancel of [false, true]) {
        const available = modeResponse();
        available.availableModes.find(mode => mode.modeId === 5).isModeAvailable = true;
        const { api, calls, electron, cookies } = setup([premium(), { status: 200, body: available }]);
        await api.login('test@example.invalid', 'test-password');
        let finishCookieRead;
        let started;
        const waiting = new Promise(resolve => { started = resolve; });
        let reads = 0;
        electron.session.defaultSession.cookies.get = async () => {
            if (++reads === 2) {
                started();
                return new Promise(resolve => { finishCookieRead = resolve; });
            }
            return cookies;
        };
        let current = true;
        const changing = api.setStationMode('station-1', 5, { isCurrent: () => current });
        await waiting;
        if (cancel) current = false;
        else api.premiumAuthToken = null;
        finishCookieRead(cookies);
        assert.equal((await changing).success, false);
        assert.equal(calls.some(call => call.url.endsWith('/setAndGetAvailableModes')), false);
    }
});

test('a late login or subscription check cannot overwrite logout, restore or a newer account', async () => {
    for (const action of ['logout', 'restore', 'new-login', 'verify-logout']) {
        let complete;
        let started;
        const waiting = new Promise(resolve => { started = resolve; });
        const { api, state } = setup([
            () => { started(); return new Promise(resolve => { complete = resolve; }); }, paid()
        ]);
        const oldLogin = action === 'verify-logout' ? api.verifySubscription() : api.login('old@example.invalid', 'old-password');
        await waiting;
        if (action === 'restore') api.restoreAuth();
        else if (action === 'new-login') await api.login('new@example.invalid', 'new-password');
        else api.logout();
        const expected = { ...state };
        complete(premium());
        const result = await oldLogin;
        if (action === 'verify-logout') assert.equal(result, false);
        else assert.equal(result.cancelled, true);
        assert.deepEqual(state, expected);
        assert.equal(api.hasPremiumAccess(), false);
        assert.equal(api.authToken, expected.authToken);
    }
});

test('logout while the keychain is saving cannot restore the session or its credentials', async () => {
    const { api, state, config } = setup([premium()]);
    const writing = Promise.withResolvers();
    const unlocked = Promise.withResolvers();
    config.setCredentials = async (email, password, current) => {
        writing.resolve();
        await unlocked.promise;
        if (current()) state.credentials = { email, password };
    };
    const attempt = api.login('listener@example.invalid', 'fixture');
    await writing.promise;
    assert.equal(state.authToken, 'expired-token');
    api.logout();
    unlocked.resolve();
    assert.equal((await attempt).cancelled, true);
    assert.equal(state.credentials, null);
    assert.equal(state.authToken, null);
    assert.equal(api.isAuthenticated(), false);
    assert.equal(api.hasPremiumAccess(), false);
});

test('a delayed subscription check cannot submit credentials after sign-out', async () => {
    const { api, config, calls } = setup([]);
    const keychain = Promise.withResolvers();
    config.getCredentials = () => keychain.promise;
    const checking = api.verifySubscription();
    api.logout();
    keychain.resolve({ email: 'old@example.invalid', password: 'fixture' });
    assert.equal(await checking, false);
    assert.equal(calls.length, 0);
});

test('a failed asynchronous save does not undo a successful sign-in', async () => {
    const { api, config } = setup([premium()]);
    config.setCredentials = async () => { throw new Error('storage unavailable'); };
    assert.equal((await api.login('listener@example.invalid', 'fixture')).success, true);
    assert.equal(api.hasPremiumAccess(), true);
});

test('a late expired request cannot reauthenticate a logged-out or replaced session', async () => {
    for (const replace of [false, true]) {
        let complete;
        let started;
        const waiting = new Promise(resolve => { started = resolve; });
        const { api, calls, state } = setup([
            () => { started(); return new Promise(resolve => { complete = resolve; }); }, paid()
        ]);
        api.onSessionExpired = () => assert.fail('A stale request must not start another login');
        const request = api.request('/v1/station/getStations');
        const rejection = assert.rejects(request, error => error.cancelled === true);
        await waiting;
        if (replace) await api.login('new@example.invalid', 'new-password');
        else api.logout();
        const expected = { ...state };
        complete({ status: 401, body: { errorCode: 1000 } });
        await rejection;
        assert.deepEqual(state, expected);
        assert.equal(calls.length, replace ? 2 : 1);
    }
});

test('blocked sign-in waits for verification and uses its cookies for one retry', async () => {
    const { api, state, cookies, calls } = setup([blocked(), paid()]);
    let prompts = 0;
    api.onVerificationRequired = async (error, url) => {
        prompts++;
        assert.equal(error.errorString, 's2s_high_score');
        assert.equal(url, 'https://www.pandora.com/api/v1/auth/login');
        cookies[0].value = 'browser-csrf';
        return true;
    };
    const result = await api.login('test@example.invalid', 'test-password');
    assert.equal(result.success, true);
    assert.equal(prompts, 1);
    assert.equal(calls.length, 2);
    assert.equal(calls[1].headers['X-CsrfToken'], 'browser-csrf');
    assert.equal(calls[1].headers['User-Agent'], 'Panedora actual browser agent');
    assert.equal(calls[1].credentials, 'include');
    assert.equal('X-AuthToken' in calls[1].headers, false);
    assert.equal(calls[1].body, calls[0].body);
    assert.equal(state.authToken, 'new-token');
    assert.equal(state.csrfToken, 'browser-csrf');
});

test('cancelled verification keeps saved credentials and sends no retry', async () => {
    const { api, state, calls } = setup([blocked()]);
    api.onVerificationRequired = async () => false;
    const credentials = state.credentials;
    const result = await api.login('test@example.invalid', 'test-password');
    assert.equal(result.success, false);
    assert.match(result.error, /cancelled/);
    assert.equal(state.credentials, credentials);
    assert.equal(calls.length, 1);
});

test('a repeated verification block stops without a prompt or request loop', async () => {
    const { api, calls } = setup([blocked(), blocked()]);
    let prompts = 0;
    api.onVerificationRequired = async () => { prompts++; return true; };
    const result = await api.login('test@example.invalid', 'test-password');
    assert.equal(result.success, false);
    assert.match(result.error, /still requiring browser verification/);
    assert.equal(prompts, 1);
    assert.equal(calls.length, 2);
});

test('verification does not skip the paid-account check', async () => {
    const { api, state } = setup([blocked(), { status: 200, body: { authToken: 'free-token', config: { branding: 'Pandora' } } }]);
    api.onVerificationRequired = async () => true;
    const result = await api.login('test@example.invalid', 'test-password');
    assert.equal(result.success, false);
    assert.match(result.error, /subscription/);
    assert.equal(state.authToken, 'expired-token');
});

test('credential rejection does not trigger CAPTCHA or automatic re-login', async () => {
    const { api, calls } = setup([{ status: 401, body: { message: 'Invalid credentials', errorCode: 1000 } }]);
    api.onVerificationRequired = () => assert.fail('Unexpected verification');
    api.onSessionExpired = () => assert.fail('Unexpected re-login');
    const result = await api.login('test@example.invalid', 'test-password');
    assert.equal(result.error, 'Invalid credentials');
    assert.equal(calls.length, 1);
});

test('expired playback request re-authenticates and retries with the new token', async () => {
    const { api, calls } = setup([{ status: 401, body: { errorCode: 1000 } }, { status: 200, body: { stations: [] } }]);
    let refreshes = 0;
    api.onSessionExpired = async () => { refreshes++; api.authToken = 'refreshed-token'; return true; };
    await api.request('/v1/station/getStations');
    assert.equal(refreshes, 1);
    assert.equal(calls.length, 2);
    assert.equal(calls[1].headers['X-AuthToken'], 'refreshed-token');
});

test('failure to load verification returns a useful error without another request', async () => {
    const { api, calls } = setup([blocked()]);
    api.onVerificationRequired = async () => { throw new Error('Page did not load'); };
    const result = await api.login('test@example.invalid', 'test-password');
    assert.match(result.error, /Could not open Pandora verification/);
    assert.equal(calls.length, 1);
});

test('verification can be followed by one expired-session refresh', async () => {
    const { api, calls } = setup([blocked(), { status: 401, body: { errorCode: 1000 } }, { status: 200, body: { stations: [] } }]);
    let prompts = 0;
    let refreshes = 0;
    api.onVerificationRequired = async () => { prompts++; return true; };
    api.onSessionExpired = async () => { refreshes++; api.authToken = 'refreshed-token'; return true; };
    await api.request('/v1/station/getStations');
    assert.equal(prompts, 1);
    assert.equal(refreshes, 1);
    assert.equal(calls.length, 3);
    assert.equal(calls[2].headers['X-AuthToken'], 'refreshed-token');
});

test('an invalid refreshed session does not create a re-login loop', async () => {
    const rejected = { status: 401, body: { errorCode: 1000 } };
    const { api, calls } = setup([rejected, rejected]);
    let refreshes = 0;
    api.onSessionExpired = async () => { refreshes++; return true; };
    await assert.rejects(api.request('/v1/station/getStations'), error => error.status === 401);
    assert.equal(refreshes, 1);
    assert.equal(calls.length, 2);
});

test('shuffle diagnostics read optional playlist hints without changing Pandora requests', async () => {
    const response = { status: 200, body: { tracks: [], currentModeId: 0, modeId: 5 } };
    const { api, calls } = setup([response, response, { status: 200, body: { modeId: '5', tracks: [] } }]);
    assert.equal((await api.getPlaylist('station')).modeHint, undefined);
    const options = { inspectModes: true };
    assert.equal((await api.getPlaylist('station', false, null, options)).modeHint, 0);
    assert.equal((await api.getPlaylist('station', false, null, options)).modeHint, '5');
    assert.equal(calls.length, 3);
    assert.deepEqual(calls.map(call => call.body), Array(3).fill(calls[0].body));
    assert.doesNotMatch(calls[0].body, /inspectModes/);
});

test('a successful playlist response containing a stream violation is not retried automatically', async () => {
    const { api, calls } = setup([{ status: 200, body: { tracks: [{ trackType: 'SimStreamViolation' }] } }]);
    const result = await api.getPlaylist('station');
    assert.equal(result.streamConflict, true);
    assert.equal(result.tracks.length, 0);
    assert.equal(calls.length, 1);
    assert.ok(calls[0].url.endsWith('/playlist/getFragment'));
});

test('HTTP 429 stream violations are distinguished from ordinary rate limits', async () => {
    const { api, calls } = setup([
        { status: 429, body: { errorString: 'STREAM_VIOLATION' } },
        { status: 429, body: { errorString: 'RATE_LIMITED' } }
    ]);
    assert.equal((await api.getPlaylist('station')).streamConflict, true);
    assert.equal((await api.getPlaylist('station')).streamConflict, undefined);
    assert.equal(calls.length, 2);
});

test('a malformed tracks field on a throttle does not break stream conflict detection', () => {
    const { api } = setup([]);
    const API = api.constructor;
    assert.equal(API.isStreamConflict({ tracks: {}, errorString: 'RATE_LIMITED' }), false);
    assert.equal(API.isStreamConflict({ tracks: [{ trackType: 'SimStreamViolationItem' }] }), true);
});

test('HTTP 429 exposes only the header delay for JSON and plain text without retrying', async () => {
    const body = { errorString: 'RATE_LIMITED', retryAfterMs: 1 };
    for (const [value, expected] of [['120', 120000], ['0', 0], ['9'.repeat(25), Infinity],
        ['-2', undefined], ['1.5', undefined], ['invalid', undefined], [null, undefined]]) {
        const headers = value === null ? {} : { 'Retry-After': value };
        for (const fixture of [{ body }, { raw: 'Please wait' }]) {
            const { api, calls } = setup([{ status: 429, headers, ...fixture }]);
            await assert.rejects(api.request('/v1/station/getStationFeedback', {}, { background: true }), error => {
                assert.equal(error.status, 429);
                assert.equal(error.retryAfterMs, expected);
                assert.equal(error.headers, undefined);
                if (fixture.body) assert.equal(error.errorString, 'RATE_LIMITED');
                return true;
            });
            assert.equal(calls.length, 1);
        }
    }
});

test('HTTP 429 accepts an HTTP-date and respects the server clock if the local clock is ahead', async () => {
    const target = Math.floor(Date.now() / 1000) * 1000 + 120000;
    const { api } = setup([
        { status: 429, headers: { 'retry-after': new Date(target).toUTCString() }, body: {} },
        { status: 429, headers: { 'retry-after': 'Mon, 01 Jan 2024 00:01:15 GMT', date: 'Mon, 01 Jan 2024 00:00:00 GMT' }, raw: '' },
        { status: 429, headers: { 'retry-after': 'Mon, 01 Jan 2024 00:00:00 GMT' }, body: {} },
        { status: 503, headers: { 'retry-after': '120' }, body: {} }
    ]);
    const start = Date.now();
    await assert.rejects(api.request('/v1/station/getStationFeedback'), error =>
        error.retryAfterMs >= target - Date.now() && error.retryAfterMs <= target - start);
    await assert.rejects(api.request('/v1/station/getStationFeedback'), { status: 429, retryAfterMs: 75000 });
    await assert.rejects(api.request('/v1/station/getStationFeedback'), { status: 429, retryAfterMs: 0 });
    await assert.rejects(api.request('/v1/station/getStationFeedback'), error =>
        error.status === 503 && !Object.hasOwn(error, 'retryAfterMs'));
});

test('normal resumption does not request takeover; explicit takeover uses the resume endpoint', async () => {
    const { api, calls } = setup([{ status: 200, body: {} }, { status: 200, body: {} }]);
    assert.equal((await api.playbackResumed()).success, true);
    assert.equal(JSON.parse(calls[0].body).forceActive, false);
    assert.equal((await api.playbackResumed(true)).success, true);
    assert.equal(JSON.parse(calls[1].body).forceActive, true);
    assert.ok(calls[1].url.endsWith('/station/playbackResumed'));
});

test('a rejected takeover stops after one request', async () => {
    const { api, calls } = setup([{ status: 429, body: { errorString: 'STREAM_VIOLATION' } }]);
    const result = await api.playbackResumed(true);
    assert.equal(result.success, false);
    assert.equal(result.streamConflict, true);
    assert.equal(calls.length, 1);
});

const catalogOK = body => ({ status: 200, body });
function catalogReply(changes = {}) {
    return { source: { pandoraId: 'AL:42' }, item: { type: 'Track', pandoraId: 'TR:22', sourceId: 'AL:42',
        index: 2, audioUrl: 'http://fixture.invalid/approved.mp4', trackToken: 'recording-token',
        songName: 'Live recording', duration: 180, interactions: ['SKIP', 'SEEK'], ...changes } };
}

test('Premium search and artist pages use catalog IDs and preserve the returned order', async () => {
    const annotations = { 'TR:21': { name: 'Song', artistName: 'Artist' }, 'TR:22': { name: 'Song (live)' },
        'AL:42': { name: 'Record' }, 'AR:1': { name: 'Artist' } };
    const { api, calls } = setup([premium(), catalogOK({ results: ['TR:22', 'AL:42', 'AR:1', 'TR:21'], annotations }),
        catalogOK({ artistDetails: { topTracks: ['TR:21', 'TR:22'], topAlbums: ['AL:42'] }, annotations })]);
    await api.login('test', 'test');
    const search = await api.search('artist');
    assert.deepEqual(search.songs.map(s => s.id), ['TR:22', 'TR:21']);
    assert.equal(search.albums[0].id, 'AL:42');
    const artist = await api.catalog.artist(search.artists[0].id);
    assert.deepEqual(artist.songs.map(s => s.id), ['TR:21', 'TR:22']);
    assert.equal(artist.albums[0].name, 'Record');
    assert.equal(calls.filter(c => c.url.includes('/auth/login')).length, 1);
});

test('album browsing preserves original slots, batches missing metadata and never requests a stream', async () => {
    const ids = Array.from({ length: 52 }, (_, i) => 'TR:' + (i + 1));
    const album = { name: 'Record', artistName: 'Artist', releaseDate: '2024-10-03',
        artUrl: 'images/record.jpg', tracks: [...ids, ids[0]] };
    const { api, calls } = setup([premium(), catalogOK({ annotations: {
        'AL:42': album, 'TR:1': { name: 'Intro', duration: 61, trackToken: 'private', audioUrl: 'private' }
    } }), catalogOK(Object.fromEntries(ids.slice(1, 51).map(id => [id, { name: id }]))),
    catalogOK({ annotations: { 'TR:52': { name: 'Finale', artistName: 'Guest', rightsInfo: { hasInteractive: false } } } })]);
    await api.login('test', 'test');
    const result = await api.catalog.album('AL:42');
    assert.equal(result.year, 2024);
    assert.equal(result.tracks.length, 53);
    assert.deepEqual(result.tracks[0], { id: 'TR:1', title: 'Intro', artist: 'Artist', duration: 61,
        image: 'https://content-images.p-cdn.com/images/record.jpg', playable: true });
    assert.equal(result.tracks[51].artist, 'Guest');
    assert.equal(result.tracks[51].playable, false);
    assert.deepEqual(result.tracks[52], result.tracks[0]);
    assert.deepEqual(calls.slice(1).map(c => JSON.parse(c.body).pandoraIds), [['AL:42'], ids.slice(1, 51), ['TR:52']]);
    assert.ok(calls.slice(1).every(c => c.url.endsWith('/catalog/annotateObjects')));
});

test('album choices respect account access, missing and restricted items, and stale track numbers', async () => {
    const plus = setup([paid()]);
    await plus.api.login('test', 'test');
    await assert.rejects(plus.api.catalog.album('AL:42'), /Premium/);
    assert.equal(plus.calls.length, 1);
    const annotations = { 'AL:42': { tracks: ['TR:1', 'TR:2', 'TR:3', 'TR:4'] },
        'TR:1': { rightsInfo: { hasInteractive: false } }, 'TR:2': { name: 'A' }, 'TR:4': { name: 'B' } };
    const fixtures = () => [catalogOK(annotations), catalogOK({})];
    const { api, calls } = setup([premium(), ...fixtures(), ...fixtures(), ...fixtures(), ...fixtures(),
        catalogOK({ 'AL:42': { tracks: ['TR:4'], rightsInfo: { hasInteractive: false } }, 'TR:4': { name: 'B' } })]);
    await api.login('test', 'test');
    const choose = (startIndex, trackId) => api.catalog.selection('AL:42', undefined, { startIndex, trackId, shuffle: false });
    await assert.rejects(api.catalog.album('TR:4'), /album/);
    assert.deepEqual(Array.from((await choose(0)).slots), [1, 3]);
    assert.deepEqual(Array.from((await choose(3, 'TR:4')).ids), ['TR:4', 'TR:2']);
    await assert.rejects(choose(0, 'TR:1'), /unavailable/);
    await assert.rejects(choose(1, 'TR:4'), /Reopen/);
    await assert.rejects(choose(0), /unavailable/);
    assert.ok(calls.slice(1).every(c => c.url.endsWith('/catalog/annotateObjects')));
});

test('catalog artwork resolves relative CDN paths before searching or browsing an artist can play anything', async () => {
    const cover = 'images/b3/a9/46/6c/75054460b58f2a55e151db9a/';
    const annotations = {
        'TR:22': { name: 'Song', icon: { artUrl: cover + '_500W_500H.jpg' } },
        'AL:42': { name: 'Album', icon: { artId: cover } },
        'AR:1': { name: 'Artist', icon: { artUrl: '//content-images.p-cdn.com/images/artist.jpg' } },
        'SF:1:1': { name: 'Station', icon: { artUrl: 'https://fixture.invalid/station.jpg?width=500&height=500' } },
        'SF:1:2': { name: 'Station collage', thorLayers: '_;grid(images/first/@1/2,images/second/@1/2)' },
        'TR:23': { name: 'Missing cover' }
    };
    const { api, calls } = setup([premium(),
        catalogOK({ results: Object.keys(annotations), annotations }),
        catalogOK({ artistDetails: { topTracks: ['TR:22'], topAlbums: ['AL:42'] }, annotations })]);
    await api.login('test', 'test');
    const results = await api.search('song');
    const expectedCover = 'https://content-images.p-cdn.com/' + cover + '_500W_500H.jpg';
    assert.equal(results.songs[0].image, expectedCover);
    assert.equal(results.albums[0].image, expectedCover);
    assert.equal(results.artists[0].image, 'https://content-images.p-cdn.com/images/artist.jpg');
    assert.equal(results.stations[0].image, annotations['SF:1:1'].icon.artUrl);
    const collage = new URL(results.stations[1].image);
    assert.equal(collage.origin, 'https://dyn-images.p-cdn.com');
    assert.equal(collage.searchParams.get('l'), annotations['SF:1:2'].thorLayers);
    assert.equal(results.songs[1].image, null);
    const artist = await api.catalog.artist('AR:1');
    assert.equal(artist.songs[0].image, expectedCover);
    assert.equal(artist.albums[0].image, expectedCover);
    assert.equal(calls.some(call => /playback|createStation/.test(call.url)), false);
});

test('Now Playing resolves station and album credits by ID without another playback or search request', async () => {
    const artists = [{ pandoraId: 'AR:1', name: 'First & Last' }, { artistId: 'AR:2', artistName: 'Guest' }];
    const playback = catalogReply({ artistName: 'First & Last feat. Guest', artistId: 'AR:1' });
    playback.annotations = { 'TR:22': { artistIds: ['AR:1', 'AR:2'] },
        'AR:1': { name: 'First & Last' }, 'AR:2': { name: 'Guest' }, 'AR:3': { name: 'Other' } };
    const { api, calls } = setup([premium(), catalogOK(playback)]);
    await api.login('test', 'test');
    const solo = await api.catalog.playingArtists({ artistName: 'Sol', artistPandoraId: 'AR:8' }, 'TR:1');
    assert.deepEqual(solo.artists.map(a => a.id), ['AR:8']);
    const album = await api.catalog.start({ albumId: 'AL:42', ids: ['TR:22'] }, 0);
    const station = { artistName: album.artistName, artists: [...artists, artists[0], { id: 'AL:2', name: 'Other' }] };
    for (const track of [station, album]) {
        const result = await api.catalog.playingArtists(track, 'TR:22');
        assert.deepEqual(result.artists.map(a => [a.type, a.id, a.name]),
            [['artist', 'AR:1', 'First & Last'], ['artist', 'AR:2', 'Guest']]);
    }
    assert.equal(calls.length, 2);
});

test('artist lookup annotates just the current recording and batches its missing collaborators', async () => {
    const { api, calls } = setup([premium(),
        catalogOK({ annotations: { 'TR:21': { artistId: 'AR:4', artistIds: ['AR:4', 'AR:6', 'AR:7'] },
            'AR:4': { name: 'Solo' }, 'AR:3': { name: 'Other' } } }),
        catalogOK({ 'AR:6': { name: 'A & B' }, 'AR:7': { name: 'C' } })]);
    await api.login('test', 'test');
    const result = await api.catalog.playingArtists({ artistName: 'Solo feat. A & B, C' }, 'TR:21');
    assert.deepEqual(result.artists.map(a => a.name), ['Solo', 'A & B', 'C']);
    assert.deepEqual(calls.slice(1).map(call => JSON.parse(call.body).pandoraIds), [['TR:21'], ['AR:6', 'AR:7']]);
    assert.ok(calls.slice(1).every(call => call.url.endsWith('/catalog/annotateObjects')));
});

test('missing annotations never interrupt playback, and a stale lookup cannot request the next batch', async () => {
    const playback = catalogReply({ artistName: 'Solo', artistId: 'AR:4' });
    playback.annotations = null;
    const delayed = Promise.withResolvers();
    const { api, calls } = setup([premium(), catalogOK(playback), () => delayed.promise]);
    await api.login('test', 'test');
    const track = await api.catalog.start({ albumId: 'AL:42', ids: ['TR:22'] }, 0);
    assert.equal(track.trackToken, 'recording-token');
    assert.equal((await api.catalog.playingArtists(track, 'TR:22')).artists[0].id, 'AR:4');
    let current = true;
    const lookup = api.catalog.playingArtists({ artistName: 'A & B' }, 'TR:23', () => current);
    await new Promise(resolve => setImmediate(resolve));
    current = false;
    delayed.resolve(catalogOK({ 'TR:23': { artistIds: ['AR:3', 'AR:4'] } }));
    await assert.rejects(lookup, { cancelled: true });
    assert.equal(calls.length, 3);
});

test('a band name is never split or mistaken for the one known artist on an incomplete collaboration', async () => {
    const artist = { artistId: 'AR:1', artistName: 'First & Last' };
    const annotation = catalogOK({ 'AR:1': { name: artist.artistName } });
    const { api, calls } = setup([premium(), annotation, annotation,
        catalogOK({ results: ['TR:3', 'AR:3', 'AR:1'], annotations: { 'TR:3': { name: 'Song' },
            'AR:3': { name: 'Guest' }, 'AR:1': { name: artist.artistName } } })]);
    await api.login('test', 'test');
    const solo = await api.catalog.playingArtists(artist, 'TR:1');
    assert.deepEqual(solo.artists.map(a => a.name), ['First & Last']);
    const credit = 'First & Last feat. Guest';
    const result = await api.catalog.playingArtists({ ...artist, artistName: credit }, 'TR:2');
    assert.deepEqual(result.artists, []);
    assert.equal(result.query, credit);
    assert.deepEqual(result.matches.map(a => a.name), [artist.artistName, 'Guest']);
    assert.equal(JSON.parse(calls.at(-1).body).query, credit);
});

test('artist name fallback requires one exact match and leaves namesakes for explicit selection', async () => {
    const annotations = { 'AR:1': { name: 'Soleil' }, 'AR:2': { name: 'Soleil' },
        'AR:3': { name: 'Soleil Radio', artUrl: 'images/other.jpg' }, 'AL:1': { name: 'Soleil' } };
    const { api, calls } = setup([premium(),
        ...[['AR:3', 'AR:1', 'AR:1'], ['AR:3', 'AL:1', 'AR:1', 'AR:2'], ['AR:3'], []]
            .map(results => catalogOK({ results, annotations }))]);
    await api.login('test', 'test');
    const track = { artistName: ' SOLEIL ', artistId: 'AL:1' };
    const unique = await api.catalog.playingArtists(track);
    assert.deepEqual(unique.artists.map(a => a.id), ['AR:1']);
    for (const names of [['AR:3', 'AR:1', 'AR:2'], ['AR:3'], []]) {
        const result = await api.catalog.playingArtists(track);
        assert.deepEqual(result.artists, []);
        assert.equal(result.query, 'SOLEIL');
        assert.deepEqual(result.matches.map(a => a.id), names);
        if (names.length) assert.match(result.matches[0].image, /other.jpg$/);
    }
    assert.equal(calls.length, 5);
    assert.ok(calls.slice(1).every(call => call.url.endsWith('/sod/search')));
});

test('catalog playback also resolves relative artwork and preserves supplied absolute URLs', async () => {
    for (const [artUrl, expected] of [
        ['images/cover.jpg', 'https://content-images.p-cdn.com/images/cover.jpg'],
        ['https://fixture.invalid/cover.jpg?width=500&height=500', 'https://fixture.invalid/cover.jpg?width=500&height=500']
    ]) {
        const { api } = setup([premium(), catalogOK(catalogReply({ artUrl }))]);
        await api.login('test', 'test');
        const track = await api.catalog.start({ albumId: 'AL:42', ids: ['TR:22'] }, 0);
        assert.equal(track.albumArt[0].url, expected);
    }
});

test('a song requests its album plus the exact recording with the verified session', async () => {
    const { api, calls } = setup([premium(), catalogOK({ 'TR:22': { albumId: 'AL:42', rightsInfo: { hasInteractive: true } } }),
        catalogOK(catalogReply())]);
    await api.login('test', 'test');
    const selection = await api.catalog.selection('TR:22');
    const track = await api.catalog.start(selection, 0);
    assert.deepEqual(selection.ids, ['TR:22']);
    assert.deepEqual(JSON.parse(calls.at(-1).body), { sourceId: 'AL:42', itemId: 'TR:22',
        includeItem: true, includeSource: true, deviceUuid: 'test-device' });
    assert.equal(track.audioURL, 'https://fixture.invalid/approved.mp4');
    assert.equal(track.sourceIndex, 2, 'A single song can be the third track on the remote album');
    assert.equal(track.songTitle, 'Live recording');
    assert.equal(calls.at(-1).headers['X-AuthToken'], 'premium-token');
    assert.ok(calls.at(-1).url.endsWith('/v1/playback/source'));
});

test('wrong source, wrong recording, missing identity, radio, and simultaneous streams never supply audio', async () => {
    for (const [change, pattern] of [[{ pandoraId: 'TR:23' }, /recording/], [{ pandoraId: undefined }, /recording/],
        [{ sourceId: 'ST:0:42' }, /recording/], [{ type: 'AudioAd' }, /recording/],
        [{ playerStyle: 'NON_INTERACTIVE' }, /recording/], [{ type: 'SimStreamViolation' }, /another device/],
        [{ audioUrl: 'file:///etc/hosts' }, /playable audio/]]) {
        const { api } = setup([premium(), catalogOK(catalogReply(change))]);
        await api.login('test', 'test');
        await assert.rejects(api.catalog.start({ albumId: 'AL:42', ids: ['TR:22'] }, 0), pattern);
    }
});

test('restored tokens, Plus, restricted tracks and a server entitlement refusal cannot start catalog audio', async () => {
    const { api, calls } = setup([paid(), premium(), catalogOK({ 'TR:22': { rightsInfo: { hasInteractive: false } } }),
        { status: 400, body: { errorString: 'NO_ENTITLEMENTS' } }]);
    await assert.rejects(api.catalog.selection('TR:22'), /Premium/);
    assert.equal(calls.length, 0);
    await api.login('test', 'test');
    await assert.rejects(api.catalog.start({ albumId: 'AL:42', ids: ['TR:22'] }, 0), /Premium/);
    assert.equal(calls.length, 1);
    await api.login('test', 'test');
    await assert.rejects(api.catalog.selection('TR:22'), /unavailable/);
    await assert.rejects(api.catalog.start({ albumId: 'AL:42', ids: ['TR:22'] }, 0), /did not grant/);
    assert.equal(calls.some(c => /getFragment|createStation/.test(c.url)), false);
});

test('a Premium downgrade during auth recovery prevents replaying the source mutation', async () => {
    const { api, calls } = setup([premium(), { status: 401, body: {} }, paid()]);
    await api.login('test', 'test');
    api.onSessionExpired = async options => (await api.login('test', 'test', { ...options, refreshSession: true })).success;
    await assert.rejects(api.catalog.start({ albumId: 'AL:42', ids: ['TR:22'] }, 0), /Premium/);
    assert.equal(calls.filter(c => c.url.endsWith('/playback/source')).length, 1);
});

test('an empty ended acknowledgement reads the cursor once and checks the next recording', async () => {
    const { api, calls } = setup([premium(), catalogOK({ 'AL:42': { tracks: ['TR:21', 'TR:22'] } }),
        catalogOK({}), catalogOK(catalogReply())]);
    await api.login('test', 'test');
    const selection = await api.catalog.selection('AL:42');
    const next = await api.catalog.event(selection, { catalogId: 'TR:21', sourceIndex: 0 }, 'ended', 126, () => true, 1);
    assert.equal(next.catalogId, 'TR:22');
    assert.deepEqual(calls.slice(-2).map(c => new URL(c.url).pathname), ['/api/v1/event/ended', '/api/v1/playback/current']);
    assert.equal(JSON.parse(calls.at(-2).body).elapsedTime, 126);
});


test('an unidentified source cannot play, and a server-confirmed album end completes normally', async () => {
    const unidentified = catalogReply({ sourceId: undefined });
    delete unidentified.source;
    const { api, calls } = setup([premium(), catalogOK(unidentified),
        { status: 400, body: { errorString: 'SOURCE_ENDED' } }]);
    await api.login('test', 'test');
    const selection = { albumId: 'AL:42', ids: ['TR:22'] };
    await assert.rejects(api.catalog.start(selection, 0), /requested recording/);
    await api.catalog.event(selection, { catalogId: 'TR:22', sourceIndex: 0 }, 'ended', 180);
    assert.equal(calls.some(c => c.url.endsWith('/playback/current')), false);
});


test('a rights refusal in a successful HTTP response also stops catalog playback and event reporting', async () => {
    const revokedTrack = catalogReply();
    revokedTrack.annotations = { 'TR:22': { rightsInfo: { hasInteractive: false } } };
    const { api } = setup([premium(), catalogOK(revokedTrack), catalogOK({ errorString: 'NO_ENTITLEMENTS', errorCode: 0 })]);
    await api.login('test', 'test');
    const selection = { albumId: 'AL:42', ids: ['TR:22'] };
    await assert.rejects(api.catalog.start(selection, 0), /unavailable/);
    await assert.rejects(api.catalog.event(selection, { catalogId: 'TR:22', sourceIndex: 0 }, 'progress', 30), /did not grant/);
});

test('a final skip reports actual elapsed time and accepts SOURCE_ENDED only at the end', async () => {
    const end = { status: 400, body: { errorString: 'SOURCE_ENDED' } };
    const { api, calls } = setup([premium(), end, end]);
    await api.login('test', 'test');
    const selection = { albumId: 'AL:42', ids: ['TR:22'] };
    const song = { catalogId: 'TR:22', sourceIndex: 0 };
    await api.catalog.event(selection, song, 'next', 41);
    assert.ok(calls.at(-1).url.endsWith('/action/skip'));
    assert.equal(JSON.parse(calls.at(-1).body).elapsedTime, 41);
    await assert.rejects(api.catalog.event(selection, song, 'next', 41, () => true, 1), { code: 'SOURCE_ENDED' });
});

test('silent mix lookahead never signs in, verifies or requests a station start', async () => {
    for (const response of [blocked(), { status: 401, body: { errorCode: 1000 } }]) {
        const { api, calls } = setup([response, response]);
        let attempts = 0;
        api.onSessionExpired = api.onVerificationRequired = () => { attempts++; return false; };
        const abort = new AbortController();
        const opts = { background: true, signal: abort.signal };
        assert.equal((await api.getStationModes('next', opts)).success, false);
        assert.ok((await api.getPlaylist('next', false, null, opts)).error);
        assert.equal(calls.length, 2);
        assert.equal(JSON.parse(calls[1].body).isStationStart, false);
        assert.equal(attempts, 0);
        abort.abort();
        assert.equal(calls[1].signal.aborted, true);
    }
});

test('advance mode changes stop on a stale offer, ineligible target or failed restore save', async () => {
    for (const [current, target, saveAttempts] of [[null, 0, 0], [1091989, 0, 0], [5, 5, 0], [5, 0, 1]]) {
        const { api, calls } = setup([{ status: 200, body: modeResponse(current) }]);
        let saves = 0;
        const result = await api.setStationMode('next', target, {
            background: true, expectedModeId: 5, onModeRequest: () => { saves++; return false; }
        });
        assert.equal(result.success, false);
        assert.equal(result.modeRequestSent, false);
        assert.equal(saves, saveAttempts);
        assert.equal(calls.length, 1);
    }
    const { api, calls } = setup([{ status: 200, body: modeResponse(5) }]);
    const result = await api.setStationMode('next', 0, { background: true, expectedModeId: 5 });
    assert.equal(result.modeRequestSent, false, 'a missing save hook must fail closed');
    assert.equal(calls.length, 1);
});

test('neither an advance mode check nor its write signs in, requests verification or retries', async () => {
    for (const sent of [false, true]) {
        for (const failure of [blocked(), { status: 401, body: { errorCode: 1000 } }]) {
            const { api, calls } = setup(sent ? [{ status: 200, body: modeResponse(0) }, failure] : [failure]);
            let attempts = 0;
            api.onSessionExpired = api.onVerificationRequired = () => { attempts++; return true; };
            const result = await api.setStationMode('next', 1091989, {
                background: true, expectedModeId: 0, onModeRequest: () => true
            });
            assert.equal(result.success, false);
            assert.equal(result.modeRequestSent, sent);
            assert.equal(attempts, 0);
            assert.equal(calls.length, sent ? 2 : 1);
        }
    }
});

test('cancelling advance tuning before dispatch never saves or changes a mode', async () => {
    for (const stage of ['preflight', 'cookies']) {
        const abort = new AbortController();
        const check = Promise.withResolvers();
        const { api, calls, electron } = setup([() => check.promise]);
        const cookies = Promise.withResolvers();
        let saves = 0;
        const pending = api.setStationMode('next', 0, {
            background: true, expectedModeId: 5, signal: abort.signal, onModeRequest: () => { saves++; }
        });
        await new Promise(resolve => setImmediate(resolve));
        electron.session.defaultSession.cookies.get = () => cookies.promise;
        if (stage === 'preflight') abort.abort();
        check.resolve({ status: 200, body: modeResponse(5) });
        await new Promise(resolve => setImmediate(resolve));
        abort.abort();
        cookies.resolve([]);
        const result = await pending;
        assert.equal(calls[0].signal.aborted, true);
        assert.equal(result.cancelled, true);
        assert.equal(result.modeRequestSent, false);
        assert.equal(saves, 0);
        assert.equal(calls.length, 1);
    }
});

test('foreground mode dispatch is recorded after preflight and before sending the change', async () => {
    for (const proceed of [true, false]) {
        const { api, calls } = setup([{ status: 200, body: modeResponse(5) }, { status: 200, body: modeResponse(0) }]);
        const dispatches = [];
        const result = await api.setStationMode('next', 0, {
            onModeRequest() { dispatches.push(calls.length); return proceed; }
        });
        assert.deepEqual(dispatches, [1]);
        assert.equal(calls.length, proceed ? 2 : 1);
        assert.equal(result.success, proceed);
        if (!proceed) assert.equal(result.modeRequestSent, false);
    }
});

test('an advance write survives a skip once sent and uses its own deadline', async t => {
    const deadline = new AbortController();
    const timer = t.mock.method(AbortSignal, 'timeout', () => deadline.signal);
    const reply = Promise.withResolvers();
    const { api, calls } = setup([{ status: 200, body: modeResponse(5) }, () => reply.promise]);
    const slot = new AbortController();
    let saves = 0;
    const pending = api.setStationMode('next', 0, {
        background: true, expectedModeId: 5, signal: slot.signal, isCurrent: () => !slot.signal.aborted,
        onModeRequest: () => { saves++; return calls.length === 1; }
    });
    await new Promise(resolve => setImmediate(resolve));
    slot.abort();
    assert.equal(saves, 1);
    assert.equal(calls.length, 2);
    assert.equal(calls[1].signal.aborted, false);
    assert.equal(timer.mock.calls[0].arguments[0], 8000);
    reply.resolve({ status: 200, body: modeResponse(0) });
    assert.equal((await pending).success, true);
});

test('the advance write deadline releases the handoff without retrying an uncertain change', async t => {
    const deadline = new AbortController();
    t.mock.method(AbortSignal, 'timeout', () => deadline.signal);
    const { api, calls } = setup([{ status: 200, body: modeResponse(5) }, () =>
        new Promise((resolve, reject) => {
            calls[1].signal.addEventListener('abort', () => reject(calls[1].signal.reason));
            deadline.abort();
        })]);
    const result = await api.setStationMode('next', 0, {
        background: true, expectedModeId: 5, onModeRequest: () => true
    });
    assert.equal(result.success, false);
    assert.equal(result.modeRequestSent, true);
    assert.equal(calls.length, 2);
});

test('a targeted rating removal sends just the feedback ID and respects cancellation and failed replies', async () => {
    const { api, calls } = setup([{ status: 200, body: {} }, { status: 200, body: { success: false } },
        { status: 200, body: { errorString: 'failed' } }, { status: 200, body: { stat: 'fail' } },
        { status: 200, body: { errorCode: 404 } }, { status: 429, body: {} }]);
    const options = { background: true, isCurrent: () => false };
    assert.equal((await api.deleteFeedback('stale', options)).success, false);
    assert.equal(calls.length, 0);
    options.isCurrent = () => true;
    assert.equal((await api.deleteFeedback('9007199254740997', options)).success, true);
    assert.equal(calls[0].url, 'https://www.pandora.com/api/v1/station/deleteFeedback');
    assert.deepEqual(JSON.parse(calls[0].body), { feedbackId: '9007199254740997' });
    for (let i = 0; i < 5; i++) assert.equal((await api.deleteFeedback('id', options)).success, false);
    assert.equal(calls.length, 6);
});
