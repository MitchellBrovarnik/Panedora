const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');

function setupLibrary(t) {
    const { window } = new JSDOM('<div id="page-content"></div>', { runScripts: 'outside-only' });
    t.after(() => window.close());
    window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    window.HTMLDialogElement.prototype.close = function () { this.open = false; };
    window.api = { content: {} };
    const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    window.eval(read('components.js') + '\n' + read('renderer.js') + `
        document.removeEventListener('DOMContentLoaded', init);
        window.ui = { AppState, renderLibraryPage, editLocalMix, openDiagnosticLog };
    `);
    const { AppState } = window.ui;
    AppState.isLoggedIn = true;
    AppState.stations = ['First Radio', 'Second Radio'].map((name, index) => ({
        id: String(index), stationId: String(index), name
    }));
    return { window, ...window.ui, find: selector => window.document.querySelector(selector) };
}

test('the diagnostic preview only shows a Shuffle song count when tracing is enabled', async t => {
    const { window, openDiagnosticLog, find } = setupLibrary(t);
    window.document.body.innerHTML = `<div id="diagnostics-notice"></div><dialog id="diagnostics-dialog">
        <textarea id="diagnostics-preview"></textarea><p id="diagnostics-previous-exit"></p>
        <p id="diagnostics-status"></p><button id="diagnostics-copy"></button></dialog>`;
    for (const [shuffleSongs, label] of [[0, '0 songs'], [1, '1 song'], [12, '12 songs'], [undefined, '']]) {
        window.api.diagnostics = { report: async () => ({ text: 'fixture', shuffleSongs }) };
        await openDiagnosticLog();
        assert.equal(find('#diagnostics-status').textContent, label ? 'Shuffle mode trace · ' + label + ' in log' : '');
        assert.equal(find('#diagnostics-preview').value, 'fixture');
        find('#diagnostics-dialog').close();
    }
});

test('Library filters the visible Shuffle Stations shortcut once with or without a saved shuffle row', t => {
    const { AppState, renderLibraryPage, find } = setupLibrary(t);
    function check(query, count, cards, shuffle) {
        AppState.libraryFilter = query;
        renderLibraryPage();
        assert.equal(find('.library-count').textContent, count);
        assert.equal(find('#library-cards').querySelectorAll('.card').length, cards);
        assert.equal(!!find('#library-shuffle-card'), shuffle);
        assert.equal(!!find('#library-cards .empty-state'), cards === 0);
    }
    for (const saved of [false, true]) {
        if (saved) AppState.stations.push({ id: 's', name: 'Shuffle Stations', isShuffle: true });
        check('', '2 Stations + Shuffle', 3, true);
        check('SHUFFLE Stations', 'Shuffle Stations', 1, true);
        check('stations', 'Shuffle Stations', 1, true);
        check('First', '1 of 2 stations', 1, false);
        check('Absent', '0 of 2 stations', 0, false);
    }
});

test('Save distinguishes next-song tuning from other changes to the playing mix', async t => {
    const { window, AppState, editLocalMix, find } = setupLibrary(t);
    const playing = { name: 'Daily', ids: ['0', '1'], tuneMode: 'Discovery' };
    AppState.playerState.shuffleMix = playing;
    window.api.content.getMix = async () => ({ mode: 'custom', ids: playing.ids,
        activePreset: 'Daily', presets: [playing, { name: 'Other', ids: ['1'] }] });
    await editLocalMix();
    const hint = () => find('#mix-editor [role=status]').textContent;
    const change = (selector, value) => {
        find(selector).value = value;
        find(selector).dispatchEvent(new window.Event('change', { bubbles: true }));
    };
    assert.doesNotMatch(hint(), /next song/);
    find('#mix-preload').click();
    assert.match(hint(), /Preloading changes when you save/);
    assert.doesNotMatch(hint(), /next song|next time/);
    find('#mix-preload').click();
    change('#mix-tune', '');
    assert.match(hint(), /next song/);
    assert.doesNotMatch(hint(), /next time/);
    find('#mix-preload').click();
    assert.match(hint(), /next song.*Preloading changes when you save/);
    assert.doesNotMatch(hint(), /next time/);
    find('#mix-unrated').click();
    assert.match(hint(), /song preference edits apply next time/);
    find('#mix-unrated').click();
    find('#mix-preload').click();
    find('.mix-options input').click();
    assert.match(hint(), /Already saved as/, 'validation takes priority over playback hints');
    change('#mix-tune', 'Deep Cuts');
    assert.match(hint(), /next song.*Station.*next time/);
    change('.mix-presets select', 'Other');
    change('#mix-tune', 'Deep Cuts');
    assert.doesNotMatch(hint(), /next song/);
    assert.match(hint(), /next time/);
});

test('a tall Edit mix window shows both groups and keeps the draft when switching sources', async t => {
    const { window, editLocalMix, find } = setupLibrary(t);
    window.matchMedia = () => ({ matches: true });
    const mix = { name: 'Drive', ids: ['0', '1'], weights: { 0: 2 }, snoozes: { 1: 0 } };
    window.api.content.getMix = async () => ({ mode: 'custom', activePreset: mix.name, ids: mix.ids, presets: [mix] });
    await editLocalMix();
    const editor = find('#mix-editor');
    const source = find('.mix-header select');
    assert.ok(find('.mix-settings .mix-round').open && find('.mix-settings .mix-smart').open);
    assert.equal(find('.mix-library .mix-weight').value, '2');
    find('#mix-preload').click();
    for (const value of ['pandora', 'custom']) {
        source.value = value;
        source.dispatchEvent(new window.Event('change'));
        assert.equal(editor.classList.contains('mix-custom'), value === 'custom');
        assert.equal(find('#mix-editor section').hidden, value === 'pandora');
    }
    assert.equal(find('#mix-preload').checked, true);
    assert.equal(find('.mix-weight').value, '2');
    assert.ok(find('.mix-snooze.is-snoozed'));
    assert.match(find('#mix-editor [role=status]').textContent, /1 snoozed · 2 turns/);
});

test('Weighted Shuffle saves turns per selected station and restores them on reopen', async t => {
    const { window, editLocalMix, find } = setupLibrary(t);
    const ids = ['0', '1'];
    let settings = { mode: 'custom', ids, activePreset: 'Daily', presets: [{ name: 'Daily', ids }] };
    let starts = 0;
    window.api.content.getMix = async () => structuredClone(settings);
    window.api.content.saveMix = async draft => { settings = structuredClone(draft); return true; };
    window.api.content.playShuffle = async () => { starts++; };
    const change = (field, value) => {
        field.value = value;
        field.dispatchEvent(new window.Event('change'));
    };
    await editLocalMix();
    const style = find('#mix-distribution');
    assert.equal(style.value, 'even');
    assert.equal(find('.mix-weight'), null);
    change(style, 'weighted');
    const first = () => find('[aria-label="Turns per round for First Radio"]');
    assert.deepEqual(Array.from(first().options, option => option.textContent), ['1×', '2×', '3×']);
    change(first(), '3');
    change(find('[aria-label="Turns per round for Second Radio"]'), '2');
    assert.match(find('#mix-editor [role=status]').textContent, /5 turns per round/);
    const filter = find('#mix-filter');
    filter.value = 'second';
    filter.dispatchEvent(new window.Event('input'));
    find('#mix-none').click();
    assert.equal(window.document.querySelectorAll('.mix-weight').length, 1);
    assert.equal(first().value, '3');
    find('#mix-preload').click();
    find('#mix-play').click();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(settings.ids, ['0']);
    assert.deepEqual(settings.presets[0].weights, { 0: 3 });
    assert.deepEqual(settings.presets[0].smart, { preload: true });
    assert.equal(starts, 1);
    find('#mix-editor').dispatchEvent(new window.Event('close'));
    await editLocalMix();
    assert.equal(find('#mix-distribution').value, 'weighted');
    assert.equal(first().value, '3');
    find('#mix-all').click();
    assert.equal(find('[aria-label="Turns per round for Second Radio"]').value, '1');
    change(find('#mix-distribution'), 'even');
    assert.equal(find('.mix-weight'), null);
    find('#mix-save').click();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal('weights' in settings.presets[0], false);
    assert.equal(starts, 1);
});

test('both save buttons require a change to the saved mix and disable again on revert', async t => {
    const { window, AppState, editLocalMix, find } = setupLibrary(t);
    const daily = { name: 'Daily', ids: ['1', '0', 'missing'], weights: { 0: 2, missing: 3 },
        snoozes: { 1: 0 }, smart: { preload: true }, progress: { completed: 1, total: 2, stationId: '0' } };
    const other = { name: 'Night', ids: ['1'] };
    AppState.playerState.shuffleMix = other;
    window.api.content.getMix = async () => ({ mode: 'custom', ids: daily.ids,
        activePreset: daily.name, presets: [daily, other] });
    let saves = 0;
    window.api.content.saveMix = async () => { saves++; return true; };
    const disabled = expected => {
        for (const id of ['#mix-save', '#mix-play']) assert.equal(find(id).disabled, expected, id);
    };
    const change = (selector, value, event = 'change') => {
        const field = find(selector);
        field.value = value;
        field.dispatchEvent(new window.Event(event, { bubbles: true }));
    };
    await editLocalMix();
    disabled(true);
    change('#mix-filter', 'first', 'input');
    change('.mix-presets input', '  Daily ', 'input');
    find('#mix-restart').click();
    disabled(true);
    assert.equal(find('#mix-restart').disabled, false);
    find('#mix-keep').click();
    find('#mix-play').click();
    find('#mix-save').click();
    assert.equal(saves, 0);
    assert.equal(find('#mix-editor').open, true);
    for (const selector of ['#mix-preload', '#mix-unrated', '#mix-recent', '#mix-remember', '.mix-options input[value="1"]']) {
        find(selector).click();
        disabled(false);
        find(selector).click();
        disabled(true);
    }
    for (const [selector, edit, revert, event] of [
        ['.mix-presets input', 'Trip', 'Daily', 'input'],
        ['#mix-tune', 'Discovery', ''],
        ['#mix-distribution', 'even', 'weighted'],
        ['.mix-weight', '3', '2'],
        ['[aria-label="Snooze Second Radio"]', '', '0'],
        ['[aria-label="Snooze Second Radio"]', '6', '0'],
        ['.mix-presets select', 'Night', 'Daily'],
        ['[aria-label="Shuffle source"]', 'pandora', 'custom']
    ]) {
        change(selector, edit, event);
        disabled(false);
        change(selector, revert, event);
        disabled(true);
    }
});

test('Save and play requests continuity for the playing preset unless its listening mode changes', async t => {
    const { window, AppState, editLocalMix, find } = setupLibrary(t);
    const daily = { name: 'Daily', ids: ['0', '1'], tuneMode: 'Discovery' };
    AppState.playerState.shuffleMix = daily;
    const settings = { mode: 'custom', ids: daily.ids, activePreset: daily.name, presets: [daily] };
    window.api.content.getMix = async () => structuredClone(settings);
    window.api.content.saveMix = async () => true;
    const requests = [];
    window.api.content.playShuffle = async name => requests.push(name);
    for (const edit of ['preload', 'snooze', 'mode', 'other']) {
        if (edit === 'other') AppState.playerState.shuffleMix = { ...daily, name: 'Weekend' };
        await editLocalMix();
        if (edit === 'preload' || edit === 'other') find('#mix-preload').click();
        if (edit === 'snooze' || edit === 'mode') {
            const field = find(edit === 'snooze' ? '.mix-snooze' : '#mix-tune');
            field.value = edit === 'snooze' ? '1' : '';
            field.dispatchEvent(new window.Event('change'));
        }
        find('#mix-play').click();
        await new Promise(resolve => setImmediate(resolve));
        find('#mix-editor').dispatchEvent(new window.Event('close'));
    }
    assert.deepEqual(requests, ['Daily', 'Daily', null, null]);
});

test('station snoozes begin on save, preserve weights and wake independently in each mix', async t => {
    const { window, AppState, editLocalMix, find } = setupLibrary(t);
    let now = Date.UTC(2026, 11, 31, 12);
    window.Date.now = () => now;
    const ids = ['0', '1'];
    const daily = { name: 'Daily', ids, weights: { 0: 3, 1: 2 }, smart: { preload: true } };
    const night = { name: 'Night', ids, snoozes: { 1: 0 } };
    AppState.playerState.shuffleMix = daily;
    let settings = { mode: 'custom', ids, activePreset: daily.name, presets: [daily, night] };
    window.api.content.getMix = async () => structuredClone(settings);
    window.api.content.saveMix = async draft => { settings = structuredClone(draft); return true; };
    const status = () => find('#mix-editor [role=status]').textContent;
    const set = (selector, value) => {
        const field = find(selector);
        field.value = value;
        assert.equal(field.value, value);
        field.dispatchEvent(new window.Event('change'));
    };
    const first = '[aria-label="Snooze First Radio"]';
    const second = '[aria-label="Snooze Second Radio"]';
    await editLocalMix();
    for (const duration of ['1', '6', '24', '168', '0']) {
        set(first, duration);
        assert.match(status(), /1 snoozed · 2 turns per round.*current song can finish/);
        assert.equal(find('.mix-weight').value, '3');
        set(first, '');
        assert.match(status(), /5 turns per round/);
    }
    set(second, '0');
    set(first, '6');
    assert.equal(find('#mix-play').disabled, true);
    assert.equal(find('#mix-save').disabled, true);
    assert.match(status(), /Wake one/);
    set(second, '');
    set('.mix-presets select', 'Night');
    assert.equal(find('.mix-weight'), null);
    assert.equal(find(first).classList.contains('is-snoozed'), false);
    assert.match(find(second).title, /Until you wake/);
    set('.mix-presets select', 'Daily');
    assert.equal(find('.mix-snooze.is-snoozed'), null);
    set(first, '6');
    now += 15000;
    find('#mix-save').click();
    await new Promise(resolve => setImmediate(resolve));
    const updated = settings.presets.find(p => p.name === 'Daily');
    assert.deepEqual(updated, { ...daily, snoozes: { 0: now + 6 * 3600000 }, editableIds: ids, tuneMode: undefined });
    assert.deepEqual(settings.presets.find(p => p.name === 'Night'), night);
    find('#mix-editor').dispatchEvent(new window.Event('close'));
    await editLocalMix();
    assert.match(find(first).title, /Until /);
    set(first, '');
    find('#mix-save').click();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(settings.presets.find(p => p.name === 'Daily').snoozes, undefined);
    assert.deepEqual(settings.presets.find(p => p.name === 'Night'), night);
});

test('station filters combine with search and keep hidden weights and snoozes on save', async t => {
    const { window, AppState, editLocalMix, find } = setupLibrary(t);
    AppState.stations.push({ stationId: '2', name: 'Third Radio' }, { stationId: '3', name: 'Fourth Radio' });
    const mix = { name: 'Trip', ids: ['0', '1', '2'], weights: { 0: 2, 1: 3 }, snoozes: { 1: 0, 2: 0 },
        smart: { preload: true }, progress: { completed: 1, total: 2, stationId: '0' } };
    let saved;
    window.api.content.getMix = async () => ({ mode: 'custom', ids: mix.ids, activePreset: mix.name, presets: [mix] });
    window.api.content.saveMix = async draft => { saved = structuredClone(draft); return true; };
    await editLocalMix();
    const visible = () => Array.from(window.document.querySelectorAll('.mix-options label:not([hidden]) input'), b => b.value);
    const counts = () => Array.from(window.document.querySelectorAll('.mix-filters button'), b => b.textContent);
    const search = value => {
        find('#mix-filter').value = value;
        find('#mix-filter').dispatchEvent(new window.Event('input'));
    };
    const snoozed = find('[data-mix-filter="snoozed"]');
    assert.equal(find('[data-mix-filter="all"]').getAttribute('aria-pressed'), 'true');
    assert.deepEqual(counts(), ['All (4)', 'Awake (1)', 'Snoozed (2)']);
    find('[data-mix-filter="awake"]').click();
    assert.deepEqual(visible(), ['0']);
    snoozed.click();
    assert.deepEqual(visible(), ['1', '2']);
    search('  SECOND ');
    assert.deepEqual(counts(), ['All (1)', 'Awake (0)', 'Snoozed (1)']);
    assert.deepEqual(visible(), ['1']);
    assert.ok(find('#mix-save').disabled && find('#mix-play').disabled);
    const field = find('[aria-label="Snooze Second Radio"]');
    field.focus();
    field.value = '';
    field.dispatchEvent(new window.Event('change'));
    assert.equal(window.document.activeElement, snoozed);
    assert.deepEqual(visible(), []);
    assert.equal(find('.mix-options > span').hidden, false);
    assert.deepEqual(counts(), ['All (1)', 'Awake (1)', 'Snoozed (0)']);
    search('');
    assert.deepEqual(visible(), ['2']);
    assert.equal(find('#mix-round-count').textContent, '1 of 2 turns completed');
    find('#mix-save').click();
    assert.deepEqual(saved.ids, mix.ids);
    assert.deepEqual(saved.presets[0].weights, mix.weights);
    assert.deepEqual(saved.presets[0].snoozes, { 2: 0 });
    assert.deepEqual(saved.presets[0].smart, mix.smart);
    assert.equal('progress' in saved.presets[0], false);
});

test('bulk changes use the visible rows and changing mixes resets the snooze filter', async t => {
    const { window, editLocalMix, find } = setupLibrary(t);
    const day = { name: 'Day', ids: ['0', '1'], snoozes: { 1: 0 } };
    const night = { name: 'Night', ids: ['1'] };
    window.api.content.getMix = async () => ({ mode: 'custom', ids: day.ids, activePreset: day.name, presets: [day, night] });
    await editLocalMix();
    find('[data-mix-filter="snoozed"]').click();
    find('#mix-none').click();
    assert.equal(find('.mix-options input[value="0"]').checked, true);
    assert.equal(find('.mix-options input[value="1"]').checked, false);
    assert.equal(find('[data-mix-filter="snoozed"]').textContent, 'Snoozed (0)');
    assert.equal(find('#mix-none').disabled, true);
    find('[data-mix-filter="all"]').click();
    find('#mix-all').click();
    assert.equal(find('#mix-save').disabled, true, 'reselecting restores the same snooze');
    find('[data-mix-filter="snoozed"]').click();
    const picker = find('.mix-presets select');
    picker.value = night.name;
    picker.dispatchEvent(new window.Event('change'));
    assert.equal(find('[data-mix-filter="all"]').getAttribute('aria-pressed'), 'true');
    assert.equal(find('[data-mix-filter="snoozed"]').textContent, 'Snoozed (0)');
    assert.equal(find('[data-mix-filter="awake"]').textContent, 'Awake (1)');
});

test('the countdown updates in place and a timed wake leaves the filtered list without a save', async t => {
    const { window, editLocalMix, find } = setupLibrary(t);
    let now = Date.now(), tick;
    window.Date.now = () => now;
    const original = window.setTimeout;
    window.setTimeout = (fn, delay) => {
        if (delay === 60000) { tick = fn; return; }
        return original(fn, delay);
    };
    const until = now + 120000;
    const day = { name: 'Day', ids: ['0', '1'], weights: { 0: 2 } };
    window.api.content.getMix = async () => ({ mode: 'custom', ids: day.ids, activePreset: day.name,
        presets: [{ ...day, snoozes: now < until ? { 0: until } : {} }] });
    await editLocalMix();
    const button = find('[data-mix-filter="snoozed"]');
    button.click();
    const time = find('.mix-station time');
    assert.equal(time.textContent, '2m left');
    assert.equal(Date.parse(time.dateTime), until);
    assert.match(time.parentElement.textContent, /Until /);
    const field = find('[aria-label="Snooze First Radio"]');
    field.focus();
    now += 60000;
    tick();
    assert.equal(time.textContent, '1m left');
    assert.equal(window.document.activeElement, field);
    now = until;
    tick();
    assert.equal(window.document.activeElement, button);
    assert.equal(button.textContent, 'Snoozed (0)');
    assert.equal(find('.mix-station time'), null);
    assert.equal(find('.mix-options label:not([hidden])'), null);
    assert.equal(find('[data-mix-filter="awake"]').textContent, 'Awake (2)');
    assert.ok(find('#mix-save').disabled && find('#mix-play').disabled);
});

test('open editor wakes expired stations and preserves hidden snoozes through filtering, import and rename', async t => {
    const { window, editLocalMix, find } = setupLibrary(t);
    let now = Date.UTC(2026, 11, 31, 12);
    window.Date.now = () => now;
    const ids = ['0', '1', 'unavailable'];
    const preset = { name: 'Daily', ids, snoozes: { 0: now + 5000, 1: 0, unavailable: now + 90000 } };
    let draft, wake;
    const setTimeout = window.setTimeout;
    window.setTimeout = (fn, delay) => {
        if (delay === 5000) { wake = fn; return; }
        return setTimeout(fn, delay);
    };
    window.api.content.getMix = async () => ({ mode: 'custom', ids, activePreset: preset.name, presets: [preset] });
    window.api.content.importMix = async () => ['0', '1'];
    window.api.content.saveMix = async mix => { draft = structuredClone(mix); return true; };
    await editLocalMix();
    assert.equal(find('#mix-save').disabled, true);
    now += 5000;
    wake();
    assert.equal(find('.mix-snooze').classList.contains('is-snoozed'), false);
    assert.equal(find('#mix-save').disabled, true, 'automatic expiry is not an edit');
    const filter = find('#mix-filter');
    filter.value = 'first';
    filter.dispatchEvent(new window.Event('input'));
    find('#mix-none').click();
    assert.equal(find('#mix-save').disabled, true);
    find('#mix-import').click();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(find('#mix-save').disabled, true, 'import restored the original visible stations');
    find('.mix-presets input').value = 'Updated';
    find('.mix-presets input').dispatchEvent(new window.Event('input'));
    assert.equal(find('#mix-save').disabled, false);
    find('#mix-save').click();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(draft.renamedFrom, 'Daily');
    assert.deepEqual(draft.presets[0].snoozes, { 1: 0, unavailable: preset.snoozes.unavailable });
});

test('a pending Wake now stops counting as an edit when its saved snooze expires after another one', async t => {
    const { window, AppState, editLocalMix, find } = setupLibrary(t);
    AppState.stations.push({ id: '2', stationId: '2', name: 'Third Radio' });
    let now = Date.now(), wake;
    const deadlines = { 0: now + 5000, 1: now + 12000 };
    window.Date.now = () => now;
    const original = window.setTimeout;
    window.setTimeout = (fn, delay) => {
        if (delay === 5000 || delay === 7000) { wake = fn; return; }
        return original(fn, delay);
    };
    const ids = ['0', '1', '2'];
    const day = { name: 'Day', ids, weights: { 1: 2 }, snoozes: deadlines };
    window.api.content.getMix = async () => {
        const total = 1 + (now >= deadlines[0] ? 1 : 0) + (now >= deadlines[1] ? 2 : 0);
        const progress = { completed: 0, total, stationId: '2' };
        return { mode: 'custom', ids, activePreset: day.name, presets: [{ ...day, progress }] };
    };
    await editLocalMix();
    const second = find('[aria-label="Snooze Second Radio"]');
    second.value = '';
    second.dispatchEvent(new window.Event('change'));
    assert.equal(find('#mix-play').disabled, false);
    for (const until of Object.values(deadlines)) {
        now = until;
        const fire = wake;
        wake = null;
        assert.ok(fire);
        fire();
        await new Promise(resolve => setImmediate(resolve));
        const done = now === deadlines[1];
        assert.equal(find('.mix-round progress').max, done ? 4 : 2);
        assert.equal(find('#mix-save').disabled, done);
        assert.equal(find('#mix-play').disabled, done);
    }
});

test('a timed wake refreshes the open round meter without overwriting the draft', async t => {
    const { window, editLocalMix, find } = setupLibrary(t);
    let now = Date.now(), wake;
    const until = now + 3000;
    window.Date.now = () => now;
    const setTimeout = window.setTimeout;
    window.setTimeout = (fn, delay) => {
        if (delay === 3000) { wake = fn; return; }
        return setTimeout(fn, delay);
    };
    const ids = ['0', '1'];
    window.api.content.getMix = async () => ({ mode: 'custom', activePreset: 'Drive', ids,
        presets: [{ name: 'Drive', ids, weights: { 0: 3, 1: 2 }, snoozes: now < until ? { 0: until } : {},
            progress: { completed: 1, total: now < until ? 2 : 5, stationId: '1' } }] });
    await editLocalMix();
    assert.equal(find('.mix-round progress').max, 2);
    find('.mix-presets input').value = 'Renamed';
    find('#mix-restart').click();
    now = until;
    wake();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(find('.mix-round progress').max, 5);
    assert.equal(find('#mix-round-count').textContent, '1 of 5 turns completed');
    assert.equal(find('.mix-presets input').value, 'Renamed');
    assert.equal(find('#mix-restart').textContent, 'Confirm restart');
});

test('station snoozing is absent from the sample editor', async t => {
    const { window, editLocalMix, find } = setupLibrary(t);
    window.api.platform = 'demo';
    window.api.content.getMix = async () => ({ mode: 'custom', ids: ['0'] });
    await editLocalMix();
    find('#mix-all').click();
    assert.equal(find('.mix-snooze'), null);
    assert.equal(find('.mix-filters').hidden, true);
});

test('import and rename preserve unavailable weights without submitting a stale progress snapshot', async t => {
    const { window, AppState, editLocalMix, find } = setupLibrary(t);
    const original = { name: 'Drive', ids: ['0', 'missing'], weights: { 0: 3, missing: 2 },
        progress: { completed: 1, total: 3, stationId: '0' } };
    AppState.playerState.shuffleMix = original;
    const settings = { mode: 'custom', activePreset: original.name, ids: original.ids, presets: [original] };
    window.api.content.getMix = async () => settings;
    window.api.content.importMix = async () => ['0', '1'];
    const saves = [];
    window.api.content.saveMix = async draft => { saves.push(structuredClone(draft)); return saves.length > 1; };
    await editLocalMix();
    assert.match(find('#mix-round-count').textContent, /1 of 3 turns completed/);
    find('#mix-import').click();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(find('.mix-weight').value, '3');
    assert.match(find('#mix-editor [role=status]').textContent, /4 turns per round/);
    find('.mix-presets input').value = 'Car';
    find('#mix-save').click();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(find('#mix-editor').open, true);
    assert.equal(find('.mix-weight').disabled, false);
    find('#mix-save').click();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(saves[0], saves[1]);
    assert.equal(saves[1].renamedFrom, original.name);
    assert.equal(saves[1].presets[0].name, 'Car');
    assert.deepEqual(saves[1].presets[0].weights, { 0: 3, missing: 2 });
    assert.equal('progress' in saves[1].presets[0], false);
});

test('mix duplicates compare weights by station and switching presets discards the draft', async t => {
    const { window, editLocalMix, find } = setupLibrary(t);
    const ids = ['0', '1'];
    const existing = { name: 'First', ids, weights: { 0: 2 } };
    const even = { name: 'Even', ids };
    window.api.content.getMix = async () => ({ mode: 'custom', ids, activePreset: even.name, presets: [existing, even] });
    const choose = (selector, value) => {
        find(selector).value = value;
        find(selector).dispatchEvent(new window.Event('change'));
    };
    await editLocalMix();
    choose('#mix-distribution', 'weighted');
    choose('.mix-weight', '2');
    assert.match(find('#mix-editor [role=status]').textContent, /Already saved as “First”/);
    assert.equal(find('#mix-save').disabled, true);
    choose('.mix-weight', '3');
    assert.equal(find('#mix-save').disabled, false);
    choose('.mix-presets select', 'First');
    assert.equal(find('.mix-weight').value, '2');
    choose('.mix-weight', '1');
    choose('.mix-presets select', 'Even');
    assert.equal(find('#mix-distribution').value, 'even');
    choose('.mix-presets select', 'First');
    assert.equal(find('.mix-weight').value, '2');
    choose('.mix-presets select', '');
    assert.equal(find('#mix-distribution').value, 'even');
});

test('renaming the playing mix to a removed name keeps the label when tuning updates before Save returns', async t => {
    const { window, AppState, editLocalMix, find } = setupLibrary(t);
    const playing = { name: 'Morning', ids: ['0'], tuneMode: 'Discovery' };
    AppState.playerState.shuffleMix = playing;
    window.api.content.getMix = async () => ({ mode: 'custom', ids: playing.ids,
        activePreset: playing.name, presets: [playing, { name: 'Evening', ids: ['1'] }] });
    window.api.content.saveMix = async draft => {
        // Updating the listening mode publishes the renamed mix before the IPC reply.
        AppState.playerState.shuffleMix = { ...playing, name: draft.activePreset, tuneMode: draft.tuneMode };
        return true;
    };
    await editLocalMix();
    const picker = find('.mix-presets select');
    picker.value = 'Evening';
    picker.dispatchEvent(new window.Event('change'));
    find('#mix-delete').click();
    assert.equal(picker.value, 'Morning');
    find('.mix-presets input').value = 'Evening';
    find('#mix-tune').value = 'Deep Cuts';
    find('#mix-tune').dispatchEvent(new window.Event('change'));
    find('#mix-save').click();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(find('#mix-editor').open, false);
    assert.equal(AppState.playerState.shuffleMix.name, 'Evening');
    assert.equal(AppState.playerState.shuffleMix.tuneMode, 'Deep Cuts');
});

// Run the actual renderer listeners with a small DOM/audio stand-in. These
// checks verify playback ordering; native Electron fixtures cover real media.
function setup({ deferPlay = false, withDiscord = false, volume, heard, prepareMix, mixBuffer, prepareReplay, replay, now, next } = {}) {
    function element() {
        const listeners = new Map();
        const classes = new Set();
        return {
            style: { setProperty(key, value) { this[key] = value; } },
            classList: {
                contains: name => classes.has(name),
                add: name => classes.add(name),
                remove: name => classes.delete(name),
                toggle: (name, on) => on ? classes.add(name) : classes.delete(name)
            },
            addEventListener: (event, listener) => listeners.set(event, [...(listeners.get(event) || []), listener]),
            dispatch: event => { for (const listener of listeners.get(event) || []) listener(); },
            click() { if (!this.disabled) this.dispatch('click'); },
            setAttribute(name, value) { this[name] = value; },
            getAttribute(name) { return this[name]; }
        };
    }
    const nodes = new Map();
    let audio;
    let onState;
    let onMiniMode;
    let resumeRequests = 0;
    let pauseRequests = 0;
    const nextRequests = [];
    const previousRequests = [];
    const recoveryRequests = [];
    const playRequests = [];
    const toasts = [];
    const discordReports = [];
    const notificationReports = [];
    const catalogReports = [];
    const timers = new Set();
    const testWindow = { addEventListener() {} };
    let visualizerInits = 0;
    const normalizationSeeks = [];
    testWindow.visualizer = {
        init() { visualizerInits++; },
        beginNormalizationSeek() { normalizationSeeks.push('begin'); },
        finishNormalizationSeek() { normalizationSeeks.push('finish'); }
    };
    const mediaActions = new Map();
    const document = {
        getElementById: id => {
            if (!nodes.has(id)) nodes.set(id, element());
            return nodes.get(id);
        },
        querySelector: selector => selector === 'audio' ? audio : null,
        querySelectorAll: () => [],
        addEventListener() {},
        body: { ...element(), appendChild(node) { if (node.className?.endsWith('-toast')) toasts.push(node); } },
        createElement: type => {
            if (type === 'div') return { ...element(), remove() { this.removed = true; } };
            assert.equal(type, 'audio');
            audio = {
                ...element(), paused: true, currentTime: 0, plays: 0, error: null, ended: false, readyState: 4,
                get src() { return this._src || ''; },
                remove() { this.removed = true; },
                removeAttribute(name) { if (name === 'src') delete this._src; },
                load() { this.currentTime = 0; this.error = null; this.ended = false; },
                set src(value) { this._src = value; this.currentTime = 0; this.error = null; this.ended = false; this.paused = true; },
                play() {
                    this.plays++; this.paused = false; this.dispatch('play');
                    if (deferPlay) return new Promise((resolve, reject) => playRequests.push({ resolve, reject }));
                    return Promise.resolve();
                },
                pause() { if (!this.paused) { this.paused = true; this.dispatch('pause'); } }
            };
            return audio;
        }
    };
    const trayReports = [];
    const api = {
        tray: { setPrevious: report => trayReports.push({ ...report }) },
        player: { play: async () => { resumeRequests++; return { success: true }; },
            heard, prepareMix, mixBuffer, prepareReplay, replay,
            pause: async () => { pauseRequests++; return { success: true }; },
            catalogEvent: value => catalogReports.push(value),
            recoverAudio: async expected => { recoveryRequests.push(expected); return { success: true }; },
            prev: async expected => { previousRequests.push(expected); },
            next: async expected => { nextRequests.push(expected); return next?.(expected); } },
        onState: listener => { onState = listener; },
        onMiniMode: listener => { onMiniMode = listener; },
        notifications: { reportPlayback: value => notificationReports.push(value) },
        onCollection() {}, onSearchResults() {}, onLoginStatus() {}, onError() {}
    };
    if (withDiscord) api.discord = {
        onStatus() {}, getStatus: async () => ({ enabled: true, configured: true, status: 'idle' }),
        reportPlayback: value => discordReports.push(value)
    };
    const source = fs.readFileSync(path.join(__dirname, '..', 'components.js'), 'utf8') + '\n' +
        fs.readFileSync(path.join(__dirname, '..', 'renderer.js'), 'utf8') + '\ninitEventListeners(); initAPIListeners(); window.testState = AppState; window.replayRecent = replayRecent;' +
        (volume === undefined ? '' : `\napplyVolume(${volume});`);
    testWindow.api = api;
    vm.runInNewContext(source, {
        document, window: testWindow,
        ...(now && { Date: class extends Date { static now() { return now(); } } }),
        navigator: { mediaSession: { setActionHandler: (action, handler) => mediaActions.set(action, handler) } },
        MediaMetadata: class {}, requestAnimationFrame: callback => callback(),
        setTimeout: (callback, delay) => { const timer = { callback, delay }; timers.add(timer); return timer; },
        clearTimeout: timer => timers.delete(timer), console: { log() {}, error() {}, warn() {} }
    }, { filename: 'renderer.js' });
    const state = (value = {}) => onState({ audioURL: 'https://fixture.invalid/buffer.wav', trackToken: 'saved-track', playbackGeneration: 1, isPlaying: false, ...value });
    testWindow.testState.isLoggedIn = true;
    return {
        state, onState, trayReports, node: document.getElementById, replayRecent: testWindow.replayRecent,
        mini: () => onMiniMode({ isMini: true }),
        action: name => mediaActions.get(name)(),
        get audio() { return audio; },
        get resumeRequests() { return resumeRequests; },
        get pauseRequests() { return pauseRequests; }, get visualizerInits() { return visualizerInits; },
        nextRequests, previousRequests, recoveryRequests, playRequests, timers, toasts, discordReports, notificationReports, catalogReports, normalizationSeeks,
        fireTimers: () => { for (const timer of [...timers]) { timers.delete(timer); timer.callback(); } }
    };
}

test('Shuffle mode tracing reports only the audio actually heard at a natural handoff', async () => {
    for (const outcome of ['ready', 'evicted', 'retry']) {
        const heard = [];
        const candidate = { id: 1, stationId: 'next', trackToken: 'song', audioURL: 'https://fixture.invalid/song',
            expires: Date.now() + 300000 };
        const s = setup({ heard: value => { heard.push({ ...value }); },
            prepareMix: async () => candidate, mixBuffer: async () => true });
        const shuffleMix = { canPreload: true, smart: { preload: true }, traceModes: true };
        s.state({ isPlaying: true, trackIndex: 0, duration: 240, shuffleMix });
        const original = s.audio;
        original.currentTime = 10;
        original.dispatch('timeupdate');
        await new Promise(resolve => setImmediate(resolve));
        const detached = s.audio;
        assert.notEqual(detached, original);
        detached.dispatch('loadeddata');
        if (outcome === 'evicted') detached.readyState = 1;
        original.paused = original.ended = true;
        original.dispatch('ended');
        assert.equal(s.nextRequests.length, 1);
        const next = { ...candidate, preparedId: 1, isPlaying: true, trackIndex: 0, playbackGeneration: 2,
            preloadTransition: true, shuffleMix };
        s.onState(next);
        const active = outcome === 'evicted' ? original : detached;
        (active === original ? detached : original).dispatch('playing');
        if (outcome === 'retry') {
            active.readyState = 2;
            s.fireTimers();
            assert.equal(active.plays, 2);
            active.readyState = 4;
        }
        assert.equal(heard.length, 1, 'preparing and selecting the playlist do not count as playback');
        active.dispatch('playing');
        active.dispatch('playing');
        assert.deepEqual(heard, [
            { trackToken: 'saved-track', playbackGeneration: 1, trackIndex: 0, usedPreloadedAudio: false },
            { trackToken: 'song', playbackGeneration: 2, trackIndex: 0, usedPreloadedAudio: outcome === 'ready' }
        ]);
        s.onState({ ...next, reloadAudio: true, trackIndex: 1 });
        active.dispatch('playing');
        assert.equal(heard.length, 3);
        assert.deepEqual(heard[2], { trackToken: 'song', playbackGeneration: 2, trackIndex: 1, usedPreloadedAudio: false });
    }
});

test('normal Shuffle keeps the original heard message when tracing is off', () => {
    const heard = [];
    const s = setup({ heard: value => { heard.push({ ...value }); } });
    s.state({ isPlaying: true, trackIndex: 0, shuffleMix: {} });
    s.audio.dispatch('playing');
    assert.deepEqual(heard, [{ trackToken: 'saved-track', playbackGeneration: 1 }]);
});

test('a fallback notice appears only once audio plays and expires after four seconds', async () => {
    const message = 'Deep Cuts is unavailable on <Station>. Playing My Station instead.';
    const s = setup({ heard: async () => message });
    s.state({ isPlaying: true });
    assert.equal(s.toasts.length, 0);
    s.audio.dispatch('playing');
    s.audio.dispatch('playing');
    await Promise.resolve();
    assert.equal(s.toasts.length, 1);
    const [notice] = s.toasts;
    assert.equal(notice.className, 'mix-mode-toast');
    assert.equal(notice.role, 'status');
    assert.equal(notice.textContent, message);
    const expiry = [...s.timers].find(timer => timer.delay === 4000);
    assert.ok(expiry);
    expiry.callback();
    assert.equal(notice.removed, true);
});

test('entering mini or changing tracks clears the fallback and ignores late replies', async () => {
    for (const mini of [true, false]) {
        for (const delayed of [true, false]) {
            const s = setup({ heard: async () => 'Fallback' });
            s.state({ isPlaying: true });
            s.audio.dispatch('playing');
            if (!delayed) await Promise.resolve();
            if (mini) s.mini();
            else s.state({ isPlaying: true, trackToken: 'different' });
            await Promise.resolve();
            assert.equal(s.toasts.length, delayed ? 0 : 1);
            assert.ok(s.toasts.every(toast => toast.removed));
        }
    }
});

test('normalization follows the current audio seek and ignores stale seek events', () => {
    const s = setup();
    s.state({ isPlaying: true });
    s.audio.seeking = false;
    s.audio.dispatch('seeking');
    s.audio.seeking = true;
    s.audio.dispatch('seeking');
    s.audio.dispatch('seeked');
    s.audio.seeking = false;
    s.audio.dispatch('seeked');
    assert.deepEqual(s.normalizationSeeks, ['begin', 'finish']);
    s.audio.seeking = true;
    s.audio.dispatch('seeking');
    s.audio.seeking = false;
    s.audio.dispatch('playing');
    assert.deepEqual(s.normalizationSeeks, ['begin', 'finish', 'begin', 'finish']);
});

test('Discord observes playing, seeking and pause without starting audio or publishing loading tracks', () => {
    const s = setup({ withDiscord: true });
    s.state({ isPlaying: true });
    assert.equal(s.discordReports.length, 0, 'play is not the same as actual playing');
    s.audio.currentTime = 12;
    s.audio.dispatch('playing');
    assert.equal(s.discordReports.at(-1).playing, true);
    assert.equal(s.discordReports.at(-1).position, 12);
    s.audio.seeking = true; s.audio.dispatch('seeking');
    assert.equal(s.discordReports.at(-1).playing, false);
    assert.equal(s.discordReports.at(-1).paused, false);
    s.audio.currentTime = 32; s.audio.seeking = false; s.audio.dispatch('seeked');
    assert.equal(s.discordReports.at(-1).position, 32);
    assert.equal(s.discordReports.at(-1).playing, true);
    const callsBefore = s.resumeRequests;
    s.audio.pause();
    assert.equal(s.discordReports.at(-1).playing, false);
    assert.equal(s.discordReports.at(-1).paused, true);
    s.audio.currentTime = 40; s.audio.dispatch('seeked');
    assert.equal(s.discordReports.at(-1).position, 40);
    assert.equal(s.discordReports.at(-1).paused, true);
    assert.equal(s.resumeRequests, callsBefore);
    assert.equal(s.audio.plays, 1);
});

test('notification reports distinguish buffering from a pause', () => {
    const s = setup();
    s.state({ isPlaying: true });
    s.audio.dispatch('playing');
    assert.equal(s.notificationReports.at(-1).playing, true);
    s.audio.readyState = 2;
    s.audio.dispatch('waiting');
    assert.equal(s.notificationReports.at(-1).playing, false);
    assert.equal(s.notificationReports.at(-1).interrupted, true);
    s.state({ isPlaying: true });
    assert.equal(s.notificationReports.at(-1).interrupted, true, 'state updates preserve the buffering status');
    s.audio.readyState = 4;
    s.audio.dispatch('playing');
    assert.equal(s.notificationReports.at(-1).playing, true);
    s.audio.pause();
    assert.equal(s.notificationReports.at(-1).playing, false);
    assert.equal(s.notificationReports.at(-1).interrupted, false);
});

test('Discord follows a renewed playback generation even when the current source is reused', () => {
    const s = setup({ withDiscord: true });
    s.state({ isPlaying: true }); s.audio.dispatch('playing');
    s.audio.currentTime = 12;
    s.state({ isPlaying: true, playbackGeneration: 2 });
    assert.equal(s.discordReports.at(-1).playbackGeneration, 2);
    assert.equal(s.discordReports.at(-1).position, 12);
    assert.equal(s.audio.plays, 1, 'Presence never reloads the audio');
});

test('Discord ignores stale media events and waits for the replacement song to play', () => {
    const s = setup({ withDiscord: true });
    s.state({ isPlaying: true }); s.audio.dispatch('playing');
    const reports = s.discordReports.length;
    s.audio.dispatch('pause'); s.audio.dispatch('ended'); s.audio.dispatch('error'); s.audio.dispatch('emptied');
    assert.equal(s.discordReports.length, reports);
    s.state({ isPlaying: true, trackToken: 'next', playbackGeneration: 2, audioURL: 'https://fixture.invalid/next.wav' });
    s.audio.readyState = 0; s.audio.dispatch('playing'); s.audio.dispatch('timeupdate');
    assert.equal(s.discordReports.length, reports);
    s.audio.readyState = 4; s.audio.dispatch('playing');
    assert.equal(s.discordReports.at(-1).trackToken, 'next');
    assert.equal(s.discordReports.at(-1).playbackGeneration, 2);
    s.audio.readyState = 2; s.audio.dispatch('waiting');
    assert.equal(s.discordReports.at(-1).playing, false);
});

test('Discord recovers from a missed playing event when the current audio advances', () => {
    const s = setup({ withDiscord: true });
    s.state({ isPlaying: true }); s.audio.dispatch('playing');
    s.state({ isPlaying: true, trackToken: 'next', audioURL: 'https://fixture.invalid/next.wav' });
    s.audio.readyState = 2; s.audio.dispatch('playing');
    s.audio.readyState = 4; s.audio.currentTime = 0.25; s.audio.dispatch('timeupdate');
    assert.equal(s.discordReports.at(-1).trackToken, 'next');
    assert.equal(s.discordReports.at(-1).playing, true);
    s.audio.readyState = 2; s.audio.dispatch('waiting');
    assert.equal(s.discordReports.at(-1).playing, false);
    s.audio.readyState = 4; s.audio.currentTime = 0.5; s.audio.dispatch('timeupdate');
    assert.equal(s.discordReports.at(-1).playing, true, 'Progress recovers without a pause/resume or window focus');
});

test('normal and mini Play and Previous wait for the approved resume state', () => {
    for (const mini of [false, true]) {
        for (const button of ['play-pause-btn', 'prev-btn']) {
            const s = setup();
            s.state();
            if (mini) s.mini();
            s.audio.currentTime = 4;
            s.node(button).dispatch('click');
            assert.equal(s.resumeRequests, 1);
            assert.equal(s.audio.plays, 0, button + ' must not play buffered audio before approval');
            s.state({ isPlaying: true, resumePlayback: true });
            assert.equal(s.audio.paused, false);
        }
    }
});

test('resuming the first buffered track initializes the audio graph', async () => {
    const s = setup({ deferPlay: true });
    s.state();
    assert.equal(s.visualizerInits, 0);
    s.state({ isPlaying: true, resumePlayback: true });
    s.playRequests[0].resolve();
    await new Promise(setImmediate);
    assert.equal(s.audio.paused, false);
    assert.equal(s.visualizerInits, 1);
});

test('a failed old song cannot auto-skip a new song or apply its late play completion', async () => {
    const s = setup({ deferPlay: true });
    s.state({ isPlaying: true });
    s.audio.error = { code: 2 };
    s.audio.dispatch('error');
    s.audio.dispatch('error');
    assert.equal(s.timers.size, 1, 'One recovery per failed source');
    s.state({ trackToken: 'new-track', audioURL: 'https://fixture.invalid/new.wav', isPlaying: true });
    assert.equal(s.timers.size, 0);
    s.playRequests[0].resolve();
    await new Promise(setImmediate);
    assert.equal(s.visualizerInits, 0, 'Old play completion is ignored');
    s.playRequests[1].resolve();
    await new Promise(setImmediate);
    assert.equal(s.visualizerInits, 1);
    s.fireTimers();
    assert.equal(s.nextRequests.length, 0);
});

test('a rejected play without a media error offers Play again only for the same active request', async () => {
    for (const action of ['rejected', 'new track', 'media error', 'pause']) {
        const s = setup({ deferPlay: true });
        s.state({ isPlaying: true });
        s.audio.paused = true;
        if (action === 'new track') s.state({ isPlaying: true, trackToken: 'next', playbackGeneration: 2 });
        if (action === 'media error') {
            s.audio.error = { code: 2 };
            s.audio.dispatch('error');
        }
        if (action === 'pause') s.state({ isPlaying: false, pausePlayback: true });
        s.playRequests[0].reject(Object.assign(new Error('Play refused'), { name: 'NotAllowedError' }));
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(s.pauseRequests, action === 'rejected' ? 1 : 0, action);
        assert.equal(s.toasts.length, action === 'rejected' ? 1 : 0, action);
        if (action === 'rejected') {
            assert.equal(s.node('play-pause-btn').getAttribute('aria-label'), 'Play');
            s.state({ isPlaying: true, resumePlayback: true });
            assert.equal(s.playRequests.length, 2);
        }
    }
});

test('current-song recovery carries its identity and is cancelled by pause or stream loss', () => {
    for (const action of ['recover', 'pause', 'blocked']) {
        const s = setup({ deferPlay: true });
        s.state({ isPlaying: true });
        s.audio.error = { code: 2 };
        s.audio.dispatch('error');
        if (action === 'pause') s.state({ isPlaying: false, pausePlayback: true });
        if (action === 'blocked') s.state({ audioURL: null, streamBlocked: true });
        s.fireTimers();
        assert.equal(s.nextRequests.length, action === 'recover' ? 1 : 0);
        if (action === 'recover') assert.equal(s.nextRequests[0].trackToken, 'saved-track');
    }
});

test('radio Next, automatic recovery and natural end identify the exact repeated playlist entry', () => {
    for (const action of ['next', 'error', 'ended']) {
        const s = setup();
        s.state({ isPlaying: true, trackIndex: 4 });
        if (action === 'next') s.node('next-btn').click();
        if (action === 'error') {
            s.audio.error = { code: 2 };
            s.audio.dispatch('error');
            s.fireTimers();
        }
        if (action === 'ended') {
            s.audio.paused = s.audio.ended = true;
            s.audio.dispatch('ended');
        }
        assert.equal(s.nextRequests.length, 1);
        assert.equal(s.nextRequests[0].trackIndex, 4, action);
    }
});

test('natural ending advances once and stale pause/end events cannot interrupt a loading replacement', () => {
    const s = setup({ deferPlay: true });
    s.state({ isPlaying: true });
    s.audio.dispatch('ended');
    assert.equal(s.nextRequests.length, 0, 'A queued end event is ignored unless the current source ended');
    s.audio.ended = true;
    s.audio.dispatch('ended');
    s.audio.dispatch('ended');
    assert.equal(s.nextRequests.length, 1);
    s.state({ trackToken: 'replacement', audioURL: 'https://fixture.invalid/replacement.wav', isPlaying: true, duration: 180 });
    s.audio.dispatch('pause');
    s.audio.dispatch('ended');
    assert.equal(s.pauseRequests, 0);
    assert.equal(s.nextRequests.length, 1);
    assert.equal(s.node('current-time').textContent, '0:00');
    assert.equal(s.node('progress-fill').style.width, '0%');
});

test('Pause cancels a pending selection even when the old song has already ended', () => {
    for (const control of ['button', 'OS']) {
        const s = setup({ deferPlay: true });
        s.state({ isPlaying: true });
        s.audio.paused = s.audio.ended = true;
        s.audio.dispatch('pause');
        s.audio.dispatch('ended');
        assert.equal(s.nextRequests.length, 1);
        assert.equal(s.pauseRequests, 0, 'the automatic pause is part of the natural ending');
        assert.equal(s.node('play-pause-btn').getAttribute('aria-label'), 'Pause');
        const resumes = s.resumeRequests;
        if (control === 'button') s.node('play-pause-btn').click();
        else s.action('pause');
        assert.equal(s.resumeRequests, resumes);
        assert.equal(s.pauseRequests, 1);
        assert.equal(s.node('play-pause-btn').getAttribute('aria-label'), 'Play');
    }
});

test('replaying the same element after an empty refill advances once per natural ending', () => {
    const s = setup({ deferPlay: true });
    s.state({ isPlaying: true });
    for (let play = 1; play <= 2; play++) {
        assert.equal(s.audio.plays, play);
        s.audio.ended = false;
        s.audio.dispatch('playing');
        s.audio.paused = s.audio.ended = true;
        s.audio.dispatch('ended');
        s.audio.dispatch('playing'); // stale event after the end cannot re-arm Next
        s.audio.dispatch('ended');
        assert.equal(s.nextRequests.length, play);
        if (play === 1) {
            s.state({ isPlaying: false, pausePlayback: true });
            s.node('play-pause-btn').click();
            s.state({ isPlaying: true, resumePlayback: true });
        }
    }
});

test('automatic Shuffle switches retain the error limit when only the first frames decode', async () => {
    const s = setup({ deferPlay: true });
    for (let playbackGeneration = 1; playbackGeneration <= 6; playbackGeneration++) {
        if (playbackGeneration > 1) {
            s.onState({ playbackGeneration, stationLoading: true, isPlaying: false, audioRecovery: true });
            s.onState({ playbackGeneration, stationLoading: true, audioURL: null, trackToken: null });
        }
        s.state({ isPlaying: true, stationLoading: false, playbackGeneration, audioRecovery: false,
            trackToken: 'song-' + playbackGeneration, audioURL: 'https://fixture.invalid/' + playbackGeneration });
        // A bad stream can announce playback and decode just one frame
        // on every attempt. This must not permit an endless skip loop.
        if (playbackGeneration % 2 === 0) s.audio.dispatch('playing');
        else {
            s.playRequests.at(-1).resolve();
            await Promise.resolve();
        }
        if (playbackGeneration > 1) {
            s.audio.currentTime = 0.026;
            s.audio.dispatch('timeupdate');
        }
        s.audio.error = { code: 2 };
        s.audio.paused = true;
        s.audio.dispatch('error');
        s.fireTimers();
    }
    assert.equal(s.nextRequests.length, 4);
    assert.ok(s.nextRequests.every(request => request.audioRecovery === true));
    assert.equal(s.recoveryRequests.length, 1);
    assert.equal(s.pauseRequests, 1);
    assert.equal(s.toasts.length, 1);
});

test('failed tuning cannot strand a radio error from the previous playback generation', () => {
    for (const outcome of ['slow', 'fast', 'paused', 'changed', 'during']) {
        const s = setup();
        s.state({ isPlaying: true, trackIndex: 1 });
        const fail = () => {
            s.audio.error = { code: 2 };
            s.audio.paused = true;
            s.audio.dispatch('error');
        };
        if (outcome !== 'during') fail();
        const tuning = { isPlaying: true, trackIndex: 1, playbackGeneration: 2 };
        s.state({ ...tuning, stationModes: { changing: true } });
        if (outcome === 'during') fail();
        if (outcome === 'slow') s.fireTimers();
        s.state({ ...tuning, stationModes: { changing: false }, isPlaying: outcome !== 'paused',
            reloadAudio: outcome === 'changed' });
        s.fireTimers();
        s.fireTimers();
        const recover = !['paused', 'changed'].includes(outcome);
        assert.equal(s.nextRequests.length, Number(recover), outcome);
        if (recover) {
            assert.equal(s.nextRequests[0].playbackGeneration, 2);
            assert.equal(s.nextRequests[0].audioRecovery, true);
        }
    }
});

test('failed cached songs get one fresh playlist, then stop if fresh audio also fails', () => {
    const s = setup({ deferPlay: true });
    for (let i = 1; i <= 6; i++) {
        s.state({ isPlaying: true, trackIndex: i - 1, trackToken: 'failed-' + i, audioURL: 'https://fixture.invalid/failed-' + i + '.wav',
            playbackGeneration: i > 3 ? 2 : 1, audioRecovery: i > 3 });
        s.audio.error = { code: 2 };
        s.audio.paused = true;
        s.audio.dispatch('error');
        s.audio.dispatch('error');
        s.audio.dispatch('playing'); // A queued event cannot reset the error budget.
        if (i % 3 !== 0) s.fireTimers();
        if (i === 3) {
            assert.equal(s.recoveryRequests.length, 1);
            assert.equal(s.recoveryRequests[0].trackToken, 'failed-3');
            assert.equal(s.recoveryRequests[0].trackIndex, 2);
            assert.equal(s.recoveryRequests[0].playbackGeneration, 1);
            assert.equal(s.pauseRequests, 0);
            assert.equal(s.toasts.length, 0, 'Give fresh URLs a chance before reporting failure');
        }
    }
    assert.equal(s.nextRequests.length, 4);
    assert.equal(s.recoveryRequests.length, 1, 'Do not refresh endlessly while offline');
    assert.equal(s.pauseRequests, 1);
    assert.equal(s.node('play-pause-btn').getAttribute('aria-label'), 'Play');
    assert.equal(s.toasts.length, 1);
    assert.match(s.toasts[0].textContent, /Audio could not be loaded/);
    s.fireTimers();
    assert.equal(s.nextRequests.length, 4, 'The error notice does not schedule another skip');
    s.state({ isPlaying: true, resumePlayback: true, trackToken: 'failed-6',
        audioURL: 'https://fixture.invalid/failed-6.wav', playbackGeneration: 2, audioRecovery: true });
    assert.equal(s.recoveryRequests.length, 2, 'Approved manual Play can retry after the automatic limit');
});

test('one Play retries a terminal error even when the audio element did not pause itself', () => {
    for (const control of ['button', 'media key', 'tray']) {
        const s = setup({ deferPlay: true });
        for (let i = 1; i <= 6; i++) {
            s.state({ isPlaying: true, trackToken: 'track-' + i, playbackGeneration: i > 3 ? 2 : 1, audioRecovery: i > 3 });
            s.audio.error = { code: 3 };
            s.audio.dispatch('error');
            s.fireTimers();
        }
        assert.equal(s.pauseRequests, 1);
        assert.equal(s.audio.paused, true);
        const resumes = s.resumeRequests;
        if (control === 'button') s.node('play-pause-btn').click();
        if (control === 'media key') s.action('play');
        assert.equal(s.resumeRequests - resumes, Number(control !== 'tray'));
        assert.equal(s.recoveryRequests.length, 1, 'wait for resume approval');
        s.state({ isPlaying: true, trackToken: 'track-6', playbackGeneration: 2, resumePlayback: true });
        assert.equal(s.recoveryRequests.length, 2);
        assert.equal(s.nextRequests.length, 4);
    }
});

test('a failed paused source waits for approved Play, which refreshes without needing another error event', () => {
    const s = setup({ deferPlay: true });
    s.state();
    s.audio.error = { code: 2 };
    s.audio.dispatch('error');
    s.fireTimers();
    assert.equal(s.nextRequests.length, 0);
    assert.equal(s.recoveryRequests.length, 0);
    s.node('play-pause-btn').dispatch('click');
    assert.equal(s.resumeRequests, 1);
    assert.equal(s.recoveryRequests.length, 0, 'Wait for Pandora to approve resuming');
    s.state({ isPlaying: true, resumePlayback: true });
    assert.equal(s.recoveryRequests.length, 1);
    assert.equal(s.audio.plays, 0, 'Do not retry play() on a terminally failed element');
    s.state({ isPlaying: true, audioRecovery: true, playbackGeneration: 2, reloadAudio: true });
    assert.equal(s.audio.error, null, 'Even a repeated entry must reload the failed media element');
    assert.equal(s.audio.plays, 1);
});

test('Pause cancels recovery intent even when failed audio is already paused', () => {
    for (const control of ['button', 'OS']) {
        const s = setup({ deferPlay: true });
        s.state({ isPlaying: true });
        s.audio.error = { code: 2 };
        s.audio.paused = true;
        s.audio.dispatch('error');
        if (control === 'button') s.node('play-pause-btn').dispatch('click');
        else s.action('pause');
        assert.equal(s.pauseRequests, 1);
        assert.equal(s.node('play-pause-btn').getAttribute('aria-label'), 'Play');
        s.fireTimers();
        assert.equal(s.nextRequests.length, 0);
        assert.equal(s.recoveryRequests.length, 0);
    }
});

test('successful playback and explicit station changes each reset the recovery budget', () => {
    for (const reset of ['playing', 'station']) {
        const s = setup({ deferPlay: true });
        for (let i = 1; i <= 6; i++) {
            s.state({ isPlaying: true, trackToken: 'failed-' + i, audioURL: 'https://fixture.invalid/' + i,
                playbackGeneration: i > 3 ? 2 : 1, audioRecovery: i > 3 && reset === 'playing' });
            if (i === 4 && reset === 'playing') {
                s.audio.currentTime = 1;
                s.audio.dispatch('playing');
            }
            s.audio.error = { code: 2 };
            s.audio.paused = true;
            s.audio.dispatch('error');
            if (i % 3 !== 0) s.fireTimers();
        }
        assert.equal(s.recoveryRequests.length, 2);
        assert.equal(s.toasts.length, 0);
    }
});

test('Replay shares a 1.5-second cooldown across the footer, Classic and media keys without throttling Next', () => {
    let now = 10000;
    const s = setup({ now: () => now });
    s.state({ isPlaying: true, canRestart: true });
    s.audio.currentTime = 15;
    s.node('classic-prev').click();
    assert.equal(s.audio.currentTime, 0);
    s.audio.currentTime = .25;
    s.node('prev-btn').click();
    assert.equal(s.audio.currentTime, .25);
    s.node('next-btn').click();
    assert.equal(s.nextRequests.length, 1);
    now += 1499;
    s.action('previoustrack');
    assert.equal(s.audio.currentTime, .25);
    now++;
    s.node('prev-btn').click();
    assert.equal(s.audio.currentTime, 0, 'suppressed requests do not prolong the cooldown');
});

test('Recently Played shares the back cooldown and an unavailable button does not start it', async () => {
    let now = 0;
    const attempts = [];
    const s = setup({ now: () => now, prepareReplay: async token => { attempts.push(token); return null; } });
    s.state({ isPlaying: true, canRestart: false });
    s.action('previoustrack');
    const entry = { trackToken: 'recent-song', replay: 'station' };
    await s.replayRecent(entry);
    assert.deepEqual(attempts, ['recent-song']);
    s.state({ isPlaying: true, canRestart: true });
    s.audio.currentTime = 25;
    now = 1499;
    s.node('prev-btn').click();
    assert.equal(s.audio.currentTime, 25);
    now++;
    s.node('prev-btn').click();
    assert.equal(s.audio.currentTime, 0);
    await s.replayRecent(entry);
    assert.deepEqual(attempts, ['recent-song']);
});

test('station and Shuffle Previous use the displayed action and the existing radio replay path', async () => {
    for (const isShuffle of [false, true]) {
        const attempts = [];
        let release;
        let now = 10000;
        const s = setup({ now: () => now, prepareReplay: (token, expected) => {
            attempts.push({ token, ...expected });
            return new Promise(resolve => { release = resolve; });
        } });
        const play = { isPlaying: true, stationCanPrevious: true, canRestart: true, isShuffle, trackIndex: 1 };
        s.state(play);
        const button = s.node('prev-btn');
        const classic = s.node('classic-prev');
        const check = label => {
            for (const b of [button, classic]) {
                assert.equal(b.title, label);
                assert.equal(b.getAttribute('aria-label'), label);
            }
        };
        check('Previous track');
        s.audio.currentTime = 9.999;
        s.audio.dispatch('timeupdate');
        check('Previous track');
        s.audio.currentTime = 10;
        s.audio.dispatch('timeupdate');
        check('Replay current song');
        s.action('previoustrack');
        assert.equal(s.audio.currentTime, 0);
        check('Previous track');
        assert.deepEqual(s.trayReports.map(r => r.previous), [true, false, true]);
        now += 1499;
        classic.click();
        assert.equal(attempts.length, 0, 'switching from Replay to Previous shares the cooldown');
        now++;
        s.audio.currentTime = 4;
        s.action('previoustrack');
        button.dispatch('click');
        assert.equal(button.disabled, true);
        assert.equal(classic.disabled, true);
        assert.deepEqual(attempts, [{ token: null, trackToken: 'saved-track', playbackGeneration: 1, trackIndex: 1, previous: true }]);
        assert.equal(s.previousRequests.length, 0, 'station Previous never requests a catalog track');
        assert.equal(s.audio.currentTime, 4, 'loading a replay leaves the current song running');
        s.state({ ...play, stationCanPrevious: false, trackToken: 'new', playbackGeneration: 2 });
        release({ id: 4, audioURL: 'https://fixture.invalid/stale' });
        await new Promise(resolve => setImmediate(resolve));
        check('Replay current song');
        assert.equal(button.disabled, false);
        assert.equal(s.toasts.length, 0);
        assert.equal(s.audio.src, 'https://fixture.invalid/buffer.wav');
    }
});

test('a repeated playlist entry cancels the previous song’s pending Previous command', async () => {
    const pending = Promise.withResolvers();
    let expected;
    const s = setup({ prepareReplay: (token, value) => { expected = value; return pending.promise; } });
    const play = { isPlaying: true, stationCanPrevious: true, canRestart: true };
    s.state({ ...play, trackIndex: 1 });
    s.node('prev-btn').click();
    assert.equal(s.node('prev-btn').disabled, true);
    s.state({ ...play, trackIndex: 2, reloadAudio: true });
    assert.equal(s.node('prev-btn').disabled, false);
    assert.equal(expected.trackIndex, 1);
    pending.resolve({ id: 3, audioURL: 'https://fixture.invalid/stale' });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(s.audio.src, 'https://fixture.invalid/buffer.wav');
    assert.equal(s.toasts.length, 0);
});

test('a failed station Previous preserves playback and respects restart restrictions', async () => {
    const s = setup({ prepareReplay: async () => null });
    s.state({ stationCanPrevious: true, isPlaying: true, canRestart: false });
    const button = s.node('prev-btn');
    assert.equal(button.disabled, false);
    s.audio.currentTime = 3;
    button.dispatch('click');
    await new Promise(resolve => setImmediate(resolve));
    assert.match(s.toasts[0].textContent, /no longer available/);
    assert.equal(s.audio.currentTime, 3);
    assert.equal(s.audio.paused, false);
    s.audio.currentTime = 11;
    s.audio.dispatch('timeupdate');
    assert.equal(button.title, 'Replay current song');
    assert.equal(button.disabled, true);
    s.state({ stationCanPrevious: false, canRestart: true, isPlaying: true });
    s.audio.currentTime = 1;
    s.audio.dispatch('seeking');
    assert.equal(button.title, 'Replay current song');
    assert.equal(button.disabled, false);
});

test('the footer and classic mini player follow the same 10-second album window', () => {
    let now = 10000;
    const s = setup({ now: () => now });
    s.state({ isPlaying: true, canRestart: true });
    const button = s.node('prev-btn');
    const classic = s.node('classic-prev');
    const check = label => {
        for (const control of [button, classic]) {
            assert.equal(control.title, label);
            assert.equal(control.getAttribute('aria-label'), label);
            assert.equal(control.disabled, false);
        }
        assert.equal(button.innerHTML, classic.innerHTML);
    };
    check('Replay current song');
    const replayIcon = button.innerHTML;
    s.audio.currentTime = 1;
    button.dispatch('click');
    assert.equal(s.audio.currentTime, 0);
    s.action('previoustrack');
    assert.equal(s.previousRequests.length, 0);
    const album = { onDemand: true, albumPlayback: true, catalogCanSeek: true, isPlaying: true };
    s.state({ ...album, catalogCanPrevious: false });
    check('Replay current song');
    s.state({ ...album, catalogCanPrevious: true });
    check('Previous track');
    assert.notEqual(button.innerHTML, replayIcon);
    s.audio.currentTime = 9.999;
    s.audio.dispatch('timeupdate');
    check('Previous track');
    s.audio.currentTime = 10;
    s.audio.dispatch('timeupdate');
    check('Replay current song');
    assert.equal(button.innerHTML, replayIcon);
    now += 10000;
    button.dispatch('click');
    assert.equal(s.audio.currentTime, 0);
    assert.equal(s.previousRequests.length, 0);
    check('Previous track');
    s.action('previoustrack');
    assert.equal(s.previousRequests.length, 0, 'an immediate second press cannot request a different track');
    now += 1500;
    s.audio.currentTime = 8;
    s.action('previoustrack');
    assert.equal(s.previousRequests.length, 1);
    assert.equal(s.previousRequests[0].trackToken, 'saved-track');
    s.state({ ...album, catalogCanPrevious: true, trackToken: 'earlier', playbackGeneration: 2 });
    now += 1499;
    classic.click();
    assert.equal(s.previousRequests.length, 1, 'the track change does not reset the cooldown');
    now++;
    button.click();
    assert.equal(s.previousRequests.length, 2);
    assert.equal(s.previousRequests[1].trackToken, 'earlier');
});

test('album tray reports follow the displayed action without sending every time update', () => {
    const s = setup();
    s.state({ isPlaying: true });
    const album = { onDemand: true, albumPlayback: true, catalogCanPrevious: true, catalogCanSeek: true };
    s.state({ ...album, catalogCanPrevious: false });
    assert.equal(s.trayReports.length, 0);
    s.state(album);
    for (const time of [1, 5, 9.9, 10, 11, 13, 35, 4]) {
        s.audio.currentTime = time;
        s.audio.dispatch('timeupdate');
    }
    assert.deepEqual(s.trayReports.map(report => report.previous), [true, false, true]);
    s.state({ ...album, playbackGeneration: 2, trackToken: 'other' });
    assert.deepEqual(s.trayReports.at(-1), { previous: true, playbackGeneration: 2, trackToken: 'other' });
});

test('a click between audio updates at ten seconds follows the icon still on screen', () => {
    const s = setup();
    s.state({ onDemand: true, albumPlayback: true, catalogCanPrevious: true, catalogCanSeek: true, isPlaying: true });
    s.audio.currentTime = 9.95;
    s.audio.dispatch('timeupdate');
    s.audio.currentTime = 10.05;
    assert.equal(s.node('prev-btn').title, 'Previous track');
    s.node('prev-btn').dispatch('click');
    assert.equal(s.previousRequests.length, 1);
});

test('album controls follow paused seeks, restored positions, new tracks and Pandora restrictions', () => {
    const s = setup();
    const album = { onDemand: true, albumPlayback: true, catalogCanPrevious: true, catalogCanSeek: true };
    const button = s.node('prev-btn');
    s.state({ ...album, resumeAt: 21 });
    assert.equal(button.title, 'Replay current song');
    s.audio.currentTime = 6;
    s.audio.dispatch('seeking');
    assert.equal(button.title, 'Previous track');
    s.audio.currentTime = 30;
    s.audio.dispatch('timeupdate');
    assert.equal(button.title, 'Replay current song');
    s.state({ ...album, trackToken: 'new-track' });
    assert.equal(button.title, 'Previous track');
    s.state({ ...album, catalogCanSeek: false, canRestart: false });
    s.audio.currentTime = 30;
    s.audio.dispatch('timeupdate');
    assert.equal(button.title, 'Previous track');
    button.dispatch('click');
    assert.equal(s.previousRequests.length, 1);
    assert.equal(s.audio.currentTime, 30);
    s.state({ ...album, catalogCanSeek: false, catalogCanPrevious: false, canRestart: false });
    assert.equal(button.disabled, true);
    assert.equal(s.node('classic-prev').disabled, true);
});

test('OS Play and Previous wait for Pandora approval before playing buffered audio', () => {
    for (const action of ['play', 'previoustrack']) {
        const s = setup();
        s.state();
        s.audio.currentTime = 4;
        s.action(action);
        assert.equal(s.resumeRequests, 1);
        assert.equal(s.audio.plays, 0);
        s.state({ isPlaying: true, resumePlayback: true });
        assert.equal(s.audio.paused, false);
    }
});

test('conflicts stop buffered audio and saved thumbs survive source and partial state updates in both players', () => {
    const s = setup();
    s.state({ isPlaying: true, feedback: 'thumbUp' });
    s.state({ audioURL: 'https://fixture.invalid/next.wav', isPlaying: true, feedback: 'thumbUp' });
    s.state({ volume: 50, audioURL: 'https://fixture.invalid/next.wav', isPlaying: true });
    for (const id of ['mini-thumb-up', 'np-thumbup', 'heart-btn']) {
        assert.equal(s.node(id).classList.contains('liked'), true);
    }
    s.state({ audioURL: null, streamBlocked: true });
    assert.equal(s.audio.paused, true);
    assert.equal(s.audio.src, '');
    assert.equal(s.audio._src, undefined, 'clearing playback removes the URL instead of requesting an empty URL');
    const plays = s.audio.plays;
    s.node('play-pause-btn').dispatch('click');
    assert.equal(s.audio.plays, plays, 'Reopening the listening choice must not start audio');
    s.state({ audioURL: 'https://fixture.invalid/reclaimed.wav', isPlaying: true, streamBlocked: false, feedback: 'thumbUp' });
    assert.equal(s.audio.paused, false);
    assert.equal(s.node('mini-thumb-up').classList.contains('liked'), true);
    assert.equal(s.node('np-thumbup').classList.contains('liked'), true);
});

test('a remembered volume is applied to the audio element when it is created', () => {
    const s = setup({ volume: 25 });
    assert.equal(s.audio, undefined, 'No audio exists before the first song');
    s.state({ isPlaying: true });
    assert.equal(s.audio.volume, 0.25);
    s.state({ audioURL: 'https://fixture.invalid/next.wav', isPlaying: true });
    assert.equal(s.audio.volume, 0.25, 'Later songs keep the volume');
    assert.equal(s.node('volume-slider').value, '25');
});

test('without a remembered volume new audio starts at full volume', () => {
    const s = setup();
    s.state({ isPlaying: true });
    assert.equal(s.audio.volume, 1);
});

test('a remembered mute is applied before the first song starts and survives track changes', () => {
    const s = setup({ volume: 0 });
    s.state({ isPlaying: true });
    assert.equal(s.audio.volume, 0);
    s.state({ audioURL: 'https://fixture.invalid/next.wav', isPlaying: true });
    assert.equal(s.audio.volume, 0);
    assert.equal(s.node('volume-slider').value, '0');
});


test('catalog media errors refresh the same recording and never schedule a station skip', () => {
    const s = setup();
    s.state({ onDemand: true, isPlaying: true, catalogCanSeek: true });
    s.audio.currentTime = 9;
    s.audio.dispatch('playing');
    assert.equal(s.catalogReports[0].kind, 'started');
    s.audio.error = { code: 2 };
    s.audio.dispatch('error');
    assert.equal(s.recoveryRequests[0].elapsed, 9);
    assert.equal(s.recoveryRequests[0].trackToken, 'saved-track');
    s.fireTimers();
    assert.equal(s.nextRequests.length, 0);
});

test('a live shuffle mode change releases the old preload and retries without interrupting audio', async () => {
    let attempts = 0;
    const notice = Promise.withResolvers();
    const s = setup({ heard: () => notice.promise, prepareMix: async () => ({
        audioURL: 'https://fixture.invalid/next-' + ++attempts, expires: Date.now() + 60000
    }) });
    const mix = { smart: { preload: true }, canPreload: true, tuneMode: 'Artist Only' };
    s.state({ isPlaying: true, isShuffle: true, shuffleMix: mix, duration: 240 });
    const playing = s.audio;
    playing.currentTime = 15;
    playing.dispatch('timeupdate');
    await new Promise(resolve => setImmediate(resolve));
    const prepared = s.audio;
    assert.match(prepared.src, /next-1$/);
    s.onState({ shuffleMix: { ...mix, tuneMode: null } });
    notice.resolve('Artist Only is unavailable');
    assert.equal(prepared.src, '');
    assert.equal(playing.paused, false);
    assert.equal(playing.currentTime, 15);
    playing.dispatch('timeupdate');
    await new Promise(resolve => setImmediate(resolve));
    assert.match(s.audio.src, /next-2$/);
    assert.equal(s.toasts.length, 0);
    assert.equal(s.pauseRequests, 0);
});

test('a collection change replaces the removed station’s preload without restarting the current song', async () => {
    let attempts = 0;
    const s = setup({ prepareMix: async () => ({
        id: ++attempts, audioURL: 'https://fixture.invalid/next-' + attempts, expires: Date.now() + 240000
    }), mixBuffer() {} });
    const mix = { smart: { preload: true }, canPreload: true, stationOrder: ['a', 'b', 'c'] };
    s.state({ isPlaying: true, isShuffle: true, shuffleMix: mix, duration: 180 });
    const playing = s.audio;
    const advance = async () => {
        playing.currentTime += 5;
        playing.dispatch('timeupdate');
        await new Promise(resolve => setImmediate(resolve));
    };
    await advance();
    const removed = s.audio;
    removed.dispatch('loadeddata');
    s.onState({ shuffleMix: mix });
    await advance();
    assert.equal(attempts, 1);
    s.onState({ shuffleMix: { ...mix, stationOrder: ['a', 'c'] }, resetMixPreload: true });
    await advance();
    assert.equal(removed.src, '');
    assert.match(s.audio.src, /next-2$/);
    assert.equal(playing.paused, false);
    assert.equal(playing.currentTime, 15);
    assert.equal(s.pauseRequests, 0);
});

test('a failed automatic queue advance refreshes the broken radio source once and honors cancellation', async () => {
    for (const action of ['fail', 'reject', 'pause', 'switch']) {
        const pending = Promise.withResolvers();
        const s = setup({ deferPlay: true, next: () => pending.promise });
        s.state({ isPlaying: true, queue: [{ id: 'TR:32' }] });
        s.audio.error = { code: 2 };
        s.audio.paused = true;
        s.audio.dispatch('error');
        s.fireTimers();
        assert.equal(s.nextRequests.length, 1);
        if (action === 'pause') s.action('pause');
        if (action === 'switch') s.state({ isPlaying: true, playbackGeneration: 2, trackToken: 'other' });
        if (action === 'reject') pending.reject(new Error('unavailable'));
        else pending.resolve({ success: false });
        await new Promise(resolve => setImmediate(resolve));
        const retry = action === 'fail' || action === 'reject';
        assert.equal(s.recoveryRequests.length, retry ? 1 : 0, action);
        if (retry) {
            assert.equal(s.recoveryRequests[0].trackToken, 'saved-track');
            s.state({ isPlaying: true, audioRecovery: true, reloadAudio: true, playbackGeneration: 2 });
            s.audio.error = { code: 2 };
            s.audio.paused = true;
            s.audio.dispatch('error');
            s.fireTimers();
            await new Promise(resolve => setImmediate(resolve));
            assert.equal(s.recoveryRequests.length, 1);
            assert.equal(s.pauseRequests, 1);
        }
    }
});

test('a transient early failure gets one retry in the last 20 seconds', async () => {
    const requests = [];
    const s = setup({ prepareMix: async request => { requests.push(request.remaining); return { retry: true }; } });
    s.state({ isPlaying: true, shuffleMix: { smart: { preload: true }, canPreload: true }, duration: 240 });
    for (const time of [1, 2, 19, 219, 220, 221, 225, 239]) {
        s.audio.currentTime = time;
        s.audio.dispatch('timeupdate');
        await new Promise(resolve => setImmediate(resolve));
    }
    assert.deepEqual(requests, [239, 20]);
});

test('a first Shuffle preload in the last 20 seconds can recover once after Up next clears', async () => {
    for (const fault of ['stalled', 'error', 'expired', 'offline', 'ineligible', 'healthy']) {
        let now = 0;
        const requests = [], reports = [];
        const s = setup({ now: () => now, mixBuffer: (id, ready) => reports.push([id, ready]),
            prepareMix: async request => {
                const id = requests.push(request);
                if (fault === 'offline') return { retry: true };
                if (fault === 'ineligible') return null;
                return { id, audioURL: 'https://fixture.invalid/next-' + id, stationId: 'next',
                    trackToken: 'next-' + id, expires: now + 60000 };
            } });
        s.state({ isPlaying: true, duration: 240, queue: [{ id: 'TR:42' }],
            shuffleMix: { smart: { preload: true }, canPreload: true } });
        const playing = s.audio;
        const advance = async time => {
            now += (time - playing.currentTime) * 1000;
            playing.currentTime = time;
            playing.dispatch('timeupdate');
            await new Promise(resolve => setImmediate(resolve));
        };
        await advance(220);
        assert.equal(requests.length, 0);
        s.onState({ queue: [] });
        await advance(221);
        const first = s.audio;
        if (fault === 'healthy') first.dispatch('loadeddata');
        if (fault === 'error') first.dispatch('error');
        if (fault === 'stalled') first.readyState = 0;
        if (fault === 'expired') now += 60000;
        await advance(223);
        if (fault === 'stalled') assert.equal(requests.length, 1, 'give the download time');
        await advance(225);
        const retry = !['healthy', 'ineligible'].includes(fault);
        assert.equal(requests.length, retry ? 2 : 1, fault);
        if (retry && fault !== 'offline') {
            assert.deepEqual(reports, [[1, false]]);
            assert.equal(first.src, '');
            s.audio.dispatch('error');
        }
        for (const time of [226, 230, 239]) await advance(time);
        assert.equal(requests.length, retry ? 2 : 1, 'never poll on repeated errors');
    }
});

test('a stalled Shuffle start retries the same audio once and never advances another station', async () => {
    for (const outcome of ['stuck', 'early playing', 'late resolution', 'partial', 'partial twice', 'recovered',
        'progress', 'playing', 'pause', 'switch', 'error', 'fallback']) {
        const candidate = { id: 10, audioURL: 'https://fixture.invalid/warm', trackToken: 'warm',
            stationId: 'next', expires: Date.now() + 280000 };
        const s = setup({ deferPlay: true, prepareMix: async () => candidate, mixBuffer: () => true });
        s.state({ isPlaying: true, shuffleMix: { smart: { preload: true }, canPreload: true }, duration: 240 });
        const old = s.audio;
        old.dispatch('playing');
        old.currentTime = 2;
        old.dispatch('timeupdate');
        await new Promise(resolve => setImmediate(resolve));
        const warm = s.audio;
        warm.readyState = 2;
        warm.dispatch('loadeddata');
        old.paused = old.ended = true;
        old.dispatch('ended');
        const id = outcome === 'fallback' ? undefined : candidate.id;
        s.onState({ playbackGeneration: 2, stationLoading: true, preparingId: id, isPlaying: false });
        s.onState({ ...candidate, preparedId: id, preloadTransition: true, isPlaying: true,
            playbackGeneration: 2, stationLoading: false });
        const audio = id ? warm : old;
        const starts = audio.plays;
        if (outcome === 'early playing') {
            audio.readyState = 3;
            audio.dispatch('playing');
            audio.readyState = 2;
        }
        const partialStart = () => {
            audio.readyState = 4;
            audio.currentTime = 0.125;
            audio.dispatch('timeupdate');
            audio.readyState = 2;
        };
        if (outcome.startsWith('partial')) partialStart();
        audio.dispatch('waiting');
        audio.dispatch('stalled');
        if (outcome === 'late resolution') {
            s.playRequests.at(-1).resolve();
            await Promise.resolve();
        }
        const start = () => {
            audio.readyState = 4;
            audio.currentTime = 0.25;
            audio.dispatch('playing');
        };
        if (outcome === 'playing') start();
        if (outcome === 'progress') { audio.currentTime = 1; audio.dispatch('timeupdate'); }
        if (outcome === 'pause') audio.pause();
        if (outcome === 'switch') s.state({ playbackGeneration: 3, isPlaying: true });
        if (outcome === 'error') { audio.error = { code: 2 }; audio.dispatch('error'); }
        s.fireTimers();
        const retries = outcome.startsWith('partial') ||
            ['stuck', 'early playing', 'late resolution', 'recovered', 'fallback'].includes(outcome);
        assert.equal(audio.plays, starts + Number(retries || outcome === 'switch'), outcome);
        if (retries) {
            assert.equal(audio.src, candidate.audioURL);
            // A late result from the original play() cannot cancel the retry.
            s.playRequests[1].resolve();
            await Promise.resolve();
        }
        if (outcome === 'recovered') start();
        if (outcome === 'partial twice') partialStart();
        s.fireTimers();
        s.fireTimers();
        const stopped = retries && outcome !== 'recovered';
        assert.equal(s.pauseRequests, Number(stopped || outcome === 'pause'), outcome);
        if (stopped) {
            assert.equal(audio.paused, true);
            assert.equal(audio.plays, starts + 1);
            assert.match(s.toasts.at(-1).textContent, /Press Play/);
        }
        assert.equal(s.nextRequests.length, outcome === 'error' ? 2 : 1, outcome);
        assert.equal(s.recoveryRequests.length, 0, outcome);
    }
});

test('a late Shuffle start can still stall after the initial timeout', async () => {
    for (const outcome of ['waiting', 'stalled', 'recovered', 'pause', 'switch', 'seeked']) {
        const s = setup();
        s.state({ isPlaying: true, preloadTransition: true });
        const audio = s.audio;
        const lateStart = async () => {
            await Promise.resolve();
            audio.readyState = 3;
            audio.currentTime = 0.25;
            audio.dispatch('playing');
            s.fireTimers();
            assert.equal(audio.paused, false, 'allow a healthy late start');
            audio.readyState = 2;
            const event = ['stalled', 'seeked'].includes(outcome) ? outcome : 'waiting';
            audio.dispatch(event);
            audio.dispatch(event);
        };
        await lateStart();
        assert.equal(audio.plays, 1);
        if (outcome === 'pause') audio.pause();
        if (outcome === 'switch') s.state({ isPlaying: true, trackToken: 'other', playbackGeneration: 2 });
        if (outcome === 'recovered') {
            audio.currentTime = 1;
            audio.dispatch('timeupdate');
        }
        s.fireTimers();
        const retry = ['waiting', 'stalled', 'seeked'].includes(outcome);
        assert.equal(audio.plays, 1 + Number(retry || outcome === 'switch'), outcome);
        if (retry) await lateStart();
        s.fireTimers();
        assert.equal(audio.plays, 1 + Number(retry || outcome === 'switch'));
        assert.equal(audio.paused, retry || outcome === 'pause');
        assert.equal(s.pauseRequests, Number(audio.paused));
        assert.equal(s.nextRequests.length, 0);
    }
});

test('after a natural Shuffle handoff a persistent stall retries once at the same position', async () => {
    for (const recovered of [false, true]) {
        const candidate = { id: 19, audioURL: 'https://fixture.invalid/warm', trackToken: 'warm',
            stationId: 'next', expires: Date.now() + 280000 };
        const s = setup({ prepareMix: async () => candidate, mixBuffer: () => true });
        s.state({ isPlaying: true, shuffleMix: { smart: { preload: true }, canPreload: true }, duration: 240 });
        const old = s.audio;
        old.currentTime = 2;
        old.dispatch('timeupdate');
        await new Promise(resolve => setImmediate(resolve));
        const audio = s.audio;
        assert.notEqual(audio, old);
        audio.dispatch('loadeddata');
        old.paused = old.ended = true;
        old.dispatch('ended');
        s.onState({ ...candidate, preparedId: candidate.id, preloadTransition: true,
            isPlaying: true, playbackGeneration: 2 });
        await Promise.resolve();
        audio.currentTime = 1.25;
        audio.dispatch('timeupdate');
        audio.readyState = 2;
        audio.dispatch('waiting');
        audio.dispatch('stalled');
        assert.equal(audio.plays, 1);
        assert.equal([...s.timers].filter(t => t.delay === 15000).length, 1);
        s.fireTimers();
        await Promise.resolve();
        assert.equal(audio.plays, 2);
        assert.equal(audio.currentTime, 1.25);
        assert.equal(audio.src, candidate.audioURL);
        if (recovered) {
            audio.readyState = 4;
            audio.currentTime = 2;
            audio.dispatch('timeupdate');
        }
        s.fireTimers();
        s.fireTimers();
        assert.equal(audio.plays, 2);
        assert.equal(audio.paused, !recovered);
        assert.equal(s.pauseRequests, Number(!recovered));
        if (!recovered) assert.match(s.toasts.at(-1).textContent, /Press Play/);
        assert.equal(s.nextRequests.length, 1, 'only the original natural end advances');
        assert.equal(s.recoveryRequests.length, 0);
    }
});

test('a late Shuffle buffering check respects progress, player controls and unrelated sources', async () => {
    for (const outcome of ['progress', 'buffered', 'pause', 'seek', 'switch', 'ended', 'blocked', 'radio']) {
        const s = setup();
        s.state({ isPlaying: true, preloadTransition: outcome !== 'radio' });
        await Promise.resolve();
        const audio = s.audio;
        audio.currentTime = 25;
        audio.dispatch('timeupdate');
        audio.readyState = 2;
        audio.dispatch('waiting');
        if (outcome === 'progress') { audio.currentTime += 0.5; audio.dispatch('timeupdate'); }
        if (outcome === 'buffered') audio.readyState = 4;
        if (outcome === 'pause') audio.pause();
        if (outcome === 'seek') { audio.seeking = true; audio.dispatch('seeking'); }
        if (outcome === 'switch') s.state({ isPlaying: true, trackToken: 'other', playbackGeneration: 2 });
        if (outcome === 'ended') { audio.ended = audio.paused = true; audio.dispatch('ended'); }
        if (outcome === 'blocked') s.onState({ streamBlocked: true });
        s.fireTimers();
        assert.equal(audio.plays, outcome === 'switch' ? 2 : 1, outcome);
        assert.equal(s.nextRequests.length, Number(outcome === 'ended'), outcome);
        assert.equal(s.toasts.length, 0, outcome);
    }
});

test('natural Shuffle endings keep playable audio when a late replacement request fails', async () => {
    for (const [duration, stall] of [[240, 11], [240, 14], [597, 0]]) {
        let now = 0;
        const reports = [];
        const attempts = [];
        const candidate = { id: 1, audioURL: 'https://fixture.invalid/buffered', trackToken: 'buffered',
            stationId: 'next', expires: Math.min(601000, duration * 1000 + 15000) };
        const s = setup({ now: () => now, prepareMix: async request => {
            attempts.push(request);
            if (attempts.length === 1) return candidate;
            return null;
        },
            mixBuffer: (id, ready) => reports.push([id, ready]) });
        s.state({ isPlaying: true, shuffleMix: { smart: { preload: true }, canPreload: true }, duration });
        const playing = s.audio;
        for (const time of [1, duration - 20, duration - 1, duration]) {
            now = (time + (time > 1 ? stall : 0)) * 1000;
            playing.currentTime = time;
            playing.dispatch('timeupdate');
            await new Promise(resolve => setImmediate(resolve));
            if (time === 1) s.audio.dispatch('loadeddata');
        }
        const warmed = s.audio;
        // The original may expire during the pause report or mode check.
        // Both unsuccessful refreshes must leave it playable.
        assert.equal(attempts.length, 3);
        assert.ok(attempts.slice(1).every(request => request.refreshId === candidate.id));
        assert.deepEqual(reports, [[1, true]]);
        playing.paused = playing.ended = true;
        playing.dispatch('ended');
        s.onState({ playbackGeneration: 2, stationLoading: true, preparingId: 1, isPlaying: false });
        s.onState({ ...candidate, preparedId: 1, isPlaying: true, playbackGeneration: 2, stationLoading: false });
        assert.equal(warmed.plays, 1);
        assert.equal(playing.removed, true);
    }
});

test('editing Up next during a committed Shuffle switch keeps the selected audio ready', async () => {
    for (const edit of ['add', 'clear', 'before switch', 'different station']) {
        const candidate = { id: 5, stationId: 'next', trackToken: 'next-song',
            audioURL: 'https://fixture.invalid/next', expires: Date.now() + 260000 };
        const s = setup({ prepareMix: async () => candidate, mixBuffer: () => true });
        s.state({ isPlaying: true, shuffleMix: { smart: { preload: true }, canPreload: true }, duration: 200 });
        const playing = s.audio;
        playing.currentTime = 2;
        playing.dispatch('timeupdate');
        await new Promise(resolve => setImmediate(resolve));
        const warm = s.audio;
        warm.dispatch('loadeddata');
        const queue = [{ id: 'TR:42' }];
        if (edit === 'before switch') {
            s.onState({ queue });
            assert.equal(warm.src, '', 'Up next still cancels speculation');
            continue;
        }
        playing.paused = playing.ended = true;
        playing.dispatch('ended');
        const loading = { stationLoading: true, playbackGeneration: 2, isPlaying: false, preparingId: candidate.id };
        s.state({ ...loading, pausePlayback: true });
        s.onState({ queue });
        s.onState({ ...loading, audioURL: null, trackToken: null, queue });
        if (edit === 'clear') s.onState({ queue: [] });
        if (edit === 'different station') {
            s.onState({ stationLoading: true, isPlaying: false, playbackGeneration: 3 });
            assert.equal(warm.src, '');
            continue;
        }
        s.onState({ ...candidate, preparedId: candidate.id, isPlaying: true, playbackGeneration: 2,
            stationLoading: false, queue: edit === 'clear' ? [] : queue });
        assert.equal(warm.plays, 1, edit);
        assert.equal(playing.removed, true);
    }
});

test('an incomplete or failed refresh leaves the original usable at the natural end', async () => {
    for (const failure of ['error', 'still loading', 'late readiness']) {
        let now = 0;
        const candidates = [];
        const reports = [];
        const s = setup({ now: () => now, mixBuffer: (id, ready) => reports.push([id, ready]),
            prepareMix: async () => {
                const id = candidates.length + 1;
                const candidate = { id, audioURL: 'https://fixture.invalid/song-' + id, trackToken: 'song-' + id,
                    stationId: 'next', expires: now + 600000 };
                candidates.push(candidate);
                return candidate;
            } });
        s.state({ isPlaying: true, shuffleMix: { smart: { preload: true }, canPreload: true }, duration: 600 });
        const playing = s.audio;
        const advance = async t => {
            now = t * 1000;
            playing.currentTime = t;
            playing.dispatch('timeupdate');
            await new Promise(resolve => setImmediate(resolve));
        };
        await advance(1);
        const first = s.audio;
        first.dispatch('loadeddata');
        await advance(580);
        const second = s.audio;
        assert.notEqual(second, first);
        if (failure === 'error') second.dispatch('error');
        await advance(600);
        playing.paused = playing.ended = true;
        playing.dispatch('ended');
        if (failure === 'late readiness') second.dispatch('loadeddata');
        s.onState({ playbackGeneration: 2, stationLoading: true, preparingId: 1, isPlaying: false });
        second.dispatch('loadeddata');
        s.onState({ ...candidates[0], preparedId: 1, isPlaying: true, playbackGeneration: 2, stationLoading: false });
        assert.equal(first.plays, 1, failure);
        assert.equal(second.plays, 0);
        assert.equal(second.src, '');
        assert.deepEqual(reports.filter(([, ready]) => ready), [[1, true]]);
        assert.equal(s.nextRequests.length, 1);
    }
});

test('natural Shuffle endings reuse healthy audio and replace a failed, stalled or expiring preload just once', async () => {
    for (const fault of ['none', 'error', 'stalled', 'evicted', 'expiring', 'late error', 'second failure']) {
        let now = 0;
        const candidates = [], reports = [];
        const s = setup({ now: () => now, mixBuffer: (id, ready) => reports.push([id, ready]),
            prepareMix: async ({ remaining }) => {
                const id = candidates.length + 1;
                const candidate = { id, audioURL: 'https://fixture.invalid/next-' + id, trackToken: 'next-' + id,
                    stationId: 'next', expires: now + remaining * 1000 + 45000 };
                candidates.push(candidate);
                return candidate;
            } });
        const mix = { smart: { preload: true }, canPreload: true };
        s.state({ isPlaying: true, shuffleMix: mix, duration: 240 });
        const playing = s.audio;
        const advance = async time => {
            now = time * 1000 + (fault === 'expiring' && time > 10 ? 16000 : 0);
            playing.currentTime = time;
            playing.dispatch('timeupdate');
            await new Promise(resolve => setImmediate(resolve));
        };
        await advance(1);
        const first = s.audio;
        if (fault === 'stalled') first.readyState = 0;
        else first.dispatch('loadeddata');
        await advance(10);
        if (fault === 'evicted') first.readyState = 1;
        if (fault === 'error' || fault === 'second failure') first.dispatch('error');
        await advance(219);
        assert.equal(candidates.length, 1);
        await advance(221);
        if (fault === 'late error') first.dispatch('error');
        await advance(227);
        const warmed = s.audio;
        if (fault !== 'none') {
            assert.equal(candidates.length, 2, fault);
            if (fault === 'expiring') {
                assert.equal(first.src, candidates[0].audioURL, 'the original stays playable until the replacement loads');
                assert.deepEqual(reports.at(-1), [1, true]);
            } else {
                assert.equal(first.src, '');
                assert.deepEqual(reports.at(-1), [1, false]);
                first.dispatch('loadeddata');
                assert.deepEqual(reports.at(-1), [1, false], 'late readiness must not revive discarded audio');
            }
            if (fault === 'second failure') warmed.dispatch('error');
            else warmed.dispatch('loadeddata');
            await Promise.resolve();
            assert.equal(first.src, '');
        }
        await advance(234);
        await advance(239);
        assert.equal(candidates.length, fault === 'none' ? 1 : 2, fault);
        assert.equal(warmed.plays, 0, 'the candidate never starts early');
        playing.paused = playing.ended = true;
        playing.dispatch('pause');
        playing.dispatch('ended');
        playing.dispatch('ended');
        assert.equal(s.pauseRequests, 0);
        assert.equal(s.nextRequests.length, 1);
        assert.equal(s.nextRequests[0].natural, true);
        if (fault === 'second failure') continue;
        const next = candidates.at(-1);
        assert.deepEqual(reports.at(-1), [next.id, true]);
        const loading = { playbackGeneration: 2, stationLoading: true, isPlaying: false };
        s.state({ ...loading, pausePlayback: true, preparingId: next.id });
        // An outstanding thumbs-up can publish another full state during the pause report.
        s.state({ ...loading, feedback: 'thumbUp' });
        s.onState({ ...loading, audioURL: null, trackToken: null, preparingId: next.id });
        s.onState({ ...next, preparedId: next.id, isPlaying: true, playbackGeneration: 2, stationLoading: false });
        assert.equal(warmed.plays, 1, fault);
        assert.equal(playing.removed, true);
    }
});

test('Skip during a refresh adopts the buffer chosen by main even when the acknowledgement is delayed', async () => {
    for (const chosen of [1, 2]) {
        let now = 0;
        const candidates = [];
        const ack = Promise.withResolvers();
        const s = setup({ now: () => now, mixBuffer: id => id === 2 ? ack.promise : true,
            prepareMix: async () => {
                const id = candidates.length + 1;
                const candidate = { id, stationId: 'next', trackToken: 'track-' + id,
                    audioURL: 'https://fixture.invalid/' + id, expires: now + 600000 };
                candidates.push(candidate);
                return candidate;
            } });
        s.state({ isPlaying: true, shuffleMix: { smart: { preload: true }, canPreload: true }, duration: 600 });
        const playing = s.audio;
        const buffers = [];
        for (const t of [1, 580]) {
            now = t * 1000;
            playing.currentTime = t;
            playing.dispatch('timeupdate');
            await new Promise(resolve => setImmediate(resolve));
            buffers.push(s.audio);
            if (t === 580 && chosen === 1) s.node('next-btn').click();
            s.audio.dispatch('loadeddata');
        }
        if (chosen === 2) s.node('next-btn').click();
        assert.equal(s.nextRequests.length, 1);
        s.onState({ playbackGeneration: 2, stationLoading: true, preparingId: chosen, isPlaying: false });
        s.onState({ ...candidates[chosen - 1], preparedId: chosen, isPlaying: true, playbackGeneration: 2, stationLoading: false });
        ack.resolve(chosen === 2);
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(buffers[chosen - 1].plays, 1);
        assert.equal(buffers[2 - chosen].src, '');
        assert.equal(playing.plays, 1);
    }
});

test('a refresh that fails before its ready reply recovers only when main retired the old buffer', async () => {
    for (const outcome of ['accepted', 'rejected', 'new attempt', 'handoff']) {
        let now = 0;
        const candidates = [];
        const ack = Promise.withResolvers();
        const s = setup({ now: () => now, mixBuffer: (id, ready) => id === 2 && ready ? ack.promise : true,
            prepareMix: async () => {
                const id = candidates.length + 1;
                const candidate = { id, stationId: 'next', trackToken: 'next-' + id,
                    audioURL: 'https://fixture.invalid/next-' + id, expires: now + 600000 };
                candidates.push(candidate);
                return candidate;
            } });
        s.state({ isPlaying: true, shuffleMix: { smart: { preload: true }, canPreload: true }, duration: 600 });
        const playing = s.audio;
        const step = async time => {
            now = time * 1000;
            playing.currentTime = time;
            playing.dispatch('timeupdate');
            await new Promise(resolve => setImmediate(resolve));
        };
        await step(1);
        const original = s.audio;
        original.dispatch('loadeddata');
        await step(580);
        const replacement = s.audio;
        replacement.dispatch('loadeddata');
        replacement.dispatch('error');
        await step(581);
        assert.equal(candidates.length, 2, 'wait for main to identify the surviving buffer');
        assert.ok(original.src);
        if (outcome === 'new attempt') {
            s.onState({ resetMixPreload: true });
            await step(582);
            s.audio.dispatch('loadeddata');
        } else if (outcome === 'handoff') {
            s.onState({ playbackGeneration: 2, stationLoading: true, preparingId: 1, isPlaying: false });
        }
        ack.resolve(outcome !== 'rejected');
        await new Promise(resolve => setImmediate(resolve));
        if (outcome === 'accepted') assert.equal(candidates.length, 3, 'the last progress tick may have passed');
        if (outcome !== 'handoff') await step(585);
        const recovered = outcome === 'accepted' || outcome === 'new attempt';
        assert.equal(candidates.length, recovered ? 3 : 2, outcome);
        if (outcome === 'accepted') s.audio.dispatch('loadeddata');
        const selected = recovered ? s.audio : original;
        assert.ok(selected.src, outcome);
        assert.equal(replacement.src, '');
        const winner = candidates.at(recovered ? 2 : 0);
        s.onState({ ...winner, playbackGeneration: 2, stationLoading: false, preparedId: winner.id, isPlaying: true });
        assert.equal(selected.plays, 1, outcome);
    }
});

test('a failed refresh retries before the original expires at or during a natural handoff', async () => {
    for (const failure of ['response', 'error', 'stalled', 'pause report', 'mode check', 'twice', 'skip']) {
        let now = 0;
        const requests = [], candidates = [];
        const s = setup({ now: () => now, mixBuffer: () => true, prepareMix: async request => {
            const id = requests.push(request);
            if ((id === 2 && failure === 'response') || (id === 3 && failure === 'twice')) return null;
            candidates[id] = { id, stationId: 'next', trackToken: 'song-' + id, audioURL: 'https://fixture.invalid/' + id,
                expires: now + Math.min(600000, request.remaining * 1000 + 45000) };
            return candidates[id];
        } });
        const duration = failure === 'pause report' ? 600.5 : failure === 'mode check' ? 597 : 601;
        s.state({ isPlaying: true, shuffleMix: { smart: { preload: true }, canPreload: true }, duration });
        const playing = s.audio;
        const step = async time => {
            now = time * 1000;
            playing.currentTime = time;
            playing.dispatch('timeupdate');
            await new Promise(resolve => setImmediate(resolve));
        };
        await step(1);
        const first = s.audio;
        first.dispatch('loadeddata');
        await step(581);
        if (failure === 'stalled') s.audio.readyState = 0;
        else if (failure !== 'response') s.audio.dispatch('error');
        await step(590);
        assert.equal(requests.length, 2);
        await step(duration - 3);
        assert.deepEqual(requests.map(request => request.refreshId), [undefined, 1, 1], failure);
        assert.ok(first.src, 'Next can still use the original while it lasts');
        const skip = failure === 'skip';
        const selected = skip ? first : s.audio;
        if (!skip && failure !== 'twice') selected.dispatch('loadeddata');
        await step(duration - 0.1);
        if (!skip) await step(duration);
        assert.equal(requests.length, 3, 'never poll on repeated failures');
        if (failure === 'twice') continue;
        if (skip) s.node('next-btn').click();
        else {
            playing.ended = playing.paused = true;
            playing.dispatch('ended');
        }
        const id = skip ? 1 : 3;
        s.onState({ playbackGeneration: 2, stationLoading: true, preparingId: id, isPlaying: false });
        if (failure === 'pause report') now += 750;
        if (failure === 'mode check') now += 4200;
        s.onState({ ...candidates[id], preparedId: id, playbackGeneration: 2, stationLoading: false, isPlaying: true });
        assert.equal(selected.plays, 1);
    }
});

test('a failed refresh can recover once if the original preload is lost before the end', async () => {
    for (const failure of ['response', 'audio']) for (const loss of ['expired', 'error', 'evicted']) {
        let now = 0;
        const requests = [];
        const delayed = Promise.withResolvers();
        const s = setup({ now: () => now, mixBuffer: () => true, prepareMix: async request => {
            const id = requests.push(request);
            if (id === 2) {
                await delayed.promise;
                if (failure === 'response') return null;
            }
            return { id, stationId: 'next', audioURL: 'https://fixture.invalid/' + id,
                trackToken: 'track-' + id, expires: now + 600000 };
        } });
        s.state({ isPlaying: true, shuffleMix: { smart: { preload: true }, canPreload: true }, duration: 600 });
        const playing = s.audio;
        const step = async (time, clock = time) => {
            now = clock * 1000;
            playing.currentTime = time;
            playing.dispatch('timeupdate');
            await new Promise(resolve => setImmediate(resolve));
        };
        await step(1);
        const first = s.audio;
        first.dispatch('loadeddata');
        await step(580, 588);
        await step(581, 589);
        assert.equal(requests.length, 2, 'never overlap the pending refresh');
        delayed.resolve();
        await new Promise(resolve => setImmediate(resolve));
        if (failure === 'audio') s.audio.dispatch('error');
        await step(584, 592);
        assert.equal(requests.length, 2, 'keep using the original while it is healthy');
        if (loss === 'error') first.dispatch('error');
        if (loss === 'evicted') first.readyState = 1;
        if (loss === 'expired') [...s.timers].find(timer => timer.delay === 600000).callback();
        await step(594, loss === 'expired' ? 602 : 599);
        assert.equal(requests.length, 3, failure + '/' + loss);
        assert.equal(requests[2].refreshId, undefined);
        s.audio.dispatch('error');
        await step(598, 606);
        assert.equal(requests.length, 3);
        assert.equal(playing.paused, false);
        assert.equal(s.nextRequests.length, 0);
    }
});

test('rewinding past the refresh window lets an aging original buffer be replaced at the new ending', async () => {
    for (const failure of ['response', 'audio', 'pending', 'stalled']) {
        let now = 0;
        const requests = [];
        const delayed = Promise.withResolvers();
        const s = setup({ now: () => now, mixBuffer: () => true, prepareMix: async request => {
            const id = requests.push(request);
            if (id === 2 && failure === 'pending') return delayed.promise;
            if (id === 2 && failure === 'response') return null;
            return { id, stationId: 'next', trackToken: 'track-' + id, audioURL: 'https://fixture.invalid/' + id,
                expires: now + request.remaining * 1000 + 45000 };
        } });
        s.state({ isPlaying: true, shuffleMix: { smart: { preload: true }, canPreload: true }, duration: 240 });
        const playing = s.audio;
        const step = async (time, clock) => {
            now = clock * 1000;
            playing.currentTime = time;
            playing.dispatch('timeupdate');
            await new Promise(resolve => setImmediate(resolve));
        };
        await step(1, 1);
        const original = s.audio;
        original.dispatch('loadeddata');
        await step(220, 235);
        if (failure === 'audio') s.audio.dispatch('error');
        if (failure === 'stalled') s.audio.readyState = 0;
        await step(223, 238);
        assert.equal(requests.length, 2);
        // After a 30-second rewind the original expires exactly at the new end.
        playing.currentTime = 193;
        playing.dispatch('seeked');
        await step(220, 265);
        if (failure === 'pending') assert.equal(requests.length, 2, 'wait for the earlier refresh');
        delayed.resolve(null);
        await new Promise(resolve => setImmediate(resolve));
        await step(221, 266);
        assert.deepEqual(requests.map(request => request.refreshId), [undefined, 1, 1], failure);
        assert.ok(original.src, 'keep the original until the replacement is ready');
        s.audio.dispatch('loadeddata');
        await step(239, 284);
        assert.equal(requests.length, 3);
        assert.equal(original.src, '');
    }
});

test('a rewind after failed preloads gives the next ending a fresh attempt without overlapping reads', async () => {
    for (const failure of ['offline', 'audio', 'pending', 'late error', 'stalled']) {
        const requests = [];
        let now = 0;
        const gate = Promise.withResolvers();
        const s = setup({ now: () => now, mixBuffer: () => true, prepareMix: async ({ remaining }) => {
            const id = requests.push(remaining);
            if (id === 1) return { retry: true };
            if (id === 2 && failure === 'offline') return null;
            if (id === 2 && failure === 'pending') return gate.promise;
            return { id, stationId: 'next', trackToken: 'next-' + id, expires: now + 300000,
                audioURL: 'https://fixture.invalid/next-' + id };
        } });
        s.state({ isPlaying: true, shuffleMix: { smart: { preload: true }, canPreload: true }, duration: 240 });
        const playing = s.audio;
        const step = async time => {
            playing.currentTime = time;
            playing.dispatch('timeupdate');
            await new Promise(resolve => setImmediate(resolve));
        };
        await step(1);
        await step(220);
        if (failure === 'audio') s.audio.dispatch('error');
        if (failure === 'stalled') s.audio.readyState = 0;
        await step(235);
        playing.currentTime = 0;
        playing.dispatch('seeked');
        if (failure === 'pending') await step(1);
        assert.deepEqual(requests, [239, 20]);
        gate.resolve(null);
        await new Promise(resolve => setImmediate(resolve));
        if (failure === 'late error') s.audio.dispatch('error');
        await step(2);
        if (failure === 'stalled') {
            now += 220000;
            await step(221);
            assert.deepEqual(requests, [239, 20, 19]);
        } else assert.deepEqual(requests, [239, 20, 238], failure);
        s.audio.dispatch('loadeddata');
        await step(222);
        assert.equal(requests.length, 3);
    }
});

test('a stalled replacement cannot block recovery after the original preload becomes unusable', async () => {
    for (const fault of ['sleep', 'evicted', 'healthy', 'late download']) {
        let now = 0;
        const requests = [], reports = [];
        const s = setup({ now: () => now, mixBuffer: (id, ready) => reports.push([id, ready]),
            prepareMix: async request => {
                const id = requests.push(request);
                return { id, stationId: 'next', trackToken: 'next-' + id, expires: now + 600000,
                    audioURL: 'https://fixture.invalid/next-' + id };
            } });
        s.state({ isPlaying: true, shuffleMix: { smart: { preload: true }, canPreload: true }, duration: 600 });
        const playing = s.audio;
        const step = async (time, clock = time) => {
            now = clock * 1000;
            playing.currentTime = time;
            playing.dispatch('timeupdate');
            await new Promise(resolve => setImmediate(resolve));
        };
        await step(1);
        const first = s.audio;
        first.dispatch('loadeddata');
        await step(580);
        const stalled = s.audio;
        stalled.readyState = 0;
        if (fault === 'evicted' || fault === 'late download') first.readyState = 1;
        await step(582);
        assert.equal(requests.length, 2, 'allow the normal download grace period');
        if (fault === 'late download') {
            stalled.readyState = 3;
            stalled.dispatch('loadeddata');
            await Promise.resolve();
        }
        // The wall clock can advance before either timer fires on wake.
        await step(589, fault === 'sleep' ? 1800 : 589);
        if (fault === 'healthy' || fault === 'late download') {
            assert.equal(requests.length, 2);
            assert.ok((fault === 'healthy' ? first : stalled).src);
            continue;
        }
        assert.equal(requests.length, 3, fault);
        assert.equal(requests[2].refreshId, undefined);
        assert.equal(first.src, '');
        assert.equal(stalled.src, '');
        stalled.dispatch('loadeddata');
        assert.deepEqual(reports, [[1, true], [2, false], [1, false]]);
        s.audio.dispatch('error');
        await step(595, fault === 'sleep' ? 1806 : 595);
        assert.equal(requests.length, 3, 'no polling');
    }
});

test('one final recovery after a ready late buffer is lost to replay, sleep, or media eviction', async () => {
    for (const reason of ['replay', 'sleep', 'error', 'eviction']) {
        let now = 0;
        const requests = [];
        const s = setup({ now: () => now, mixBuffer: () => true,
            prepareMix: async request => {
                requests.push(request.remaining);
                const id = requests.length;
                return { id, stationId: 'next', audioURL: 'https://fixture.invalid/' + id,
                    trackToken: 'track-' + id, expires: now + Math.min(600000, request.remaining * 1000 + 45000) };
            } });
        s.state({ isPlaying: true, shuffleMix: { smart: { preload: true }, canPreload: true }, duration: 600 });
        const playing = s.audio;
        const advance = async (time, clock = time) => {
            now = clock * 1000;
            playing.currentTime = time;
            playing.dispatch('timeupdate');
            await new Promise(resolve => setImmediate(resolve));
        };
        await advance(1);
        s.audio.dispatch('loadeddata');
        await advance(580);
        s.audio.dispatch('loadeddata');
        await advance(581);
        assert.equal(requests.length, 2);
        let delay = 0;
        if (reason === 'replay') {
            playing.currentTime = 0;
            playing.dispatch('seeked');
            delay = 581;
            await advance(2, delay + 2);
        }
        if (reason === 'sleep') delay = 100;
        if (reason === 'error') s.audio.dispatch('error');
        if (reason === 'eviction') s.audio.readyState = 1;
        await advance(590, 590 + delay);
        assert.deepEqual(requests, [599, 20, 10], reason);
        s.audio.dispatch('loadeddata');
        if (reason === 'replay') {
            playing.currentTime = 0;
            playing.dispatch('seeked');
            delay += 590;
            await advance(5, delay + 5);
            await advance(590, delay + 590);
            assert.deepEqual(requests, [599, 20, 10, 10], 'each replay gets its own ending');
            s.audio.dispatch('loadeddata');
        }
        s.audio.dispatch('error');
        await advance(595, 595 + delay);
        assert.equal(requests.length, reason === 'replay' ? 4 : 3, 'no polling after another failure');
    }
});

test('Shuffle prepares once after a second of playback, even on a long track', async () => {
    const attempts = [];
    const s = setup({ prepareMix: async value => { attempts.push(value); return null; } });
    const mix = { smart: { preload: true }, canPreload: true };
    const playing = { isPlaying: true, isShuffle: true, shuffleMix: mix, duration: 240 };
    s.state(playing);
    const advance = time => { s.audio.currentTime = time; s.audio.dispatch('timeupdate'); };
    advance(0.15);
    s.audio.seeking = true;
    advance(1.1);
    s.audio.seeking = false;
    s.audio.readyState = 2;
    advance(1.2);
    assert.equal(attempts.length, 0);
    s.audio.readyState = 4;
    advance(1.5);
    assert.equal(attempts.length, 1);
    assert.equal(attempts[0].remaining, 238.5);
    await Promise.resolve();
    for (const time of [5, 60, 221, 235, 238]) advance(time);
    assert.equal(attempts.length, 1);
    s.state({ ...playing, playbackGeneration: 2, trackToken: 'another', queue: [{ id:'TR:1' }] });
    advance(2);
    assert.equal(attempts.length, 1);
    s.state({ ...playing, playbackGeneration: 2, trackToken: 'another', queue: [] });
    advance(3);
    assert.equal(attempts.length, 2);
    s.state({ ...playing, playbackGeneration: 3, trackToken: 'blocked', shuffleMix: { ...mix, canPreload: false } });
    advance(3);
    assert.equal(attempts.length, 2);
});
