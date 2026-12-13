const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');
const source = fs.readFileSync('listening-history.js', 'utf8');
const { ListeningHistory, historyMatches } = vm.runInNewContext(
    source + '\n({ListeningHistory,historyMatches})',
    { crypto:require('node:crypto') });

test('record only opt-in metadata, isolate plays and exclude pauses and jumps', () => {
    const saved = [];
    const h = Object.assign(Object.create(ListeningHistory.prototype), {
        days:'off', write:async run => run({put:row => saved.push(row)}), changed() {}
    });
    const s = { track:'Alice', artist:'PEGGY', trackToken:'private', audioURL:'private', stationName:'My Radio' };
    h.sample(s, 0, 0);
    assert.equal(saved.length,0);
    h.days = 'forever';
    h.sample(s, 0, 0);
    h.sample(s, 3, 3000);
    h.interrupt();
    h.sample(s, 230, 8000);
    h.sample(s, 232, 10000);
    h.sample({...s, trackToken:'another'}, 0, 11000);
    assert.equal(saved.at(-2).seconds,5);
    assert.notEqual(saved.at(-2).id, saved.at(-1).id);
    assert.ok(historyMatches(saved[0], 'peggy', '', 'radio'));
    assert.ok(!historyMatches(saved[0], 'peggy', '', 'shuffle'));
    assert.ok(!JSON.stringify(saved).includes('private'));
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
    const showArchive = window.eval(source + '\nshowArchive');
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
        days.value = value;
        days.dispatchEvent(new window.Event('change'));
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
    assert.match(dialog.textContent, /permanently deletes/);
    dialog.close(); // Escape closes the dialog without a return value.
    assert.deepEqual(changes, ['30']);
    clear.click();
    dialog.close('confirm');
    assert.deepEqual(changes, ['30', 'clear']);

    choose('off');
    assert.equal(dialog.open, false);
    assert.deepEqual(changes, ['30', 'clear', 'off']);
});
