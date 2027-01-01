/**
 * Panedora - Main Process
 * Direct API-based architecture (no hidden browser)
 */

const { app, BrowserWindow, ipcMain, screen, shell, net, powerMonitor, globalShortcut, Notification, nativeImage } = require('electron');
const path = require('path');
const os = require('node:os');
// A positive, effectively unbounded dimension also works with macOS window constraints.
const MAX_WINDOW_DIMENSION = Math.floor(0x7fffffff / 10);
const FULL_MIN_WIDTH = 900;
const FULL_MIN_HEIGHT = 600;
// The classic mini player: 12px margins around a 256px cover need 280px of width.
const CLASSIC_MINI_WIDTH = 280;
// Cover, song details, progress, controls and button row with 12px margins need exactly 500px.
const CLASSIC_MINI_HEIGHT = 500;
const WIDE_MINI_MIN_WIDTH = 540;
const WIDE_MINI_MAX_WIDTH = 900;
const COMPACT_MINI_HEIGHT = 72;

// Disable GPU caching to prevent 'Access is denied' cache_util_win errors on Windows startup
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');
app.commandLine.appendSwitch('disable-gpu-disk-cache');

const PandoraAPI = require('./pandora-api');
const { artistCredits } = require('./pandora-catalog');
const SmartShuffle = require('./smart-shuffle');
const config = require('./config');
const { createLyricsLookup } = require('./lyrics');
const { KeyboardShortcuts } = require('./keyboard-shortcuts');
const { PandoraVerification } = require('./pandora-verification');
const verification = new PandoraVerification();
const { UpdateChecker, DOWNLOAD_URL, parseVersion } = require('./update-checker');
const { DiscordPresence } = require('./discord-presence');
const { SongNotifications, canShowSongNotification } = require('./song-notifications');
const { Diagnostics, ShuffleModeTrace } = require('./diagnostics');
const { LibrarySync } = require('./library-sync');
const { addedTime } = require('./library-reader');
const discordConfig = require('./discord-config.json');

let uiWindow = null;
let desktopTray = null;
let api = null;
let updateChecker = null;
let updateResponsePending = false;
let whatsNew = null;
let discordPresence = null;
let songNotifications = null;
let keyboardShortcuts = null;
let diagnostics = null;

const APPEARANCE_STATUSES = new Set(['saved', 'missing', 'invalid', 'unavailable']);
const RENDERER_EXIT_REASONS = new Set(['clean-exit', 'abnormal-exit', 'killed', 'crashed', 'oom', 'launch-failed', 'integrity-failure']);
const MY_STATION_MODE_ID = 0;
// A saved preference is a name. Resolve Pandora's actual mode ID on each station.
const MIX_TUNES = new Set(['Discovery', 'Deep Cuts', 'Newly Released', 'Crowd Faves', 'Artist Only', 'Energy Boost', 'Relax']);
// Both switches control reporting only. Each local mix owns its preload setting.
const tracePreload = process.argv.includes('--preload-station-mode');
const shuffleTrace = tracePreload || process.argv.includes('--shuffle-diagnostics') ?
    new ShuffleModeTrace(MIX_TUNES, tracePreload) : null;
// Opt in to an announcement by setting its release version, e.g. '3.0.0'.
// Leave null for releases that only use GitHub release notes.
const WHATS_NEW_RELEASE_VERSION = null;

// Current state
let currentStations = [];
let stationReadRevision = 0;
const pendingStationRemovals = new Set();
let accountRevision = 0;
let library = null;
let playlistLookup = null;
// Fullscreen can open its own Library while the sidebar view is detached.
const browsedPlaylists = new Map();
let pendingLogout = null;
let signedOut = false;
let signOutUnsaved = false;
let currentStation = null;
let activeMix = null;
let mixWakeTimer;
const recentSongs = new SmartShuffle.RecentSongs(app.isPackaged ? null :
    selection => sendToUI('UI:SHUFFLE_PICK', selection),
    shuffleTrace && !tracePreload ? (choices, picked, smart) => shuffleTrace.selection(choices, picked, smart) : null);
let historySession = null;
let mixPreparation = null;
let mixReplacement = null;
// A sent mode change can outlive playback. Only the same account reading
// this station waits for it, and only until the mode request settles.
const pendingStationModes = new Map();
let preparationId = 0;
const MAX_MIX_PRELOAD_MS = 10 * 60 * 1000;
let catalogSession = null;
let catalogSelectionSource = null;
const songQueue = [];
let queueAdvance = null;
let pendingSelection = null;
let unresolvedEnd = null;
let selectionRevision = 0;
let searchRevision = 0;
let currentPlaylist = [];
let currentTrackIndex = 0;
let songHistory = []; // Track played songs for history display
// Tokens can repeat. Associate credits with a specific play, independently
// of replay rights, without retaining the stream or sending it to the UI.
const historyArtists = new WeakMap();
let nextArtistRef = 0;
// Only live radio history owns replay sources. Never put audio URLs into history
// rows, saved History, the queue or the renderer's regular state snapshot.
const replaySources = new WeakMap();
let pendingReplay = null;
let replaySequence = 0;
// Each successful Previous moves its target to the end of Recently Played.
// Step past the displaced songs on successive presses (C → B → A).
let stationBackSteps = 0;
let isMiniPlayer = false;
let savedBounds = null; // Save window position/size before entering mini mode
let classicMiniActive = false; // True while the classic mini player is the open window
let miniBoundsTimer = null;
let miniPlayerDragging = false;
let savedMaximumSize = null;
let playlistRefill = null;
let streamReclaimed = false;
let isPaused = false; // Track pause state so we don't force-play on state updates
let playbackGeneration = 0;
let streamPrompt = null;
let nextStreamPromptId = 0;
let pauseRevision = 0;
let resumeOperation = null;
const deferredStationStarts = new WeakSet();
let skipOperation = null;
let audioRecovery = null;
let stationLoading = false;
let stationModes = emptyStationModes();
let stationModesRead = null;
let stationModeChange = null;
let tuningSource = null;

function emptyStationModes() {
    return { status: 'idle', available: false, modes: [], currentModeId: null, error: null };
}

function resetStationModes() {
    stationModes = emptyStationModes();
    stationModesRead = null;
    stationModeChange = null;
    tuningSource = null;
}

// ============================================================================
// Window Creation
// ============================================================================

// Standalone AppImages may have no launcher for the compositor to look up.
const LINUX_WINDOW_ICON = process.platform === 'linux' ? path.join(__dirname, 'assets', 'icon-256.png') : undefined;

function createUIWindow() {
    uiWindow = new BrowserWindow({
        width: 1200,
        height: 800,
        minWidth: FULL_MIN_WIDTH,
        minHeight: FULL_MIN_HEIGHT,
        frame: false,
        transparent: true,
        backgroundColor: '#00000000', // MUST be transparent to allow CSS transparency
        icon: process.platform === 'win32' ? path.join(__dirname, 'assets', 'icon.ico') : LINUX_WINDOW_ICON,
        webPreferences: {
            preload: path.join(__dirname, 'preload-ui.js'),
            contextIsolation: true,
            nodeIntegration: false
        }
    });

    keyboardShortcuts = new KeyboardShortcuts({
        globalShortcut,
        saved: config.getKeyboardShortcuts(),
        save: config.setKeyboardShortcuts,
        execute: action => sendToUI('UI:PLAYBACK_SHORTCUT', action),
        update: settings => {
            if (!uiWindow || uiWindow.isDestroyed()) return;
            uiWindow.webContents.setIgnoreMenuShortcuts(settings.recording !== null);
            sendToUI('UI:SHORTCUT_SETTINGS', settings);
        }
    });
    uiWindow.webContents.on('before-input-event', (event, input) => {
        // The focused page records DOM keydown/keyup events. Keep native
        // interception for running shortcuts outside the recorder.
        if (!keyboardShortcuts?.recording) keyboardShortcuts?.handleInput(event, input);
    });
    uiWindow.on('blur', () => keyboardShortcuts?.record(null));
    uiWindow.on('focus', () => {
        songNotifications?.invalidate();
        if (app.isPackaged) void updateChecker?.check();
    });

    if (process.argv.includes('--dev')) {
        uiWindow.webContents.openDevTools();
    }

    uiWindow.on('move', scheduleMiniBoundsSave);
    uiWindow.on('resize', scheduleMiniBoundsSave);
    uiWindow.on('close', saveMiniBoundsNow);
    if (process.platform === 'win32') {
        uiWindow.on('session-end', () => diagnostics?.close());
        // Windows supplies an end-of-drag event. Wait for release so dragging
        // across monitors never gets interrupted by the screen-edge correction.
        uiWindow.on('will-move', beginMiniPlayerMove);
        uiWindow.on('moved', endMiniPlayerMove);
    }

    uiWindow.on('closed', () => {
        closeLibrary();
        keyboardShortcuts?.dispose();
        keyboardShortcuts = null;
        isMiniPlayer = false;
        classicMiniActive = false;
        miniPlayerDragging = false;
        clearTimeout(miniBoundsTimer);
        miniBoundsTimer = null;
        cancelMixPreparation();
        playbackGeneration++;
        selectionRevision++;
        releaseSelection();
        discordPresence?.setPlayerState(null);
        songNotifications?.dispose();
        cancelStreamPrompt();
        verification.cancel();
        uiWindow = null;
    });
    for (const event of ['did-start-loading', 'render-process-gone']) {
        uiWindow.webContents.on(event, () => {
            closeLibrary();
            keyboardShortcuts?.record(null);
            cancelStreamPrompt();
            discordPresence?.invalidatePlayback();
            songNotifications?.invalidate();
        });
    }
    uiWindow.webContents.on('did-start-loading', () => diagnostics?.record('Window started loading'));
    uiWindow.webContents.on('render-process-gone', (_event, details) => diagnostics?.record('Renderer exited', {
        reason: RENDERER_EXIT_REASONS.has(details.reason) ? details.reason : 'unknown',
        exitCode: details.exitCode
    }));
    uiWindow.webContents.on('unresponsive', () => diagnostics?.record('Window became unresponsive'));
    uiWindow.webContents.on('responsive', () => diagnostics?.record('Window recovered'));
    const { SystemTray } = require('./system-tray');
    desktopTray = new SystemTray({
        electron:require('electron'), window:uiWindow, config,
        onFailure: (setting, reason) => diagnostics?.record('Startup or tray setting failed', { setting, reason }),
        execute:action => sendToUI('UI:PLAYBACK_SHORTCUT', action),
        toggleMini:() => { if (!isMiniPlayer && !uiWindow.isFullScreen()) toggleMiniPlayer(); }
    });
    uiWindow.loadFile(path.join(__dirname, 'index.html'));
}

// ============================================================================
// Mini Player Toggle
// ============================================================================

// ----------------------------------------------------------------------------
// Mini players: stay on screen and remember each layout independently
// ----------------------------------------------------------------------------

// Negative coordinates are valid on monitors left of or above the primary.
// A narrower work area after a scale change can also require a smaller width.
function fitBoundsToScreen(bounds, full = false) {
    const area = screen.getDisplayMatching(bounds).workArea;
    // Preserve intentional positioning, including windows straddling displays.
    // If the old display disappeared, put the title bar back within reach.
    if (full) {
        // Allow room to drag beside the three 46px buttons on the 32px title bar.
        const overlap = Math.min(bounds.x + bounds.width, area.x + area.width) - Math.max(bounds.x, area.x);
        if (overlap >= 180 && bounds.y >= area.y - 16 && bounds.y <= area.y + area.height - 16) return bounds;
    }
    const width = Math.min(bounds.width, Math.max(full ? FULL_MIN_WIDTH : WIDE_MINI_MIN_WIDTH, area.width));
    const height = full ? Math.min(bounds.height, Math.max(FULL_MIN_HEIGHT, area.height)) : bounds.height;
    return {
        x: Math.min(Math.max(bounds.x, area.x), Math.max(area.x, area.x + area.width - width)),
        y: Math.min(Math.max(bounds.y, area.y), Math.max(area.y, area.y + area.height - height)),
        width, height
    };
}

function keepMiniPlayerOnScreen() {
    if (!isMiniPlayer || !uiWindow || uiWindow.isDestroyed()) return null;
    const bounds = uiWindow.getBounds();
    const fitted = fitBoundsToScreen(bounds);
    if (fitted.x !== bounds.x || fitted.y !== bounds.y || fitted.width !== bounds.width) uiWindow.setBounds(fitted);
    return fitted;
}

function saveMiniBoundsNow() {
    clearTimeout(miniBoundsTimer);
    miniBoundsTimer = null;
    const bounds = keepMiniPlayerOnScreen();
    // setBounds may emit another move event. There is no further correction to
    // schedule after this one; the next user move will start its own timer.
    clearTimeout(miniBoundsTimer);
    miniBoundsTimer = null;
    if (!bounds) return;
    if (classicMiniActive) config.setClassicMiniBounds(bounds);
    else config.setWideMiniBounds(bounds);
}

// Moving or resizing fires a stream of events; save once things settle.
function scheduleMiniBoundsSave() {
    if (!isMiniPlayer || miniPlayerDragging) return;
    clearTimeout(miniBoundsTimer);
    miniBoundsTimer = setTimeout(saveMiniBoundsNow, 400);
}

function beginMiniPlayerMove() {
    if (!isMiniPlayer) return;
    miniPlayerDragging = true;
    clearTimeout(miniBoundsTimer);
    miniBoundsTimer = null;
}

function endMiniPlayerMove() {
    miniPlayerDragging = false;
    saveMiniBoundsNow();
}

function sendMiniPlayerMode() {
    const mode = { isMini: isMiniPlayer, legacy: classicMiniActive };
    sendToUI('UI:MINI_MODE', mode);
    return mode;
}

ipcMain.handle('WINDOW:TOGGLE_MINI', toggleMiniPlayer);
function toggleMiniPlayer() {
    if (!uiWindow) return { isMini: false };
    keyboardShortcuts?.record(null);

    saveMiniBoundsNow();
    miniPlayerDragging = false;
    isMiniPlayer = !isMiniPlayer;
    // Decided once per entry so the layout and window size always agree.
    const legacy = isMiniPlayer && config.getLegacyMiniplayer();

    if (isMiniPlayer) {
        // Save current bounds before shrinking
        savedBounds = uiWindow.getBounds();
        savedMaximumSize = uiWindow.getMaximumSize();
        uiWindow.setMenuBarVisibility(false);
        uiWindow.setAutoHideMenuBar(true);
        if (legacy) {
            // Keep the artwork and controls together at the designed compact size.
            // The first time it opens from the full player's top-left corner.
            uiWindow.setMinimumSize(CLASSIC_MINI_WIDTH, CLASSIC_MINI_HEIGHT);
            uiWindow.setMaximumSize(CLASSIC_MINI_WIDTH, CLASSIC_MINI_HEIGHT);
            const remembered = config.getClassicMiniBounds();
            uiWindow.setBounds(fitBoundsToScreen({
                ...(remembered || savedBounds), width: CLASSIC_MINI_WIDTH, height: CLASSIC_MINI_HEIGHT
            }));
            classicMiniActive = true;
        } else {
            uiWindow.setMinimumSize(WIDE_MINI_MIN_WIDTH, COMPACT_MINI_HEIGHT);
            uiWindow.setMaximumSize(WIDE_MINI_MAX_WIDTH, COMPACT_MINI_HEIGHT);
            const remembered = config.getWideMiniBounds();
            if (remembered) {
                const width = Math.max(WIDE_MINI_MIN_WIDTH, Math.min(WIDE_MINI_MAX_WIDTH, remembered.width));
                uiWindow.setBounds(fitBoundsToScreen({ ...remembered, width, height: COMPACT_MINI_HEIGHT }));
            } else {
                uiWindow.setSize(WIDE_MINI_MIN_WIDTH, COMPACT_MINI_HEIGHT);
            }
        }
        // Use 'screen-saver' level to stay on top of fullscreen borderless games
        uiWindow.setAlwaysOnTop(true, 'screen-saver');
        // Equal min/max dimensions lock the classic player. Keep native resize
        // handling enabled: disabling it makes Electron rewrite the constraints
        // on programmatic size changes (including restoring window positions).
        uiWindow.setResizable(true);
        keepMiniPlayerOnScreen();
    } else {
        classicMiniActive = false;
        // Restore saved bounds
        uiWindow.setAlwaysOnTop(false);
        uiWindow.setResizable(true);
        uiWindow.setMenuBarVisibility(true);
        uiWindow.setAutoHideMenuBar(false);
        uiWindow.setMaximumSize(...savedMaximumSize.map(size => size || MAX_WINDOW_DIMENSION));
        uiWindow.setMinimumSize(FULL_MIN_WIDTH, FULL_MIN_HEIGHT);
        if (savedBounds) {
            uiWindow.setBounds(fitBoundsToScreen(savedBounds, true));
        } else {
            uiWindow.setSize(1200, 800);
        }
    }

    // Notify the renderer about the mode change
    return sendMiniPlayerMode();
}

// Window control handlers for custom title bar
ipcMain.handle('WINDOW:MINIMIZE', () => {
    if (!uiWindow) return;
    if (desktopTray) desktopTray.minimize();
    else uiWindow.minimize();
});
ipcMain.handle('WINDOW:MAXIMIZE', () => {
    if (!uiWindow) return;
    if (uiWindow.isMaximized()) uiWindow.unmaximize();
    else uiWindow.maximize();
});
ipcMain.handle('WINDOW:CLOSE', () => { if (uiWindow) uiWindow.close(); });

// ============================================================================
// Send data to UI
// ============================================================================

function sendToUI(channel, data) {
    if (uiWindow && !uiWindow.isDestroyed()) {
        uiWindow.webContents.send(channel, data);
    }
}

function resetShuffleHistory() {
    shuffleTrace?.clear();
    historySession?.finish();
    historySession = null;
    recentSongs.clear();
}

function sendLoginStatus(isLoggedIn, account) {
    closeLibrary();
    signedOut = !isLoggedIn;
    pendingReplay = null;
    cancelMixPreparation();
    resetShuffleHistory();
    accountRevision++;
    confirmedRatings.length = 0;
    currentStations = [];
    pendingStationRemovals.clear();
    if (!isLoggedIn) {
        releaseSelection();
        unresolvedEnd = null;
        songQueue.length = 0;
        queueAdvance = null;
        desktopTray?.update({});
        discordPresence?.setPlayerState(null);
        songNotifications?.dispose();
    }
    const status = { isLoggedIn };
    if (isLoggedIn) {
        signOutUnsaved = false;
        if (config.hasUnsavedProfile?.()) status.profileUnsaved = true;
        status.appVersion = app.getVersion();
        // The development preview simulates an upgrade on an empty profile.
        status.defaultHomeLayout = !app.isPackaged && whatsNew?.pending ? 'classic' : config.getDefaultHomeLayout();
    } else {
        if (signOutUnsaved) status.signOutUnsaved = true;
        if (config.profileDamaged?.()) status.profileDamaged = true;
    }
    if (isLoggedIn && api?.hasPremiumAccess?.()) status.premium = true;
    if (isLoggedIn && whatsNew) status.whatsNew = { ...whatsNew };
    if (isLoggedIn && account) {
        status.historyKey = require('node:crypto').createHash('sha256')
            .update(String(account).trim().toLowerCase()).digest('hex');
        status.historySession = accountRevision;
        // Read IndexedDB in parallel with the station list. A slow or unavailable
        // archive must never hold up playback indefinitely.
        const { promise, resolve } = Promise.withResolvers();
        const timer = setTimeout(resolve, 1000);
        timer.unref?.();
        historySession = { id: accountRevision, accountKey: status.historyKey, ready: promise,
            finish() { clearTimeout(timer); resolve(); } };
    }
    sendToUI('UI:LOGIN_STATUS', status);
}

function sendPlayerState(state) {
    desktopTray?.update(state);
    discordPresence?.setPlayerState(state);
    sendToUI('UI:PLAYER_STATE', state);
}

function isShuffleStation(station) {
    return station?.isShuffle === true || station?.isQuickMix === true ||
        station?.stationType === 'QUICKMIX' ||
        ['Shuffle', 'QuickMix', 'Shuffle Stations'].includes(station?.name);
}

function sendStations(stations) {
    // Transform to match expected format
    const formatted = stations.map(s => ({
        id: s.stationId,
        stationId: s.stationId,
        name: s.name,
        isShuffle: isShuffleStation(s),
        ...(isShuffleStation(s) && Array.isArray(s.shuffleStationIds) ? { shuffleStationIds: s.shuffleStationIds } : {}),
        canShuffleStation: s.canShuffleStation !== false,
        type: 'station',
        image: PandoraAPI.getHighResArt(s.art),
        // Playback changes recency on Home but must never move a collected station.
        addedTime: addedTime(s.addedTime) ?? addedTime(s.dateCreated?.time ?? s.dateCreated),
        lastUpdated: s.lastPlayed || s.lastUpdated || s.dateCreated
    }));
    const ranks = new Map(config.homeStationOrder(formatted).map((id, i) => [id, i]));
    for (const station of formatted) station.homeIndex = ranks.get(station.id);
    sendToUI('UI:COLLECTION_DATA', formatted);
}

function getCurrentState() {
    const track = currentPlaylist[currentTrackIndex];
    const album = catalogSession?.selection.album ? catalogSession.selection : null;
    const currentFeedback = feedbackForTrack(track);
    const trackEnded = !!catalogSession?.finished || !!pendingTrackEnd();
    const canReplay = !trackEnded || !!api?.hasPremiumAccess?.();
    const mixPreload = activeMix?.smart?.preload;
    const upcoming = mixPreload && peekMixStation(activeMix);
    const preloadNextStation = !!upcoming && upcoming !== currentStation?.stationId;
    // Consecutive turns on one station use its existing playlist. A station
    // change gets its cover from the song selected by the mix preloader.
    const previewPlaylistArt = !activeMix || (mixPreload && !preloadNextStation);

    return {
        track: track?.songTitle || null,
        catalogId: SmartShuffle.recordingId(track),
        artist: track?.artistName || null,
        album: track?.albumTitle || null,
        stationName: currentStation?.name || null,
        stationId: currentStation?.stationId || null,
        playbackGeneration,
        onDemand: !!catalogSession,
        onDemandSource: catalogSession?.source ?? null,
        trackEnded,
        catalogCanSeek: !!track?.interactions?.includes('SEEK'),
        albumPlayback: !!album,
        albumId: album?.albumId ?? null,
        albumIndex: album ? album.slots?.[catalogSession.position] ?? catalogSession.position : null,
        albumShuffle: !!album?.shuffle,
        catalogCanPrevious: !!catalogSession && catalogSession.position > 0 && !!track?.interactions?.includes('PREVIOUS'),
        stationCanPrevious: !!previousStationSong(),
        canRestart: !!track && canReplay && (catalogSession ? !!track.interactions?.includes('SEEK') :
            SmartShuffle.isSong(track) && stationReplayRight(track) !== false),
        ...queueState(),
        isShuffle: !!activeMix || isShuffleStation(currentStation),
        shuffleMix: activeMix ? { name: activeMix.name, ids: activeMix.ids, all: activeMix.all,
            ...(activeMix.weights && { weights: activeMix.weights }),
            ...(activeMix.snoozes && { snoozes: activeMix.snoozes }),
            ...(shuffleTrace && { traceModes: true }),
            stationOrder: mixStationOrder(activeMix, stationLoading ? null : track?.replayStationId),
            canPreload: preloadNextStation && !activeMix.preloadBlocked,
            tuneMode: activeMix.tuneMode, ...SmartShuffle.options(activeMix.smart) } : null,
        stationLoading,
        audioRecovery: audioRecovery?.generation === playbackGeneration,
        stationModes: { ...stationModes, changing: stationModeChange?.generation === playbackGeneration },
        coverArt: PandoraAPI.getHighResArt(track?.albumArt),
        coverArtSources: PandoraAPI.getArtUrls(track?.albumArt),
        upcomingArtwork: stationLoading || streamReclaimed || !previewPlaylistArt ? [] : currentPlaylist
            .slice(currentTrackIndex + 1, currentTrackIndex + 3)
            .map(next => PandoraAPI.getArtUrls(next.albumArt)).filter(sources => sources.length),
        time: 0, // UI will track via audio element
        duration: track?.trackLength || 0,
        isPlaying: !!(track?.audioURL) && !isPaused && !streamReclaimed,
        trackToken: track?.trackToken || null,
        audioURL: streamReclaimed ? null : track?.audioURL || null,
        streamBlocked: streamReclaimed,
        streamPrompt: streamPrompt?.generation === playbackGeneration
            ? { id: streamPrompt.id, pending: !streamPrompt.resolveChoice } : null,
        feedback: currentFeedback, // Send current feedback to UI
        trackIndex: catalogSession?.position ?? currentTrackIndex,
        playlistLength: catalogSession?.selection.ids.length ?? currentPlaylist.length,
        // Recently played excludes the current song in the renderer.
        history: recentHistory(track).map(item => {
            const replay = replayKind(item);
            return replay ? { ...item, replay } : item;
        })
    };
}

function recentHistory(track) {
    return songHistory.slice(track && songHistory.at(-1)?.trackToken === track.trackToken ? -21 : -20);
}

function previousStationSong() {
    const track = currentPlaylist[currentTrackIndex];
    if (!currentStation || catalogSession || !SmartShuffle.isSong(track) ||
        songHistory.at(-1)?.trackToken !== track.trackToken) return;
    // Only the adjacent song is a candidate. Never jump over a restricted
    // recording or use Premium on-demand playback as a fallback.
    const item = recentHistory(track).at(-2 - stationBackSteps);
    if (item && replayKind(item) === 'station') return item;
}

// The radio playlist uses rights. Some playback items expose interactions.
// An omitted field preserves seeking the current song, never grants a past replay.
function stationReplayRight(track) {
    if (track.allowReplay === false || track.replayRequiresReward === true) return false;
    if (Array.isArray(track.rights)) {
        return track.rights.includes('allowReplay') && !track.rights.includes('replayRequiresReward');
    }
    if (Array.isArray(track.interactions)) return track.interactions.includes('REPLAY');
    return undefined;
}

// A replay can come from a different station than the one we will resume.
function reportStationPause(track, prepared = false) {
    const stationId = track?.replayStationId ?? currentStation.stationId;
    if (!prepared) return api.playbackPaused(stationId, track?.trackToken);

    // A best-effort pause report must leave time to verify the next station's
    // mode before the buffered audio expires. Cancel the outgoing request too.
    const controller = new AbortController();
    let timer;
    const deadline = new Promise(resolve => {
        timer = setTimeout(() => {
            controller.abort();
            resolve(false);
        }, 2000);
    });
    return Promise.race([api.playbackPaused(stationId, track?.trackToken, controller.signal), deadline])
        .finally(() => clearTimeout(timer));
}

// A pause during a handoff can load the next song without starting it.
// Track the playlist entry because Pandora may reuse a token on a refill.
function reportStationStart(track) {
    if (!track?.trackToken) return;
    if (isPaused) {
        deferredStationStarts.add(track);
        return;
    }
    deferredStationStarts.delete(track);
    if (activeMix && activeMix.currentId === currentStation.stationId) activeMix.turnStarted = true;
    api.trackStarted(currentStation.stationId, track.trackToken);
}

function replayKind(item) {
    if (!item.trackToken || item.trackToken === currentPlaylist[currentTrackIndex]?.trackToken) return;
    const source = replaySources.get(item);
    if (item.stationFeedback !== false) {
        if (!source || source.account !== accountRevision || Date.now() >= source.expires ||
            !stationReplayRight(source.track)) return;
        if (currentStation && !catalogSession) return 'station';
    }
    // On-demand selections always go through the existing Premium catalog checks.
    if (item.catalogId && api?.hasPremiumAccess?.()) return 'catalog';
}

function feedbackForTrack(track) {
    // REST playlists use rating; older playlist formats use songRating.
    const rating = Number(track?.rating ?? track?.songRating);
    if (rating === 1) return 'thumbUp';
    if (rating === -1) return 'thumbDown';
    return null;
}

function rememberTrack(track) {
    if (!track || songHistory[songHistory.length - 1]?.trackToken === track.trackToken) return;
    stationBackSteps = 0;
    const feedback = feedbackForTrack(track);
    songHistory.push({
        songTitle: track.songTitle,
        stationFeedback: !track.catalogId,
        stationId: track.stationId || currentStation?.stationId,
        catalogId: [track.catalogId, track.pandoraId, String(track.musicId).replace(/^S(\d+)$/, 'TR:$1')]
            .find(id => /^TR:\d+$/.test(id)) || null,
        duration: track.trackLength || 0,
        artistName: track.artistName,
        albumTitle: track.albumTitle,
        coverArt: PandoraAPI.getHighResArt(track.albumArt),
        coverArtSources: PandoraAPI.getArtUrls(track.albumArt),
        trackToken: track.trackToken,
        feedbackId: track.feedbackId || null,
        feedback: feedback === 'thumbUp' ? 'liked' : feedback === 'thumbDown' ? 'disliked' : null
    });
    if (SmartShuffle.isSong(track) && typeof track.artistName === 'string' && track.artistName.trim()) {
        const entry = songHistory.at(-1);
        entry.artistRef = ++nextArtistRef;
        historyArtists.set(entry, artistCredits([track]));
    }
    if (!catalogSession && currentStation && !track.catalogId && SmartShuffle.isSong(track) &&
        stationReplayRight(track) && /^https:\/\//i.test(track.audioURL)) {
        replaySources.set(songHistory.at(-1), { track, stationId: currentStation.stationId,
            account: accountRevision, expires: Date.now() + 60 * 60 * 1000 });
    }
    if (songHistory.length > 50) songHistory.shift();
}

function cancelStreamPrompt() {
    const prompt = streamPrompt;
    streamPrompt = null;
    prompt?.resolveChoice?.(false);
}

function showStreamConflict(stationId, generation = playbackGeneration) {
    if (generation !== playbackGeneration || currentStation?.stationId !== stationId) return Promise.resolve();
    cancelMixPreparation();
    streamReclaimed = true;
    isPaused = true;
    sendPlayerState(getCurrentState());
    if (streamPrompt) {
        if (streamPrompt.generation === generation) return streamPrompt.promise;
        cancelStreamPrompt();
    }
    if (!uiWindow || uiWindow.isDestroyed()) return Promise.resolve();

    const prompt = { id: ++nextStreamPromptId, generation };
    const choice = new Promise(resolve => { prompt.resolveChoice = resolve; });
    streamPrompt = prompt;
    prompt.promise = (async () => {
        try {
            const takeOver = await choice;
            if (!takeOver || streamPrompt !== prompt || generation !== playbackGeneration ||
                !uiWindow || uiWindow.isDestroyed()) return;

            const resumed = await api.playbackResumed(true);
            if (generation !== playbackGeneration) return;
            if (!resumed.success) {
                sendToUI('UI:ERROR', { message: resumed.error });
                return;
            }
            const result = await getStationPlaylist(stationId, generation, {
                start: true, pendingTurn: activeMix?.repeatTakeoverGeneration === generation
            });
            if (generation !== playbackGeneration) return;
            if (result.streamConflict || result.error || !result.tracks?.length) {
                sendToUI('UI:ERROR', { message: result.error || 'No tracks available. Please try playing the station again.' });
                return;
            }
            if (result.replacementStation) currentStation = result.replacementStation;
            // Discard playlist responses requested before this successful takeover.
            playbackGeneration++;
            playlistRefill = null;
            resetStationModes();
            currentPlaylist = result.tracks;
            recentSongs.prioritize(currentPlaylist, 0, activeMix?.smart);
            currentTrackIndex = 0;
            streamReclaimed = false;
            if (activeMix) {
                delete activeMix.preloadBlocked;
                delete activeMix.repeatTakeoverGeneration;
            }
            isPaused = false;
            rememberTrack(currentPlaylist[0]);
            reportStationStart(currentPlaylist[0]);
            sendPlayerState(getCurrentState());
        } catch (error) {
            if (generation === playbackGeneration) {
                sendToUI('UI:ERROR', { message: 'Could not switch playback to Panedora. Please try again.' });
            }
        } finally {
            if (streamPrompt === prompt) {
                streamPrompt = null;
                sendPlayerState(getCurrentState());
            }
        }
    })();
    sendPlayerState(getCurrentState());
    return prompt.promise;
}

ipcMain.handle('PLAYER:RESOLVE_STREAM_CONFLICT', (event, { promptId, takeOver } = {}) => {
    const prompt = streamPrompt;
    if (event.sender !== uiWindow?.webContents || !prompt?.resolveChoice ||
        prompt.id !== promptId || prompt.generation !== playbackGeneration || typeof takeOver !== 'boolean') {
        return { success: false };
    }
    const resolve = prompt.resolveChoice;
    prompt.resolveChoice = null;
    resolve(takeOver);
    sendPlayerState(getCurrentState());
    return { success: true };
});

function pendingTrackEnd() {
    // A station can advance several tracks without changing playbackGeneration.
    return unresolvedEnd?.generation === playbackGeneration && unresolvedEnd.index === currentTrackIndex
        ? unresolvedEnd.position : null;
}

function pendingRefillEnd() {
    return skipOperation?.generation === playbackGeneration && skipOperation.track === currentPlaylist[currentTrackIndex]
        ? skipOperation.ending : null;
}

function queueLookupEnd() {
    return queueAdvance?.generation === playbackGeneration && !queueAdvance.committed && queueAdvance.position.natural
        ? queueAdvance.position : null;
}

// A manual choice can be pending before the ending, or arrive while
// Next is still resolving a queued song or radio refill.
function selectionEnd() {
    const ending = pendingSelection?.ending;
    return ending && matchesCurrentTrack(ending) ? ending : pendingTrackEnd() ?? queueLookupEnd() ?? pendingRefillEnd();
}

function rememberTrackEnd(position) {
    // A pause or an on-demand selection can separate an actual ending
    // from the next radio draw, even beyond the lifetime of this process.
    if (activeMix) rememberRound(activeMix, true);
    unresolvedEnd = { generation: playbackGeneration, index: currentTrackIndex,
        position: { natural: true, elapsed: position.elapsed } };
}

function pauseAtTrackEnd(position) {
    rememberTrackEnd(position);
    isPaused = true;
    sendPlayerState({ ...getCurrentState(), pausePlayback: true });
}

function replayEndedStationTrack() {
    catalogSelectionSource = null;
    // Keep the refill for the next ending, but cancel its automatic advance.
    if (pendingRefillEnd()) skipOperation = null;
    unresolvedEnd = null;
    isPaused = false;
    sendPlayerState({ ...getCurrentState(), reloadAudio: true });
    return { success: true };
}

async function resumePlayer({ replayStation = false } = {}) {
    if (stationLoading) return { success: false };
    if (stationModeChange?.generation === playbackGeneration) {
        // The mode change owns loading and resuming its new song. A concurrent
        // Play must not resume the old song or race a second approval request.
        const changing = stationModeChange;
        await changing.promise;
        return { success: changing.generation === playbackGeneration && !streamReclaimed && !isPaused };
    }
    const ended = pendingTrackEnd();
    // An explicit Play or Replay also supersedes a manual Next started
    // while paused, before the late end arrived. Keep the refill itself.
    if (ended && skipOperation?.generation === playbackGeneration && !skipOperation.ending) skipOperation = null;
    if (!replayStation && songQueue.length && !streamReclaimed && api?.hasPremiumAccess?.() &&
        (ended || catalogSession?.finished || (!catalogSession && !currentStation))) {
        return { success: await playQueued(songQueue[0]) };
    }
    if (ended && catalogSession) return changeCatalogTrack('continue', ended);
    if (catalogSession) {
        if (!isPaused) return { success: true };
        return changeCatalogTrack(catalogSession.finished || catalogSession.needsRestart ? 'restart' : 'resume');
    }
    if (!currentStation) return { success: false, error: 'Select a station first.' };
    if (streamReclaimed) {
        await showStreamConflict(currentStation.stationId);
        return { success: !streamReclaimed && !isPaused };
    }
    const deferred = deferredStationStarts.has(currentPlaylist[currentTrackIndex]);
    if (activeMix && (deferred || (ended && !replayStation)) && !playableMixIds(activeMix).length) {
        sendToUI('UI:ERROR', { message:'No stations left in your local mix. Edit Shuffle Stations.' });
        return { success: false };
    }
    if (!currentPlaylist[currentTrackIndex]?.audioURL) {
        // A failed start can leave a station selected after its removal.
        // Follow the existing round in that case, including an empty mix.
        if (activeMix && !eligibleMixStation(activeMix, currentStation.stationId)) {
            await skipTrack();
        } else {
            await playStation(currentStation.stationId, null, activeMix);
        }
        return { success: !isPaused && !streamReclaimed };
    }
    if (!isPaused) return { success: true };
    if (resumeOperation?.generation === playbackGeneration && resumeOperation.index === currentTrackIndex &&
        resumeOperation.pauseRevision === pauseRevision) {
        // An explicit Replay can arrive either side of the same approval.
        if (replayStation) {
            if (resumeOperation.waitingForRefill) return replayEndedStationTrack();
            resumeOperation.replayStation = true;
        }
        return resumeOperation.promise;
    }
    const operation = { generation: playbackGeneration, index: currentTrackIndex, pauseRevision, replayStation };
    resumeOperation = operation;
    operation.promise = (async () => {
        try {
            const result = await api.playbackResumed(false);
            // A newer manual lookup may still fail. Keep the approved retry
            // unless that choice actually replaces this finished entry.
            while (result.success && (ended || pendingTrackEnd()) && operation.generation === playbackGeneration &&
                operation.pauseRevision === pauseRevision && pendingSelection?.revision === selectionRevision) {
                await pendingSelection.promise;
            }
            if (operation.generation !== playbackGeneration || streamReclaimed || resumeOperation !== operation) {
                return { success: false };
            }
            // Skip can start another song in this generation. Only a stream
            // conflict still applies to the whole station.
            if (operation.index !== currentTrackIndex && !result.streamConflict) return { success: false };
            // A later pause must win over a slow resume response.
            if (operation.pauseRevision !== pauseRevision) {
                if (result.success && isPaused && !streamReclaimed) {
                    await reportStationPause(currentPlaylist[currentTrackIndex]);
                }
                return { success: false };
            }
            if (result.streamConflict) {
                await showStreamConflict(currentStation.stationId, operation.generation);
                return { success: !streamReclaimed && !isPaused };
            }
            if (!result.success) {
                isPaused = true;
                sendPlayerState({ ...getCurrentState(), pausePlayback: true });
                sendToUI('UI:ERROR', { message: result.error });
                return result;
            }
            // A quick Play can reach us before the paused element's final
            // 'ended' event. Recheck the same entry after resume approval.
            const pendingEnd = pendingTrackEnd();
            if (ended || pendingEnd) {
                if ((ended && pendingEnd !== ended) || queueAdvance?.revision === selectionRevision) {
                    return { success: false };
                }
                if (operation.replayStation) return replayEndedStationTrack();
                if (canAdvanceQueue()) return { success: await playQueued(songQueue[0]) };
                // A second Pause must still be able to cancel the advance
                // while the finished entry waits for its station refill.
                operation.waitingForRefill = true;
                await skipTrack(false, pendingEnd);
                return { success: !isPaused && !streamReclaimed };
            }
            // Pause can leave the next station loaded but never started.
            // A removal during Pause or resume approval retires that turn.
            if (deferred && activeMix && !eligibleMixStation(activeMix, currentStation.stationId)) {
                await skipTrack();
                return { success: !isPaused && !streamReclaimed };
            }
            isPaused = false;
            catalogSelectionSource = null;
            if (deferred) reportStationStart(currentPlaylist[currentTrackIndex]);
            sendPlayerState({ ...getCurrentState(), resumePlayback: true });
            return { success: true };
        } finally {
            if (resumeOperation === operation) resumeOperation = null;
        }
    })();
    return operation.promise;
}

async function pausePlayer(position) {
    if (position?.trackToken && !matchesCurrentTrack(position)) return { success: false };
    cancelMixPreparation();
    pauseRevision++;
    if (pendingSelection) sendToUI('UI:LOADING', { isLoading: false });
    // If the audio ended during lookup, Play must continue from that end
    // immediately. A cancelled lookup may return long after the next Play.
    let ending = pendingSelection?.ending;
    if (ending && !matchesCurrentTrack(ending)) ending = null;
    releaseSelection();
    if (queueAdvance && !queueAdvance.committed) {
        ending = queueLookupEnd() ?? ending;
        queueAdvance = null;
    }
    // Pause cancels the advance, but leaves its refill available to Play.
    // Otherwise a quick resume may restart the ended source before the
    // next song arrives, or advance without reporting the new start.
    const refillEnd = pendingRefillEnd();
    if (refillEnd && !stationModeChange) {
        ending = refillEnd;
        skipOperation = null;
    }
    const wasPlaying = !isPaused && !streamReclaimed;
    isPaused = true;
    if (ending && wasPlaying) pauseAtTrackEnd(ending);
    const track = currentPlaylist[currentTrackIndex];
    if (wasPlaying && track?.trackToken) {
        // The renderer has already paused. Refresh the tray before notifying Pandora.
        desktopTray?.update(getCurrentState());
        if (catalogSession && !ending) await reportCatalogStop('pause', position?.elapsed);
        else if (currentStation) await reportStationPause(track);
    }
    return { success: true };
}

// ============================================================================
// API Actions
// ============================================================================

async function login(username, password) {
    closeLibrary();
    const result = await api.login(username, password);

    if (result.success) {
        sendLoginStatus(true, username);
        const session = accountRevision;
        const stations = loadStations();
        if (api.isAuthenticated?.() && session === accountRevision) {
            const premium = api.hasPremiumAccess();
            library = new LibrarySync({
                api, account: result.listenerId ? 'listener:' + result.listenerId : 'login:' + username.trim().toLowerCase(),
                directory: app.getPath('userData'),
                premium, listenerId: result.listenerId, isShuffleStation,
                onCollectionFailure: details => diagnostics?.record('Collection change unconfirmed', details),
                publish: data => {
                    if (session === accountRevision && !playbackBlocked()) sendToUI('UI:LIBRARY', { session, ...data });
                }
            });
            void library.open();
        }
        await stations;
    }
    // Don't sendLoginStatus(false) on failure — the UI already shows the
    // login form and will display the error inline without re-rendering.

    return result;
}

async function restoreSavedSession({ refreshSession = false, isCurrent = () => true } = {}) {
    if (signOutUnsaved) return { success: false };
    const account = accountRevision;
    const attempt = api.loginGeneration;
    const creds = await config.getCredentials();
    // A keychain prompt can outlive a logout, a manual login or a station switch.
    if (account !== accountRevision || attempt !== api.loginGeneration || !isCurrent()) {
        return { success: false, cancelled: true };
    }
    if (!creds?.email || !creds?.password) {
        // First launch and an explicit sign-out both lead to the normal login form.
        return { success: false };
    }

    if (!refreshSession) console.log('[Main] Signing in with saved credentials...');
    if (refreshSession) {
        // Keep the player mounted during a silent session renewal.
        const result = await api.login(creds.email, creds.password, { refreshSession, isCurrent });
        if (result.success && account === accountRevision && isCurrent() && library &&
            (api.hasPremiumAccess() !== library.premium || String(result.listenerId) !== String(library.listenerId))) {
            closeLibrary();
            sendToUI('UI:LIBRARY', { session: accountRevision, library: {},
                status: { unavailable: true, error: 'Your account changed. Sign in again to load your library.' } });
        }
        return result;
    }
    const result = await login(creds.email, creds.password);
    if (!result.success) {
        console.error('[Main] Saved-credential sign-in failed.');
    }
    return result;
}

async function loadStations(current = () => true, createdId = null) {
    const account = accountRevision;
    if (createdId != null) pendingStationRemovals.delete(createdId);
    // A newer read can follow a confirmed removal. Even if that newer
    // request fails, an older snapshot must not put the station back.
    const revision = ++stationReadRevision;
    const stations = await api.getStations();
    if (account !== accountRevision || revision !== stationReadRevision || !current()) return null;
    if (stations === null) {
        return null;
    }
    const rememberedShuffle = config.getRememberedShuffle();
    const shuffle = stations.find(station => isShuffleStation(station) ||
        (rememberedShuffle && station.stationId === rememberedShuffle.stationId));
    if (shuffle) {
        shuffle.isShuffle = true;
        const serverDate = shuffle.lastPlayed || shuffle.lastUpdated || shuffle.dateCreated;
        if (new Date(rememberedShuffle?.lastPlayed || 0) > new Date(serverDate || 0)) {
            shuffle.lastPlayed = rememberedShuffle.lastPlayed;
        }
        config.rememberShuffle(shuffle);
    } else if (rememberedShuffle) {
        stations.push(rememberedShuffle);
    }
    const localRecency = config.getStationRecency();
    for (const station of stations) {
        const localDate = localRecency[station.stationId];
        const serverTime = new Date(station.lastPlayed || station.lastUpdated || station.dateCreated || 0).getTime() || 0;
        if (new Date(localDate).getTime() > serverTime) station.lastPlayed = localDate;
    }
    // The collection can lag behind several successful removals. Keep each
    // out of Shuffle until Pandora omits it or the listener adds it again.
    if (pendingStationRemovals.size) {
        const listed = new Set(stations.map(station => station.stationId));
        for (const id of pendingStationRemovals) if (!listed.has(id)) pendingStationRemovals.delete(id);
    }
    publishStations(pendingStationRemovals.size
        ? stations.filter(station => !pendingStationRemovals.has(station.stationId)) : stations);
    return currentStations;
}

function publishStations(stations) {
    const couldSkip = catalogSession && canSkipCatalog(currentPlaylist[currentTrackIndex]);
    currentStations = stations;
    const resetMixPreload = activeMix && refreshMixOrder(activeMix);
    sendStations(currentStations);
    if (activeMix) sendToUI('UI:PLAYER_STATE', { shuffleMix: getCurrentState().shuffleMix, resetMixPreload });
    // The return station or the last member of a return mix may have disappeared.
    if (catalogSession && couldSkip !== canSkipCatalog(currentPlaylist[currentTrackIndex])) sendQueueState();
}

function refreshMixOrder(mix) {
    const previousNext = peekMixStation(mix);
    syncMixRounds(mix);
    if (mix !== activeMix) return false;
    const next = peekMixStation(mix);
    // Once a handoff starts, the preview is for the following turn. Its
    // removal cannot invalidate the audio already being handed to the player.
    const resetMixPreload = (!stationLoading && previousNext !== next) ||
        (!!mixPreparation && (!preparationCurrent(mixPreparation) || mixPreparation.stationId !== next));
    if (resetMixPreload) {
        cancelMixPreparation();
        delete mix.modeAttempt;
        delete mix.preloadReason;
    }
    return resetMixPreload;
}

function matchesCurrentTrack(expected) {
    // A radio refill can repeat a token in the same generation. Late media
    // events and replay decisions must stay with their original entry.
    return expected?.trackToken === currentPlaylist[currentTrackIndex]?.trackToken &&
        expected?.playbackGeneration === playbackGeneration &&
        (!!catalogSession || expected.trackIndex == null || expected.trackIndex === currentTrackIndex);
}

async function reportCatalogStop(action, elapsed, isCurrent) {
    const session = catalogSession;
    const track = currentPlaylist[currentTrackIndex];
    if (!session || session.finished || !track) return;
    if (Number.isFinite(elapsed)) session.elapsed = elapsed;
    try {
        await api.catalog.event(session.selection, track, action, session.elapsed, isCurrent ?? (() => session === catalogSession));
    } catch {
        // The local audio is already paused. A resume rechecks Pandora's current item.
    }
}

function catalogContinuation(session, track) {
    const choice = config.getAfterPlayback?.();
    if (choice === 'radio' && track?.catalogId && api?.hasPremiumAccess?.()) return 'radio';
    const station = session?.returnStation;
    if (choice === 'return' && station?.mix) {
        return playableMixIds(station.mix).length ? 'return' : null;
    }
    if (choice === 'return' && station && (station.shuffle ||
        currentStations.some(item => item.stationId === station.id))) return 'return';
    return null;
}

// Automatic returns wait for acknowledgement. An explicit Play can also
// resume a pending return after a lost reply to the final natural end.
async function continueAfterCatalog(session, track, continuation) {
    const { current, newerChoicePending, queueReady } = continuation;
    const choice = catalogContinuation(session, track);
    if (!choice || !current()) return;
    if (choice === 'return') {
        if (session.returnStation.shuffle) {
            // Saving a different mix while listening changes the next manual start only.
            const { mix } = session.returnStation;
            return mix ? playStation(nextMixStation(mix), null, mix)
                : playPandoraShuffle(pauseRevision, continuation);
        }
        const station = currentStations.find(s => s.stationId === session.returnStation.id);
        if (station) await playStation(station.stationId);
        return;
    }
    // A station can also be removed before the creation reply identifies it.
    const radio = session.radioReturn ??= { removed: new Set() };
    try {
        // A failed Search selection can let Play retry this return before
        // Pandora replies. Share the creation and keep the ID across Pause.
        if (!radio.stationId) {
            radio.creation ??= api.createStation(track.catalogId);
            try {
                radio.stationId = (await radio.creation)?.stationId;
            } finally {
                radio.creation = null;
            }
        }
        if (radio.stationId && current() && !radio.removed.has(radio.stationId)) await loadStations(current, radio.stationId);
    } catch {
        if (!current() || radio.removed.has(radio.stationId)) return;
        return { error: 'Could not start song radio. Press Play to try again.' };
    }
    while (newerChoicePending()) await pendingSelection.promise;
    if (!current() || queueReady() || radio.removed.has(radio.stationId)) return;
    if (!radio.stationId) return { error: 'Could not start song radio. Press Play to try again.' };
    await playStation(radio.stationId);
}

// A pass ends at the last *chosen* slot, which can be anywhere on the album.
// Repeat starts the same order again, including when Up next interrupts it.
function nextCatalogPosition(selection, position) {
    if (position + 1 < selection.ids.length) return position + 1;
    return selection.repeat ? 0 : null;
}

function followsCatalogCursor(selection, position, next, step, track) {
    // Even adjacent playlist entries can be on completely different albums.
    if (selection.sources) return false;
    if (next !== position + step) return false;
    const slots = selection.slots;
    if (!slots) return true;
    // A repeated recording can put Pandora on a different occurrence of
    // the same track ID than the slot the listener selected.
    return track.sourceIndex === slots[position] && slots[next] === slots[position] + step;
}

function repeatableAlbum() {
    return catalogSession?.selection.album ? catalogSession.selection : catalogSession?.returnAlbum?.selection;
}

function pendingAlbum(bookmark) {
    // The listener can turn Repeat off while a queued song is playing
    // between passes. A bookmark within a pass is unaffected.
    return bookmark?.position === 0 && !bookmark.selection.repeat ? null : bookmark;
}

function canSkipCatalog(track) {
    return !!catalogSession && (!catalogSession.finished || !!pendingTrackEnd()) && !streamReclaimed &&
        !!track?.interactions?.includes('SKIP') && (songQueue.length > 0 ||
        nextCatalogPosition(catalogSession.selection, catalogSession.position) !== null || !!pendingAlbum(catalogSession.returnAlbum) ||
        !!catalogContinuation(catalogSession, track));
}

function queueState() {
    const track = currentPlaylist[currentTrackIndex];
    const album = repeatableAlbum();
    return {
        repeatAlbumId: album?.albumId ?? null,
        playlistRevision: album?.playlistRevision ?? null,
        albumRepeat: !!album?.repeat,
        queue: songQueue.slice(),
        catalogCanSkip: canSkipCatalog(track)
    };
}

// A change to the queue or its destination can change Next in both players.
// Send the renderer only the controls so it never reloads the current audio.
function sendQueueState() {
    desktopTray?.update(getCurrentState());
    sendToUI('UI:PLAYER_STATE', queueState());
}

// A click queued by the old window can arrive after the pause report and
// before the renderer has received the signed-out status.
function playbackBlocked() {
    return !!pendingLogout || signedOut;
}

ipcMain.handle('CONTENT:REPEAT_ALBUM', (event, id, enabled) => {
    const album = repeatableAlbum();
    if (playbackBlocked() || !isAppRenderer(event) || !api?.hasPremiumAccess() || stationLoading ||
        !album || album.albumId !== id || typeof enabled !== 'boolean') return false;
    album.repeat = enabled;
    sendQueueState();
    return true;
});

// Only IDs and display text live in the session queue. Resolve stream rights and
// audio URLs through the normal Premium selection path at playback time.
ipcMain.handle('CONTENT:QUEUE', (event, action, item) => {
    if (playbackBlocked() || !isAppRenderer(event) || !api?.hasPremiumAccess?.()) return false;
    if (action === 'get') return queueState();
    // Appending never invalidates the item currently being started.
    if (action !== 'add' && queueAdvance && (queueAdvance.revision === selectionRevision ||
        (queueAdvance.committed && queueAdvance.generation === playbackGeneration))) return false;
    if (action === 'clear') songQueue.length = 0;
    else {
        if (typeof item?.id !== 'string' || !/^TR:\d{1,20}$/.test(item.id)) return false;
        const index = songQueue.findIndex(song => song.id === item.id);
        if (action === 'add') {
            if (index >= 0 || typeof item.title !== 'string') return false;
            songQueue.push({ id: item.id, title: item.title.slice(0, 240),
                artist: typeof item.artist === 'string' ? item.artist.slice(0, 240) : '' });
        } else if (index < 0) return false;
        else if (action === 'remove') songQueue.splice(index, 1);
        else if (action === 'play') return trackSelection(playQueued(songQueue[index]));
        else if (action === 'move') {
            const target = item.index;
            if (!Number.isInteger(target) || target < 0 || target >= songQueue.length ||
                songQueue[target].id !== item.targetId) return false;
            songQueue.splice(target, 0, songQueue.splice(index, 1)[0]);
        }
        else {
            const offset = action === 'up' ? -1 : action === 'down' ? 1 : 0;
            if (!offset || index + offset < 0 || index + offset >= songQueue.length) return false;
            songQueue.splice(index + offset, 0, songQueue.splice(index, 1)[0]);
        }
    }
    if (songQueue.length) cancelMixPreparation();
    sendQueueState();
    return true;
});

function canAdvanceQueue() {
    return songQueue.length > 0 && api?.hasPremiumAccess?.() && !stationModeChange;
}

async function playQueued(item, position = {}, { skipDisliked = false, retryAfterChoice = true, skipStation = false } = {}) {
    if (stationLoading || streamReclaimed || !api?.hasPremiumAccess?.()) return false;
    if (queueAdvance?.revision === selectionRevision) {
        // Next may still be resolving the recording when the old audio ends.
        // Let that one request finish with the actual end position.
        if (position.natural) queueAdvance.position = position;
        return false;
    }
    // Play, Next and Play now can all retry after a natural end.
    const retryingEnd = pendingTrackEnd();
    // A newer Play now can take over while a superseded queue lookup still
    // owns the only end event for this source. Carry that event forward.
    const advance = { revision: ++selectionRevision, generation: playbackGeneration, item, skipStation,
        position: retryingEnd ?? queueLookupEnd() ?? position };
    const previousTrack = currentPlaylist[currentTrackIndex];
    const pause = pauseRevision;
    const sameSource = () => queueAdvance === advance && playbackGeneration === advance.generation &&
        currentPlaylist[currentTrackIndex] === previousTrack && !streamReclaimed;
    queueAdvance = advance;
    try {
        const result = await changeCatalogTrack('select', { id: item.id, queued: advance });
        if (result.success || !sameSource()) return result.success;
        if (selectionRevision !== advance.revision) {
            // Replay can supersede a user retry without changing the source.
            if (retryingEnd || !advance.position.natural) return false;
            // A manual lookup started after the queue lookup. Give it priority,
            // but don't strand an ended source if both requests now fail.
            while (pendingSelection?.revision === selectionRevision) {
                await pendingSelection.promise;
                if (!sameSource()) return false;
            }
            // A newer choice unlocks queue edits. Retry the current head once
            // if only metadata was requested. A playback command could have
            // moved Pandora's cursor even if the response never arrived.
            if (!advance.committed && retryAfterChoice && pause === pauseRevision && canAdvanceQueue()) {
                return await playQueued(songQueue[0], advance.position, { retryAfterChoice: false, skipStation });
            }
        }
        if (advance.position.natural) {
            // The old audio has ended. Play should retry the queue, even if the lookup failed.
            pauseAtTrackEnd(advance.position);
        } else if (skipDisliked && pause === pauseRevision) {
            // An unavailable recording stays queued. Don't keep playing the disliked song.
            await skipTrack();
        }
        return false;
    } finally {
        if (queueAdvance === advance) queueAdvance = null;
    }
}

async function changeCatalogTrack(action, { id, elapsed, queued, albumOptions } = {}) {
    const requestRevision = selectionRevision;
    const initialGeneration = playbackGeneration;
    const initialPause = pauseRevision;
    let requestedSelection;
    let queueItem;
    let ending;
    if (action === 'select') {
        // Direct song choices consume the matching row without taking on queue playback
        // semantics. Capture it before lookup so removing and re-adding it wins.
        queueItem = queued?.item ?? songQueue.find(item => item.id === (albumOptions?.trackId ?? id));
        const selected = () => requestRevision === selectionRevision && pauseRevision === initialPause &&
            (!queued || playbackGeneration === initialGeneration);
        try {
            requestedSelection = { ...await api.catalog.selection(id, selected, albumOptions),
                album: id.startsWith('AL:') || id.startsWith('PL:') };
        } catch (error) {
            if (selected()) sendToUI('UI:ERROR', { message: error.message || 'Could not find this recording.' });
            return { success: false };
        }
        if (!selected()) return { success: false };
        // An explicit choice can still be resolving when the audio ends.
        // Only consume that end on success. A failed Play now must leave
        // the original queue head eligible for the waiting Next command.
        ending = queued?.position.natural ? queued.position : selectionEnd();
        // A station return can already own the completed end report when
        // Search interrupts it. Keep that destination if the new stream fails.
        if (!ending && stationLoading && catalogSession?.finished &&
            catalogContinuation(catalogSession, currentPlaylist[currentTrackIndex])) {
            ending = { natural: true, elapsed: catalogSession.elapsed };
        }
        if (queued && ending) queued.position = ending;
        elapsed = ending?.elapsed ?? queued?.position.elapsed ?? elapsed;
    }
    const previous = catalogSession;
    const oldTrack = currentPlaylist[currentTrackIndex];
    if (action !== 'select' && (!previous || stationLoading)) return { success: false };
    if (action === 'next' && !canSkipCatalog(oldTrack)) return { success: false };
    if (action === 'previous' && (previous.position === 0 || !oldTrack.interactions.includes('PREVIOUS'))) {
        return { success: false };
    }

    cancelMixPreparation();
    const generation = ++playbackGeneration;
    if (action === 'select') {
        // Multiple selections can try to replace the same outgoing element
        // before its end arrives. A successful start retires the whole range.
        const source = catalogSelectionSource;
        const sameEntry = source?.generation === generation - 1 && source.index === currentTrackIndex;
        catalogSelectionSource = { generation, index: currentTrackIndex,
            firstGeneration: sameEntry ? source.firstGeneration : generation - 1 };
    }
    if (queued) {
        queued.generation = generation;
        queued.committed = true;
    }
    // A second Search choice can supersede this one during the end
    // report or stream request. Keep the end until audio is replaced.
    if (ending) rememberTrackEnd(ending);
    // Once a playback command is sent, a speculative lookup must not discard
    // its acknowledgement. A successful choice still changes the generation.
    const isCurrent = () => generation === playbackGeneration;
    const newerChoicePending = () => isCurrent() && requestRevision !== selectionRevision &&
        pendingSelection?.revision === selectionRevision;
    const revision = pauseRevision;
    const wasPlaying = !isPaused && !streamReclaimed;
    cancelStreamPrompt();
    stationLoading = true;
    isPaused = true;
    resetStationModes();
    playlistRefill = null;
    sendPlayerState({ ...getCurrentState(), pausePlayback: true, audioRecovery: action === 'refresh' });
    try {
        let selection = previous?.selection;
        let position = previous?.position ?? 0;
        let track;
        let resumeAt = 0;
        let returnAlbum = previous?.returnAlbum;
        let continuePlayback = false;
        const pausedBeforeReturn = () => {
            if (revision === pauseRevision) return false;
            // Only a completed Stop should let Play restart the finished
            // selection. Preserve a station return interrupted by Pause.
            if (catalogContinuation(previous, oldTrack)) rememberTrackEnd({ elapsed: elapsed ?? previous.elapsed });
            return true;
        };
        if (action === 'select' || action === 'continue' || action === 'replayCurrent') {
            // Bookmark only the album order and next index, never an old audio URL.
            // More queued songs keep the bookmark. A direct choice replaces it.
            if (!queued && action === 'select') returnAlbum = null;
            else if (previous) {
                const next = nextCatalogPosition(selection, position);
                if (next !== null) returnAlbum = { selection, position: next };
            }
            if (previous && (ending || action !== 'select') && !previous.finished) {
                // The request may already reach Pandora before a newer
                // choice takes over. Do not send the same end a second time.
                previous.finished = true;
                if (queued || action !== 'select') previous.returnAlbum = returnAlbum;
                await api.catalog.event(previous.selection, oldTrack, 'ended', elapsed ?? previous.elapsed, isCurrent);
                if (!isCurrent()) return { success: false };
            } else if (wasPlaying && previous) await reportCatalogStop('pause', elapsed);
            else if (wasPlaying && currentStation && oldTrack?.trackToken) {
                await reportStationPause(oldTrack);
            }
            while (newerChoicePending()) await pendingSelection.promise;
            if (!isCurrent()) return { success: false };
            if (action === 'continue') {
                if (pausedBeforeReturn()) return { success: true };
                continuePlayback = true;
            } else {
                if (action === 'select') {
                    selection = requestedSelection;
                    position = 0;
                }
                track = await api.catalog.start(selection, position, isCurrent);
            }
        } else if (action === 'resume' || action === 'refresh') {
            track = action === 'refresh'
                ? await api.catalog.start(selection, position, isCurrent)
                : await api.catalog.current(selection, position, isCurrent);
            resumeAt = Number.isFinite(elapsed) ? elapsed : previous.elapsed;
            // The verified current item can keep using its buffered audio on a normal resume.
            if (action === 'resume' && track.trackToken === oldTrack.trackToken) track.audioURL = oldTrack.audioURL;
        } else if (action === 'restart') {
            // Play restarts the album or retries a failed return.
            continuePlayback = previous.finished && !!pendingAlbum(returnAlbum);
            if (!continuePlayback) {
                if (previous.finished) position = 0;
                track = await api.catalog.start(selection, position, isCurrent);
            }
        } else {
            const step = action === 'previous' ? -1 : 1;
            const nextPosition = step < 0 ? position - 1 : nextCatalogPosition(selection, position);
            const finished = nextPosition === null;
            if (action === 'ended') {
                // The audio is over even if Pandora advances its cursor but
                // fails to load the next item. Save the album position for
                // an explicit retry without re-sending the end event.
                previous.finished = true;
                if (!finished) previous.returnAlbum = { selection, position: nextPosition };
            }
            // Pandora's cursor follows the release order. At a wrap, shuffle
            // jump or unavailable slot, acknowledge the outgoing track once
            // and request the exact next recording with fresh playback rights.
            const jump = !finished && !followsCatalogCursor(selection, position, nextPosition, step, oldTrack);
            const event = jump && action === 'previous' ? 'pause' : action;
            track = await api.catalog.event(selection, oldTrack, event, elapsed ?? previous.elapsed,
                isCurrent, finished || jump ? undefined : nextPosition);
            if (jump) {
                if (action === 'next') {
                    previous.finished = true;
                    previous.returnAlbum = { selection, position: nextPosition };
                }
                while (newerChoicePending()) await pendingSelection.promise;
                if (!isCurrent()) return { success: false };
                track = await api.catalog.start(selection, nextPosition, isCurrent);
            }
            if (finished) {
                while (newerChoicePending()) await pendingSelection.promise;
                if (!isCurrent()) return { success: false };
                previous.finished = true;
                if (pausedBeforeReturn() || (!wasPlaying && action !== 'next')) return { success: true };
                continuePlayback = true;
            } else position = nextPosition;
        }
        if (continuePlayback) {
            returnAlbum = pendingAlbum(returnAlbum);
            // Up next can change during the end report or while looking up
            // the return station. A newer selection or Pause still wins.
            const queueReady = () => (action === 'ended' || action === 'continue') && canAdvanceQueue();
            if (!returnAlbum && !queueReady()) {
                const result = await continueAfterCatalog(previous, oldTrack, {
                    current: () => isCurrent() && revision === pauseRevision, newerChoicePending, queueReady
                });
                while (newerChoicePending()) await pendingSelection.promise;
                if (!isCurrent() || pausedBeforeReturn()) return { success: true };
                if (result?.error && !queueReady()) {
                    // The end was acknowledged. Retry only the interrupted
                    // station lookup on Play, leaving Replay as a separate choice.
                    rememberTrackEnd({ elapsed: elapsed ?? previous.elapsed });
                    sendToUI('UI:ERROR', { message: result.error });
                    return { success: false };
                }
            }
            if (queueReady()) {
                stationLoading = false;
                sendPlayerState(getCurrentState());
                return { success: await playQueued(songQueue[0], { natural: true, elapsed: elapsed ?? previous.elapsed }) };
            }
            if (!returnAlbum) return { success: true };
            ({ selection, position } = returnAlbum);
            track = await api.catalog.start(selection, position, isCurrent);
        }
        while (newerChoicePending()) await pendingSelection.promise;
        if (!isCurrent()) return { success: false };
        // Previous and Replay can also restore album order after a queue failure.
        // Only keep a bookmark while playing a different selection.
        if (returnAlbum?.selection === selection) returnAlbum = null;
        const returnStation = previous?.returnStation || (currentStation && {
            id: currentStation.stationId, shuffle: !!activeMix || isShuffleStation(currentStation), mix: activeMix
        });
        if (queueItem) {
            // Next and thumbs-down consume the radio turn on a successful
            // switch. Clicking Play now mid-song leaves it unfinished.
            if (activeMix && queued?.skipStation && !ending) rememberRound(activeMix, true);
            const index = songQueue.indexOf(queueItem);
            if (index >= 0) songQueue.splice(index, 1);
        }
        // The queue is already shorter here. Keep the playing source across
        // pause and refresh, and restore the album label with its next track.
        let source = previous?.source;
        if (action === 'select' || continuePlayback) {
            source = queued ? 'queue' : selection.playlistRevision ? 'playlist' : selection.album ? 'album' : 'song';
        }
        unresolvedEnd = null;
        catalogSelectionSource = null;
        catalogSession = { selection, source, position, elapsed: resumeAt, finished: false, returnStation, returnAlbum };
        setActiveMix(null);
        currentStation = null;
        currentPlaylist = [track];
        currentTrackIndex = 0;
        streamReclaimed = false;
        isPaused = revision !== pauseRevision;
        rememberTrack(track);
        stationLoading = false;
        const buffered = action === 'resume' && track.trackToken === oldTrack.trackToken;
        sendPlayerState({ ...getCurrentState(), reloadAudio: !buffered, resumePlayback: buffered && !isPaused,
            resumeAt, audioRecovery: action === 'refresh' });
        return { success: true };
    } catch (error) {
        if (isCurrent()) {
            if (previous) previous.needsRestart = true;
            if (action === 'continue') unresolvedEnd.generation = generation;
            // The audio finished even if its end acknowledgement was lost.
            // Leave the player paused. Play should follow the return choice
            // once, without replaying the selection or reporting the end twice.
            if (action === 'ended' && !pendingAlbum(previous.returnAlbum) && catalogContinuation(previous, oldTrack)) {
                rememberTrackEnd({ elapsed: elapsed ?? previous.elapsed });
            }
            sendToUI('UI:ERROR', { message: error.message || 'Could not play this selection.' });
        }
        return { success: false };
    } finally {
        if (generation === playbackGeneration && stationLoading) {
            stationLoading = false;
            sendPlayerState({ ...getCurrentState(), pausePlayback: true });
        }
    }
}

function rememberShuffleReturnMode(stationId, modeId) {
    return config.getShuffleReturnMode(stationId) !== null || config.setShuffleReturnMode(stationId, modeId);
}

function offeredMode(result, id) {
    return result.available && result.modes?.some(mode => mode.id === id && mode.available);
}

function mixTargetMode(requested, modes) {
    if (!requested || !modes.available) return MY_STATION_MODE_ID;
    const offer = modes.modes?.find(mode => mode.available &&
        mode.name.trim().toLowerCase() === requested.toLowerCase());
    if (!offer || ((offer.premiumOnly || requested === 'Artist Only') && !api.hasPremiumAccess?.())) {
        return MY_STATION_MODE_ID;
    }
    return offer.id;
}

function releaseMixSlot(slot) {
    if (!slot || (slot !== mixPreparation && slot !== mixReplacement)) return;
    if (slot === mixPreparation) mixPreparation = mixReplacement;
    mixReplacement = null;
    clearTimeout(slot.timer);
    slot.abort.abort();
}

function cancelMixPreparation() {
    releaseMixSlot(mixReplacement);
    releaseMixSlot(mixPreparation);
}

// Only the playing mix needs a timer. Every draw and restored checkpoint also
// checks wall time, including after sleep or a detour through the queue.
function setActiveMix(mix) {
    activeMix = mix;
    scheduleMixWake();
}

function scheduleMixWake() {
    clearTimeout(mixWakeTimer);
    const mix = activeMix;
    if (!mix?.snoozes) return;
    const now = Date.now();
    let next = Infinity;
    for (const until of Object.values(mix.snoozes)) {
        // An early callback can cross the deadline while updating the UI.
        // Recheck any expired entries still present. Zero is a manual wake.
        if (until > 0) next = Math.min(next, until);
    }
    if (!Number.isFinite(next)) return;
    mixWakeTimer = setTimeout(() => {
        if (mix !== activeMix) return;
        updateMixSnoozes(mix, mix.snoozes);
        scheduleMixWake();
    }, Math.max(1, Math.min(next - now, 2147483647)));
    mixWakeTimer?.unref?.();
}

function savePlayingSnoozes(mix, preset) {
    if (!mix.snoozes && !preset.snoozes) return;
    // Save defers membership changes. Unchecking a station must not wake it
    // in the rotation that still contains it. Explicit Wake stays immediate.
    const selected = new Set(preset.ids);
    const retained = Object.entries(mix.snoozes || {}).filter(([id]) => !selected.has(id));
    const snoozes = { ...Object.fromEntries(retained), ...preset.snoozes };
    if (!playableMixIds({ ids: mix.ids, snoozes }).length) {
        // The only awake choices may be additions in this same edit. Let
        // them join now so the current song has somewhere to hand off.
        const additions = playableMixIds(preset);
        mix.ids = mix.ids.concat(additions);
        if (mix.weights) {
            mix.weights = { ...mix.weights };
            for (const id of additions) if (preset.weights?.[id]) mix.weights[id] = preset.weights[id];
        }
        mix.deferred = [...(mix.deferred || []), ...SmartShuffle.turnsFor(additions, mix.weights)];
    }
    updateMixSnoozes(mix, snoozes);
    if (mix === activeMix) scheduleMixWake();
}

function updateMixSnoozes(mix, snoozes) {
    if (!snoozes && !mix.snoozes) return;
    const active = activeSnoozes(snoozes, mix.ids);
    if (active) mix.snoozes = active;
    else delete mix.snoozes;
    const resetMixPreload = refreshMixOrder(mix);
    if (mix === activeMix) {
        sendToUI('UI:PLAYER_STATE', { shuffleMix: getCurrentState().shuffleMix, resetMixPreload });
    } else if (catalogSession) sendQueueState();
}

// Apply the controls that can change a live mode as soon as Save succeeds.
// Keep the current song, station order and the round's other preferences.
function updateMixPreparation(mix, preset) {
    const tuneMode = preset.tuneMode ?? null;
    const tuneChanged = mix.tuneMode !== tuneMode;
    const preload = !!preset.smart?.preload;
    const preloadChanged = !!mix.smart?.preload !== preload;
    if (!tuneChanged && !preloadChanged) return;
    if (tuneChanged) {
        mix.tuneMode = tuneMode;
        mix.modeRevision++;
        delete mix.fallbackTracks;
        delete mix.notifiedStations;
    }
    if (preloadChanged) mix.smart = SmartShuffle.options({ ...mix.smart, preload }).smart;
    delete mix.modeAttempt;
    delete mix.preloadReason;
    if (mix !== activeMix) return;

    cancelMixPreparation();
    // A preload-only edit must not discard a single station's queued songs.
    if (tuneChanged) currentPlaylist.splice(currentTrackIndex + 1);
    sendToUI('UI:PLAYER_STATE', { shuffleMix: getCurrentState().shuffleMix,
        resetMixPreload: true, upcomingArtwork: [], playlistLength: currentPlaylist.length });
}

// A buffered song still has to pass this check at the actual switch.
function matchesMixMode(mix, offer) {
    if (!offer.success || offer.streamConflict || offer.cancelled) return false;
    if (!offer.available) return offer.currentModeId == null || offer.currentModeId === MY_STATION_MODE_ID;
    return offer.currentModeId === mixTargetMode(mix.tuneMode, offer);
}

// Only one background change per upcoming station and turn, including a
// last-window retry or replacement buffer. A new mix mode gets a fresh check.
function triedUpcomingMode(slot) {
    const previous = slot.mix.modeAttempt;
    return previous?.stationId === slot.stationId && previous.generation === slot.playbackGeneration &&
        previous.revision === slot.modeRevision;
}

// A mode change already sent to Pandora can finish after a quick sign-out
// and sign-in. Keep only its completion signal, scoped to that account.
function modeWriteKey(stationId) {
    return (historySession?.accountKey ?? '') + '/' + stationId;
}

// A foreground fallback can still reach Pandora after a direct selection,
// just like a preload. Only make the next reader wait once a write is sent.
async function writeStationMode(stationId, target, options, tuneMode) {
    const key = modeWriteKey(stationId);
    let pending;
    try {
        const reply = await api.setStationMode(stationId, target, {
            ...options,
            resolveMode: tuneMode && target === MY_STATION_MODE_ID ? offer => {
                target = mixTargetMode(tuneMode, offer);
                return target;
            } : undefined,
            onModeRequest() {
                if (!options.isCurrent() || pendingLogout || pendingStationModes.has(key)) return false;
                if (options.onModeRequest?.() === false) return false;
                pending = Promise.withResolvers();
                pendingStationModes.set(key, pending.promise);
                return true;
            }
        });
        return { ...reply, targetMode: target };
    } finally {
        if (pending) {
            pendingStationModes.delete(key);
            pending.resolve();
        }
    }
}

async function changeUpcomingMode(slot, offer, target, options) {
    const { stationId, mix, playbackGeneration, modeRevision } = slot;
    const attempt = slot.timing?.attempt;
    const started = attempt && shuffleTrace.now();
    if (attempt) attempt.status = 'checking eligibility';
    try {
        const reply = await writeStationMode(stationId, target, {
            ...options, expectedModeId: offer.currentModeId,
            onModeRequest() {
                if (!rememberShuffleReturnMode(stationId, offer.currentModeId)) {
                    if (attempt) attempt.change = 'could not save individual mode';
                    return false;
                }
                // A pause during preflight cancels the read without spending
                // the turn's one write. Preparing again on resume is safe.
                mix.modeAttempt = { stationId, generation: playbackGeneration, revision: modeRevision };
                if (attempt) {
                    attempt.sent = true;
                    attempt.status = 'changing mode';
                }
                return true;
            }
        }, mix.tuneMode);
        if (attempt && target !== reply.targetMode) attempt.target = shuffleTrace.mode(reply, reply.targetMode);
        target = reply.targetMode;
        const confirmed = reply.success && reply.currentModeId === target && offeredMode(reply, target);
        if (attempt) {
            attempt.reply = shuffleTrace.mode(reply, reply.currentModeId);
            attempt.change ??= confirmed ? 'confirmed' : !attempt.sent ? 'not sent' :
                reply.modes ? 'rejected' : 'unconfirmed';
        }
        return { reply, confirmed };
    } finally {
        if (attempt) {
            attempt.change ??= attempt.sent ? 'unconfirmed' : 'not sent';
            attempt.changeMs = shuffleTrace.elapsed(started);
        }
    }
}

function matchesMixPlayback(slot) {
    // A pending lookup alone doesn't change playback. A successful selection
    // cancels the slot and advances playbackGeneration before switching audio.
    return slot.mix === activeMix && slot.mix.smart?.preload && !slot.mix.preloadBlocked && slot.modeRevision === slot.mix.modeRevision &&
        matchesCurrentTrack(slot) && slot.session === api.loginGeneration &&
        !isPaused && !streamReclaimed && !stationLoading && !catalogSession && !songQueue.length &&
        eligibleMixStation(slot.mix, slot.stationId);
}

function preparationCurrent(slot) {
    return slot && (mixPreparation === slot || mixReplacement === slot) &&
        Date.now() < slot.expires && matchesMixPlayback(slot);
}

// Never publish a missing source to the player or report it as started.
// Keep usable leading entries in order. At the first broken row, request
// a fresh fragment on refill instead of jumping ahead within this one.
async function stationFragment(...args) {
    if (shuffleTrace && activeMix) args[3] = { ...args[3], inspectModes: true };
    const version = feedbackRevision;
    const result = await api.getPlaylist(...args);
    if (result?.streamConflict || result?.cancelled || result?.error) return { ...result, tracks: [] };
    const tracks = result?.tracks;
    if (Array.isArray(tracks)) {
        const broken = tracks.findIndex(track => !track?.trackToken ||
            typeof track.audioURL !== 'string' || !track.audioURL.trim());
        if (broken !== 0) {
            return { ...result, tracks: broken === -1 ? tracks : tracks.slice(0, broken), feedbackRevision: version };
        }
    }
    return { tracks: [], error: 'The station returned an incomplete playlist. Press Play to try again.' };
}

async function prepareMix(expected) {
    const mix = activeMix;
    if (!mix?.smart?.preload || mix.preloadBlocked || mixReplacement || !expected?.trackToken ||
        !matchesCurrentTrack(expected) || isPaused || stationLoading || streamReclaimed || catalogSession ||
        songQueue.length || !Number.isFinite(expected.remaining) ||
        expected.remaining <= 0) return null;
    const stationId = peekMixStation(mix);
    if (!stationId || currentStation?.stationId === stationId) return null;

    // Only a late refresh for the same station may overlap a usable buffer.
    // A failed read or slow download must leave that buffer available to Next.
    if (mixPreparation && (expected.refreshId !== mixPreparation.id || expected.remaining > 20 ||
        !mixPreparation.ready || mixPreparation.stationId !== stationId || !preparationCurrent(mixPreparation))) return null;
    // Reserve 35s for the pause report and mode check plus 10s of buffering
    // before warmNextStation needs a late refresh. Keep the ten-minute cap.
    const lifetime = Math.min(MAX_MIX_PRELOAD_MS, Math.ceil(expected.remaining * 1000) + 45000);
    const canRetry = expected.remaining > 20 || expected.firstAttempt === true;
    delete mix.preloadReason;
    const slot = {
        mix, modeRevision: mix.modeRevision, stationId, id: ++preparationId, playbackGeneration, trackToken: expected.trackToken,
        session: api.loginGeneration, abort: new AbortController(),
        expires: Date.now() + lifetime
    };
    if (tracePreload) slot.timing = shuffleTrace.prepare(slot);
    const attempt = slot.timing?.attempt;
    if (mixPreparation) mixReplacement = slot;
    else mixPreparation = slot;
    // Carry only a short, fixed reason to the next transition. Raw Pandora
    // errors can contain account details or signed playback URLs.
    const stop = (reason, retryable = false) => {
        if (attempt) attempt.status = Date.now() >= slot.expires ? 'expired' : reason;
        // Sleep can outlast the entire lookup. Its timer and the pending
        // response can arrive in either order on wake. Reject the stale
        // data but allow the renderer's normal final-window retry.
        if (Date.now() >= slot.expires) {
            if (mixPreparation === slot) mix.preloadReason = 'The preload expired';
            return canRetry && (!mixPreparation || mixPreparation === slot) &&
                matchesMixPlayback(slot) && peekMixStation(mix) === stationId ? { retry: true } : null;
        }
        if (mixPreparation === slot) mix.preloadReason = reason;
        return retryable && canRetry && preparationCurrent(slot) ? { retry: true } : null;
    };
    slot.timer = setTimeout(() => {
        stop('The preload expired');
        releaseMixSlot(slot);
    }, lifetime);
    slot.timer.unref?.();
    const isCurrent = () => preparationCurrent(slot) && peekMixStation(mix) === stationId;
    const options = { isCurrent, background: true, signal: slot.abort.signal };
    const conflict = () => {
        if (attempt) attempt.status = 'another stream';
        mix.preloadBlocked = { resumeGeneration: null };
        cancelMixPreparation();
        return null;
    };
    try {
        if (pendingStationModes.has(modeWriteKey(stationId))) return stop('A mode change is pending', true);
        let offer = await api.getStationModes(stationId, options);
        if (!isCurrent()) return stop('Playback changed during the mode check');
        if (attempt) {
            attempt.checkMs = shuffleTrace.elapsed(slot.timing.started);
            attempt.before = shuffleTrace.mode(offer, offer.currentModeId);
        }
        if (offer.streamConflict) return conflict();
        if (!offer.success || offer.cancelled) return stop('Could not verify the next station’s listening mode', !offer.cancelled);
        const matches = matchesMixMode(mix, offer);
        shuffleTrace?.preload(mix, stationId, offer, matches);
        if (!matches) {
            if (offer.available && offer.currentModeId == null) return stop('Pandora did not report the current listening mode');
            const target = mixTargetMode(mix.tuneMode, offer);
            if (triedUpcomingMode(slot) || !offeredMode(offer, target) ||
                !Number.isSafeInteger(offer.currentModeId) || offer.currentModeId < 0) {
                return stop('The next station needs a listening mode change');
            }
            if (attempt) attempt.target = shuffleTrace.mode(offer, target);
            const { reply, confirmed } = await changeUpcomingMode(slot, offer, target, options);
            if (!isCurrent()) return stop('Playback changed during the mode change');
            if (reply.streamConflict) return conflict();
            if (!confirmed || !matchesMixMode(mix, reply)) {
                return stop('Could not confirm the advance mode change');
            }
            offer = reply;
        } else if (attempt) {
            attempt.change = 'already matched';
        }
        // Only ask for a continuation fragment. A station start can reset its mode.
        if (attempt) attempt.status = 'loading playlist';
        const playlistStart = attempt && shuffleTrace.now();
        const result = await stationFragment(stationId, false, null, options);
        if (!isCurrent()) return stop('Playback changed during the playlist request');
        if (attempt) attempt.playlistMs = shuffleTrace.elapsed(playlistStart);
        if (result.streamConflict) return conflict();
        if (result.error || result.cancelled || !Array.isArray(result.tracks)) return stop('The background playlist request failed', !result.cancelled);
        if (!result.tracks.length) return stop('Pandora returned an empty playlist', true);
        applyNewerFeedback(result, stationId);
        const song = result.tracks[recentSongs.pick(result.tracks, 0, mix.smart, Date.now(), 'Preload')];
        if (!SmartShuffle.isSong(song) || !/^https:\/\//i.test(song.audioURL)) return stop('No eligible song to buffer');
        const artwork = PandoraAPI.getArtUrls(song.albumArt);
        slot.tracks = result.tracks;
        slot.feedbackRevision = result.feedbackRevision;
        if (attempt) attempt.status = 'buffering';
        if (shuffleTrace) slot.modeHint = result.modeHint;
        slot.mode = offer.currentModeId;
        return { id: slot.id, stationId, audioURL: song.audioURL, trackToken: song.trackToken,
            artwork, expires: slot.expires };
    } catch {
        // A foreground request will use the usual login and error handling.
        return stop('The background request failed', true);
    } finally {
        if (!slot.tracks) releaseMixSlot(slot);
    }
}

// All local shuffle fragments go through the same check, including refills,
// expired audio, session renewal and device takeover.
async function getStationPlaylist(stationId, generation, options = {}) {
    const mix = activeMix;
    let replacementStation;
    // A save can land during the handoff, even after a mode was confirmed.
    // Retry that same station without consuming a second turn in the shuffle.
    while (true) {
        // A takeover can replace the refill for a consecutive weighted turn.
        // That turn hasn't been drawn yet, and another station may have woken.
        if (options.pendingTurn) {
            syncMixRounds(mix);
            stationId = peekMixStation(mix);
        }
        // A confirmed removal can land during the outgoing pause, the
        // final mode check or a playlist read. Only a new station start
        // can switch members here. A refill belongs to its current song.
        if (mix && !eligibleMixStation(mix, stationId)) {
            if (!options.start) return { error: 'This station is no longer available in the mix.' };
            stationId = nextMixStation(mix);
            if (!stationId) return { error: 'No stations left in your local mix. Edit Shuffle Stations.' };
            replacementStation = currentStations.find(station => station.stationId === stationId);
            // The switch clock still belongs to this skip/end, but the
            // removed station's mode checks and buffer do not.
            const transition = options.transition;
            options = { start: true, transition: transition && { ...transition,
                attempts: [], fallback: 'The next station was removed' } };
        }
        const revision = mix?.modeRevision;
        const isCurrent = () => generation === playbackGeneration && revision === mix?.modeRevision &&
            (!mix || eligibleMixStation(mix, stationId));
        const pending = pendingStationModes.get(modeWriteKey(stationId));
        if (pending) {
            // Next, natural end and direct selection can all beat the reply.
            // Even a lost reply requires a fresh read of the live mode below.
            await pending;
            if (generation !== playbackGeneration) return { cancelled: true };
            if (!isCurrent()) continue;
        }
        const check = mix && shuffleTrace?.begin(mix, stationId, options.start, options.transition);
        const result = await readStationPlaylist(stationId, options, isCurrent, check);
        if (options.start && mix?.smart?.avoidRecent && historySession && isCurrent()) await historySession.ready;
        if (check && !result.cancelled && isCurrent() &&
            (result.streamConflict ? tracePreload : result.error)) {
            if (result.streamConflict) check.conflict = true;
            shuffleTrace.add('failed', check);
        }
        if (generation === playbackGeneration && !result.streamConflict) {
            if (!isCurrent()) continue;
            if (options.pendingTurn && !result.error && result.tracks?.length) {
                // As in advanceTrack, draw only once a usable song is available.
                if (nextMixStation(mix, stationId) !== stationId) continue;
                replacementStation = currentStations.find(station => station.stationId === stationId);
            }
            applyNewerFeedback(result, stationId);
        }
        return replacementStation ? { ...result, replacementStation } : result;
    }
}

async function readStationPlaylist(stationId, { start = false, startingAtTrackId = null, prepared = null }, isCurrent, check) {
    const mix = activeMix;
    const localShuffle = !!mix;
    const restoreMode = start && !localShuffle ? config.getShuffleReturnMode(stationId) : null;
    // Capture the pending restore before this turn can save a new one.
    // A missing record is different from a saved My Station (mode 0).
    const savedMode = check ? config.getShuffleReturnMode(stationId) : null;
    if (check) check.savedReturnMode = savedMode == null ? null : shuffleTrace.mode(null, savedMode);
    const saveError = { error: 'Could not save the station’s previous tune mode. Try Play again.' };

    // A refill can have a different mode from the song still playing. Mark
    // only confirmed fallback songs and wait for the renderer to hear one.
    function forMode(result, modeId, offer, discarded) {
        if (check) {
            if (savedMode != null) check.savedReturnMode = shuffleTrace.mode(offer, savedMode);
            shuffleTrace.playlist(check, result, offer, discarded, modeId);
        }
        if (mix?.tuneMode && modeId === MY_STATION_MODE_ID && result.tracks?.length) {
            mix.fallbackTracks ??= new WeakSet();
            for (const track of result.tracks) {
                if (SmartShuffle.isSong(track)) mix.fallbackTracks.add(track);
            }
        }
        return result;
    }

    // A new session can reset the mode before we can read it back. Preserve
    // the old choice first, even when this station wasn't open in the UI.
    let before;
    if (start && (localShuffle || restoreMode === MY_STATION_MODE_ID)) {
        before = await api.getStationModes(stationId, { isCurrent });
        if (!isCurrent() || before.streamConflict || before.cancelled) return before;
        const modeUnknown = offer => !offer.success || (offer.available && offer.currentModeId == null);
        if (localShuffle && modeUnknown(before) && config.getShuffleReturnMode(stationId) === null) {
            // Retry before starting the station. A read after a reset would
            // save My Station in place of the listener's original mode.
            before = await api.getStationModes(stationId, { isCurrent });
            if (!isCurrent() || before.streamConflict || before.cancelled) return before;
            if (modeUnknown(before)) return { error: 'Could not check the station’s previous tune mode. Try Play again.' };
        }
        if (check) check.beforeStart = shuffleTrace.mode(before, before.currentModeId);
        if (localShuffle && before.success && before.currentModeId != null &&
            (before.currentModeId > MY_STATION_MODE_ID || mixTargetMode(mix.tuneMode, before) !== MY_STATION_MODE_ID) &&
            !rememberShuffleReturnMode(stationId, before.currentModeId)) return saveError;
        // Validate again at handoff. A mode change, session refresh or stale URL
        // falls through to a normal station start, including its mode fallback.
        if (mix?.smart?.preload && prepared && prepared.mix === mix && prepared.modeRevision === mix.modeRevision &&
            prepared.stationId === stationId &&
            prepared.session === api.loginGeneration && Date.now() < prepared.expires &&
            before.currentModeId === prepared.mode && matchesMixMode(mix, before)) {
            return forMode({ tracks: prepared.tracks, preparedId: prepared.id, feedbackRevision: prepared.feedbackRevision,
                ...(check && { modeHint: prepared.modeHint }) }, mixTargetMode(mix.tuneMode, before), before);
        }
    }

    const playlist = start ? await stationFragment(stationId, true, startingAtTrackId)
        : await stationFragment(stationId, false);
    if ((!localShuffle && restoreMode === null) || !isCurrent() || playlist.error || playlist.streamConflict) return playlist;

    const modes = await api.getStationModes(stationId, { isCurrent });
    if (!isCurrent() || modes.streamConflict) return modes;
    if (check) check.afterFirstPlaylist = shuffleTrace.mode(modes, modes.currentModeId);
    // Resolve this for each member, without replacing the preference on the mix.
    let targetMode = localShuffle ? mixTargetMode(mix.tuneMode, modes) : restoreMode;
    const modeError = { error: localShuffle
        ? `Could not confirm ${targetMode ? 'the listening mode' : 'My Station'} for this station. Try Play again.`
        : 'Could not restore the previous tune mode. Try Play again.' };
    if (!modes.success) return modeError;
    // A station without interactive radio has no tuning to reset. An empty
    // reply after observing a tuned station isn't proof that it was reset.
    if (localShuffle && !modes.available && modes.currentModeId === null) {
        return before?.currentModeId > MY_STATION_MODE_ID ? modeError : forMode(playlist, targetMode, modes);
    }

    // The first songs may have been picked before the session reset.
    const alreadyTuned = !before || (before.success && before.currentModeId === targetMode);
    if (modes.currentModeId === targetMode && alreadyTuned) {
        if (!localShuffle && playlist.tracks?.length) config.setShuffleReturnMode(stationId, null);
        return forMode(playlist, targetMode, modes);
    }

    if (modes.currentModeId !== targetMode) {
        if (!offeredMode(modes, targetMode)) {
            if (localShuffle) return modeError;
            config.setShuffleReturnMode(stationId, null);
            sendToUI('UI:ERROR', { message: 'The previous tune mode is no longer available for this station.' });
            return playlist;
        }
        if (localShuffle) {
            // Preserve My Station as well when applying a non-default mix mode.
            const prior = before?.currentModeId ?? modes.currentModeId;
            if (prior == null) return modeError;
            if ((prior !== targetMode || (mix.tuneMode && targetMode === MY_STATION_MODE_ID)) &&
                !rememberShuffleReturnMode(stationId, prior)) return saveError;
        }
        let changed = await writeStationMode(stationId, targetMode, { isCurrent }, mix?.tuneMode);
        targetMode = changed.targetMode;
        if (!isCurrent() || changed.streamConflict || changed.cancelled) return changed;
        if (check) shuffleTrace.change(check, targetMode, modes, changed);
        // Eligibility may have changed during Pandora's final preflight. Only
        // fall back on an explicit offer change, never on a transport failure.
        if (localShuffle && targetMode !== MY_STATION_MODE_ID && !changed.success &&
            changed.modes && mixTargetMode(mix.tuneMode, changed) === MY_STATION_MODE_ID) {
            targetMode = MY_STATION_MODE_ID;
            if (changed.currentModeId === targetMode) {
                changed = { success: true };
            } else {
                if (!offeredMode(changed, targetMode)) return modeError;
                changed = await writeStationMode(stationId, targetMode, { isCurrent }, mix.tuneMode);
                targetMode = changed.targetMode;
                if (!isCurrent() || changed.streamConflict || changed.cancelled) return changed;
                if (check) shuffleTrace.change(check, targetMode, modes, changed);
            }
        }
        if (!changed.success) {
            // A lost response is recoverable only if the request was sent and
            // Pandora independently confirms the mode. Never retry a rejection.
            if (!changed.modeRequestSent || changed.modes) return modeError;
            const actual = await api.getStationModes(stationId, { isCurrent });
            if (!isCurrent() || actual.streamConflict) return actual;
            if (check) check.afterUnconfirmedChange = shuffleTrace.mode(actual, actual.currentModeId);
            if (!actual.success || actual.currentModeId !== targetMode || !offeredMode(actual, targetMode)) return modeError;
        }
    }

    while (true) {
        const fresh = await stationFragment(stationId, false);
        if (!isCurrent() || fresh.error || fresh.streamConflict) return fresh;
        const confirmed = await api.getStationModes(stationId, { isCurrent });
        if (!isCurrent() || confirmed.streamConflict || confirmed.cancelled) return confirmed;
        if (check) check.reported = shuffleTrace.mode(confirmed, confirmed.currentModeId);
        if (!confirmed.success) return modeError;
        if (localShuffle && targetMode !== MY_STATION_MODE_ID) {
            // Pandora can withdraw the mode while fetching songs. Only an explicit
            // reset to My Station permits one new fragment, never the stale one.
            const eligible = mixTargetMode(mix.tuneMode, confirmed);
            if (eligible === MY_STATION_MODE_ID && confirmed.currentModeId === eligible && offeredMode(confirmed, eligible)) {
                targetMode = MY_STATION_MODE_ID;
                continue;
            }
            if (eligible !== targetMode) return modeError;
        }
        if (confirmed.currentModeId !== targetMode) return modeError;
        if (!localShuffle && fresh.tracks?.length) config.setShuffleReturnMode(stationId, null);
        return forMode(fresh, targetMode, confirmed, playlist);
    }
}

async function playStation(stationId, startingAtTrackId = null, mix = null,
    { prepared = null, recovering = false, trigger = 'start' } = {}) {
    const previousStationId = currentStation?.stationId;
    // Only a move within the same mix can be a preload hit or fallback.
    const preloadTransition = mix?.smart?.preload && mix === activeMix && stationId !== previousStationId;
    let preloadReason;
    if (preloadTransition) {
        if (mix.preloadBlocked) preloadReason = 'Pandora reported another stream';
        else if (prepared) preloadReason = 'The prepared playlist no longer matched the station, mode or session';
        else if (mixPreparation) preloadReason = mixPreparation.ready ? 'Playback changed before the switch' :
            mixPreparation.tracks ? 'Audio was not ready yet' : 'The background request was still pending';
        else preloadReason = mix.preloadReason || 'No active preload at the switch';
        delete mix.preloadReason;
    }
    const previousMode = stationModes.status === 'ready' ? stationModes.currentModeId : null;
    if (mix && !activeMix && previousMode != null && (previousMode > MY_STATION_MODE_ID || mix.tuneMode) &&
        eligibleMixStation(mix, previousStationId) &&
        !rememberShuffleReturnMode(previousStationId, previousMode)) {
        return { error: 'Could not save the current station’s tune mode. Try starting Shuffle again.' };
    }
    const transition = tracePreload && mix ?
        shuffleTrace.transition(mix, stationId, playbackGeneration, trigger, preloadReason, pauseRevision) : null;
    const ending = catalogSession && selectionEnd();
    cancelMixPreparation();
    setActiveMix(mix);
    const generation = ++playbackGeneration;
    const pauseAtStart = pauseRevision;
    cancelStreamPrompt();
    stationLoading = true;
    resetStationModes();
    playlistRefill = null;
    const previousTrack = currentPlaylist[currentTrackIndex];
    isPaused = true;
    // The first state of a new generation tells the renderer whether to
    // retain the error count across this automatic Shuffle station switch.
    sendPlayerState({ ...getCurrentState(), pausePlayback: true, preparingId: prepared?.id, audioRecovery: recovering });
    if (catalogSession && previousTrack) await reportCatalogStop(ending ? 'ended' : 'pause', ending?.elapsed);
    else if (!streamReclaimed && currentStation && previousTrack?.trackToken) {
        await reportStationPause(previousTrack, !!prepared);
    }
    if (generation !== playbackGeneration) return getCurrentState();
    catalogSession = null;
    streamReclaimed = false;
    currentPlaylist = [];
    currentTrackIndex = 0;
    currentStation = currentStations.find(s => s.stationId === stationId) || { stationId };
    sendPlayerState({ ...getCurrentState(), preparingId: prepared?.id });
    const result = await getStationPlaylist(stationId, generation, { start: true, startingAtTrackId, prepared, transition });
    if (generation !== playbackGeneration) return getCurrentState();
    if (result.replacementStation) {
        currentStation = result.replacementStation;
        stationId = currentStation.stationId;
    }
    stationLoading = false;
    if (result.streamConflict) {
        await showStreamConflict(stationId, generation);
        return getCurrentState();
    }
    currentPlaylist = result.tracks || [];
    if (transition && result.preparedId) transition.fallback = 'The buffered audio no longer matched or was unavailable';
    recentSongs.prioritize(currentPlaylist, 0, mix?.smart);
    isPaused = currentPlaylist.length === 0 || pauseAtStart !== pauseRevision;
    if (result.error) sendToUI('UI:ERROR', { message: result.error });
    else if (!currentPlaylist.length) sendToUI('UI:ERROR', { message: 'No songs were available for this station. Press Play to try again.' });
    if (currentPlaylist.length) {
        // After a background conflict, wait for the player to actually hear
        // a fresh station start. A foreground conflict still needs approval.
        if (mix?.preloadBlocked && !result.preparedId) mix.preloadBlocked.resumeGeneration = generation;
        rememberTrack(currentPlaylist[0]);
        reportStationStart(currentPlaylist[0]);
    }
    sendPlayerState({ ...getCurrentState(), preparedId: result.preparedId,
        ...(preloadTransition ? { preloadTransition: true,
            preloadReason: result.preparedId ? 'The buffered audio no longer matched or was unavailable' : preloadReason } : {}) });
    return getCurrentState();
}

function skipTrack(recovering = false, ending = null) {
    if (streamReclaimed || stationLoading) return Promise.resolve(getCurrentState());
    if (skipOperation?.generation === playbackGeneration) {
        // Next may already be waiting on a refill when the audio finishes.
        if (ending && skipOperation.track === currentPlaylist[currentTrackIndex]) {
            // A consecutive weighted turn is still in the bag. Save the
            // finished song even if we leave this mix before the refill lands.
            if (!skipOperation.ending && activeMix?.weights) rememberRound(activeMix, true);
            skipOperation.ending = ending;
        }
        return skipOperation.promise;
    }
    const operation = { generation: playbackGeneration, pauseRevision, track: currentPlaylist[currentTrackIndex], ending };
    skipOperation = operation;
    operation.promise = (async () => {
        // A natural song ending during a mode change must wait for the fresh mix.
        if (stationModeChange?.generation === operation.generation) {
            const result = await stationModeChange.promise;
            // A failed resume must stay paused even if Next was queued meanwhile.
            if (!result.success && isPaused) return getCurrentState();
        }
        if (operation.generation !== playbackGeneration || streamReclaimed ||
            currentPlaylist[currentTrackIndex] !== operation.track) return getCurrentState();
        // A rejected mode change can hand the end back to Next. Resume
        // Up next before starting a potentially slow radio refill.
        if (operation.ending && operation.pauseRevision === pauseRevision &&
            pendingSelection?.revision !== selectionRevision && canAdvanceQueue()) {
            skipOperation = null;
            return { success: await playQueued(songQueue[0], operation.ending) };
        }
        if (activeMix) {
            // Unequal weights can give this station consecutive turns. Leave
            // the next one in the bag until its song is available. A failed
            // refill or a detour through Up next still belongs to this song.
            // The system wake timer can be late. Recheck before deciding
            // that another song from this playlist is needed.
            if (activeMix.weights && activeMix.snoozes) syncMixRounds(activeMix);
            if (activeMix.weights && peekMixStation(activeMix) === currentStation?.stationId) {
                if (operation.ending) rememberRound(activeMix, true);
                return advanceTrack(operation, recovering, activeMix);
            }
            const next = nextMixStation(activeMix);
            if (!next) {
                sendToUI('UI:ERROR', { message:'No stations left in your local mix. Edit Shuffle Stations.' });
                // Next and natural endings originate without a user Pause.
                // Stop the element and update the controls before the network reply.
                if (operation.ending) rememberTrackEnd(operation.ending);
                const paused = pausePlayer();
                sendPlayerState({ ...getCurrentState(), pausePlayback: true });
                return paused;
            }
            if (next !== currentStation?.stationId) {
                const ready = mixPreparation?.ready && mixPreparation.stationId === next && preparationCurrent(mixPreparation);
                const trigger = recovering ? 'recovery' : operation.ending ? 'natural' : 'skip';
                return playStation(next, null, activeMix, { prepared: ready ? mixPreparation : null, recovering, trigger });
            }
        }
        return advanceTrack(operation, recovering);
    })().finally(() => {
        if (skipOperation === operation) skipOperation = null;
    });
    return operation.promise;
}

// A background refresh must not replace the current song, move its cursor
// or mark an unheard song as played. Only future station URLs need renewing.
function refreshStationAudio() {
    if (!currentStation || streamReclaimed || stationLoading || stationModeChange) return;
    cancelMixPreparation();
    currentPlaylist.splice(currentTrackIndex + 1);
    sendPlayerState({ ...getCurrentState(), resetMixPreload: true });
    if (!currentPlaylist[currentTrackIndex] || (activeMix && peekMixStation(activeMix) !== currentStation.stationId)) return;
    // The refill itself can trigger renewal. Share it without waiting on
    // the request that needs this callback to return before it can finish.
    void refillPlaylist();
}

function refillPlaylist(generation = playbackGeneration) {
    if (generation !== playbackGeneration || !currentStation || streamReclaimed || stationLoading ||
        stationModeChange?.generation === generation) return Promise.resolve({ tracks: [] });
    if (playlistRefill?.generation === generation) return playlistRefill.promise;
    const operation = { generation, stationId: currentStation.stationId };
    playlistRefill = operation;
    operation.promise = (async () => {
        try {
            const result = await getStationPlaylist(operation.stationId, generation);
            if (generation !== playbackGeneration || streamReclaimed) return { tracks: [] };
            if (result.streamConflict) {
                // A declined prompt can be approved later with Play, after
                // the original Next operation is gone. Ignore idle refills.
                if (activeMix && skipOperation?.generation === generation && skipOperation.waitingForRepeat) {
                    activeMix.repeatTakeoverGeneration = generation;
                }
                await showStreamConflict(operation.stationId, generation);
                return { tracks: [], streamConflict: true };
            }
            if (result.tracks?.length) {
                currentPlaylist.push(...result.tracks);
                // Queue changes need to reach the artwork preloader while the
                // current song is still playing, including after a slow refill.
                sendPlayerState(getCurrentState());
            }
            return result;
        } catch {
            return { tracks: [], error: 'Failed to load playlist. Please try again.' };
        } finally {
            if (playlistRefill === operation) playlistRefill = null;
        }
    })();
    return operation.promise;
}

function recoverAudio(expected) {
    if (catalogSession) {
        if (!matchesCurrentTrack(expected) || isPaused) return Promise.resolve({ success: false });
        return changeCatalogTrack('refresh', expected);
    }
    if (!matchesCurrentTrack(expected) ||
        !currentStation || isPaused || streamReclaimed) return Promise.resolve({ success: false });
    if (audioRecovery?.generation === playbackGeneration && stationLoading) return audioRecovery.promise;
    if (stationLoading || stationModeChange?.generation === playbackGeneration) return Promise.resolve({ success: false });

    cancelMixPreparation();
    const operation = { generation: ++playbackGeneration, pauseRevision };
    const stationId = currentStation.stationId;
    audioRecovery = operation;
    // An older background refill may contain the same expired URLs. Its result
    // must not rejoin this queue or publish an error after recovery succeeds.
    playlistRefill = null;
    stationModesRead = null;
    if (stationModes.status === 'loading') stationModes = emptyStationModes();
    currentPlaylist = currentPlaylist.slice(0, currentTrackIndex + 1);
    stationLoading = true;
    sendPlayerState(getCurrentState());
    const isCurrent = () => operation.generation === playbackGeneration && !streamReclaimed;
    operation.promise = (async () => {
        try {
            // Continue the selected mode; starting the station again can reset it.
            const result = await getStationPlaylist(stationId, operation.generation);
            if (!isCurrent()) return { success: false };
            stationLoading = false;
            if (result.streamConflict) {
                await showStreamConflict(stationId, operation.generation);
                return { success: false };
            }
            if (activeMix && !eligibleMixStation(activeMix, stationId)) {
                // The broken source belongs to a retired station. Continue
                // the same automatic recovery without resetting its limit.
                if (isPaused || operation.pauseRevision !== pauseRevision) {
                    sendPlayerState(getCurrentState());
                    return { success: false };
                }
                await skipTrack(true);
                return { success: !isPaused && !streamReclaimed };
            }
            if (result.error || !result.tracks?.[0]?.audioURL || !result.tracks[0].trackToken) {
                throw new Error('No fresh audio available');
            }
            currentTrackIndex = currentPlaylist.length;
            recentSongs.prioritize(result.tracks, 0, activeMix?.smart);
            currentPlaylist.push(...result.tracks);
            // Pausing while the request was pending must still win.
            isPaused = isPaused || operation.pauseRevision !== pauseRevision;
            const track = currentPlaylist[currentTrackIndex];
            rememberTrack(track);
            reportStationStart(track);
            // Pandora may return the same entry. Reload even then: an audio
            // element with a terminal error cannot recover by play() alone.
            sendPlayerState({ ...getCurrentState(), reloadAudio: true });
            return { success: true };
        } catch {
            if (isCurrent()) {
                stationLoading = false;
                isPaused = true;
                sendPlayerState({ ...getCurrentState(), pausePlayback: true });
                sendToUI('UI:ERROR', { message: 'Could not refresh the songs. Check your connection and press Play to try again.' });
            }
            return { success: false };
        }
    })();
    return operation.promise;
}

async function advanceTrack(operation, recovering, repeatedTurn = null) {
    const { generation, pauseRevision: requestedPauseRevision } = operation;
    const nextIndex = currentTrackIndex + 1;
    // Refill in the background; a playable queued song must never wait for it.
    const refill = nextIndex >= currentPlaylist.length - 2 ? refillPlaylist(generation) : null;
    let result;
    if (nextIndex >= currentPlaylist.length) {
        operation.waitingForRepeat = !!repeatedTurn;
        result = await refill;
        // An empty radio playlist can take seconds to refill. Let a newer
        // selection finish and check Up next again before consuming a song
        // or stopping on a failed refill.
        while (operation.ending && skipOperation === operation && generation === playbackGeneration &&
            pendingSelection?.revision === selectionRevision) await pendingSelection.promise;
        if (skipOperation !== operation || generation !== playbackGeneration || streamReclaimed || result?.streamConflict) return getCurrentState();
        if (operation.ending && requestedPauseRevision === pauseRevision && canAdvanceQueue()) {
            skipOperation = null;
            return { success: await playQueued(songQueue[0], operation.ending) };
        }
        if (activeMix && !eligibleMixStation(activeMix, currentStation.stationId) && requestedPauseRevision === pauseRevision) {
            // The last eligible member may disappear during a single-station refill.
            skipOperation = null;
            return skipTrack(recovering, operation.ending);
        }
    }
    if (repeatedTurn) {
        // A different station may wake during the refill. Only commit a
        // repeated turn if its playlist is usable and it is still next.
        const available = nextIndex < currentPlaylist.length;
        if (!available) syncMixRounds(repeatedTurn);
        const next = available ? nextMixStation(repeatedTurn, currentStation.stationId) : peekMixStation(repeatedTurn);
        if (next !== currentStation.stationId) {
            skipOperation = null;
            if (requestedPauseRevision !== pauseRevision) {
                if (operation.ending) pauseAtTrackEnd(operation.ending);
                return getCurrentState();
            }
            return skipTrack(recovering, operation.ending);
        }
    }
    if (nextIndex >= currentPlaylist.length) {
        // Play should retry the refill, not resume the ended media element.
        if (operation.ending) rememberTrackEnd(operation.ending);
        isPaused = true;
        sendToUI('UI:ERROR', { message: result?.error || 'No more tracks available. Please try playing the station again.' });
        sendPlayerState({ ...getCurrentState(), pausePlayback: true });
        return getCurrentState();
    }
    const previous = currentPlaylist[currentTrackIndex];
    recentSongs.prioritize(currentPlaylist, nextIndex, activeMix?.smart);
    currentTrackIndex = nextIndex;
    if (requestedPauseRevision === pauseRevision) isPaused = false;
    const track = currentPlaylist[currentTrackIndex];
    rememberTrack(track);
    reportStationStart(track);
    // Refilled playlists can repeat the exact entry. The element is still
    // ended, so even identical URLs and tokens must start from the beginning.
    sendPlayerState({ ...getCurrentState(), reloadAudio: track.trackToken === previous?.trackToken });
    return getCurrentState();
}

// Only Radio Home and the expanded player request modes for the current station.
async function loadStationModes(stationId) {
    if (!currentStation || activeMix || isShuffleStation(currentStation) || stationId !== currentStation.stationId || stationLoading || streamReclaimed) {
        return { success: false };
    }
    if (stationModeChange?.generation === playbackGeneration) return { success: false };
    if (stationModesRead?.generation === playbackGeneration) return stationModesRead.promise;
    const operation = { generation: playbackGeneration };
    stationModesRead = operation;
    stationModes = { ...stationModes, status: 'loading', error: null };
    sendPlayerState(getCurrentState());
    operation.promise = (async () => {
        try {
            const result = await api.getStationModes(stationId, {
                isCurrent: () => operation.generation === playbackGeneration && stationModesRead === operation
            });
            if (operation.generation !== playbackGeneration || stationModesRead !== operation) return { success: false };
            stationModes = result.success
                ? { ...result, status: 'ready', error: null }
                : { ...emptyStationModes(), status: 'error', error: result.error };
            sendPlayerState(getCurrentState());
            if (result.streamConflict) await showStreamConflict(stationId, operation.generation);
            return result;
        } catch {
            const result = { success: false, error: 'Could not load station modes. Please try again.' };
            if (operation.generation === playbackGeneration && stationModesRead === operation) {
                stationModes = { ...emptyStationModes(), status: 'error', error: result.error };
                sendPlayerState(getCurrentState());
            }
            return result;
        } finally {
            if (stationModesRead === operation) stationModesRead = null;
        }
    })();
    return operation.promise;
}

function changeStationMode(stationId, modeId) {
    if (!currentStation || activeMix || isShuffleStation(currentStation) || stationId !== currentStation.stationId || stationLoading || streamReclaimed ||
        stationModeChange?.generation === playbackGeneration || stationModes.status !== 'ready') {
        return Promise.resolve({ success: false, error: 'Wait for the station to be ready, then try again.' });
    }
    const mode = stationModes.modes.find(item => item.id === modeId);
    if (!stationModes.available || !mode?.available) {
        return Promise.resolve({ success: false, error: 'That mode is not available on this station.' });
    }
    if (stationModes.currentModeId === modeId) return Promise.resolve({ success: true });

    // A mode request supersedes an old refill, even if the audio already
    // ended. Preserve that end until the new mode actually starts a song.
    const index = currentTrackIndex;
    const interruptedEnd = selectionEnd();
    supersedeSelection();
    tuningSource = { index, generation: playbackGeneration };
    const operation = { generation: ++playbackGeneration };
    stationModeChange = operation;
    stationModesRead = null;
    playlistRefill = null;
    stationModes = { ...stationModes, error: null };
    // Discard the old queue immediately, but keep the current audio until the
    // requested mode and a fresh playable track have both been confirmed.
    currentPlaylist = currentPlaylist.slice(0, currentTrackIndex + 1);
    sendPlayerState(getCurrentState());
    const isCurrent = () => operation.generation === playbackGeneration && !streamReclaimed;
    operation.promise = (async () => {
        try {
            const result = await writeStationMode(stationId, modeId, { isCurrent });
            if (!isCurrent() || result.cancelled) return { success: false };
            if (result.streamConflict) {
                await showStreamConflict(stationId, operation.generation);
                return { success: false };
            }
            if (!result.success) {
                // Read back a lost setter response, but never recover a change
                // rejected before submission (such as a failed Premium check).
                const actual = result.modes || result.modeRequestSent === false ? result : await api.getStationModes(stationId);
                if (!isCurrent()) return { success: false };
                if (actual.streamConflict) {
                    await showStreamConflict(stationId, operation.generation);
                    return { success: false };
                }
                if (!actual.success || !actual.available || actual.currentModeId !== modeId ||
                    !actual.modes?.some(item => item.id === modeId && item.available)) {
                    stationModes = actual.modes
                        ? { ...actual, status: 'ready', error: result.error }
                        : { ...emptyStationModes(), status: 'error', error: result.error };
                    return { success: false };
                }
                // The response was lost but Pandora confirms the requested mode.
                // Continue through the same fresh-song and verification checks.
            }

            // Continue the existing station, rather than starting it again (which
            // can reset its tuning). Do not play from the previous queued mix.
            const playlist = await stationFragment(stationId, false);
            if (!isCurrent()) return { success: false };
            if (playlist.streamConflict) {
                await showStreamConflict(stationId, operation.generation);
                return { success: false };
            }
            const confirmed = await api.getStationModes(stationId);
            if (!isCurrent()) return { success: false };
            if (confirmed.streamConflict) {
                await showStreamConflict(stationId, operation.generation);
                return { success: false };
            }
            if (!confirmed.success) {
                stationModes = { ...emptyStationModes(), status: 'error', error: confirmed.error };
                return { success: false };
            }
            const keptMode = confirmed.available && confirmed.currentModeId === modeId &&
                confirmed.modes?.some(item => item.id === modeId && item.available);
            // A failed direct start can leave a pending restore. An explicit,
            // confirmed choice now takes precedence, even across sign-out.
            if (keptMode && config.getShuffleReturnMode(stationId) !== null) {
                config.setShuffleReturnMode(stationId, null);
            }
            const nextTrack = playlist.tracks?.[0];
            const canAdvance = !!(keptMode && !playlist.error && nextTrack?.audioURL && nextTrack?.trackToken);
            stationModes = {
                ...confirmed, status: 'ready',
                error: !keptMode ? 'Pandora did not keep that mode active. Choose another available mode.'
                    : playlist.error || (!canAdvance ? 'The mode changed, but a new song could not be loaded. Try Next again.' : null)
            };
            if (canAdvance) {
                if (isPaused) {
                    // Changing modes requests playback, but resuming still needs
                    // Pandora's approval and must never silently take over a device.
                    const resumed = await api.playbackResumed(false);
                    if (!isCurrent()) return { success: false };
                    if (resumed.streamConflict) {
                        await showStreamConflict(stationId, operation.generation);
                        return { success: false };
                    }
                    if (!resumed.success) {
                        stationModes.error = resumed.error || 'The mode changed, but playback could not resume. Please try Play again.';
                        return { success: false, error: stationModes.error };
                    }
                }
                // A fresh fragment can repeat the same URL and token. In
                // that case the renderer still needs to restart the element.
                operation.reloadAudio = nextTrack.trackToken === currentPlaylist[currentTrackIndex]?.trackToken;
                currentTrackIndex = currentPlaylist.length;
                applyNewerFeedback(playlist, stationId);
                currentPlaylist.push(...playlist.tracks);
                // Starting the new mode starts its song, regardless of the old
                // song's pause state. Pause works normally on the new song.
                isPaused = false;
                // A Next waiting on this operation must not skip this fresh song too.
                rememberTrack(nextTrack);
                api.trackStarted(stationId, nextTrack.trackToken);
            }
            return { success: canAdvance, error: stationModes.error };
        } catch {
            if (isCurrent()) stationModes = { ...emptyStationModes(), status: 'error', error: 'Could not confirm the station mode. Please try again.' };
            return { success: false };
        } finally {
            if (stationModeChange === operation) {
                stationModeChange = null;
                const waiting = skipOperation?.generation === operation.generation;
                const ending = isCurrent() && currentTrackIndex === index && (interruptedEnd || (waiting && skipOperation.ending));
                // A manual Next during tuning owns the same natural end.
                if (ending && waiting) skipOperation.ending ??= ending;
                if (ending && isPaused) rememberTrackEnd(ending);
                sendPlayerState({ ...getCurrentState(), reloadAudio: operation.reloadAudio });
                // A Next received during tuning already waits on this promise.
                if (ending && !isPaused && !waiting) await skipTrack(false, ending);
            }
        }
    })();
    return operation.promise;
}

// Validate both before buffering and before switching. A late load must not
// interrupt a skip, a pause, a new station, a mode change or another login.
function findReplay(token, expected) {
    if (!expected?.trackToken || !matchesCurrentTrack(expected) || !currentStation || catalogSession ||
        stationLoading || streamReclaimed || pendingSelection || stationModeChange || skipOperation) return;
    if (expected.previous === true) return token === null ? previousStationSong() : undefined;
    if (expected.trackToken === token || typeof token !== 'string') return;
    const item = recentHistory(currentPlaylist[currentTrackIndex]).findLast(row => row.trackToken === token);
    if (item && replayKind(item) === 'station') return item;
}

ipcMain.handle('PLAYER:PREPARE_REPLAY', (event, token, expected) => {
    if (!isAppRenderer(event)) return null;
    const item = findReplay(token, expected);
    if (!item) return null;
    const id = ++replaySequence;
    pendingReplay = { id, item, token, expected, selectionRevision, pauseRevision, expires: Date.now() + 15000 };
    return { id, audioURL: replaySources.get(item).track.audioURL };
});

ipcMain.handle('PLAYER:REPLAY', async (event, id) => {
    if (!isAppRenderer(event) || !pendingReplay || pendingReplay.id !== id) return false;
    const request = pendingReplay;
    pendingReplay = null;
    const { item, expected } = request;
    const valid = () => request.id === replaySequence && request.expires > Date.now() &&
        request.selectionRevision === selectionRevision && request.pauseRevision === pauseRevision &&
        findReplay(request.token, expected) === item;
    if (!valid()) return false;
    if (isPaused) {
        const result = await api.playbackResumed(false);
        if (!valid()) return false;
        if (result.streamConflict) void showStreamConflict(currentStation.stationId);
        if (!result.success || result.streamConflict) return false;
    }
    const source = replaySources.get(item);
    cancelMixPreparation();
    playbackGeneration++;
    selectionRevision++;
    playlistRefill = null;
    stationModesRead = null;
    if (stationModes.status === 'loading') stationModes = emptyStationModes();
    // Replace just the current slot. The upcoming queue, station and Shuffle
    // round continue normally at the end, even for a replay from another station.
    const rating = item.feedback === 'liked' ? 1 : item.feedback === 'disliked' ? -1 : 0;
    currentPlaylist[currentTrackIndex] = { ...source.track, replayStationId: source.stationId,
        rating, songRating: rating, feedbackId: item.feedbackId };
    songHistory.splice(songHistory.indexOf(item), 1);
    songHistory.push(item);
    stationBackSteps = expected.previous === true ? stationBackSteps + 1 : 0;
    isPaused = false;
    api.trackStarted(source.stationId, item.trackToken);
    sendPlayerState({ ...getCurrentState(), replayId: id });
    return true;
});

// A recording can have opposite ratings on two stations. A replay can also
// occupy multiple playlist slots, even after Shuffle has moved to a new station.
function sameStationSong(track, stationId, item) {
    return String(stationId) === String(item.stationId) &&
        ((item.trackToken && track.trackToken === item.trackToken) ||
            (item.catalogId && SmartShuffle.recordingId(track) === item.catalogId));
}

function applyStationFeedback(tracks, stationId, item) {
    const rating = item.feedback === 'liked' ? 1 : item.feedback === 'disliked' ? -1 : 0;
    for (const track of tracks) {
        if (track.catalogId || !sameStationSong(track, track.replayStationId || track.stationId || stationId, item)) continue;
        track.rating = track.songRating = rating;
        track.feedbackId = item.feedbackId;
    }
}

// A Library edit can concern a buffered song we have never played. Keep the
// last 50 confirmed changes for this session, independent of Recently played.
// Only a playlist read begun before an edit needs the local correction.
let feedbackRevision = 0;
const confirmedRatings = [];
const pendingRatings = new Set();
function applyNewerFeedback({ tracks, feedbackRevision: version }, stationId) {
    if (!tracks?.length || version === feedbackRevision) return;
    for (const item of confirmedRatings) {
        if (item.version > version) applyStationFeedback(tracks, stationId, item);
    }
}

// Player, History and Library may all target the same rating. Serialize edits
// to that station and recording without locking unrelated songs or playback.
async function changeFeedback(track, positive, submit) {
    const target = library;
    const account = accountRevision;
    const stationId = track.replayStationId || track.stationId || currentStation?.stationId;
    const catalogId = SmartShuffle.recordingId(track);
    const key = JSON.stringify([account, String(stationId), catalogId || track.trackToken]);
    if (pendingRatings.has(key)) return { success: false, error: 'This rating is already being updated.' };
    pendingRatings.add(key);
    try {
        const result = await submit();
        if (!result.success) return result;
        if (account !== accountRevision) return { success: false };
        // A simultaneous sync may already have stored a newer, opposite rating.
        const replaced = !track.trackToken && typeof result.replacement === 'boolean';
        const value = replaced ? result.replacement : positive;
        const feedbackId = result.feedbackId || null;
        const feedback = value === null ? null : value ? 'liked' : 'disliked';
        const change = { stationId, catalogId, trackToken: track.trackToken, feedback, feedbackId, version: ++feedbackRevision };
        confirmedRatings.push(change);
        if (confirmedRatings.length > 50) confirmedRatings.shift();
        for (const row of songHistory) {
            if (row.stationFeedback === false || !sameStationSong(row, row.stationId, change)) continue;
            row.feedback = feedback;
            row.feedbackId = feedbackId;
        }
        applyStationFeedback(currentPlaylist, currentStation?.stationId, change);
        if (!replaced && target && target === library && stationId) {
            target.rate(stationId, {
                id: catalogId, name: track.songTitle,
                artist: track.artistName, album: track.albumTitle,
                duration: track.trackLength || track.duration, image: track.coverArt || PandoraAPI.getHighResArt(track.albumArt)
            }, positive);
        }
        return { success: true };
    } finally {
        pendingRatings.delete(key);
    }
}

async function setTrackFeedback(isPositive) {
    const track = currentPlaylist[currentTrackIndex];
    if (track?.catalogId) return { success: false, error: 'Thumbs are available on stations.' };
    if (!track?.trackToken) return { success: false, error: 'No track selected.' };
    if (feedbackForTrack(track) === (isPositive ? 'thumbUp' : 'thumbDown')) return { success: true };
    const selection = selectionRevision;
    const pause = pauseRevision;
    const result = await changeFeedback(track, isPositive, () => api.addFeedback(track.trackToken, isPositive));
    if (!result.success) {
        sendPlayerState(getCurrentState());
        return { success: false, error: 'Could not save your thumb. Please try again.' };
    }
    // A later selection, mode change or pause wins over a delayed dislike.
    if (!isPositive && currentPlaylist[currentTrackIndex] === track &&
        selection === selectionRevision && pause === pauseRevision && pendingSelection?.revision !== selectionRevision) {
        if (canAdvanceQueue()) {
            sendPlayerState(getCurrentState());
            await playQueued(songQueue[0], {}, { skipDisliked: true, skipStation: true });
        } else await skipTrack();
    } else sendPlayerState(getCurrentState());
    return { success: true };
}

// Thumb a song that has already played (Recently Played). Unlike the current
// song, a past song is never skipped, since it is no longer playing.
async function setHistoryFeedback(isPositive, trackToken) {
    const histItem = songHistory.find(h => h.trackToken === trackToken);
    if (!histItem) return { success: false, error: 'That song is no longer in your history.' };
    if (histItem.stationFeedback === false) return { success: false, error: 'Thumbs are available on stations.' };
    const wanted = isPositive ? 'liked' : 'disliked';
    if (histItem.feedback === wanted) return { success: true };
    const result = await changeFeedback(histItem, isPositive, () => api.addFeedback(trackToken, isPositive));
    if (!result.success) {
        sendPlayerState(getCurrentState());
        return { success: false, error: 'Could not save your thumb. Please try again.' };
    }
    sendPlayerState(getCurrentState());
    return { success: true };
}

// An optional trackToken targets a song other than the one currently playing.
const isPastTrack = trackToken => !!trackToken && trackToken !== currentPlaylist[currentTrackIndex]?.trackToken;
async function thumbUp(trackToken) {
    return isPastTrack(trackToken) ? setHistoryFeedback(true, trackToken) : setTrackFeedback(true);
}
async function thumbDown(trackToken) {
    return isPastTrack(trackToken) ? setHistoryFeedback(false, trackToken) : setTrackFeedback(false);
}

// ============================================================================
// IPC Handlers
// ============================================================================

// Initialize app
function isAppRenderer(event) {
    return event.sender === uiWindow?.webContents &&
        (!event.senderFrame || event.senderFrame === uiWindow.webContents.mainFrame);
}

// A window close or sign-out can start the final cache write before app.quit().
const closingLibraries = new Set();
function closeLibrary() {
    playlistLookup = null;
    browsedPlaylists.clear();
    if (!library) return;
    const closing = library.close();
    library = null;
    closingLibraries.add(closing);
    const finished = () => closingLibraries.delete(closing);
    closing.then(finished, finished);
}

ipcMain.handle('LIBRARY:SYNC', (event, session) => isAppRenderer(event) && !playbackBlocked() &&
    session === accountRevision && !!library?.start());
ipcMain.handle('LIBRARY:CANCEL', (event, session) => isAppRenderer(event) && !playbackBlocked() &&
    session === accountRevision && !!library?.cancel());
ipcMain.handle('LIBRARY:ALBUM_ORDER', (event, session, id) => {
    if (isAppRenderer(event) && !playbackBlocked() && session === accountRevision) return library?.loadAlbumOrder(id);
});

ipcMain.handle('LIBRARY:SET_COLLECTED', (event, session, item) => {
    if (!isAppRenderer(event) || playbackBlocked() || session !== accountRevision || !library) {
        return { success: false, error: 'Reopen the library and try again.' };
    }
    return library.setCollected(item?.id, item?.collected);
});

ipcMain.handle('LIBRARY:REMOVE_RATING', async (event, session, rating) => {
    const { stationId, recordingId, positive } = rating || {};
    if (!isAppRenderer(event) || playbackBlocked() || session !== accountRevision || !library ||
        typeof stationId !== 'string' || typeof recordingId !== 'string' || typeof positive !== 'boolean') {
        return { success: false, error: 'Reopen the library and try again.' };
    }
    const result = await changeFeedback({ stationId, catalogId: recordingId }, null,
        () => library.deleteRemoteRating(stationId, recordingId, positive));
    if (result.success) sendPlayerState(getCurrentState());
    return result;
});

ipcMain.handle('DIAGNOSTICS:REPORT', event => isAppRenderer(event) ? diagnostics?.report(shuffleTrace?.report()) : null);
ipcMain.handle('DIAGNOSTICS:STARTUP_NOTICE', event =>
    isAppRenderer(event) && diagnostics?.takeStartupNotice() === true);
ipcMain.handle('DIAGNOSTICS:OPEN_ISSUES', async event => {
    if (!isAppRenderer(event)) return false;
    await shell.openExternal('https://github.com/MitchellBrovarnik/Panedora/issues');
    return true;
});
ipcMain.handle('DIAGNOSTICS:APPEARANCE', (event, report) => {
    if (!isAppRenderer(event)) return;
    if (APPEARANCE_STATUSES.has(report?.theme) && APPEARANCE_STATUSES.has(report?.effect)) {
        diagnostics?.record('Appearance restored', { theme: report.theme, effect: report.effect });
    } else if (report?.changed === 'theme' || report?.changed === 'effect') {
        diagnostics?.record('Appearance changed', { setting: report.changed });
    }
});

ipcMain.handle('SHORTCUTS:GET', event => isAppRenderer(event) ? keyboardShortcuts?.status() : null);
ipcMain.handle('SHORTCUTS:RECORD', (event, action) => {
    if (!isAppRenderer(event) || !keyboardShortcuts?.record(action)) return false;
    if (action !== null) uiWindow.webContents.focus();
    return true;
});
ipcMain.handle('SHORTCUTS:CAPTURE', (event, { action, input } = {}) =>
    isAppRenderer(event) && keyboardShortcuts?.capture(action, input) === true);
ipcMain.handle('SHORTCUTS:CLEAR', (event, action) =>
    isAppRenderer(event) && keyboardShortcuts?.clear(action) === true);
ipcMain.handle('SHORTCUTS:SET_BACKGROUND', (event, enabled) =>
    isAppRenderer(event) && keyboardShortcuts?.setBackground(enabled) === true);

ipcMain.handle('DISCORD:GET_STATUS', event => isAppRenderer(event) ? discordPresence?.getStatus() : null);
function warnUnsavedPreference(message) {
    sendToUI('UI:ERROR', { preferenceUnsaved: true, message });
}

ipcMain.handle('DISCORD:SET_ENABLED', (event, enabled) => {
    if (!isAppRenderer(event) || typeof enabled !== 'boolean' || !discordPresence) return null;
    if (enabled && !discordPresence.configured) return discordPresence.getStatus();
    if (config.setDiscordEnabled(enabled) === false) {
        if (enabled) return null;
        warnUnsavedPreference('Discord sharing is off, but it may turn back on after restart. Retry Save to keep it off.');
    }
    return discordPresence.setEnabled(enabled);
});
ipcMain.handle('NOTIFICATIONS:GET_ENABLED', event =>
    isAppRenderer(event) ? config.getSongNotificationsEnabled() : null);
ipcMain.handle('NOTIFICATIONS:SET_ENABLED', (event, enabled) => {
    if (!isAppRenderer(event) || typeof enabled !== 'boolean') return null;
    if (!config.setSongNotificationsEnabled(enabled)) return null;
    if (!enabled) songNotifications?.dispose();
    return config.getSongNotificationsEnabled();
});
ipcMain.handle('NOTIFICATIONS:PLAYBACK', (event, report) =>
    isAppRenderer(event) && songNotifications?.report(report) === true);

// Volume memory (stored in the same config file as the other installation settings)
ipcMain.handle('SETTINGS:AFTER_PLAYBACK', (event, value) => {
    if (!isAppRenderer(event) || !api?.hasPremiumAccess()) return null;
    if (value !== undefined && !config.setAfterPlayback(value)) return null;
    if (value !== undefined && catalogSession) sendQueueState();
    return config.getAfterPlayback();
});
ipcMain.handle('TRAY:GET', event => isAppRenderer(event) ? desktopTray?.status() : null);
ipcMain.handle('TRAY:PREVIOUS', (event, report) => {
    if (isAppRenderer(event) && typeof report?.previous === 'boolean' && matchesCurrentTrack(report) &&
        (catalogSession?.selection.album || previousStationSong())) desktopTray?.setPrevious(report.previous);
});
ipcMain.handle('TRAY:SET', (event, key, value) => isAppRenderer(event) ? desktopTray?.change(key, value) : null);
ipcMain.handle('SETTINGS:GET_VOLUME', event => isAppRenderer(event) ? config.getVolumeSettings() : null);
ipcMain.handle('SETTINGS:GET_NORMALIZE_VOLUME', event => isAppRenderer(event) ? config.getNormalizeVolume() : null);
ipcMain.handle('SETTINGS:SET_NORMALIZE_VOLUME', (event, enabled) => {
    if (!isAppRenderer(event) || typeof enabled !== 'boolean' || !config.setNormalizeVolume(enabled)) return null;
    return config.getNormalizeVolume();
});
ipcMain.handle('SETTINGS:GET_LEGACY_MINIPLAYER', event => isAppRenderer(event) ? config.getLegacyMiniplayer() : null);
ipcMain.handle('SETTINGS:SET_LEGACY_MINIPLAYER', (event, enabled) => {
    if (!isAppRenderer(event) || typeof enabled !== 'boolean') return null;
    if (config.setLegacyMiniplayer(enabled) === false) {
        warnUnsavedPreference('Could not save the miniplayer setting. Retry Save to keep it after restart.');
    }
    return config.getLegacyMiniplayer();
});
ipcMain.handle('SETTINGS:SAVE_VOLUME', (event, volume) => {
    if (!isAppRenderer(event) || typeof volume !== 'number' || !Number.isFinite(volume)) return false;
    if (config.setVolume(volume) === false) {
        warnUnsavedPreference('Could not save the volume. Retry Save to keep it after restart.');
        return false;
    }
    return true;
});

ipcMain.handle('DISCORD:PLAYBACK', (event, report) => {
    if (!isAppRenderer(event)) return false;
    return discordPresence?.reportPlayback(report) || false;
});

// Older installed builds have a profile but no version marker. A brand-new
// install gets a baseline immediately. Upgrades wait for the visible player.
function prepareWhatsNew(version = WHATS_NEW_RELEASE_VERSION) {
    if (!app.isPackaged) return { version: null, pending: process.argv.includes('--preview-whats-new') };
    // Stable patches share the original announcement, including its dismissal marker and notes.
    const announcement = parseVersion(version);
    if (!announcement || announcement.prerelease) return null;
    const [major, minor] = announcement.parts;
    const installed = parseVersion(app.getVersion());
    if (!installed || installed.prerelease || installed.parts[0] !== major || installed.parts[1] !== minor) return null;
    if (!config.hasProfile()) {
        config.setWhatsNewVersion(version);
        return { version, pending: false };
    }
    return { version, pending: config.getWhatsNewVersion() !== version };
}

ipcMain.handle('APP:WHATS_NEW_SHOWN', event => {
    if (!isAppRenderer(event) || !whatsNew?.pending) return;
    whatsNew.pending = false;
    if (whatsNew.version) config.setWhatsNewVersion(whatsNew.version);
});

ipcMain.handle('APP:RELEASE_NOTES', async event => {
    if (!isAppRenderer(event) || !whatsNew) return false;
    // Link to the highlights being shown, even when this build is a later patch.
    const tag = whatsNew.version ? '/tag/v' + encodeURIComponent(whatsNew.version) : '';
    try {
        await shell.openExternal('https://github.com/MitchellBrovarnik/Panedora/releases' + tag);
        return true;
    } catch { return false; }
});

ipcMain.handle('APP:CHECK_UPDATES', async event => {
    if (event.sender !== uiWindow?.webContents || !app.isPackaged || !updateChecker) return null;
    return updateChecker.check();
});

ipcMain.handle('APP:UPDATE_RESPONSE', async (event, { version, action } = {}) => {
    if (event.sender !== uiWindow?.webContents || updateResponsePending ||
        !updateChecker?.notice || updateChecker.notice.version !== version || !['download', 'later'].includes(action)) {
        return { success: false };
    }
    updateResponsePending = true;
    try {
        // The renderer and release response cannot supply an arbitrary URL.
        if (action === 'download') await shell.openExternal(DOWNLOAD_URL);
        return { success: updateChecker.dismiss(version) };
    } catch {
        return { success: false, error: 'Could not open the download page. Please try again.' };
    } finally {
        updateResponsePending = false;
    }
});

ipcMain.handle('APP:INIT', async () => {
    diagnostics?.record('Window initialized', { stationSelected: !!currentStation });
    // Ctrl+R replaces the renderer, but the native mini window stays open.
    // Restore its actual layout and expand control before sign-in can delay it.
    sendMiniPlayerMode();
    try {
        if (pendingLogout) await pendingLogout;
        // Always do a fresh login with saved credentials on startup.
        // Auth tokens expire between sessions, so restoring a stale token
        // just causes 401s that trigger the relogin cascade anyway.
        const restoreResult = await restoreSavedSession();
        if (restoreResult.cancelled) return { status: 'cancelled' };
        if (restoreResult.success) {
            return { status: 'authenticated' };
        }

        // If restoreSavedSession failed (no credentials or login rejected),
        // show the login screen. Don't wipe credentials — the user can retry.
        sendLoginStatus(false);
        if (restoreResult.error) {
            sendToUI('UI:ERROR', { message: restoreResult.error });
        }
        return { status: 'needsLogin' };
    } catch {
        console.error('[Main] App initialization failed.');
        sendLoginStatus(false);
        return { status: 'needsLogin' };
    }
});

// Login
ipcMain.handle('AUTH:LOGIN', async (event, { username, password }) => {
    try {
        if (pendingLogout) await pendingLogout;
        return await login(username, password);
    } catch {
        console.error('[Main] Sign-in failed.');
        return { error: 'Login failed. Please try again.' };
    }
});

ipcMain.handle('AUTH:RETRY_SAVE', event =>
    isAppRenderer(event) && !pendingLogout && !signOutUnsaved && config.flushProfile());

// A reload or a second click must not race the final pause report.
ipcMain.handle('AUTH:LOGOUT', () =>
    pendingLogout ??= logout().finally(() => { pendingLogout = null; }));

async function logout() {
    closeLibrary();
    cancelMixPreparation();
    resetShuffleHistory();
    accountRevision++;
    confirmedRatings.length = 0;
    currentStations = [];
    playbackGeneration++;
    selectionRevision++;
    releaseSelection();
    searchRevision++;
    sendToUI('UI:LOADING', { isLoading: false });
    cancelStreamPrompt();
    stationLoading = false;
    resetStationModes();
    // Capture the last track for the pause report, then detach it before
    // yielding. Media keys and late audio events must not find a live player.
    const pause = reportLogoutPause(accountRevision);
    catalogSession = null;
    setActiveMix(null);
    currentPlaylist = [];
    currentStation = null;
    streamReclaimed = false;
    isPaused = true;
    songHistory = [];
    stationBackSteps = 0;
    songQueue.length = 0;
    currentTrackIndex = -1;
    sendPlayerState(getCurrentState());
    discordPresence?.setPlayerState(null);
    songNotifications?.dispose();

    await pause;
    try {
        signOutUnsaved = api.logout() !== true;
    } catch {
        signOutUnsaved = true;
        console.error('[Main] Could not save sign-out.');
    }
    sendLoginStatus(false);
    return { success: !signOutUnsaved };
}

async function reportLogoutPause(account) {
    let timer;
    try {
        // A failed or stalled pause must never prevent local sign-out.
        const track = currentPlaylist[currentTrackIndex];
        const pause = catalogSession && track ? reportCatalogStop('pause', undefined, () => account === accountRevision) :
            !streamReclaimed && currentStation && track?.trackToken ? reportStationPause(track) : null;
        if (pause) await Promise.race([pause, new Promise(resolve => { timer = setTimeout(resolve, 2000); })]);
    } catch {
        console.warn('[Main] Could not report pause during sign-out.');
    } finally {
        clearTimeout(timer);
    }
}

// Player commands
ipcMain.handle('PLAYER:GET_STATION_MODES', (event, { stationId } = {}) => loadStationModes(stationId));
ipcMain.handle('PLAYER:SET_STATION_MODE', (event, { stationId, modeId } = {}) => changeStationMode(stationId, modeId));
ipcMain.handle('PLAYER:PREPARE_MIX', (event, expected) =>
    isAppRenderer(event) ? prepareMix(expected) : null);
ipcMain.handle('PLAYER:MIX_BUFFER', (event, id, ready) => {
    const slot = mixReplacement?.id === id ? mixReplacement : mixPreparation;
    if (!isAppRenderer(event) || !slot?.tracks || slot.id !== id || typeof ready !== 'boolean') return false;
    if (!ready || !preparationCurrent(slot)) {
        slot.mix.preloadReason = ready ? 'Playback changed while buffering' : 'The audio failed to buffer';
        if (slot.timing) slot.timing.attempt.status = slot.mix.preloadReason;
        releaseMixSlot(slot);
        return false;
    }
    slot.ready = true;
    if (slot.timing) {
        slot.timing.attempt.readyMs ??= shuffleTrace.elapsed(slot.timing.started);
        slot.timing.attempt.status = 'ready';
    }
    if (slot === mixReplacement) releaseMixSlot(mixPreparation);
    return true;
});
ipcMain.handle('PLAYER:SHUFFLE_HISTORY', (event, session, rows) => {
    if (!isAppRenderer(event) || !historySession || session !== historySession.id ||
        !recentSongs.restoreHistory(rows)) return false;
    historySession.finish();
    return true;
});
ipcMain.handle('PLAYER:HEARD', (event, expected) => {
    if (!isAppRenderer(event) || !expected?.trackToken || !matchesCurrentTrack(expected) ||
        stationLoading || streamReclaimed || isPaused) return;
    const track = currentPlaylist[currentTrackIndex];
    if (activeMix?.preloadBlocked?.resumeGeneration === playbackGeneration) {
        delete activeMix.preloadBlocked;
        sendPlayerState(getCurrentState());
    }
    if (activeMix) shuffleTrace?.heard(track, currentStation?.name, expected.usedPreloadedAudio, pauseRevision);
    recentSongs.remember(track);
    rememberHeardSource();
    if (isMiniPlayer || !activeMix?.fallbackTracks?.has(track) || !currentStation) return;

    // Notify once per station until the user changes this mix's mode.
    const notified = activeMix.notifiedStations ??= new Set();
    if (notified.has(currentStation.stationId)) return;
    notified.add(currentStation.stationId);
    return `${activeMix.tuneMode} is unavailable on ${currentStation.name || 'this station'}. Playing My Station instead.`;
});
ipcMain.handle('PLAYER:RECOVER_AUDIO', (event, expected) =>
    isAppRenderer(event) ? recoverAudio(expected) : { success: false });

ipcMain.handle('PLAYER:CMD', async (event, { action, value }) => {
    if (playbackBlocked()) return { success: false };
    switch (action) {
        case 'next':
            // Tuning bumps the generation before the renderer learns of it.
            // Identify the same entry before handling Pause or advancing.
            if (value?.natural && tuningSource?.index === currentTrackIndex &&
                value.trackIndex === currentTrackIndex && tuningSource.generation === value.playbackGeneration &&
                playbackGeneration === tuningSource.generation + 1) value = { ...value, playbackGeneration };
            // Search and Play now pause the outgoing element before opening
            // the new stream. Its end can cross the loading or failure reply.
            // A successful replacement invalidates this source immediately.
            if (value?.natural && isPaused && catalogSelectionSource?.generation === playbackGeneration &&
                catalogSelectionSource.index === currentTrackIndex) {
                if (Number.isInteger(value.playbackGeneration) && value.playbackGeneration >= catalogSelectionSource.firstGeneration &&
                    value.playbackGeneration < playbackGeneration) value = { ...value, playbackGeneration };
                if (stationLoading && !streamReclaimed && !catalogSession?.finished && !pendingTrackEnd() &&
                    value.trackToken && matchesCurrentTrack(value)) rememberTrackEnd(value);
            }
            if (value?.natural && isPaused) {
                // The OS or player button can pause before Chromium delivers
                // 'ended'. Stay paused, but let Play continue past this entry.
                if (!stationLoading && !streamReclaimed && !catalogSession?.finished && !pendingTrackEnd() &&
                    value.trackToken && matchesCurrentTrack(value)) {
                    // Next may have started a refill before Pause, when the
                    // end wasn't known yet. Keep the refill, but let the next
                    // Play or Replay decide whether to advance.
                    if (skipOperation?.generation === playbackGeneration && skipOperation.pauseRevision !== pauseRevision &&
                        skipOperation.track === currentPlaylist[currentTrackIndex] && !stationModeChange) skipOperation = null;
                    pauseAtTrackEnd(value);
                }
                return getCurrentState();
            }
            // A successful lookup can replace this mix without drawing from
            // it again. The outgoing station already finished, even if we
            // quit before the selection or queued song resolves.
            if (value?.natural && activeMix && !stationLoading && !pendingTrackEnd() &&
                (pendingSelection?.revision === selectionRevision || canAdvanceQueue()) &&
                matchesCurrentTrack(value)) rememberRound(activeMix, true);
            // A second choice can supersede the first while the audio is ending.
            // If both lookups fail, the same song still needs to advance.
            while (value?.natural && pendingSelection?.revision === selectionRevision) {
                if (!matchesCurrentTrack(value)) return getCurrentState();
                pendingSelection.ending = value;
                const pause = pauseRevision;
                await pendingSelection.promise;
                if (pause !== pauseRevision) return getCurrentState();
            }
            // A delayed audio error/end event must not advance a different song.
            if (value && !matchesCurrentTrack(value)) return getCurrentState();
            if (pendingTrackEnd()) {
                if (value?.natural) return getCurrentState();
                if (catalogSession && !canSkipCatalog(currentPlaylist[currentTrackIndex])) return { success: false };
                return resumePlayer();
            }
            if (canAdvanceQueue()) {
                if (catalogSession && !value?.natural && !currentPlaylist[currentTrackIndex]?.interactions?.includes('SKIP')) {
                    return { success: false };
                }
                return { success: await playQueued(songQueue[0], value ?? undefined, { skipStation: !value?.audioRecovery }) };
            }
            if (catalogSession) return changeCatalogTrack(value?.natural ? 'ended' : 'next', value);
            return await skipTrack(value?.audioRecovery === true, value?.natural ? value : null);
        case 'prev':
            if (catalogSession && value && !matchesCurrentTrack(value)) return getCurrentState();
            if (catalogSession) return changeCatalogTrack('previous', value);
            return { success: false };
        case 'replayCurrent': {
            const ended = pendingTrackEnd();
            if (!isAppRenderer(event) || !api?.hasPremiumAccess?.() || !isPaused || stationLoading ||
                streamReclaimed || !value?.trackToken || !matchesCurrentTrack(value) ||
                (!catalogSession?.finished && !ended) || !getCurrentState().canRestart) {
                return { success: false };
            }
            // Replay is a new choice even though the track stays the same.
            // Older lookups and delayed dislikes must not skip it.
            supersedeSelection();
            if (catalogSession) return changeCatalogTrack('replayCurrent', ended ?? undefined);
            return resumePlayer({ replayStation: true });
        }
        case 'thumbUp':
            return await thumbUp(value);
        case 'thumbDown':
            return await thumbDown(value);
        case 'toggle':
            return isPaused || streamReclaimed || (!currentStation && !catalogSession && songQueue.length)
                ? await resumePlayer() : await pausePlayer();
        case 'play':
            return await resumePlayer();
        case 'pause':
            return await pausePlayer(value);
        case 'volume':
            return { success: true, volume: value };
        case 'seek':
            return { success: true, seek: value };
        default:
            return { success: false, error: 'Unknown action' };
    }
});

ipcMain.handle('PLAYER:CATALOG_EVENT', async (event, report) => {
    if (!isAppRenderer(event) || !catalogSession || stationLoading || isPaused || !matchesCurrentTrack(report) ||
        !['started', 'progress'].includes(report.kind) || !Number.isFinite(report.elapsed)) return;
    const session = catalogSession;
    const track = currentPlaylist[currentTrackIndex];
    session.elapsed = Math.max(0, report.elapsed);
    const isCurrent = () => catalogSession === session && matchesCurrentTrack(report);
    try {
        await api.catalog.event(session.selection, track, report.kind, session.elapsed, isCurrent);
    } catch (error) {
        if (isCurrent() && !isPaused) {
            isPaused = true;
            session.needsRestart = true;
            sendPlayerState({ ...getCurrentState(), pausePlayback: true });
            sendToUI('UI:ERROR', { message: error.message });
        }
    }
});

// Undo feedback
ipcMain.handle('PLAYER:UNDO_FEEDBACK', async (event, { trackToken }) => {
    const histItem = songHistory.find(h => h.trackToken === trackToken);
    const track = currentPlaylist.find(t => t.trackToken === trackToken);
    const feedbackId = histItem ? histItem.feedbackId : track?.feedbackId;
    if (!feedbackId) {
        return { success: false, error: 'This saved thumb could not be removed here. You can change it in Pandora.' };
    }
    const result = await changeFeedback(histItem || track, null, () => api.deleteFeedback(feedbackId));
    if (result.success) sendPlayerState(getCurrentState());
    return result.success ? result : { success: false, error: 'Could not remove your thumb. Please try again.' };
});

// An ending follows only the latest choice. Wake waiters on replacement,
// cancellation or completion so an obsolete request cannot outlive the buffer.
function releaseSelection() {
    pendingSelection?.resolve();
    pendingSelection = null;
}

// Tuning and Replay replace an older choice without opening a new lookup.
function supersedeSelection() {
    selectionRevision++;
    if (pendingSelection) {
        releaseSelection();
        sendToUI('UI:LOADING', { isLoading: false });
    }
}

async function trackSelection(promise) {
    releaseSelection();
    const request = { revision: selectionRevision, ...Promise.withResolvers() };
    pendingSelection = request;
    try { return await promise; }
    finally { if (pendingSelection === request) releaseSelection(); }
}

ipcMain.handle('NAV:PLAY_URI', (event, payload) =>
    playbackBlocked() ? { success: false } : trackSelection(playUri(event, payload)));

// Only a listener's choice goes through here. Automatic returns, retries
// and every turn of a local mix go straight to playStation instead.
function selectStation(station, startingAtTrackId = null) {
    const selected = currentStations.find(item => item.stationId === station.stationId);
    const playedAt = new Date().toISOString();
    config.rememberStationPlayed(station.stationId, playedAt);
    if (selected) {
        selected.lastPlayed = playedAt;
        sendStations(currentStations);
    }
    return playStation(station.stationId, startingAtTrackId);
}

async function playUri(event, payload) {
    const uri = typeof payload === 'string' ? payload : payload?.uri;
    if (typeof uri !== 'string') return { error: 'Invalid URI format' };
    const selection = ++selectionRevision;
    const metadata = typeof payload === 'object' ? payload : {};

    // Parse URI: "type:id" or "type:prefix:id"
    const firstColon = uri.indexOf(':');
    if (firstColon === -1) return { error: 'Invalid URI format' };

    const type = uri.substring(0, firstColon);
    const id = uri.substring(firstColon + 1);

    if (type === 'catalog-track' || type === 'album' || type === 'playlist' ||
        (['song', 'track', 'TR'].includes(type) && api.hasPremiumAccess())) {
        if (!isAppRenderer(event) || !api.hasPremiumAccess()) return { error: 'On-demand playback requires Pandora Premium.' };
        sendToUI('UI:LOADING', { isLoading: false });
        const albumOptions = (type === 'album' || type === 'playlist') && metadata.startIndex !== undefined
            ? { startIndex: metadata.startIndex, shuffle: metadata.shuffle, trackId: metadata.trackId,
                repeat: metadata.repeat } : undefined;
        if (type === 'playlist') {
            // The renderer chooses a position, never the list of recordings
            // or their sources. A stale click must not start a different list.
            const openPlaylist = browsedPlaylists.get(id);
            if (!albumOptions || !openPlaylist || openPlaylist.revision !== metadata.revision ||
                !library?.store.playlist(id)) return { error: 'Reopen the playlist and try again.' };
            albumOptions.playlist = openPlaylist;
            albumOptions.revision = metadata.revision;
        }
        return changeCatalogTrack('select', { id, albumOptions });
    }
    const song = ['song', 'TR', 'track'].includes(type);
    if (type !== 'station' && !song && type !== 'artist' && type !== 'song-radio') {
        return { error: 'Unknown URI type' };
    }
    // A natural end may be waiting for this lookup. Pause cancels both the
    // automatic advance and this selection, even during a collection refresh.
    const pause = pauseRevision;
    const account = accountRevision;
    const current = () => selection === selectionRevision && pause === pauseRevision && account === accountRevision;
    sendToUI('UI:LOADING', { isLoading: true });
    try {
        if (type === 'station') {
            const directId = id.startsWith('ST:') ? id.split(':').at(-1) : id;
            const existing = currentStations.find(s => s.stationId === id || s.pandoraId === id ||
                s.stationFactoryPandoraId === id || s.stationId === directId);
            if (existing) {
                // Home cards can point to an old Shuffle ID.
                if (isShuffleStation(existing)) return playShuffle();
                return await selectStation(existing);
            }
            // A station factory needs to be added to the collection first.
            if (!id.startsWith('SF:')) {
                try {
                    return await playStation(directId);
                } catch {
                    if (!current()) return { success: false };
                    // Direct play failed. Try adding the station from its seed.
                }
            }
        }
        const station = await api.createStation(id);
        if (!current()) return { success: false };
        if (!station?.stationId) {
            return { error: type === 'station' ? 'Failed to play station' : 'Failed to create Pandora station' };
        }
        await loadStations(current, station.stationId);
        if (!current()) return { success: false };
        // Station radio can honor a requested song but does not guarantee it.
        return await selectStation(station, song ? metadata.pandoraId || id : null);
    } finally {
        if (selection === selectionRevision) sendToUI('UI:LOADING', { isLoading: false });
    }
}

// A local mix owns no synthetic tracks. Start one eligible station at a time
// through the normal session, pause, takeover and feedback paths.
function mixCandidates(ids) {
    const selected = ids && new Set(ids);
    return currentStations.filter(s => !isShuffleStation(s) && s.canShuffleStation !== false &&
        (!selected || selected.has(s.stationId))).map(s => s.stationId);
}

// Keep membership and weights intact. Zero means until manually woken;
// positive deadlines are absolute so closing Panedora never pauses a snooze.
function activeSnoozes(snoozes, ids) {
    if (!snoozes) return;
    const now = Date.now();
    const active = ids.filter(id => snoozes[id] === 0 || snoozes[id] > now);
    if (active.length) return Object.fromEntries(active.map(id => [id, snoozes[id]]));
}

function playableMixIds(mix) {
    const candidates = mixCandidates(mix.all ? null : mix.ids);
    if (!mix.snoozes) return candidates;
    const now = Date.now();
    return candidates.filter(id => mix.snoozes[id] !== 0 && !(mix.snoozes[id] > now));
}

function eligibleMixStation(mix, id) {
    return playableMixIds(mix).includes(id);
}

// A refresh can add or remove stations while the editor is open. Use the
// original checkboxes for edits to saved members, and current eligibility
// for additions. Only this account's saved preset can supply missing IDs.
function updatePresetMembers(previous, visible, editable, checked) {
    if (!Array.isArray(previous)) return visible;
    const selected = new Set(checked);
    const kept = previous.filter(id => !editable.has(id) || selected.has(id));
    const existing = new Set(previous);
    return kept.concat(visible.filter(id => !existing.has(id)));
}

// The bag is consumed from the end. Project the last few unplayed turns
// into the history so a preview at the boundary is safe to preload.
function shuffleRound(candidates, mix, prepared) {
    if (mix.weights && Object.keys(mix.weights).length) {
        const previous = mix.bag[0] ?? mix.currentId ?? mix.recentIds?.[0] ?? currentStation?.stationId;
        return SmartShuffle.weightedOrder(candidates, mix.weights, previous, prepared).reverse();
    }
    const gap = Math.floor(candidates.size / 2);
    const recent = mix.recentIds ?? [mix.currentId ?? currentStation?.stationId];
    // A station snoozed during its song still separates recent plays,
    // but must never be released back into the pool for this round.
    const newest = [...mix.bag, ...recent].filter(id =>
        candidates.has(id) || (mix.turnStarted && id === mix.currentId)).slice(0, gap);
    const blocked = new Set();
    const release = [];
    newest.forEach((id, age) => {
        if (!candidates.has(id) || blocked.has(id)) return;
        blocked.add(id);
        release[gap - age - 1] = id;
    });
    const pool = [...candidates].filter(id => !blocked.has(id));
    const bag = [];
    // Each turn releases one old station. Draw uniformly from the choices
    // available now, removing each pick so every station gets exactly one turn.
    for (let turn = 0; turn < candidates.size; turn++) {
        const ready = turn === 0 && prepared ? pool.indexOf(prepared) : -1;
        const pick = ready >= 0 ? ready : Math.floor(Math.random() * pool.length);
        bag.push(pool[pick]);
        pool[pick] = pool[pool.length - 1];
        pool.pop();
        if (release[turn] !== undefined) pool.push(release[turn]);
    }
    return bag.reverse();
}

// Keep enough of the next round for four distinct covers, even during a replay.
// Only playback advances the order. A collection refresh can prune missing IDs.
function syncMixRounds(mix, draw = false, requiredStation) {
    const eligible = new Set(playableMixIds(mix));
    // An empty collection cannot supply a replacement. Leave the selected
    // station and remaining turns intact for Play to retry after a refresh.
    if (draw && !eligible.size) return;
    // A collection refresh can temporarily hide a saved station. Put returning
    // turns at the end of the round so they don't displace a prepared song.
    const membershipChanged = mix.weights && (mix.deferred?.some(id => eligible.has(id)) ||
        mix.bag.some(id => !eligible.has(id)));
    if (mix.name) {
        if (mix.deferred?.length) mix.bag = mix.deferred.concat(mix.bag);
        mix.deferred = mix.bag.filter(id => !eligible.has(id));
        // The station may disappear after being drawn but before playback.
        if (draw && !mix.turnStarted && mix.currentId != null && !eligible.has(mix.currentId)) {
            mix.deferred.push(mix.currentId);
        }
    }
    mix.bag = mix.bag.filter(id => eligible.has(id));
    // The first draw of a new round can disappear while the outgoing
    // song is ending. Its turn never separated the two stations. Keep
    // the remaining order, delaying the last station if it is now next.
    if (eligible.size && mix.currentId != null && !eligible.has(mix.currentId)) {
        const recent = mix.recentIds.filter(id => eligible.has(id));
        if (draw) mix.recentIds = recent;
        if (!mix.turnStarted && !mix.weights && mix.bag.length && mix.bag.at(-1) === recent[0] && eligible.size > 1) {
            const repeat = mix.bag.pop();
            // If only the repeat was left, let a newly eligible station
            // open the next round instead.
            if (mix.bag.length) {
                const gap = Math.floor(eligible.size / 2);
                mix.bag.splice(Math.max(0, mix.bag.length - gap), 0, repeat);
            }
            mix.nextBag = null;
        }
    }
    if (mix.weights && (membershipChanged || (mix.currentId != null && !eligible.has(mix.currentId)))) {
        // A returning station may now have most of the remaining turns.
        // Space those turns around a still-valid preload, never ahead of it.
        const order = mix.bag.reverse();
        const pinned = mixPreparation?.mix === mix && mixPreparation.stationId === order[0];
        const previous = pinned ? order[0] : mix.recentIds?.find(id => eligible.has(id));
        mix.bag = SmartShuffle.spaceTurns(order, previous, pinned ? 1 : 0).reverse();
    }
    const previous = mix.bag[0] ?? mix.currentId ?? currentStation?.stationId;
    if (mix.nextBag && (!SmartShuffle.matchesRound(mix.nextBag, eligible, mix.weights) ||
        (eligible.size > 1 && mix.nextBag.at(-1) === previous))) {
        // Snoozing or waking a station already heard this round changes the
        // next round's membership. Keep a usable first song if spacing allows.
        const prepared = !mix.bag.length && mixPreparation?.mix === mix && mixPreparation.stationId;
        mix.nextBag = prepared && eligible.has(prepared) ? shuffleRound(eligible, mix, prepared) : null;
    }
    if (draw) {
        if (!mix.bag.length) {
            mix.bag = mix.nextBag ?? shuffleRound(eligible, mix);
            mix.nextBag = null;
            if (mix.name) mix.deferred = SmartShuffle.turnsFor(mix.ids.filter(id => !eligible.has(id)), mix.weights);
        }
        if (requiredStation != null && mix.bag.at(-1) !== requiredStation) return;
        mix.currentId = mix.bag.pop();
        mix.turnStarted = false;
        if (mix.currentId != null) {
            const recent = mix.recentIds ??= [];
            recent.unshift(mix.currentId);
            // The newest draw can disappear before it starts. Keep the
            // preceding station in the window when rebuilding that round.
            recent.length = Math.min(recent.length, 1 + Math.floor(eligible.size / 2));
        }
    }
    if (!mix.nextBag && eligible.size && mix.bag.length < 4) {
        mix.nextBag = shuffleRound(eligible, mix);
    }
    return mix.currentId;
}

function peekMixStation(mix) {
    return mix.bag.at(-1) ?? mix.nextBag?.at(-1);
}

function nextMixStation(mix, requiredStation) {
    const id = syncMixRounds(mix, true, requiredStation);
    // Only an actual draw changes the checkpoint. Peeking, background reads,
    // retries and Previous all leave this turn unfinished.
    if (id != null) rememberRound(mix);
    return id;
}

function savedRound(saved, preset) {
    if (!preset || preset.rememberProgress === false) return null;
    const round = saved.rounds?.find(item => item?.name === preset.name);
    const eligible = playableMixIds(preset);
    const playable = SmartShuffle.reconcileRound(round, eligible, preset.weights);
    if (playable && eligible.length < preset.ids.length) {
        const available = new Set(eligible);
        playable.deferred = round.remaining.filter(id => !available.has(id)).reverse();
    }
    // Use the same spacing for Home and playback. An unavailable station
    // may have returned while away. Keep the unfinished turn first.
    if (playable && preset.weights) SmartShuffle.spaceTurns(playable.remaining, playable.remaining[0], 1);
    return playable;
}

function reconcilePresetRound(round, preset, oldWeights) {
    const nextMembers = round?.next ? new Set(playableMixIds(preset)) : undefined;
    return SmartShuffle.reconcileRound(round, preset.ids, preset.weights, oldWeights, nextMembers);
}

function rememberRound(mix, finished = false) {
    if (!mix?.name || !config.setLocalMix) return;
    const saved = config.getLocalMix?.();
    const preset = saved?.presets?.find(item => item.name === mix.name);
    if (!preset || preset.rememberProgress === false || (preset.ids.length < 2 && !preset.weights)) return;
    // Persist the whole preset. Only the live player and editor filter out
    // unavailable stations, which may have already played or still be due.
    const snapshot = SmartShuffle.captureRound(mix, new Set(mix.ids), finished);
    const round = reconcilePresetRound(snapshot, preset, mix.weights ?? null);
    if (!round) return;
    const rounds = (saved.rounds || []).filter(item => item?.name !== mix.name);
    rounds.push(round);
    const failed = () => warnUnsavedPreference('Shuffle progress could not be saved. Playback will continue.');
    if (!config.setLocalMix({ ...saved, rounds }, failed)) failed();
}

function mixStationOrder(mix, replayId) {
    // An ID can recur across rounds. Show each station once, in first-up order.
    const current = replayId ?? mix.currentId;
    const order = new Set(current ? [current] : []);
    for (const bag of [mix.bag, mix.nextBag]) {
        for (let i = (bag?.length ?? 0) - 1; i >= 0 && order.size < 4; i--) order.add(bag[i]);
    }
    return [...order];
}

// Remember a reference within this listener's saved mixes. Never persist a
// playlist, a stream URL, or the shuffled station as the source to replay.
function lastShuffleSettings(saved) {
    const key = saved?.lastShuffle;
    if (!key) return;
    if (key === 'pandora') return { mode: 'pandora', ids: [] };
    const preset = saved.presets?.find(item => 'preset:' + item.name === key);
    if (preset) return { mode: 'custom', activePreset: preset.name, ids: preset.ids,
        tuneMode: preset.tuneMode, smart: preset.smart };
    // Unnamed mixes from older releases have no independent preset.
    if (!saved.activePreset && key === saved.mode && ['all', 'custom'].includes(key)) {
        return { mode: key, ids: saved.ids, tuneMode: saved.tuneMode, smart: saved.smart };
    }
}

function rememberHeardSource() {
    const saved = config.getLocalMix?.();
    if (!saved) return;
    let lastShuffle;
    if (activeMix) lastShuffle = activeMix.name ? 'preset:' + activeMix.name : activeMix.all ? 'all' : 'custom';
    else if (!catalogSession && isShuffleStation(currentStation)) lastShuffle = 'pandora';
    if (lastShuffle === saved.lastShuffle) return;
    const next = { ...saved, lastShuffle };
    if (lastShuffle && !lastShuffleSettings(next)) delete next.lastShuffle;
    if (next.lastShuffle !== saved.lastShuffle) config.setLocalMix?.(next);
}

ipcMain.handle('MIX:GET', event => {
    if (!isAppRenderer(event)) return null;
    const saved = config.getLocalMix();
    if (!saved) return saved;
    // The editor can request a reset, but never owns or supplies an order.
    const { rounds, ...settings } = saved;
    const playing = activeMix ?? catalogSession?.returnStation?.mix;
    settings.presets = (saved.presets || []).map(preset => {
        if (preset.snoozes) {
            const { snoozes, ...rest } = preset;
            const active = activeSnoozes(snoozes, preset.ids);
            preset = active ? { ...rest, snoozes: active } : rest;
        }
        let round = savedRound(saved, preset);
        // Preview only the distinct cover IDs. Reading Home must never
        // draw a turn, generate another round or start a preload.
        if (round) {
            const stationOrder = mixStationOrder({ bag: round.remaining.slice().reverse(), nextBag: round.next });
            preset = { ...preset, stationOrder };
        }
        if (!round && playing?.name === preset.name && playing.currentId) {
            round = SmartShuffle.captureRound(playing, new Set(playableMixIds(playing)));
        }
        if (!round) return preset;
        return { ...preset, progress: { completed: round.completed.length,
            total: round.completed.length + round.remaining.length, stationId: round.remaining[0] ?? null } };
    });
    if (saved.lastShuffle) settings.lastShuffle = lastShuffleSettings(saved);
    // The editor also tunes a round interrupted by an on-demand selection.
    const mix = catalogSession?.returnStation?.mix;
    if (mix?.name && catalogContinuation(catalogSession) === 'return') {
        settings.returnMix = { name: mix.name, ids: mix.ids, tuneMode: mix.tuneMode,
            ...(mix.weights && { weights: mix.weights }), ...(mix.snoozes && { snoozes: mix.snoozes }),
            ...SmartShuffle.options(mix.smart) };
    }
    return settings;
});
ipcMain.handle('MIX:IMPORT', async event => {
    if (!isAppRenderer(event)) return null;
    // Starting a queued song does not invalidate the editor. A different
    // account or losing a member mid-read must leave the draft alone.
    const account = accountRevision;
    const before = new Set(mixCandidates(null));
    const shuffle = await api.getShuffleStation();
    if (account !== accountRevision || !Array.isArray(shuffle?.shuffleStationIds)) return null;
    const ids = mixCandidates(shuffle.shuffleStationIds);
    const available = new Set(ids);
    if (shuffle.shuffleStationIds.some(id => before.has(id) && !available.has(id))) return null;
    return ids;
});
ipcMain.handle('MIX:SAVE', (event, options) => {
    if (!isAppRenderer(event) || !currentStations.length || !['pandora','custom'].includes(options?.mode)) return false;
    const prior = config.getLocalMix?.();
    // A Home shortcut selects an existing preset. Its cached list may predate
    // a completed editor save, so never write that list over the current one.
    if (options.selectOnly === true) {
        const presets = prior?.presets || [];
        const preset = options.mode === 'custom' && presets.find(item => item.name === options.activePreset);
        if (options.mode === 'custom' && !preset) return false;
        options = { mode: options.mode, ids: preset?.ids || prior?.ids || [], presets, activePreset: preset?.name || null };
    }
    if (!Array.isArray(options.ids) || !SmartShuffle.validOptions(options.smart) ||
        (options.tuneMode !== undefined && !MIX_TUNES.has(options.tuneMode))) return false;
    // The editor can list more stations than the latest collection. Only
    // current, playable stations count towards a valid selection.
    const ids = mixCandidates(options.ids);
    if (options.mode === 'custom' && !ids.length) return false;
    if (!Array.isArray(options.presets) || options.presets.length > 50) return false;
    const previous = new Map((prior?.presets || []).map(preset => [preset.name, preset]));
    // An editor can remove a preset and reuse its name before pressing Save.
    // Its old stations and playback references must not transfer to the replacement.
    const { renamedFrom, removedPresets = [] } = options;
    if (!Array.isArray(removedPresets) || removedPresets.length > previous.size) return false;
    for (const name of removedPresets) if (!previous.delete(name)) return false;
    if (renamedFrom !== undefined && (options.mode !== 'custom' || !previous.has(renamedFrom) ||
        previous.has(options.activePreset) || options.presets.some(item => item?.name === renamedFrom))) return false;
    const eligible = new Set(mixCandidates(null));
    // During on-demand playback the interrupted round lives on the return station.
    const playingMix = activeMix ?? catalogSession?.returnStation?.mix;
    const presets = [];
    const rounds = [];
    let restart = false;
    let activePreset = null;
    for (const item of options.presets) {
        if (typeof item?.name !== 'string' || !item.name.trim() || item.name.length > 40 ||
            !Array.isArray(item.ids) || !SmartShuffle.validOptions(item.smart) ||
            (item.rememberProgress !== undefined && typeof item.rememberProgress !== 'boolean') ||
            (item.resetRound !== undefined && typeof item.resetRound !== 'boolean') ||
            (item.tuneMode !== undefined && !MIX_TUNES.has(item.tuneMode)) ||
            (item.editableIds !== undefined && !Array.isArray(item.editableIds))) return false;
        const name = item.name.trim();
        const visible = mixCandidates(item.ids);
        const editable = item.editableIds ? new Set(item.editableIds) : eligible;
        if (presets.some(item => item.name === name)) return false;
        const original = name === options.activePreset && renamedFrom ? renamedFrom : name;
        const before = previous.get(original);
        const preset = { name, ids: updatePresetMembers(before?.ids, visible, editable, item.ids),
            ...SmartShuffle.options(item.smart) };
        if (!SmartShuffle.validWeights(item.weights, preset.ids)) return false;
        if (item.weights) preset.weights = { ...item.weights };
        if (item.snoozes !== undefined) {
            const members = new Set(preset.ids);
            if (Object.prototype.toString.call(item.snoozes) !== '[object Object]' ||
                Object.entries(item.snoozes).some(([id, until]) => !members.has(id) ||
                    !Number.isSafeInteger(until) || until < 0 || until > 8640000000000000)) return false;
            const snoozes = activeSnoozes(item.snoozes, preset.ids);
            if (snoozes) preset.snoozes = snoozes;
        }
        if (item.tuneMode) preset.tuneMode = item.tuneMode;
        if (item.rememberProgress === false) preset.rememberProgress = false;
        if (item.resetRound) {
            if (options.mode !== 'custom' || name !== options.activePreset || playbackBlocked()) return false;
            restart = true;
        }
        if (before && !item.resetRound && preset.rememberProgress !== false) {
            const old = prior.rounds?.find(entry => entry?.name === original);
            const round = reconcilePresetRound(old, preset, before.weights ?? null);
            if (round && preset.snoozes && name === options.activePreset && playingMix?.name === original) {
                // The live rotation defers snoozed turns behind the awake ones.
                // Save that order now, in case a station wakes before another
                // draw checkpoints it. Leave the unfinished song in place.
                const upcoming = round.remaining.splice(round.remaining[0] === playingMix.currentId ? 1 : 0);
                const sleeping = id => Object.hasOwn(preset.snoozes, id);
                round.remaining.push(...upcoming.filter(id => !sleeping(id)), ...upcoming.filter(sleeping));
            }
            if (round) rounds.push({ ...round, name });
        }
        presets.push(preset);
        if (options.mode === 'custom' && name === options.activePreset && visible.length === ids.length &&
            visible.every((id, index) => id === ids[index])) activePreset = preset;
    }
    // Older unnamed selections can still be read, but new local saves must
    // match a named preset and its playable stations.
    if (options.mode === 'custom' && (!activePreset || !playableMixIds(activePreset).length)) return false;
    // Playback filters against current eligibility each time it draws a station.
    const tuneMode = activePreset ? activePreset.tuneMode : options.tuneMode;
    const mix = { mode: options.mode, ids: activePreset?.ids ?? ids, presets, activePreset: activePreset?.name ?? null };
    if (rounds.length) mix.rounds = rounds;
    if (options.mode === 'custom') {
        if (tuneMode) mix.tuneMode = tuneMode;
        Object.assign(mix, SmartShuffle.options((activePreset || options).smart));
    }
    // Follow a rename, but retire a deleted name even if the original round
    // continues playing after Save or resumes after an on-demand selection.
    function retainedName(name) {
        if (renamedFrom && name === renamedFrom) return activePreset.name;
        return !removedPresets.includes(name) && presets.some(item => item.name === name) ? name : null;
    }
    if (prior?.lastShuffle?.startsWith('preset:')) {
        const name = retainedName(prior.lastShuffle.slice('preset:'.length));
        if (name) mix.lastShuffle = 'preset:' + name;
    } else if (prior?.lastShuffle) {
        mix.lastShuffle = prior.lastShuffle;
        if (!lastShuffleSettings(mix)) delete mix.lastShuffle;
    }
    const saved = config.setLocalMix(mix);
    if (saved && restart) {
        // Confirm restart is one action. Draw and checkpoint the fresh opener
        // before returning to the editor, even if it closes during the save.
        // Don't hold the modal open while awaiting playback or a stream prompt.
        const start = trackSelection(playLocalShuffle(mix));
        const revision = selectionRevision;
        void start.catch(() => ({ error: 'Could not start Shuffle.' })).then(result => {
            if (result?.error && revision === selectionRevision && !playbackBlocked()) {
                sendToUI('UI:ERROR', { message: result.error });
            }
        });
        return true;
    }
    if (saved && playingMix?.name) {
        playingMix.name = retainedName(playingMix.name);
        if (activePreset && playingMix.name === activePreset.name) {
            savePlayingSnoozes(playingMix, activePreset);
            updateMixPreparation(playingMix, activePreset);
        }
    }
    return saved;
});

async function playShuffle() {
    const saved = config.getLocalMix?.();
    if (saved && ['all','custom'].includes(saved.mode)) {
        return playLocalShuffle(saved);
    }
    return playPandoraShuffle();
}

async function playPandoraShuffle(expectedPause = pauseRevision, continuation) {
    const selection = ++selectionRevision;
    const generation = playbackGeneration;
    const account = accountRevision;
    // An automatic return survives a failed Search lookup. A manual start
    // still belongs strictly to the selection that requested it.
    const current = () => pauseRevision === expectedPause && account === accountRevision &&
        (continuation ? continuation.current() && !continuation.queueReady() : selection === selectionRevision);
    sendToUI('UI:LOADING', { isLoading: true });
    try {
        const shuffleStation = await api.getShuffleStation();
        while (continuation?.newerChoicePending()) await pendingSelection.promise;
        if (generation !== playbackGeneration || !current()) return { success: false };
        if (shuffleStation && shuffleStation.stationId) {
            // This endpoint identifies Shuffle even when its response omits flags.
            shuffleStation.isShuffle = true;
            shuffleStation.lastPlayed = new Date().toISOString();
            config.rememberShuffle(shuffleStation);
            // The endpoint can return a new ID; keep a single Shuffle entry.
            currentStations = currentStations.filter(station => !isShuffleStation(station) &&
                station.stationId !== shuffleStation.stationId);
            currentStations.unshift(shuffleStation);
            sendStations(currentStations);
            return await playStation(shuffleStation.stationId);
        }
        return { error: 'Failed to fetch shuffle station.' };
    } catch (e) {
        if (!current()) return { success: false };
        console.error('[Main] Could not start Pandora Shuffle.');
        return { error: e.message || 'Error fetching shuffle station' };
    } finally {
        if (selection === selectionRevision) sendToUI('UI:LOADING', { isLoading: false });
    }
}

function playLocalShuffle(saved) {
    ++selectionRevision;
    sendToUI('UI:LOADING', { isLoading:false });
    const tuneMode = MIX_TUNES.has(saved.tuneMode) ? saved.tuneMode : null;
    // Match the editor for older mixes saved before activePreset existed.
    // An explicit null means the playing mix should stay unnamed.
    const name = saved.mode === 'custom' && saved.activePreset === undefined
        ? saved.presets?.findLast(preset => preset.ids.length === saved.ids.length &&
            preset.ids.every(id => saved.ids.includes(id)))?.name
        : saved.activePreset;
    const mix = { ids:saved.ids, all:saved.mode === 'all', name, tuneMode, modeRevision: 0, bag:[],
        ...SmartShuffle.options(saved.smart) };
    if (name) {
        const profile = config.getLocalMix();
        const preset = profile.presets?.find(item => item.name === name);
        if (preset?.weights && SmartShuffle.validWeights(preset.weights, preset.ids)) mix.weights = preset.weights;
        if (preset?.snoozes) mix.snoozes = activeSnoozes(preset.snoozes, preset.ids);
        const round = savedRound(profile, preset);
        if (round) {
            mix.bag = round.remaining.reverse();
            mix.deferred = round.deferred;
            mix.recentIds = round.recent;
            mix.nextBag = round.next?.slice();
        }
    }
    const id = nextMixStation(mix);
    if (!id) return { error:'No eligible stations. Open Edit mix on the Shuffle Stations card.' };
    return playStation(id, null, mix);
}

// Save already applied the live controls, including snoozes. Only a change
// that still needs a different rotation or song selection requires a new start.
function canContinueSavedMix(name) {
    if (!name || activeMix?.name !== name) return false;
    const saved = config.getLocalMix();
    if (saved?.mode !== 'custom' || saved.activePreset !== name) return false;
    const preset = saved.presets.find(item => item.name === name);
    if (!preset || !!activeMix.weights !== !!preset.weights ||
        activeMix.tuneMode !== (preset.tuneMode ?? null) ||
        ['avoidRecent', 'preferUnrated', 'preload'].some(key => !!activeMix.smart?.[key] !== !!preset.smart?.[key])) {
        return false;
    }
    const members = new Set(activeMix.ids);
    return members.size === preset.ids.length && preset.ids.every(id =>
        members.has(id) && (activeMix.weights?.[id] ?? 1) === (preset.weights?.[id] ?? 1));
}

ipcMain.handle('CONTENT:PLAY_SHUFFLE', (event, continuePreset) => {
    if (playbackBlocked()) return { success: false };
    if (canContinueSavedMix(continuePreset)) {
        // A natural handoff may already be fetching the next song.
        if (stationLoading) return { success: true };
        return resumePlayer();
    }
    return trackSelection(playShuffle());
});
ipcMain.handle('CONTENT:PLAY_LAST_SHUFFLE', event => {
    if (playbackBlocked()) return { success: false };
    const saved = isAppRenderer(event) && lastShuffleSettings(config.getLocalMix());
    if (!saved) return { error: 'That mix is no longer available. Choose another mix.' };
    return trackSelection(saved.mode === 'pandora' ? playPandoraShuffle() : playLocalShuffle(saved));
});

// Search
ipcMain.handle('CONTENT:SEARCH', async (event, query) => {
    const revision = ++searchRevision;
    const results = await api.search(query);
    if (revision === searchRevision) sendToUI('UI:SEARCH_RESULTS', { ...results, query });
    return results;
});

// Keep the artist browser independent of global Search, playlist and player
// state. Resolve references against the signed-in listener's own player.
async function artistLookup(event, request, stillPlaying = () => true) {
    const account = accountRevision;
    const current = () => account === accountRevision && !playbackBlocked() && api?.hasPremiumAccess?.() && stillPlaying();
    if (!isAppRenderer(event) || !current()) return { artists: [] };
    try {
        const result = await request(current);
        if (current()) return result;
    } catch {
        if (current()) return { artists: [], error: 'Could not look up the artist on Pandora. Try again.' };
    }
    return { artists: [] };
}

ipcMain.handle('CONTENT:PLAYING_ARTISTS', (event, token) => {
    const track = currentPlaylist[currentTrackIndex];
    const generation = playbackGeneration;
    if (typeof token !== 'string' || !SmartShuffle.isSong(track) || track.trackToken !== token ||
        typeof track.artistName !== 'string' || !track.artistName.trim()) return { artists: [] };
    return artistLookup(event, current => api.catalog.playingArtists(track, SmartShuffle.recordingId(track), current),
        () => generation === playbackGeneration && track === currentPlaylist[currentTrackIndex]);
});

ipcMain.handle('CONTENT:RECENT_ARTISTS', (event, ref) => {
    if (!Number.isSafeInteger(ref)) return { artists: [] };
    const pastEntry = () => {
        const track = currentPlaylist[currentTrackIndex];
        const rows = recentHistory(track);
        if (track && rows.at(-1)?.trackToken === track.trackToken) rows.pop();
        return rows.find(row => row.artistRef === ref);
    };
    const entry = pastEntry();
    if (!entry) return { artists: [] };
    const credit = { artistName: entry.artistName, artists: historyArtists.get(entry) };
    return artistLookup(event, current => api.catalog.playingArtists(credit, entry.catalogId, current),
        () => entry === pastEntry());
});

ipcMain.handle('CONTENT:FIND_ARTISTS', (event, query) => {
    if (typeof query !== 'string' || !query.trim() || query.length > 512) return { artists: [] };
    return artistLookup(event, async current => ({ artists: await api.catalog.findArtists(query.trim(), current) }));
});

ipcMain.handle('CONTENT:CATALOG_ARTIST', async (event, id) => {
    if (!isAppRenderer(event) || !api.hasPremiumAccess()) return { error: 'On-demand playback requires Pandora Premium.' };
    try { return await api.catalog.artist(id); }
    catch (err) { return { error: err.message || 'Could not load this artist.' }; }
});

ipcMain.handle('CONTENT:CATALOG_ALBUM', async (event, id) => {
    if (playbackBlocked() || !isAppRenderer(event) || !api?.hasPremiumAccess()) {
        return { error: 'On-demand playback requires Pandora Premium.' };
    }
    const account = accountRevision;
    const current = () => account === accountRevision && !playbackBlocked() && api?.hasPremiumAccess();
    try {
        const album = await api.catalog.album(id, current);
        return current() ? album : null;
    } catch (err) {
        return current() ? { error: err.message || 'Could not load this album.' } : null;
    }
});

ipcMain.handle('CONTENT:CATALOG_PLAYLIST', async (event, id) => {
    if (playbackBlocked() || !isAppRenderer(event) || !api?.hasPremiumAccess()) {
        return { error: 'On-demand playback requires Pandora Premium.' };
    }
    const summary = library?.store.playlist(id);
    if (!summary) return { error: 'Select a playlist from your library.' };
    const account = accountRevision;
    const lookup = playlistLookup = { id };
    const current = () => lookup === playlistLookup && account === accountRevision &&
        !playbackBlocked() && api?.hasPremiumAccess() && !!library?.store.playlist(id);
    try {
        const result = await api.catalog.playlist(id, current, summary);
        if (!current()) return null;
        browsedPlaylists.delete(id);
        browsedPlaylists.set(id, result);
        if (browsedPlaylists.size > 2) browsedPlaylists.delete(browsedPlaylists.keys().next().value);
        return result;
    } catch (err) {
        return current() ? { error: err.message || 'Could not load this playlist.' } : null;
    } finally {
        if (playlistLookup === lookup) playlistLookup = null;
    }
});

ipcMain.handle('CONTENT:CANCEL_PLAYLIST', (event, id) => {
    if (isAppRenderer(event) && playlistLookup?.id === id) playlistLookup = null;
});

ipcMain.handle('CONTENT:REMOVE_STATION', async (event, id) => {
    const station = currentStations.find(station => station.stationId === id);
    if (!station || isShuffleStation(station)) return false;
    const account = accountRevision;
    const success = await api.removeStation(id);
    if (!success || account !== accountRevision) return false;
    config.forgetStationRecency(id);
    // Retire its turn immediately, even if reloading the collection stalls
    // or fails while the current song is about to end.
    pendingStationRemovals.add(id);
    catalogSession?.radioReturn?.removed.add(id);
    publishStations(currentStations.filter(item => item.stationId !== id));
    await loadStations();
    return true;
});

const lookupLyrics = createLyricsLookup(app.getVersion());
ipcMain.handle('CONTENT:FETCH_LYRICS', (event, artist, title, album, duration) =>
    isAppRenderer(event) ? lookupLyrics(artist, title, album, duration) : null);

// Get more tracks
ipcMain.handle('PLAYER:GET_MORE_TRACKS', async () => {
    if (!currentStation || streamReclaimed || stationLoading ||
        stationModeChange?.generation === playbackGeneration) return { tracks: [] };
    const result = await refillPlaylist();
    const moreTracks = result.tracks || [];
    if (result.error) sendToUI('UI:ERROR', { message: result.error });
    return {
        tracks: moreTracks.map(t => ({
            audioURL: t.audioURL,
            title: t.songTitle,
            artist: t.artistName,
            album: t.albumTitle,
            duration: t.trackLength,
            coverArt: PandoraAPI.getHighResArt(t.albumArt),
            trackToken: t.trackToken
        }))
    };
});

// ============================================================================
// App Lifecycle
// ============================================================================

// Use the same Chromium network cache as the player. Artwork is optional and
// bounded by both size and time; it must never delay or interfere with audio.
async function loadNotificationArtwork(value, signal) {
    if (typeof value !== 'string' || !value.startsWith('https://') || signal.aborted) return null;
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal.addEventListener('abort', abort, { once: true });
    const timeout = setTimeout(abort, 1200);
    try {
        const response = await net.fetch(value, { signal: controller.signal, cache: 'force-cache', credentials: 'omit' });
        if (!response.ok || !response.body || !/^image\//i.test(response.headers.get('content-type') || '')) return null;
        const maxBytes = 2 * 1024 * 1024;
        if (Number(response.headers.get('content-length')) > maxBytes) return null;
        const reader = response.body.getReader();
        const chunks = [];
        let size = 0;
        while (true) {
            const { done, value: chunk } = await reader.read();
            if (done) break;
            size += chunk.byteLength;
            if (size > maxBytes) { abort(); return null; }
            chunks.push(Buffer.from(chunk));
        }
        const image = nativeImage.createFromBuffer(Buffer.concat(chunks));
        return image.isEmpty() ? null : image.resize({ width: 128, height: 128 });
    } catch {
        return null;
    } finally {
        clearTimeout(timeout);
        signal.removeEventListener('abort', abort);
        controller.abort();
    }
}

const primaryInstance = !app.isPackaged || !app.requestSingleInstanceLock || app.requestSingleInstanceLock();
if (!primaryInstance) app.quit();
app.on('second-instance', () => desktopTray?.show());

app.whenReady().then(() => {
    if (!primaryInstance) return;
    // A display can disappear or change scale while the mini player is open.
    screen.on('display-removed', scheduleMiniBoundsSave);
    screen.on('display-metrics-changed', scheduleMiniBoundsSave);
    whatsNew = prepareWhatsNew();
    diagnostics = new Diagnostics(path.join(app.getPath('userData'), 'diagnostics'), {
        version: app.getVersion(), electron: process.versions.electron,
        platform: process.platform, osRelease: os.release(), architecture: process.arch
    });
    powerMonitor.on('suspend', () => diagnostics.record('Computer suspended'));
    powerMonitor.on('resume', () => {
        diagnostics.record('Computer resumed');
        if (activeMix?.snoozes) {
            updateMixSnoozes(activeMix, activeMix.snoozes);
            scheduleMixWake();
        }
    });
    powerMonitor.on('shutdown', () => diagnostics.close());
    if (process.platform === 'win32') app.setAppUserModelId(app.isPackaged ? 'com.panedora.app' : process.execPath);
    songNotifications = new SongNotifications({
        enabled: config.getSongNotificationsEnabled,
        getState: getCurrentState,
        canShow: () => Notification.isSupported() && canShowSongNotification(uiWindow, isMiniPlayer),
        loadArtwork: loadNotificationArtwork,
        show: options => {
            const notification = new Notification({ icon: path.join(__dirname, 'assets', 'icon.png'), ...options });
            notification.on('click', () => {
                if (!uiWindow || uiWindow.isDestroyed()) return;
                if (uiWindow.isMinimized()) uiWindow.restore();
                uiWindow.show();
                uiWindow.focus();
            });
            notification.on('failed', (_event, error) => console.warn('[Notifications] Native notification failed:', error));
            notification.show();
            return notification;
        },
        onError: error => console.warn('[Notifications] Could not show song notification:', error)
    });
    powerMonitor.on('suspend', () => songNotifications?.invalidate());
    discordPresence = new DiscordPresence({
        clientId: process.env.PANEDORA_DISCORD_CLIENT_ID || discordConfig.applicationId,
        enabled: config.getDiscordEnabled(),
        onStatus: status => sendToUI('UI:DISCORD_STATUS', status)
    });
    powerMonitor.on('suspend', () => discordPresence?.invalidatePlayback());
    powerMonitor.on('resume', () => discordPresence?.invalidatePlayback());
    updateChecker = new UpdateChecker({
        version: app.getVersion(), fetch: (...args) => net.fetch(...args),
        getSnooze: config.getUpdateSnooze, setSnooze: config.setUpdateSnooze,
        platform: process.platform, arch: process.arch,
        onNotice: notice => sendToUI('UI:UPDATE_NOTICE', notice)
    });
    // Initialize API
    api = new PandoraAPI();
    api.onVerificationRequired = (challenge, blockedUrl) => {
        if (pendingLogout || !uiWindow || uiWindow.isDestroyed()) return false;
        console.log('[Main] Pandora requires human verification. Opening challenge...');
        return verification.show(challenge, blockedUrl, { parent: uiWindow, userAgent: api.getUserAgent(), icon: LINUX_WINDOW_ICON });
    };

    // Handle session expiration
    let isRelogging = false;
    api.onSessionExpired = async (options = {}) => {
        if (isRelogging || pendingLogout) return false;
        isRelogging = true;

        try {
            console.log('[Main] Session expired. Attempting auto-relogin...');
            try {
                const result = await restoreSavedSession({ ...options, refreshSession: true });
                // A newer sign-in, logout or station change owns the UI now.
                if (result.cancelled) return false;
                if (result.success) {
                    console.log('[Main] Auto-relogin successful.');

                    refreshStationAudio();

                    return true; // Relogin successful, return true for retry
                }
                if (result.error) sendToUI('UI:ERROR', { message: result.error });
            } catch {
                // Report the failure below without including the server response.
            }

            // Relogin failed — clear tokens but KEEP saved credentials so the
            // next app launch (or manual login) can still use them.
            console.log('[Main] Auto-relogin failed. Clearing session tokens.');
            config.clearTokens();
            api.authToken = null;
            sendLoginStatus(false);
            return false;
        } finally {
            isRelogging = false;
        }
    };

    createUIWindow();
    if (app.isPackaged) {
        void updateChecker.start();
        powerMonitor.on('resume', () => void updateChecker.check());
    }

    app.on('activate', () => {
        if (uiWindow && !uiWindow.isDestroyed()) desktopTray?.show();
        else if (BrowserWindow.getAllWindows().length === 0) {
            createUIWindow();
        }
    });
});

app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
        app.quit();
    }
});

let waitingForLibrary = false;
let libraryQuitReady = false;
app.on('before-quit', event => {
    closeLibrary();
    if (event && !libraryQuitReady && closingLibraries.size) {
        event.preventDefault();
        if (waitingForLibrary) return;
        waitingForLibrary = true;
        // A stalled filesystem must not prevent the app from exiting.
        const resume = () => {
            if (libraryQuitReady) return;
            libraryQuitReady = true;
            clearTimeout(timeout);
            app.quit();
        };
        const timeout = setTimeout(resume, 2000);
        Promise.allSettled([...closingLibraries]).then(resume);
        return;
    }
    cancelMixPreparation();
    // Quit can arrive before the pause finishes or after a temporary file lock.
    if (pendingLogout || signOutUnsaved) config.clearAll();
    else config.flushProfile?.();
    desktopTray?.dispose();
    keyboardShortcuts?.dispose();
    discordPresence?.dispose();
    songNotifications?.dispose();
    updateChecker?.stop();
    verification.cancel();
});

app.on('will-quit', () => diagnostics?.close());

// Handle certificate errors for development only
app.on('certificate-error', (event, webContents, url, error, certificate, callback) => {
    // Verification always requires a trusted Pandora connection, including dev.
    if (verification.ownsWebContents(webContents)) {
        callback(false);
        return;
    }
    if (!app.isPackaged) {
        event.preventDefault();
        callback(true);
    } else {
        callback(false);
    }
});
