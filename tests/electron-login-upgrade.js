// Test entry point for disposable builds only. The real app handles sign-in,
// storage and station loading. Only HTTPS responses are simulated.
const { app, BrowserWindow, session } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { PANEDORA_STAGE: stage, PANEDORA_PROFILE: profile } = process.env;
assert.ok(['original', 'upgrade', 'restart', 'signed-out'].includes(stage));
assert.ok(profile && path.isAbsolute(profile));
if (!app.isPackaged) app.setName('PanedoraLoginTest');
app.setPath('userData', profile);
app.disableHardwareAcceleration();
const read = () => JSON.parse(fs.readFileSync(path.join(profile, 'panedora-config.json'), 'utf8'));
const email = 'upgrade@example.invalid';
const password = 'Panedora fixture 🎧 音楽';
const token = 'fixture-' + stage;
let logins = 0;
let accepted = 0;
let loaded = 0;

function finish(result) {
    fs.writeFileSync(path.join(profile, stage + '.json'), JSON.stringify(result));
    app.exit(result.error ? 1 : 0);
}

async function waitFor(check, label) {
    const deadline = Date.now() + 25000;
    while (!await check()) {
        if (Date.now() >= deadline) throw new Error('Timed out waiting for ' + label);
        await new Promise(resolve => setTimeout(resolve, 75));
    }
}

app.whenReady().then(async () => {
    const json = body => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
    session.defaultSession.protocol.handle('https', async request => {
        const route = new URL(request.url).pathname;
        if (route === '/api/v1/auth/login') {
            logins++;
            const body = await request.json();
            if (body.username !== email || body.password !== password) return json({});
            accepted++;
            return json({ authToken: token, listenerId: 'fixture', config: { branding: 'PandoraPlus' } });
        }
        if (route === '/api/v1/station/getStations' && request.headers.get('X-AuthToken') === token) {
            loaded++;
            return json({ stations: [{ stationId: '1', name: 'Fixture Radio' }], totalStations: 1 });
        }
        return json({});
    });

    const start = stage === 'original' || stage === 'signed-out';
    if (!start) assert.ok(read().credentials?.passwordEncrypted, 'Missing profile from prior launch');
    require('./main');
    await waitFor(() => BrowserWindow.getAllWindows().length, 'the Panedora window');
    const view = BrowserWindow.getAllWindows()[0].webContents;
    const run = code => view.executeJavaScript(code, true);
    if (start) {
        await waitFor(async () => !view.isLoading() && await run("!!document.getElementById('login-form')"), 'login form');
        assert.equal(logins, 0);
        if (stage === 'signed-out') {
            assert.equal(read().credentials, null);
            return finish({ signedOut: true });
        }
        // Only the previous release receives credentials. Every subsequent launch
        // has to read its own saved login before the fixture accepts the request.
        const result = await run(`window.api.auth.login(${JSON.stringify(email)}, ${JSON.stringify(password)})`);
        assert.equal(result.success, true);
    }
    await waitFor(async () => loaded && await run('AppState.isLoggedIn && AppState.stations.length === 1'), 'authenticated stations');
    assert.equal(logins, 1);
    assert.equal(accepted, 1);
    const config = read();
    assert.equal(config.authToken, token);
    assert.equal(config.credentials.email, email);
    assert.ok(!JSON.stringify(config).includes(password), 'Plaintext in profile');
    const backend = config.credentials.passwordEncrypted.split(':')[0];
    assert.ok(['safe', 'aes'].includes(backend));
    if (stage === 'restart') {
        await run('window.api.auth.logout()');
        assert.equal(read().credentials, null);
    }
    finish({ backend, version: app.getVersion(), electron: process.versions.electron, packaged: app.isPackaged });
}).catch(error => finish({ error: error.message, logins, accepted, loaded }));
