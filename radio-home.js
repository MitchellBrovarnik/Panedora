// New Home (Beta) shares Classic's collection and player. Keep the stored
// 'radio' value so existing users keep their layout preference.
// Keep render state on the mounted view so stale mix reads cannot affect a new login.
window.RadioHome = (() => {
    const layoutKey = 'panedora-home-layout';
    const recentKey = 'panedora-home-play-again';
    // A saved preference always takes priority over the installation default.
    let defaultLayout = 'classic';
    let previewing = false;
    const savedLayout = () => {
        const layout = readAppearanceSetting(layoutKey);
        return layout === 'classic' || layout === 'radio' ? layout : defaultLayout;
    };
    const enabled = () => previewing || savedLayout() === 'radio';
    const showRecent = () => readAppearanceSetting(recentKey) !== 'off';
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
    let shortcutsKey;
    let pins = [];
    let premium = false;

    function login(status) {
        defaultLayout = status.defaultHomeLayout === 'radio' ? 'radio' : 'classic';
        previewing = false;
        pinKey = status.isLoggedIn && status.historyKey ? 'panedora-pins-' + status.historyKey : null;
        shortcutsKey = pinKey && 'panedora-mix-shortcuts-' + status.historyKey;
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
            saveAppearanceSetting(layoutKey, value);
            if (previewing && value === 'radio') acknowledgeWhatsNew();
            finishPreview();
            row.hidden = value !== 'radio' || !premium;
            onChange?.();
        }, positionSettingsMenus);
        const recent = row.querySelector('input');
        recent.onchange = () => saveAppearanceSetting(recentKey, recent.checked ? 'on' : 'off');
        return () => {
            finishPreview();
            saveAppearanceSetting(layoutKey, null);
            saveAppearanceSetting(recentKey, null);
            setLayout(defaultLayout);
            row.hidden = defaultLayout !== 'radio' || !premium;
            recent.checked = true;
        };
    }

    // Keep unpinned stations in the caller's order (recent on Home, A–Z in Library).
    function pinnedFirst(stations) {
        if (!pins.length) return stations;
        const ranks = new Map(pins.map((id, index) => [id, index]));
        const rank = station => ranks.get(idOf(station)) ?? pins.length;
        return [...stations].sort((a, b) => rank(a) - rank(b));
    }

    function pinButton(station, onChange = sync) {
        if (!pinKey || !station) return null;
        const id = idOf(station);
        const button = document.createElement('button');
        button.className = 'radio-pin';
        button.innerHTML = icon('pin');
        function update() {
            const pinned = pins.includes(id);
            button.setAttribute('aria-pressed', String(pinned));
            button.title = pinned ? `Unpin ${station.name} from Jump back in` : `Pin ${station.name} to Jump back in`;
            button.setAttribute('aria-label', button.title);
        }
        button.onclick = event => {
            event.stopPropagation();
            const next = pins.includes(id) ? pins.filter(item => item !== id) : [id, ...pins];
            try {
                localStorage.setItem(pinKey, JSON.stringify(next));
            } catch {
                showErrorToast('Could not save your station pins. Try again.');
                return;
            }
            pins = next;
            update();
            onChange(event);
        };
        update();
        return button;
    }

    function addPin(card, station, onChange) {
        const button = pinButton(station, onChange);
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
        const eligible = stations.filter(s => s.canShuffleStation !== false && !isShuffleCollectionStation(s));
        let members;
        if (local) {
            // Fall back to saved membership when there is no round to resume.
            // Jump back in uses a separate order based on recency.
            const byId = new Map(eligible.map(station => [idOf(station), station]));
            const ids = settings.mode === 'all' ? [...byId.keys()].sort() : new Set((settings.ids ?? []).map(String));
            members = Array.from(ids, id => byId.get(id)).filter(Boolean);
        } else {
            const ids = stations.find(isShuffleCollectionStation)?.shuffleStationIds;
            members = eligible.filter(s => ids?.includes(idOf(s)));
        }
        const name = shuffleLabel(local, selectedMixName(settings));
        return { name, members, local };
    }

    function mixCovers({ members, local }, order, limit) {
        // Pandora reports membership, not the order of the stations coming up.
        // Keep the count in the picker and use a dedicated sleeve on desktop.
        if (!local && window.api.platform !== 'demo') return null;
        const upcoming = order?.map(id => members.find(s => idOf(s) === String(id))).filter(Boolean);
        return (upcoming?.length ? upcoming : members).slice(0, limit).map(s => s.image);
    }

    function savedCoverOrder(home, mix) {
        if (mix?.mode !== 'custom' || !mix.activePreset) return;
        return home.mix.presets?.find(preset => preset.name === mix.activePreset)?.stationOrder;
    }

    // Change the artwork in place so an open picker, keyboard focus and the
    // vinyl's hover animation all survive a station change.
    function updateCovers(target, urls, rotating) {
        const key = JSON.stringify(urls);
        if (target.artKey === key) return;
        target.artKey = key;
        if (target.nextElementSibling?.classList.contains('radio-outgoing')) target.nextElementSibling.remove();
        target.classList.toggle('radio-pandora-shuffle', urls === null);
        const images = urls?.map(url => image(url)) ?? [];
        if (rotating && images.length && target.firstElementChild && target.animate &&
            !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
            const outgoing = document.createElement('span');
            outgoing.className = target.classList.contains('radio-cover') ? 'radio-collage' : 'radio-portraits';
            outgoing.classList.add('radio-outgoing');
            outgoing.append(...target.children);
            target.after(outgoing);
            // A stalled image must not leave the previous station on screen.
            const ready = Promise.allSettled(images.map(img => img.decode()));
            Promise.race([ready, new Promise(resolve => setTimeout(resolve, 600))]).then(() => {
                if (!outgoing.isConnected) return;
                const fade = outgoing.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 200, easing: 'ease-out' });
                fade.onfinish = () => outgoing.remove();
            });
        }
        if (images.length) target.replaceChildren(...images);
        else target.innerHTML = icon('shuffle');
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
                        ${previewing ? `<div class="home-preview-actions">
                            <button id="exit-home-preview" type="button" title="Return to Classic Home (Esc)">Exit preview</button>
                            <button id="use-new-home" type="button">Use New Home</button>
                        </div>` : ''}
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
        const keep = home.querySelector('#use-new-home');
        if (keep) keep.onclick = () => {
            saveAppearanceSetting(layoutKey, 'radio');
            previewing = false;
            keep.closest('.home-preview-actions').remove();
            home.querySelector('.radio-all').focus({ preventScroll: true });
            acknowledgeWhatsNew();
        };
        const exit = home.querySelector('#exit-home-preview');
        if (exit) exit.onclick = () => {
            previewing = false;
            renderPage('home');
            document.querySelector('.nav-item[data-page="home"]').focus({ preventScroll: true });
            resumeWhatsNew();
        };
        home.querySelector('.radio-all').onclick = () => {
            AppState.libraryFilter = '';
            renderPage('library', { page: 'library', top: 0 });
        };
        home.querySelector('.radio-more').onclick = () => renderPage('nowplaying');
        home.querySelector('.radio-edit').onclick = () => editLocalMix();
        sync();
    }

    async function refreshMix() {
        const home = document.getElementById('radio-home');
        if (!home || !window.api.content.getMix) return;
        if (!AppState.stations.length) {
            home.mixRequest = null;
            return;
        }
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

    const shortcutLimit = 4;
    function updateMixShortcuts(removed, from, to) {
        if (!shortcutsKey) return;
        try {
            const names = JSON.parse(localStorage.getItem(shortcutsKey));
            if (Array.isArray(names)) {
                const kept = names.filter(name => !removed.includes(name)).map(name => name === from ? to : name);
                if (kept.length) localStorage.setItem(shortcutsKey, JSON.stringify(kept));
                else localStorage.removeItem(shortcutsKey);
            }
        } catch { /* A shortcut preference must not interrupt a successful save. */ }
    }

    function mixShortcuts(presets) {
        // The editor appends a preset on both Save and Save and play.
        const latest = presets.slice().reverse();
        if (latest.length <= shortcutLimit) return latest;
        if (shortcutsKey) {
            try {
                const saved = JSON.parse(localStorage.getItem(shortcutsKey));
                if (Array.isArray(saved)) {
                    const chosen = latest.filter(item => saved.includes(item.name));
                    if (chosen.length) return chosen.slice(0, shortcutLimit);
                }
            } catch { /* Use the most recently saved mixes. */ }
        }
        return latest.slice(0, shortcutLimit);
    }

    function chooseMixShortcuts(home, presets, visible) {
        const dialog = document.createElement('dialog');
        dialog.id = 'mix-shortcuts';
        dialog.setAttribute('aria-labelledby', 'mix-shortcuts-title');
        dialog.innerHTML = `<h2 id="mix-shortcuts-title">Choose mixes</h2>
            <p>Show up to four saved mixes below Pandora Shuffle.</p>
            <div class="shortcut-mixes"></div>
            <p role="status"></p>
            <footer><button class="latest">Use latest four</button>
            <button class="cancel">Cancel</button><button class="save">Save</button></footer>`;
        const list = dialog.querySelector('.shortcut-mixes');
        const save = dialog.querySelector('.save');
        const boxes = presets.slice().reverse().map(item => {
            const label = document.createElement('label');
            const box = document.createElement('input');
            box.type = 'checkbox';
            box.value = item.name;
            box.checked = visible.includes(item);
            label.append(box, item.name);
            list.append(label);
            return box;
        });
        const chosen = () => boxes.filter(box => box.checked).map(box => box.value);
        function update() {
            const count = chosen().length;
            for (const box of boxes) box.disabled = !box.checked && count >= shortcutLimit;
            dialog.querySelector('[role=status]').textContent = count + ' of 4 selected';
            save.disabled = !count;
        }
        function apply(names) {
            if (!home.isConnected || !dialog.open) return;
            try {
                if (names) localStorage.setItem(shortcutsKey, JSON.stringify(names));
                else localStorage.removeItem(shortcutsKey);
            } catch {
                dialog.querySelector('[role=status]').textContent = 'Could not save your choices.';
                return;
            }
            dialog.close();
            home.mixKey = null;
            sync();
            document.getElementById('radio-mix')?.focus({ preventScroll: true });
        }
        list.onchange = update;
        update();
        save.onclick = () => apply(chosen());
        dialog.querySelector('.latest').onclick = () => apply(null);
        dialog.querySelector('.cancel').onclick = () => dialog.close();
        dialog.onclose = () => dialog.remove();
        document.body.append(dialog);
        dialog.showModal();
    }

    function isPlayingMix(settings, state) {
        if (!state.isShuffle) return false;
        if (settings.mode === 'pandora') return !state.shuffleMix;
        const mix = state.shuffleMix;
        const weights = settings.presets?.find(item => item.name === settings.activePreset)?.weights;
        return !!mix && !!weights === !!mix.weights &&
            (!weights || settings.ids.every(id => weights[id] === mix.weights[id])) &&
            (mix.name === undefined || mix.name === settings.activePreset) &&
            (mix.tuneMode ?? null) === (settings.tuneMode ?? null) &&
            ['avoidRecent', 'preferUnrated', 'preload'].every(key => !!mix.smart?.[key] === !!settings.smart?.[key]) &&
            mix.all === (settings.mode === 'all') && JSON.stringify(mix.ids) === JSON.stringify(settings.ids);
    }

    function drawMix(home, mix, same) {
        const settings = home.mix;
        const source = home.querySelector('.radio-source');
        const { local, members } = mix;
        const count = members.length;
        const presets = settings.presets || [];
        const key = local ? settings.activePreset ? 'preset:' + settings.activePreset : 'custom' : 'pandora';
        const options = [['pandora', 'Pandora Shuffle']];
        const visible = mixShortcuts(presets);
        for (const item of visible) options.push(['preset:' + item.name, item.name]);
        if (presets.length > shortcutLimit && shortcutsKey) options.push(['choose', 'Choose mixes…']);
        options.push(['edit', 'Edit mixes…']);
        source.innerHTML = `<div class="radio-stack-frame"><div class="radio-stack radio-portraits"></div></div>
            <div class="radio-choose">
                ${themedPicker('radio-mix', 'Shuffle mix', options, 'radio-mix-picker')}
                <small></small>
            </div>
            <button class="radio-play-mix">${icon('play')}</button>`;
        const tuneName = settings.tuneMode === 'Artist Only' && !premium ? 'My Station (Artist Only saved)' : settings.tuneMode;
        source.querySelector('small').textContent = count
            ? count + (count === 1 ? ' station' : ' stations') + (local ? ' · ' + (tuneName || 'Local') : '')
            : local ? 'Local mix' : 'Pandora account mix';

        const play = source.querySelector('.radio-play-mix');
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
        trigger.disabled = play.disabled = !AppState.stations.length || !!home.savingMix;
        const reset = bindThemedPicker(picker, key, async choice => {
            if (choice === 'edit' || choice === 'choose') {
                reset(key);
                if (choice === 'choose') return chooseMixShortcuts(home, presets, visible);
                return editLocalMix();
            }
            const preset = presets.find(item => 'preset:' + item.name === choice);
            home.savingMix = true;
            trigger.disabled = play.disabled = home.querySelector('.radio-edit').disabled = true;
            // Older presets can contain more IDs than the current collection.
            const available = new Set(AppState.stations.filter(s => !isShuffleCollectionStation(s) &&
                s.canShuffleStation !== false).map(idOf));
            const ids = (preset?.ids || settings.ids || []).filter(id => available.has(id));
            const saved = await window.api.content.saveMix({
                selectOnly: true, mode: preset ? 'custom' : 'pandora', ids,
                presets, activePreset: preset?.name || null, tuneMode: preset?.tuneMode,
                ...(preset?.smart ? { smart: preset.smart } : {})
            }).catch(() => false);
            if (!home.isConnected) return;
            if (!saved) {
                reset(key);
                showErrorToast('Could not switch mixes. Check the stations in Edit mix.');
            }
            await refreshMix();
            home.savingMix = false;
            for (const button of home.querySelectorAll('.radio-edit, .radio-play-mix, .radio-mix-picker .station-mode-select')) {
                button.disabled = !AppState.stations.length;
            }
        }, () => positionPickerMenu(picker.querySelector('[role=listbox]'), trigger,
            document.getElementById('main-scroll').getBoundingClientRect()), mix.name);
    }

    function drawFeature(home, state, { station, title, localMix, artist, origin }) {
        const feature = home.querySelector('.radio-feature');
        const active = !!(state.stationId || state.onDemand);
        const lastMix = !active && state.isShuffle;
        const hint = active ? 'Open Now Playing' : lastMix ? 'Play mix' : station ? 'Play station' : 'Find a station';
        const action = active ? () => renderPage('nowplaying') : station ? () => playStation(station) : () => renderPage('search');
        feature.innerHTML = `<div class="radio-line">
                <span class="radio-live">${icon(state.isShuffle ? 'shuffle' : 'signal')}<span></span></span>
                ${origin ? `<span class="radio-origin">${origin}</span>` : ''}
                ${localMix ? '<span class="radio-badge">Local Shuffle</span>' : ''}</div>
            <div class="radio-art">
                <button class="radio-sleeve" title="${hint}" aria-label="${hint}">
                    <span class="vinyl"></span><span class="radio-cover radio-collage"></span>
                    <span class="radio-hint">${icon(active ? 'open' : 'play')}</span>
                </button>
            </div>
            <div class="radio-heading">
                <h1 title="${escapeAttribute(title)}">${escapeHtml(title)}</h1>
                ${artist ? `<p class="radio-artist" title="${escapeAttribute(artist)}">${escapeHtml(artist)}</p>` : ''}
            </div>
            <div class="radio-actions">
                <button class="radio-action">${icon(active ? 'open' : 'play')} ${active ? 'Open player' : hint}</button>
                <section class="station-tuning" id="np-station-tuning" aria-labelledby="np-tuning-title" hidden></section>
            </div>`;
        if (station) addPin(feature.querySelector('.radio-line'), station);
        feature.querySelector('.radio-sleeve').onclick = feature.querySelector('.radio-action').onclick =
            lastMix ? () => playLastMix(feature) : action;
    }

    async function playLastMix(feature) {
        const controls = feature.querySelectorAll('.radio-action, .radio-sleeve');
        for (const control of controls) control.disabled = true;
        try {
            const result = await window.api.content.playLastShuffle();
            if (result?.error) showErrorToast(result.error);
        } catch { showErrorToast('Could not start Shuffle.'); }
        finally { for (const control of controls) control.disabled = false; }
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

    function syncFeature(home, state, stations, regular) {
        // A resting card is a shortcut. Keep player state, the lower picker and
        // the rest of Home independent until the listener presses Play.
        const last = !state.stationId && !state.onDemand && !state.isShuffle && !state.stationLoading &&
            stations.length && home.mix?.lastShuffle;
        const previous = last && mixDetails(last, stations);
        const resting = previous && (!previous.local || previous.members.length) ? previous : null;
        if (resting) state = { ...state, isShuffle: true };
        const current = state.isShuffle || state.onDemand ? null : state.stationId
            ? regular.find(s => idOf(s) === String(state.stationId)) : regular[0];
        const playingMix = resting || state.isShuffle && mixDetails(state.shuffleMix ? {
            mode: state.shuffleMix.all ? 'all' : 'custom', ids: state.shuffleMix.ids,
            activePreset: state.shuffleMix.name, presets: home.mix?.presets
        } : { mode: 'pandora' }, stations);
        const title = playingMix ? playingMix.name : state.onDemand ? state.track || 'On demand'
            : current?.name || state.stationName || 'Find your station';
        const artist = state.onDemand ? state.artist || '' : '';
        const origin = !state.onDemand || !state.track ? '' : state.onDemandSource === 'queue' ? 'From queue'
            : state.onDemandSource === 'album' ? 'Album' : state.onDemandSource === 'playlist' ? 'Playlist' : 'On demand';
        const order = resting ? savedCoverOrder(home, last) : state.shuffleMix?.stationOrder;
        const covers = playingMix ? mixCovers(playingMix, order,
            playingMix.local || playingMix.members.length >= 4 ? 4 : 1)
            : [(state.onDemand ? state.coverArt : current?.image) || 'assets/icon.png'];
        const featureKey = JSON.stringify([!!state.onDemand, state.stationId && !state.isShuffle, current && idOf(current),
            title, !!resting, playingMix?.local, artist, origin]);
        if (home.featureKey !== featureKey) {
            home.featureKey = featureKey;
            drawFeature(home, state, { station: current, title, localMix: playingMix?.local, artist, origin });
        }
        updateCovers(home.querySelector('.radio-cover'), covers, order);
        const live = home.querySelector('.radio-live span');
        const status = state.stationLoading ? 'Loading' : state.isPlaying ? (state.onDemand ? 'Playing' : 'On air')
            : state.stationId || state.onDemand ? 'Paused' : current ? 'Last station' : 'Radio';
        const label = resting ? 'Last mix' : status;
        if (live.textContent !== label) live.textContent = label;
        return current;
    }

    // Player updates are frequent. Pause, thumbs and mode changes must leave the
    // cover, currently focused controls and open menus in place.
    function sync() {
        const home = document.getElementById('radio-home');
        if (!home) return;
        const state = AppState.playerState;
        const stations = stationsForHome();
        // Login can mount Home before the station list arrives. Only then
        // can the player reconcile the saved order against eligible stations.
        if (stations.length && !home.mixRequest) void refreshMix();
        const regular = stations.filter(s => !isShuffleCollectionStation(s));
        const current = syncFeature(home, state, stations, regular);
        renderStationModes();
        if (state.stationId && !state.isShuffle && (!state.stationModes || state.stationModes.status === 'idle')) {
            void requestStationModes();
        }

        const picks = regular.filter(s => s !== current);
        const visible = pinnedFirst(picks).slice(0, 8);
        const gridKey = JSON.stringify(visible.map(s => [idOf(s), s.image, s.name, pins.includes(idOf(s))]));
        if (home.gridKey !== gridKey) {
            home.gridKey = gridKey;
            drawTiles(home.querySelector('.radio-grid'), visible);
        }
        const replaysEnabled = premium && showRecent();
        home.classList.toggle('radio-with-replays', replaysEnabled);
        const songs = replaysEnabled ? getPastSongs(state.history).filter(t => t.catalogId).slice(0, 4) : [];
        const songKey = JSON.stringify(songs.map(t => t.trackToken));
        if (home.songKey !== songKey) {
            home.songKey = songKey;
            drawSongs(home, songs);
        }
        home.querySelector('.radio-edit').disabled = !stations.length || !!home.savingMix;
        if (!home.mix) return;
        const same = isPlayingMix(home.mix, state);
        const { lastShuffle, returnMix, ...pickerSettings } = home.mix;
        const mixKey = JSON.stringify([pickerSettings, same, stations.length,
            stations.find(isShuffleCollectionStation)?.shuffleStationIds]);
        if (home.mixKey !== mixKey || home.collection !== AppState.stations) {
            home.collection = AppState.stations;
            const mix = mixDetails(home.mix, stations);
            if (home.mixKey !== mixKey || home.selectedMix?.members.length !== mix.members.length) {
                home.mixKey = mixKey;
                drawMix(home, mix, same);
            }
            home.selectedMix = mix;
        }
        const order = same ? state.shuffleMix?.stationOrder : savedCoverOrder(home, home.mix);
        updateCovers(home.querySelector('.radio-stack'), mixCovers(home.selectedMix, order, 3), order);
    }

    return { login, enabled, startPreview, settings, bindSettings, mount, refreshMix, updateMixShortcuts, sync, pinnedFirst, addPin, image,
        get defaultLayoutName() { return defaultLayout === 'radio' ? 'New Home (Beta)' : 'Classic Home'; }
    };
})();

// The main process owns the Premium queue. All entry points reflect the same list.
window.SongQueue = (() => {
    let items = [];
    let trigger;
    let dialog;
    let enabled = false;
    let session = 0;
    let initialRead;
    let cancelDrag;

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
        button.innerHTML = `<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor"
            stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="${queued ? 'M3 8l3.5 3.5L13 5' : 'M8 3v10M3 8h10'}"/></svg>`;
    }

    function createButton(track) {
        if (!enabled) return;
        const id = track.catalogId || track.id;
        if (!/^TR:\d+$/.test(id)) return;
        const item = { id, title: track.songTitle || track.title, artist: track.artistName || track.artist };
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'queue-add';
        button.dataset.queueId = id;
        button.dataset.song = item.title;
        button.onclick = event => {
            event.stopPropagation();
            void change(button.getAttribute('aria-pressed') === 'true' ? 'remove' : 'add', item);
        };
        mark(button);
        return button;
    }

    function addButton(row, track) {
        if (!enabled) return;
        const existing = row.querySelector('.queue-add');
        if (existing?.dataset.queueId === (track.catalogId || track.id)) return;
        existing?.remove();
        const button = createButton(track);
        if (button) row.append(button);
    }

    function refreshButtons(root = document) {
        if (enabled) root.querySelectorAll('.queue-add').forEach(mark);
    }

    function bindQueueRow(row, item, index) {
        const track = row.querySelector('.queue-track');
        const list = row.parentElement;
        let suppressClick = false;
        track.title = 'Click to play · Drag to reorder · Alt + ↑ / ↓';
        track.onclick = event => {
            if (!suppressClick || !event.detail) void change('play', item);
        };
        track.onkeydown = event => {
            if (!event.altKey || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
            event.preventDefault();
            const offset = event.key === 'ArrowUp' ? -1 : 1;
            if (!cancelDrag && items[index + offset]) void change(offset < 0 ? 'up' : 'down', item);
        };
        track.onpointerdown = event => {
            if (event.button !== 0 || !event.isPrimary || cancelDrag) return;
            suppressClick = false;
            if (items.length < 2) return;
            const id = event.pointerId;
            const start = event.clientY;
            const scroll = list.scrollTop;
            const rows = Array.from(list.children);
            const height = row.getBoundingClientRect().height;
            let y = start, target = index, frame;
            let dragging = false;
            track.setPointerCapture(id);

            // Move the surrounding rows locally and commit just one change on drop.
            function position() {
                const distance = y - start + list.scrollTop - scroll;
                const dy = Math.max(-index * height, Math.min(distance, (rows.length - 1 - index) * height));
                row.style.transform = 'translateY(' + dy + 'px)';
                const next = index + Math.round(dy / height);
                if (next === target) return;
                target = next;
                rows.forEach((other, i) => {
                    if (i === index) return;
                    const shift = i > index && i <= target ? -height : i < index && i >= target ? height : 0;
                    other.style.transform = shift ? 'translateY(' + shift + 'px)' : '';
                });
            }
            function autoScroll() {
                const bounds = list.getBoundingClientRect();
                const edge = y < bounds.top + 28 ? y - bounds.top - 28 : Math.max(0, y - bounds.bottom + 28);
                if (edge) {
                    list.scrollTop += Math.sign(edge) * Math.min(12, Math.ceil(Math.abs(edge) / 3));
                    position();
                }
                frame = requestAnimationFrame(autoScroll);
            }
            track.onpointermove = move => {
                if (move.pointerId !== id) return;
                y = move.clientY;
                if (!dragging) {
                    // Pointer capture can send a click even when released outside the row.
                    if (Math.abs(move.clientX - event.clientX) >= 5) suppressClick = true;
                    if (Math.abs(y - start) < 5) return;
                    dragging = suppressClick = true;
                    row.classList.add('dragging');
                    frame = requestAnimationFrame(autoScroll);
                }
                position();
            };
            function finishDrag() {
                cancelAnimationFrame(frame);
                track.onpointermove = track.onpointerup = track.onlostpointercapture = track.onpointercancel = null;
                if (track.hasPointerCapture(id)) track.releasePointerCapture(id);
                row.classList.remove('dragging');
                for (const other of rows) other.style.transform = '';
                cancelDrag = null;
            }
            cancelDrag = () => {
                suppressClick = true;
                finishDrag();
            };
            track.onlostpointercapture = track.onpointercancel = cancelDrag;
            track.onpointerup = up => {
                if (up.pointerId !== id) return;
                finishDrag();
                if (dragging && target !== index) void change('move', { id: item.id, index: target, targetId: items[target].id });
            };
        };
    }

    function draw() {
        cancelDrag?.();
        if (!dialog?.open) return;
        const list = dialog.querySelector('ol');
        const active = document.activeElement;
        const focusId = active.closest('li')?.dataset.id;
        list.replaceChildren();
        items.forEach((item, index) => {
            const row = document.createElement('li');
            row.dataset.id = item.id;
            row.innerHTML = `<button class="queue-track" data-action="play" aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown">
                <svg width="16" height="20" viewBox="0 0 16 20" stroke="currentColor" stroke-width="3" stroke-linecap="round" aria-hidden="true">
                    <path d="M5 4h0m6 0h0M5 10h0m6 0h0M5 16h0m6 0h0"/></svg>
                <span><strong>${escapeHtml(item.title)}</strong><small>${escapeHtml(item.artist)}</small></span></button>
                <button data-action="remove" aria-label="Remove from queue">×</button>`;
            list.append(row);
            bindQueueRow(row, item, index);
            const remove = row.querySelector('[data-action=remove]');
            remove.title = 'Remove from queue · ' + item.title;
            remove.onclick = () => change('remove', item);
            if (focusId === item.id) row.querySelector('[data-action="' + active.dataset.action + '"]')?.focus();
        });
        dialog.querySelector('p').hidden = !!items.length;
        dialog.querySelector('.queue-clear').disabled = !items.length;
    }

    function open() {
        dialog = document.createElement('dialog');
        dialog.id = 'song-queue';
        dialog.setAttribute('aria-label', 'Song queue');
        // Native dismissal requires both the press and release on the backdrop.
        dialog.setAttribute('closedby', 'any');
        dialog.innerHTML = `<div class="radio-line"><h2>Up next</h2>
            <button aria-label="Close queue">×</button></div>
            <p>Use + beside a song in Search to add it here.</p>
            <ol></ol><button class="queue-clear">Clear queue</button>`;
        dialog.querySelector('button').onclick = () => dialog.close();
        dialog.querySelector('.queue-clear').onclick = () => change('clear');
        dialog.oncancel = event => {
            if (cancelDrag) {
                event.preventDefault();
                cancelDrag();
            }
        };
        dialog.onclose = event => {
            if (event.target === dialog) cancelDrag?.();
            event.target.remove();
        };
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
        refreshButtons();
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

    return { login, addButton, createButton, refreshButtons, sync };
})();
