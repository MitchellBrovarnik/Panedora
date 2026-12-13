const test = require('node:test');
const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const {SystemTray} = require('../system-tray');

function create({ fail = false } = {}) {
    let shown = true;
    const calls = [];
    const window = Object.assign(new EventEmitter(), {
        hide() { shown = false; }, show() { shown = true; }, focus() {}, isMinimized:() => false,
        isDestroyed:() => false, isVisible:() => shown
    });
    const electron = {
        Tray:class extends EventEmitter {
            setToolTip(label) { this.label = label; }
            setContextMenu(items) { this.items = items; }
            destroy() { this.destroyed = true; }
        },
        nativeImage:{ createFromPath:() => ({isEmpty:() => fail,resize:() => ({})}) },
        Menu:{ buildFromTemplate:items => items },
        app:{ quit() { calls.push('quit'); } }
    };
    const tray = new SystemTray({ window, electron, execute:name => calls.push(name),
        config:{ getTrayOptions:() => ({}),setTrayOptions:() => true }, platform:'linux' });
    return { window, tray, calls };
}

test('tray options are opt-in and quitting bypasses close-to-tray', () => {
    const {window, tray, calls} = create();
    let prevented = 0;
    const close = () => window.emit('close',{preventDefault:() => prevented++});
    close();
    assert.equal(prevented,0);
    tray.change('close',true);
    close();
    assert.equal(prevented,1);
    assert.equal(window.isVisible(),false);
    tray.tray.emit('click');
    assert.ok(window.isVisible());
    tray.update({track:'One',artist:'Two',trackToken:'test',isPlaying:true});
    assert.equal(tray.tray.label,'One — Two');
    tray.tray.items.find(item => item.label === 'Pause').click();
    tray.tray.items.at(-1).click();
    close();
    assert.deepEqual(calls,['toggle','quit']);
    assert.equal(prevented,1);
    tray.dispose();
    assert.equal(tray.tray,null);
});

test('missing icon and unknown preferences never trap a hidden window', () => {
    const {window,tray} = create({fail:true});
    assert.equal(tray.change('close',true),null);
    assert.equal(tray.change('unknown',true),null);
    window.emit('close',{preventDefault:() => assert.fail()});
    assert.ok(window.isVisible());
});
