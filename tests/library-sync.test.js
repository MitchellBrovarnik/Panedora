const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { LibrarySync } = require('../library-sync');
const { readLibrary } = require('../library-reader');

const song = { id: 'TR:1', name: 'First' };
const other = { id: 'TR:2', name: 'Second' };

async function fixture(t) {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'panedora-sync-'));
    t.after(() => fs.rm(directory, { force: true, recursive: true }));
    const api = { isAuthenticated: () => true, hasPremiumAccess: () => true };
    const changes = [];
    const options = { api, directory, premium: true, listenerId: '190', account: 'listener:190',
        publish: update => changes.push(update) };
    return { api, changes, options, last: () => changes.filter(c => c.library).at(-1).library };
}

test('one automatic import per account, disk-only startup, then an explicit refresh', async t => {
    const { api, options, changes, last } = await fixture(t);
    let requests = 0;
    api.request = async (endpoint, body, { background }) => {
        requests++;
        assert.equal(background, true);
        if (endpoint.endsWith('/getStations')) return {
            stations: [{ stationId: '88' }, { stationId: '99' }], totalStations: 2 };
        if (endpoint.endsWith('/getStationFeedback')) return {
            total: 1, feedback: [{ musicId: body.positive ? 'S1' : 'S2', stationId: body.stationId,
                trackToken: 'do-not-forward', feedbackId: 'private-feedback' }] };
        const id = (body.request.typePrefixes?.[0] || 'PL') + ':42';
        return { totalCount: 1, items: [{ pandoraId: id, name: 'Saved', authToken: 'do-not-forward' }] };
    };
    options.read = (client, params) => readLibrary(client, { ...params, delayMs: 0 });
    const first = new LibrarySync(options);
    await first.open();
    assert.equal(first.start(), false);
    await first.pending;
    assert.equal(requests, 9);
    assert.ok(last().lastSync);
    assert.deepEqual(last().liked[0].stationIds, ['88', '99']);
    assert.deepEqual(last().disliked[0].stationIds, ['88', '99']);
    assert.equal(last().songs[0].id, 'TR:42');
    assert.equal(last().playlists[0].id, 'PL:42');
    assert.doesNotMatch(JSON.stringify(changes), /do-not-forward|private-feedback/);
    await first.close();
    const fresh = new LibrarySync(options);
    await fresh.open();
    assert.equal(requests, 9);
    assert.equal(last().liked[0].id, 'TR:1');
    assert.equal(fresh.start(), true);
    await fresh.pending;
    assert.equal(requests, 18);
    await fresh.close();
});

test('concurrent rating and undo beat an older page, including across reload', async t => {
    const { options, last } = await fixture(t);
    const started = Promise.withResolvers(), gate = Promise.withResolvers();
    options.read = async (_, callbacks) => {
        started.resolve();
        await gate.promise;
        callbacks.onStation('1', [{ ...song, positive: true }, { ...other, positive: false }]);
        callbacks.onStation('2', [{ ...song, positive: true }]);
        return { complete: true };
    };
    const sync = new LibrarySync(options);
    await sync.open();
    await started.promise;
    sync.rate('1', song, false);
    sync.rate('1', other, null);
    assert.equal(last().disliked[0].id, 'TR:1');
    gate.resolve();
    await sync.pending;
    await sync.close();
    const fresh = new LibrarySync(options);
    await fresh.open();
    assert.deepEqual(last().liked.map(r => r.stationIds), [['2']]);
    assert.deepEqual(last().disliked.map(r => r.stationIds), [['1']]);
    assert.equal(last().disliked[0].id, 'TR:1');
    await fresh.close();
});

test('sync keeps live Shuffle and Thumbprint ratings while clearing empty or removed stations', async t => {
    const { options, api, last } = await fixture(t);
    options.premium = false;
    api.hasPremiumAccess = () => false;
    const stations = [{ stationId: '11', stationType: 'QUICKMIX' }, { stationId: '12', isThumbprint: true },
        { stationId: '13' }, { stationId: '14' }];
    const feedback = [];
    api.request = async (endpoint, body) => {
        if (endpoint.endsWith('/getStations')) return { totalStations: stations.length, stations };
        feedback.push(body.stationId);
        return { total: 0, feedback: [] };
    };
    options.read = (client, params) => readLibrary(client, { ...params, delayMs: 0 });
    const sync = new LibrarySync(options);
    await sync.open();
    await sync.pending;
    sync.rate('11', song, true);
    sync.rate('12', other, false);
    sync.rate('13', song, true);
    sync.rate('14', other, false);
    assert.deepEqual(last().liked[0].stationIds, ['11', '13']);
    assert.deepEqual(last().disliked[0].stationIds, ['12', '14']);
    stations.pop();
    assert.equal(sync.start(), true);
    await sync.pending;
    await sync.close();
    const fresh = new LibrarySync(options);
    await fresh.open();
    assert.deepEqual(feedback, ['13', '13', '14', '14', '13', '13']);
    assert.deepEqual(last().liked, [{ ...song, positive: true, stationIds: ['11'] }]);
    assert.deepEqual(last().disliked, [{ ...other, positive: false, stationIds: ['12'] }]);
    await fresh.close();
});

test('a successful thumb write clears the save warning after retrying earlier changes', async t => {
    const { options, changes } = await fixture(t);
    const sync = new LibrarySync({ ...options, read: async () => ({ complete: true }) });
    await sync.open();
    await sync.pending;
    const failure = t.mock.method(fs, 'rename', async () => { throw new Error('temporary lock'); });
    sync.rate('1', song, true);
    assert.equal(await sync.store.flush(), false);
    assert.match(changes.at(-1).status.error, /could not save/);
    failure.mock.restore();
    sync.rate('1', other, false);
    assert.equal(await sync.store.flush(), true);
    assert.equal(changes.at(-1).status.error, null);
    await sync.close();
    const cache = JSON.parse(await fs.readFile(sync.store.file, 'utf8'));
    assert.deepEqual(cache.stations['1'], [{ ...song, positive: true }, { ...other, positive: false }]);
});

test('cancelling preserves verified rows, rejects stale callbacks and requires a manual retry', async t => {
    const { options, changes, last } = await fixture(t);
    const started = Promise.withResolvers();
    let runs = 0;
    options.read = async (_, callbacks) => {
        runs++;
        callbacks.onCollection('songs', [song]);
        started.resolve();
        await new Promise(resolve => callbacks.signal.addEventListener('abort', resolve));
        callbacks.onCollection('songs', [other]);
        return { complete: true };
    };
    const sync = new LibrarySync(options);
    await sync.open();
    await started.promise;
    assert.equal(sync.cancel(), true);
    assert.equal(sync.cancel(), false);
    await sync.pending;
    assert.match(changes.at(-1).status.error, /cancelled/);
    assert.equal(last().lastSync, null);
    sync.rate('1', song, true);
    assert.equal(await sync.store.flush(), true);
    assert.match(changes.at(-1).status.error, /cancelled/);
    await sync.close();
    const next = new LibrarySync(options);
    await next.open();
    assert.deepEqual(last().songs, [song]);
    assert.equal(runs, 1);
    await next.close();
});

test('logout retires in-flight callbacks and a new listener never sees the previous snapshot', async t => {
    const { options, changes, last } = await fixture(t);
    const gate = Promise.withResolvers(), started = Promise.withResolvers();
    options.read = async (_, c) => {
        c.onCollection('songs', [song]);
        started.resolve();
        await gate.promise;
        c.progress({ stage: 'obsolete' });
        c.onStation('1', [{ ...other, positive: true }]);
        return { complete: true };
    };
    const first = new LibrarySync(options);
    await first.open();
    await started.promise;
    await first.close();
    const second = new LibrarySync({ ...options, account: 'listener:999', listenerId: '999',
        read: async () => { throw new Error('private-service-error'); } });
    await second.open();
    await second.pending;
    const count = changes.length;
    first.rate('1', other, true);
    gate.resolve();
    await first.pending;
    assert.equal(changes.length, count);
    assert.deepEqual(last().songs, []);
    assert.deepEqual(last().liked, []);
    assert.doesNotMatch(changes.at(-1).status.error, /private-service-error/);
    await second.close();
});

test('an unreadable file never starts a new import or masks a disk error as success', async t => {
    const { options, changes } = await fixture(t);
    const sync = new LibrarySync(options);
    await fs.mkdir(sync.store.file, { recursive: true });
    await sync.open();
    assert.equal(sync.start(), false);
    assert.equal(changes.at(-1).status.unavailable, true);
    await sync.close();
});
