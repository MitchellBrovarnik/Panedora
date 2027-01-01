const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');
const source = fs.readFileSync('listening-history.js', 'utf8');
const archiveUI = fs.readFileSync('components.js', 'utf8') + '\n' + source + '\nshowArchive';
const { ListeningHistory, historyMatches } = vm.runInNewContext(
    source + '\n({ListeningHistory,historyMatches})',
    { crypto:require('node:crypto') });

test('record only opt-in metadata, isolate plays and exclude pauses and jumps', () => {
    const saved = [];
    const h = Object.assign(Object.create(ListeningHistory.prototype), {
        days:'off', write:async run => run({put:row => saved.push(row)}), changed() {}
    });
    const s = { track:'Alice', artist:'PEGGY', catalogId:'TR:12', trackToken:'private', audioURL:'private', stationName:'My Radio' };
    h.sample(s, 0, 0);
    assert.equal(saved.length,0);
    h.days = 'forever';
    h.sample(s, 0, 0);
    h.sample(s, 3, 3000);
    h.interrupt();
    h.sample(s, 230, 8000);
    h.sample(s, 232, 10000);
    h.sample({...s, trackToken:'another', catalogId:'private'}, 0, 11000);
    assert.equal(saved[0].catalogId, 'TR:12');
    assert.equal(saved.at(-1).catalogId, undefined);
    assert.equal(saved.at(-2).seconds,5);
    assert.notEqual(saved.at(-2).id, saved.at(-1).id);
    assert.ok(historyMatches(saved[0], 'peggy', 'radio'));
    assert.ok(!historyMatches(saved[0], 'peggy', 'shuffle'));
    assert.ok(!JSON.stringify(saved).includes('private'));
});

test('Smarter Shuffle reads only enabled, recent History and sends minimal recording metadata', async () => {
    const now = Date.now();
    const rows = [
        { started: now - 1, title: 'Song', artist: 'Band', album: 'Private', catalogId: 'TR:72' },
        { started: now - 10 * 3600000, title: 'Older entry', artist: 'Band', station: 'Private', feedback: 'thumbUp' },
        { started: now - 12 * 3600000, title: 'Expired', artist: 'Band' }
    ];
    let reads = 0;
    const snapshots = [];
    const h = Object.assign(Object.create(ListeningHistory.prototype), {
        days: 'off', recentRevision: 0,
        onRecent: data => snapshots.push(structuredClone(data)),
        scan: async visit => {
            reads++;
            for (const row of rows) if (visit(row) === false) return;
            assert.fail('stop scanning at the first expired play');
        }
    });
    await h.refreshRecent();
    assert.equal(reads, 0);
    assert.deepEqual(snapshots.pop(), []);
    h.days = 'forever';
    await h.refreshRecent();
    assert.deepEqual(snapshots.pop(), [
        { catalogId: 'TR:72', started: now - 1 },
        { artist: 'Band', title: 'Older entry', started: now - 10 * 3600000 }
    ]);
});

test('a delayed History scan cannot undo Clear history, turning History off or signing out', async () => {
    for (const action of ['clear', 'off', 'close']) {
        const snapshots = [];
        let finish;
        const h = Object.assign(Object.create(ListeningHistory.prototype), {
            days: 'forever', recentRevision: 0, changed() {}, db: { close() {} },
            write: async action => action({ getAll: () => ({ result: [] }), clear() {} }),
            onRecent: rows => snapshots.push(structuredClone(rows)),
            scan: visit => new Promise(resolve => {
                visit({ started: Date.now() - 1000, catalogId: 'TR:42' });
                finish = resolve;
            })
        });
        const pending = h.refreshRecent();
        if (action === 'off') { h.days = 'off'; await h.refreshRecent(); }
        else await h[action]();
        finish();
        await pending;
        assert.deepEqual(snapshots, action === 'close' ? [] : [[]]);
    }
});

function undoFixture(t) {
    const { window } = new JSDOM('<main></main>', { runScripts: 'outside-only', url: 'https://local.invalid/' });
    t.after(() => window.close());
    const { ListeningHistory, showArchive, recap } = window.eval(archiveUI + '\n;({ ListeningHistory, showArchive, recap })');
    let now = new Date(2027, 0, 1, 12).getTime();
    window.Date = class extends Date {
        constructor(...args) { super(...(args.length ? args : [now])); }
        static now() { return now; }
    };
    window.IDBKeyRange = { upperBound: value => value };
    const root = window.document.querySelector('main');
    const records = new Map(), recent = [];
    const history = Object.assign(Object.create(ListeningHistory.prototype), {
        days: 'forever', key: 'test', recentRevision: 0, lastPrune: now, changed() {},
        db: { close() {} }, error: e => assert.fail(e),
        onRecent: rows => recent.push(structuredClone(rows)),
        scan: async visit => {
            for (const row of [...records.values()].sort((a, b) => b.started - a.started)) {
                if (visit(row) === false) return;
            }
        },
        write: async action => action({
            getAll: () => ({ result: structuredClone([...records.values()]) }),
            clear: () => records.clear(),
            put: row => records.set(row.id, structuredClone(row)),
            index: () => ({ openKeyCursor: () => ({}) })
        })
    });
    const sample = (token, position, feedback = '') => history.sample({
        trackToken: token, track: 'Song', artist: 'Band', catalogId: 'TR:1', feedback
    }, position, now);
    return { history, root, records, recent, recap, sample, tick(ms) { now += ms; }, show: () => showArchive(history, root) };
}

test('undo joins a paused play with its original ID, timestamp and exact time without reviving a seek', async t => {
    const { history, records, sample, tick, recent, recap } = undoFixture(t);
    sample('a', 0);
    tick(7400);
    sample('a', 7.4);
    const { id, started } = history.active.row;
    history.interrupt();
    await history.clear();
    history.interrupt();
    assert.equal(records.size, 0);
    assert.deepEqual(recent.at(-1), []);
    tick(18000);
    sample('a', 50);
    tick(2400);
    sample('a', 52.4, 'thumbUp');
    assert.equal(records.get(id).seconds, 2);
    assert.equal(await history.undoClear(), true);
    assert.equal(await history.undoClear(), false);
    assert.deepEqual(recent.at(-1), [{ started, catalogId: 'TR:1' }]);
    assert.equal(records.get(id).seconds, 10, 'round 7.4 + 2.4 once');
    assert.equal(records.get(id).feedback, 'thumbUp');
    tick(5000);
    sample('a', 57.4, 'thumbUp');
    history.finish();
    assert.equal(records.size, 1);
    assert.equal(records.get(id).seconds, 15);
    const stats = recap(2027);
    records.forEach(stats.visit);
    assert.equal(stats.result().plays, 1);
    assert.equal(stats.result().hours[12], 15);
});

test('clearing while paused stays cleared at expiry, even after a delayed timer or close', async t => {
    const { history, records, sample, tick } = undoFixture(t);
    sample('a', 0);
    history.interrupt();
    await history.clear();
    assert.equal(await history.clear(), false);
    tick(29999);
    assert.equal(history.undoSeconds, 1);
    tick(1);
    assert.equal(await history.undoClear(), false);
    await history.close();
    assert.equal(records.size, 0);
    assert.equal(history.undo, null);
});

test('undo respects shorter retention and disabled recording when updating Shuffle', async t => {
    const { history, records, recent, sample, tick } = undoFixture(t);
    sample('a', 0);
    history.finish();
    tick(40 * 86400000);
    sample('b', 0);
    history.finish();
    await history.clear();
    await history.configure('30');
    await history.configure('off');
    await history.undoClear();
    assert.equal(records.size, 1);
    assert.deepEqual(recent.at(-1), []);
    await history.configure('forever');
    assert.equal(recent.at(-1).length, 1);
});

test('shorter retention dismisses Undo when it leaves no eligible plays', async t => {
    const { history, records, sample, tick } = undoFixture(t);
    sample('a', 0);
    history.finish();
    tick(40 * 86400000);
    await history.clear();
    assert.equal(history.undoSeconds, 30);
    await history.configure('30');
    assert.equal(history.undoSeconds, 0);
    assert.equal(await history.undoClear(), false);
    assert.equal(records.size, 0);
});

test('a failed clear or undo keeps its plays and permits retry without applying the same seconds twice', async t => {
    const { history, records, sample, tick } = undoFixture(t);
    const write = history.write;
    const fail = async () => { throw new Error('write failed'); };
    sample('a', 0);
    tick(6000);
    sample('a', 6);
    history.write = fail;
    await assert.rejects(history.clear(), /write failed/);
    assert.equal(history.active.row.seconds, 6);
    assert.equal(history.undoSeconds, 0);
    history.write = write;
    await history.clear();
    tick(5000);
    sample('a', 11);
    history.write = fail;
    await assert.rejects(history.undoClear(), /write failed/);
    assert.equal(history.active.row.seconds, 5);
    assert.equal(history.undoSeconds, 25);
    history.write = write;
    await history.undoClear();
    assert.equal(records.size, 1);
    assert.equal([...records.values()][0].seconds, 11);
});

test('overlapping playback writes and a track change during undo leave one row per actual play', async t => {
    const { history, sample, records, tick } = undoFixture(t);
    const write = history.write;
    const gate = Promise.withResolvers();
    sample('a', 0);
    tick(6000);
    sample('a', 6);
    await history.clear();
    history.write = async action => { await write(action); await gate.promise; };
    const restoring = history.undoClear();
    tick(5000);
    sample('a', 11);
    sample('b', 0);
    tick(10000);
    sample('b', 10);
    assert.equal(await history.undoClear(), false);
    assert.equal(await history.clear(), false);
    gate.resolve();
    await restoring;
    assert.deepEqual([...records.values()].map(row => row.seconds), [11, 10]);
});

test('a failed clear during a track change saves the unflushed end of the first play', async t => {
    const { history, sample, records, tick } = undoFixture(t);
    sample('a', 0);
    tick(8000);
    sample('a', 8);
    const write = history.write;
    const gate = Promise.withResolvers();
    history.write = () => gate.promise;
    const clearing = history.clear();
    sample('b', 0);
    history.write = write;
    gate.reject(new Error('aborted'));
    await assert.rejects(clearing, /aborted/);
    assert.deepEqual([...records.values()].map(row => row.seconds), [8, 0]);
});

test('an outstanding checkpoint cannot hide the first new row after clearing during playback', async t => {
    const { history, root, show, sample, tick } = undoFixture(t);
    show();
    sample('a', 0);
    await history.clear();
    tick(1000);
    sample('a', 1);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(root.querySelectorAll('.archive-row').length, 1);
});

test('leaving History and coming back preserves the deadline and refreshes an open Wrapped', async t => {
    const { history, root, show, sample, tick } = undoFixture(t);
    const find = selector => root.querySelector(selector);
    const settle = () => new Promise(resolve => setImmediate(resolve));
    sample('a', 0);
    tick(10000);
    sample('a', 10);
    history.finish();
    show();
    await history.clear();
    root.replaceChildren();
    history.changed = () => {};
    tick(15000);
    show();
    find('[data-view="wrapped"]').click();
    await settle();
    assert.match(find('#archive-recap').textContent, /No listening time/);
    assert.match(find('#archive-undo').textContent, /15s/);
    assert.equal(find('#archive-clear').hidden, true);
    find('#archive-undo').click();
    await settle();
    assert.match(find('#archive-recap').textContent, /1 play · 1 song/);
    assert.equal(find('#archive-undo').hidden, true);
    assert.equal(find('#archive-clear').hidden, false);
});

test('Wrapped separates years, ignores short skips in charts, and finds new artists', () => {
    const totals = vm.runInNewContext(fs.readFileSync('listening-history.js', 'utf8') + '\nrecap(2027)');
    for (const [year, artist, seconds] of [[2027,'A',60],[2027,'B',180],[2027,'C',5],[2026,'B',90]]) {
        totals.visit({started:new Date(year,4,22,23).getTime(), artist, title:'Single', station:'Radio', seconds});
    }
    const summary = totals.result();
    assert.equal(summary.previous,2);
    assert.equal(summary.plays,2);
    assert.equal(summary.unique,2);
    assert.equal(summary.minutes,4);
    assert.equal(summary.hours[23], 245, 'Short skips still contribute their listening seconds to the hourly totals');
    assert.equal(summary.weekdays[5], 245, 'Saturday includes this year’s listening and short skips');
    assert.equal(summary.weekdays[4], 0, 'Friday from the previous year is outside the recap');
    assert.equal(summary.personality,'Night owl');
    assert.equal(summary.discovery,'A');
});

test('History shows saved ratings and active listening totals without rescanning every checkpoint', async t => {
    const { window } = new JSDOM('<main></main>', { runScripts: 'outside-only' });
    t.after(() => window.close());
    const root = window.document.querySelector('main');
    const settle = () => new Promise(resolve => setImmediate(resolve));
    const records = new Map();
    let scans = 0;
    const history = Object.assign(Object.create(ListeningHistory.prototype), {
        days: 'forever',
        write: async action => action({ put: row => records.set(row.id, row) }),
        scan: async visit => { scans++; records.forEach(visit); },
        error: error => assert.fail(error)
    });
    window.eval(archiveUI)(history, root);
    const song = { trackToken: 'test', track: 'Current song', artist: 'Artist' };
    const start = Date.now();
    const sample = seconds => history.sample(song, seconds, start + seconds * 1000);
    sample(0);
    await settle();
    const rating = () => root.querySelector('.archive-row span:last-child').textContent;
    assert.equal(rating(), '');
    root.querySelector('[data-view="stats"]').click();
    await settle();
    const panel = root.querySelector('#archive-recap');
    assert.match(panel.textContent, /No listening time/);
    sample(10);
    await settle();
    assert.match(panel.textContent, /1 play · 1 song ·/);
    const afterFirstPlay = scans;
    sample(20);
    await settle();
    assert.equal(scans, afterFirstPlay);
    for (let seconds = 30; seconds <= 60; seconds += 10) sample(seconds);
    history.interrupt();
    await settle();
    assert.equal(panel.querySelector('h2').textContent, '1 minute');
    assert.ok(panel.querySelector('[data-duration="1 min listened"]'));
    const paused = scans;
    history.interrupt();
    await settle();
    assert.equal(scans, paused, 'Repeated pause/end events leave the chart alone');
    history.active.row.feedback = 'thumbUp';
    history.save();
    await settle();
    assert.equal(scans, paused + 1, 'A rating alone should only update the list');
    root.querySelector('[data-view="list"]').click();
    assert.equal(rating(), 'Liked');
    song.feedback = 'thumbDown';
    sample(60);
    await settle();
    assert.equal(rating(), 'Disliked');
    song.feedback = '';
    sample(61);
    await settle();
    assert.equal(rating(), '');
});

test('live Statistics and Wrapped updates preserve keyboard navigation without reclaiming focus', async t => {
    const { window } = new JSDOM('<main></main>', { runScripts: 'outside-only' });
    t.after(() => window.close());
    const { document } = window;
    const root = document.querySelector('main');
    const settle = () => new Promise(resolve => setImmediate(resolve));
    const row = { title: 'Current song', artist: 'Artist', station: 'Radio', seconds: 10, started: Date.now() };
    const history = { days: 'forever', scan: async visit => visit(row), error: error => assert.fail(error) };
    window.eval(archiveUI)(history, root);
    const panel = root.querySelector('#archive-recap');
    const refresh = () => {
        row.seconds += 60;
        history.changed({ insights: true });
        return settle();
    };
    const move = key => document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', { key }));
    for (const view of ['stats', 'wrapped']) {
        const tab = root.querySelector('[data-view="' + view + '"]');
        tab.click();
        await settle();
        const grouping = view === 'stats' ? 'weekday' : 'hour';
        const selector = '[data-grouping="' + grouping + '"]';
        panel.querySelector(selector).click();
        panel.querySelector(selector).focus();
        await refresh();
        assert.equal(document.activeElement, panel.querySelector(selector));
        assert.equal(document.activeElement.getAttribute('aria-pressed'), 'true');

        const stop = () => panel.querySelector('.recap-bar[tabindex="0"]');
        const peak = stop().dataset.period;
        stop().focus();
        move('ArrowLeft');
        const selected = document.activeElement.dataset.period;
        assert.notEqual(selected, peak);
        await refresh();
        assert.equal(document.activeElement.dataset.period, selected);
        assert.equal(document.activeElement, stop());
        assert.equal(stop().hasAttribute('data-highlighted'), true);
        assert.equal(panel.querySelectorAll('.recap-bar[tabindex="0"]').length, 1);
        move('ArrowRight');
        assert.equal(document.activeElement.dataset.period, peak);
        move('ArrowLeft');
        const pending = refresh();
        tab.focus();
        await pending;
        assert.equal(document.activeElement, tab);
        assert.equal(stop().dataset.period, selected);
    }
    panel.querySelector('.archive-save-recap').focus();
    await refresh();
    assert.equal(document.activeElement, panel.querySelector('.archive-save-recap'));
});

test('History confirms retention and deletion inside the app and only applies accepted actions', async t => {
    const { window } = new JSDOM('<main></main>', { runScripts: 'outside-only' });
    t.after(() => window.close());
    window.confirm = () => assert.fail('History must not block the renderer with window.confirm');
    window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    window.HTMLDialogElement.prototype.close = function (value) {
        this.open = false;
        if (value !== undefined) this.returnValue = value;
        this.dispatchEvent(new window.Event('close'));
    };
    const showArchive = window.eval(archiveUI);
    const root = window.document.querySelector('main');
    const changes = [];
    const history = {
        days: '365',
        scan: async () => {},
        configure: async days => { changes.push(days); history.days = days; },
        clear: async () => { changes.push('clear'); },
        error: error => assert.fail(error)
    };
    showArchive(history, root);
    const days = root.querySelector('#archive-days');
    const dialog = root.querySelector('#archive-confirm');
    const choose = value => {
        days.click();
        root.querySelector(`#archive-days-menu [value="${value}"]`).click();
    };

    choose('30');
    assert.equal(dialog.open, true);
    assert.match(dialog.textContent, /older than 30 days/);
    assert.equal(days.value, '365');
    dialog.close('cancel');
    assert.deepEqual(changes, []);

    choose('30');
    dialog.close('confirm');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(days.value, '30');
    assert.deepEqual(changes, ['30']);

    const clear = root.querySelector('#archive-clear');
    clear.click();
    assert.match(dialog.textContent, /30 seconds to undo/);
    assert.match(dialog.textContent, /Signing out or quitting/);
    dialog.close(); // Escape closes the dialog without a return value.
    assert.deepEqual(changes, ['30']);
    clear.click();
    dialog.close('confirm');
    assert.deepEqual(changes, ['30', 'clear']);

    choose('off');
    assert.equal(dialog.open, false);
    assert.deepEqual(changes, ['30', 'clear', 'off']);
});

test('History filters by the themed time presets and supports keyboard navigation', async t => {
    const { window } = new JSDOM('<main></main>', { runScripts: 'outside-only' });
    t.after(() => window.close());
    const now = new window.Date(2026, 11, 13, 12).getTime();
    window.Date.now = () => now;
    const time = (title, hoursAgo) => ({ title, artist: '', album: '', station: 'Radio', started: now - hoursAgo * 3600000 });
    const records = [time('Latest', 1), time('Yesterday', 24), time('Five days ago', 120),
        time('Three weeks ago', 504), time('Last year', 8760)];
    const root = window.document.querySelector('main');
    window.eval(archiveUI)({
        days: 'forever',
        scan: async visit => {
            for (const row of records) if (visit(row) === false) break;
        },
        error: error => assert.fail(error)
    }, root);
    const settle = () => new Promise(resolve => setImmediate(resolve));
    const results = () => [...root.querySelectorAll('.archive-row span:nth-child(2)')].map(row => row.textContent);
    const range = root.querySelector('#archive-range');
    const menu = root.querySelector('#archive-range-menu');
    const options = [...menu.querySelectorAll('[role="option"]')];
    const key = key => window.document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true }));

    await settle();
    assert.deepEqual(results(), records.map(row => row.title));
    assert.equal(root.querySelector('input[type="date"]'), null);
    assert.equal(menu.hidden, true);
    for (const [index, count] of [[1, 2], [2, 3], [3, 4]]) {
        range.click();
        assert.equal(menu.hidden, false);
        assert.equal(window.document.activeElement, options[index - 1]);
        key('ArrowDown');
        assert.equal(window.document.activeElement, options[index]);
        options[index].click();
        await settle();
        assert.deepEqual(results(), records.slice(0, count).map(row => row.title));
        assert.equal(options[index].getAttribute('aria-selected'), 'true');
        assert.equal(range.textContent.trim(), options[index].textContent.trim());
        assert.equal(menu.hidden, true);
        assert.equal(window.document.activeElement, range);
    }

    range.click();
    key('Home');
    assert.equal(window.document.activeElement, options[0]);
    key('Escape');
    assert.equal(menu.hidden, true);
    assert.equal(options[3].getAttribute('aria-selected'), 'true');
    assert.equal(window.document.activeElement, range);

    range.click();
    root.querySelector('input[type="search"]').focus();
    assert.equal(menu.hidden, true);

    range.click();
    options[0].click();
    await settle();
    assert.deepEqual(results(), records.map(row => row.title));
});

test('Wrapped uses the themed year menu and displays the selected recap', async t => {
    const { window } = new JSDOM('<main></main>', { runScripts: 'outside-only' });
    t.after(() => window.close());
    const RealDate = window.Date;
    window.Date = class extends RealDate {
        constructor(...args) { super(...(args.length ? args : [2027, 5, 1])); }
    };
    const track = (year, title, seconds) => ({ title, artist: title, album: '', station: 'Radio', seconds,
        started: new RealDate(year, 4, 22, 23).getTime() });
    const tracks = [track(2027, 'Current artist', 180), track(2026, 'Previous artist', 60)];
    const root = window.document.querySelector('main');
    window.eval(archiveUI)({ days: 'forever', scan: async visit => tracks.forEach(visit),
        error: error => assert.fail(error) }, root);
    const settle = () => new Promise(resolve => setImmediate(resolve));
    const year = root.querySelector('#archive-year');
    const panel = root.querySelector('#archive-recap');
    assert.equal(year.parentElement.hidden, true);

    root.querySelector('[data-view="stats"]').click();
    await settle();
    assert.match(panel.textContent, /4 minutes/);
    assert.equal(year.parentElement.hidden, true);
    const bars = [...panel.querySelectorAll('.recap-bar')];
    const tooltip = panel.querySelector('.recap-chart-tooltip');
    assert.equal(bars.length, 24);
    assert.equal(bars[23].hasAttribute('title'), false);
    assert.equal(tooltip.hidden, true);
    bars[23].dispatchEvent(new window.Event('pointerenter'));
    assert.equal(bars[23].hasAttribute('data-highlighted'), true);
    assert.equal(tooltip.hidden, false);
    assert.match(tooltip.textContent, /23:00–00:00.*4 min listened/);
    bars[23].dispatchEvent(new window.Event('pointerleave'));
    assert.equal(tooltip.hidden, true);
    assert.equal(bars[23].hasAttribute('data-highlighted'), false);

    bars[23].focus();
    bars[23].dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    assert.equal(window.document.activeElement, bars[0]);
    assert.match(tooltip.textContent, /00:00–01:00.*No listening/);

    // A click on a keyboard-focused bar clears the keyboard highlight too.
    bars[0].dispatchEvent(new window.Event('pointerenter'));
    bars[0].dispatchEvent(new window.Event('pointerdown'));
    bars[0].click();
    bars[0].dispatchEvent(new window.Event('pointerleave'));
    assert.equal(tooltip.hidden, true);
    assert.equal(bars[0].hasAttribute('data-highlighted'), false);

    const dayGrouping = panel.querySelector('[data-grouping="weekday"]');
    dayGrouping.click();
    assert.equal(dayGrouping.getAttribute('aria-pressed'), 'true');
    const dayBars = [...panel.querySelectorAll('.recap-bar')];
    assert.equal(dayBars.length, 7);
    assert.equal(panel.querySelector('.recap-chart').classList.contains('recap-weekday-chart'), true);
    assert.equal(panel.querySelector('.recap-weekdays').hidden, false);
    assert.deepEqual([...panel.querySelectorAll('.recap-weekdays span')].map(label => label.textContent),
        ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
    dayBars[5].dispatchEvent(new window.Event('pointerenter'));
    assert.match(panel.querySelector('.recap-chart-tooltip').textContent, /Saturday.*3 min listened/);
    assert.match(dayBars[4].getAttribute('aria-label'), /Friday, 1 min listened/);
    // jsdom's programmatic focus is keyboard-visible unless we simulate pointer focus.
    dayBars[5].matches = selector => selector !== ':focus-visible';
    dayBars[5].dispatchEvent(new window.Event('pointerdown'));
    dayBars[5].focus();
    dayBars[5].click();
    dayBars[5].dispatchEvent(new window.Event('pointerleave'));
    assert.equal(panel.querySelector('.recap-chart-tooltip').hidden, true);
    assert.equal(dayBars[5].hasAttribute('data-highlighted'), false);

    const wrapped = root.querySelector('[data-view="wrapped"]');
    wrapped.click();
    await settle();
    assert.equal(wrapped.getAttribute('aria-pressed'), 'true');
    assert.equal(year.parentElement.hidden, false);
    assert.match(panel.textContent, /3 minutes/);
    assert.equal(panel.querySelector('.archive-save-recap').textContent, 'Save recap as PNG');
    assert.equal(panel.querySelectorAll('.recap-bar').length, 7, 'Keep weekday mode when changing views');
    assert.match(panel.querySelectorAll('.recap-bar')[4].getAttribute('aria-label'), /Friday, No listening/);

    year.click();
    root.querySelector('#archive-year-menu [value="2026"]').click();
    await settle();
    assert.equal(year.value, '2026');
    assert.equal(panel.querySelector('h2').textContent, '1 minute');
    assert.match(panel.textContent, /1 play · 1 song ·/);
    assert.match(panel.textContent, /Previous artist/);
    assert.doesNotMatch(panel.textContent, /Current artist/);
    panel.querySelector('[data-grouping="hour"]').click();
    assert.equal(panel.querySelector('.recap-weekdays').hidden, true);
    assert.equal(panel.querySelectorAll('.recap-bar').length, 24);
    assert.equal(panel.querySelector('.recap-chart').classList.contains('recap-weekday-chart'), false);
});
