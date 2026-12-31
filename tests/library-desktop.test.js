const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const tick = () => new Promise(resolve => setImmediate(resolve));

// Exercise the renderer and mix editor together with the desktop adapter.
function setup(t) {
    const { window } = new JSDOM('<div id="page-content"></div>', { runScripts: 'outside-only' });
    t.after(() => window.close());
    window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    window.HTMLDialogElement.prototype.close = function () {
        this.open = false;
        this.dispatchEvent(new window.Event('close'));
    };
    const starts = [];
    let saved = { mode: 'custom', ids: ['1'], activePreset: 'Morning',
        presets: [{ name: 'Morning', ids: ['1'] }, { name: 'Evening', ids: ['2'] }] };
    const content = {
        getMix: async () => structuredClone(saved),
        saveMix: async draft => {
            saved = draft.selectOnly ? { ...saved, activePreset: draft.activePreset } : structuredClone(draft);
            return true;
        },
        playShuffle: async () => { starts.push(saved.activePreset); return { success: true }; }
    };
    window.api = { content };
    const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    window.eval(['components.js', 'library-view.js', 'library-desktop.js', 'renderer.js'].map(read).join('\n') + `
        document.removeEventListener('DOMContentLoaded', init);
        window.ui = { AppState, renderLibraryPage };
    `);
    const { AppState, renderLibraryPage } = window.ui;
    AppState.isLoggedIn = true;
    AppState.currentPage = 'library';
    AppState.stations = ['1', '2'].map(id => ({ id, stationId: id, name: 'Radio ' + id }));
    window.DesktopLibrary.login({ isLoggedIn: true, historySession: 3 });
    const publish = library => window.DesktopLibrary.receive({ session: 3, library, status: { running: true } });
    const find = selector => window.document.querySelector(selector);
    function change(selector, value, event = 'change') {
        const input = find(selector);
        input.value = value;
        input.dispatchEvent(new window.Event(event, { bubbles: true }));
    }
    function filter(value) {
        change('#library-filter', value, 'input');
        renderLibraryPage();
    }
    renderLibraryPage();
    return { find, change, filter, starts, content, publish, renderLibraryPage };
}

test('a rating search survives sync but never hides station cards on a return to Library', t => {
    const { find, filter, publish, renderLibraryPage } = setup(t);
    const remount = () => {
        find('#page-content').replaceChildren();
        renderLibraryPage();
    };
    find('#library-tab-liked').click();
    filter('Anchor');
    publish({ liked: [{ id: 'TR:1', name: 'Anchor', stationIds: ['1'] }] });
    assert.equal(find('#library-filter').value, 'Anchor');
    assert.equal(find('.lv-station').textContent, 'Radio 1');
    remount();
    assert.equal(find('[role=tab][aria-selected=true]').textContent, 'Stations');
    assert.equal(find('#library-filter').value, '');
    assert.equal(find('#library-cards').querySelectorAll('.card').length, 3);
    filter('Radio 2');
    remount();
    assert.equal(find('#library-filter').value, 'Radio 2');
    assert.equal(find('#library-cards').querySelectorAll('.card').length, 1);
});

test('a slow shuffle start allows a different mix while ignoring duplicate clicks', async t => {
    const { content, starts, find, change } = setup(t);
    find('#library-tab-mixes').click();
    await tick();
    const play = content.playShuffle;
    const first = Promise.withResolvers();
    content.playShuffle = async () => {
        const result = await play();
        return starts.length === 1 ? first.promise : result;
    };
    find('.lv-hero .lv-primary').click();
    await tick();
    find('.lv-hero .lv-primary').click();
    await tick();
    assert.deepEqual(starts, ['Morning']);
    change('.lv-toolbar select', 'Evening');
    find('.lv-hero .lv-primary').click();
    await tick();
    first.resolve({ error: 'Previous selection' });
    await tick();
    assert.deepEqual(starts, ['Morning', 'Evening']);
    assert.equal(find('.lv-hero h2').textContent, 'Evening');
    assert.equal(find('.error-toast'), null);
});

test('editing, renaming and creating a mix keep Play on the saved selection through sync', async t => {
    const { find, change, filter, starts, publish } = setup(t);
    find('#library-tab-mixes').click();
    await tick();
    async function save(name, create = false) {
        find(create ? '[aria-label="New mix"]' : '[aria-label="Edit mix"]').click();
        await tick();
        if (create) find('#mix-all').click();
        change('.mix-presets input', name, 'input');
        find('#mix-save').click();
        await tick();
        publish({ liked: [] });
        assert.equal(find('.lv-hero h2').textContent, name);
        if (find('.lv-toolbar select')) assert.equal(find('.lv-toolbar select').value, name);
        find('.lv-hero .lv-primary').click();
        await tick();
        assert.equal(starts.at(-1), name);
    }
    assert.equal(find('.lv-hero h2').textContent, 'Morning');
    await save('Morning');
    change('.lv-toolbar select', 'Evening');
    filter('Radio 2');
    await save('Night');
    assert.equal(find('#library-filter').value, 'Radio 2');
    filter('Morning');
    await save('Day');
    assert.equal(find('#library-filter').value, '');
    change('.lv-toolbar select', 'Night');
    await save('Late night');
    await save('After dark');
    await save('All day', true);
});
