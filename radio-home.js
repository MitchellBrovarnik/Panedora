// New Home (Beta) shares Classic's collection and player. Keep the stored
// 'radio' value so existing users keep their layout preference.
// Keep render state on the mounted view so stale mix reads cannot affect a new login.
window.RadioHome = (() => {
    const layoutKey = 'panedora-home-layout';
    const recentKey = 'panedora-home-play-again';
    // The upgrade preview follows navigation within this session. Only Settings
    // changes the preference that survives a reload.
    let previewing = false;
    const savedLayout = () => localStorage.getItem(layoutKey) === 'radio' ? 'radio' : 'classic';
    const enabled = () => previewing || savedLayout() === 'radio';
    const showRecent = () => localStorage.getItem(recentKey) !== 'off';
    const idOf = station => String(station.stationId ?? station.id);
    const paths = {
        signal: 'M3 10v4m4-8v12m5-15v18m5-14v10m4-7v4',
        pin: 'm15 3 6 6-3 1-4 5v4l-9-9h4l5-4zM9.5 14.5 3 21',
        shuffle: 'M3 6h2c5 0 9 12 14 12h2m-3-3 3 3-3 3M3 18h2c2 0 3-1 5-4m4-5c2-2 3-3 5-3h2m-3-3 3 3-3 3',
        edit: 'M4 16 17 3l4 4L8 20l-5 1zM14 6l4 4',
        open: 'M4 10V4h6m4 0h6v6m0 4v6h-6m-4 0H4v-6',
        arrow: 'M4 12h16m-6-6 6 6-6 6',
        close: 'm6 6 12 12M18 6 6 18',
        play: 'M6 4v16l13-8z',
        plus: 'M12 5v14M5 12h14'
    };
    const icon = key => `<svg class="radio-icon" viewBox="0 0 24 24" aria-hidden="true"
        fill="${key === 'play' ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="1.8"
        stroke-linecap="round" stroke-linejoin="round"><path d="${paths[key]}"/></svg>`;
    let pinKey;
    let pins = [];
    let premium = false;

    function login(status) {
        previewing = false;
        pinKey = status.isLoggedIn && status.historyKey ? 'panedora-pins-' + status.historyKey : null;
        premium = status.isLoggedIn && !!status.premium;
        pins = [];
        if (pinKey) {
            try {
                const saved = JSON.parse(localStorage.getItem(pinKey));
                if (Array.isArray(saved)) pins = saved.filter(id => typeof id === 'string');
            } catch { /* Invalid local pins should never block login. */ }
        }
    }

    function startPreview() {
        previewing = true;
        renderPage('home');
        document.getElementById('exit-home-preview')?.focus({ preventScroll: true });
    }

    function settings() {
        return `<div class="home-layout-settings">
            <div class="setting-row" data-setting="home layout classic new beta redesign pins shuffle">
                <div><label class="setting-label" for="home-layout">Home layout</label>
                <p class="setting-help">Try the new Home with a featured station, pins and Shuffle. Switch back to Classic anytime.</p></div>
                ${themedPicker('home-layout', 'Home layout', [['classic', 'Classic'], ['radio', 'New Home (Beta)']], 'after-playback-picker')}
            </div>
            <div class="setting-row" data-setting="new home beta recent songs history" id="home-history-row" hidden>
                <div><label class="setting-label" for="home-history">Show Play again on Home</label>
                <p class="setting-help">Hide recent songs to give station shortcuts more room.</p></div>
                <input id="home-history" class="setting-toggle" type="checkbox" role="switch" ${showRecent() ? 'checked' : ''}>
            </div></div>`;
    }

    function bindSettings(onChange) {
        const picker = document.getElementById('home-layout-picker');
        const row = document.getElementById('home-history-row');
        const help = picker.parentElement.querySelector('.setting-help');
        const defaultHelp = help.textContent;
        const finishPreview = () => {
            previewing = false;
            help.textContent = defaultHelp;
        };
        if (previewing) {
            help.textContent = 'You’re previewing New Home. Choose New Home (Beta) to keep it or Classic to end the preview.';
            // The picker normally ignores reselecting the saved option.
            picker.querySelector('[value="classic"]').addEventListener('click', finishPreview, { once: true });
        }
        const layout = savedLayout();
        row.hidden = layout !== 'radio' || !premium;
        const setLayout = bindThemedPicker(picker, layout, value => {
            finishPreview();
            localStorage.setItem(layoutKey, value);
            row.hidden = value !== 'radio' || !premium;
            onChange?.();
        }, positionSettingsMenus);
        const recent = row.querySelector('input');
        recent.onchange = () => localStorage.setItem(recentKey, recent.checked ? 'on' : 'off');
        return () => {
            finishPreview();
            localStorage.removeItem(layoutKey);
            localStorage.removeItem(recentKey);
            setLayout('classic');
            row.hidden = true;
            recent.checked = true;
        };
    }

    function pinButton(station) {
        if (!pinKey || !station) return null;
        const id = idOf(station);
        const button = document.createElement('button');
        button.className = 'radio-pin';
        button.innerHTML = icon('pin');
        function update() {
            const pinned = pins.includes(id);
            button.setAttribute('aria-pressed', String(pinned));
            button.title = (pinned ? 'Unpin ' : 'Pin ') + station.name;
            button.setAttribute('aria-label', button.title);
        }
        button.onclick = event => {
            event.stopPropagation();
            pins = pins.includes(id) ? pins.filter(item => item !== id) : [id, ...pins];
            localStorage.setItem(pinKey, JSON.stringify(pins));
            update();
            sync();
        };
        update();
        return button;
    }

    function addPin(card, station) {
        const button = pinButton(station);
        if (button) card.append(button);
    }

    function image(url, lazy = false) {
        const img = document.createElement('img');
        if (lazy) img.loading = 'lazy';
        img.alt = '';
        img.src = url || PLAYER_ART_PLACEHOLDER;
        img.onerror = () => {
            img.onerror = null;
            img.src = PLAYER_ART_PLACEHOLDER;
        };
        return img;
    }

    function mixDetails(settings, stations) {
        const local = settings.mode !== 'pandora';
        const ids = local ? settings.ids : stations.find(isShuffleCollectionStation)?.shuffleStationIds;
        const eligible = stations.filter(s => s.canShuffleStation !== false && !isShuffleCollectionStation(s));
        const members = settings.mode === 'all' ? eligible : eligible.filter(s => ids?.includes(idOf(s)));
        const name = local ? selectedMixName(settings) || 'Custom mix' : 'Pandora Shuffle';
        return { name, members, local };
    }

    function mount() {
        DOM.pageContent.innerHTML = `<div id="radio-home">
            <div class="radio-left">
                <section class="radio-feature"></section>
                <section class="radio-shuffle">
                    <div class="radio-line"><h2>${icon('shuffle')} <span>Shuffle Stations</span></h2>
                        <button class="radio-edit">${icon('edit')} Edit mix</button></div>
                    <div class="radio-line radio-source"></div>
                </section>
            </div>
            <div class="radio-browse">
                <section class="radio-shortcuts">
                    <div class="radio-line"><h2>Jump back in</h2>
                        <button class="radio-link radio-all">All stations ${icon('arrow')}</button>
                        ${previewing ? `<button id="exit-home-preview" type="button" title="Return to Classic Home (Esc)">${icon('close')} Exit preview</button>` : ''}
                    </div>
                    <div class="radio-grid"></div>
                </section>
                <section class="radio-recent" hidden>
                    <div class="radio-line"><h2>Play again</h2>
                        <button class="radio-link radio-more">Recently played ${icon('arrow')}</button></div>
                    <div class="radio-songs"></div>
                </section>
            </div>
        </div>`;
        const home = document.getElementById('radio-home');
        const exit = home.querySelector('#exit-home-preview');
        if (exit) exit.onclick = () => {
            previewing = false;
            renderPage('home');
            document.querySelector('.nav-item[data-page="home"]').focus({ preventScroll: true });
            resumeWhatsNew();
        };
        home.querySelector('.radio-all').onclick = () => {
            AppState.libraryFilter = '';
            renderPage('library');
        };
        home.querySelector('.radio-more').onclick = () => renderPage('nowplaying');
        home.querySelector('.radio-edit').onclick = () => editLocalMix();
        sync();
        void refreshMix();
    }

    async function refreshMix() {
        const home = document.getElementById('radio-home');
        if (!home || !window.api.content.getMix) return;
        const request = home.mixRequest = window.api.content.getMix();
        const settings = await request.catch(() => null);
        if (!home.isConnected || home.mixRequest !== request) return;
        if (!settings) {
            home.mix = home.mixKey = null;
            const source = home.querySelector('.radio-source');
            source.innerHTML = '<span>Could not load your mix.</span><button class="radio-link">Retry</button>';
            source.querySelector('button').onclick = refreshMix;
            return;
        }
        home.mix = { ...settings, activePreset: selectedMixName(settings) };
        sync();
    }

    function drawMix(home, state, stations) {
        const settings = home.mix;
        const source = home.querySelector('.radio-source');
        const mix = mixDetails(settings, stations);
        const { local, members } = mix;
        const count = members.length;
        const presets = settings.presets || [];
        const key = local ? settings.activePreset ? 'preset:' + settings.activePreset : 'custom' : 'pandora';
        const options = [['pandora', 'Pandora Shuffle']];
        if (key === 'custom') options.push(['custom', 'Custom mix']);
        for (const item of presets) options.push(['preset:' + item.name, item.name]);
        options.push(['edit', 'Edit mixes…']);
        source.innerHTML = `<div class="radio-stack"></div>
            <div class="radio-choose">
                ${themedPicker('radio-mix', 'Shuffle mix', options, 'radio-mix-picker')}
                <small></small>
            </div>
            <button class="radio-play-mix">${icon('play')}</button>`;
        const stack = source.querySelector('.radio-stack');
        for (const station of members.slice(0, 3)) stack.append(image(station.image));
        if (!stack.childElementCount) stack.innerHTML = icon('shuffle');
        source.querySelector('small').textContent = count
            ? count + (count === 1 ? ' station' : ' stations') + (local ? ' · Local' : '')
            : local ? 'Local mix' : 'Pandora account mix';

        const play = source.querySelector('.radio-play-mix');
        const same = state.isShuffle && (local ? state.shuffleMix &&
            (state.shuffleMix.name === undefined || state.shuffleMix.name === settings.activePreset) &&
            state.shuffleMix.all === (settings.mode === 'all') &&
            JSON.stringify(state.shuffleMix.ids) === JSON.stringify(settings.ids) : !state.shuffleMix);
        play.title = same ? 'New local mix' : 'Play ' + mix.name;
        play.setAttribute('aria-label', play.title);
        if (same) play.innerHTML = icon('plus');
        play.onclick = async () => {
            if (same) return editLocalMix(true);
            play.disabled = true;
            try {
                const result = await window.api.content.playShuffle();
                if (result?.error) showErrorToast(result.error);
            } catch { showErrorToast('Could not start Shuffle.'); }
            finally { play.disabled = false; }
        };
        const picker = source.querySelector('.radio-mix-picker');
        const trigger = picker.querySelector('.station-mode-select');
        trigger.disabled = play.disabled = !stations.length || !!home.savingMix;
        const reset = bindThemedPicker(picker, key, async choice => {
            if (choice === 'edit') {
                reset(key);
                return editLocalMix();
            }
            const preset = presets.find(item => 'preset:' + item.name === choice);
            home.savingMix = true;
            trigger.disabled = play.disabled = home.querySelector('.radio-edit').disabled = true;
            const saved = await window.api.content.saveMix({
                mode: preset ? 'custom' : 'pandora', ids: preset?.ids || settings.ids,
                presets, activePreset: preset?.name || null
            }).catch(() => false);
            if (!home.isConnected) return;
            if (!saved) {
                reset(key);
                showErrorToast('Could not switch mixes. Check the stations in Edit mix.');
            } else await refreshMix();
            home.savingMix = false;
            for (const button of home.querySelectorAll('.radio-edit, .radio-play-mix, .radio-mix-picker .station-mode-select')) {
                button.disabled = !AppState.stations.length;
            }
        }, () => positionPickerMenu(picker.querySelector('[role=listbox]'), trigger,
            document.getElementById('main-scroll').getBoundingClientRect()));
    }

    function drawFeature(home, state, station, covers, title, mixName) {
        const feature = home.querySelector('.radio-feature');
        const active = !!(state.stationId || state.onDemand);
        const hint = active ? 'Open Now Playing' : station ? 'Play station' : 'Find a station';
        const action = active ? () => renderPage('nowplaying') : station ? () => playStation(station) : () => renderPage('search');
        feature.innerHTML = `<div class="radio-wash"></div>
            <div class="radio-line"><span class="radio-live">${icon(state.isShuffle ? 'shuffle' : 'signal')}<span></span></span>
                ${mixName ? `<span class="radio-badge">${escapeHtml(mixName)}</span>` : ''}</div>
            <div class="radio-art">
                <button class="radio-sleeve" title="${hint}" aria-label="${hint}">
                    <span class="vinyl"></span><span class="radio-cover"></span>
                    <span class="radio-hint">${icon(active ? 'open' : 'play')}</span>
                </button>
            </div>
            <h1 title="${escapeAttribute(title)}">${escapeHtml(title)}</h1>
            <div class="radio-actions">
                <button class="radio-action">${icon(active ? 'open' : 'play')} ${active ? 'Open player' : hint}</button>
                <section class="station-tuning" id="np-station-tuning" aria-labelledby="np-tuning-title" hidden></section>
            </div>`;
        if (station) addPin(feature.querySelector('.radio-line'), station);
        feature.querySelector('.radio-sleeve').onclick = feature.querySelector('.radio-action').onclick = action;
        const cover = feature.querySelector('.radio-cover');
        if (!covers.length && state.isShuffle) cover.innerHTML = icon('shuffle');
        else {
            const art = covers.length >= 4 ? covers.slice(0, 4) : [covers[0] || 'assets/icon.png'];
            for (const url of art) cover.append(image(url));
            feature.querySelector('.radio-wash').append(image(art[0]));
        }
    }

    function drawTiles(grid, stations) {
        const focused = document.activeElement;
        const restore = grid.contains(focused) ? focused.closest('.radio-tile')?.dataset.id : null;
        grid.replaceChildren();
        for (const station of stations) {
            const tile = document.createElement('div');
            tile.className = 'radio-tile';
            tile.dataset.id = idOf(station);
            tile.innerHTML = `<button class="radio-start" title="${escapeAttribute(station.name)}">
                <span class="radio-thumb"><span class="radio-hint">${icon('play')}</span></span>
                <span class="radio-title">${escapeHtml(station.name)}</span></button>`;
            tile.querySelector('.radio-thumb').prepend(image(station.image));
            tile.querySelector('.radio-start').onclick = () => playStation(station);
            addPin(tile, station);
            grid.append(tile);
            if (idOf(station) === restore) tile.querySelector('.radio-pin')?.focus({ preventScroll: true });
        }
        if (!stations.length) {
            grid.innerHTML = '<button class="radio-action">Find more stations</button>';
            grid.firstChild.onclick = () => renderPage('search');
        }
    }

    function drawSongs(home, songs) {
        const section = home.querySelector('.radio-recent');
        section.hidden = !songs.length;
        const list = section.querySelector('.radio-songs');
        list.replaceChildren();
        for (const track of songs) {
            const row = document.createElement('div');
            row.className = 'radio-song';
            row.innerHTML = `<button class="radio-replay">
                <span><strong>${escapeHtml(track.songTitle)}</strong><small>${escapeHtml(track.artistName)}</small></span>
                <small>${track.duration ? formatTime(track.duration) : ''}</small>
            </button>`;
            const replay = row.querySelector('button');
            replay.prepend(image(track.coverArt));
            replay.title = 'Play ' + track.songTitle;
            replay.onclick = async () => {
                const result = await window.api.content.playItem({ type: 'catalog-track', id: track.catalogId });
                if (result?.error) showErrorToast(result.error);
            };
            window.SongQueue?.addButton(row, track);
            list.append(row);
        }
    }

    // Player updates are frequent. Pause, thumbs and mode changes must leave the
    // cover, currently focused controls and open menus in place.
    function sync() {
        const home = document.getElementById('radio-home');
        if (!home) return;
        const state = AppState.playerState;
        const stations = stationsByRecency();
        const regular = stations.filter(s => !isShuffleCollectionStation(s));
        const current = state.isShuffle || state.onDemand ? null : state.stationId
            ? regular.find(s => idOf(s) === String(state.stationId)) : regular[0];
        const playingMix = state.isShuffle && mixDetails(state.shuffleMix ? {
            mode: state.shuffleMix.all ? 'all' : 'custom', ids: state.shuffleMix.ids,
            activePreset: state.shuffleMix.name, presets: home.mix?.presets
        } : { mode: 'pandora' }, stations);
        const title = state.isShuffle ? 'Shuffle Stations' : state.onDemand ? state.track || 'On demand'
            : current?.name || state.stationName || 'Find your station';
        const covers = playingMix ? playingMix.members.slice(0, 4).map(s => s.image)
            : [state.onDemand ? state.coverArt : current?.image];
        const featureKey = JSON.stringify([!!state.onDemand, state.stationId && !state.isShuffle, current && idOf(current),
            title, covers, playingMix?.name]);
        if (home.featureKey !== featureKey) {
            home.featureKey = featureKey;
            drawFeature(home, state, current, covers, title, playingMix?.name);
        }
        const live = home.querySelector('.radio-live span');
        const status = state.stationLoading ? 'Loading' : state.isPlaying ? 'On air'
            : state.stationId || state.onDemand ? 'Paused' : current ? 'Last station' : 'Radio';
        if (live.textContent !== status) live.textContent = status;
        renderStationModes();
        if (state.stationId && !state.isShuffle && (!state.stationModes || state.stationModes.status === 'idle')) {
            void requestStationModes();
        }

        const picks = regular.filter(s => s !== current);
        const ranks = new Map(pins.map((id, index) => [id, index]));
        const rank = s => ranks.get(idOf(s)) ?? pins.length;
        const visible = picks.sort((a, b) => rank(a) - rank(b)).slice(0, 8);
        const gridKey = JSON.stringify(visible.map(s => [idOf(s), s.image, s.name, pins.includes(idOf(s))]));
        if (home.gridKey !== gridKey) {
            home.gridKey = gridKey;
            drawTiles(home.querySelector('.radio-grid'), visible);
        }
        const songs = premium && showRecent() ? getPastSongs(state.history).filter(t => t.catalogId).slice(0, 4) : [];
        const songKey = JSON.stringify(songs.map(t => t.trackToken));
        if (home.songKey !== songKey) {
            home.songKey = songKey;
            drawSongs(home, songs);
        }
        home.querySelector('.radio-edit').disabled = !stations.length || !!home.savingMix;
        const mixKey = JSON.stringify([home.mix, state.isShuffle, state.shuffleMix, AppState.stations.length,
            stations.find(isShuffleCollectionStation)?.shuffleStationIds]);
        if (home.mix && (home.mixKey !== mixKey || home.collection !== AppState.stations)) {
            home.mixKey = mixKey;
            home.collection = AppState.stations;
            drawMix(home, state, stations);
        }
    }

    return { login, enabled, startPreview, settings, bindSettings, mount, refreshMix, sync, addPin, image };
})();

// The main process owns the Premium queue. All entry points reflect the same list.
window.SongQueue = (() => {
    let items = [];
    let trigger;
    let dialog;
    let enabled = false;
    let session = 0;
    let initialRead;

    async function change(action, item) {
        const account = session;
        const origin = dialog;
        const ok = await window.api.content.queue(action, item).catch(() => false);
        if (account !== session) return;
        if (!ok && enabled) showErrorToast('Could not update the queue. Please try again.');
        if (ok && action === 'play') origin?.close();
    }

    function mark(button) {
        const queued = items.some(item => item.id === button.dataset.queueId);
        button.setAttribute('aria-pressed', String(queued));
        button.title = queued ? 'Remove from queue' : 'Add to queue';
        button.setAttribute('aria-label', button.title + ' · ' + button.dataset.song);
        button.textContent = queued ? '✓' : '+';
    }

    function addButton(row, track) {
        if (!enabled) return;
        const id = track.catalogId || track.id;
        const existing = row.querySelector('.queue-add');
        if (existing?.dataset.queueId === id) return;
        existing?.remove();
        if (!/^TR:\d+$/.test(id)) return;
        const item = { id, title: track.songTitle || track.title, artist: track.artistName || track.artist };
        const button = document.createElement('button');
        button.className = 'queue-add';
        button.dataset.queueId = id;
        button.dataset.song = item.title;
        button.onclick = event => {
            event.stopPropagation();
            void change(button.getAttribute('aria-pressed') === 'true' ? 'remove' : 'add', item);
        };
        mark(button);
        row.append(button);
    }

    function draw() {
        if (!dialog?.open) return;
        const list = dialog.querySelector('ol');
        const active = document.activeElement;
        const focusId = active.closest('li')?.dataset.id;
        list.replaceChildren();
        items.forEach((item, index) => {
            const row = document.createElement('li');
            row.dataset.id = item.id;
            row.innerHTML = `<button class="queue-track" data-action="play">
                <strong>${escapeHtml(item.title)}</strong><small>${escapeHtml(item.artist)}</small></button>
                <button data-action="up" aria-label="Move up" ${index ? '' : 'disabled'}>↑</button>
                <button data-action="down" aria-label="Move down" ${index === items.length - 1 ? 'disabled' : ''}>↓</button>
                <button data-action="remove" aria-label="Remove from queue">×</button>`;
            list.append(row);
            for (const button of row.querySelectorAll('button')) {
                const action = button.dataset.action;
                button.title = (button.getAttribute('aria-label') || 'Play now') + ' · ' + item.title;
                button.onclick = () => change(action, item);
                if (focusId === item.id && active.dataset.action === action) button.focus();
            }
        });
        dialog.querySelector('p').hidden = !!items.length;
        dialog.querySelector('.queue-clear').disabled = !items.length;
    }

    function open() {
        dialog = document.createElement('dialog');
        dialog.id = 'song-queue';
        dialog.setAttribute('aria-label', 'Song queue');
        dialog.innerHTML = `<div class="radio-line"><h2>Up next</h2>
            <button aria-label="Close queue">×</button></div>
            <p>Use + beside a song in Search to add it here.</p>
            <ol></ol><button class="queue-clear">Clear queue</button>`;
        dialog.querySelector('button').onclick = () => dialog.close();
        dialog.querySelector('.queue-clear').onclick = () => change('clear');
        dialog.onclose = event => event.target.remove();
        document.body.append(dialog);
        dialog.showModal();
        draw();
    }

    function sync(queue) {
        if (!enabled || !Array.isArray(queue)) return;
        // A live player event supersedes the snapshot requested at login, even when empty.
        initialRead = null;
        if (JSON.stringify(queue) === JSON.stringify(items)) return;
        items = queue;
        trigger.querySelector('span').textContent = items.length || '';
        trigger.setAttribute('aria-label', 'Song queue, ' + items.length + ' songs');
        document.querySelectorAll('.queue-add').forEach(mark);
        draw();
    }

    async function login(status) {
        session++;
        initialRead = null;
        enabled = !!(status.isLoggedIn && status.premium && window.api.content.queue);
        items = [];
        trigger?.remove();
        dialog?.close();
        if (!enabled) return;
        trigger = document.createElement('button');
        trigger.id = 'queue-button';
        trigger.className = 'volume-btn control-btn';
        trigger.setAttribute('aria-label', 'Song queue');
        trigger.title = 'Song queue';
        trigger.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
            stroke-linecap="round" aria-hidden="true"><path d="M3 6h1m4 0h13M3 12h1m4 0h13M3 18h1m4 0h8"/></svg><span></span>`;
        trigger.onclick = open;
        document.getElementById('lyrics-btn').before(trigger);
        const request = initialRead = window.api.content.queue('get');
        const state = await request.catch(() => null);
        if (initialRead === request) sync(state?.queue);
    }

    return { login, addButton, sync };
})();
