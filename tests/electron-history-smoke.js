// Real IndexedDB, native confirmation and a real 30-second deadline.
// Run with electron tests/electron-history-smoke.js. No Pandora account needed.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { app, BrowserWindow } = require('electron');

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'panedora-history-test-'));
app.setPath('userData', directory);
app.disableHardwareAcceleration();
const timeout = setTimeout(() => finish(1, 'History smoke timed out'), 60000);

// Runs in a sandboxed renderer loading the same scripts as the desktop app.
async function exercise() {
    const errors = [];
    const history = new ListeningHistory('listener', () => {}, e => errors.push(String(e)));
    await history.configure('forever');
    const root = document.querySelector('main');
    const find = selector => document.querySelector(selector);
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
    async function until(check, message) {
        const end = Date.now() + 4000;
        while (!check()) {
            if (Date.now() > end) throw new Error(message + ' ' + errors.join(', '));
            await wait(20);
        }
    }
    const rows = async () => {
        const result = [];
        await history.scan(row => result.push(row));
        return result.reverse();
    };
    const start = Date.now() - 120000;
    const sample = (n, position) => history.sample({
        track: 'Song', trackToken: 'token-' + n, catalogId: 'TR:10', artist: 'Artist', stationName: 'Radio'
    }, position, start + (n * 20 + position) * 1000);
    sample(0, 0);
    sample(0, 9); // A short skip counts toward time, but not rankings.
    sample(1, 0);
    sample(1, 10);
    sample(2, 0);
    sample(2, 6); // Unflushed seconds in the middle of a song.
    const before = await rows();
    showArchive(history, root);
    find('[data-view="stats"]').click();
    await until(() => find('#archive-recap').textContent.includes('1 play ·'), 'Missing statistics');
    find('#archive-clear').click();
    find('#archive-confirm-action').click();
    const undo = () => find('#archive-undo')?.checkVisibility() && !find('#archive-undo').disabled;
    await until(() => undo() && find('#archive-recap').textContent.includes('No listening time'), 'Missing undo');
    const cleared = await rows();
    sample(2, 12);
    // This replay has the same recording ID, but a distinct play ID.
    sample(3, 0);
    sample(3, 10);
    history.finish();
    const replay = (await rows()).at(-1);
    const button = find('#archive-undo');
    button.click();
    button.click();
    await until(() => !undo() && find('#archive-recap').textContent.includes('3 plays · 1 song'), 'Wrong totals');
    const restored = await rows();
    const stats = recap();
    restored.forEach(stats.visit);
    await history.close();
    return {
        ids: [...before, replay].map(row => row.id), cleared, restored,
        seconds: stats.result().hours.reduce((a, b) => a + b, 0), errors
    };
}

app.whenReady().then(async () => {
    const html = path.join(directory, 'history.html');
    const src = name => pathToFileURL(path.join(__dirname, '..', name)).href;
    fs.writeFileSync(html, `<!doctype html><meta charset="utf-8"><main></main>
        <script src="${src('components.js')}"></script><script src="${src('listening-history.js')}"></script>`);
    const win = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false } });
    const run = code => win.webContents.executeJavaScript(code);
    await win.loadFile(html);
    const { ids, cleared, restored, seconds, errors } = await run(`(${exercise})()`);
    assert.deepEqual(errors, []);
    assert.deepEqual(cleared, []);
    assert.equal(new Set(ids).size, 4);
    assert.deepEqual(restored.map(row => row.id), ids);
    assert.deepEqual(restored.map(row => row.seconds), [9, 10, 12, 10]);
    assert.equal(seconds, 41);

    await win.loadFile(html);
    await run(`
        window.openFixture = id => new ListeningHistory(id, () => {}, e => { throw e; });
        window.read = async h => { const rows = []; await h.scan(row => rows.push(row)); return rows.reverse(); };
        window.archive = openFixture('listener');
        void 0;
    `);
    assert.deepEqual(await run('read(archive)'), restored);
    await run('archive.clear()');
    await run(`
        archive.sample({ track: 'New', trackToken: 'new' }, 0);
        archive.finish();
        showArchive(archive, document.querySelector('main'));
    `);
    const visible = '!!document.querySelector("#archive-undo")?.checkVisibility()';
    assert.equal(await run(visible), true);
    await new Promise(resolve => setTimeout(resolve, 28000));
    assert.equal(await run(visible), true);
    await new Promise(resolve => setTimeout(resolve, 3000));
    assert.equal(await run(visible), false);
    await run('archive.undoClear()');
    assert.deepEqual((await run('read(archive)')).map(row => row.title), ['New']);
    await run('archive.clear()');
    await run('archive.close()');
    for (const id of ['another', 'listener']) {
        assert.deepEqual(await run(`(async () => {
            const h = openFixture('${id}');
            await h.undoClear();
            const rows = await read(h);
            await h.close();
            return rows;
        })()`), []);
    }
    console.log('History undo, statistics, reload, expiry and account isolation passed.');
}).then(() => finish(0), error => finish(1, error));

function finish(code, error) {
    if (error) console.error(error);
    clearTimeout(timeout);
    for (const win of BrowserWindow.getAllWindows()) win.destroy();
    fs.rmSync(directory, { recursive: true, force: true, maxRetries: 3 });
    app.exit(code);
}
