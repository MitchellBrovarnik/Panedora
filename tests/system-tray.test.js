const test = require('node:test');
const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const {SystemTray} = require('../system-tray');

function create({ fail = false, options = {}, save = () => true, app = {}, onFailure } = {}) {
    let shown = true;
    let minimized = false;
    const calls = [];
    const window = Object.assign(new EventEmitter(), {
        hide() { shown = false; },
        show() { shown = true; this.emit('show'); },
        minimize() { minimized = true; this.emit('minimize'); },
        restore() { minimized = false; this.emit('restore'); },
        focus() {},
        isMinimized: () => minimized,
        isDestroyed: () => false,
        isVisible: () => shown
    });
    const electron = {
        Tray:class extends EventEmitter {
            setToolTip(label) { this.label = label; }
            setContextMenu(items) { this.items = items; }
            destroy() { this.destroyed = true; }
        },
        nativeImage:{ createFromPath:() => ({isEmpty:() => fail,resize:() => ({})}) },
        Menu:{ buildFromTemplate:items => items },
        app:{ quit() { calls.push('quit'); }, ...app }
    };
    const tray = new SystemTray({ window, electron, onFailure, execute:name => calls.push(name),
        config:{ getTrayOptions:() => options, setTrayOptions(changes) {
            if (!save(changes)) return false;
            options = { ...options, ...changes };
            return true;
        } }, platform:'win32' });
    return { window, tray, calls };
}

test('Start with Windows reads the same named user item on upgrade, enable, restart and disable', () => {
    const user = { name: 'Panedora', scope: 'user', enabled: true };
    let items = [user, { ...user, scope: 'machine' }, { ...user, name: 'Another entry' }];
    const app = {
        isPackaged: true,
        getLoginItemSettings({ path }) {
            assert.equal(path, process.execPath);
            // Windows openAtLogin only reflects the default AppUserModelID entry.
            return { openAtLogin: false, executableWillLaunchAtLogin: true, launchItems: items };
        },
        setLoginItemSettings({ name, openAtLogin, enabled, path }) {
            assert.equal(name, user.name);
            assert.equal(path, process.execPath);
            items = items.filter(item => item !== user);
            if (openAtLogin) {
                user.enabled = enabled;
                items.push(user);
            }
        }
    };
    const { tray } = create({ app });
    assert.equal(tray.status().login, true);
    user.enabled = false;
    assert.equal(tray.status().login, false, 'respect a switch disabled in Windows');
    assert.equal(tray.change('login', true).login, true);
    const restarted = create({ app }).tray;
    assert.equal(restarted.status().login, true);
    assert.equal(restarted.change('login', false).login, false);
    assert.equal(items.length, 2, 'leave unrelated items alone');
});

test('startup failures identify the switch without exposing native error text or blocking local settings', () => {
    const failures = [];
    const app = { isPackaged: true, getLoginItemSettings: () => ({ launchItems: [] }),
        setLoginItemSettings() {} };
    const { tray } = create({ app, onFailure: (...args) => failures.push(args) });
    assert.equal(tray.change('login', true).login, false);
    tray.electron.app.setLoginItemSettings = () => { throw new Error('private'); };
    assert.equal(tray.change('login', true), null);
    tray.electron.app.getLoginItemSettings = () => { throw new Error('private'); };
    assert.equal(tray.change('close', true).close, true);
    assert.equal(tray.status().loginUnavailable, true);
    create({ save: () => false, onFailure: (...args) => failures.push(args) }).tray.change('startHidden', true);
    assert.deepEqual(failures, [['login', 'verification'], ['login', 'write'], ['login', 'read'],
        ['login', 'read'], ['startHidden', 'profile']]);
});

test('tray options are opt-in and quitting bypasses close-to-tray', () => {
    const {window, tray, calls} = create();
    let prevented = 0;
    const close = () => window.emit('close',{preventDefault:() => prevented++});
    close();
    assert.equal(prevented,0);
    tray.change('close',true);
    assert.equal(tray.tray, null, 'A visible window has no tray icon');
    close();
    assert.equal(prevented,1);
    assert.equal(window.isVisible(),false);
    tray.tray.emit('click');
    assert.ok(window.isVisible());
    assert.equal(tray.tray, null, 'Clicking the icon removes it');
    close();
    tray.tray.items.at(-1).click();
    close();
    assert.deepEqual(calls,['quit']);
    assert.equal(prevented,2);
    tray.dispose();
    assert.equal(tray.tray,null);
});

test('custom and native minimize can hide to the tray and the menu restores the window', () => {
    const { window, tray, calls } = create({ options: { minimize: true, close: true } });
    tray.update({ track: 'One', artist: 'Two', trackToken: 'test', isPlaying: true });
    tray.minimize();
    assert.equal(window.isVisible(), false);
    assert.equal(window.isMinimized(), false);
    const firstIcon = tray.tray;
    assert.equal(firstIcon.label, 'One — Two');
    firstIcon.items.find(item => item.label === 'Pause').click();
    assert.deepEqual(calls, ['toggle']);
    tray.update({ ...tray.state, isPlaying: false });
    assert.ok(firstIcon.items.some(item => item.label === 'Play'));
    firstIcon.items.find(item => item.label === 'Show Panedora').click();
    assert.equal(window.isVisible(), true);
    assert.equal(firstIcon.destroyed, true);
    assert.equal(tray.tray, null);

    window.minimize(); // The native minimize event supplies no cancelable event.
    assert.equal(window.isVisible(), false);
    assert.equal(window.isMinimized(), true);
    assert.notEqual(tray.tray, firstIcon);
    tray.tray.emit('click');
    assert.equal(window.isVisible(), true);
    assert.equal(window.isMinimized(), false);
    assert.equal(tray.tray, null);

    tray.change('minimize', false);
    tray.minimize();
    assert.equal(window.isMinimized(), true);
    assert.equal(tray.tray, null, 'Close to tray has no effect on minimize');
});

test('tray Play can retry an empty station response without enabling unavailable actions', () => {
    const { tray, calls } = create({ options: { minimize: true } });
    const empty = { stationId: 'radio', trackToken: null, playbackGeneration: 7, isPlaying: false };
    tray.minimize();
    const play = () => tray.tray.items.find(item => item.label === 'Play');
    assert.equal(play().enabled, false);
    for (const disabled of [{ stationLoading: true }, { streamBlocked: true }]) {
        tray.update({ ...empty, ...disabled });
        assert.equal(play().enabled, false);
    }
    tray.update(empty);
    assert.equal(play().enabled, true);
    play().click();
    assert.deepEqual(calls, ['toggle']);
    for (const label of ['Next', 'Replay current song', 'Open mini player']) {
        assert.equal(tray.tray.items.find(item => item.label === label).enabled, false);
    }
});

test('a stale tray menu cannot pause a resumed song or skip the next playlist entry', () => {
    const { tray, calls } = create({ options: { minimize: true } });
    const state = { stationId: 'radio', playbackGeneration: 2, trackIndex: 0, trackToken: 'same-token',
        isPlaying: false, stationCanPrevious: true };
    tray.update(state);
    tray.minimize();
    const item = label => tray.tray.items.find(row => row.label === label);
    const play = item('Play');
    tray.update({ ...state, isPlaying: true });
    play.click();
    assert.deepEqual(calls, [], 'a delayed Play must not become Pause');
    const next = item('Next'), pause = item('Pause');
    tray.update({ ...state, isPlaying: true, trackIndex: 1 });
    next.click();
    pause.click();
    assert.deepEqual(calls, [], 'a repeated track token can describe a different playlist entry');
    const activeNext = item('Next'), activePause = item('Pause');
    tray.setPrevious(false);
    activeNext.click();
    activePause.click();
    assert.deepEqual(calls, ['next', 'toggle']);
});

test('tray follows the radio and album Replay/Previous actions and their restrictions', () => {
    const { tray, calls } = create({ options: { minimize: true } });
    const radio = { trackToken: 'station', canRestart: true };
    tray.update(radio);
    tray.minimize();
    const back = () => tray.tray.items[3];
    assert.equal(back().label, 'Replay current song');
    assert.equal(back().enabled, true);
    back().click();
    for (const reason of [{ canRestart: false }, { stationLoading: true }, { streamBlocked: true }]) {
        tray.update({ ...radio, ...reason });
        assert.equal(back().enabled, false);
    }
    const album = { trackToken: 'album', onDemand: true, albumPlayback: true, catalogCanSeek: true };
    tray.update(album);
    assert.equal(back().label, 'Replay current song');
    tray.update({ ...album, catalogCanPrevious: true });
    const previous = back();
    assert.equal(previous.label, 'Previous track');
    assert.equal(previous.enabled, true);
    previous.click();
    tray.setPrevious(false);
    assert.equal(back().label, 'Replay current song');
    previous.click(); // An already-open menu must not execute the opposite action.
    back().click();
    assert.deepEqual(calls, ['prev', 'prev', 'prev']);
    tray.update({ ...tray.state, isPlaying: false });
    assert.equal(back().label, 'Replay current song');
    tray.setPrevious(true);
    assert.equal(back().label, 'Previous track');
    tray.update({ ...tray.state, catalogCanSeek: false, canRestart: false });
    assert.equal(back().enabled, true);
    tray.update({ ...tray.state, catalogCanPrevious: false });
    assert.equal(back().enabled, false);
});

test('station and Shuffle tray actions follow the renderer even when the tray opens mid-song', () => {
    const { tray, calls } = create({ options: { minimize: true } });
    const station = { trackToken: 'song', playbackGeneration: 1, stationCanPrevious: true };
    const back = () => tray.tray.items[3];
    tray.update(station);
    tray.setPrevious(false);
    tray.minimize();
    const replay = back();
    assert.equal(replay.label, 'Replay current song');
    replay.click();
    tray.setPrevious(true);
    const previous = back();
    assert.equal(previous.label, 'Previous track');
    assert.equal(previous.enabled, true);
    previous.click();
    replay.click(); // A stale Replay must not go back a track.
    assert.deepEqual(calls, ['prev', 'prev']);

    // The same recording can start again with a different preceding song.
    tray.update({ ...station, isShuffle: true, playbackGeneration: 2 });
    previous.click();
    assert.equal(calls.length, 2);
    const shufflePrevious = back();
    assert.equal(shufflePrevious.label, 'Previous track');
    shufflePrevious.click();
    tray.setPrevious(false);
    shufflePrevious.click();
    assert.equal(back().label, 'Replay current song');
    assert.equal(calls.length, 3);
});

test('tray checks station Previous and current replay permissions independently', () => {
    const { tray, calls } = create({ options: { minimize: true } });
    const station = { trackToken: 'restricted', stationCanPrevious: true, canRestart: false };
    tray.update(station);
    tray.minimize();
    const back = () => tray.tray.items[3];
    assert.equal(back().label, 'Previous track');
    assert.equal(back().enabled, true);
    for (const reason of [{ stationLoading: true }, { streamBlocked: true }, { stationCanPrevious: false }, { onDemand: true }]) {
        tray.update({ ...station, ...reason });
        assert.equal(back().enabled, false);
        back().click();
    }
    tray.update(station);
    tray.setPrevious(false);
    assert.equal(back().label, 'Replay current song');
    assert.equal(back().enabled, false);
    back().click();
    assert.deepEqual(calls, []);
});

test('missing icon and unknown preferences never trap a hidden window', () => {
    const {window,tray} = create({fail:true, options:{ close:true, minimize:true }});
    assert.equal(tray.change('unknown',true),null);
    window.emit('close',{preventDefault:() => assert.fail()});
    assert.ok(window.isVisible(), 'Close remains available if there is no tray');
    tray.minimize();
    assert.ok(window.isMinimized());
    assert.equal(tray.tray, null);
});

test('launch minimized stays on the taskbar until the window is opened and minimized again', () => {
    for (const trayOptions of [{}, { minimize: true }, { close: true }, { close: true, minimize: true }]) {
        const { window, tray } = create({ options: { startHidden: true, ...trayOptions } });
        assert.equal(window.isMinimized(), true);
        assert.equal(window.isVisible(), true, 'The taskbar can still restore the window');
        assert.equal(tray.tray, null);
        window.emit('minimize'); // A delayed native startup event must still leave it on the taskbar.
        assert.equal(tray.tray, null);
        window.restore();
        window.minimize();
        assert.equal(!!tray.tray, !!trayOptions.minimize, 'After restore, the minimize setting takes effect');
    }
});

test('disabling the last tray preference restores the window, and failed saves leave preferences as they were', () => {
    const { window, tray } = create({ options: { close: true } });
    window.emit('close', { preventDefault() {} });
    assert.equal(window.isVisible(), false);
    const icon = tray.tray;
    assert.ok(icon);
    assert.equal(tray.change('close', false).close, false);
    assert.equal(window.isVisible(), true);
    assert.equal(icon.destroyed, true);
    const failedSave = create({ save: () => false });
    assert.equal(failedSave.tray.change('minimize', true), null);
    failedSave.tray.minimize();
    assert.equal(failedSave.tray.tray, null);
    assert.equal(failedSave.window.isMinimized(), true);
});
