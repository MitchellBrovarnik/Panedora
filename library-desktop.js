// Adapt the Library to the existing player, mix editor and settings screen.
// The static website demo never loads this script or connects to Pandora.
window.DesktopLibrary = (() => {
    let session, view, root, settingsRequest = 0;
    let library = {}, status = {}, tab = 'stations', mixes = [];
    let selectingMix = null;

    function login(login) {
        session = login.isLoggedIn ? login.historySession : undefined;
        settingsRequest++;
        selectingMix = null;
        view?.destroy?.();
        view = root = null;
        mixes = [];
        library = {};
        status = { loading: true };
        tab = 'stations';
        AppState.libraryFilter = '';
    }

    function receive(update) {
        if (session == null || update.session !== session) return;
        if (update.library) library = update.library;
        status = update.status;
        refreshSettings();
        refresh();
    }

    function refreshSettings() {
        const button = document.getElementById('library-sync');
        if (!button) return;
        button.disabled = !!status.loading || !!status.unavailable || session == null;
        button.textContent = status.running ? 'Cancel sync' : 'Sync from Pandora';
        const count = status.totalStations && status.station ? ' · Station ' + status.station + ' of ' + status.totalStations : '';
        const detail = document.getElementById('library-sync-status');
        const last = library.lastSync ? 'Last complete sync ' + new Date(library.lastSync).toLocaleString() : '';
        if (status.loading) detail.textContent = 'Loading saved library…';
        else if (status.running) detail.textContent = status.stage + count +
            (status.retryInSeconds ? ' · Retrying in ' + status.retryInSeconds + 's' : '');
        else detail.textContent = [status.error, last].filter(Boolean).join(' ') ||
            (library.attempted ? 'Your first sync didn’t finish. Sync again to complete your library.' : '');
    }

    function bindSettings() {
        const button = document.getElementById('library-sync');
        if (!button) return;
        refreshSettings();
        button.onclick = async () => {
            const current = session;
            button.disabled = true;
            const action = status.running ? 'cancel' : 'sync';
            const ok = await window.api.library[action](current).catch(() => false);
            if (current !== session) return;
            if (!ok && action === 'sync' && !status.running) showErrorToast('Could not start sync. Try signing in again.');
            refreshSettings();
        };
    }

    function refresh() {
        if (!root?.isConnected || AppState.currentPage !== 'library') return;
        view.update({ tab, query: AppState.libraryFilter || '', premium: AppState.premium,
            stations: AppState.stations, mixes, library, status });
    }

    async function refreshMixes(editedMix) {
        if (tab !== 'mixes' || !root?.isConnected) return;
        // Save can move a preset to the end of the list or rename it. Keep
        // the edited mix selected even if playback requests a newer snapshot.
        if (editedMix) view.selectMix(editedMix);
        const request = ++settingsRequest;
        const settings = await window.api.content.getMix().catch(() => null);
        if (request !== settingsRequest || tab !== 'mixes' || !root?.isConnected) return;
        if (!settings) return showErrorToast('Could not load your mixes.');
        mixes = settings.presets || [];
        refresh();
    }

    function selectTab(next) {
        if (tab === next) return;
        tab = next;
        AppState.libraryFilter = '';
        renderLibraryPage();
        if (tab === 'mixes') void refreshMixes();
    }

    async function playMix(name) {
        // A slow playlist must not swallow a different selection. Ignore
        // double clicks and late replies from a previous selection or login.
        if (selectingMix?.name === name) return;
        const request = selectingMix = { name };
        try {
            // Select by name in main, which owns the latest saved round and weights.
            const saved = await window.api.content.saveMix({ selectOnly: true,
                mode: name == null ? 'pandora' : 'custom', activePreset: name });
            if (request !== selectingMix) return;
            if (!saved) return showErrorToast('Could not start this mix. Check its stations in Edit mix.');
            const result = await returnAfterSelection(window.api.content.playShuffle().then(result =>
                request === selectingMix ? result : { success: false }));
            if (request === selectingMix && result?.error) showErrorToast(result.error);
        } catch {
            if (request === selectingMix) showErrorToast('Could not start Shuffle.');
        } finally {
            if (request === selectingMix) selectingMix = null;
        }
    }

    async function play(item, type) {
        const current = session;
        try {
            const result = await returnAfterSelection(window.api.content.playItem({ id: item.id, type }));
            if (current === session && result?.error) showErrorToast(result.error);
        } catch {
            if (current === session) showErrorToast('Could not start playback.');
        }
    }

    function openAlbum(album) {
        return play(album, 'album');
    }

    function openArtist(artist) {
        // Leave the picker mounted so incoming sync results still update it
        // while the catalog is open. Search has its own query and Back target.
        const list = root.parentElement;
        const scroll = document.getElementById('main-scroll');
        const top = scroll.scrollTop;
        const offset = list.querySelector('.lv-artists').scrollTop;
        const container = document.createElement('div');
        container.id = 'library-artist';
        list.style.display = 'none';
        list.after(container);
        scroll.scrollTop = 0;
        function back() {
            container.remove();
            list.style.display = '';
            const artists = list.querySelector('.lv-artists');
            if (artists) artists.scrollTop = offset;
            scroll.scrollTop = top;
            list.querySelector('.lv-banner button')?.focus({ preventScroll: true });
        }
        void openCatalogArtist({ ...artist, type: 'artist' }, { container, back, openAlbum });
    }

    // Keep filters, pagination and artist details across page changes, even
    // when fullscreen opens a separate Library. Refresh from the latest sync
    // snapshot when the original controls are reattached.
    function remember() {
        if (!root?.isConnected) return;
        const saved = { session, view, root, tab, filter: AppState.libraryFilter,
            offset: root.querySelector('.lv-artists')?.scrollTop };
        const content = document.createDocumentFragment();
        content.append(...DOM.pageContent.children);
        return () => {
            if (session !== saved.session) return false;
            settingsRequest++;
            if (view !== saved.view) view?.destroy?.();
            ({ view, root, tab } = saved);
            AppState.libraryFilter = saved.filter;
            DOM.pageContent.replaceChildren(content);
            renderLibraryPage();
            const artists = root.querySelector('.lv-artists');
            if (artists && saved.offset) artists.scrollTop = saved.offset;
            if (tab === 'mixes') void refreshMixes();
            return true;
        };
    }

    function mount(element) {
        view?.destroy?.();
        root = element;
        root.parentElement.querySelector('.library-header h2').textContent = 'Library';
        if (tab !== 'stations') AppState.libraryFilter = '';
        tab = 'stations';
        view = window.PanedoraLibrary.mount(root, {
            selectTab, playMix,
            removeRating: rating => window.api.library.removeRating(session, rating),
            clearFilter() {
                AppState.libraryFilter = '';
                document.getElementById('library-filter').value = '';
            },
            editMix: name => editLocalMix(name == null, name),
            playStation: id => {
                const station = AppState.stations.find(item => String(item.stationId ?? item.id) === String(id));
                if (station) playStation(station);
            },
            playSong: song => play(song, 'catalog-track'),
            queueSong: async song => {
                const current = session;
                const ok = await window.api.content.queue('add', {
                    id: song.id, title: song.name, artist: song.artist
                }).catch(() => false);
                if (current === session) {
                    if (ok) showMixToast('Added to queue.');
                    else showErrorToast('Could not add this song. Check your queue.');
                }
            },
            openArtist, openAlbum
        });
    }

    function render() {
        const grid = document.getElementById('library-cards');
        const input = document.getElementById('library-filter');
        const stations = tab === 'stations';
        const label = tab === 'liked' ? 'ratings' : tab;
        input.placeholder = 'Filter your ' + label + '...';
        input.setAttribute('aria-label', 'Filter your ' + label);
        grid.hidden = !stations;
        grid.style.display = stations ? '' : 'none';
        root.parentElement.querySelector('.library-count').hidden = !stations;
        refresh();
        return stations;
    }

    return { login, receive, mount, render, remember, bindSettings, refreshMixes };
})();
