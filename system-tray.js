const path = require('node:path');

class SystemTray {
    constructor({ electron, window, config, execute, toggleMini, platform = process.platform }) {
        this.electron = electron;
        this.win = window;
        this.config = config;
        this.execute = execute;
        this.toggleMini = toggleMini;
        this.platform = platform;
        this.state = {};
        this.loginSupported = platform === 'win32' && electron.app.isPackaged;
        this.options = config.getTrayOptions();
        if (!this.sync()) this.options = {};
        for (const action of ['close', 'minimize']) {
            window.on(action, event => {
                if (this.quitting || !this.tray || !this.options[action]) return;
                event.preventDefault();
                window.hide();
            });
        }
        window.on('query-session-end', () => { this.quitting = true; });
        window.on('closed', () => this.dispose());
        if (this.options.startHidden) {
            if (this.tray) window.hide();
            else window.minimize();
        }
    }

    show() {
        if (this.win.isDestroyed()) return;
        if (this.win.isMinimized()) this.win.restore();
        this.win.show();
        this.win.focus();
    }

    status() {
        const login = this.loginSupported && this.electron.app.getLoginItemSettings({ name:'Panedora' }).openAtLogin;
        return { ...this.options, loginSupported:this.loginSupported, login };
    }

    change(key, value) {
        if (typeof value !== 'boolean') return null;
        if (key === 'login' && this.loginSupported) {
            this.electron.app.setLoginItemSettings({ name:'Panedora', openAtLogin:value });
            return this.status();
        }
        if (!['close','minimize','startHidden'].includes(key)) return null;
        const old = this.options;
        this.options = { ...old, [key]:value };
        if (!this.sync() || !this.config.setTrayOptions(this.options)) {
            this.options = old;
            this.sync();
            return null;
        }
        return this.status();
    }

    sync() {
        const { Tray, nativeImage } = this.electron;
        if (!this.options.close && !this.options.minimize) {
            if (this.tray && !this.win.isVisible()) this.show();
            this.remove();
            return true;
        }
        if (this.tray) return true;
        try {
            const file = this.platform === 'win32' ? 'icon.ico' : 'icon.png';
            const icon = nativeImage.createFromPath(path.join(__dirname, 'assets', file));
            if (icon.isEmpty()) return false;
            this.tray = new Tray(icon.resize({width:20,height:20}));
            this.tray.on('click', () => this.show());
            this.update(this.state);
            return true;
        } catch {
            this.remove();
            return false;
        }
    }

    update(state) {
        this.state = state;
        if (!this.tray) return;
        const label = [state.track, state.artist].filter(Boolean).join(' — ').slice(0,120) || 'Panedora';
        const key = JSON.stringify([label,state.isPlaying,state.trackToken,state.stationLoading,state.streamBlocked,
            state.onDemand,state.catalogCanSkip]);
        if (key === this.key) return;
        const enabled = !!state.trackToken && !state.stationLoading && !state.streamBlocked;
        const menu = this.electron.Menu.buildFromTemplate([
            { label:label.replace(/&/g, '&&'), enabled:false },
            { type:'separator' },
            { label:state.isPlaying ? 'Pause' : 'Play', enabled, click:() => this.execute('toggle') },
            { label:'Previous', enabled, click:() => this.execute('prev') },
            { label:'Next', enabled:enabled && (!state.onDemand || state.catalogCanSkip), click:() => this.execute('next') },
            { type:'separator' },
            { label:'Show Panedora', click:() => this.show() },
            { label:'Open mini player', enabled:!!state.trackToken, click:() => { this.show(); this.toggleMini(); } },
            { label:'Quit Panedora', click:() => { this.quitting = true; this.electron.app.quit(); } }
        ]);
        this.tray.setToolTip(label);
        this.tray.setContextMenu(menu);
        this.key = key;
    }

    remove() {
        this.tray?.destroy();
        this.tray = null;
        this.key = null;
    }

    dispose() {
        this.quitting = true;
        this.remove();
    }
}

module.exports = { SystemTray };
