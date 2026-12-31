// Exercise the production renderer, bridge, disk cache and API client using
// intercepted responses only. Run with electron tests/electron-library-smoke.js.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow, session } = require('electron');

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'panedora-library-'));
app.setPath('userData', directory);
app.disableHardwareAcceleration();
const timeout = setTimeout(() => { console.error('Library smoke test timed out'); app.exit(1); }, 60000);
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

async function until(check, description) {
    const end = Date.now() + 12000;
    while (!await check()) {
        if (Date.now() > end) throw new Error('Timed out waiting for ' + description);
        await wait(30);
    }
}

app.whenReady().then(async () => {
    let feedback = 0, saved = 0;
    const deletes = [];
    const replies = { AR: 'Test Artist', AL: 'Test Album', TR: 'Collected Song', PL: 'Saved Playlist' };
    session.defaultSession.protocol.handle('https', async request => {
        const route = new URL(request.url).pathname;
        const body = request.method === 'POST' ? JSON.parse(await request.text()) : {};
        const json = data => Response.json(data);
        switch (route) {
            case '/api/v1/auth/login':
                return json({ authToken: 'fixture', listenerId: '100', config: { branding: 'PandoraPremium', flags: ['onDemand'] } });
            case '/api/v1/station/getStations':
                return json({ totalStations: 1, stations: [{ stationId: '123', name: 'Test Radio' }] });
            case '/api/v6/collections/getSortedByTypes':
            case '/api/v6/collections/getSortedPlaylists': {
                saved++;
                const type = body.request.typePrefixes?.[0] || 'PL';
                const id = type + ':10';
                return json({ totalCount: 1, items: [{ pandoraId: id, addedTime: 1700000000 }],
                    annotations: { [id]: { name: replies[type], artistName: 'Test Artist', totalTracks: 6 } } });
            }
            case '/api/v1/station/getStationFeedback':
                feedback++;
                return json({ total: 1, feedback: [{ stationId: '123', songTitle: body.positive ? 'Liked Song' : 'Disliked Song',
                    feedbackId: body.positive ? 'fixture-like' : 'fixture-dislike',
                    artistName: 'Test Artist', musicId: body.positive ? 'S1' : 'S2', trackLength: 123 }] });
            case '/api/v1/station/deleteFeedback':
                deletes.push(body);
                return deletes.length === 1 ? new Response('', { status: 503 }) : json({});
            default:
                return new Response('', { status: 404 });
        }
    });
    require('../main');
    await until(() => BrowserWindow.getAllWindows().length, 'desktop window');
    const win = BrowserWindow.getAllWindows()[0];
    const run = code => win.webContents.executeJavaScript(code, true);
    const login = async () => {
        const result = await run("window.api.auth.login('test@example.invalid', 'fixture')");
        assert.ok(result.success);
        await until(() => run("AppState.isLoggedIn && AppState.stations.length === 1"), 'authenticated library');
    };
    const tab = async name => {
        await run("document.querySelector('#library-tab-" + name + "').click()");
        assert.equal(await run("document.querySelector('.lv-tab[aria-selected=true]').dataset.tab"), name);
    };
    const contents = () => run("document.getElementById('library-browser').textContent");
    await until(() => run("typeof AppState !== 'undefined' && !!document.getElementById('login-form')"), 'login screen');
    await login();
    await run("renderPage('settings')");
    await until(() => run("document.querySelector('#library-sync-status').textContent.includes('Last complete sync')"), 'automatic sync');
    assert.equal(feedback, 2);
    assert.equal(saved, 4);
    assert.equal(await run(`window.api.content.saveMix({ mode: 'custom', ids: ['123'],
        activePreset: 'Morning', presets: [{ name: 'Morning', ids: ['123'], weights: { '123': 2 } }] })`), true);
    await run("renderPage('library')");
    assert.equal(await run("document.querySelectorAll('.lv-tab').length"), 7);
    assert.match(await run("document.getElementById('library-cards').textContent"), /Test Radio/);
    await tab('mixes');
    await until(async () => (await contents()).includes('Morning'), 'saved mix');
    assert.match(await contents(), /Weighted/);
    await run("document.querySelector('.lv-hero [aria-label=\"Edit mix\"]').click()");
    await until(() => run("!!document.querySelector('#mix-editor[open]')"), 'mix editor');
    assert.equal(await run("document.querySelector('.mix-presets input').value"), 'Morning');
    await run("document.getElementById('mix-cancel').click()");
    for (const [name, expected] of Object.entries({ liked: 'Liked Song', songs: 'Collected Song',
        artists: 'Test Artist', albums: 'Test Album', playlists: 'Saved Playlist' })) {
        await tab(name);
        assert.ok((await contents()).includes(expected), 'Missing ' + name);
    }
    await tab('songs');
    await run("document.querySelector('.lv-queue').click()");
    await until(() => run("AppState.playerState.queue?.[0]?.id === 'TR:10'"), 'queued collected song');
    await tab('liked');
    await run("document.querySelector('.lv-queue').click()");
    await until(() => run("AppState.playerState.queue?.[1]?.id === 'TR:1'"), 'queued liked song');
    const disliked = () => run(`[...document.querySelectorAll('.lv-toolbar button')]
        .find(button => button.textContent.startsWith('Disliked')).click()`);
    const confirm = () => run("document.querySelector('.lv-remove-dialog .stream-dialog-primary').click()");
    const openRemoval = () => run("document.querySelector('.lv-remove').click()");
    const closed = () => run("!document.querySelector('.lv-remove-dialog')");
    await disliked();
    await openRemoval();
    assert.match(await run("document.querySelector('.lv-remove-dialog').textContent"), /Test Radio/);
    await run("document.querySelector('.lv-remove-dialog .stream-dialog-secondary').click()");
    assert.equal(deletes.length, 0);
    await openRemoval();
    await confirm();
    await until(() => run("document.querySelector('.lv-remove-dialog .stream-dialog-status')?.textContent.includes('Could not remove')"), 'failed removal');
    assert.match(await contents(), /Disliked Song/);
    await confirm();
    await until(closed, 'remove dislike');
    assert.deepEqual(deletes, [{ feedbackId: 'fixture-dislike' }, { feedbackId: 'fixture-dislike' }]);
    assert.doesNotMatch(await contents(), /Disliked Song/);
    assert.equal(await run("AppState.playerState.queue.length"), 2);
    await tab('stations');
    assert.equal(await run("document.getElementById('library-cards').hidden"), false);
    await run('window.api.auth.logout()');
    await until(() => run('!AppState.isLoggedIn'), 'sign out');
    await login();
    await run("renderPage('library')");
    await tab('liked');
    await until(async () => (await contents()).includes('Liked Song'), 'library from disk');
    assert.equal(saved, 4, 'signing in again should not repeat the import');
    assert.match(await contents(), /Disliked 0/);
    await openRemoval();
    await confirm();
    await until(closed, 'remove like');
    assert.equal(deletes.length, 3);
    assert.deepEqual(deletes[2], { feedbackId: 'fixture-like' });
    assert.doesNotMatch(await contents(), /Liked Song/);
    await run("renderPage('settings'); document.getElementById('library-sync').click()");
    await until(() => saved > 4, 'manual sync');
    await run("document.getElementById('library-sync').click()");
    await until(() => run("document.getElementById('library-sync-status').textContent.includes('cancelled')"), 'cancellation');
    assert.equal(feedback, 5, 'each removal resolves only its own station and sign');
    console.log('Library smoke passed with local fixtures.');
}).then(() => finish(0), error => { console.error(error); finish(1); });

function finish(code) {
    clearTimeout(timeout);
    for (const win of BrowserWindow.getAllWindows()) win.destroy();
    fs.rmSync(directory, { force: true, recursive: true, maxRetries: 3 });
    app.exit(code);
}
