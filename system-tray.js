const path = require('node:path');
const LOGIN_ITEM = 'Panedora'; // Keep the existing Windows entry and uninstaller in sync.

class SystemTray {
    constructor({ electron, window, config, execute, toggleMini, onFailure = () => {}, platform = process.platform }) {
        this.electron = electron;
        this.win = window;
        this.config = config;
        this.execute = execute;
        this.toggleMini = toggleMini;
        this.onFailure = onFailure;
        this.platform = platform;
        this.tray = null;
        this.state = {};
        this.loginSupported = platform === 'win32' && electron.app.isPackaged;
        // The startup minimize may emit its native event after minimize() returns.
        let startedMinimized = this.options.startHidden;
        window.on('close', event => {
            if (this.options.close && this.hideToTray()) event.preventDefault();
        });
        window.on('minimize', () => {
            if (!startedMinimized && this.options.minimize) this.hideToTray();
        });
        window.on('show', () => this.remove());
        window.on('restore', () => {
            startedMinimized = false;
            if (window.isVisible()) this.remove();
        });
        window.on('query-session-end', () => { this.quitting = true; });
        window.on('closed', () => this.dispose());
        if (startedMinimized) window.minimize();
    }

    // The profile already caches successful reads. A second cache here would
    // retain temporary defaults if the first read failed during startup.
    get options() {
        return this.config.getTrayOptions();
    }

    minimize() {
        if (!this.options.minimize || !this.hideToTray()) this.win.minimize();
    }

    show() {
        if (this.win.isDestroyed()) return;
        if (this.win.isMinimized()) this.win.restore();
        this.win.show();
        this.win.focus();
        this.remove();
    }

    status() {
        const status = { ...this.options, loginSupported: this.loginSupported, login: false };
        if (!this.loginSupported) return status;
        try {
            // Electron's openAtLogin checks the AppUserModelID, not the custom
            // name passed to the setter. launchItems is filtered by executable.
            const { launchItems } = this.electron.app.getLoginItemSettings({ path: process.execPath });
            status.login = launchItems.some(item => item.scope === 'user' &&
                item.name.toLowerCase() === LOGIN_ITEM.toLowerCase() && item.enabled);
        } catch {
            status.loginUnavailable = true;
            this.onFailure('login', 'read');
        }
        return status;
    }

    change(key, value) {
        if (typeof value !== 'boolean') return null;
        if (key === 'login' && this.loginSupported) {
            try {
                this.electron.app.setLoginItemSettings({
                    name: LOGIN_ITEM, path: process.execPath, openAtLogin: value, enabled: value
                });
            } catch {
                this.onFailure(key, 'write');
                return null;
            }
            const status = this.status();
            if (!status.loginUnavailable && status.login !== value) this.onFailure(key, 'verification');
            return status;
        }
        if (!['close','minimize','startHidden'].includes(key)) return null;
        if (!this.config.setTrayOptions({ [key]: value })) {
            this.onFailure(key, 'profile');
            return null;
        }
        const status = this.status();
        if (this.tray && !status.close && !status.minimize) this.show();
        return status;
    }

    hideToTray() {
        if (this.quitting || this.win.isDestroyed()) return false;
        if (!this.tray) {
            try {
                const { Tray, nativeImage } = this.electron;
                const file = this.platform === 'win32' ? 'icon.ico' : 'icon.png';
                const icon = nativeImage.createFromPath(path.join(__dirname, 'assets', file));
                if (icon.isEmpty()) return false;
                this.tray = new Tray(icon.resize({ width: 20, height: 20 }));
                this.tray.on('click', () => this.show());
                this.renderMenu();
            } catch (error) {
                this.remove();
                console.warn('[Tray] Could not create tray icon:', error);
                return false;
            }
        }
        this.win.hide();
        return true;
    }

    setPrevious(previous) {
        if (this.previous === previous) return;
        this.previous = previous;
        this.update(this.state);
    }

    update(state) {
        if (state.playbackGeneration !== this.state.playbackGeneration || state.trackToken !== this.state.trackToken) {
            this.previous = true;
        }
        this.state = state;
        if (!this.tray) return;
        try {
            this.renderMenu();
        } catch (error) {
            this.show();
            console.warn('[Tray] Could not update tray menu:', error);
        }
    }

    renderMenu() {
        const state = this.state;
        const label = [state.track, state.artist].filter(Boolean).join(' — ').slice(0,120) || 'Panedora';
        const available = !state.stationLoading && !state.streamBlocked;
        const enabled = !!state.trackToken && available;
        // An empty playlist leaves the station selected so Play can retry it.
        const canToggle = enabled || (available && !!state.stationId && !state.isPlaying);
        const canSkip = enabled && (!state.onDemand || !!state.catalogCanSkip);
        const previous = state.albumPlayback
            ? !!(state.catalogCanPrevious && (!state.catalogCanSeek || this.previous))
            : !!(!state.onDemand && state.stationCanPrevious && this.previous);
        const canGoBack = enabled && (previous || (state.canRestart !== false && (!state.onDemand || state.catalogCanSeek)));
        const key = JSON.stringify([label,state.isPlaying,state.trackToken,state.playbackGeneration,state.trackIndex,
            state.stationId,canToggle,canSkip,previous,canGoBack]);
        if (key === this.key) return;
        // An open native menu can outlive its song. Changing the back button
        // at ten seconds alone should leave Pause and Next usable.
        const sameEntry = () => this.tray && !this.state.stationLoading && !this.state.streamBlocked &&
            this.state.isPlaying === state.isPlaying &&
            this.state.playbackGeneration === state.playbackGeneration && this.state.stationId === state.stationId &&
            this.state.trackToken === state.trackToken && this.state.trackIndex === state.trackIndex;
        const menu = this.electron.Menu.buildFromTemplate([
            { label:label.replace(/&/g, '&&'), enabled:false },
            { type:'separator' },
            { label:state.isPlaying ? 'Pause' : 'Play', enabled:canToggle, click:() => {
                if (canToggle && sameEntry()) this.execute('toggle');
            } },
            { label:previous ? 'Previous track' : 'Replay current song', enabled:canGoBack, click:() => {
                // A native menu may remain open across a track change or the ten-second boundary.
                if (this.key === key && canGoBack) this.execute('prev');
            } },
            { label:'Next', enabled:canSkip, click:() => {
                if (canSkip && sameEntry() && (!this.state.onDemand || this.state.catalogCanSkip)) this.execute('next');
            } },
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
