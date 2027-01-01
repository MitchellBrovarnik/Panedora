/* The desktop UI runs here with fictional stations and an in-memory player.
   There is no Pandora connection, audio element, AudioContext or microphone. */
(() => {
    'use strict';
    const preferences = new Map();
    Object.defineProperty(window, 'localStorage', { value: {
        getItem: key => preferences.get(String(key)) ?? null,
        setItem: (key, value) => preferences.set(String(key), String(value)),
        removeItem: key => preferences.delete(String(key)), clear: () => preferences.clear()
    } });
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    let motion = !reducedMotion.matches;
    let visible = true;
    let clock = null;
    let previousTick = 0;
    let stationIndex = 0;
    let songIndex = 0;
    let volume = 65;
    let history = [];
    let playing = true;
    let generation = 0;
    let menuPinned = false;
    let modeId = 0;
    let catalog = null;
    let replayingRecent = false;
    let playingMix = null;
    const defaultMix = () => ({ mode: 'pandora', ids: [], presets: [], activePreset: null });
    let savedMix = defaultMix();
    const copy = value => JSON.parse(JSON.stringify(value));
    const ratings = new Map();
    const definitions = [
        ['night-drive', 'Night Drive Radio', 'Electronic · after dark', ['After Hours', 'City Lights', 'Last Train'], 'Northbound'],
        ['evening-mix', 'Evening Mix Radio', 'Indie · wind down', ['Last Light', 'Slow Motion', 'Window Seat'], 'Paper Skies'],
        ['focus', 'Focus Radio', 'Instrumental · settle in', ['Quiet Current', 'Soft Focus', 'Small Hours'], 'Stillwater'],
        ['coastline', 'Coastline Radio', 'Alternative · open roads', ['Blue Horizon', 'Salt Air', 'Daybreak'], 'Coastline Club'],
        ['golden-hour', 'Golden Hour Radio', 'Soul · a little warmth', ['Sunday Morning', 'Warm Front', 'Stay Awhile'], 'June Avenue'],
        ['deep-space', 'Deep Space Radio', 'Ambient · drift away', ['Orbit', 'Weightless', 'Far From Here'], 'Signal Garden'],
        ['spring-tide', 'Spring Tide Radio', 'Dream pop · slow mornings', ['First Bloom', 'Violet Sky', 'Afloat'], 'Petal Radio']
    ];
    // Keep the same cover IDs and color pairs across the embedded and standalone players.
    const palettes = [
        [[97, 65, 246], [246, 65, 137]],
        [[246, 65, 95], [246, 221, 109]],
        [[109, 246, 224], [246, 246, 109]],
        [[65, 188, 246], [246, 121, 65]],
        [[246, 155, 65], [246, 65, 94]],
        [[152, 65, 246], [246, 109, 187]],
        [[246, 65, 126], [246, 195, 109]]
    ];
    const covers = palettes.map((_, id) => new URL(`../assets/covers/cover-${id}.webp`, location.href).href);
    const stations = definitions.map((d, i) => ({ id: d[0], stationId: d[0], name: d[1], description: d[2], type: 'station',
        image: covers[i], lastUpdated: new Date(2026, 0, 7 - i).toISOString() }));
    const songs = definitions.flatMap((d, i) => d[3].map((title, n) => ({
        title, artist: d[4], album: d[1].replace(' Radio', ''), stationIndex: i, songIndex: n,
        id: d[0] + '-' + n, trackToken: d[0] + '-' + n, image: covers[(i + n * 2) % covers.length], duration: 192 + i * 7 + n * 16
    })));
    const artists = stations.map((station, i) => ({
        type: 'artist', id: 'artist-' + station.id, name: definitions[i][4], image: station.image, stationIndex: i
    }));
    const albums = artists.map((artist, i) => ({
        type: 'album', id: 'album-' + stations[i].id, name: definitions[i][1].replace(' Radio', ''),
        image: artist.image, artist: artist.name, stationIndex: i
    }));
    const albumSongs = index => songs.filter(song => song.stationIndex === index);
    const stationIds = () => AppState.stations.map(station => station.id);
    const modes = () => ({ status: 'ready', available: true, currentModeId: modeId, modes: [
        { id: 0, name: 'My Station', available: true }, { id: 2, name: 'Discovery', available: true }, { id: 3, name: 'Deep Cuts', available: true }
    ] });
    // Each station skip points at a Recent row. Albums follow their own order.
    // Keep the next station and song cursor independent of replayed radio tracks.
    let skipped = [];
    let radioReplay = null;
    function resetBack() {
        skipped = [];
        radioReplay = null;
    }
    function previousTarget() {
        if (catalog) return catalog.tracks[catalog.tracks.indexOf(currentSong()) - 1];
        const row = skipped.at(-1);
        if (!row || !history.includes(row) || row.trackToken === currentSong().id) return null;
        const target = songs.find(song => song.id === row.trackToken);
        if (!target) return null;
        if (playingMix && !playingMix.order.includes(stations[target.stationIndex].id)) return null;
        return target;
    }
    async function back() {
        if (DOM.prevBtn.disabled || !rateLimitOk('prev')) return { success: false };
        const song = showingPrevious && previousTarget();
        if (!song) {
            seekToFraction(0);
        } else {
            if (!catalog) skipped.pop();
            rememberSong();
            if (catalog) songIndex = song.songIndex;
            else radioReplay = song;
            publishSong();
        }
        return { success: true };
    }
    const currentSong = () => radioReplay || songs.find(song => song.stationIndex === stationIndex && song.songIndex === songIndex);
    const catalogCanSkip = () => !!catalog && (replayingRecent || catalog.repeat || currentSong() !== catalog.tracks.at(-1));
    function syncSampleProgress() {
        const { time, duration } = AppState.playerState;
        DOM.progressBar.setAttribute('aria-valuenow', String(Math.round(time / duration * 100)));
        DOM.progressBar.setAttribute('aria-valuetext', `${formatTime(time)} of ${formatTime(duration)} (sample)`);
    }
    // The landing page listens on this frame for demo-playback and mirrors the same state.
    window.demoSnapshot = () => ({ ...AppState.playerState });
    function rememberSong() {
        const song = currentSong();
        // Match desktop history: chronological data, reversed by the shared UI.
        history.push({ trackToken: song.id, catalogId: song.id, replay: 'catalog', duration: song.duration, songTitle: song.title, artistName: song.artist,
            coverArt: catalog?.album?.image || song.image, feedback: ratings.get(song.id) === 'thumbUp' ? 'liked' : ratings.get(song.id) === 'thumbDown' ? 'disliked' : null });
        history = history.slice(-8);
        skipped = skipped.filter(row => history.includes(row));
    }
    function shuffleMixState() {
        if (!playingMix?.local) return null;
        const { local, order } = playingMix;
        // Previous can temporarily replay another station without rewinding the rotation.
        const current = stations[currentSong().stationIndex].id;
        const next = order.indexOf(stations[stationIndex].id) + 1;
        const upcoming = order.slice(next).concat(order.slice(0, next));
        const stationOrder = [current, ...upcoming.filter(id => id !== current)].slice(0, Math.min(4, order.length));
        return { ...local, stationOrder };
    }
    function publishSong(time = 0) {
        const song = currentSong(), station = stations[stationIndex];
        const shuffling = !!playingMix;
        const album = catalog?.album;
        const coverArt = album?.image || song.image;
        const coverId = covers.indexOf(coverArt);
        updatePlayerUI({ track: song.title, artist: song.artist, album: song.album, coverArt, coverArtSources: [],
            coverId, coverPalette: palettes[coverId], stationCanPrevious: !catalog && !!previousTarget(),
            albumPlayback: !!album, albumId: album?.id ?? null, albumIndex: album ? song.songIndex : null,
            repeatAlbumId: album?.id ?? null, albumRepeat: !!catalog?.repeat,
            albumShuffle: !!catalog?.shuffle, catalogCanPrevious: !!catalog && !!previousTarget(),
            onDemandSource: album ? 'album' : catalog ? 'song' : null, trackEnded: false,
            trackToken: song.id, playbackGeneration: ++generation, onDemand: !!catalog,
            catalogCanSeek: !!catalog, catalogCanSkip: catalogCanSkip(),
            stationId: catalog ? null : shuffling ? 'demo-shuffle' : station.id,
            stationName: catalog ? null : shuffling ? 'Shuffle Stations' : station.name,
            stationModes: catalog || shuffling ? { status: 'ready', available: false, modes: [] } : modes(),
            isShuffle: shuffling, shuffleMix: shuffleMixState(), stationLoading: false, streamBlocked: false,
            isPlaying: playing, feedback: ratings.get(song.id) || null, history: [...history],
            time, duration: song.duration, volume, upcomingArtwork: [], audioURL: null });
        void refreshArtworkTheme(coverArt);
        if (isLyricsMode) void toggleLyricsLogic();
        syncSampleProgress();
        updateMotion();
    }
    function selectSong(song, selection = null, recent = false) {
        replayingRecent = recent;
        if (song.id !== currentSong().id) rememberSong();
        resetBack();
        catalog = selection; playingMix = null; modeId = 0;
        stationIndex = song.stationIndex; songIndex = song.songIndex; playing = true;
        publishSong();
    }
    async function playAlbum({ albumId, startIndex = 0, shuffle = false, trackId, repeat = false }) {
        const album = albums.find(item => item.id === albumId);
        const tracks = album && albumSongs(album.stationIndex);
        if (!Number.isInteger(startIndex) || !tracks?.[startIndex] || typeof shuffle !== 'boolean' || typeof repeat !== 'boolean' ||
            (trackId !== undefined && trackId !== tracks[startIndex].id)) return { error: 'Sample track not found' };
        if (shuffle) {
            for (let i = tracks.length - 1; i > 0; i--) {
                const j = Math.floor(Math.random() * (i + 1));
                [tracks[i], tracks[j]] = [tracks[j], tracks[i]];
            }
        } else tracks.push(...tracks.splice(0, startIndex));
        selectSong(tracks[0], { album, tracks, shuffle, repeat });
        return { success: true };
    }
    function pause(trackEnded = false) {
        playing = false;
        updatePlayerUI({ isPlaying: false, trackEnded });
        updateMotion();
    }
    async function togglePlay() {
        if (playing) return pause();
        if (playingMix && !playingMix.order.length) return;
        if (catalog?.album && AppState.playerState.trackEnded) return selectSong(catalog.tracks[0], catalog);
        if (AppState.playerState.time >= currentSong().duration) seekToFraction(0);
        playing = true;
        updatePlayerUI({ isPlaying: true });
        updateMotion();
    }
    function advanceStation() {
        let advanceSong = true;
        if (playingMix) {
            const { order } = playingMix;
            const current = order.indexOf(stations[stationIndex].id);
            const position = (current + 1) % order.length;
            stationIndex = stations.findIndex(station => station.id === order[position]);
            if (current < 0) songIndex = 0;
            advanceSong = current >= 0 && position === 0;
        }
        if (advanceSong) songIndex = (songIndex + 1) % 3;
    }
    async function next(manual = false) {
        const departed = currentSong();
        const leavingRecent = catalog && replayingRecent;
        if (leavingRecent) {
            catalog = null;
            replayingRecent = false;
        }
        if (catalog) {
            const song = catalog.tracks[catalog.tracks.indexOf(departed) + 1] || (catalog.repeat && catalog.tracks[0]);
            if (!song) {
                seekToFraction(1);
                pause(true);
                return { success: true };
            }
            rememberSong();
            songIndex = song.songIndex;
        } else {
            if (playingMix && !playingMix.order.length) {
                pause();
                return { error: 'Choose another mix or reset the demo.' };
            }
            rememberSong();
            radioReplay = null;
            advanceStation();
            // The tiny three-song sample rotation can otherwise repeat the replay.
            if (departed === currentSong()) advanceStation();
        }
        if (manual && !catalog && !leavingRecent) skipped.push(history.at(-1));
        else skipped = [];
        publishSong();
        return { success: true };
    }
    function rate(positive, token = currentSong().id) {
        ratings.set(token, positive ? 'thumbUp' : 'thumbDown');
        for (const item of history) if (item.trackToken === token) item.feedback = positive ? 'liked' : 'disliked';
        updatePlayerUI({ feedback: ratings.get(currentSong().id) || null, history: [...history] });
        return Promise.resolve({ success: true });
    }
    function search(query) {
        const q = String(query).trim().toLowerCase();
        if (AppState.currentPage !== 'search') return Promise.resolve();
        AppState.catalogArtist = null;
        AppState.catalogAlbum = null;
        AppState.searchResults = {
            onDemand: true,
            songs: songs.filter(s => !q || [s.title, s.artist, s.album].some(t => t.toLowerCase().includes(q))),
            artists: artists.filter(artist => artist.name.toLowerCase().includes(q)),
            albums: albums.filter(album => [album.name, album.artist].some(value => value.toLowerCase().includes(q))),
            stations: AppState.stations.filter(s => s.name.toLowerCase().includes(q))
        };
        renderSearchPage();
        if (!['songs', 'albums', 'artists', 'stations'].some(key => AppState.searchResults[key].length)) {
            DOM.pageContent.innerHTML = createEmptyState('No sample matches', 'Try “Northbound”, “Focus”, or “After Hours”.');
        }
        return Promise.resolve();
    }
    window.api = {
        platform: 'demo',
        content: {
            artist: async id => {
                const artist = artists.find(item => item.id === id);
                if (!artist) return { error: 'Sample artist not found' };
                return { onDemand: true, songs: albumSongs(artist.stationIndex), albums: [albums[artist.stationIndex]] };
            },
            album: async id => {
                const album = albums.find(item => item.id === id);
                if (!album) return { error: 'Sample album not found' };
                const tracks = albumSongs(album.stationIndex).map(song => ({ ...song, image: album.image, playable: true }));
                return { ...album, year: 2026, tracks };
            },
            playAlbum,
            repeatAlbum: async (albumId, enabled) => {
                if (!catalog?.album || catalog.album.id !== albumId || typeof enabled !== 'boolean') return false;
                catalog.repeat = enabled;
                updatePlayerUI({ albumRepeat: enabled, catalogCanSkip: catalogCanSkip() });
                return true;
            },
            playItem: async item => {
                const song = songs.find(s => s.id === item.trackToken || s.id === item.id);
                if (song && item.type !== 'song-radio') {
                    // Recent rows send just a catalog ID. Search rows include a track token.
                    const recent = item.type === 'catalog-track' && !item.trackToken;
                    if (recent && !rateLimitOk('prev')) return { success: false };
                    selectSong(song, { tracks: [song] }, recent);
                } else if (item.type === 'album') {
                    return playAlbum({ albumId: item.id || albums[item.stationIndex]?.id });
                } else {
                    const index = item.stationIndex ?? stations.findIndex(s => s.id === item.id || s.id === item.stationId);
                    if (!stations[index]) return { error: 'Sample station not found' };
                    selectSong(albumSongs(index)[0]);
                }
                return { success: true };
            }, search,
            getMix: async () => copy(savedMix),
            importMix: async () => stationIds().slice(0, 3),
            saveMix: async draft => {
                if (draft.presets.length > 50 || (draft.mode === 'custom' &&
                    (!draft.ids.length || !draft.activePreset?.trim() || !draft.presets.some(p => p.name === draft.activePreset)))) return false;
                savedMix = copy(draft);
                if (playingMix?.local) playingMix.local = editedPlayingMix(playingMix.local, draft);
                return true;
            },
            playShuffle: async () => {
                const order = stationIds().filter(id => savedMix.mode === 'pandora' || savedMix.ids.includes(id));
                if (!order.length) return { error: 'Choose another mix or reset the demo.' };
                // Home compares the saved station order, while playback cycles through the sample collection.
                const local = savedMix.mode === 'custom' ? {
                    name: savedMix.activePreset, ids: savedMix.ids, tuneMode: savedMix.tuneMode, all: false
                } : null;
                playingMix = { order, local };
                catalog = null;
                replayingRecent = false;
                modeId = modes().modes.find(mode => mode.name === savedMix.tuneMode)?.id ?? 0;
                playing = true;
                return next();
            },
            removeStation: async id => {
                AppState.stations = AppState.stations.filter(s => s.id !== id);
                if (playingMix?.order.includes(id)) {
                    playingMix.order = playingMix.order.filter(member => member !== id);
                    if (stations[stationIndex].id === id || stations[currentSong().stationIndex].id === id) await next();
                    updatePlayerUI({ stationCanPrevious: !!previousTarget(), shuffleMix: shuffleMixState() });
                }
                const scroll = document.getElementById('main-scroll');
                const position = scroll.scrollTop;
                renderStationsList();
                if (AppState.currentPage === 'home') updateHomeGrids();
                else if (AppState.currentPage === 'library') renderLibraryPage();
                else if (AppState.currentPage === 'search') search(DOM.searchInput.value);
                scroll.scrollTop = position;
                return true;
            },
            fetchLyrics: async () => ({ success: true, lyrics: '[00:00.00]A quiet moment, a different view\n[00:12.00]The evening finds a little room\n[00:24.00]A city painted in the light\n[00:36.00]We take the long way home tonight\n[00:48.00]These are sample lyrics for the demo\n[01:00.00]Let the colors move around you' })
        },
        player: {
            setVolume: async value => {
                volume = clampVolumePercent(value);
                applyVolume(volume);
                updatePlayerUI({ volume });
                return { success: true };
            },
            play: togglePlay, toggle: togglePlay, pause: async () => pause(),
            next: options => next(!options?.natural), prev: back, thumbUp: token => rate(true, token), thumbDown: token => rate(false, token),
            undoFeedback: async token => {
                ratings.delete(token); for (const item of history) if (item.trackToken === token) item.feedback = null;
                updatePlayerUI({ feedback: ratings.get(currentSong().id) || null, history: [...history] }); return { success: true };
            },
            getStationModes: async () => modes(),
            setStationMode: async (_id, id) => { modeId = id; playing = true; await next(); return { success: true }; }
        },
        settings: { getVolume: async () => ({ volume }), saveVolume: async value => { volume = clampVolumePercent(value); return true; },
            getLegacyMiniplayer: async () => false, setLegacyMiniplayer: async () => false },
        auth: { logout: () => reset() }, window: { toggleMini: () => {}, minimize: () => {}, maximize: () => {}, close: () => {} }
    };

    // Feed the real visualizer synthetic frequency/time-domain data. Its drawing
    // routines are unchanged, and no sound device or browser audio API is opened.
    const visualizer = window.visualizer;
    visualizer.audioContext = { state: 'running', sampleRate: 44100 };
    const phase = () => performance.now() / 1000;
    const gaussian = (hz, center, width) => Math.exp(-0.5 * ((hz - center) / width) ** 2);
    function groove(t) {
        const beat = t * 112 / 60;
        const hit = (period, offset, decay) => Math.exp(-(((beat - offset) % period + period) % period) * (60 / 112) / decay);
        return { beat, kick: hit(1, 0, .1), bass: .45 + .55 * hit(.5, .25, .18), snare: hit(2, 1, .12), hat: hit(.5, .25, .045) };
    }
    function noise(bin, frame) {
        let value = Math.imul(bin + 1, 374761393) ^ Math.imul(frame, 668265263);
        value = Math.imul(value ^ (value >>> 13), 1274126177);
        return ((value ^ (value >>> 16)) >>> 0) / 4294967295;
    }
    let spectrum = null, spectrumTime = null;
    function sampleSpectrum(length) {
        const t = phase();
        if (!spectrum || spectrum.length !== length) { spectrum = new Float32Array(length); spectrumTime = null; }
        if (t === spectrumTime) return spectrum;
        const dt = spectrumTime === null ? 0 : Math.min(.05, Math.max(0, t - spectrumTime));
        const { beat, kick, bass, snare, hat } = groove(t);
        const chord = [1, .89, 1.12, .94][Math.floor(beat / 8) % 4];
        const frame = Math.floor(t * 9), fraction = t * 9 - frame;
        const blend = fraction * fraction * (3 - 2 * fraction);
        for (let i = 0; i < length; i++) {
            const hz = i * visualizer.audioContext.sampleRate / visualizer.analyser.fftSize;
            // Stationary frequency bands with independent fluctuations, rather
            // than a phase that travels sideways through every bar.
            const texture = .7 + .6 * (noise(i, frame) * (1 - blend) + noise(i, frame + 1) * blend);
            const voices = gaussian(hz, 430 * chord, 140) + .8 * gaussian(hz, 1160 * chord, 260) + .65 * gaussian(hz, 2600 * chord, 500);
            const body = (.12 + .12 * Math.exp(-hz / 8000) + .17 * voices) * texture;
            const activity = body + .58 * kick * gaussian(hz, 95, 190) + .22 * bass * gaussian(hz, 220, 220)
                + .4 * snare * gaussian(hz, 1800, 1500) * texture + .28 * hat * gaussian(hz, 6500, 2400) * texture;
            const target = Math.max(.03, Math.min(.95, activity));
            // Quick attacks and slower releases keep the percussion punchy
            // without making the bars jitter or move in lockstep.
            const follow = 1 - Math.exp(-dt / (target > spectrum[i] ? .025 : .16));
            spectrum[i] = spectrumTime === null ? target : spectrum[i] + (target - spectrum[i]) * follow;
        }
        spectrumTime = t;
        return spectrum;
    }
    visualizer.analyser = {
        fftSize: 256, minDecibels: -100, maxDecibels: -20,
        get frequencyBinCount() { return this.fftSize / 2; },
        getFloatFrequencyData(array) {
            const levels = sampleSpectrum(array.length);
            for (let i = 0; i < array.length; i++) array[i] = this.minDecibels + levels[i] * (this.maxDecibels - this.minDecibels);
        },
        getByteFrequencyData(array) {
            const levels = sampleSpectrum(array.length);
            for (let i = 0; i < array.length; i++) array[i] = Math.round(levels[i] * 255);
        },
        getByteTimeDomainData(array) {
            const t = phase(), { kick, bass, snare, hat } = groove(t);
            for (let i = 0; i < array.length; i++) {
                const sample = t + i / visualizer.audioContext.sampleRate;
                const low = (12 + 32 * kick + 10 * bass) * Math.sin(2 * Math.PI * 82 * sample);
                const voice = 14 * Math.sin(2 * Math.PI * 330 * sample) + 9 * Math.sin(2 * Math.PI * 495 * sample);
                const percussion = (18 * snare + 9 * hat) * (2 * noise(i, Math.floor(t * 60)) - 1);
                array[i] = Math.max(0, Math.min(255, Math.round(128 + low + voice + percussion)));
            }
        }
    };
    visualizer.init = () => {};
    // Use the desktop button and label logic with the sample clock instead of an audio element.
    const syncControl = syncReplayControl;
    syncReplayControl = () => syncControl(AppState.playerState.time || 0);
    replayOrPrevious = back;
    const updateDesktopUI = updatePlayerUI;
    updatePlayerUI = state => {
        updateDesktopUI(state);
        if (state.coverArt) syncCover();
        window.dispatchEvent(new Event('demo-playback'));
    };
    function syncCover() {
        const { coverArt, isShuffle } = AppState.playerState;
        const image = document.querySelector('#radio-home .radio-cover img');
        if (image && coverArt && !isShuffle && image.src !== coverArt) image.src = coverArt;
    }
    const emptyHistory = historyEmptyHtml;
    historyEmptyHtml = () => emptyHistory().replace('Stores your last 20 tracks.', 'Shows your last 8 songs until you reset the demo.');
    document.addEventListener('click', e => {
        if (!e.target.closest('button')) e.target.closest('.history-item')?.querySelector('.history-replay:not([hidden])')?.click();
    });

    const paletteButton = document.createElement('button');
    paletteButton.id = 'kit-palette';
    paletteButton.type = 'button';
    paletteButton.textContent = 'Adaptive+';
    paletteButton.title = 'Use two colors from the sample cover';
    document.getElementById('demo-motion').before(paletteButton);
    paletteButton.addEventListener('click', () => {
        const nextTheme = AppState.currentTheme === 'adaptivePlus' ? 'midnight' : 'adaptivePlus';
        const swatch = document.querySelector(`[data-theme="${nextTheme}"]`);
        if (swatch) swatch.click();
        else applyTheme(nextTheme);
    });
    const applyDesktopTheme = applyTheme;
    applyTheme = theme => {
        applyDesktopTheme(theme);
        paletteButton.setAttribute('aria-pressed', String(AppState.currentTheme === 'adaptivePlus'));
    };
    // Precomputed colors also work from file URLs, where canvas readback can be restricted.
    const extractColor = extractDominantColor;
    extractDominantColor = (src, plus) => {
        const pair = palettes[covers.indexOf(src)];
        if (!pair) return extractColor(src, plus);
        return plus ? pair : 'rgb(' + pair[0].join(', ') + ')';
    };

    const nativeRateLimit = rateLimitOk;
    // Demo ratings are local, so visitors can switch their vote immediately.
    rateLimitOk = action => action === 'thumb' || nativeRateLimit(action);
    const applyEffect = applyBgEffect;
    applyBgEffect = id => { applyEffect(id); updateMotion(); };
    const nativePage = renderPage;
    const nativeLibrary = renderLibraryPage;
    renderLibraryPage = () => { nativeLibrary(); enhanceCards(); };
    const openEditor = editLocalMix;
    editLocalMix = async (fresh = false) => {
        await openEditor(fresh);
        const editor = document.getElementById('mix-editor');
        if (!editor?.open) return;
        for (const option of [...editor.querySelector('#mix-tune').options]) {
            if (option.value && !modes().modes.some(mode => mode.name === option.value)) option.remove();
        }
    };
    const nativeSettings = renderSettingsPage;
    renderSettingsPage = () => {
        nativeSettings({ preview: true });
        const effects = document.querySelector('[data-effect]').closest('.appearance-group');
        const help = document.createElement('p');
        help.className = 'setting-help';
        help.textContent = 'Reactive previews use a simulated signal. The demo has no audio.';
        effects.append(help);
    };
    renderPage = page => {
        if (page === 'search' && !AppState.searchResults) AppState.searchResults = { songs, artists: [], stations: AppState.stations };
        nativePage(page);
        if (page === 'home') syncCover();
        if (page === 'search') search(DOM.searchInput.value);
        enhanceCards();
        const sidebar = document.querySelector('.sidebar');
        menuPinned = false; sidebar.classList.remove('demo-nav-open');
        if (sidebar.matches(':hover') && !document.activeElement?.matches(':focus-visible')) sidebar.classList.add('demo-nav-dismissed');
        updateMenuLabel();
    };
    seekToFraction = fraction => {
        const { duration } = currentSong();
        updatePlayerUI({ time: Math.max(0, Math.min(1, fraction)) * duration, duration, trackEnded: false });
        syncSampleProgress();
        return true;
    };
    function enhanceCards() {
        document.querySelectorAll('.card').forEach(card => {
            card.tabIndex = 0; card.setAttribute('role', 'button');
            card.setAttribute('aria-label', 'Preview ' + (card.querySelector('.card-title')?.textContent || 'station'));
        });
        document.querySelectorAll('.nav-item').forEach(link => link.setAttribute('aria-label', link.textContent.trim()));
        if (AppState.currentPage === 'search') DOM.searchInput.placeholder = 'Search sample songs and stations';
    }
    function updateMotion() {
        const run = motion && visible && !document.hidden;
        document.body.classList.toggle('demo-motion-paused', !run);
        const button = document.getElementById('demo-motion');
        button.textContent = motion ? 'Pause motion' : 'Play motion'; button.setAttribute('aria-pressed', String(!motion));
        const canvas = document.getElementById('reactive-canvas');
        if (canvas && run && playing) {
            if (!visualizer.isVisualizing || visualizer.canvas !== canvas) visualizer.start(canvas, AppState.currentEffect.replace('reactive-', ''));
        } else visualizer.stop();
        if (clock) { clearInterval(clock); clock = null; }
        previousTick = performance.now();
        if (run && playing) clock = setInterval(() => {
            const now = performance.now(), elapsed = Math.min((now - previousTick) / 1000, 1); previousTick = now;
            const time = AppState.playerState.time + elapsed;
            if (time >= currentSong().duration) void next();
            else { updatePlayerUI({ time, duration: currentSong().duration }); syncSampleProgress(); if (isLyricsMode) syncLyrics(time); }
        }, 250);
    }
    function updateMenuLabel() {
        const button = document.getElementById('demo-menu');
        button.setAttribute('aria-expanded', String(menuPinned));
        button.setAttribute('aria-label', menuPinned ? 'Collapse navigation' : 'Expand navigation');
    }
    function reset(startTime = 0) {
        delete _cooldowns.prev;
        delete _cooldowns.skip;
        preferences.clear();
        window.RadioHome.login({ isLoggedIn: true, premium: true, historyKey: 'demo', defaultHomeLayout: 'radio' });
        resetBack(); replayingRecent = false;
        ratings.clear(); history = []; stationIndex = 0; songIndex = 0; modeId = 0; playing = true; volume = 65;
        document.getElementById('mix-editor')?.remove();
        mixRequest++;
        savedMix = defaultMix(); playingMix = null; catalog = null;
        AppState.catalogArtist = null; AppState.catalogAlbum = null; AppState.searchQuery = '';
        motion = !reducedMotion.matches; AppState.stations = stations.map(s => ({ ...s })); AppState.libraryFilter = ''; AppState.searchResults = null; DOM.searchInput.value = '';
        applyTheme('adaptivePlus'); applyColorblindMode('none'); applyBgEffect('waves'); applyLyricsStyle('glow'); applyEffectSpeed(1); applyVolume(volume);
        renderStationsList(); renderPage('home'); publishSong(startTime);
    }
    AppState.isLoggedIn = true; AppState.premium = true; AppState.isLoading = false;
    initEventListeners();
    DOM.searchInput.addEventListener('input', () => {
        if (!DOM.searchInput.value.trim()) search('');
    });
    document.getElementById('demo-motion').addEventListener('click', () => { motion = !motion; updateMotion(); });
    document.getElementById('demo-reset').addEventListener('click', () => reset());
    document.getElementById('demo-menu').addEventListener('click', () => {
        menuPinned = !menuPinned; document.querySelector('.sidebar').classList.remove('demo-nav-dismissed');
        document.querySelector('.sidebar').classList.toggle('demo-nav-open', menuPinned); updateMenuLabel();
    });
    document.querySelector('.sidebar').addEventListener('mouseleave', () => document.querySelector('.sidebar').classList.remove('demo-nav-dismissed'));
    document.addEventListener('keydown', e => {
        if (!e.defaultPrevented && (e.key === 'Enter' || e.key === ' ') && e.target.matches('.card') &&
            !e.target.closest('.search-section')) { e.preventDefault(); e.target.click(); }
        if (e.key === 'Escape') { menuPinned = false; document.querySelector('.sidebar').classList.remove('demo-nav-open'); updateMenuLabel(); }
    });
    document.addEventListener('visibilitychange', updateMotion);
    window.addEventListener('message', e => {
        const originMatches = e.origin === location.origin || (location.protocol === 'file:' && ['null', 'file://'].includes(e.origin));
        if (e.source !== parent || !originMatches || e.data?.type !== 'panedora-demo-visibility' || typeof e.data.visible !== 'boolean') return;
        visible = e.data.visible; updateMotion();
    });
    reducedMotion.addEventListener('change', e => { motion = !e.matches; updateMotion(); });
    window.addEventListener('pagehide', () => { visible = false; updateMotion(); });
    // Observe the applied accent so asynchronous Adaptive artwork colors follow too.
    let lastAccent;
    const publishTheme = () => {
        const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
        if (!accent || accent === lastAccent) return;
        lastAccent = accent;
        parent.postMessage({ type: 'panedora-demo-theme', accent }, location.protocol === 'file:' ? '*' : location.origin);
    };
    new MutationObserver(publishTheme).observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });
    reset(44);
    requestAnimationFrame(() => requestAnimationFrame(() => { document.documentElement.dataset.ready = ''; }));
    publishTheme();
    parent.postMessage({ type: 'panedora-demo-ready' }, location.protocol === 'file:' ? '*' : location.origin);
})();
