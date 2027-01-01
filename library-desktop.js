// Adapt the Library to the existing player, mix editor and settings screen.
// The static website demo never loads this script or connects to Pandora.
window.DesktopLibrary = (() => {
    let session, view, root, settingsRequest = 0;
    let library = {}, status = {}, tab = 'stations', mixes = [];
    let selectingMix = null;
    const collected = new Map();
    let editing, confirmation;

    function login(login) {
        confirmation?.close();
        editing = null;
        collected.clear();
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
        const song = update.confirmedSong;
        if (editing && song?.id === editing.id && song.collected === editing.save) editing.confirmed = true;
        const refreshControls = song || update.library || status.loading !== update.status.loading ||
            status.unavailable !== update.status.unavailable;
        if (update.library) {
            library = update.library;
            collected.clear();
            for (const song of library.songs || []) collected.set(song.id, true);
            for (const album of library.albums || []) collected.set(album.id, album.partial ? 'mixed' : true);
        }
        status = update.status;
        refreshSettings();
        refresh();
        if (refreshControls) refreshCollectionButtons();
    }

    // The artist browser, Search, player and Library can show the same item.
    // Show a confirmed song immediately, even if Pandora's list still lags.
    // The final snapshot takes over when the request finishes.
    function updateCollectionButton(button) {
        const id = button.dataset.collectionId;
        const pending = editing?.id === id;
        const confirmed = pending && editing.confirmed;
        const saved = confirmed ? editing.save : collected.get(id);
        const kind = id.startsWith('AL:') ? 'album' : 'song';
        const label = saved === 'mixed' ? 'Manage partially collected album' :
            saved ? 'Remove ' + kind + ' from collection' : 'Collect ' + kind;
        button.disabled = !!editing || !!status.loading || !!status.unavailable || !AppState.premium || session == null;
        button.title = confirmed ? 'Refreshing collection…' : pending ? 'Updating Pandora…' : status.loading ? 'Loading collection…' :
            status.unavailable ? 'Collection unavailable' : label;
        button.setAttribute('aria-label', label);
        button.setAttribute('aria-pressed', saved || false);
        button.setAttribute('aria-busy', pending && !confirmed);
        if (saved) button.setAttribute('aria-haspopup', 'dialog');
        else button.removeAttribute('aria-haspopup');
    }

    function refreshCollectionButtons() {
        for (const button of document.querySelectorAll('.lv-collect')) updateCollectionButton(button);
    }

    async function editCollection(id, save) {
        if (editing || session == null || !AppState.premium || status.unavailable || status.loading) return;
        const current = session;
        editing = { id, save };
        refreshCollectionButtons();
        const waiting = setTimeout(() => {
            if (current === session && editing?.id === id) showMixToast('Still checking your collection with Pandora…');
        }, 4000);
        let result;
        try {
            result = await window.api.library.setCollected(current, { id, collected: save });
        } catch {
            // Never display a raw IPC or service error.
        } finally {
            clearTimeout(waiting);
        }
        if (current !== session) return;
        editing = null;
        refreshCollectionButtons();
        if (!result?.success) return showErrorToast(result?.error || 'Could not update your Pandora collection. Try again.');
        if (result.unchanged) return showMixToast('This song is already in your Pandora collection.');
        if (result.warning) return showErrorToast(result.warning);
        const kind = id.startsWith('AL:') ? 'Album' : 'Song';
        showMixToast(kind + (save ? ' added to your Pandora collection.' : ' removed from your Pandora collection.'));
    }

    function confirmCollection(item, saved) {
        const current = session;
        const album = item.id.startsWith('AL:');
        const partial = saved === 'mixed';
        const dialog = document.createElement('dialog');
        confirmation = dialog;
        dialog.className = 'stream-dialog lv-collection-dialog';
        dialog.setAttribute('aria-labelledby', 'lv-collection-title');
        dialog.setAttribute('aria-describedby', 'lv-collection-copy');
        dialog.innerHTML = `
            <h2 id="lv-collection-title"></h2>
            <div class="stream-dialog-copy" id="lv-collection-copy"><p><strong></strong></p><p></p></div>
            <div class="stream-dialog-actions">
                <button type="button" class="stream-dialog-secondary">Cancel</button>
                <button type="button" class="stream-dialog-primary">Remove</button>
            </div>`;
        dialog.querySelector('h2').textContent = partial ? 'Partially collected album' :
            album ? 'Remove album from collection?' : 'Remove song from collection?';
        dialog.querySelector('strong').textContent = [item.name || item.title || 'Untitled', item.artist].filter(Boolean).join(' · ');
        dialog.querySelector('p:last-child').textContent = partial ?
            'You can collect the full album or remove its collected songs from Pandora and Panedora.' :
            album ? 'This removes the album from Pandora and Panedora. Collected songs on this album may also be removed.' :
                'This removes the song from Pandora and Panedora. Your station ratings stay the same.';
        function submit(save) {
            if (dialog !== confirmation || !dialog.open || current !== session) return;
            dialog.close();
            if (saved !== collected.get(item.id)) return showErrorToast('Your collection changed. Check the updated item.');
            void editCollection(item.id, save);
        }
        const cancel = dialog.querySelector('.stream-dialog-secondary');
        const remove = dialog.querySelector('.stream-dialog-primary');
        cancel.onclick = () => dialog.close();
        remove.onclick = () => submit(false);
        if (partial) {
            remove.textContent = 'Remove collected songs';
            remove.className = 'stream-dialog-secondary';
            const add = document.createElement('button');
            add.type = 'button';
            add.className = 'stream-dialog-primary';
            add.textContent = 'Collect full album';
            add.onclick = () => submit(true);
            remove.after(add);
        }
        dialog.onclose = () => {
            if (confirmation === dialog) confirmation = null;
            dialog.remove();
        };
        document.body.append(dialog);
        dialog.showModal();
        cancel.focus();
    }

    function collectionButton(item) {
        if (!AppState.premium || session == null || !window.api.library?.setCollected ||
            typeof item?.id !== 'string' || !/^(TR|AL):\d{1,20}$/.test(item.id)) return null;
        const current = session;
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'lv-collect';
        button.dataset.collectionId = item.id;
        button.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 4a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v17l-7-5-7 5Z"/></svg>';
        button.onclick = event => {
            event.preventDefault();
            event.stopPropagation();
            if (button.disabled || !button.isConnected || confirmation || current !== session) return;
            const saved = collected.get(item.id);
            if (saved) confirmCollection(item, saved);
            else void editCollection(item.id, true);
        };
        updateCollectionButton(button);
        return button;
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

    function syncPlaying() {
        if (!root?.isConnected) return;
        const state = AppState.playerState;
        view.syncPlaying(state.trackEnded ? null : state.catalogId);
    }

    function refresh() {
        if (!root?.isConnected || AppState.currentPage !== 'library') return;
        syncPlaying();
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
        tab = next;
        AppState.libraryFilter = '';
        renderLibraryPage();
        const scroll = document.getElementById('main-scroll');
        if (scroll) scroll.scrollTop = 0;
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

    async function play(item, type, shuffle = false) {
        const current = session;
        try {
            const request = shuffle ? window.api.content.playAlbum({ albumId: item.id, startIndex: 0, shuffle: true }) :
                window.api.content.playItem({ id: item.id, type });
            const result = await returnAfterSelection(request);
            if (current === session && result?.error) showErrorToast(result.error);
        } catch {
            if (current === session) showErrorToast('Could not start playback.');
        }
    }

    function openAlbum(album) {
        return play(album, 'album');
    }

    function openPlaylist(item) {
        if (!AppState.premium || session == null || AppState.catalogAlbum) return;
        const current = session;
        const list = root.parentElement;
        const scroll = document.getElementById('main-scroll');
        const top = scroll.scrollTop;
        const container = document.createElement('div');
        list.style.display = 'none';
        list.after(container);
        void openCatalogTrackList(item, {
            container,
            isCurrent: () => current === session && container.parentNode,
            back() {
                container.remove();
                list.style.display = '';
                scroll.scrollTop = top;
                // A library sync may have replaced or removed the original button.
                const card = [...list.querySelectorAll('.lv-playlist')].find(button => button.dataset.id === item.id);
                (card || list.querySelector('#library-tab-playlists'))?.focus({ preventScroll: true });
            }
        });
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
            playlist: AppState.catalogAlbum, trackTop: document.getElementById('album-tracks')?.scrollTop,
            offsets: ['.lv-artists', '.lv-albums', '.lv-album-detail'].map(selector =>
                [selector, root.querySelector(selector)?.scrollTop]) };
        const content = document.createDocumentFragment();
        content.append(...DOM.pageContent.children);
        return () => {
            if (session !== saved.session) return false;
            settingsRequest++;
            if (view !== saved.view) view?.destroy?.();
            ({ view, root, tab } = saved);
            AppState.libraryFilter = saved.filter;
            DOM.pageContent.replaceChildren(content);
            // Restore on the original panes. If a sync removed the album
            // while away, render will open its replacement at the top.
            for (const [selector, offset] of saved.offsets) {
                const pane = root.querySelector(selector);
                if (pane && offset) pane.scrollTop = offset;
            }
            renderLibraryPage();
            if (saved.playlist) {
                AppState.catalogAlbum = saved.playlist;
                const tracks = document.getElementById('album-tracks');
                if (tracks) tracks.scrollTop = saved.trackTop || 0;
                syncAlbumTrack();
            }
            refreshCollectionButtons();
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
            selectTab, playMix, collectionButton, sortStations: () => renderLibraryPage(),
            loadAlbumOrder: id => window.api.library?.loadAlbumOrder?.(session, id)?.catch(() => {}),
            shuffleAlbum: window.api.content.playAlbum && (album => play(album, 'album', true)),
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
            queueButton: song => window.SongQueue.createButton({
                id: song.id, title: song.name || 'Untitled', artist: song.artist
            }),
            openArtist, openAlbum, openPlaylist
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

    return { login, receive, mount, render, remember, bindSettings, refreshMixes, syncPlaying, collectionButton, refreshCollectionButtons };
})();
