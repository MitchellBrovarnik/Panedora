/**
 * Panedora - UI Preload Script
 * Context Bridge for API-based architecture
 */

const { contextBridge, ipcRenderer } = require('electron');

// Development builds only. Expand the array to compare the other eligible songs.
ipcRenderer.on('UI:SHUFFLE_PICK', (_, { phase, picked, candidates }) => {
    const { recent, rating } = candidates[picked - 1];
    console.log(`[Smart Shuffle] ${phase} picked #${picked} of ${candidates.length} · recent=${recent} · rating=${rating}`, candidates);
});

// ============================================================================
// Exposed API via Context Bridge
// ============================================================================

// Detect the host OS defensively. Anything unexpected yields null so the
// renderer keeps the default (Windows-style) title bar.
function detectPlatform() {
    try {
        return typeof process.platform === 'string' ? process.platform : null;
    } catch {
        return null;
    }
}

contextBridge.exposeInMainWorld('api', {
    platform: detectPlatform(),

    // ========================================
    // App Lifecycle
    // ========================================
    init: () => ipcRenderer.invoke('APP:INIT'),
    library: {
        sync: session => ipcRenderer.invoke('LIBRARY:SYNC', session),
        cancel: session => ipcRenderer.invoke('LIBRARY:CANCEL', session),
        loadAlbumOrder: (session, id) => ipcRenderer.invoke('LIBRARY:ALBUM_ORDER', session, id),
        removeRating: (session, rating) => ipcRenderer.invoke('LIBRARY:REMOVE_RATING', session, rating),
        setCollected: (session, item) => ipcRenderer.invoke('LIBRARY:SET_COLLECTED', session, item),
        onUpdate: callback => {
            const handler = (_event, update) => callback(update);
            ipcRenderer.on('UI:LIBRARY', handler);
            return () => ipcRenderer.removeListener('UI:LIBRARY', handler);
        }
    },
    diagnostics: {
        report: () => ipcRenderer.invoke('DIAGNOSTICS:REPORT'),
        takeStartupNotice: () => ipcRenderer.invoke('DIAGNOSTICS:STARTUP_NOTICE'),
        openIssues: () => ipcRenderer.invoke('DIAGNOSTICS:OPEN_ISSUES'),
        reportAppearance: report => { void ipcRenderer.invoke('DIAGNOSTICS:APPEARANCE', report).catch(() => {}); }
    },
    tray: {
        get: () => ipcRenderer.invoke('TRAY:GET'),
        set: (key,value) => ipcRenderer.invoke('TRAY:SET', key, value),
        setPrevious: report => { void ipcRenderer.invoke('TRAY:PREVIOUS', report).catch(() => {}); }
    },
    updates: {
        whatsNewShown: () => ipcRenderer.invoke('APP:WHATS_NEW_SHOWN'),
        releaseNotes: () => ipcRenderer.invoke('APP:RELEASE_NOTES'),
        check: () => ipcRenderer.invoke('APP:CHECK_UPDATES'),
        respond: (version, action) => ipcRenderer.invoke('APP:UPDATE_RESPONSE', { version, action })
    },
    onUpdateNotice: callback => {
        ipcRenderer.on('UI:UPDATE_NOTICE', (_event, notice) => callback(notice));
    },
    discord: {
        getStatus: () => ipcRenderer.invoke('DISCORD:GET_STATUS'),
        setEnabled: enabled => ipcRenderer.invoke('DISCORD:SET_ENABLED', enabled),
        reportPlayback: report => { void ipcRenderer.invoke('DISCORD:PLAYBACK', report).catch(() => {}); },
        onStatus: callback => {
            const handler = (_event, status) => callback(status);
            ipcRenderer.on('UI:DISCORD_STATUS', handler);
            return () => ipcRenderer.removeListener('UI:DISCORD_STATUS', handler);
        }
    },

    notifications: {
        getEnabled: () => ipcRenderer.invoke('NOTIFICATIONS:GET_ENABLED'),
        setEnabled: enabled => ipcRenderer.invoke('NOTIFICATIONS:SET_ENABLED', enabled),
        reportPlayback: report => { void ipcRenderer.invoke('NOTIFICATIONS:PLAYBACK', report).catch(() => {}); }
    },

    shortcuts: {
        get: () => ipcRenderer.invoke('SHORTCUTS:GET'),
        record: action => ipcRenderer.invoke('SHORTCUTS:RECORD', action),
        capture: (action, input) => ipcRenderer.invoke('SHORTCUTS:CAPTURE', { action, input }),
        clear: action => ipcRenderer.invoke('SHORTCUTS:CLEAR', action),
        setBackground: enabled => ipcRenderer.invoke('SHORTCUTS:SET_BACKGROUND', enabled),
        onSettings: callback => {
            ipcRenderer.on('UI:SHORTCUT_SETTINGS', (_event, settings) => callback(settings));
        },
        onAction: callback => {
            ipcRenderer.on('UI:PLAYBACK_SHORTCUT', (_event, action) => callback(action));
        }
    },

    settings: {
        afterPlayback: value => ipcRenderer.invoke('SETTINGS:AFTER_PLAYBACK', value),
        getVolume: () => ipcRenderer.invoke('SETTINGS:GET_VOLUME'),
        getNormalizeVolume: () => ipcRenderer.invoke('SETTINGS:GET_NORMALIZE_VOLUME'),
        setNormalizeVolume: enabled => ipcRenderer.invoke('SETTINGS:SET_NORMALIZE_VOLUME', enabled),
        saveVolume: volume => ipcRenderer.invoke('SETTINGS:SAVE_VOLUME', volume),
        getLegacyMiniplayer: () => ipcRenderer.invoke('SETTINGS:GET_LEGACY_MINIPLAYER'),
        setLegacyMiniplayer: enabled => ipcRenderer.invoke('SETTINGS:SET_LEGACY_MINIPLAYER', enabled)
    },

    // ========================================
    // Authentication
    // ========================================
    auth: {
        login: (username, password) => ipcRenderer.invoke('AUTH:LOGIN', { username, password }),
        retrySave: () => ipcRenderer.invoke('AUTH:RETRY_SAVE'),
        logout: () => ipcRenderer.invoke('AUTH:LOGOUT')
    },

    // ========================================
    // Player Controls
    // ========================================
    player: {
        toggle: () => ipcRenderer.invoke('PLAYER:CMD', { action: 'toggle' }),
        play: () => ipcRenderer.invoke('PLAYER:CMD', { action: 'play' }),
        pause: (position) => ipcRenderer.invoke('PLAYER:CMD', { action: 'pause', value: position }),
        next: (expectedTrack) => ipcRenderer.invoke('PLAYER:CMD', { action: 'next', value: expectedTrack }),
        prepareMix: expected => ipcRenderer.invoke('PLAYER:PREPARE_MIX', expected),
        mixBuffer: (id, ready) => ipcRenderer.invoke('PLAYER:MIX_BUFFER', id, ready).catch(() => false),
        heard: expected => ipcRenderer.invoke('PLAYER:HEARD', expected).catch(() => null),
        shuffleHistory: (session, rows) => ipcRenderer.invoke('PLAYER:SHUFFLE_HISTORY', session, rows),
        recoverAudio: (expectedTrack) => ipcRenderer.invoke('PLAYER:RECOVER_AUDIO', expectedTrack),
        prev: (position) => ipcRenderer.invoke('PLAYER:CMD', { action: 'prev', value: position }),
        replayCurrent: position => ipcRenderer.invoke('PLAYER:CMD', { action: 'replayCurrent', value: position }),
        prepareReplay: (token, expected) => ipcRenderer.invoke('PLAYER:PREPARE_REPLAY', token, expected),
        replay: id => ipcRenderer.invoke('PLAYER:REPLAY', id),
        catalogEvent: report => ipcRenderer.invoke('PLAYER:CATALOG_EVENT', report),
        seek: (seconds) => ipcRenderer.invoke('PLAYER:CMD', { action: 'seek', value: seconds }),
        setVolume: (value) => ipcRenderer.invoke('PLAYER:CMD', { action: 'volume', value }),
        shuffle: () => ipcRenderer.invoke('PLAYER:CMD', { action: 'shuffle' }),
        repeat: () => ipcRenderer.invoke('PLAYER:CMD', { action: 'repeat' }),
        // trackToken is optional: omit it for the current song, pass it for a Recently Played song.
        thumbUp: (trackToken) => ipcRenderer.invoke('PLAYER:CMD', { action: 'thumbUp', value: trackToken }),
        thumbDown: (trackToken) => ipcRenderer.invoke('PLAYER:CMD', { action: 'thumbDown', value: trackToken }),
        undoFeedback: (trackToken) => ipcRenderer.invoke('PLAYER:UNDO_FEEDBACK', { trackToken }),
        getMoreTracks: () => ipcRenderer.invoke('PLAYER:GET_MORE_TRACKS'),
        getStationModes: (stationId) => ipcRenderer.invoke('PLAYER:GET_STATION_MODES', { stationId }),
        setStationMode: (stationId, modeId) => ipcRenderer.invoke('PLAYER:SET_STATION_MODE', { stationId, modeId }),
        resolveStreamConflict: (promptId, takeOver) => ipcRenderer.invoke('PLAYER:RESOLVE_STREAM_CONFLICT', { promptId, takeOver })
    },

    // ========================================
    // Content/Navigation
    // ========================================
    content: {
        getStations: () => ipcRenderer.invoke('APP:INIT'),
        playItem: (item) => ipcRenderer.invoke('NAV:PLAY_URI', { uri: `${item.type}:${item.id}`, ...item }),
        queue: (action, item) => ipcRenderer.invoke('CONTENT:QUEUE', action, item),
        getMix: () => ipcRenderer.invoke('MIX:GET'),
        importMix: () => ipcRenderer.invoke('MIX:IMPORT'),
        saveMix: options => ipcRenderer.invoke('MIX:SAVE', options),
        playShuffle: continuePreset => ipcRenderer.invoke('CONTENT:PLAY_SHUFFLE', continuePreset),
        playLastShuffle: () => ipcRenderer.invoke('CONTENT:PLAY_LAST_SHUFFLE'),
        playingArtists: trackToken => ipcRenderer.invoke('CONTENT:PLAYING_ARTISTS', trackToken),
        recentArtists: ref => ipcRenderer.invoke('CONTENT:RECENT_ARTISTS', ref),
        findArtists: query => ipcRenderer.invoke('CONTENT:FIND_ARTISTS', query),
        artist: id => ipcRenderer.invoke('CONTENT:CATALOG_ARTIST', id),
        album: id => ipcRenderer.invoke('CONTENT:CATALOG_ALBUM', id),
        playAlbum: ({ albumId, startIndex = 0, shuffle = false, trackId, repeat = false }) =>
            ipcRenderer.invoke('NAV:PLAY_URI', { uri: 'album:' + albumId, startIndex, shuffle, trackId, repeat }),
        playlist: id => ipcRenderer.invoke('CONTENT:CATALOG_PLAYLIST', id),
        cancelPlaylist: id => ipcRenderer.invoke('CONTENT:CANCEL_PLAYLIST', id),
        playPlaylist: ({ playlistId, revision, startIndex = 0, shuffle = false, trackId, repeat = false }) =>
            ipcRenderer.invoke('NAV:PLAY_URI', { uri: 'playlist:' + playlistId, revision, startIndex, shuffle, trackId, repeat }),
        repeatAlbum: (id, enabled) => ipcRenderer.invoke('CONTENT:REPEAT_ALBUM', id, enabled),
        search: (query) => ipcRenderer.invoke('CONTENT:SEARCH', query),
        removeStation: (id) => ipcRenderer.invoke('CONTENT:REMOVE_STATION', id),
        fetchLyrics: (artist, title, album, duration) => ipcRenderer.invoke('CONTENT:FETCH_LYRICS', artist, title, album, duration)
    },

    // ========================================
    // Window Controls
    // ========================================
    window: {
        toggleMini: () => ipcRenderer.invoke('WINDOW:TOGGLE_MINI'),
        minimize: () => ipcRenderer.invoke('WINDOW:MINIMIZE'),
        maximize: () => ipcRenderer.invoke('WINDOW:MAXIMIZE'),
        close: () => ipcRenderer.invoke('WINDOW:CLOSE')
    },

    // ========================================
    // Event Listeners
    // ========================================
    onState: (callback) => {
        const handler = (event, state) => callback(state);
        ipcRenderer.on('UI:PLAYER_STATE', handler);
        return () => ipcRenderer.removeListener('UI:PLAYER_STATE', handler);
    },

    onCollection: (callback) => {
        const handler = (event, data) => callback(data);
        ipcRenderer.on('UI:COLLECTION_DATA', handler);
        return () => ipcRenderer.removeListener('UI:COLLECTION_DATA', handler);
    },

    onSearchResults: (callback) => {
        const handler = (event, data) => callback(data);
        ipcRenderer.on('UI:SEARCH_RESULTS', handler);
        return () => ipcRenderer.removeListener('UI:SEARCH_RESULTS', handler);
    },

    onLoading: (callback) => {
        const handler = (event, data) => callback(data);
        ipcRenderer.on('UI:LOADING', handler);
        return () => ipcRenderer.removeListener('UI:LOADING', handler);
    },

    onLoginStatus: (callback) => {
        const handler = (event, status) => callback(status);
        ipcRenderer.on('UI:LOGIN_STATUS', handler);
        return () => ipcRenderer.removeListener('UI:LOGIN_STATUS', handler);
    },

    onMiniMode: (callback) => {
        const handler = (event, data) => callback(data);
        ipcRenderer.on('UI:MINI_MODE', handler);
        return () => ipcRenderer.removeListener('UI:MINI_MODE', handler);
    },

    onError: (callback) => {
        const handler = (event, data) => callback(data);
        ipcRenderer.on('UI:ERROR', handler);
        return () => ipcRenderer.removeListener('UI:ERROR', handler);
    }
});
