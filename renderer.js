/**
 * Panedora - Frontend Controller (Renderer)
 * Handles UI state, routing, and user interactions
 */

// ============================================================================
// Rate Limiting — prevents spamming Pandora's API with rapid button clicks
// ============================================================================

const COOLDOWN_MS = 1500;
const _cooldowns = {};
const PLAYER_ART_PLACEHOLDER = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 180 180'%3E%3Crect fill='%23282828' width='180' height='180'/%3E%3Ctext x='90' y='100' text-anchor='middle' fill='%23555' font-size='36'%3E%E2%99%AA%3C/text%3E%3C/svg%3E";
const PLAYER_ART_TIMEOUT_MS = 5000;
const playerArtworkLoads = new WeakMap();
const upcomingArtworkPreloads = new Map();
const successfulArtworkSources = new Map();

function getArtworkSources(track) {
    return [...new Set([track.coverArt, ...(track.coverArtSources || [])]
        .filter(url => typeof url === 'string' && url))];
}

function cancelPlayerArtwork(image) {
    const request = playerArtworkLoads.get(image);
    if (request?.timer != null) clearTimeout(request.timer);
    if (request?.loadTimer != null) clearTimeout(request.loadTimer);
    image.onload = image.onerror = null;
    playerArtworkLoads.delete(image);
}

let preparedMixAudio = null;

function preloadUpcomingArtwork(artworks) {
    if (preparedMixAudio) artworks = [preparedMixAudio.artwork];
    const upcoming = new Map();
    for (const artwork of Array.isArray(artworks) ? artworks : []) {
        const sources = [...new Set((Array.isArray(artwork) ? artwork : [artwork])
            .filter(url => typeof url === 'string' && url))];
        if (sources.length && !upcoming.has(sources[0])) upcoming.set(sources[0], sources);
        if (upcoming.size === 2) break;
    }
    for (const [url, image] of upcomingArtworkPreloads) {
        // The visible player may be sharing this still-pending request after
        // a skip. Keep it alive while that cover belongs to the current song.
        if (upcoming.has(url) || url === AppState.playerState.coverArt) continue;
        cancelPlayerArtwork(image);
        image.src = '';
        upcomingArtworkPreloads.delete(url);
    }
    for (const [url, sources] of upcoming) {
        if (url === AppState.playerState.coverArt) continue;
        let image = upcomingArtworkPreloads.get(url);
        if (!image) {
            image = new Image();
            image.fetchPriority = 'low';
            image.decoding = 'async';
            upcomingArtworkPreloads.set(url, image);
        }
        // Recover unavailable sizes before this song starts, using the same
        // bounded deadlines and retries as the visible artwork loader.
        loadPlayerArtwork(image, sources, JSON.stringify(sources), [], true);
    }
}

function isLoadedArtwork(image, key, sources) {
    return playerArtworkLoads.get(image)?.key === key && image.complete && image.naturalWidth > 0 &&
        sources.includes(image.getAttribute('src'));
}

// Move the decoded image, not just its URL: non-cacheable covers must not be
// downloaded again when a song starts or the user switches player layouts.
function promotePlayerArtwork(image, target) {
    const copyRole = (from, to) => {
        for (const attribute of [...to.attributes]) {
            if (attribute.name !== 'src') to.removeAttribute(attribute.name);
        }
        for (const attribute of from.attributes) {
            if (attribute.name !== 'src') to.setAttribute(attribute.name, attribute.value);
        }
        to.onclick = from.onclick;
    };
    if (image.isConnected) {
        // Keep the hidden layout's image slot, without fetching another copy.
        const placeholder = document.createElement('img');
        copyRole(image, placeholder);
        placeholder.src = PLAYER_ART_PLACEHOLDER;
        image.replaceWith(placeholder);
        if (DOM.nowPlayingArt === image) DOM.nowPlayingArt = placeholder;
    }
    cancelPlayerArtwork(target);
    copyRole(target, image);
    image.fetchPriority = 'auto';
    playerArtworkLoads.get(image).preload = false;
    target.replaceWith(image);
    if (DOM.nowPlayingArt === target) DOM.nowPlayingArt = image;
    target.src = '';
}

function renderPlayerArtwork() {
    const state = AppState.playerState;
    const sources = getArtworkSources(state);
    // The same album cover can belong to another song or playback generation.
    // Preserve the loaded image whenever its supplied URLs haven't changed.
    const key = JSON.stringify(sources);
    const trackKey = JSON.stringify([state.playbackGeneration, state.trackToken]);
    const prepared = upcomingArtworkPreloads.get(sources[0]);
    const classic = document.getElementById('classic-art');
    const target = isClassicMini() && classic ? classic : DOM.nowPlayingArt;
    if (!isLoadedArtwork(target, key, sources)) {
        const loaded = [prepared, DOM.nowPlayingArt, classic].find(image =>
            image && image !== target && isLoadedArtwork(image, key, sources));
        if (loaded) {
            promotePlayerArtwork(loaded, target);
            if (loaded === prepared) upcomingArtworkPreloads.delete(sources[0]);
        }
    }
    // Neither full-player artwork slot is visible in classic mode. Loading them
    // here would still duplicate a no-store request despite promoting the cover.
    const images = (isClassicMini()
        ? [document.getElementById('classic-art')]
        : [DOM.nowPlayingArt, document.getElementById('np-large-art')]).filter(Boolean);
    for (const image of images) {
        loadPlayerArtwork(image, sources, trackKey, images);
    }
}

function loadPlayerArtwork(image, sources, trackKey, images = [], preload = false) {
    const key = JSON.stringify(sources);
    const previous = playerArtworkLoads.get(image);
    if (previous?.key === key) {
        const newTrack = previous.trackKey !== trackKey;
        previous.trackKey = trackKey;
        // Keep successful/in-flight covers; allow a later song to retry
        // an exhausted request without looping on ordinary state updates.
        if (!previous.failed || !newTrack) return;
    }
    cancelPlayerArtwork(image);
    const request = { key, trackKey, preload, retried: false, failed: false, timer: null, loadTimer: null, attempt: 0 };
    playerArtworkLoads.set(image, request);
    const isCurrent = () => playerArtworkLoads.get(image) === request && (request.preload
        ? upcomingArtworkPreloads.get(sources[0]) === image : image.isConnected !== false);
    const clearLoadTimer = () => {
        if (request.loadTimer != null) clearTimeout(request.loadTimer);
        request.loadTimer = null;
    };
    const showPlaceholder = () => {
        image.onload = image.onerror = null;
        image.src = PLAYER_ART_PLACEHOLDER;
    };
    const load = index => {
        if (!isCurrent() || !sources.length) return;
        clearLoadTimer();
        if (index >= orderedSources.length) {
            showPlaceholder();
            // One bounded retry also covers a transient failure on first play.
            if (!request.retried) {
                request.retried = true;
                request.timer = setTimeout(() => { request.timer = null; load(0); }, 1000);
            } else request.failed = true;
            return;
        }
        const attempt = ++request.attempt;
        const url = orderedSources[index];
        const isAttempt = () => isCurrent() && request.attempt === attempt && image.getAttribute('src') === url;
        image.onload = () => {
            if (!isAttempt() || !image.complete || image.naturalWidth === 0) return;
            clearLoadTimer();
            // History is rendered after the player has moved on. Remember the
            // working URL without retaining old image elements or their bitmaps.
            successfulArtworkSources.delete(key);
            successfulArtworkSources.set(key, url);
            if (successfulArtworkSources.size > 50) {
                successfulArtworkSources.delete(successfulArtworkSources.keys().next().value);
            }
            if (request.preload && AppState.playerState.coverArt === sources[0]) renderPlayerArtwork();
        };
        image.onerror = () => {
            // A queued error from an abandoned request must not fail a
            // replacement that is still loading or already displayed.
            if (!isAttempt() || !image.complete || image.naturalWidth > 0) return;
            load(request.retried ? orderedSources.length : index + 1);
        };
        // Without a ready preload, the current cover loads directly in its
        // visible element so starting playback never waits on a hidden probe.
        image.src = url;
        request.loadTimer = setTimeout(() => {
            if (!isAttempt()) return;
            request.loadTimer = null;
            if (image.complete && image.naturalWidth > 0) return;
            // A pending replacement may still display the old song's
            // bitmap. Clear it before trying another supplied cover size.
            showPlaceholder();
            load(request.retried ? orderedSources.length : index + 1);
        }, PLAYER_ART_TIMEOUT_MS);
    };
    if (!sources.length) {
        showPlaceholder();
        return;
    }
    // Start with a size that already succeeded in the player or history, but
    // keep every supplied alternative available if that URL now fails.
    const loaded = images.find(other => other !== image && isLoadedArtwork(other, key, sources));
    const preferred = loaded?.getAttribute('src') || successfulArtworkSources.get(key);
    const orderedSources = sources.includes(preferred)
        ? [preferred, ...sources.filter(url => url !== preferred)] : sources;
    load(0);
}

function catalogPosition() {
    const state = AppState.playerState;
    if (!state.onDemand) return undefined;
    return { trackToken: state.trackToken, playbackGeneration: state.playbackGeneration,
        elapsed: document.querySelector('audio')?.currentTime || 0 };
}

const REPLAY_ICON = '<svg aria-hidden="true" viewBox="0 0 24 24" fill="currentColor"><path d="M12 5V1L7 6l5 5V7a7 7 0 1 1-7 7H3a9 9 0 1 0 9-9Z"/></svg>';
const PREVIOUS_ICON = '<svg aria-hidden="true" viewBox="0 0 24 24" fill="currentColor"><path d="M6 6h2v12H6zm3.5 6l8.5 6V6z"/></svg>';

const PREVIOUS_SECONDS = 10;
let showingPrevious = false;
let trayBackControl = null;
let pendingPrevious = null;

function syncReplayControl(elapsed = document.querySelector('audio')?.currentTime ?? 0) {
    const state = AppState.playerState;
    // Keep the displayed action until the next audio update. A click between
    // timeupdate events at 0:10 should still do what the visible icon says.
    const albumPrevious = state.albumPlayback && state.catalogCanPrevious;
    const canGoBack = albumPrevious || (!state.onDemand && state.stationCanPrevious);
    showingPrevious = !!(canGoBack && (elapsed < PREVIOUS_SECONDS || (albumPrevious && !state.catalogCanSeek)));
    // The tray follows the actual button, including paused seeks. Send changes
    // only at track boundaries or when the button switches actions.
    if (!canGoBack) trayBackControl = null;
    else if (trayBackControl?.previous !== showingPrevious || trayBackControl.playbackGeneration !== state.playbackGeneration ||
        trayBackControl.trackToken !== state.trackToken) {
        trayBackControl = { previous: showingPrevious, playbackGeneration: state.playbackGeneration, trackToken: state.trackToken };
        window.api.tray?.setPrevious?.(trayBackControl);
    }
    const label = showingPrevious ? 'Previous track' : 'Replay current song';
    const disabled = !!(state.stationLoading || state.streamBlocked || pendingPrevious?.() ||
        (!showingPrevious && (state.canRestart === false || (state.onDemand && !state.catalogCanSeek))));
    for (const button of [DOM.prevBtn, document.getElementById('classic-prev')]) {
        if (!button) continue;
        if (button.title !== label) {
            button.innerHTML = showingPrevious ? PREVIOUS_ICON : REPLAY_ICON;
            button.title = label;
            button.setAttribute('aria-label', label);
        }
        if (button.disabled !== disabled) button.disabled = disabled;
    }
}

function replayOrPrevious() {
    const state = AppState.playerState;
    if (state.streamBlocked || state.stationLoading || pendingPrevious?.()) return;
    if (window.api.platform === 'demo') return seekToFraction(0);
    const audio = document.querySelector('audio');
    if (!audio) return;
    if (!showingPrevious && (state.canRestart === false || (state.onDemand && !state.catalogCanSeek))) return;
    // Restart can immediately change the button to Previous. Treat both as one control.
    if (!rateLimitOk('prev')) return;
    if (showingPrevious) {
        if (!state.onDemand && state.stationCanPrevious) return replayRecent({ replay: 'previous' });
        window.api.player.prev(catalogPosition());
        return;
    }
    if (state.trackEnded) {
        // The old stream has ended. Wait for Pandora to start this recording again.
        window.api.player.replayCurrent({ trackToken: state.trackToken, playbackGeneration: state.playbackGeneration });
        return;
    }
    audio.currentTime = 0;
    syncReplayControl(0);
    if (audio.paused) window.api.player.play();
}

function nextPlayerTrack(natural = false) {
    const position = catalogPosition();
    if (position) return window.api.player.next({ ...position, natural });
    return window.api.player.next({ trackToken: AppState.playerState.trackToken,
        playbackGeneration: AppState.playerState.playbackGeneration, trackIndex: AppState.playerState.trackIndex, natural });
}

function pausePlayerPlayback() {
    const audio = document.querySelector('audio');
    // Failed and ended elements can already be paused. An explicit Pause
    // must still cancel a pending recovery or end-of-song selection.
    if (audio?.error || AppState.playerState.stationLoading || (audio?.ended && AppState.playerState.isPlaying)) {
        updatePlayerUI({ isPlaying: false });
        window.api.player.pause(catalogPosition());
    }
    audio?.pause();
}

/**
 * Returns true if the action is allowed (not on cooldown).
 * Starts the cooldown timer on first allowed call.
 */
function rateLimitOk(action) {
    const now = Date.now();
    if (_cooldowns[action] !== undefined && now - _cooldowns[action] < COOLDOWN_MS) {
        return false;
    }
    _cooldowns[action] = now;
    return true;
}

// ============================================================================
// Application State
// ============================================================================

const AppState = {
    currentPage: 'home',
    playerState: {
        track: null,
        artist: null,
        album: null,
        time: 0,
        duration: 0,
        isPlaying: false,
        volume: 100,
        coverArt: null,
        shuffle: false,
        repeat: false
    },
    stations: [],
    searchResults: null,
    searchQuery: '',
    catalogArtist: null,
    catalogAlbum: null,
    isLoading: true,
    isLoggedIn: false,
    premium: false,
    effectSpeed: 1
};

// ============================================================================
// DOM References
// ============================================================================

const DOM = {
    pageContent: document.getElementById('page-content'),
    stationsList: document.getElementById('stations-list'),
    searchContainer: document.getElementById('search-container'),
    searchInput: document.getElementById('search-input'),
    nowPlayingArt: document.getElementById('now-playing-art'),
    nowPlayingTitle: document.getElementById('now-playing-title'),
    nowPlayingArtist: document.getElementById('now-playing-artist'),
    playPauseBtn: document.getElementById('play-pause-btn'),
    playIcon: document.getElementById('play-icon'),
    prevBtn: document.getElementById('prev-btn'),
    nextBtn: document.getElementById('next-btn'),
    heartBtn: document.getElementById('heart-btn'),
    progressBar: document.getElementById('progress-bar'),
    progressFill: document.getElementById('progress-fill'),
    currentTime: document.getElementById('current-time'),
    totalTime: document.getElementById('total-time'),
    volumeSlider: document.getElementById('volume-slider'),
    volumeBtn: document.getElementById('volume-btn'),
    volumePopover: document.getElementById('volume-popover'),
    navItems: document.querySelectorAll('.nav-item')
};

// ============================================================================
// View Router
// ============================================================================

let archive = null;
let playerOrigin = null;
let libraryOrigin = null;

// Keep the original destination across repeated clicks on the artwork.
function rememberPage() {
    const page = AppState.currentPage;
    const origin = { page, top: document.getElementById('main-scroll')?.scrollTop || 0 };
    if (page === 'artist') origin.browser = DOM.pageContent.firstElementChild;
    if (page === 'nowplaying') {
        origin.previous = playerOrigin;
        origin.lyrics = isLyricsMode;
        origin.recentTop = document.querySelector('.np-history .history-list')?.scrollTop;
    }
    if (page === 'library') origin.restore = window.DesktopLibrary?.remember?.();
    if (page === 'settings') origin.query = document.getElementById('settings-search')?.value;
    if (page === 'history' && archive) {
        // The archive owns its filters, loaded pages and statistics view.
        // Reattach its controls and refresh the data after playback.
        const children = [...DOM.pageContent.children];
        const history = archive, changed = history.changed;
        origin.restore = () => {
            if (history !== archive) return false;
            DOM.pageContent.replaceChildren(...children);
            history.changed = changed;
            changed({ list: true, insights: true });
            return true;
        };
    }
    return origin;
}

function renderPage(page, origin = null) {
    cancelArtistLookup();
    if (!immersive) {
        // The sidebar returns to this session's last Library view. Fullscreen
        // has its own browser, and Home can explicitly request All stations.
        if (page === 'library') {
            origin ??= libraryOrigin;
            libraryOrigin = null;
        }
        if (page !== 'nowplaying') playerOrigin = null;
        else if (origin) playerOrigin = origin.previous;
        if (!origin && page !== AppState.currentPage) {
            const leavingLibrary = AppState.currentPage === 'library' && window.DesktopLibrary && AppState.isLoggedIn;
            if (leavingLibrary || page === 'nowplaying') {
                const previous = rememberPage();
                if (leavingLibrary) libraryOrigin = previous;
                if (page === 'nowplaying') playerOrigin = previous;
            }
        }
    }
    if (archive && page !== 'history') archive.changed = () => {};
    if (AppState.currentPage === 'settings') {
        void window.api?.shortcuts?.record(null).catch(() => {});
    }
    AppState.catalogAlbum = null;
    AppState.currentPage = page;

    // Update nav highlighting
    DOM.navItems.forEach(item => {
        item.classList.toggle('active', item.dataset.page === page);
    });

    // Reset scroll position to top when navigating to a new view
    const mainScroll = document.getElementById('main-scroll');
    if (mainScroll) mainScroll.scrollTop = 0;

    updateHeaderVisibility();

    // Hide lyrics when leaving Now Playing page
    if (page !== 'nowplaying') {
        isLyricsMode = false;
        const lyricsBtn = document.getElementById('lyrics-btn');
        const lyricsOverlay = document.getElementById('lyrics-overlay');
        if (lyricsBtn) lyricsBtn.classList.remove('active');
        if (lyricsOverlay) lyricsOverlay.classList.remove('visible');
    }

    updateFooterThumbVisibility();

    if (origin?.restore?.()) {
        // Queue changes made while the original rows were detached are
        // already in SongQueue, but those buttons missed the live update.
        window.SongQueue?.refreshButtons?.(DOM.pageContent);
        if (mainScroll) mainScroll.scrollTop = origin.top;
        return;
    }

    switch (page) {
        case 'home':
            renderHomePage();
            break;
        case 'search':
            renderSearchPage();
            break;
        case 'artist':
            DOM.pageContent.replaceChildren(origin.browser);
            window.DesktopLibrary?.refreshCollectionButtons?.();
            window.SongQueue?.refreshButtons?.(DOM.pageContent);
            break;
        case 'library':
            // Explicit navigation also returns from the artist catalog.
            // Background collection updates call renderLibraryPage directly.
            document.querySelector('#library-artist #catalog-back, #catalog-album[data-kind=playlist] #album-back')?.click();
            renderLibraryPage();
            break;
        case 'nowplaying':
            renderNowPlayingPage();
            if (origin?.recentTop) document.querySelector('.np-history .history-list').scrollTop = origin.recentTop;
            if (origin?.lyrics && !isLyricsMode) void toggleLyrics();
            break;
        case 'history':
            if (archive) showArchive(archive, DOM.pageContent);
            break;
        case 'settings':
            renderSettingsPage();
            if (origin?.query) {
                const search = document.getElementById('settings-search');
                search.value = origin.query;
                search.dispatchEvent(new Event('input'));
            }
            break;
        default:
            renderHomePage();
    }
    if (origin && mainScroll) mainScroll.scrollTop = origin.top;
}

function updateFooterThumbVisibility() {
    const thumbs = document.getElementById('mini-thumbs');
    const expandedPlayerVisible = !immersive && AppState.currentPage === 'nowplaying' &&
        !document.body.classList.contains('mini-mode');
    if (thumbs) thumbs.style.display = expandedPlayerVisible || AppState.playerState.onDemand ? 'none' : '';
}

function renderHomePage() {
    if (AppState.isLoading) {
        DOM.pageContent.innerHTML = `
      <div class="welcome-container">
        <h1 class="welcome-title">Welcome to Panedora</h1>
        <p class="welcome-subtitle">Connecting to Pandora...</p>
        <div class="loading-spinner"></div>
      </div>`;
        return;
    }

    if (!AppState.isLoggedIn) {
        DOM.pageContent.innerHTML = `
      <div class="welcome-container">
        <h1 class="welcome-title">Sign in to Pandora</h1>
        ${AppState.profileDamaged ? `
        <div role="alert" class="welcome-subtitle">
            Your settings file is damaged. Signing in will start a fresh profile and keep the damaged files for recovery.
        </div>` : ''}
        ${AppState.signOutUnsaved ? `
        <div role="alert" class="welcome-subtitle" style="margin-bottom: 0;">
            Panedora couldn't remove your saved login. You may be signed back in when you restart.
            <button type="button" id="retry-sign-out" class="shortcut-button" style="margin-top: 12px;">Retry Sign Out</button>
        </div>` : '<p class="welcome-subtitle">Enter your Pandora credentials to continue.</p>'}
        <form id="login-form" style="display: flex; flex-direction: column; gap: 12px; max-width: 320px; margin: 24px auto 0;">
            <label for="login-email" style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0);">Email</label>
            <input type="email" id="login-email" placeholder="Email" required
                style="padding: 10px 14px; border-radius: 8px; border: 1px solid rgba(255,255,255,0.15); background: rgba(255,255,255,0.06); color: #fff; font-size: 14px; outline: none;">
            <label for="login-password" style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0);">Password</label>
            <input type="password" id="login-password" placeholder="Password" required
                style="padding: 10px 14px; border-radius: 8px; border: 1px solid rgba(255,255,255,0.15); background: rgba(255,255,255,0.06); color: #fff; font-size: 14px; outline: none;">
            <button type="submit" id="login-submit-btn"
                style="padding: 10px 14px; border-radius: 8px; border: none; background: linear-gradient(135deg, #3b82f6, #8b5cf6); color: #fff; font-size: 14px; font-weight: 600; cursor: pointer; transition: opacity 0.2s;">
                Sign In
            </button>
            <p id="login-error" style="color: #ef4444; font-size: 13px; text-align: center; display: none;"></p>
        </form>
      </div>`;

        document.getElementById('retry-sign-out')?.addEventListener('click', requestSignOut);
        // Attach login form handler
        const loginForm = document.getElementById('login-form');
        if (loginForm) {
            loginForm.addEventListener('submit', async (e) => {
                e.preventDefault();
                const email = document.getElementById('login-email').value;
                const password = document.getElementById('login-password').value;
                const submitBtn = document.getElementById('login-submit-btn');
                const errorEl = document.getElementById('login-error');

                submitBtn.textContent = 'Signing in...';
                submitBtn.disabled = true;
                errorEl.style.display = 'none';

                try {
                    const result = await window.api.auth.login(email, password);
                    if (result && result.success) {
                        console.log('[UI] Login successful!');
                    } else {
                        errorEl.textContent = (result && result.error) || 'Incorrect email or password.';
                        errorEl.style.display = 'block';
                        submitBtn.textContent = 'Sign In';
                        submitBtn.disabled = false;
                        document.getElementById('login-password').value = '';
                    }
                } catch {
                    console.error('[UI] Sign-in failed.');
                    errorEl.textContent = 'Connection error. Please try again.';
                    errorEl.style.display = 'block';
                    submitBtn.textContent = 'Sign In';
                    submitBtn.disabled = false;
                    document.getElementById('login-password').value = '';
                }
            });
        }
        return;
    }

    if (window.RadioHome?.enabled()) return window.RadioHome.mount();

    // Dynamic greeting based on time of day
    const hour = new Date().getHours();
    let greeting = 'Good Evening';
    if (hour < 12) greeting = 'Good Morning';
    else if (hour < 18) greeting = 'Good Afternoon';

    DOM.pageContent.innerHTML = `
    <div class="fade-in">
      <h1 class="home-greeting">${greeting}</h1>

      <section>
        <h2 class="section-title">Jump Back In</h2>
        <div class="card-grid" id="home-recent">
        </div>
      </section>

      <section id="home-more-section" style="margin-top: 32px; display: none;">
        <h2 class="section-title">More from Your Collection</h2>
        <div class="card-grid" id="home-more">
        </div>
      </section>
    </div>`;

    updateHomeGrids();
}

function stationsByRecency() {
    const time = station => new Date(station.lastUpdated || 0).getTime() || 0;
    return [...AppState.stations].sort((a, b) => time(b) - time(a));
}

function stationsForHome() {
    // The website demo has no desktop profile and uses its local play dates.
    if (AppState.stations[0]?.homeIndex == null) return stationsByRecency();
    return [...AppState.stations].sort((a, b) => a.homeIndex - b.homeIndex);
}

function isShuffleCollectionStation(station) {
    return station?.isShuffle === true || station?.isQuickMix === true || station?.stationType === 'QUICKMIX' ||
        ['Shuffle', 'QuickMix', 'Shuffle Stations'].includes(station?.name);
}

function updateHomeGrids() {
    if (document.getElementById('radio-home')) return window.RadioHome.sync();
    const recentContainer = document.getElementById('home-recent');
    const moreContainer = document.getElementById('home-more');
    const moreSection = document.getElementById('home-more-section');
    if (!recentContainer) return;

    const sortedStations = stationsForHome();
    const recentStations = sortedStations.slice(0, 6);
    const moreStations = sortedStations.slice(6, 12);
    const cardMap = new Map(Array.from(
        document.querySelectorAll('#home-recent .card, #home-more .card'),
        card => [card.dataset.id, card]
    ));
    const focusedElement = document.activeElement;

    // Helper to update a container's children without destroying elements that just moved
    function updateGridNodes(container, stationsArray) {
        if (!container) return;

        const orderedCards = stationsArray.map(station => {
            const dataId = String(station.id || station.stationId);
            let card = cardMap.get(dataId);

            if (!card) {
                // Completely new card
                let img = station.image || null;
                let title = station.name;
                
                // If this is a shuffle station, format it nicely
                if (isShuffleCollectionStation(station)) {
                    img = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='2 2 20 20'%3E%3Cpath fill='%23ffffff' opacity='0.9' d='M10.59 9.17L5.41 4 4 5.41l5.17 5.17 1.42-1.41zM14.5 4l2.04 2.04L4 18.59 5.41 20 17.96 7.46 20 9.5V4h-5.5zm.33 9.41l-1.41 1.41 3.13 3.13L14.5 20H20v-5.5l-2.04 2.04-3.13-3.13z'/%3E%3C/svg%3E";
                    title = "Shuffle Stations";
                }

                const temp = document.createElement('div');
                temp.innerHTML = createCard(img, title, station.type === 'playlist' ? 'Playlist' : 'Station', dataId,
                    { removable: !isShuffleCollectionStation(station) });
                card = temp.firstElementChild;
                if (isShuffleCollectionStation(station)) addMixEditButton(card);
                card.addEventListener('click', () => {
                    const current = AppState.stations.find(s => String(s.id || s.stationId) === dataId);
                    if (current) playStation(current);
                });
                card.querySelector('.card-remove-button')?.addEventListener('click', event => {
                    event.stopPropagation();
                    const current = AppState.stations.find(s => String(s.id || s.stationId) === dataId);
                    if (current) openStationRemoval(current);
                });
            }
            return card;
        });

        // Leave unchanged cards attached; move existing cards between either grid.
        const retained = new Set(orderedCards);
        Array.from(container.children).forEach(child => {
            if (!retained.has(child)) child.remove();
        });
        orderedCards.forEach((card, index) => {
            if (container.children[index] !== card) {
                container.insertBefore(card, container.children[index] || null);
            }
        });
    }

    // Fallback if empty
    if (recentStations.length === 0) {
        recentContainer.innerHTML = createEmptyState('No stations found', 'Your Pandora stations will appear here');
    } else {
        updateGridNodes(recentContainer, recentStations);
    }

    if (moreContainer && moreSection) {
        if (moreStations.length > 0) {
            updateGridNodes(moreContainer, moreStations);
            moreSection.style.display = 'block';
        } else {
            moreContainer.innerHTML = '';
            moreSection.style.display = 'none';
        }
    }
    if (focusedElement?.isConnected && focusedElement.closest('#home-recent, #home-more') &&
        document.activeElement !== focusedElement) {
        focusedElement.focus({ preventScroll: true });
    }
}

// Resolve the displayed recording only on a click. A late response must
// never navigate away from a new song, page or account.
let artistLookup = null;

function cancelArtistLookup() {
    artistLookup?.button.removeAttribute('aria-busy');
    artistLookup = null;
}

function bindPlayingArtist(button) {
    if (!button) return;
    const { trackToken, artist } = AppState.playerState;
    const browse = !!(AppState.isLoggedIn && AppState.premium && trackToken && typeof artist === 'string' && artist.trim() &&
        window.api.content?.playingArtists && !document.body.classList.contains('mini-mode'));
    const footer = button === DOM.nowPlayingArtist;
    button.classList.toggle('artist-link', browse);
    button.disabled = !browse && !footer;
    button.title = browse ? 'Browse ' + artist : footer ? 'Now Playing' : '';
    button.onclick = browse ? () => browsePlayingArtist(button) : footer ? () => renderPage('nowplaying') : null;
}

async function browsePlayingArtist(button, recent = null) {
    if (document.body.classList.contains('mini-mode')) return;
    if (artistLookup) {
        if (artistLookup.button === button && artistLookup.recent?.artistRef === recent?.artistRef) return;
        cancelArtistLookup();
    }
    const request = artistLookup = { button, recent };
    const focusId = button.id;
    const panel = immersive?.browsing;
    button.setAttribute('aria-busy', 'true');
    const { trackToken } = AppState.playerState;
    const artist = recent ? recent.artistName : AppState.playerState.artist;
    let result;
    try {
        result = recent ? await window.api.content.recentArtists(recent.artistRef)
            : await window.api.content.playingArtists(trackToken);
    } catch {
        // Keep the current page usable after a failed lookup.
    }
    if (artistLookup !== request) return;
    cancelArtistLookup();
    if (!button.isConnected || !AppState.premium || panel !== immersive?.browsing ||
        (recent ? button.id !== focusId : AppState.playerState.trackToken !== trackToken)) return;
    if (!result || result.error) return showErrorToast('Could not look up this artist on Pandora. Try again.');
    if (!result.artists.length && !result.query) return;
    // Reopening the same artist shouldn't add an identical Back step.
    if (result.artists.length === 1 &&
        document.getElementById('playing-artists')?.dataset.openArtist === result.artists[0].id) return;

    const previous = rememberPage();
    if (!immersive && previous.page === 'library') libraryOrigin = previous;
    const browser = document.createElement('div');
    browser.id = 'playing-artists';
    const container = document.createElement('div');
    browser.append(container);
    const back = () => {
        if (!browser.isConnected) return;
        if (immersive) showImmersiveLayout(panel, recent ? previous : null);
        else renderPage(previous.page, previous);
        document.getElementById(focusId)?.focus({ preventScroll: true });
    };
    const select = chosen => {
        if (!browser.isConnected) return;
        browser.dataset.openArtist = chosen.id;
        document.getElementById('main-scroll').scrollTop = 0;
        void openCatalogArtist(chosen, { container, back, backLabel: 'Back' });
        container.querySelector('#catalog-back').focus({ preventScroll: true });
    };
    if (immersive) showImmersiveLayout('artist', { browser });
    else renderPage('artist', { browser });
    if (result.artists.length === 1) select(result.artists[0]);
    else showArtistChoices(container, result, artist, select, back);
}

function showArtistChoices(container, result, credit, select, back) {
    // Search here is local to this chooser. Preserve the query and results
    // in the main Search tab even if the credit names several performers.
    const known = result.artists.length > 0;
    container.innerHTML = `<div class="fade-in">
        <button type="button" class="back-btn" id="catalog-back">← Back</button>
        <h2 class="section-title">${known ? 'Choose an artist' : 'Find an artist'}</h2>
        <p class="artist-credit"></p>
        <form class="artist-lookup">
            <input class="search-input" type="search" aria-label="Artist name" placeholder="Search for an artist" required maxlength="512">
            <button class="catalog-radio" type="submit">Search</button>
        </form>
        <div class="artist-choices" aria-live="polite"></div>
    </div>`;
    const goBack = container.querySelector('#catalog-back');
    goBack.onclick = back;
    container.querySelector('.artist-credit').textContent = credit;
    const form = container.querySelector('form');
    const input = form.querySelector('input');
    input.value = result.query || '';
    const list = container.querySelector('.artist-choices');
    function display(artists) {
        list.replaceChildren();
        if (!artists.length) list.textContent = 'No matching artists. Try a different name.';
        for (const item of artists) {
            const row = document.createElement('button');
            row.type = 'button';
            row.dataset.artistId = item.id;
            row.onclick = () => select(item);
            const name = document.createElement('span');
            name.textContent = item.name;
            if (item.image) {
                const photo = document.createElement('img');
                photo.src = item.image;
                photo.alt = '';
                photo.loading = 'lazy';
                row.append(photo);
            } else {
                const initial = document.createElement('span');
                initial.className = 'artist-initial';
                initial.setAttribute('aria-hidden', 'true');
                initial.textContent = Array.from(item.name)[0];
                row.append(initial);
            }
            row.append(name);
            list.append(row);
        }
    }
    form.hidden = known;
    display(known ? result.artists : result.matches || []);
    let search = 0;
    form.onsubmit = async event => {
        event.preventDefault();
        const query = input.value.trim();
        if (!query) return;
        const revision = ++search;
        list.textContent = 'Looking up artists…';
        const reply = await window.api.content.findArtists(query).catch(() => null);
        if (revision !== search) return;
        if (reply && !reply.error) display(reply.artists);
        else list.textContent = 'Could not load artists. Try again.';
    };
    (known ? goBack : input).focus({ preventScroll: true });
}

async function openCatalogArtist(artist, host) {
    const view = { artist, results: null };
    if (!host) AppState.catalogArtist = view;
    renderCatalogResults(view, host);
    try {
        const result = await window.api.content.artist(artist.id);
        if (result.error) throw new Error(result.error);
        view.results = result;
    } catch (error) {
        view.error = error.message || 'Could not load this artist.';
    }
    // A Library or playback artist can be detached while Now Playing is open.
    // Update only its own container, never the page that replaced it.
    if (host ? host.container.parentNode : AppState.catalogArtist === view && AppState.currentPage === 'search') {
        renderCatalogResults(view, host);
    }
}

// Albums and saved playlists share the track browser and playback controls.
// The Library keeps its own list mounted underneath to receive sync updates.
async function openCatalogTrackList(item, playlist, returnScroll) {
    if (!AppState.premium || AppState.currentPage !== (playlist ? 'library' : 'search')) return;
    const kind = playlist ? 'playlist' : 'album';
    const label = playlist ? 'Playlist' : 'Album';
    const scroll = document.getElementById('main-scroll');
    const scrollTop = returnScroll ?? scroll.scrollTop;
    const view = { id: item.id, kind, repeat: false };
    AppState.catalogAlbum = view;
    updateHeaderVisibility();
    scroll.scrollTop = 0;
    const page = playlist?.container || document.createElement('div');
    page.id = 'catalog-album';
    page.dataset.kind = kind;
    if (!playlist) DOM.pageContent.replaceChildren(page);
    page.innerHTML = `<section class="radio-feature">
            <div class="radio-line">
                <button class="radio-link" id="album-back">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                        stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                        <path d="M20 12H4M11 5l-7 7 7 7"/></svg>
                    Back to ${playlist ? 'playlists' : AppState.catalogArtist ? 'artist' : 'search'}
                </button><span class="radio-live">${label}</span>
            </div>
            <div class="album-body">
                <div class="radio-art" aria-hidden="true">
                    <span class="radio-sleeve"><span class="vinyl"></span><span class="radio-cover radio-collage"></span></span>
                </div>
                <div class="radio-heading">
                    <h1>${escapeHtml(item.name)}</h1>
                    <p class="radio-artist">${escapeHtml(item.artist)}</p>
                    <p class="album-meta"></p>
                </div>
                <div class="radio-actions">
                    <button id="album-play" class="radio-action" disabled>
                        <svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                            <path d="M7 4v16l12-8z"/></svg>Play ${kind}
                    </button>
                    <button id="album-shuffle" class="radio-action" disabled>
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                            stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <path d="M3 6h2c6 0 8 12 14 12h2m-3-3 3 3-3 3M3 18h2c6 0 8-12 14-12h2m-3-3 3 3-3 3"/></svg>Shuffle
                    </button>
                    <button id="album-repeat" class="radio-action" disabled aria-label="Repeat ${kind}" aria-pressed="false" title="Repeat ${kind}">
                        <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                            stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <path d="m16 2 3 3-3 3M19 5H8a5 5 0 0 0-5 5v2m5 10-3-3 3-3m-3 3h11a5 5 0 0 0 5-5v-2"/></svg>
                    </button>
                </div>
            </div>
        </section>
        <section class="radio-browse" aria-label="${label} tracks">${createLoadingSpinner('Loading tracks…')}</section>`;
    // Keep the album bookmark available even if Pandora is slow to list tracks.
    const collect = !playlist && window.DesktopLibrary?.collectionButton?.(item);
    if (collect) page.querySelector('.radio-actions').append(collect);
    const cover = page.querySelector('.radio-cover');
    cover.append(window.RadioHome.image(item.image));
    const back = page.querySelector('#album-back');
    back.onclick = () => {
        AppState.catalogAlbum = null;
        updateHeaderVisibility();
        if (playlist) {
            if (!view.revision) void window.api.content.cancelPlaylist?.(item.id);
            return playlist.back();
        }
        renderSearchPage();
        scroll.scrollTop = scrollTop;
        Array.from(document.querySelectorAll('#search-albums .card')).find(card =>
            card.dataset.id === item.id)?.focus({ preventScroll: true });
    };
    back.focus({ preventScroll: true });
    let album;
    try { album = await (playlist ? window.api.content.playlist(item.id) : window.api.content.album(item.id)); }
    catch { /* Offer a retry below. */ }
    // A Library tab may be detached while the player is open. Finish that
    // tab's own view without touching controls on the replacement page.
    if (playlist ? !playlist.isCurrent() : AppState.catalogAlbum !== view) return;
    const panel = page.querySelector('.radio-browse');
    if (playlist && album?.id === item.id && album.tracks?.length === 0) {
        panel.innerHTML = createEmptyState('Empty playlist', 'This playlist has no songs yet.');
        return;
    }
    if (album?.id !== item.id || !album.tracks?.length) {
        panel.innerHTML = createEmptyState(label + ' unavailable', album?.error || 'Could not load the track list.') +
            '<button class="radio-action" id="album-retry">Try again</button>';
        panel.querySelector('button').onclick = () => openCatalogTrackList(item, playlist, scrollTop);
        return;
    }
    if (playlist) view.revision = album.revision;
    if (album.image && album.image !== item.image) cover.replaceChildren(window.RadioHome.image(album.image));
    const artist = album.artist || item.artist || '';
    const title = page.querySelector('h1');
    title.title = title.textContent = album.name || item.name;
    page.querySelector('.radio-artist').textContent = artist;
    renderAlbumTracks(view, page, album, artist);
}

function renderAlbumTracks(view, page, album, artist) {
    const panel = page.querySelector('.radio-browse');
    const { tracks } = album;
    const playable = tracks.filter(track => track.playable);
    const playableSummary = view.kind === 'playlist' && playable.length < tracks.length;
    const meta = [album.year, playableSummary ? `${playable.length} of ${tracks.length} available`
        : tracks.length + (tracks.length === 1 ? ' song' : ' songs')];
    const durationTracks = playableSummary ? playable : tracks;
    if (durationTracks.length && durationTracks.every(track => track.duration > 0)) {
        const seconds = Math.floor(durationTracks.reduce((sum, track) => sum + track.duration, 0));
        meta.push(`${Math.floor(seconds / 60)} min ${seconds % 60} sec`);
    }
    page.querySelector('.album-meta').textContent = meta.filter(Boolean).join('  ·  ');
    panel.innerHTML = `<h2>Tracks</h2>
        <div class="album-columns" aria-hidden="true"><span>#</span>Title
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
                <circle cx="12" cy="12" r="9"/><path d="M12 6v6l4 3"/></svg>
        </div>
        <ol id="album-tracks"></ol>`;

    const available = playable.length;
    const start = page.querySelector('#album-play');
    const shuffle = page.querySelector('#album-shuffle');
    const repeat = page.querySelector('#album-repeat');
    async function play(startIndex, shuffle, trackId) {
        if (AppState.catalogAlbum !== view) return;
        const playlist = view.kind === 'playlist';
        const selection = playlist ? { playlistId: view.id, revision: view.revision, startIndex, shuffle } :
            { albumId: view.id, startIndex, shuffle };
        if (trackId) selection.trackId = trackId;
        if (view.repeat) selection.repeat = true;
        view.selection = selection;
        repeat.disabled = true;
        let result;
        try {
            result = await returnAfterSelection(playlist ? window.api.content.playPlaylist(selection) :
                window.api.content.playAlbum(selection));
        } catch { result = { error: `Could not play this ${view.kind}. Please try again.` }; }
        if (view.selection !== selection) return;
        view.selection = null;
        if (AppState.catalogAlbum !== view) return;
        syncAlbumTrack();
        if (result?.error) showErrorToast(result.error);
    }
    start.disabled = !available;
    shuffle.disabled = available < 2;
    start.onclick = () => play(0, false);
    shuffle.onclick = () => play(0, true);
    repeat.onclick = async () => {
        if (AppState.catalogAlbum !== view) return;
        if (!view.hasSession) {
            view.repeat = !view.repeat;
            syncAlbumTrack();
            return;
        }
        view.changingRepeat = true;
        repeat.disabled = true;
        let ok;
        try { ok = await window.api.content.repeatAlbum(view.id, !view.repeat); }
        catch { ok = false; }
        view.changingRepeat = false;
        if (AppState.catalogAlbum !== view) return;
        syncAlbumTrack();
        if (!ok && !view.selection && view.hasSession) showErrorToast(`Could not change ${view.kind} repeat. Please try again.`);
    };

    // A playlist can have thousands of entries. Keep the original slot
    // numbers when adding more rows or jumping deep into a shuffled list.
    const list = panel.querySelector('#album-tracks');
    const size = view.kind === 'playlist' ? 100 : tracks.length;
    function more(offset, before) {
        const entry = document.createElement('li');
        const button = document.createElement('button');
        button.className = 'radio-link playlist-more';
        button.textContent = before ? 'Show earlier songs' : 'Show more songs';
        button.onclick = () => {
            const batch = trackRows(offset, before, !before);
            const target = batch.querySelector('.album-row');
            entry.replaceWith(batch);
            target.tabIndex = -1;
            target.focus();
        };
        entry.append(button);
        return entry;
    }
    function trackRows(offset, earlier = true, later = true) {
        const fragment = document.createElement('template');
        const batch = tracks.slice(offset, offset + size);
        fragment.innerHTML = batch.map((track, i) => albumTrackRow(track, offset + i, artist)).join('');
        const rows = fragment.content;
        rows.querySelectorAll('.album-row').forEach((row, i) => {
            const track = batch[i];
            if (!track.playable) return;
            row.querySelector('.album-track').onclick = () => play(offset + i, false, track.id);
            window.SongQueue?.addButton(row, track);
            const collect = window.DesktopLibrary?.collectionButton?.(track);
            if (collect) row.append(collect);
        });
        if (earlier && offset) rows.prepend(more(offset - size, true));
        if (later && offset + size < tracks.length) rows.append(more(offset + size, false));
        return rows;
    }
    list.append(trackRows(0));
    if (tracks.length > size) {
        view.revealTrack = index => {
            if (!Number.isInteger(index) || index < 0 || index >= tracks.length) return null;
            const selector = `.album-row[data-index="${index}"]`;
            const row = list.querySelector(selector);
            if (row) return row;
            list.replaceChildren(trackRows(Math.floor(index / size) * size));
            return list.querySelector(selector);
        };
    }
    if (AppState.catalogAlbum === view) syncAlbumTrack();
}

function albumTrackRow(track, index, artist) {
    const credit = track.artist && track.artist !== artist ? ' · ' + track.artist : '';
    return `<li class="album-row" data-index="${index}">
        <button class="album-track" title="${escapeAttribute(track.title + credit)}" ${track.playable ? '' : 'disabled'}>
            <span>${index + 1}</span>
            <span class="album-label">
                <span>${escapeHtml(track.title)}<small>${escapeHtml(credit)}</small></span>
                ${track.playable ? '' : '<small>Unavailable</small>'}
                <svg width="19" height="18" stroke="currentColor" stroke-width="3" stroke-linecap="round" aria-hidden="true">
                    <path d="M2 6v6M7 2v14M12 5v8M17 3v12"/></svg>
            </span>
            <span>${track.duration ? formatTime(track.duration) : '–'}</span>
        </button>
    </li>`;
}

function syncAlbumTrack() {
    const list = document.getElementById('album-tracks');
    if (!list) return;
    const view = AppState.catalogAlbum;
    const { albumPlayback, albumId, albumIndex, albumShuffle, trackEnded, repeatAlbumId, albumRepeat } = AppState.playerState;
    // Before playback Repeat is a choice for the next start. Once playing,
    // the session owns it, even when a queued song interrupts the album.
    // Playlist edits can move a recording between positions while an older
    // pass is still playing. Only highlight or repeat the displayed order.
    const sameOrder = view.kind !== 'playlist' || view.revision === AppState.playerState.playlistRevision;
    if (sameOrder && repeatAlbumId === view.id) view.repeat = !!albumRepeat;
    else if (view.hasSession) view.repeat = false;
    view.hasSession = sameOrder && repeatAlbumId === view.id;
    const repeat = document.getElementById('album-repeat');
    repeat.disabled = document.getElementById('album-play').disabled || !!(view.selection || view.changingRepeat ||
        (view.hasSession && AppState.playerState.stationLoading));
    repeat.setAttribute('aria-pressed', String(view.repeat));
    repeat.title = view.repeat ? `Turn off ${view.kind} repeat` : `Repeat ${view.kind}`;
    const active = sameOrder && albumPlayback && albumId === view.id && !trackEnded;
    const current = active ? (view.revealTrack ? view.revealTrack(albumIndex) : list.children[albumIndex]) : null;
    const previous = list.querySelector('.is-current');
    document.getElementById('album-shuffle').classList.toggle('is-current', !!(active && albumShuffle));
    if (previous === current) return;
    previous?.classList.remove('is-current');
    previous?.querySelector('.album-track').removeAttribute('aria-current');
    if (current) {
        current.classList.add('is-current');
        current.querySelector('.album-track').setAttribute('aria-current', 'true');
        if (list.scrollHeight > list.clientHeight) current.scrollIntoView({ block: 'nearest', container: 'nearest' });
    }
}

function renderSearchPage() {
    if (AppState.catalogAlbum) return;
    const view = AppState.catalogArtist;
    if (!view && !AppState.searchResults) {
        DOM.pageContent.innerHTML = AppState.searchQuery.length >= 2
            ? createLoadingSpinner('Searching…')
            : createEmptyState('Search Pandora', AppState.searchQuery
                ? 'Type at least two characters to search.'
                : AppState.premium ? 'Find songs, artists, albums, and stations' : 'Find songs, artists, and stations');
        return;
    }
    renderCatalogResults(view);
}

function renderCatalogResults(view, host) {
    const container = host?.container || DOM.pageContent;
    const refocusBack = container.querySelector('#catalog-back') === document.activeElement;
    const results = view ? view.results : AppState.searchResults;
    const { songs = [], artists = [], stations = [], onDemand } = results || {};
    const albums = AppState.premium && onDemand ? results.albums || [] : [];
    let html = '';
    if (view) {
        html += `<button class="back-btn" id="catalog-back">← ${host ? host.backLabel || 'Artists' : 'Search results'}</button>
            <div class="catalog-artist-heading"><h2>${escapeHtml(view.artist.name)}</h2>
            <button class="catalog-radio" id="artist-radio">Start artist radio</button></div>`;
    }
    if (songs.length) {
        html += `<section class="search-section"><h2 class="section-title">${view ? 'Top songs' : 'Songs'}</h2>
            <div class="track-list" id="search-songs">${songs.map((song, index) => createTrackRow(index + 1,
                song.title, song.artist, onDemand === false ? 'Start radio' : song.duration ? formatTime(song.duration) : '--:--', song.image || song.coverArt,
                song.id, onDemand
            )).join('')}</div></section>`;
    }
    const releases = view ? 'Albums &amp; singles' : 'Albums';
    for (const [items, key, label] of [[artists, 'artists', 'Artists'], [albums, 'albums', releases], [stations, 'stations', 'Stations']]) {
        if (!items.length) continue;
        html += `<section class="search-section"><h2 class="section-title">${label}</h2>
            <div class="card-grid" id="search-${key}">${items.map(item => createCard(item.image, item.name,
                key === 'albums' ? item.artist || 'Album' : key === 'artists' ? (onDemand === false ? 'Artist radio' : 'Artist') : 'Station', item.id,
                { browse: key === 'albums' || (key === 'artists' && onDemand) })).join('')}</div></section>`;
    }
    if (!songs.length && !albums.length && !artists.length && !stations.length) {
        if (view && !results && !view.error) html += createLoadingSpinner('Loading artist…');
        else if (view) html += createEmptyState('No catalog results', view.error || 'Pandora returned no songs or albums for this artist.');
        else if (results.failed) html += createEmptyState('Search unavailable', 'Please try again.');
        else html += createEmptyState('No results found', `No results for "${AppState.searchQuery}"`);
    }
    container.innerHTML = `<div class="fade-in">${html}</div>`;
    if (refocusBack) container.querySelector('#catalog-back')?.focus({ preventScroll: true });
    container.querySelector('#catalog-back')?.addEventListener('click', () => {
        if (host) return host.back();
        AppState.catalogArtist = null;
        renderSearchPage();
    });
    const play = async item => {
        try {
            const result = await returnAfterSelection(window.api.content.playItem(item));
            if (result?.error) showErrorToast(result.error);
        } catch { showErrorToast('Could not play this selection. Please try again.'); }
    };
    container.querySelector('#artist-radio')?.addEventListener('click', () => play(view.artist));
    const bindRows = (selector, items, activate) => {
        container.querySelectorAll(selector).forEach((row, index) => {
            const item = items[index];
            // Albums inside a Library artist use the same action as the
            // Library album shelf, independent of Search navigation.
            const select = host && item.type === 'album' ? host.openAlbum || play : activate;
            row.addEventListener('click', event => {
                // A click on the icon inside a disabled button can bubble
                // to the row in Chromium while a collection edit is pending.
                if (event.target.closest('.lv-collect')) return;
                select(item, event.target.closest('button'));
            });
            row.addEventListener('keydown', event => {
                if (event.target === row && (event.key === 'Enter' || event.key === ' ')) {
                    event.preventDefault();
                    select(item, null);
                }
            });
        });
    };
    if (onDemand) {
        container.querySelectorAll('#search-songs .track-row').forEach((row, index) => {
            const collect = window.DesktopLibrary?.collectionButton?.(songs[index]);
            if (collect) row.append(collect);
            window.SongQueue?.addButton(row, songs[index]);
        });
        container.querySelectorAll('#search-albums .card-content').forEach((details, index) => {
            const collect = window.DesktopLibrary?.collectionButton?.(albums[index]);
            if (collect) details.append(collect);
        });
    }
    bindRows('#search-songs .track-row', songs, (song, button) => play({ ...song,
        type: button ? 'song-radio' : onDemand ? 'catalog-track' : 'song' }));
    bindRows('#search-albums .card', albums, album => openCatalogTrackList(album));
    bindRows('#search-artists .card', artists, artist => onDemand ? openCatalogArtist(artist) : play(artist));
    bindRows('#search-stations .card', stations, station => play({ ...station, type: 'station',
        id: station.stationId || station.stationFactoryPandoraId || station.pandoraId || station.id }));
}

function addMixEditButton(card) {
    if (!window.api.content.getMix) return;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'mix-edit';
    button.setAttribute('aria-label', 'Edit Shuffle Stations');
    button.textContent = 'Edit mix';
    button.addEventListener('click', event => {
        event.stopPropagation();
        void editLocalMix();
    });
    card.querySelector('.card-subtitle').replaceWith(button);
}

// Older settings stored only the selected station IDs. Explicit null means an unnamed mix.
function selectedMixName(settings) {
    if (settings.mode !== 'custom' || settings.activePreset !== undefined) return settings.activePreset;
    return settings.presets?.findLast(preset => preset.ids.length === settings.ids.length &&
        preset.ids.every(id => settings.ids.includes(id)))?.name;
}

// A deleted or legacy local mix can finish playing without a saved name.
function shuffleLabel(local, name) {
    return local ? name || 'Custom mix' : 'Pandora Shuffle';
}

// Saving never restarts an active round. Reflect its new name, or remove
// the label when this round no longer corresponds to a saved mix.
function editedPlayingMix(mix, { activePreset, renamedFrom, removedPresets = [] }) {
    if (!mix?.name) return mix;
    if (mix.name === renamedFrom) return { ...mix, name: activePreset };
    return removedPresets.includes(mix.name) ? { ...mix, name: null } : mix;
}

const mixListeningModes = ['Discovery', 'Deep Cuts', 'Newly Released', 'Crowd Faves', 'Artist Only', 'Energy Boost', 'Relax'];

let mixRequest = 0;
let pendingMixSave = null;
async function editLocalMix(fresh = false, presetName = null) {
    if (document.getElementById('mix-editor') || document.body.classList.contains('mini-mode')) return;
    if (!AppState.stations.length) return showErrorToast('Wait for your stations to load before editing Shuffle.');
    const request = ++mixRequest;
    const page = AppState.currentPage;
    // Returning from mini mode can reopen the editor before Save has replied.
    if (pendingMixSave) {
        await pendingMixSave;
        if (request !== mixRequest || !AppState.isLoggedIn || page !== AppState.currentPage) return;
    }
    const savedMix = await window.api.content.getMix().catch(() => null);
    if (request !== mixRequest || !AppState.isLoggedIn || page !== AppState.currentPage) return;
    if (!savedMix) return showErrorToast('Could not load your mix. Try again.');
    const chosen = presetName && savedMix.presets?.find(item => item.name === presetName);
    if (presetName && !chosen) return showErrorToast('This mix is no longer available.');
    const settings = chosen ? { ...savedMix, mode: 'custom', ids: chosen.ids, activePreset: chosen.name } :
        fresh ? { ...savedMix, mode: 'custom', ids: [], activePreset: null, tuneMode: undefined, smart: undefined } : savedMix;
    const historyScope = archive && archive.days !== 'off' ? 'Uses saved History' : 'This session';
    const smartChoice = (id, name, scope, help) => `
        <label>
          <input type="checkbox" id="${id}" aria-labelledby="${id}-name" aria-describedby="${id}-scope ${id}-help">
          <span id="${id}-name">${name}</span>
          <small id="${id}-scope">${scope}</small>
          <span id="${id}-help" class="mix-help">${help}</span>
        </label>`;
    const dialog = document.createElement('dialog');
    dialog.id = 'mix-editor';
    dialog.setAttribute('aria-label', 'Edit Shuffle Stations');
    dialog.innerHTML = `<div class="mix-header">
          <h2><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M3 6h2c6 0 8 12 14 12h2m-3-3 3 3-3 3M3 18h2c2 0 3.5-1.5 5-3.5m4-5C15.5 7.5 17 6 19 6h2m-3-3 3 3-3 3"/></svg>Edit mix</h2>
          <label>Shuffle source
            <select aria-label="Shuffle source" aria-describedby="mix-source-description">
              <option value="pandora">Pandora Shuffle</option>
              <option value="custom">Custom · Local</option>
            </select>
          </label>
        </div>
        <section>
          <div class="mix-presets">
            <label>Saved mixes
              <select aria-label="Saved mixes">
                <button type="button"><selectedcontent></selectedcontent></button>
                <option value="">New mix</option>
              </select>
            </label>
            <label>Mix name<input type="text" placeholder="Mix name (required)" aria-label="Mix name" maxlength="40"></label>
            <button type="button" id="mix-delete" hidden disabled>Remove mix</button>
          </div>
          <div class="mix-library" role="group" aria-labelledby="mix-stations-title">
            <div class="mix-list-heading">
              <h3 id="mix-stations-title">Stations</h3>
              <div class="mix-selection-actions">
                <button type="button" id="mix-all">Select all</button>
                <button type="button" id="mix-none">Clear selection</button>
                <button type="button" id="mix-import">Copy from Pandora</button>
              </div>
            </div>
            <input type="search" id="mix-filter" placeholder="Filter stations" aria-label="Filter stations">
            <div class="mix-filters" role="group" aria-label="Filter by snooze status">
              <button type="button" data-mix-filter="all" title="All available stations">All <span></span></button>
              <button type="button" data-mix-filter="awake" title="Selected stations that can play">Awake <span></span></button>
              <button type="button" data-mix-filter="snoozed" title="Stations snoozed in this mix">Snoozed <span></span></button>
            </div>
            <div class="mix-options"></div>
          </div>
        </section>
        <div class="mix-settings" role="group" aria-label="Mix settings">
          <h3>Playback</h3>
          <div class="mix-sources">
            <label id="mix-tune-field" hidden>Listening mode
              <select id="mix-tune" aria-label="Listening mode" aria-describedby="mix-mode-help">
                <option value="">My Station</option>
              </select>
            </label>
            <label id="mix-distribution-field" hidden>Shuffle style
              <select id="mix-distribution" aria-label="Shuffle style" aria-describedby="mix-source-description">
                <option value="even">Even</option>
                <option value="weighted">Weighted</option>
              </select>
            </label>
          </div>
          <p class="mix-explanation"><span id="mix-source-description"></span>
            <span id="mix-mode-help" hidden>If a station doesn’t offer this mode, it uses <strong>My Station</strong> for now.</span></p>
          <details class="mix-round" name="mix-tools">
            <summary>Round progress <span><progress aria-hidden="true" hidden></progress><span id="mix-round-count"></span></span></summary>
            <div class="mix-round-controls">
              <label><input type="checkbox" id="mix-remember" aria-describedby="mix-round-help">Remember progress</label>
              <button type="button" id="mix-keep" hidden>Keep round</button>
              <button type="button" id="mix-restart" hidden>Restart round</button>
            </div>
            <div id="mix-round-help" aria-live="polite"></div>
          </details>
          <details class="mix-smart" name="mix-tools">
            <summary>Smarter Shuffle <span></span></summary>
            ${smartChoice('mix-recent', 'Avoid recent repeats', historyScope,
                'Prioritizes songs you haven’t heard in the last 12 hours.')}
            ${smartChoice('mix-unrated', 'Prefer unthumbed songs', 'Per station',
                'Favors unrated songs. Songs you’ve thumbed up can still play.')}
            ${smartChoice('mix-preload', 'Preload next station', 'Experimental',
                'Sets the next station’s mode on Pandora and buffers audio for faster skips and transitions.')}
          </details>
        </div>
        <p role="status"></p>
        <div class="mix-actions"><button type="button" id="mix-cancel">Cancel</button>
          <button type="button" id="mix-save">Save</button>
          <button type="button" id="mix-play">Save and play</button></div>`;
    document.body.append(dialog);
    const find = selector => dialog.querySelector(selector);
    const select = find('select'), status = find('[role=status]');
    const description = find('#mix-source-description');
    const sourceDescriptions = {
        pandora: 'Plays your Pandora account’s Shuffle station. Edit that mix on Pandora.',
        custom: 'One song per station each round. Saved on this device.',
        weighted: 'Choose how often each station plays per round. 3× gives it three turns.'
    };
    const tune = find('#mix-tune');
    const modeHelp = find('#mix-mode-help');
    const fallbackHelp = modeHelp.innerHTML;
    function updateTuneHelp() {
        modeHelp.innerHTML = tune.value === 'Artist Only' && !AppState.premium
            ? 'Artist Only is saved. Using <strong>My Station</strong> until Premium returns.'
            : fallbackHelp;
    }
    tune.onchange = () => { updateTuneHelp(); updateActions(); };
    for (const label of mixListeningModes) {
        if (label === 'Artist Only' && !AppState.premium) continue;
        tune.add(new Option(label, label));
    }
    function selectTune(mode) {
        // Keep an existing Premium preference through unrelated edits.
        // A disabled option can be displayed but can't be chosen for a new mix.
        if (!AppState.premium) {
            tune.querySelector('[value="Artist Only"]')?.remove();
            if (mode === 'Artist Only') {
                const saved = new Option('Artist Only (saved)', mode);
                saved.disabled = true;
                tune.add(saved);
            }
        }
        tune.value = mode || '';
        if (tune.selectedIndex < 0) tune.selectedIndex = 0;
        updateTuneHelp();
    }
    const smart = find('.mix-smart');
    // The static site plays samples and has no station fragments.
    const demo = window.api.platform === 'demo';
    smart.hidden = demo;
    const choices = { avoidRecent: find('#mix-recent'), preferUnrated: find('#mix-unrated'), preload: find('#mix-preload') };
    const smartOptions = () => {
        const enabled = Object.entries(choices).filter(([, box]) => box.checked);
        return enabled.length ? { smart: Object.fromEntries(enabled.map(([key]) => [key, true])) } : {};
    };
    function describeSmart() {
        const count = Object.values(choices).filter(box => box.checked).length;
        smart.querySelector('summary span').textContent = count ? count + ' on' : 'Off';
    }
    function selectSmart(options) {
        for (const [key, box] of Object.entries(choices)) box.checked = options?.[key] === true;
        describeSmart();
    }
    smart.onchange = () => { describeSmart(); updateActions(); };
    const boxes = [];
    const list = find('.mix-options');
    const search = find('#mix-filter');
    const filters = find('.mix-filters');
    filters.hidden = demo;
    let stationFilter = 'all';
    const distribution = find('#mix-distribution');
    const weighted = () => distribution.value === 'weighted';
    // Keep the draft separate from the saved preset, even across filter and selection changes.
    let weights, snoozes, expiryTimer;
    const turns = id => weights.get(id) ?? 1;
    const snoozeDurations = new Map([[1, '1 hour'], [6, '6 hours'], [24, '24 hours'], [168, '7 days'], [0, 'Until I wake it']]);
    function selectStations(preset) {
        stationFilter = 'all';
        distribution.value = preset?.weights && !demo ? 'weighted' : 'even';
        weights = new Map(Object.entries(preset?.weights || {}));
        // Existing deadlines never move. New durations start when Save is pressed.
        snoozes = new Map(Object.entries(preset?.snoozes || {}).map(([id, until]) => [id, { until }]));
        scheduleExpiry(preset?.snoozes);
    }
    function scheduleExpiry(saved, checkedAt = 0) {
        clearTimeout(expiryTimer);
        const now = Date.now();
        let next = Infinity, expired = false;
        // Wake now can remove a deadline from the draft. Its saved expiry
        // still changes the round total and can make that edit unnecessary.
        for (const [id, until] of Object.entries(saved || {})) {
            if (until <= checkedAt) continue;
            if (until > now) next = Math.min(next, until);
            else {
                if (snoozes.get(id)?.until === until) snoozes.delete(id);
                expired = true;
            }
        }
        if (expired) void refreshRoundProgress();
        // One timer for the open editor. Between deadlines only the time
        // labels change, leaving the station controls and focus alone.
        if (next < Infinity) expiryTimer = setTimeout(() => {
            if (!dialog.open) return;
            if (scheduleExpiry(saved, now)) {
                const field = document.activeElement?.closest('.mix-station select');
                updateStationControls();
                // Chromium can keep a hidden picker open and show it again
                // under Awake. Reattach only the field whose row just left.
                if (field?.parentElement?.querySelector('label[hidden]')) field.replaceWith(field);
                updateActions();
            } else {
                for (const time of list.querySelectorAll('time')) {
                    time.textContent = snoozeRemaining(Date.parse(time.dateTime));
                }
            }
        }, Math.min(next - now, 60000));
        return expired;
    }
    function snoozeRemaining(until) {
        const minutes = Math.max(1, Math.ceil((until - Date.now()) / 60000));
        const hours = Math.floor(minutes / 60);
        if (hours >= 24) return Math.floor(hours / 24) + 'd' + (hours % 24 ? ' ' + hours % 24 + 'h' : '') + ' left';
        if (!hours) return minutes + 'm left';
        return hours + 'h' + (minutes % 60 ? ' ' + minutes % 60 + 'm' : '') + ' left';
    }
    function snoozeOptions(keep) {
        const now = Date.now();
        const entries = [];
        for (const [id, { hours, until }] of snoozes) {
            if (!keep(id) || (until && until <= now)) continue;
            entries.push([id, until ?? (hours ? now + hours * 3600000 : 0)]);
        }
        return entries.length ? { snoozes: Object.fromEntries(entries) } : {};
    }
    function sameDistribution(item) {
        return !!item.weights === weighted() &&
            (!weighted() || item.ids.every(id => (item.weights[id] ?? 1) === turns(id)));
    }
    function updateSnooze(box) {
        const label = box.parentElement;
        const row = label.parentElement;
        let field = row.querySelector('.mix-snooze');
        const caption = label.querySelector('small');
        if (!box.checked) {
            field?.remove();
            caption.textContent = '';
            return;
        }
        if (!field) {
            field = document.createElement('select');
            field.className = 'mix-snooze';
            field.setAttribute('aria-label', 'Snooze ' + box.dataset.stationName);
            field.add(new Option('Snooze', 'status'));
            field.options[0].disabled = true;
            field.add(new Option('Wake now', ''));
            for (const [hours, text] of snoozeDurations) field.add(new Option(text, String(hours)));
            field.onchange = () => {
                if (field.value === '') snoozes.delete(box.value);
                else snoozes.set(box.value, { hours: Number(field.value) });
                // Return focus before hiding the selected Wake now option.
                filterStations();
                updateSnooze(box);
                updateActions();
            };
            row.append(field);
        }
        const item = snoozes.get(box.value);
        const detail = !item ? '' : item.until ? 'Until ' + new Date(item.until).toLocaleString(undefined, {
            month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'
        }) : item.hours ? 'For ' + snoozeDurations.get(item.hours) + ' after saving' : 'Until you wake it';
        caption.textContent = detail;
        if (item?.until) {
            const time = document.createElement('time');
            time.dateTime = new Date(item.until).toISOString();
            time.textContent = snoozeRemaining(item.until);
            caption.prepend(time, ' ');
        }
        field.title = item ? 'Snoozed in this mix · ' + detail : 'Temporarily skip this station in this mix';
        field.classList.toggle('is-snoozed', !!item);
        field.options[0].textContent = item ? 'Snoozed' : 'Snooze';
        field.options[1].hidden = !item;
        field.value = 'status';
    }
    function updateStationControls() {
        filterStations();
        if (demo) return;
        const enabled = weighted();
        for (const box of boxes) {
            const label = box.parentElement;
            updateSnooze(box);
            let field = label.parentElement.querySelector('.mix-weight');
            if (!enabled || !box.checked) {
                field?.remove();
                continue;
            }
            if (!field) {
                field = document.createElement('select');
                field.className = 'mix-weight';
                field.setAttribute('aria-label', 'Turns per round for ' + box.dataset.stationName);
                for (const n of [1, 2, 3]) field.add(new Option(n + '×', String(n)));
                field.onchange = () => {
                    if (field.value === '1') weights.delete(box.value);
                    else weights.set(box.value, Number(field.value));
                    updateActions();
                };
                label.after(field);
            }
            field.value = turns(box.value);
        }
    }
    for (const station of AppState.stations.filter(s => !isShuffleCollectionStation(s) && s.canShuffleStation !== false)
        .sort((a,b) => a.name.localeCompare(b.name))) {
        const label = document.createElement('label');
        const box = document.createElement('input');
        box.type = 'checkbox';
        box.value = station.stationId;
        box.dataset.stationName = station.name;
        box.checked = settings.mode === 'all' || settings.ids.includes(box.value);
        boxes.push(box);
        label.append(box);
        if (window.RadioHome) {
            const image = window.RadioHome.image(station.image, true);
            label.append(image);
        }
        const row = document.createElement('div');
        row.className = 'mix-station';
        const caption = document.createElement('span');
        caption.append(station.name, document.createElement('small'));
        label.append(caption);
        row.append(label);
        list.append(row);
    }
    const empty = document.createElement('span');
    list.append(empty);
    function filterStations() {
        const query = search.value.trim().toLowerCase();
        const filtered = !!query || stationFilter !== 'all';
        // Keep the centered dialog and search field still as results shrink.
        if (!filtered) list.style.height = '';
        else if (!list.style.height) list.style.height = list.getBoundingClientRect().height + 'px';
        const counts = { all: 0, awake: 0, snoozed: 0 };
        const focused = document.activeElement?.closest('.mix-station');
        for (const box of boxes) {
            const matches = box.dataset.stationName.toLowerCase().includes(query);
            const group = box.checked && (snoozes.has(box.value) ? 'snoozed' : 'awake');
            if (matches) {
                counts.all++;
                if (group) counts[group]++;
            }
            box.parentElement.hidden = !matches || (stationFilter !== 'all' && group !== stationFilter);
        }
        for (const button of filters.children) {
            const key = button.dataset.mixFilter;
            button.setAttribute('aria-pressed', String(key === stationFilter));
            button.querySelector('span').textContent = '(' + counts[key] + ')';
            if (key === stationFilter && focused?.querySelector('label[hidden]')) button.focus({ preventScroll: true });
        }
        empty.hidden = counts[stationFilter] > 0;
        empty.textContent = !boxes.length ? 'No stations available for Shuffle.' :
            query || stationFilter === 'all' ? 'No matching stations.' : 'No ' + stationFilter + ' stations in this mix.';
        const all = find('#mix-all'), none = find('#mix-none');
        const selected = stationFilter === 'all' ? counts.awake + counts.snoozed : counts[stationFilter];
        all.textContent = filtered ? 'Select matches' : 'Select all';
        none.textContent = filtered ? 'Clear matches' : 'Clear selection';
        all.disabled = saving || counts[stationFilter] === selected;
        none.disabled = saving || !selected;
    }
    search.oninput = () => { filterStations(); list.scrollTop = 0; };
    for (const button of filters.children) button.onclick = () => {
        stationFilter = button.dataset.mixFilter;
        filterStations();
        list.scrollTop = 0;
    };
    const presets = [...(settings.presets || [])];
    const removedPresets = [];
    const editableIds = boxes.map(box => box.value);
    const editable = new Set(editableIds);
    const checkedIds = () => boxes.filter(box => box.checked).map(box => box.value);
    const picker = find('.mix-presets select'), name = find('.mix-presets input');
    const round = find('.mix-round'), remember = find('#mix-remember');
    const restart = find('#mix-restart'), keep = find('#mix-keep');
    round.hidden = demo;
    // In a tall window both groups can stay open. Shorter windows use
    // one accordion so the station list and save controls remain available.
    if (!demo && window.matchMedia?.('(min-width: 820px) and (min-height: 750px)').matches) {
        round.removeAttribute('name');
        smart.removeAttribute('name');
        round.open = smart.open = true;
    }
    const progressByName = items => new Map(items.map(item => [item.name, item.progress]));
    let rounds = progressByName(presets), confirming = false, progressRequest;
    async function refreshRoundProgress() {
        // Playback can advance while editing a different preset. Refresh only
        // the counters so switching back is accurate and the draft stays intact.
        const pending = progressRequest = window.api.content.getMix().catch(() => null);
        const latest = await pending;
        if (!dialog.open || request !== mixRequest || pending !== progressRequest || !latest?.presets) return;
        rounds = progressByName(latest.presets);
        showRound();
    }
    if (!demo) dialog.addEventListener('mix-progress', refreshRoundProgress);
    function showRound() {
        if (round.hidden) return;
        const progress = rounds.get(picker.value);
        const station = progress && AppState.stations.find(item => item.stationId === progress.stationId);
        const meter = round.querySelector('progress');
        meter.hidden = !progress;
        if (!meter.hidden) {
            meter.max = progress.total;
            meter.value = progress.completed;
        }
        find('#mix-round-count').textContent = progress ?
            progress.completed + ' of ' + progress.total + (weighted() ? ' turns completed' : ' completed') :
                remember.checked ? 'New round' : 'Off';
        keep.hidden = !confirming;
        restart.hidden = !progress || !remember.checked;
        restart.textContent = confirming ? 'Confirm restart' : 'Restart round';
        find('#mix-round-help').textContent = !remember.checked
            ? 'Each start shuffles the stations again. Saving clears any saved progress.'
            : confirming ? 'Confirming saves your edits and starts this mix immediately in a new random order.'
            : station ? 'Current station · ' + station.name + '. The song may change when you resume.'
            : 'Keep your place in this mix when you switch mixes or close Panedora.';
    }
    function selectRound(preset) {
        remember.checked = !round.hidden && preset?.rememberProgress !== false;
        confirming = false;
        showRound();
    }
    remember.onchange = () => {
        confirming = false;
        showRound();
        updateActions();
    };
    restart.onclick = () => {
        if (confirming) return submitMix('restart');
        confirming = true;
        showRound();
        updateActions();
    };
    keep.onclick = () => {
        confirming = false;
        showRound();
        updateActions();
        restart.focus();
    };
    const listPresets = () => {
        picker.length = 1;
        for (const preset of presets) picker.add(new Option(preset.name, preset.name));
    };
    listPresets();
    const savedName = selectedMixName(settings);
    picker.value = presets.some(preset => preset.name === savedName) ? savedName : '';
    name.value = picker.value;
    const initial = presets.find(item => item.name === picker.value) || settings;
    selectTune(initial.tuneMode);
    selectSmart(initial.smart);
    selectStations(initial);
    selectRound(initial);
    picker.onchange = () => {
        const preset = presets.find(item => item.name === picker.value);
        name.value = preset?.name || '';
        selectTune(preset?.tuneMode);
        selectSmart(preset?.smart);
        selectStations(preset);
        selectRound(preset);
        for (const box of boxes) box.checked = preset?.ids.includes(box.value) || false;
        update();
    };
    const removeMix = find('#mix-delete');
    removeMix.onclick = () => {
        const index = presets.findIndex(item => item.name === picker.value);
        if (index < 0) return;
        removedPresets.push(presets[index].name);
        presets.splice(index, 1);
        listPresets();
        // Keep the saved selection if possible. Otherwise move to the next
        // playable mix, or the preceding one when removing from the end.
        const active = selectedMixName(savedMix);
        const playable = preset => preset.ids.some(id => editable.has(id));
        const next = presets.find(item => item.name === active && playable(item))
            || presets.slice(index).find(playable) || presets.findLast(playable)
            || presets[index] || presets.at(-1);
        picker.value = next?.name || '';
        select.value = next ? 'custom' : 'pandora';
        picker.onchange();
    };
    select.value = settings.mode === 'all' ? 'custom' : settings.mode;
    let pendingImport = null;
    let saving = false;
    function snoozesDiffer(item, ids) {
        const now = Date.now();
        return ids.some(id => {
            const saved = item?.snoozes?.[id];
            const draft = snoozes.get(id);
            // A new timed snooze starts on save. "Until I wake it" is always zero.
            if (draft?.hours) return true;
            const until = draft?.hours ?? draft?.until;
            return until !== (saved === 0 || saved > now ? saved : undefined);
        });
    }
    function checkPreset(title, ids) {
        const original = presets.find(item => item.name === picker.value);
        const others = presets.filter(item => item !== original);
        if (title !== original?.name && others.some(item => item.name.toLowerCase() === title.toLowerCase())) {
            return { issue: 'That mix name is taken. Choose a different name.' };
        }
        // Hidden members survive edits. Compare the entire mix, regardless of station order.
        const members = new Set(ids);
        for (const id of original?.ids || []) if (!editable.has(id)) members.add(id);
        const matches = item => (item.tuneMode || '') === tune.value && sameDistribution(item) &&
            (round.hidden || (item.rememberProgress !== false) === remember.checked) &&
            Object.entries(choices).every(([key, box]) => !!item.smart?.[key] === box.checked) &&
            item.ids.length === members.size && item.ids.every(id => members.has(id));
        // Compare the draft with the saved selection, independent of playback
        // and round progress. Temporary snoozes don't define a duplicate mix.
        if (original && matches(original)) {
            return { unchanged: original.name === selectedMixName(savedMix) && title === original.name &&
                !snoozesDiffer(original, ids) };
        }
        const duplicate = others.find(matches);
        return duplicate ? { issue: 'Already saved as “' + duplicate.name + '”. Change stations or settings.' } : {};
    }
    function updateActions() {
        if (pendingImport) return;
        const custom = select.value === 'custom';
        const ids = checkedIds(), title = name.value.trim();
        const awake = ids.filter(id => !snoozes.has(id));
        let issue = '';
        let unchanged = !removedPresets.length && select.value === savedMix.mode;
        if (custom) {
            if (!picker.value && presets.length >= 50) issue = 'You have 50 saved mixes. Remove a mix to add another.';
            else if (!title && !ids.length) issue = 'Enter a mix name and select at least one station.';
            else if (!title) issue = ids.length + ' selected · Enter a mix name to save.';
            else if (!ids.length) issue = 'Select at least one station to save.';
            else if (!awake.length) issue = 'All selected stations are snoozed. Wake one or select another station.';
            else {
                const check = checkPreset(title, ids);
                issue = check.issue;
                unchanged = unchanged && !!check.unchanged;
            }
        }
        if (issue) status.textContent = issue;
        else {
            let prefix = custom ? ids.length + ' selected · ' : '';
            if (custom && ids.length !== awake.length) prefix += (ids.length - awake.length) + ' snoozed · ';
            if (custom && weighted()) {
                const total = awake.reduce((sum, id) => sum + turns(id), 0);
                prefix += total + (total === 1 ? ' turn' : ' turns') + ' per round · ';
            }
            if (removedPresets.length) {
                const count = removedPresets.length === 1 ? '1 mix' : removedPresets.length + ' mixes';
                const next = custom ? '“' + title + '”' : 'Pandora Shuffle';
                prefix = 'Save to remove ' + count + ' and use ' + next + '. ';
            }
            const { shuffleMix, onDemand } = AppState.playerState;
            const playing = shuffleMix ?? (onDemand ? savedMix.returnMix : null);
            // The picker retains the original preset name during a rename.
            let hint = removedPresets.length ? '' : 'Applies next time you start Shuffle';
            const modeChanged = tune.value !== (playing?.tuneMode || '');
            const preloadChanged = choices.preload.checked !== !!playing?.smart?.preload;
            const snoozesChanged = snoozesDiffer(playing, ids);
            if (custom && picker.value && picker.value === playing?.name &&
                (modeChanged || preloadChanged || snoozesChanged) && !demo) {
                if (shuffleMix) {
                    const changes = [];
                    if (modeChanged) changes.push('Listening mode changes on this mix’s next song.');
                    if (preloadChanged) changes.push('Preloading changes when you save.');
                    if (snoozesChanged) changes.push('Snoozes apply on save. The current song can finish.');
                    hint = changes.join(' ');
                } else {
                    const setting = modeChanged && preloadChanged ? 'Listening mode and preloading change' :
                        modeChanged ? 'Listening mode changes' : 'Preloading changes';
                    hint = modeChanged || preloadChanged ? setting + ' when this mix resumes.' : '';
                    if (snoozesChanged) hint = (hint + ' Snoozes apply when this mix resumes.').trim();
                }
                const currentIds = new Set(playing.ids);
                if (snoozesChanged && awake.length && awake.every(id => !currentIds.has(id)) &&
                    boxes.every(box => !currentIds.has(box.value) || snoozes.has(box.value))) {
                    hint += ' Only new stations are awake, so they join on save.';
                } else if (boxes.some(box => box.checked !== currentIds.has(box.value)) ||
                    Object.entries(choices).some(([key, box]) => key !== 'preload' && box.checked !== !!playing.smart?.[key])) {
                    hint += ' Station and song preference edits apply next time you start Shuffle.';
                } else if (!sameDistribution(playing)) {
                    hint += ' Weights apply next time you start Shuffle.';
                }
            }
            if (custom && confirming) hint = 'Confirm restart to save and play a new round now.';
            else if (unchanged) hint = 'No changes to save.';
            status.textContent = (prefix + hint).trim();
        }
        restart.disabled = saving || (confirming && !!issue);
        find('#mix-play').disabled = find('#mix-save').disabled = saving || !!issue || unchanged;
    }
    function update() {
        pendingImport = null;
        const custom = select.value === 'custom';
        description.textContent = sourceDescriptions[custom && weighted() ? 'weighted' : select.value];
        find('#mix-tune-field').hidden = !custom;
        find('#mix-distribution-field').hidden = !custom || demo;
        updateStationControls();
        modeHelp.hidden = !custom;
        find('section').hidden = !custom;
        dialog.classList.toggle('mix-custom', custom);
        name.required = custom;
        removeMix.hidden = !custom || !picker.value;
        removeMix.disabled = saving || removeMix.hidden;
        find('#mix-cancel').disabled = saving;
        updateActions();
    }
    name.oninput = updateActions;
    select.onchange = update;
    distribution.onchange = () => { showRound(); update(); };
    for (const box of boxes) box.onchange = update;
    update();
    for (const id of ['#mix-all','#mix-none']) find(id).onclick = () => {
        for (const box of boxes) if (!box.parentElement.hidden) box.checked = id === '#mix-all';
        update();
    };
    find('#mix-import').onclick = async () => {
        status.textContent = 'Copying from Pandora…';
        find('#mix-play').disabled = find('#mix-save').disabled = true;
        const pending = pendingImport = window.api.content.importMix().catch(() => null);
        const ids = await pending;
        if (!dialog.open || request !== mixRequest || pending !== pendingImport) return;
        // The dialog keeps the original checkboxes while the collection can
        // change. Never replace the draft with an incomplete import.
        const changed = ids?.some(id => !editable.has(id));
        if (ids?.length && !changed) for (const box of boxes) box.checked = ids.includes(box.value);
        update();
        if (changed) status.textContent = 'Your stations changed. Reopen the editor to copy the full mix. Your choices are unchanged.';
        else if (!ids?.length) status.textContent = 'Pandora did not return a selection. Your choices are unchanged.';
    };
    find('#mix-cancel').onclick = () => dialog.close();
    dialog.oncancel = event => { if (saving) event.preventDefault(); };
    function setSaving(value) {
        saving = value;
        for (const control of dialog.querySelectorAll('input, select, .mix-selection-actions button, .mix-filters button, .mix-round button')) {
            control.disabled = value;
        }
        update();
    }
    find('#mix-save').onclick = () => submitMix('save');
    find('#mix-play').onclick = () => submitMix('play');
    async function submitMix(action) {
        if (saving || pendingImport || !dialog.open || request !== mixRequest) return;
        updateActions();
        if (action === 'restart' ? restart.disabled : find('#mix-save').disabled) return;
        const ids = checkedIds();
        const activePreset = select.value === 'custom' ? name.value.trim() : null;
        if (action === 'restart' && (!activePreset || !confirming || !remember.checked)) return;
        const renamedFrom = activePreset && picker.value && picker.value !== activePreset ? picker.value : undefined;
        setSaving(true);
        // Round snapshots can already be stale. Save preferences and explicit resets only.
        const saved = presets.filter(item => item.name !== (renamedFrom || activePreset))
            .map(({ progress, resetRound, ...item }) => item);
        // A station can return to the collection while the editor is open.
        const tuneMode = select.value === 'custom' && tune.value ? tune.value : undefined;
        const options = select.value === 'custom' ? smartOptions() : {};
        // Unavailable members are retained by the main process and keep their station settings.
        const selected = new Set(ids);
        const keepMember = id => selected.has(id) || !editable.has(id);
        if (activePreset) saved.push({ name: activePreset, ids, tuneMode, ...options, editableIds, ...snoozeOptions(keepMember),
            ...(weighted() ? { weights: Object.fromEntries([...weights].filter(([id]) => keepMember(id))) } : {}),
            ...(!round.hidden && !remember.checked ? { rememberProgress: false } : {}),
            ...(action === 'restart' ? { resetRound: true } : {}) });
        const draft = { mode: select.value, ids, tuneMode, ...options, presets: saved, activePreset, renamedFrom,
            removedPresets: [...removedPresets] };
        const playing = AppState.playerState.shuffleMix;
        const playingName = playing?.name;
        // An explicit mode change on Save and play should start that mode now.
        // The player checks the live membership and weights after saving.
        const continuePreset = playingName === picker.value && (playing?.tuneMode || '') === tune.value
            ? activePreset : null;
        // Mini mode dismisses the dialog, but the committed rename still
        // belongs to this account. Login changes invalidate the save itself.
        const save = pendingMixSave = window.api.content.saveMix(draft).catch(() => false);
        const ok = await save;
        if (pendingMixSave !== save) return;
        pendingMixSave = null;
        if (!ok) {
            const message = 'Could not save your mix. Reopen the editor and try again.';
            if (!dialog.open) return showErrorToast(message);
            setSaving(false);
            status.textContent = message;
            return;
        }
        if (renamedFrom || removedPresets.length) {
            // A listening mode change can publish the new name before Save returns.
            // Applying the edit twice could clear a name reused from a deleted mix.
            if (AppState.playerState.shuffleMix?.name === playingName) {
                AppState.playerState.shuffleMix = editedPlayingMix(AppState.playerState.shuffleMix, draft);
            }
            window.RadioHome?.updateMixShortcuts(removedPresets, renamedFrom, activePreset);
            refreshPlaybackSource();
        }
        void window.RadioHome?.refreshMix();
        void window.DesktopLibrary?.refreshMixes(saved.find(item => item.name === activePreset));
        if (request !== mixRequest || !dialog.open) return;
        dialog.close();
        if (action === 'play') {
            const result = await window.api.content.playShuffle(continuePreset).catch(() => ({ error: 'Could not start Shuffle.' }));
            if (result?.error && request === mixRequest) showErrorToast(result.error);
        }
    }
    dialog.onclose = () => {
        clearTimeout(expiryTimer);
        dialog.remove();
    };
    dialog.showModal();
}

function mountLibrary() {
    DOM.pageContent.innerHTML = `
    <div class="fade-in">
      <div class="library-header">
        <h2 class="section-title">Your Collection</h2>
        <span class="library-count"></span>
      </div>
      <div class="library-filter-container">
        <svg class="library-filter-icon" viewBox="0 0 24 24" fill="currentColor">
          <path d="M15.5 14h-.79l-.28-.27A6.471 6.471 0 0016 9.5 6.5 6.5 0 109.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z" />
        </svg>
        <input type="text" class="library-filter-input" id="library-filter"
          placeholder="Filter your stations...">
      </div>
      <div id="library-browser"></div>
      <div class="card-grid" id="library-cards"></div>
    </div>`;

    window.DesktopLibrary?.mount(document.getElementById('library-browser'));
    const filterInput = document.getElementById('library-filter');
    const refresh = debounce(() => {
        if (filterInput.isConnected && AppState.currentPage === 'library') renderLibraryPage();
    }, 150);
    filterInput.addEventListener('input', () => {
        AppState.libraryFilter = filterInput.value;
        refresh();
    });

    // Activate only the focused card itself. Buttons inside it and modified
    // keys retain their native behavior and configured shortcuts.
    document.getElementById('library-cards').addEventListener('keydown', event => {
        if (!event.target.classList.contains('card') || !['Enter', ' '].includes(event.key) ||
            event.defaultPrevented || event.isComposing || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
        event.preventDefault();
        if (!event.repeat) event.target.click();
    });
}

function renderLibraryPage() {
    // Preserve the live search input and its caret across syncs and tab changes.
    if (!document.getElementById('library-cards')) mountLibrary();
    const filterQuery = AppState.libraryFilter || '';
    const filterInput = document.getElementById('library-filter');
    if (filterInput.value !== filterQuery) filterInput.value = filterQuery;
    if (window.DesktopLibrary && !window.DesktopLibrary.render()) return;
    const query = filterQuery.trim().toLowerCase();
    // The Shuffle shortcut exists with or without a saved Pandora Shuffle row.
    const stations = AppState.stations.filter(station => !isShuffleCollectionStation(station));
    const sort = document.getElementById('library-station-sort')?.value;
    const byDate = sort === 'recent' || sort === 'oldest';
    const dateFormat = byDate && new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
    const regular = stations.filter(station => (station.name || '').toLowerCase().includes(query))
        .sort((a, b) => {
            if (byDate && a.addedTime !== b.addedTime) {
                if (!a.addedTime) return 1;
                if (!b.addedTime) return -1;
                return sort === 'recent' ? b.addedTime - a.addedTime : a.addedTime - b.addedTime;
            }
            return (a.name || '').localeCompare(b.name || '');
        });
    const showShuffle = 'shuffle stations'.includes(query);

    let cardsHtml = '';

    // Always pin the Shuffle Stations card to the top if it matches the filter
    if (showShuffle) {
        const shuffleIconUrl = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='2 2 20 20'%3E%3Cpath fill='%23ffffff' opacity='0.9' d='M10.59 9.17L5.41 4 4 5.41l5.17 5.17 1.42-1.41zM14.5 4l2.04 2.04L4 18.59 5.41 20 17.96 7.46 20 9.5V4h-5.5zm.33 9.41l-1.41 1.41 3.13 3.13L14.5 20H20v-5.5l-2.04 2.04-3.13-3.13z'/%3E%3C/svg%3E";
        cardsHtml += `
            <div class="card" id="library-shuffle-card" tabindex="0">
              <div class="card-image-container">
                <img class="card-image" src="${shuffleIconUrl}" alt="Shuffle Stations" loading="lazy">
                <button class="card-play-button" aria-label="Play Shuffle Stations">
                  <svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>
                </button>
              </div>
              <div class="card-content">
                <h3 class="card-title">Shuffle Stations</h3>
                <p class="card-subtitle">Mix of your stations</p>
              </div>
            </div>`;
    }

    const pinsEnabled = window.RadioHome?.enabled();
    const ordered = pinsEnabled && !byDate ? window.RadioHome.pinnedFirst(regular) : regular;
    ordered.forEach(station => {
        const subtitle = station.type === 'playlist' ? 'Playlist' : 'Station';
        cardsHtml += createCard(
            station.image,
            station.name,
            byDate && station.addedTime ? dateFormat.format(station.addedTime) : subtitle,
            station.id,
            { removable: true }
        );
    });

    const stationCount = query
        ? `${regular.length} of ${stations.length} stations`
        : `${stations.length} Stations`;
    const countLabel = !showShuffle ? stationCount : regular.length ? stationCount + ' + Shuffle' : 'Shuffle Stations';

    DOM.pageContent.querySelector('.library-count').textContent = countLabel;
    const grid = document.getElementById('library-cards');
    const focused = document.activeElement;
    const focusedCard = grid.contains(focused) && focused.closest('.card');
    grid.innerHTML = cardsHtml || createEmptyState('No matches', `No stations matching "${filterQuery}"`);

    // Attach click handlers
    const shuffleCard = document.getElementById('library-shuffle-card');
    if (shuffleCard) {
        addMixEditButton(shuffleCard);
        shuffleCard.addEventListener('click', async () => {
            const result = await returnAfterSelection(window.api.content.playShuffle());
            if (result && result.error) {
                alert('Failed to shuffle stations: ' + result.error);
            }
        });
    }

    const cards = new Map();
    document.querySelectorAll('#library-cards .card:not(#library-shuffle-card)').forEach((card, index) => {
        // Names can be duplicated; both actions must resolve the card's station ID.
        const getStation = () => AppState.stations.find(station => String(station.id) === card.dataset.id);
        if (pinsEnabled) {
            const station = ordered[index];
            cards.set(station, card);
            window.RadioHome.addPin(card, station, event => {
                if (byDate) return;
                // Move only this card so the filter, scroll position and other cards stay intact.
                const order = window.RadioHome.pinnedFirst(regular);
                const next = cards.get(order[order.indexOf(station) + 1]) ?? null;
                if (card.nextElementSibling === next) return;
                const button = event.currentTarget;
                const focused = document.activeElement === button;
                card.parentElement.insertBefore(card, next);
                if (focused) button.focus({ preventScroll: event.detail !== 0 });
            });
        }
        card.addEventListener('click', () => {
            const station = getStation();
            if (station) playStation(station);
        });
        card.querySelector('.card-remove-button').addEventListener('click', event => {
            event.stopPropagation();
            const station = getStation();
            if (station) openStationRemoval(station);
        });
    });

    if (focusedCard) {
        const card = Array.from(grid.children).find(item =>
            item.classList.contains('card') && item.dataset.id === focusedCard.dataset.id);
        const target = focused === focusedCard ? card : card?.getElementsByClassName(focused.className)[0];
        (target || card || filterInput).focus({ preventScroll: true });
    }
}

// ============================================================================
// Theme System
// ============================================================================

const THEMES = {
    midnight: {
        name: 'Midnight Violet',
        preview: ['#1a0a2e', '#0d1b3e', '#7c5bf5'],
        vars: {
            '--bg-base': '#080810',
            '--grad-1': '#1a0a2e',
            '--grad-2': '#0d1b3e',
            '--grad-3': '#1e0a3a',
            '--accent': '#7c5bf5',
            '--accent-glow': 'rgba(124, 91, 245, 0.3)',
            '--accent-grad': 'linear-gradient(135deg, #6366f1, #a855f7)',
            '--accent-soft': 'rgba(124, 91, 245, 0.12)',
            '--glass': 'rgba(255, 255, 255, 0.045)'
        }
    },
    ocean: {
        name: 'Deep Ocean',
        preview: ['#0a1628', '#0c2340', '#3b82f6'],
        vars: {
            '--bg-base': '#060d1a',
            '--grad-1': '#0a1628',
            '--grad-2': '#0c2340',
            '--grad-3': '#0a1e38',
            '--accent': '#3b82f6',
            '--accent-glow': 'rgba(59, 130, 246, 0.3)',
            '--accent-grad': 'linear-gradient(135deg, #2563eb, #06b6d4)',
            '--accent-soft': 'rgba(59, 130, 246, 0.12)',
            '--glass': 'rgba(255, 255, 255, 0.06)'
        }
    },
    emerald: {
        name: 'Emerald Forest',
        preview: ['#0a1e14', '#0d2818', '#10b981'],
        vars: {
            '--bg-base': '#060f0a',
            '--grad-1': '#0a1e14',
            '--grad-2': '#0d2818',
            '--grad-3': '#0a2416',
            '--accent': '#10b981',
            '--accent-glow': 'rgba(16, 185, 129, 0.3)',
            '--accent-grad': 'linear-gradient(135deg, #059669, #34d399)',
            '--accent-soft': 'rgba(16, 185, 129, 0.12)',
            '--glass': 'rgba(255, 255, 255, 0.05)'
        }
    },
    sunset: {
        name: 'Sunset Blaze',
        preview: ['#2a0a0a', '#3d1a0a', '#f97316'],
        vars: {
            '--bg-base': '#120606',
            '--grad-1': '#2a0a0a',
            '--grad-2': '#3d1a0a',
            '--grad-3': '#2e0e08',
            '--accent': '#f97316',
            '--accent-glow': 'rgba(249, 115, 22, 0.3)',
            '--accent-grad': 'linear-gradient(135deg, #ea580c, #fbbf24)',
            '--accent-soft': 'rgba(249, 115, 22, 0.12)',
            '--glass': 'rgba(255, 255, 255, 0.06)'
        }
    },
    rose: {
        name: 'Rose Quartz',
        preview: ['#2a0a1e', '#3d0a28', '#ec4899'],
        vars: {
            '--bg-base': '#120610',
            '--grad-1': '#2a0a1e',
            '--grad-2': '#3d0a28',
            '--grad-3': '#2e0820',
            '--accent': '#ec4899',
            '--accent-glow': 'rgba(236, 72, 153, 0.3)',
            '--accent-grad': 'linear-gradient(135deg, #db2777, #f472b6)',
            '--accent-soft': 'rgba(236, 72, 153, 0.12)',
            '--glass': 'rgba(255, 255, 255, 0.055)'
        }
    },
    arctic: {
        name: 'Arctic Frost',
        preview: ['#0a1420', '#0e1c2e', '#67e8f9'],
        vars: {
            '--bg-base': '#060c14',
            '--grad-1': '#0a1420',
            '--grad-2': '#0e1c2e',
            '--grad-3': '#0c1826',
            '--accent': '#67e8f9',
            '--accent-glow': 'rgba(103, 232, 249, 0.3)',
            '--accent-grad': 'linear-gradient(135deg, #06b6d4, #a5f3fc)',
            '--accent-soft': 'rgba(103, 232, 249, 0.12)',
            '--glass': 'rgba(255, 255, 255, 0.08)'
        }
    },
    neon: {
        name: 'Neon Cyber',
        preview: ['#0a0a1a', '#1a0a2e', '#22d3ee'],
        vars: {
            '--bg-base': '#050510',
            '--grad-1': '#0a0a1a',
            '--grad-2': '#1a0a2e',
            '--grad-3': '#0a0a20',
            '--accent': '#22d3ee',
            '--accent-glow': 'rgba(34, 211, 238, 0.3)',
            '--accent-grad': 'linear-gradient(135deg, #8b5cf6, #22d3ee)',
            '--accent-soft': 'rgba(34, 211, 238, 0.12)',
            '--glass': 'rgba(255, 255, 255, 0.08)'
        }
    },
    classic: {
        name: 'Classic Dark',
        preview: ['#121212', '#1a1a1a', '#1db954'],
        vars: {
            '--bg-base': '#0a0a0a',
            '--grad-1': '#121212',
            '--grad-2': '#1a1a1a',
            '--grad-3': '#161616',
            '--accent': '#1db954',
            '--accent-glow': 'rgba(29, 185, 84, 0.3)',
            '--accent-grad': 'linear-gradient(135deg, #1db954, #1ed760)',
            '--accent-soft': 'rgba(29, 185, 84, 0.12)',
            '--glass': 'rgba(255, 255, 255, 0.07)'
        }
    },
    adaptivePlus: {
        name: 'Adaptive+ (Experimental)',
        preview: ['#151530', 'linear-gradient(120deg, #9775ef, #fb8e9b)', '#f7c294'],
        vars: {
            '--palette-a': '#bca4ff', '--palette-b': '#fd9aab',
            '--accent': '#bca4ff',
            '--bg-base': 'color-mix(in srgb, var(--palette-a) 9%, #07070c)',
            '--grad-1': 'color-mix(in srgb, var(--palette-a) 33%, #08080e)',
            '--grad-2': 'color-mix(in srgb, var(--palette-b) 24%, #08080e)',
            '--grad-3': 'color-mix(in srgb, var(--palette-a) 15%, #08080e)',
            '--accent-grad': 'linear-gradient(125deg, var(--palette-a), var(--palette-b))',
            '--accent-soft': 'rgba(188,164,255,.15)', '--accent-glow': 'rgba(188,164,255,.5)',
            '--glass': 'color-mix(in srgb, var(--palette-a) 16%, #16151ebe)'
        }
    },
    adaptive: {
        name: 'Adaptive (Dynamic)',
        preview: ['#181b3a', 'linear-gradient(120deg, #3668c3, #7548bc)', 'linear-gradient(110deg, #4ed9de, #9472ff, #ff8bab)'],
        vars: {
            // These are defaults; they will be overwritten dynamically when a song plays
            '--bg-base': '#0a0a0a',
            '--grad-1': '#121212',
            '--grad-2': '#1a1a1a',
            '--grad-3': '#161616',
            '--accent': '#7c5bf5',
            '--accent-glow': 'rgba(124, 91, 245, 0.4)',
            '--accent-grad': 'linear-gradient(135deg, #7c5bf5, #000000)',
            '--accent-soft': 'rgba(124, 91, 245, 0.12)',
            '--glass': 'rgba(255, 255, 255, 0.07)'
        }
    }
};

const BG_EFFECTS = {
    waves: { name: 'Waves', desc: 'Flowing neon lines' },
    orbs: { name: 'Orbs', desc: 'Floating glowing spheres' },
    space: { name: 'Space', desc: 'Parallax starfield' },
    grid: { name: 'Grid', desc: 'Synthwave 3D floor' },
    particles: { name: 'Particles', desc: 'Falling digital snow' },
    rings: { name: 'Rings', desc: 'Pulsing concentric circles' },
    'reactive-bars': { name: 'Reactive (Bars)', desc: 'Frequency visualizer' },
    'reactive-circle': { name: 'Reactive (Circle)', desc: 'Pulsing equalizer ring' },
    'reactive-wave': { name: 'Reactive (Wave)', desc: 'Oscilloscope waveform' },
    static: { name: 'Static', desc: 'Clean gradient only' }
};

// A full or temporarily unavailable web storage area must not block startup
// or navigation. Keep failed appearance changes for the current window only.
const sessionAppearance = new Map();
function readAppearanceSetting(key) {
    if (sessionAppearance.has(key)) return sessionAppearance.get(key);
    try { return localStorage.getItem(key); }
    catch { return undefined; } // A missing preference returns null.
}

function saveAppearanceSetting(key, value) {
    try {
        if (value === null) localStorage.removeItem(key);
        else localStorage.setItem(key, value);
        sessionAppearance.delete(key);
    } catch {
        if (!sessionAppearance.size) showErrorToast('Appearance changes will only apply in this session.');
        sessionAppearance.set(key, value === null ? null : String(value));
    }
}

function applyTheme(themeId, save = true) {
    const theme = THEMES[themeId];
    if (!theme) return;

    const root = document.documentElement;
    Object.entries(theme.vars).forEach(([prop, value]) => {
        root.style.setProperty(prop, value);
    });

    if (save) saveAppearanceSetting('panedora-theme', themeId);
    AppState.currentTheme = themeId;

    root.classList.toggle('adaptive-plus', themeId === 'adaptivePlus');
    ++paletteRevision;
    window._lastExtractedArt = null;
    void refreshArtworkTheme(AppState.playerState?.coverArt);
}

// Feedback accessibility is independent of the selected appearance theme.
const COLORBLIND_MODES = Object.freeze({
    none: 'None (Default)',
    protanopia: 'Protanopia (red-green)',
    deuteranopia: 'Deuteranopia (red-green)',
    tritanopia: 'Tritanopia (blue-yellow)',
    monochrome: 'Monochrome'
});
const COLORBLIND_STORAGE_KEY = 'panedora-colorblind-mode';

function applyColorblindMode(mode, save = true) {
    const selected = Object.hasOwn(COLORBLIND_MODES, mode) ? mode : 'none';
    document.documentElement.dataset.colorblindMode = selected;
    AppState.colorblindMode = selected;
    if (save) saveAppearanceSetting(COLORBLIND_STORAGE_KEY, selected);
}

function loadSavedColorblindMode() {
    applyColorblindMode(readAppearanceSetting(COLORBLIND_STORAGE_KEY), false);
}

function loadSavedTheme() {
    const savedTheme = readAppearanceSetting('panedora-theme');
    if (savedTheme && Object.hasOwn(THEMES, savedTheme)) {
        applyTheme(savedTheme, false);
        return 'saved';
    }
    applyTheme('midnight', false);
    if (savedTheme === undefined) return 'unavailable';
    return savedTheme === null ? 'missing' : 'invalid';
}
function loadSavedEffect() {
    const savedEffect = readAppearanceSetting('panedora-effect');
    const valid = savedEffect && Object.hasOwn(BG_EFFECTS, savedEffect);
    applyBgEffect(valid ? savedEffect : 'waves', false);
    // Apply saved speed
    const savedSpeed = parseFloat(readAppearanceSetting('panedora-effect-speed')) || 1;
    applyEffectSpeed(savedSpeed, false);
    if (savedEffect === undefined) return 'unavailable';
    return valid ? 'saved' : savedEffect === null ? 'missing' : 'invalid';
}

function applyEffectSpeed(speed, save = true) {
    if (save) saveAppearanceSetting('panedora-effect-speed', speed);
    AppState.effectSpeed = speed;

    // Skip reactive effects and static — only scale non-reactive CSS animations
    const currentEffect = AppState.currentEffect || 'waves';
    if (currentEffect.startsWith('reactive-') || currentEffect === 'static') return;

    // Use Web Animations API playbackRate — changes speed without jumping
    const container = document.getElementById('bg-effects');
    if (!container) return;
    container.querySelectorAll('*').forEach(el => {
        el.getAnimations().forEach(anim => {
            anim.playbackRate = speed;
        });
    });
}

const LYRICS_STYLES = {
    glow: { name: 'Text Glow', desc: 'Glowing text with no background container' },
    pill: { name: 'Pill Box', desc: 'Highlight is a tightly padded wrapper' },
    bar: { name: 'Full Line', desc: 'Highlight spans the entire width of the screen' }
};

function applyLyricsStyle(styleId, save = true) {
    const style = LYRICS_STYLES[styleId];
    if (!style) return;

    if (save) saveAppearanceSetting('panedora-lyrics-style', styleId);
    AppState.currentLyricsStyle = styleId;

    const content = document.getElementById('lyrics-content');
    if (content) {
        content.classList.remove('style-glow', 'style-pill', 'style-bar');
        content.classList.add(`style-${styleId}`);
    }
    console.log(`[UI] Lyrics style applied: ${style.name}`);
}

function loadSavedLyricsStyle() {
    const savedStyle = readAppearanceSetting('panedora-lyrics-style');
    applyLyricsStyle(Object.hasOwn(LYRICS_STYLES, savedStyle) ? savedStyle : 'glow', false);
}

// Helper: Extract dominant color from image URL
// Use hue bins to find the strongest colors, then average their actual pixels.
// Reconstructing both colors with fixed HSL values washed deep reds out to pink.
function artworkPalette(pixels) {
    const bins = Array.from({ length: 24 }, () => ({ weight: 0, rgb: [0, 0, 0] }));
    for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i + 3] < 128) continue;
        const [h, s, l] = rgbToHsl(pixels[i], pixels[i + 1], pixels[i + 2]);
        if (s <= .12 || l <= .07 || l >= .93) continue;
        const bin = bins[Math.round(h * bins.length) % bins.length];
        const weight = s * (1 - Math.abs(l - .5));
        bin.weight += weight;
        for (let c = 0; c < 3; c++) bin.rgb[c] += pixels[i + c] * weight;
    }

    const primary = bins.reduce((best, bin) => bin.weight > best.weight ? bin : best);
    if (!primary.weight) return [[153, 163, 183], [96, 111, 139]];
    const index = bins.indexOf(primary);
    let secondary = null;
    for (const [i, bin] of bins.entries()) {
        const distance = Math.abs(i - index);
        if (Math.min(distance, bins.length - distance) < 2 || bin.weight < primary.weight * .035) continue;
        if (!secondary || bin.weight > secondary.weight) secondary = bin;
    }
    function sample(bin, tonalVariant = false) {
        const [h, s, l] = rgbToHsl(...bin.rgb.map(sum => sum / bin.weight));
        // Keep very dark colors visible and very pale ones from flooding the UI.
        const lightness = Math.min(.60, Math.max(.40, l));
        const tone = tonalVariant ? (lightness < .50 ? .59 : .39) : lightness;
        return hslToRgb(h, s, tone);
    }
    // Monochromatic covers get a second shade of the same hue.
    return [sample(primary), secondary ? sample(secondary) : sample(primary, true)];
}

let paletteRevision = 0;
async function refreshArtworkTheme(art) {
    const plus = AppState.currentTheme === 'adaptivePlus';
    if (!plus && AppState.currentTheme !== 'adaptive') return;
    if (window._lastExtractedArt === art) return;
    const revision = ++paletteRevision;
    window._lastExtractedArt = art;
    const style = document.documentElement.style;
    if (!art) {
        for (const [key, value] of Object.entries(THEMES[AppState.currentTheme].vars)) style.setProperty(key, value);
        return;
    }
    const result = await extractDominantColor(art, plus);
    if (revision !== paletteRevision) return;
    const [first, second] = plus ? result : [result.match(/\d+/g)];
    const accent = 'rgb(' + first.join(', ') + ')';
    style.setProperty('--accent', accent);
    style.setProperty('--accent-glow', 'rgba(' + first + ', 0.5)');
    style.setProperty('--accent-soft', 'rgba(' + first + ', 0.15)');
    if (plus) {
        style.setProperty('--palette-a', accent);
        style.setProperty('--palette-b', 'rgb(' + second + ')');
    } else {
        style.setProperty('--accent-grad', 'linear-gradient(135deg, ' + accent + ', #000000)');
    }
}

async function extractDominantColor(imgSrc, plus = false) {
    const fallback = plus ? [[188, 164, 255], [253, 154, 171]] : 'rgb(124, 91, 245)';
    return new Promise((resolve) => {
        const img = new Image();
        img.crossOrigin = 'Anonymous';
        img.onload = () => {
            const canvas = document.createElement('canvas');
            const ctx = canvas.getContext('2d');
            canvas.width = 50; // Scale down for speed
            canvas.height = 50;
            ctx.drawImage(img, 0, 0, 50, 50);

            try {
                const imageData = ctx.getImageData(0, 0, 50, 50).data;
                if (plus) return resolve(artworkPalette(imageData));
                const colors = {};
                let maxCount = 0;
                let dominant = [124, 91, 245]; // default purple fallback

                // Skip by 4 (RGBA)
                for (let i = 0; i < imageData.length; i += 4) {
                    const r = imageData[i];
                    const g = imageData[i + 1];
                    const b = imageData[i + 2];

                    // Ignore colors that are too dark/black or too bright/white
                    if ((r < 30 && g < 30 && b < 30) || (r > 240 && g > 240 && b > 240)) continue;

                    // Group similar colors by rounding
                    const rgb = `${Math.round(r / 10) * 10},${Math.round(g / 10) * 10},${Math.round(b / 10) * 10}`;
                    colors[rgb] = (colors[rgb] || 0) + 1;

                    if (colors[rgb] > maxCount) {
                        maxCount = colors[rgb];
                        dominant = [r, g, b];
                    }
                }

                // Ensure the color isn't too dark or too light for an accent
                const hsl = rgbToHsl(dominant[0], dominant[1], dominant[2]);
                if (hsl[2] < 0.4) {
                    const rgb = hslToRgb(hsl[0], hsl[1], 0.5);
                    dominant = [rgb[0], rgb[1], rgb[2]];
                } else if (hsl[2] > 0.75) {
                    // Cap lightness so accent is never washed-out white/grey
                    const rgb = hslToRgb(hsl[0], Math.max(hsl[1], 0.5), 0.65);
                    dominant = [rgb[0], rgb[1], rgb[2]];
                }

                resolve(`rgb(${dominant[0]}, ${dominant[1]}, ${dominant[2]})`);
            } catch (e) {
                console.error('[UI] Error extracting color:', e);
                resolve(fallback);
            }
        };
        img.onerror = () => resolve(fallback);
        img.src = imgSrc;
    });
}

function rgbToHsl(r, g, b) {
    r /= 255, g /= 255, b /= 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    let h, s, l = (max + min) / 2;

    if (max === min) {
        h = s = 0; // achromatic
    } else {
        const d = max - min;
        s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
        switch (max) {
            case r: h = (g - b) / d + (g < b ? 6 : 0); break;
            case g: h = (b - r) / d + 2; break;
            case b: h = (r - g) / d + 4; break;
        }
        h /= 6;
    }
    return [h, s, l];
}

function hslToRgb(h, s, l) {
    let r, g, b;

    if (s === 0) {
        r = g = b = l; // achromatic
    } else {
        const hue2rgb = (p, q, t) => {
            if (t < 0) t += 1;
            if (t > 1) t -= 1;
            if (t < 1 / 6) return p + (q - p) * 6 * t;
            if (t < 1 / 2) return q;
            if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
            return p;
        };

        const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
        const p = 2 * l - q;
        r = hue2rgb(p, q, h + 1 / 3);
        g = hue2rgb(p, q, h);
        b = hue2rgb(p, q, h - 1 / 3);
    }
    return [Math.round(r * 255), Math.round(g * 255), Math.round(b * 255)];
}

function applyBgEffect(effectId, save = true) {
    if (!BG_EFFECTS[effectId]) effectId = 'waves'; // fallback

    document.body.setAttribute('data-bg-effect', effectId);
    if (save) saveAppearanceSetting('panedora-effect', effectId);
    AppState.currentEffect = effectId;

    // Stop any physical rendering from the visualizer if we switch away from it
    if (window.visualizer) {
        window.visualizer.stop();
    }

    const container = document.getElementById('bg-effects');
    if (container) {
        container.innerHTML = ''; // Keep it clean

        if (effectId === 'waves') {
            container.innerHTML = `
                <div class="waves-container">
                    <svg class="waves" xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 24 150 28" preserveAspectRatio="none" shape-rendering="auto">
                    <defs><path id="gentle-wave" d="M-160 44c30 0 58-18 88-18s 58 18 88 18 58-18 88-18 58 18 88 18 v44h-352z" /></defs>
                    <g class="parallax-waves">
                    <use xlink:href="#gentle-wave" x="48" y="0" fill="var(--accent-glow)" />
                    <use xlink:href="#gentle-wave" x="48" y="3" fill="var(--accent-soft)" />
                    <use xlink:href="#gentle-wave" x="48" y="5" fill="var(--glass)" />
                    <use xlink:href="#gentle-wave" x="48" y="7" fill="var(--accent)" opacity="0.4" />
                    </g></svg>
                </div>
            `;
        } else if (effectId === 'orbs') {
            container.innerHTML = `
                <div class="orb orb-1"></div>
                <div class="orb orb-2"></div>
                <div class="orb orb-3"></div>
            `;
        } else if (effectId === 'space') {
            container.innerHTML = `
                <div class="star-layer"></div>
                <div class="star-layer"></div>
                <div class="star-layer"></div>
            `;
        } else if (effectId === 'grid') {
            container.innerHTML = `<div class="synth-grid"></div>`;
        } else if (effectId === 'particles') {
            let parts = '';
            for (let i = 0; i < 30; i++) {
                parts += `<div class="particle" style="left: ${Math.random() * 100}%; animation-delay: ${Math.random() * 5}s; animation-duration: ${4 + Math.random() * 4}s;"></div>`;
            }
            container.innerHTML = parts;
        } else if (effectId === 'rings') {
            container.innerHTML = `
                <div class="ring-container">
                    <div class="ring ring-1"></div>
                    <div class="ring ring-2"></div>
                    <div class="ring ring-3"></div>
                    <div class="ring ring-4"></div>
                </div>
            `;
        } else if (effectId.startsWith('reactive-')) {
            container.innerHTML = `<canvas id="reactive-canvas" style="width: 100%; height: 100%; position: absolute; top:0; left:0; pointer-events: none; opacity: 0.6; mix-blend-mode: screen;"></canvas>`;
            const canvas = document.getElementById('reactive-canvas');
            const styleName = effectId.replace('reactive-', '');

            // Note: window.visualizer.init(audioElement) must be called first 
            // after user interaction (like clicking play).
            const activeAudioEl = document.querySelector('audio');
            if (window.visualizer && activeAudioEl) {
                window.visualizer.init(activeAudioEl);
                window.visualizer.start(canvas, styleName);
            }
        }
    }

    // Apply saved speed via playbackRate on newly created elements
    const speed = AppState.effectSpeed || parseFloat(readAppearanceSetting('panedora-effect-speed')) || 1;
    if (speed !== 1 && container && !effectId.startsWith('reactive-') && effectId !== 'static') {
        requestAnimationFrame(() => {
            container.querySelectorAll('*').forEach(el => {
                el.getAnimations().forEach(anim => {
                    anim.playbackRate = speed;
                });
            });
        });
    }
}

let discordStatus = null;
let discordSettingsPending = false;
let songNotificationsEnabled = false;
let songNotificationsPending = false;

async function loadSongNotificationSettings() {
    if (!window.api.notifications) return;
    try {
        songNotificationsEnabled = (await window.api.notifications.getEnabled()) === true;
    } catch (error) {
        console.warn('[UI] Could not load song notification setting:', error);
    }
}

function renderSongNotificationToggle() {
    const toggle = document.getElementById('song-notifications-toggle');
    if (!toggle) return;
    toggle.checked = songNotificationsEnabled;
    toggle.disabled = songNotificationsPending;
}

function renderDiscordSettings() {
    const toggle = document.getElementById('discord-sharing-toggle');
    const status = document.getElementById('discord-sharing-status');
    if (!toggle || !status) return;
    toggle.checked = discordStatus?.enabled === true;
    toggle.disabled = discordSettingsPending || !discordStatus?.configured;
    const messages = {
        unconfigured: 'Discord sharing is not configured in this build.',
        disabled: 'Off',
        idle: 'Ready when music starts playing.',
        connecting: 'Connecting to Discord…',
        connected: 'Connected to Discord.',
        unavailable: 'Open the Discord desktop app. Panedora will reconnect automatically.',
        error: 'Discord could not update your activity. Check the application setup.'
    };
    status.textContent = discordSettingsPending ? 'Saving…' :
        messages[discordStatus?.status] || 'Loading…';
}

const SHORTCUT_CONTROLS = {
    toggle: { label: 'Play / Pause', mediaKey: 'Media Play/Pause', run: () => DOM.playPauseBtn.click() },
    next: { label: 'Next Track', mediaKey: 'Media Next Track', run: () => DOM.nextBtn.click() },
    prev: { label: 'Replay / Previous Track', mediaKey: 'Media Previous Track', run: () => DOM.prevBtn.click() },
    thumbUp: { label: 'Thumbs Up', run: () => handleThumb(true) },
    thumbDown: { label: 'Thumbs Down', run: () => handleThumb(false) }
};
const NUMPAD_SHORTCUT_LABELS = {
    numdec: 'Numpad Decimal', numadd: 'Numpad +', numsub: 'Numpad −',
    nummult: 'Numpad ×', numdiv: 'Numpad ÷'
};
let shortcutSettings = null;

function keyboardShortcutsHtml() {
    return `
        <div id="keyboard-shortcuts">
          <div class="setting-row" data-setting="keyboard hotkeys key bindings global">
            <div>
              <label class="setting-label" for="shortcut-background">Work in background</label>
              <p class="setting-help" id="shortcut-background-help">Use custom shortcuts while another app has focus.</p>
            </div>
            <input class="setting-toggle" id="shortcut-background" type="checkbox" role="switch"
                aria-describedby="shortcut-background-help" checked disabled>
          </div>
          ${Object.entries(SHORTCUT_CONTROLS).map(([action, { label, mediaKey }]) => `
            <div class="setting-row" data-setting="keyboard hotkeys key bindings">
              <div>
                <span class="setting-label">${label}</span>
                ${mediaKey ? `<p class="setting-help" data-default-shortcut="${action}">${mediaKey} · Default</p>` : ''}
                <p class="setting-help" data-shortcut-recording="${action}" role="status" hidden></p>
                <p class="setting-help" data-shortcut-unavailable="${action}" hidden>Could not register this shortcut in the background.</p>
              </div>
              <div class="shortcut-actions">
                <button type="button" class="shortcut-button" data-record-shortcut="${action}"
                    aria-label="Add custom shortcut for ${label}" aria-pressed="false" disabled>Add custom shortcut</button>
                <button type="button" class="shortcut-button" data-clear-shortcut="${action}"
                    aria-label="Clear ${label} shortcut" disabled>Clear</button>
              </div>
            </div>`).join('')}
          <p class="setting-help" id="shortcut-status" role="status"></p>
        </div>`;
}

function updateKeyboardShortcutsSettings() {
    const section = document.getElementById('keyboard-shortcuts');
    if (!section || !shortcutSettings) return;
    const { background, bindings, unavailable, recording, message, messageAction } = shortcutSettings;
    const backgroundToggle = document.getElementById('shortcut-background');
    const metaKey = window.api.platform === 'darwin' ? 'Command' : window.api.platform === 'win32' ? 'Win' : 'Super';
    backgroundToggle.checked = background;
    backgroundToggle.disabled = false;
    for (const [action, { label }] of Object.entries(SHORTCUT_CONTROLS)) {
        const accelerator = bindings[action];
        const keys = accelerator?.replace('Super+', metaKey + '+').split('+').map(key => {
            if (/^num[0-9]$/.test(key)) return 'Numpad ' + key.slice(-1);
            return NUMPAD_SHORTCUT_LABELS[key] || key;
        }).join(' + ');
        const button = section.querySelector(`[data-record-shortcut="${action}"]`);
        const active = recording === action;
        button.disabled = false;
        button.textContent = active ? 'Press keys…' : keys || 'Add custom shortcut';
        button.setAttribute('aria-label', active ? `Cancel setting shortcut for ${label}`
            : keys ? `Change shortcut for ${label}, ${keys}` : `Add custom shortcut for ${label}`);
        button.setAttribute('aria-pressed', String(active));
        section.querySelector(`[data-clear-shortcut="${action}"]`).disabled = !accelerator;
        section.querySelector(`[data-shortcut-unavailable="${action}"]`).hidden = !unavailable.includes(action);
        const recordingHelp = section.querySelector(`[data-shortcut-recording="${action}"]`);
        const showMessage = active || messageAction === action && !!message;
        recordingHelp.hidden = !showMessage;
        recordingHelp.textContent = showMessage
            ? message || 'Press Ctrl, Alt, or Command plus a key, or a function key. Esc cancels.' : '';
    }
    document.getElementById('shortcut-status').textContent = messageAction ? '' : message || '';
}

async function changeKeyboardShortcuts(change) {
    try {
        if (await change()) return;
    } catch (error) {
        console.error('[UI] Could not update keyboard shortcuts:', error);
    }
    updateKeyboardShortcutsSettings();
    showErrorToast('Could not update keyboard shortcuts. Please try again.');
}

function bindKeyboardShortcutsSettings() {
    const section = document.getElementById('keyboard-shortcuts');
    if (!section) return;
    const shortcuts = window.api.shortcuts;
    document.getElementById('shortcut-background').addEventListener('change', event => {
        const enabled = event.target.checked;
        void changeKeyboardShortcuts(() => shortcuts.setBackground(enabled));
    });
    for (const button of section.querySelectorAll('[data-record-shortcut]')) {
        button.addEventListener('click', () => {
            const action = button.dataset.recordShortcut;
            void changeKeyboardShortcuts(() => shortcuts.record(shortcutSettings?.recording === action ? null : action));
        });
    }
    for (const button of section.querySelectorAll('[data-clear-shortcut]')) {
        button.addEventListener('click', () => {
            void changeKeyboardShortcuts(() => shortcuts.clear(button.dataset.clearShortcut));
        });
    }
    updateKeyboardShortcutsSettings();
}

async function openDiagnosticLog() {
    const dialog = document.getElementById('diagnostics-dialog');
    if (dialog.open || dialog.getAttribute('aria-busy') === 'true') return;
    dialog.setAttribute('aria-busy', 'true');
    try {
        const report = await window.api.diagnostics.report();
        document.getElementById('diagnostics-preview').value = report?.text || '';
        document.getElementById('diagnostics-previous-exit').hidden = !report?.previousInterrupted;
        const count = report?.shuffleSongs;
        const status = document.getElementById('diagnostics-status');
        status.textContent = report ? '' : 'The diagnostic log is unavailable.';
        if (Number.isSafeInteger(count) && count >= 0) {
            status.textContent = `Shuffle mode trace · ${count} ${count === 1 ? 'song' : 'songs'} in log`;
        }
        document.getElementById('diagnostics-copy').disabled = !report;
        dialog.showModal();
        document.getElementById('diagnostics-notice').hidden = true;
    } catch {
        showErrorToast('Could not open the diagnostic log.');
    } finally {
        dialog.removeAttribute('aria-busy');
    }
}

function initDiagnostics() {
    const api = window.api?.diagnostics;
    if (!api) return;
    const dialog = document.getElementById('diagnostics-dialog');
    const notice = document.getElementById('diagnostics-notice');
    const preview = document.getElementById('diagnostics-preview');
    const status = document.getElementById('diagnostics-status');
    const copy = document.getElementById('diagnostics-copy');
    const issues = document.getElementById('diagnostics-issues');
    document.getElementById('diagnostics-review').addEventListener('click', openDiagnosticLog);
    document.getElementById('diagnostics-dismiss').addEventListener('click', () => { notice.hidden = true; });
    void api.takeStartupNotice().then(show => { notice.hidden = !show; }).catch(() => {});
    document.getElementById('diagnostics-close').addEventListener('click', () => dialog.close());
    copy.addEventListener('click', async () => {
        try {
            await navigator.clipboard.writeText(preview.value);
            status.textContent = 'Log copied.';
        } catch {
            preview.focus();
            preview.select();
            status.textContent = 'Copy the selected text with your keyboard.';
        }
    });
    issues.addEventListener('click', async () => {
        try {
            if (await api.openIssues()) return;
        } catch { /* Show an actionable message below. */ }
        status.textContent = 'Could not open GitHub Issues.';
    });
}

// A reset must read the saved values, including changes still crossing IPC.
const pendingSettings = { general: new Set(), playback: new Set(), integrations: new Set() };
function trackSettingSave(category, save) {
    return async (...args) => {
        const pending = pendingSettings[category];
        const request = save(...args);
        pending.add(request);
        try { return await request; }
        finally { pending.delete(request); }
    };
}

async function bindTrayOptions() {
    const container = document.getElementById('tray-options');
    if (!container || !window.api.tray) return;
    let options = await window.api.tray.get().catch(() => null);
    if (!container.isConnected) return;
    if (!options) {
        container.textContent = 'Could not load system tray and startup options.';
        return () => showErrorToast('Could not reset system tray and startup options. Reopen Settings and try again.');
    }
    const toggles = new Map();
    const loginHelp = 'Windows startup settings are unavailable. Check Settings → Apps → Startup in Windows.';
    for (const [key, label, help] of [
        ['minimize', 'Minimize to system tray', 'Use the tray icon to reopen Panedora after minimizing.'],
        ['close', 'Close to system tray', 'Keep listening when you close the window. Quit from the tray menu.'],
        ['startHidden', 'Launch minimized', `Start ${window.api.platform === 'darwin' ? 'in the Dock' : 'on the taskbar'}, even when Minimize to system tray is on.`],
        ['login', 'Start with Windows', 'Open Panedora when you sign in to Windows.']
    ]) {
        if (key === 'login' && !options.loginSupported) continue;
        const row = document.createElement('label');
        row.className = 'setting-row setting-label';
        const toggle = document.createElement('input');
        toggle.className = 'setting-toggle';
        toggle.type = 'checkbox';
        toggle.setAttribute('role', 'switch');
        toggle.onchange = trackSettingSave('general', async () => {
            const enabled = toggle.checked;
            for (const input of toggles.keys()) input.disabled = true;
            const saved = await window.api.tray.set(key, enabled).catch(() => null);
            if (!container.isConnected) return;
            if (key === 'login' && (!saved || saved.loginUnavailable || saved.login !== enabled)) {
                showErrorToast('Could not confirm Start with Windows. Check Settings → Apps → Startup in Windows.');
            } else if (!saved || !!saved[key] !== enabled) {
                showErrorToast('Could not save “' + label + '”. Check that Panedora can write to your profile.');
            }
            options = saved || options;
            for (const sync of toggles.values()) sync();
        });
        row.innerHTML = `<span>${label}<span class="setting-help">${help}</span></span>`;
        const sync = () => {
            toggle.disabled = key === 'login' && !!options.loginUnavailable;
            toggle.checked = !!options[key];
            row.querySelector('.setting-help').textContent = toggle.disabled ? loginHelp : help;
        };
        toggles.set(toggle, sync);
        sync();
        row.append(toggle);
        container.append(row);
    }
    return async () => {
        // Windows can change its startup switch while Settings remains open.
        // Refresh it before deciding which options still need to be disabled.
        const current = await window.api.tray.get().catch(() => null);
        if (!container.isConnected) return;
        if (!current) return showErrorToast('Could not reset system tray and startup options. Reopen Settings and try again.');
        options = current;
        for (const sync of toggles.values()) sync();
        for (const toggle of toggles.keys()) await turnOffSetting(toggle);
        if (options.loginUnavailable) showErrorToast('Could not confirm Start with Windows is off. Check Settings → Apps → Startup in Windows.');
    };
}

const EQ_PRESETS = {
    Flat: [0,0,0,0,0],
    'Bass Boost': [6,3,0,0,0],
    'Vocal Clarity': [-2,-1,2,4,1],
    Rock: [4,1,-2,3,4],
    Electronic: [5,2,-1,1,4]
};
const eqSettings = { enabled:false, preset:'Flat', custom:[0,0,0,0,0] };
function applyEqSettings() {
    const values = eqSettings.preset === 'Custom' ? eqSettings.custom : EQ_PRESETS[eqSettings.preset];
    window.visualizer?.setEqualizer?.(eqSettings.enabled, values);
}

function loadEqualizer() {
    try {
        const saved = JSON.parse(localStorage.getItem('panedora-equalizer'));
        if (!saved || !Array.isArray(saved.custom) || saved.custom.length !== 5 ||
            !saved.custom.every(v => Number.isInteger(v) && Math.abs(v) <= 9) ||
            !(Object.hasOwn(EQ_PRESETS,saved.preset) || saved.preset === 'Custom')) return;
        eqSettings.enabled = saved.enabled === true;
        eqSettings.preset = saved.preset;
        eqSettings.custom = saved.custom;
        applyEqSettings();
    } catch { /* Malformed preferences leave the EQ off. */ }
}

function saveEqualizer() {
    applyEqSettings();
    try { localStorage.setItem('panedora-equalizer', JSON.stringify(eqSettings)); }
    catch { showErrorToast('Equalizer changes will only apply in this session.'); }
}

function bindEqualizer() {
    const container = document.getElementById('eq-controls');
    if (!container || !window.visualizer?.setEqualizer) return;
    container.innerHTML = `<div class="setting-row">
        <div><label class="setting-label" for="eq-enabled">Equalizer</label>
        <p class="setting-help">Use a preset or adjust five bands. Panedora balances boosts automatically.</p></div>
        <input class="setting-toggle" id="eq-enabled" type="checkbox" role="switch"></div>
        <div id="eq-panel">
          <select class="colorblind-select" aria-label="Equalizer preset">
            ${[...Object.keys(EQ_PRESETS),'Custom'].map(name => '<option>' + name + '</option>').join('')}
          </select>
          ${['60 Hz','250 Hz','1 kHz','4 kHz','12 kHz'].map(label =>
            '<label>' + label + '<input aria-label="' + label + '" type="range" min="-9" max="9" step="1"><output></output></label>'
          ).join('')}
        </div>`;
    const toggle = container.querySelector('#eq-enabled'), panel = container.querySelector('#eq-panel');
    const preset = panel.querySelector('select'), sliders = [...panel.querySelectorAll('input')];
    function render() {
        toggle.checked = eqSettings.enabled;
        panel.hidden = !toggle.checked;
        preset.value = eqSettings.preset;
        const gains = EQ_PRESETS[preset.value] || eqSettings.custom;
        sliders.forEach((slider,i) => {
            slider.value = gains[i];
            const label = (gains[i] > 0 ? '+' : '') + gains[i] + ' dB';
            slider.nextElementSibling.textContent = label;
            slider.setAttribute('aria-valuetext',label);
        });
    }
    function save() {
        saveEqualizer();
        render();
    }
    toggle.onchange = () => { eqSettings.enabled = toggle.checked; save(); };
    preset.onchange = () => { eqSettings.preset = preset.value; save(); };
    for (const slider of sliders) slider.oninput = () => {
        eqSettings.custom = sliders.map(input => input.valueAsNumber);
        eqSettings.preset = 'Custom';
        save();
    };
    render();
}

window.addEventListener('panedora-eq-error', () => {
    eqSettings.enabled = false;
    bindEqualizer();
    showErrorToast('Equalizer unavailable. Playing without EQ.');
});

const AFTER_PLAYBACK_LABEL = 'After on-demand playback';
const AFTER_PLAYBACK_OPTIONS = [
    ['stop', 'Stop playback'],
    ['return', 'Return to previous station'],
    ['radio', 'Start song radio']
];

async function bindAfterPlayback() {
    const row = document.getElementById('after-playback-row');
    const preference = window.api.settings?.afterPlayback;
    if (!row || !preference) return;
    let choice = await preference().catch(() => null);
    // A missed read must not silently skip Stop when a Premium listener
    // resets Playback. Keep the choice unknown until a save succeeds.
    if (!row.isConnected || (!choice && !AppState.premium)) return;

    const picker = row.querySelector('.after-playback-picker');
    const trigger = picker.querySelector('.station-mode-select');
    trigger.setAttribute('aria-describedby', 'after-playback-description');
    async function save(requested) {
        trigger.setAttribute('aria-disabled', 'true');
        const saved = await preference(requested).catch(() => null);
        if (!row.isConnected) return;
        if (!saved) showErrorToast('Could not save playback preference.');
        choice = saved || choice;
        setValue(choice);
        trigger.removeAttribute('aria-disabled');
    }
    const setValue = bindThemedPicker(picker, choice, trackSettingSave('playback', save),
        positionSettingsMenus, 'Could not load');
    row.hidden = false;
    return async () => {
        if (!row.isConnected || choice === 'stop') return;
        await save('stop');
    };
}

function positionSettingsMenus() {
    for (const id of ['after-playback', 'home-layout']) {
        const menu = document.getElementById(id + '-menu');
        if (!menu || menu.hidden) continue;
        const trigger = document.getElementById(id);
        const viewport = document.getElementById('main-scroll').getBoundingClientRect();
        if (!positionPickerMenu(menu, trigger, viewport)) {
            menu.hidden = true;
            trigger.setAttribute('aria-expanded', 'false');
        }
    }
}

function appearanceSettingsHtml() {
    const themes = Object.entries(THEMES).map(([id, { name, preview }]) => {
        const [base, middle, accent] = preview;
        const label = id === 'adaptivePlus' ? 'Adaptive+' : id === 'adaptive' ? 'Adaptive' : name;
        return settingsSwatch('theme', id, label, name, `
            <span class="swatch-preview" aria-hidden="true" style="background:${base}">
                <span style="background:${middle}"></span><span style="background:${accent}"></span>
            </span>`);
    });
    const effects = Object.entries(BG_EFFECTS).map(([id, { name, desc }]) =>
        `<button type="button" class="theme-swatch effect-choice" data-effect="${id}" title="${escapeAttribute(desc)}" aria-pressed="false">
            <span class="swatch-label">${name}</span>
        </button>`);
    const lyrics = Object.entries(LYRICS_STYLES).map(([id, { name, desc }]) => settingsSwatch('lyrics-style', id, name, desc,
        `<span class="lyrics-content style-${id}" aria-hidden="true"><span class="lyrics-line active"><span class="lyric-text">Sample</span></span></span>`));
    return `${window.RadioHome?.settings() || ''}
        <div class="appearance-group" data-setting="palette colors colours dynamic album artwork">
            <h3>Color theme</h3>
            <div class="theme-grid">${themes.join('')}</div>
            <p id="adaptive-theme-help" class="setting-help" hidden></p>
        </div>
        <div class="appearance-group" data-setting="motion visualizer spectrum animation speed reactive">
            <h3>Background effects</h3>
            <div class="theme-grid">${effects.join('')}</div>
            <div class="effect-speed-control">
                <label for="effect-speed-slider">Animation speed</label>
                <input type="range" id="effect-speed-slider" min="0.2" max="3" step="0.1">
                <output id="speed-label" for="effect-speed-slider"></output>
            </div>
        </div>
        <div class="appearance-group" data-setting="lyric text highlight style">
            <h3>Lyrics highlight style</h3>
            <div class="theme-grid lyrics-grid">${lyrics.join('')}</div>
        </div>`;
}

function bindAppearanceSettings(onLayoutChange) {
    const panel = document.getElementById('settings-appearance');
    const resetLayout = window.RadioHome?.bindSettings(onLayoutChange);
    const speed = document.getElementById('effect-speed-slider');
    const output = document.getElementById('speed-label');
    function sync() {
        const effect = AppState.currentEffect || readAppearanceSetting('panedora-effect') || 'waves';
        const theme = AppState.currentTheme || readAppearanceSetting('panedora-theme') || 'midnight';
        const lyrics = AppState.currentLyricsStyle || readAppearanceSetting('panedora-lyrics-style') || 'glow';
        for (const button of panel.querySelectorAll('.theme-swatch')) {
            const active = button.dataset.theme === theme || button.dataset.effect === effect || button.dataset.lyricsStyle === lyrics;
            button.classList.toggle('active', active);
            button.setAttribute('aria-pressed', String(active));
        }
        const help = panel.querySelector('#adaptive-theme-help');
        help.textContent = theme === 'adaptive' ? 'Adaptive follows the album artwork.' :
            theme === 'adaptivePlus' ? 'Adaptive+ (Experimental) uses two colors from the cover.' : '';
        help.hidden = !help.textContent;
        speed.parentElement.hidden = effect.startsWith('reactive-') || effect === 'static';
        speed.value = parseFloat(readAppearanceSetting('panedora-effect-speed')) || 1;
        output.textContent = speed.valueAsNumber.toFixed(1) + '×';
    }
    panel.addEventListener('click', event => {
        const button = event.target.closest('.theme-swatch');
        if (!button) return;
        const { theme, effect, lyricsStyle } = button.dataset;
        if (theme) applyTheme(theme);
        if (effect) applyBgEffect(effect);
        if (lyricsStyle) applyLyricsStyle(lyricsStyle);
        if (theme || effect) window.api.diagnostics?.reportAppearance({ changed: theme ? 'theme' : 'effect' });
        sync();
    });
    speed.oninput = () => {
        applyEffectSpeed(speed.valueAsNumber);
        output.textContent = speed.valueAsNumber.toFixed(1) + '×';
    };
    sync();
    return () => {
        resetLayout?.();
        applyTheme('midnight');
        applyEffectSpeed(1);
        applyBgEffect('waves');
        applyLyricsStyle('glow');
        sync();
        window.api.diagnostics?.reportAppearance({ changed: 'theme' });
        window.api.diagnostics?.reportAppearance({ changed: 'effect' });
    };
}

// Keep the original controls mounted while filtering. The hidden attribute belongs to
// account/platform availability, so clearing a search cannot reveal an unavailable option.
function bindSettingsNavigation() {
    const page = document.querySelector('.settings-page');
    const search = page.querySelector('#settings-search');
    const clear = page.querySelector('#settings-clear');
    const results = page.querySelector('#settings-results');
    const scroll = document.getElementById('main-scroll');
    const categories = [...page.querySelectorAll('[data-category]')];
    const lastCategory = readAppearanceSetting('panedora-settings-category');
    let current = categories.find(button => button.dataset.category === lastCategory) || categories[0];
    const normalize = value => value.toLowerCase().replace(/[’']/g, '').replace(/[-/]/g, ' ').replace(/\s+/g, ' ').trim();
    // Index labels and choices, so e.g. “EQ” won't match “frequency” in an effect tooltip.
    function matchesSetting(item, category, words) {
        const labels = item.querySelectorAll('h3, .setting-label, .discord-setting-label, .swatch-label, .shortcut-button, [data-default-shortcut], option, .station-mode-option-name');
        const text = normalize([category, item.dataset.setting, ...Array.from(labels, el => el.textContent)].join(' '));
        return words.every(word => text.includes(word));
    }
    function filter() {
        if (!page.isConnected) return;
        const query = normalize(search.value);
        const words = query.split(' ');
        let matches = 0;
        clear.hidden = !search.value;
        for (const button of categories) {
            const panel = document.getElementById(button.getAttribute('aria-controls'));
            const active = !query && button === current;
            button.setAttribute('aria-pressed', String(active));
            let found = false;
            for (const item of panel.querySelectorAll('[data-setting]')) {
                const match = !query || matchesSetting(item, button.dataset.category, words);
                item.classList.toggle('settings-filtered', !match);
                if (match && !item.hidden && item.childElementCount) {
                    found = true;
                    matches++;
                }
            }
            panel.hidden = query ? !found : !active;
            const reset = panel.querySelector('.settings-reset');
            if (reset) reset.hidden = !!query;
        }
        results.textContent = !query ? '' : matches ? `${matches} matching ${matches === 1 ? 'setting' : 'settings'}` :
            'No settings found. Try a different search.';
    }
    function cancelRecording() {
        if (shortcutSettings?.recording) void changeKeyboardShortcuts(() => window.api.shortcuts.record(null));
    }
    function select(button) {
        cancelRecording();
        current = button;
        saveAppearanceSetting('panedora-settings-category', current.dataset.category);
        search.value = '';
        filter();
        scroll.scrollTop = 0;
    }
    for (const button of categories) button.onclick = () => select(button);
    page.querySelector('nav').onkeydown = event => {
        const index = categories.indexOf(event.target);
        const next = { ArrowDown: index + 1, ArrowRight: index + 1, ArrowUp: index - 1, ArrowLeft: index - 1,
            Home: 0, End: categories.length - 1 }[event.key];
        if (index < 0 || typeof next !== 'number') return;
        event.preventDefault();
        select(categories[(next + categories.length) % categories.length]);
        current.focus();
    };
    page.querySelector('.settings-sidebar').addEventListener('focusin', cancelRecording);
    search.oninput = () => {
        filter();
        scroll.scrollTop = 0;
    };
    clear.onclick = () => {
        select(current);
        search.focus();
    };
    search.onkeydown = event => {
        if (event.key !== 'Escape' || !search.value) return;
        event.preventDefault();
        clear.click();
    };
    filter();
    return filter;
}

function bindSettingsReset(resets) {
    const dialog = document.getElementById('settings-confirm');
    const cancel = document.getElementById('settings-cancel');
    const confirm = document.getElementById('settings-restore');
    const descriptions = {
        appearance: `Restore ${window.RadioHome?.defaultLayoutName ?? 'Classic Home'}, Midnight Violet, Waves at normal speed and Text Glow. Your pins and Shuffle mixes stay saved.`,
        general: 'Use the standard mini player and turn off system tray and startup options.',
        playback: 'Turn off volume normalization and the equalizer, clear custom EQ levels and stop after on-demand playback. Your volume stays the same.',
        shortcuts: 'Clear your custom key bindings and turn on background shortcuts. Default media keys stay available.',
        accessibility: 'Use the original thumbs-up and thumbs-down colors.',
        integrations: 'Turn off Discord sharing and song change notifications.'
    };
    cancel.onclick = () => dialog.close();
    dialog.oncancel = event => { if (confirm.disabled) event.preventDefault(); };
    for (const [id, reset] of Object.entries(resets)) {
        const panel = document.getElementById('settings-' + id);
        if (!panel) continue;
        const button = panel.querySelector('.settings-reset');
        button.onclick = () => {
            if (shortcutSettings?.recording) void window.api.shortcuts.record(null).catch(() => {});
            const title = panel.querySelector('h2').textContent;
            dialog.querySelector('h2').textContent = `Reset ${title} to defaults?`;
            dialog.querySelector('p').textContent = descriptions[id];
            confirm.onclick = async () => {
                cancel.disabled = confirm.disabled = true;
                try {
                    if (pendingSettings[id]?.size) await Promise.all(pendingSettings[id]);
                    await reset();
                } catch {
                    showErrorToast('Some settings could not be reset. Please try again.');
                } finally {
                    cancel.disabled = confirm.disabled = false;
                    if (dialog.open) dialog.close();
                }
            };
            dialog.showModal();
        };
    }
}

async function resetShortcuts() {
    const shortcuts = window.api.shortcuts;
    const { bindings, background } = await shortcuts.get();
    for (const action of Object.keys(bindings)) await shortcuts.clear(action);
    if (!background) await shortcuts.setBackground(true);
    const saved = await shortcuts.get();
    if (!saved.background || Object.keys(saved.bindings).length) throw new Error('Shortcut reset failed');
}

function renderSettingsPage({ preview = false } = {}) {
    const { api } = window;
    const panels = {
        appearance: appearanceSettingsHtml(),
        general: !preview && `
            ${api.library ? `<div class="setting-row" data-setting="library sync import collection stations saved liked songs thumbs ratings albums artists playlists">
                <div><span class="setting-label">Pandora library</span>
                    <p class="setting-help">Panedora imports your library once and saves it on this device. Sync here for changes made in Pandora. You can keep listening while it runs.</p>
                    <p class="setting-help" id="library-sync-status" role="status"></p>
                </div>
                <button class="shortcut-button" id="library-sync" aria-describedby="library-sync-status">Sync from Pandora</button>
            </div>` : ''}
            <div class="setting-row" data-setting="mini player compact classic window">
                <div>
                    <label class="setting-label" for="legacy-miniplayer-toggle">Use legacy miniplayer</label>
                    <p class="setting-help" id="legacy-miniplayer-description">Show a compact window with large album art the next time you open the mini player.</p>
                </div>
                <input class="setting-toggle" id="legacy-miniplayer-toggle" type="checkbox" role="switch" aria-describedby="legacy-miniplayer-description">
            </div>
            ${api.tray ? `<div class="tray-settings" data-setting="startup start launch minimize close system tray">
                <h3>System tray and startup</h3>
                <div id="tray-options"></div>
            </div>` : ''}`,
        playback: api.settings?.getNormalizeVolume && `
            <div id="after-playback-row" class="setting-row" data-setting="premium autoplay auto play song album playlist queue" hidden>
                <div>
                    <label class="setting-label" for="after-playback">${AFTER_PLAYBACK_LABEL}</label>
                    <p class="setting-help" id="after-playback-description">Choose what plays next. Song radio can add a station to your collection.</p>
                </div>
                ${themedPicker('after-playback', AFTER_PLAYBACK_LABEL, AFTER_PLAYBACK_OPTIONS, 'after-playback-picker')}
            </div>
            <div class="setting-row" data-setting="audio loudness normalization">
                <div>
                    <label class="setting-label" for="normalize-volume-toggle">Normalize volume (Experimental)</label>
                    <p class="setting-help" id="normalize-volume-description">Turn down loud tracks. The level may take a few seconds to settle.</p>
                    <p class="setting-help" id="normalize-volume-status" role="status"></p>
                </div>
                <input class="setting-toggle" id="normalize-volume-toggle" type="checkbox" role="switch" aria-describedby="normalize-volume-description normalize-volume-status">
            </div>
            <div id="eq-controls" data-setting="audio eq bass treble equalizer preset"></div>`,
        shortcuts: api.shortcuts && keyboardShortcutsHtml(),
        accessibility: `<div class="setting-row colorblind-setting" data-setting="color blind colourblind vision contrast feedback thumbs up down">
            <div>
                <label class="setting-label" for="colorblind-mode">Colorblind mode</label>
                <p class="setting-help" id="colorblind-description">Adjust thumbs-up and thumbs-down colors throughout Panedora. Your theme and album artwork stay unchanged.</p>
            </div>
            <select class="colorblind-select" id="colorblind-mode" aria-describedby="colorblind-description">
                ${Object.entries(COLORBLIND_MODES).map(([id, name]) => `<option value="${id}"${id === (AppState.colorblindMode || 'none') ? ' selected' : ''}>${name}</option>`).join('')}
            </select>
            <div class="colorblind-preview" aria-label="Feedback color preview">
                <span><span class="mini-thumb-btn" aria-hidden="true">${HISTORY_THUMB_UP_ICON}</span>Inactive</span>
                <span><span class="mini-thumb-btn liked" aria-hidden="true">${HISTORY_THUMB_UP_ICON}</span>Liked</span>
                <span><span class="mini-thumb-btn disliked" aria-hidden="true">${HISTORY_THUMB_DOWN_ICON}</span>Disliked</span>
            </div>
        </div>`,
        integrations: !preview && (api.discord || api.notifications) && `
            ${api.discord ? `<div class="discord-setting" data-setting="rich presence rpc activity privacy">
                <div>
                    <label class="discord-setting-label" for="discord-sharing-toggle">Share what I’m listening to on Discord</label>
                    <p class="discord-setting-description" id="discord-sharing-description">Show the song, artist, album artwork and progress on your profile. Paused songs stay visible.</p>
                    <p class="discord-setting-status" id="discord-sharing-status" role="status"></p>
                </div>
                <input class="discord-sharing-toggle" id="discord-sharing-toggle" type="checkbox" role="switch" aria-describedby="discord-sharing-description discord-sharing-status">
            </div>` : ''}
            ${api.notifications ? `<div class="setting-row" data-setting="alerts toast popup">
                <div>
                    <label class="setting-label" for="song-notifications-toggle">Song change notifications</label>
                    <p class="setting-help" id="song-notifications-description">Show a silent desktop notification when a new song starts in the background and no visible mini player is always on top.</p>
                </div>
                <input class="setting-toggle" id="song-notifications-toggle" type="checkbox" role="switch" aria-describedby="song-notifications-description">
            </div>` : ''}`,
        support: !preview && (api.diagnostics || AppState.appVersion) && `
            ${AppState.appVersion ? `<div class="setting-row" data-setting="about version release">
                <div><span class="setting-label">Panedora</span>
                    <p class="setting-help">Version ${escapeHtml(AppState.appVersion)}</p>
                </div>
            </div>` : ''}
            ${api.diagnostics ? `<div class="setting-row" data-setting="troubleshooting debug report bugs logs github">
                <div><span class="setting-label">Diagnostics</span>
                    <p class="setting-help">Review recent app activity before sharing a log in a GitHub issue.</p>
                </div>
                <button class="shortcut-button" id="submit-diagnostic-log">Submit diagnostic log</button>
            </div>` : ''}`
    };
    DOM.pageContent.innerHTML = settingsLayout(panels, preview);
    const filter = bindSettingsNavigation();
    const resetAppearance = bindAppearanceSettings(filter);
    document.getElementById('submit-diagnostic-log')?.addEventListener('click', openDiagnosticLog);
    window.DesktopLibrary?.bindSettings();
    const colorblind = document.getElementById('colorblind-mode');
    colorblind.onchange = () => applyColorblindMode(colorblind.value);
    if (preview) return;

    bindKeyboardShortcutsSettings();
    bindEqualizer();
    const tray = bindTrayOptions();
    const afterPlayback = bindAfterPlayback();
    void tray.then(filter);
    void afterPlayback.then(filter);
    filter();



    const legacyToggle = document.getElementById('legacy-miniplayer-toggle');
    legacyToggle.checked = useLegacyMiniplayer;
    legacyToggle.disabled = legacyMiniplayerPending;
    legacyToggle.onchange = trackSettingSave('general', async () => {
        legacyMiniplayerPending = true;
        legacyToggle.disabled = true;
        try {
            const saved = await api.settings.setLegacyMiniplayer(legacyToggle.checked);
            if (typeof saved !== 'boolean') throw new Error('Miniplayer setting was not saved');
            useLegacyMiniplayer = saved;
        } catch {
            showErrorToast('Could not save the miniplayer setting. Please try again.');
        } finally {
            legacyMiniplayerPending = false;
            const toggle = document.getElementById('legacy-miniplayer-toggle');
            if (toggle) {
                toggle.checked = useLegacyMiniplayer;
                toggle.disabled = false;
            }
        }
    });

    const discord = document.getElementById('discord-sharing-toggle');
    renderDiscordSettings();
    if (discord) discord.onchange = trackSettingSave('integrations', async () => {
        const enabled = discord.checked;
        discordSettingsPending = true;
        renderDiscordSettings();
        try {
            const status = await api.discord.setEnabled(enabled);
            if (status) discordStatus = status;
            else showErrorToast('Could not save Discord sharing. Please try again.');
        } catch {
            showErrorToast('Could not save Discord sharing. Please try again.');
        } finally {
            discordSettingsPending = false;
            renderDiscordSettings();
        }
    });

    const notifications = document.getElementById('song-notifications-toggle');
    renderSongNotificationToggle();
    if (notifications) notifications.onchange = trackSettingSave('integrations', async () => {
        songNotificationsPending = true;
        notifications.disabled = true;
        try {
            const saved = await api.notifications.setEnabled(notifications.checked);
            if (typeof saved !== 'boolean') throw new Error('Notification setting was not saved');
            songNotificationsEnabled = saved;
        } catch {
            showErrorToast('Could not save the notification setting. Please try again.');
        } finally {
            songNotificationsPending = false;
            renderSongNotificationToggle();
        }
    });

    const normalize = document.getElementById('normalize-volume-toggle');
    renderNormalizeVolumeToggle();
    if (normalize) normalize.onchange = trackSettingSave('playback', async () => {
        const enabled = normalize.checked;
        normalizeVolumePending = true;
        renderNormalizeVolumeToggle();
        try {
            const saved = await api.settings.setNormalizeVolume(enabled);
            if (typeof saved !== 'boolean') throw new Error('Normalization setting was not saved');
            normalizeVolumeEnabled = saved;
            window.visualizer?.setNormalizationEnabled?.(saved);
        } catch {
            showErrorToast('Could not save volume normalization. Please try again.');
        } finally {
            normalizeVolumePending = false;
            renderNormalizeVolumeToggle();
        }
    });

    bindSettingsReset({
        appearance: resetAppearance,
        general: async () => {
            const resetTray = await tray;
            await turnOffSetting(legacyToggle);
            await resetTray?.();
        },
        playback: async () => {
            const resetAfter = await afterPlayback;
            await turnOffSetting(normalize);
            await resetAfter?.();
            if (document.getElementById('eq-enabled')) {
                Object.assign(eqSettings, { enabled: false, preset: 'Flat', custom: [...EQ_PRESETS.Flat] });
                saveEqualizer();
                bindEqualizer();
            }
        },
        shortcuts: resetShortcuts,
        accessibility: () => {
            colorblind.value = 'none';
            colorblind.onchange();
        },
        integrations: async () => {
            await turnOffSetting(discord);
            await turnOffSetting(notifications);
        }
    });
}

// Resets use the same save path, hardware effects and error recovery as manual changes.
async function turnOffSetting(toggle) {
    if (!toggle || !toggle.isConnected || !toggle.checked) return;
    if (toggle.disabled) throw new Error('Setting unavailable');
    toggle.checked = false;
    await toggle.onchange();
}

const HISTORY_THUMB_UP_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14"><path d="M14 9V5a3 3 0 0 0-3-3l-4 9v11h11.28a2 2 0 0 0 2-1.7l1.38-9a2 2 0 0 0-2-2.3zM7 22H4a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2h3" /></svg>';
const HISTORY_THUMB_DOWN_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14"><path d="M10 15v4a3 3 0 0 0 3 3l4-9V2H5.72a2 2 0 0 0-2 1.7l-1.38 9a2 2 0 0 0 2 2.3zm7-13h2.67A2.31 2.31 0 0 1 22 4v7a2.31 2.31 0 0 1-2.33 2H17" /></svg>';

let replayBuffer = null;
let replayRequest = 0;

// Check the short-lived radio URL in a silent, detached element. An expired
// song should never interrupt the one playing or trigger automatic Next.
async function replayRecent(track, button) {
    if (button?.disabled || !track.replay) return;
    // Previous has already taken the shared slot before preparing its radio replay.
    if (track.replay !== 'previous' && window.api.platform !== 'demo' && !rateLimitOk('prev')) return;
    if (button) button.disabled = true;
    const { trackToken, playbackGeneration, trackIndex } = AppState.playerState;
    let slot;
    const revision = ++replayRequest;
    const current = () => revision === replayRequest && AppState.isLoggedIn &&
        trackToken === AppState.playerState.trackToken &&
        playbackGeneration === AppState.playerState.playbackGeneration &&
        trackIndex === AppState.playerState.trackIndex;
    const previous = track.replay === 'previous';
    if (previous) {
        pendingPrevious = current;
        syncReplayControl();
    }
    try {
        replayBuffer?.cancel();
        if (track.replay === 'catalog') {
            const result = await window.api.content.playItem({ type: 'catalog-track', id: track.catalogId });
            if (result?.error) showErrorToast(result.error);
            return;
        }
        // The main process resolves Previous against the live station session,
        // including any earlier presses, and checks rights again at commit.
        const expected = { trackToken, playbackGeneration, trackIndex };
        const candidate = previous
            ? await window.api.player.prepareReplay(null, { ...expected, previous: true })
            : await window.api.player.prepareReplay(track.trackToken, expected);
        if (!current()) return;
        if (!candidate) throw new Error();
        const audio = document.createElement('audio');
        audio.crossOrigin = 'anonymous';
        audio.preload = 'auto';
        slot = replayBuffer = { id: candidate.id, audio };
        const ready = await new Promise(resolve => {
            slot.cancel = () => {
                clearTimeout(slot.timer);
                if (replayBuffer === slot) replayBuffer = null;
                audio.removeAttribute('src');
                audio.load();
                resolve(false);
            };
            slot.timer = setTimeout(() => resolve(false), 10000);
            audio.addEventListener('loadeddata', () => resolve(true), { once: true });
            audio.addEventListener('error', () => resolve(false), { once: true });
            audio.src = candidate.audioURL;
        });
        if (replayBuffer !== slot) return;
        if (!ready || !current() || !await window.api.player.replay(slot.id)) throw new Error();
    } catch {
        if (slot && replayBuffer === slot) slot.cancel();
        if (current()) showErrorToast('This song is no longer available for replay.');
    } finally {
        if (button) button.disabled = false;
        if (pendingPrevious === current) {
            pendingPrevious = null;
            syncReplayControl();
        }
    }
}

function createHistoryRow(token) {
    const row = document.createElement('div');
    row.className = 'history-item';
    row.dataset.token = token;
    row.innerHTML = `
        <img class="history-art" src="${PLAYER_ART_PLACEHOLDER}" alt="">
        <div class="history-info">
            <span class="history-title"></span>
            <span class="history-artist"></span>
        </div>
        <button class="mini-thumb-btn history-replay" type="button" hidden>${REPLAY_ICON}</button>
        <div class="mini-thumbs history-thumbs">
            <button class="mini-thumb-btn history-thumb-btn history-thumb-up" data-thumb="up"
                aria-label="Thumb Up" title="Thumb Up">${HISTORY_THUMB_UP_ICON}</button>
            <button class="mini-thumb-btn history-thumb-btn history-thumb-down" data-thumb="down"
                aria-label="Thumb Down" title="Thumb Down">${HISTORY_THUMB_DOWN_ICON}</button>
        </div>
    `;
    row.addEventListener('click', event => {
        const button = event.target.closest('.history-thumb-btn');
        if (button && token) handleHistoryThumb(token, button.dataset.thumb === 'up');
    });
    return row;
}

function updateHistoryRow(row, track) {
    const title = row.querySelector('.history-title');
    let artist = row.querySelector('.history-artist');
    const songTitle = track.songTitle || '';
    const artistName = track.artistName || '';
    if (title.textContent !== songTitle) title.textContent = songTitle;
    const browse = !!(AppState.isLoggedIn && AppState.premium && track.artistRef && artistName.trim() &&
        window.api.content?.recentArtists && row.closest('.np-history'));
    if (browse !== (artist.tagName === 'BUTTON')) {
        const next = document.createElement(browse ? 'button' : 'span');
        next.className = browse ? 'history-artist artist-link' : 'history-artist';
        artist.replaceWith(next);
        artist = next;
    }
    if (browse) {
        artist.type = 'button';
        artist.id = 'recent-artist-' + track.artistRef;
        artist.title = 'Browse ' + artistName;
        artist.onclick = () => browsePlayingArtist(artist, track);
    }
    if (artist.textContent !== artistName) artist.textContent = artistName;
    const replay = row.querySelector('.history-replay');
    replay.hidden = !track.replay;
    replay.title = 'Replay ' + songTitle;
    replay.setAttribute('aria-label', replay.title);
    replay.onclick = () => replayRecent(track, replay);
    row.querySelector('.history-thumbs').hidden = track.stationFeedback === false;
    if (!isClassicMini()) window.SongQueue?.addButton(row, track);
    for (const feedback of ['liked', 'disliked']) {
        const active = track.feedback === feedback;
        const button = row.querySelector(feedback === 'liked' ? '.history-thumb-up' : '.history-thumb-down');
        row.classList.toggle(`history-${feedback}`, active);
        button.classList.toggle(feedback, active);
        if (button.getAttribute('aria-pressed') !== String(active)) button.setAttribute('aria-pressed', active);
    }
    loadPlayerArtwork(row.querySelector('.history-art'), getArtworkSources(track), track.trackToken);
}

function historyEmptyHtml() {
    return `
        <div class="empty-state" style="padding: 24px 0; min-height: auto;">
            <p style="text-align: left; color: rgba(255,255,255,0.7); margin-bottom: 8px;">Songs you've played will appear here.</p>
            <p style="text-align: left; color: rgba(255,255,255,0.4); font-size: 13px;">Stores your last 20 tracks.</p>
        </div>
    `;
}

// Songs shown in Recently Played: newest first, without the current song.
function getPastSongs(history) {
    const pastSongs = [...(history || [])];
    if (pastSongs.length > 0 && pastSongs[pastSongs.length - 1].trackToken === AppState.playerState.trackToken) {
        pastSongs.pop();
    }
    return pastSongs.reverse();
}

function updateHistoryList(list, tracks) {
    const empty = list.firstElementChild?.matches('.empty-state') ? list.firstElementChild : null;
    if (empty && !tracks.length) return;
    empty?.remove();

    // Keep loaded and in-flight images attached when a skip adds a row at the top.
    const rowsByToken = new Map();
    for (const row of list.children) {
        const token = row.dataset.token;
        if (!rowsByToken.has(token)) rowsByToken.set(token, []);
        rowsByToken.get(token).push(row);
    }
    const rows = tracks.map(track => {
        const token = String(track.trackToken ?? '');
        return rowsByToken.get(token)?.shift() ?? createHistoryRow(token);
    });
    for (const remainingRows of rowsByToken.values()) {
        for (const row of remainingRows) {
            cancelPlayerArtwork(row.querySelector('.history-art'));
            row.remove();
        }
    }
    if (!rows.length) list.innerHTML = historyEmptyHtml();
    rows.forEach((row, index) => {
        const currentRow = list.children[index];
        if (row !== currentRow) list.insertBefore(row, currentRow ?? null);
        updateHistoryRow(row, tracks[index]);
    });
}

// Keep a single audio element, queue and controls in fullscreen. The regular
// search and library views become transient panels over the listening surface.
let immersive = null;
function refreshPlaybackSource() {
    const state = AppState.playerState;
    const source = document.getElementById('np-source');
    if (!source && !immersive) return;
    const label = state.isShuffle ? shuffleLabel(!!state.shuffleMix, state.shuffleMix?.name) : state.stationName || '';
    if (source) {
        source.textContent = label;
        source.title = label;
        source.hidden = !label || (!state.isShuffle && !window.RadioHome?.enabled());
    }
    if (!immersive) return;
    const mode = state.stationModes?.modes?.find(m => m.id === state.stationModes.currentModeId);
    const heading = state.isShuffle ? label : [label || state.album || 'Panedora', mode?.name].filter(Boolean).join('  ·  ');
    immersive.station.textContent = heading;
    immersive.station.title = heading;
}

// A natural track change should never dismiss a search in progress.
function returnAfterSelection(request) {
    const panel = immersive?.panelToken;
    if (panel) Promise.resolve(request).then(result => {
        if (immersive?.panelToken === panel && !result?.error && result?.success !== false) {
            showImmersiveLayout();
        }
    }, () => {});
    return request;
}

function showImmersiveLayout(panel = '', origin = null) {
    const view = immersive;
    if (!view) return;
    view.browsing = panel;
    view.panelToken = ['library', 'search', 'artist'].includes(panel) ? {} : null;
    document.body.dataset.panel = panel;
    for (const button of view.bar.querySelectorAll("[data-open]")) {
        button.dataset.label ||= button.textContent;
        button.textContent = panel === button.dataset.open ? "Back to player" : button.dataset.label;
    }
    const page = view.panelToken ? panel : 'nowplaying';
    if (AppState.currentPage !== page) renderPage(page, origin);
    else updateFooterThumbVisibility();
    const lyrics = !panel && view.layout.value === 'studio';
    if (lyrics !== isLyricsMode) void toggleLyrics();
    document.body.dataset.stage = view.layout.value;
    if (lyrics) requestAnimationFrame(() => {
        if (immersive === view && isLyricsMode) {
            document.querySelector('#lyrics-content .lyrics-line.active')?.scrollIntoView({ block: 'center' });
        }
    });
    if (panel === 'search') DOM.searchInput.focus();
    if (panel === 'library') document.getElementById('library-filter')?.focus();
    view.wake();
}

function closeImmersive() {
    const view = immersive;
    if (!view) return;
    immersive = null;
    clearTimeout(view.timer);
    clearInterval(view.clock);
    view.events.abort();
    view.bar.remove();
    delete document.body.dataset.stage;
    delete document.body.dataset.panel;
    document.body.classList.remove('stage-idle');
    if (AppState.isLoggedIn) {
        renderPage(view.previous.page, view.previous);
        if (isLyricsMode !== view.lyrics) void toggleLyrics();
        document.getElementById('enter-immersive')?.focus();
    }
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
}

async function enterImmersive() {
    if (immersive || !AppState.isLoggedIn || document.body.classList.contains('mini-mode') ||
        document.querySelector('dialog[open]')) return;
    const bar = document.createElement('nav');
    bar.id = 'stage-nav';
    bar.setAttribute('aria-label', 'Immersive player');
    bar.innerHTML = `<strong></strong><button data-open="search">Search</button>
        <button data-open="library">Stations</button><button data-open="details">Tune &amp; recent</button>
        <select aria-label="Layout"><option value="cinema">Cinematic</option>
        <option value="studio">Cinematic with Lyrics</option></select>
        <time></time><button data-exit>Exit fullscreen</button>`;
    const view = immersive = { bar, station: bar.querySelector('strong'), layout: bar.querySelector('select'),
        previous: rememberPage(), lyrics: isLyricsMode, events: new AbortController() };
    const options = { signal: view.events.signal };
    view.wake = () => {
        clearTimeout(view.timer);
        document.body.classList.remove('stage-idle');
        if (!view.browsing) view.timer = setTimeout(() => document.body.classList.add('stage-idle'), 3800);
    };
    document.body.append(bar);
    const tick = () => bar.querySelector('time').textContent = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    tick();
    view.clock = setInterval(tick, 15000);
    for (const event of ['pointermove', 'pointerdown', 'keydown', 'focusin']) document.addEventListener(event, view.wake, options);
    for (const button of bar.querySelectorAll('[data-open]')) {
        button.onclick = () => showImmersiveLayout(view.browsing === button.dataset.open ? '' : button.dataset.open);
    }
    bar.querySelector('[data-exit]').onclick = closeImmersive;
    const savedLayout = readAppearanceSetting('stage-layout');
    view.layout.value = ['studio', 'lyrics'].includes(savedLayout) ? 'studio' : 'cinema';
    if (savedLayout && savedLayout !== view.layout.value) saveAppearanceSetting('stage-layout', view.layout.value);
    view.layout.onchange = () => {
        saveAppearanceSetting('stage-layout', view.layout.value);
        showImmersiveLayout();
    };
    document.addEventListener('fullscreenchange', () => {
        if (!document.fullscreenElement) closeImmersive();
    }, options);
    try {
        const ready = document.documentElement.requestFullscreen();
        refreshPlaybackSource();
        showImmersiveLayout();
        await ready;
    } catch {
        closeImmersive();
        showErrorToast('Fullscreen is unavailable. Try again from Now Playing.');
    }
}

document.addEventListener('keydown', event => {
    if (event.repeat || document.querySelector('dialog[open]') || shortcutSettings?.recording) return;
    if (event.key === 'Escape' && AppState.currentPage === 'artist' && !event.defaultPrevented &&
        !document.body.classList.contains('mini-mode')) {
        event.preventDefault();
        document.querySelector('#playing-artists #catalog-back')?.click();
        return;
    }
    if (event.key === 'F11' && window.api?.window?.toggleMini) {
        event.preventDefault();
        if (immersive) closeImmersive();
        else void enterImmersive();
    } else if (event.key === 'Escape' && AppState.catalogAlbum && !event.defaultPrevented &&
        !document.body.classList.contains('mini-mode')) {
        event.preventDefault();
        document.getElementById('album-back')?.click();
    } else if (event.key === 'Escape' && immersive) {
        if (immersive.browsing) showImmersiveLayout();
        else closeImmersive();
    } else if (event.key === 'Escape' && !event.defaultPrevented && !document.body.classList.contains('mini-mode')) {
        const exit = document.getElementById('exit-home-preview');
        if (exit) {
            // The same Escape must not also cancel the dialog we are reopening.
            event.preventDefault();
            exit.click();
        }
    }
});

function refreshPlayingCollection() {
    const row = document.querySelector('.np-feedback-row');
    if (!row || !window.DesktopLibrary?.collectionButton) return;
    const { trackToken, catalogId, track, artist } = AppState.playerState;
    const current = row.querySelector('.lv-collect');
    if (current && trackToken && current.dataset.collectionId === catalogId) return;
    current?.remove();
    if (!trackToken || !catalogId) return;
    const collect = window.DesktopLibrary.collectionButton({ id: catalogId, title: track, artist });
    if (collect) row.append(collect);
}

function renderNowPlayingPage() {
    const { track, artist, album, coverArt, time, duration, isPlaying } = AppState.playerState;

    DOM.pageContent.innerHTML = `
    <div class="now-playing-page fade-in${window.RadioHome?.enabled() ? ' radio-player' : ''}">
        <div class="np-toolbar"><button class="back-btn" id="np-back-btn">← Back</button>
            ${window.api?.window?.toggleMini && document.documentElement.requestFullscreen ?
                '<button class="back-btn" id="enter-immersive" title="Fullscreen (F11)">⛶　Fullscreen</button>' : ''}</div>

        <div class="np-content">
            <div class="np-left">
                <div class="np-artwork">
                    <img id="np-large-art" src="${PLAYER_ART_PLACEHOLDER}" alt="Album Art" />
                </div>
                <div class="np-track-info">
                    <p class="np-source" id="np-source" hidden></p>
                    <h2 class="np-track" id="np-large-title">${escapeHtml(track || 'Not Playing')}</h2>
                    <button type="button" class="np-artist" id="np-large-artist">${escapeHtml(artist || 'Select a station')}</button>
                    <p class="np-album" id="np-large-album">${escapeHtml(album || '')}</p>
                </div>

                <div class="np-feedback-row">
                    <button class="np-feedback-btn" id="np-thumbup" aria-label="Thumbs Up" title="Thumbs Up">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                            <path d="M14 9V5a3 3 0 0 0-3-3l-4 9v11h11.28a2 2 0 0 0 2-1.7l1.38-9a2 2 0 0 0-2-2.3zM7 22H4a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2h3"/>
                        </svg>
                    </button>
                    <button class="np-feedback-btn" id="np-thumbdown" aria-label="Thumbs Down" title="Thumbs Down">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                            <path d="M17 2H7.28a2 2 0 0 0-2 1.7L3.9 12.7a2 2 0 0 0 2 2.3H10l-1 4a3 3 0 0 0 3 3l5-9"/>
                            <path d="M17 2v11h3a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2h-3z"/>
                        </svg>
                    </button>
                </div>
            </div>
            
            <div class="np-right">
                <section class="station-tuning" id="np-station-tuning" aria-labelledby="np-tuning-title"></section>
                <div class="np-history">
                    <div class="np-history-heading"><h3 class="tune-title">Recently played</h3>
                        ${archive && window.RadioHome?.enabled() ? '<button class="radio-link" id="np-archive">History →</button>' : ''}
                    </div>
                    <div class="history-list"></div>
                </div>
            </div>
        </div>
    </div>`;

    // Attach event handlers
    renderPlayerArtwork();
    updateHistoryList(DOM.pageContent.querySelector('.np-history .history-list'), getPastSongs(AppState.playerState.history));
    document.getElementById('enter-immersive')?.addEventListener('click', enterImmersive);
    bindPlayingArtist(document.getElementById('np-large-artist'));
    document.getElementById('np-archive')?.addEventListener('click', () => renderPage('history'));
    document.getElementById('np-back-btn')?.addEventListener('click', () => {
        renderPage(playerOrigin?.page || 'home', playerOrigin);
    });

    // Sync thumb button states with current track feedback
    if (AppState.playerState.feedback === 'thumbUp') {
        document.getElementById('np-thumbup')?.classList.add('liked');
    } else if (AppState.playerState.feedback === 'thumbDown') {
        document.getElementById('np-thumbdown')?.classList.add('disliked');
    }

    document.getElementById('np-thumbup')?.addEventListener('click', () => handleThumb(true));
    document.getElementById('np-thumbdown')?.addEventListener('click', () => handleThumb(false));
    refreshPlayingCollection();
    refreshPlaybackSource();
    renderStationModes();
    requestStationModes();
}

let stationModesRequest = null;

async function requestStationModes() {
    const { stationId, playbackGeneration, isShuffle, stationLoading, streamBlocked, stationModes } = AppState.playerState;
    if (!document.getElementById('np-station-tuning') || !stationId || isShuffle || stationLoading || streamBlocked ||
        stationModes?.changing || stationModes?.status === 'loading' ||
        (stationModesRequest?.stationId === stationId && stationModesRequest?.generation === playbackGeneration)) return;
    const request = { stationId, generation: playbackGeneration };
    stationModesRequest = request;
    try {
        await window.api.player.getStationModes(stationId);
    } catch {
        if (stationModesRequest === request && AppState.playerState.stationId === stationId &&
            AppState.playerState.playbackGeneration === playbackGeneration) {
            AppState.playerState.stationModes = { status: 'error', error: 'Could not load station modes. Please try again.' };
            renderStationModes();
        }
    } finally {
        if (stationModesRequest === request) stationModesRequest = null;
    }
}

function renderStationModes() {
    const panel = document.getElementById('np-station-tuning');
    if (!panel) return;
    const { stationId, stationName, isShuffle, stationLoading, streamBlocked } = AppState.playerState;
    const state = AppState.playerState.stationModes || { status: 'idle' };
    const modes = (state.modes || []).filter(mode => mode.available);
    panel.hidden = !stationId || isShuffle ||
        (state.status === 'ready' && !state.error && (!state.available || !modes.length));
    if (panel.hidden) {
        panel.replaceChildren();
        panel.dataset.modeMarkup = '';
        panel.removeAttribute('aria-busy');
        return;
    }
    const current = modes.find(mode => mode.id === state.currentModeId);
    const loading = state.status === 'idle' || state.status === 'loading';
    const disabled = !stationId || stationLoading || streamBlocked || loading ||
        state.changing || state.status !== 'ready' || !state.available;
    let message = 'Changing modes starts a new song.';
    if (!stationId) message = 'Play a station to see its modes.';
    else if (stationLoading) message = 'Loading station…';
    else if (streamBlocked) message = 'Resume playback here to tune this station.';
    else if (state.changing) message = 'Changing station mode…';
    else if (state.error) message = state.error;
    else if (loading) message = 'Loading station modes…';
    else if (!state.available) message = 'Pandora does not offer modes for this station.';
    const placeholder = loading ? 'Loading modes…' : 'Select a mode';
    const options = modes.map(mode => `
        <button class="station-mode-option" id="np-mode-option-${mode.id}" type="button" role="option"
            data-mode-id="${mode.id}" tabindex="-1" aria-selected="${mode.id === state.currentModeId}">
            <span class="station-mode-option-name">${escapeHtml(mode.name)}</span>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m5 12 4 4L19 6"/></svg>
        </button>`).join('');
    const markup = `
        <h3 class="tune-title" id="np-tuning-title">Tune your station</h3>
        <p class="station-tuning-name">${escapeHtml(stationName || 'Current station')}</p>
        <span class="station-mode-label" id="np-mode-label">Listening mode</span>
        <div class="station-mode-picker">
            <button class="station-mode-select" id="np-mode-select" type="button" value="${current?.id ?? ''}"
                aria-haspopup="listbox" aria-expanded="false" aria-controls="np-mode-menu"
                aria-labelledby="np-mode-label np-mode-value" aria-describedby="np-mode-description np-mode-status" ${disabled ? 'disabled' : ''}>
                <span id="np-mode-value">${escapeHtml(current?.name || placeholder)}</span>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
            </button>
            <div class="station-mode-menu" id="np-mode-menu" role="listbox" aria-labelledby="np-mode-label" hidden>${options}</div>
        </div>
        <p class="station-mode-description" id="np-mode-description">${escapeHtml(current?.description || '')}</p>
        <p class="station-mode-status ${state.error && !state.changing ? 'is-error' : ''}" id="np-mode-status" role="status">${escapeHtml(message)}</p>
        ${state.error && !state.changing && !stationLoading && !streamBlocked ? '<button class="station-mode-retry" id="np-mode-retry" type="button">Reload modes</button>' : ''}
    `;
    // Audio time/pause updates must not replace a focused/open mode selector.
    const sessionKey = `${stationId}:${AppState.playerState.playbackGeneration}`;
    if (panel.dataset.modeMarkup === markup && panel.dataset.modeSession === sessionKey) return;
    panel.dataset.modeMarkup = markup;
    panel.dataset.modeSession = sessionKey;
    const restoreFocus = panel.contains(document.activeElement?.closest('.station-mode-picker'));
    panel.innerHTML = markup;
    panel.setAttribute('aria-busy', String(!!stationId && (loading || state.changing || stationLoading)));
    const select = document.getElementById('np-mode-select');
    const menu = document.getElementById('np-mode-menu');
    const picker = select.closest('.station-mode-picker');
    const optionButtons = Array.from(menu.querySelectorAll('[role="option"]'));
    const openMenu = (last = false) => {
        if (select.disabled) return;
        menu.hidden = false;
        select.setAttribute('aria-expanded', 'true');
        positionStationModeMenu();
        const selected = menu.querySelector('[aria-selected="true"]');
        focusStationModeOption(selected || optionButtons[last ? optionButtons.length - 1 : 0]);
    };
    select.addEventListener('click', () => menu.hidden ? openMenu() : closeStationModeMenu());
    picker.addEventListener('focusout', event => {
        if (!picker.contains(event.relatedTarget)) closeStationModeMenu();
    });
    picker.addEventListener('keydown', event => {
        if (event.key === 'Escape' && !menu.hidden) {
            event.preventDefault();
            event.stopPropagation();
            closeStationModeMenu(true);
        } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
            event.preventDefault();
            if (menu.hidden) { openMenu(event.key === 'ArrowUp' || event.key === 'End'); return; }
            const index = optionButtons.indexOf(document.activeElement);
            const next = event.key === 'Home' ? 0 : event.key === 'End' ? optionButtons.length - 1
                : (index + (event.key === 'ArrowDown' ? 1 : -1) + optionButtons.length) % optionButtons.length;
            focusStationModeOption(optionButtons[next]);
        }
    });
    optionButtons.forEach(option => option.addEventListener('click', async () => {
        if (select.disabled) return;
        const modeId = Number(option.dataset.modeId);
        closeStationModeMenu(true);
        if (modeId === state.currentModeId) return;
        select.disabled = true;
        try {
            const result = await window.api.player.setStationMode(stationId, modeId);
            if (!result?.success && result?.error && AppState.playerState.stationId === stationId) {
                showErrorToast(result.error);
            }
        } catch {
            showErrorToast('Could not change the station mode. Please try again.');
        } finally {
            // Force a refresh even if IPC rejected before a state event arrived.
            panel.dataset.modeMarkup = '';
            renderStationModes();
        }
    }));
    document.getElementById('np-mode-retry')?.addEventListener('click', () => requestStationModes());
    if (restoreFocus && !disabled) select?.focus();
}

function focusStationModeOption(option) {
    if (!option) return;
    option.focus({ preventScroll: true });
    // Scroll the options, never the page/history behind this floating menu.
    const menu = option.parentElement;
    if (option.offsetTop < menu.scrollTop) menu.scrollTop = option.offsetTop;
    else if (option.offsetTop + option.offsetHeight > menu.scrollTop + menu.clientHeight) {
        menu.scrollTop = option.offsetTop + option.offsetHeight - menu.clientHeight;
    }
}

function positionStationModeMenu() {
    const menu = document.getElementById('np-mode-menu');
    const trigger = document.getElementById('np-mode-select');
    if (!menu || menu.hidden || !trigger) return;
    // Fullscreen flattens the scroll wrapper into the player grid.
    const viewport = immersive
        ? { top: immersive.bar.getBoundingClientRect().bottom, bottom: window.innerHeight }
        : document.getElementById('main-scroll').getBoundingClientRect();
    if (!positionPickerMenu(menu, trigger, viewport)) closeStationModeMenu();
}

function positionPickerMenu(menu, trigger, viewport) {
    const anchor = trigger.getBoundingClientRect();
    if (!anchor.width) return true;
    const top = Math.max(0, viewport.top) + 8;
    const bottom = Math.min(window.innerHeight, viewport.bottom) - 8;
    if (anchor.bottom <= top || anchor.top >= bottom) return false;
    const below = Math.max(0, bottom - anchor.bottom - 6);
    const above = Math.max(0, anchor.top - top - 6);
    const height = Math.min(282, menu.scrollHeight + 2);
    const opensAbove = below < height && above > below;
    menu.dataset.placement = opensAbove ? 'above' : 'below';
    menu.style.maxHeight = Math.min(282, opensAbove ? above : below) + 'px';
    if (menu.contains(document.activeElement)) focusStationModeOption(document.activeElement);
    return true;
}

function closeStationModeMenu(restoreFocus = false) {
    const menu = document.getElementById('np-mode-menu');
    const trigger = document.getElementById('np-mode-select');
    if (!menu || !trigger) return;
    menu.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    if (restoreFocus) trigger.focus();
}

// Variables for lyrics state
let isLyricsMode = false;

let lyricsRequest = 0;
let lyricsTimer;

async function fetchLyrics(artist, title, album, duration) {
    if (!artist || !title) return { error: 'Select a song to see lyrics.' };
    try {
        return await window.api.content.fetchLyrics(artist, title, album, duration);
    } catch {
        return { error: 'Could not load lyrics. Try again later.' };
    }
}

function toggleLyrics() {
    isLyricsMode = !isLyricsMode;
    document.getElementById('lyrics-btn')?.classList.toggle('active', isLyricsMode);
    if (AppState.currentPage !== 'nowplaying' && isLyricsMode) renderPage('nowplaying');
    void toggleLyricsLogic();
}

async function toggleLyricsLogic() {
    clearTimeout(lyricsTimer);
    const request = ++lyricsRequest;
    const overlay = document.getElementById('lyrics-overlay');
    const content = document.getElementById('lyrics-content');
    overlay.classList.toggle('visible', isLyricsMode);
    if (!isLyricsMode) return;

    overlay.scrollTop = 0;
    content.innerHTML = '<div class="lyrics-loading">Loading lyrics…</div>';
    const { artist, track, album, duration, trackToken } = AppState.playerState;
    const result = await fetchLyrics(artist, track, album, duration);
    if (!isLyricsMode || request !== lyricsRequest || AppState.playerState.trackToken !== trackToken) return;
    if (!result?.success || !result.lyrics) {
        content.innerHTML = `<div class="lyrics-error">${escapeHtml(result?.error || 'Lyrics not found for this track.')}</div>`;
        return;
    }
    applyLyricsStyle(AppState.currentLyricsStyle || 'glow', false);
    renderLyricsHTML(content, result.lyrics);
}

function renderLyricsHTML(content, text) {
    // LRC accepts whole seconds, fractional seconds and repeated timestamps
    // for a shared line. Expand repeats before sorting them into playback order.
    const entries = [];
    const timestamp = /\[(\d{1,3}):([0-5]\d)(?:[.:](\d{1,3}))?\]/g;
    const offset = Number(text.match(/\[offset:\s*([+-]?\d+)\]/i)?.[1] || 0) / 1000;
    for (const line of text.split('\n')) {
        const words = line.replace(timestamp, '').trim();
        for (const [, minutes, seconds, fraction] of line.matchAll(timestamp)) {
            const time = Number(minutes) * 60 + Number(seconds) + Number('0.' + (fraction || '0')) - offset;
            entries.push({ time, words });
        }
    }
    if (!entries.length) {
        content.innerHTML = '<p class="lyrics-note">No timing available · Scroll to read</p>' +
            `<div class="lyrics-plain">${escapeHtml(text.trim())}</div>`;
        return;
    }
    entries.sort((a, b) => a.time - b.time);
    content.innerHTML = entries.map(({ time, words }) =>
        `<div class="lyrics-line" data-time="${time.toFixed(3)}"><span class="lyric-text">${escapeHtml(words || '♪')}</span></div>`
    ).join('');
    syncLyrics(document.querySelector('audio')?.currentTime ?? AppState.playerState.time ?? 0);
}

function syncLyrics(currentTime) {
    if (!isLyricsMode) return;
    const content = document.getElementById('lyrics-content');
    const previous = content.querySelector('.lyrics-line.active');
    let active = null;
    for (const line of content.querySelectorAll('.lyrics-line[data-time]')) {
        if (Number(line.dataset.time) > currentTime + 0.5) break;
        active = line;
    }
    if (active === previous) return;
    previous?.classList.remove('active');
    if (!active) {
        document.getElementById('lyrics-overlay').scrollTop = 0;
        return;
    }
    active.classList.add('active');
    active.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

// ============================================================================
// Sidebar Station List
// ============================================================================

function renderStationsList() {
    if (AppState.stations.length === 0) {
        DOM.stationsList.innerHTML = `
      <div class="empty-state" style="padding: 20px; text-align: center;">
        <p style="color: var(--text-subdued); font-size: 12px;">No stations</p>
      </div>`;
        return;
    }

    let html = `
      <div class="station-item special-action" id="shuffle-stations-btn" tabindex="0">
        <svg viewBox="0 0 24 24" fill="currentColor" style="width: 20px; height: 20px; margin-right: 10px; opacity: 0.95; shape-rendering: geometricPrecision;">
            <path d="M10.59 9.17L5.41 4 4 5.41l5.17 5.17 1.42-1.41zM14.5 4l2.04 2.04L4 18.59 5.41 20 17.96 7.46 20 9.5V4h-5.5zm.33 9.41l-1.41 1.41 3.13 3.13L14.5 20H20v-5.5l-2.04 2.04-3.13-3.13z"/>
        </svg>
        <span class="station-name" style="font-weight: 500;">Shuffle Stations</span>
      </div>
    `;
    stationsByRecency().forEach(station => {
        // Skip rendering the quickmix/shuffle station if it's in the standard list, since we have a dedicated button
        if (isShuffleCollectionStation(station)) return;
        
        html += createStationListItem(station.name, station.id, station.type);
    });

    DOM.stationsList.innerHTML = html;
    updateActiveStation();

    // Attach click handler for Shuffle Stations
    const shuffleBtn = document.getElementById('shuffle-stations-btn');
    if (shuffleBtn) {
        shuffleBtn.addEventListener('click', async () => {
            const result = await window.api.content.playShuffle();
            if (result && result.error) {
                showErrorToast('Failed to shuffle stations: ' + result.error);
            }
        });
    }

    // Attach click handlers
    document.querySelectorAll('.station-item:not(#shuffle-stations-btn)').forEach(item => {
        item.addEventListener('click', () => {
            const id = item.dataset.id;
            const station = AppState.stations.find(s => s.id === id);
            if (station) {
                playStation(station);
            }
        });

        // Attach delete handlers
        const deleteBtn = item.querySelector('.delete-btn');
        if (deleteBtn) {
            deleteBtn.addEventListener('click', (e) => {
                e.stopPropagation(); // Don't play the station
                const id = item.dataset.id;
                const station = AppState.stations.find(s => s.id === id);
                if (!station) return;

                openStationRemoval(station);
            });
        }
    });
}

let stationRemoval = null;
let whatsNew = null;

function showPendingWhatsNew() {
    if (!whatsNew?.pending || !AppState.isLoggedIn || document.hidden || immersive ||
        document.body.classList.contains('mini-mode') || document.querySelector('dialog[open]')) return;

    const dialog = document.getElementById('whats-new');
    dialog.querySelector('.release-version').textContent = whatsNew.version ? 'v' + whatsNew.version : 'Preview';
    dialog.querySelector('#try-new-home').hidden = !window.RadioHome || window.RadioHome.enabled();
    if (whatsNew.scrollTop === undefined) dialog.querySelector('details').open = false;
    dialog.querySelector('.release-error').hidden = true;
    whatsNew.pending = false;
    dialog.showModal();
    dialog.querySelector('.release-body').scrollTop = whatsNew.scrollTop ?? 0;
}

function suspendWhatsNew({ pending = false } = {}) {
    const dialog = document.querySelector('#whats-new[open]');
    if (!dialog || !whatsNew) return;
    whatsNew.pending = pending;
    whatsNew.scrollTop = dialog.querySelector('.release-body').scrollTop;
    dialog.close();
}

function resumeWhatsNew() {
    if (!whatsNew) return;
    whatsNew.pending = true;
    showPendingWhatsNew();
}

function acknowledgeWhatsNew() {
    if (!whatsNew) return;
    whatsNew = null;
    void window.api.updates.whatsNewShown().catch(() => {});
}

function initWhatsNew() {
    const dialog = document.getElementById('whats-new');
    if (!dialog || !window.api.updates?.whatsNewShown) return;
    dialog.querySelector('#try-new-home').addEventListener('click', () => {
        if (!dialog.open || !AppState.isLoggedIn || !window.RadioHome || window.RadioHome.enabled()) return;
        suspendWhatsNew();
        window.RadioHome.startPreview();
    });
    dialog.querySelector('.release-done').addEventListener('click', () => {
        if (!dialog.open || !whatsNew) return;
        acknowledgeWhatsNew();
        dialog.close();
    });
    const more = dialog.querySelector('details');
    more.addEventListener('toggle', () => {
        if (more.open) more.scrollIntoView({ block: 'nearest' });
        else dialog.querySelector('.release-body').scrollTop = 0;
    });
    dialog.querySelector('.release-notes').addEventListener('click', async () => {
        const error = dialog.querySelector('.release-error');
        error.hidden = true;
        try {
            if (await window.api.updates.releaseNotes()) return;
        } catch { /* Leave the highlights open for a retry. */ }
        error.hidden = false;
    });
    // A minimized launch, a player prompt or the mini player can delay the dialog.
    document.addEventListener('visibilitychange', showPendingWhatsNew);
    document.addEventListener('close', showPendingWhatsNew, true);
    document.addEventListener('fullscreenchange', showPendingWhatsNew);
}

let updateNotice = null;
let updateNoticeEventRevision = 0;

function receiveUpdateNotice(notice) {
    if (notice === null) {
        updateNotice = null;
        renderUpdateNotice();
        return;
    }
    if (!notice || typeof notice.version !== 'string' || typeof notice.currentVersion !== 'string' ||
        updateNotice?.version === notice.version) return;
    updateNotice = { ...notice, pending: false, error: null };
    renderUpdateNotice();
}

async function checkForUpdateNotice() {
    const revision = updateNoticeEventRevision;
    try {
        const notice = await window.api.updates?.check();
        // A pushed notice or dismissal is newer than a delayed startup response.
        if (revision === updateNoticeEventRevision) receiveUpdateNotice(notice);
    } catch {
        // Update checks never block sign-in or playback.
    }
}

function updateHeaderVisibility() {
    const header = document.getElementById('main-header');
    const banner = document.getElementById('update-banner');
    const searching = AppState.currentPage === 'search' && !AppState.catalogAlbum;
    if (DOM.searchContainer) DOM.searchContainer.style.display = searching ? 'block' : 'none';
    if (header && banner) header.hidden = document.body.classList.contains('mini-mode') || (!searching && banner.hidden);
}

function renderUpdateNotice() {
    const banner = document.getElementById('update-banner');
    if (!banner) return;
    const blocked = document.body.classList.contains('mini-mode') || stationRemoval || AppState.playerState.streamPrompt;
    banner.hidden = !updateNotice || !!blocked;
    updateHeaderVisibility();
    if (!updateNotice || blocked) {
        return;
    }
    document.getElementById('update-current-version').textContent = updateNotice.currentVersion;
    document.getElementById('update-available-version').textContent = updateNotice.version;
    document.getElementById('update-version-range').hidden = updateNotice.pending;
    document.getElementById('update-message').title = `Available: ${updateNotice.version}. Installed: ${updateNotice.currentVersion}.`;
    document.getElementById('update-error').textContent = updateNotice.error || '';
    document.getElementById('update-error').hidden = !updateNotice.error;
    document.getElementById('update-label').textContent = !updateNotice.pending ? 'Update available'
        : updateNotice.action === 'download' ? 'Opening download…' : 'Saving your choice…';
    banner.setAttribute('aria-busy', String(updateNotice.pending));
    ['update-download', 'update-later'].forEach(id => {
        document.getElementById(id).disabled = updateNotice.pending;
    });
}

async function answerUpdateNotice(action) {
    const notice = updateNotice;
    if (!notice || notice.pending) return;
    notice.pending = true;
    notice.action = action;
    notice.error = null;
    renderUpdateNotice();
    try {
        const result = await window.api.updates.respond(notice.version, action);
        if (updateNotice !== notice) return;
        if (result?.success) {
            updateNotice = null;
            renderUpdateNotice();
            return;
        }
        notice.error = result?.error || 'Could not save your choice. Please try again.';
    } catch {
        notice.error = 'Could not save your choice. Please try again.';
    }
    notice.pending = false;
    renderUpdateNotice();
}

function renderStationRemoval() {
    const modal = document.getElementById('station-remove-dialog');
    if (!modal) return;
    if (!stationRemoval) {
        if (modal.open) modal.close();
        return;
    }
    const { name, pending, error } = stationRemoval;
    document.getElementById('station-remove-name').textContent = name;
    document.getElementById('station-remove-error').textContent = error || '';
    document.getElementById('station-remove-error').hidden = !error;
    document.getElementById('station-remove-status').hidden = !pending;
    modal.setAttribute('aria-busy', String(pending));
    ['station-remove-confirm', 'station-remove-cancel', 'station-remove-close'].forEach(id => {
        document.getElementById(id).disabled = pending;
    });
    if (!modal.open) {
        modal.showModal();
        document.getElementById('station-remove-cancel').focus();
    }
}

function openStationRemoval(station) {
    if (stationRemoval?.pending || isShuffleCollectionStation(station)) return;
    stationRemoval = { id: station.id, name: station.name, pending: false, error: null };
    renderUpdateNotice();
    renderStationRemoval();
}

function closeStationRemoval(force = false) {
    if (stationRemoval?.pending && !force) return;
    stationRemoval = null;
    renderStationRemoval();
    renderUpdateNotice();
}

async function removeSelectedStation() {
    const removal = stationRemoval;
    if (!removal || removal.pending) return;
    removal.pending = true;
    removal.error = null;
    renderStationRemoval();
    try {
        const success = await window.api.content.removeStation(removal.id);
        if (stationRemoval !== removal) return;
        if (success) {
            closeStationRemoval(true);
            const nextFocus = AppState.currentPage === 'library'
                ? document.getElementById('library-filter')
                : DOM.stationsList.querySelector('.station-item.active, .station-item');
            nextFocus?.focus({ preventScroll: true });
            return;
        }
        removal.error = 'Could not remove this station. Please try again.';
    } catch {
        if (stationRemoval !== removal) return;
        removal.error = 'Could not remove this station. Please try again.';
    }
    removal.pending = false;
    renderStationRemoval();
    document.getElementById('station-remove-confirm').focus();
}

function updateActiveStation() {
    const { stationId, isShuffle } = AppState.playerState;
    document.querySelectorAll('#stations-list .station-item').forEach(item => {
        const active = !!stationId && (item.id === 'shuffle-stations-btn'
            ? isShuffle === true : !isShuffle && item.dataset.id === String(stationId));
        item.classList.toggle('active', active);
        if (active) item.setAttribute('aria-current', 'true');
        else item.removeAttribute('aria-current');
    });
}

function renderStreamPrompt() {
    const modal = document.getElementById('stream-conflict-dialog');
    if (!modal) return;
    const prompt = AppState.playerState.streamPrompt;
    if (!prompt) {
        if (modal.open) modal.close();
        renderUpdateNotice();
        return;
    }
    renderUpdateNotice();
    const pending = prompt.pending === true;
    modal.setAttribute('aria-busy', String(pending));
    ['stream-take-over', 'stream-keep-listening', 'stream-dialog-close'].forEach(id => {
        document.getElementById(id).disabled = pending;
    });
    document.getElementById('stream-dialog-status').hidden = !pending;
    if (!modal.open) {
        closeStationModeMenu();
        modal.showModal();
        document.getElementById('stream-keep-listening').focus();
    }
}

async function answerStreamPrompt(takeOver) {
    const prompt = AppState.playerState.streamPrompt;
    if (!prompt || prompt.pending) return;
    AppState.playerState.streamPrompt = { ...prompt, pending: true };
    renderStreamPrompt();
    try {
        const result = await window.api.player.resolveStreamConflict(prompt.id, takeOver);
        if (!result?.success && AppState.playerState.streamPrompt?.id === prompt.id) {
            AppState.playerState.streamPrompt = null;
            renderStreamPrompt();
        }
    } catch {
        if (AppState.playerState.streamPrompt?.id === prompt.id) {
            AppState.playerState.streamPrompt = { ...prompt, pending: false };
            renderStreamPrompt();
            showErrorToast('Could not send your listening choice. Please try again.');
        }
    }
}

// ============================================================================
// Player State Updates
// ============================================================================

// Checks if text overflows its parent and applies marquee scrolling animation
function checkMarquee(el) {
    if (!el || !el.parentElement) return;
    // Reset to measure true width
    el.classList.remove('marquee');
    el.style.removeProperty('--marquee-offset');
    el.style.removeProperty('--marquee-duration');

    // Use the parent's actual content area (subtract padding)
    const parent = el.parentElement;
    const style = getComputedStyle(parent);
    const availableWidth = parent.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const textWidth = el.scrollWidth;

    if (textWidth > availableWidth) {
        const overflow = textWidth - availableWidth;
        const duration = Math.max(3, overflow / 15); // ~15px/s scroll speed
        el.style.setProperty('--marquee-offset', `-${overflow + 16}px`);
        el.style.setProperty('--marquee-duration', `${duration}s`);
        el.classList.add('marquee');
    }
}
// The classic player's lines scroll once, wait this long, then scroll again.
const CLASSIC_MARQUEE_REPEAT_MS = 7000;
const classicMarqueeTimers = new WeakMap();

function checkClassicMarquee(inner) {
    clearTimeout(classicMarqueeTimers.get(inner));
    classicMarqueeTimers.delete(inner);
    inner.classList.remove('marquee-repeat');
    checkMarquee(inner); // sets or clears .marquee, plus its distance and speed
    inner.dataset.marqueeActive = inner.classList.contains('marquee') ? '1' : '';
    if (inner.dataset.marqueeLoop) return;
    inner.dataset.marqueeLoop = '1';
    inner.addEventListener('animationend', event => {
        if (event.animationName !== 'marquee-scroll') return;
        // Back at the start: rest, then run again (only if the same text still overflows).
        inner.classList.remove('marquee');
        clearTimeout(classicMarqueeTimers.get(inner));
        classicMarqueeTimers.set(inner, setTimeout(() => {
            classicMarqueeTimers.delete(inner);
            if (inner.dataset.marqueeActive === '1' && inner.isConnected) inner.classList.add('marquee', 'marquee-repeat');
        }, CLASSIC_MARQUEE_REPEAT_MS));
    });
}

function updatePlayerUI(state) {
    const changedStation = (state.stationId !== undefined && state.stationId !== AppState.playerState.stationId) ||
        (state.playbackGeneration !== undefined && state.playbackGeneration !== AppState.playerState.playbackGeneration);
    const changedTrack = state.trackToken !== undefined && state.trackToken !== AppState.playerState.trackToken;
    if (!state.stationLoading && (changedStation || changedTrack || state.reloadAudio) &&
        (state.shuffleMix || AppState.playerState.shuffleMix)) {
        document.querySelector('#mix-editor[open]')?.dispatchEvent(new Event('mix-progress'));
    }
    if (changedStation || changedTrack || state.stationLoading || state.streamBlocked) dismissMixToast();
    if (changedStation) stationModesRequest = null;
    if (changedStation || changedTrack) void window.DesktopLibrary?.refreshMixes();
    // A refill can deliberately restart a repeated token. Releasing a drag
    // from the previous entry must not seek the replacement audio.
    if (changedTrack || state.reloadAudio) activeProgressScrub?.cancel();
    if (changedTrack) {
        if (!artistLookup?.recent) cancelArtistLookup();
        AppState.playerState.artist = null;
        AppState.playerState.coverArt = null;
        AppState.playerState.coverArtSources = [];
        AppState.playerState.catalogId = null;
    }
    AppState.playerState = { ...AppState.playerState, ...state };
    if (AppState.catalogAlbum) syncAlbumTrack();
    window.SongQueue?.sync(state.queue);
    if (changedTrack || state.catalogId !== undefined || state.trackEnded !== undefined) {
        window.DesktopLibrary?.syncPlaying?.();
    }
    if (archive?.active && archive.active.token === state.trackToken && state.feedback !== undefined &&
        archive.active.row.feedback !== (state.feedback || '')) {
        archive.active.row.feedback = state.feedback || '';
        archive.save();
    }
    document.body.classList.toggle('catalog-playing', !!AppState.playerState.onDemand);
    syncReplayControl();
    for (const button of [DOM.nextBtn, document.getElementById('classic-next')]) {
        if (button) button.disabled = !!AppState.playerState.onDemand && !AppState.playerState.catalogCanSkip;
    }
    updateFooterThumbVisibility();
    updateActiveStation();
    if (AppState.currentPage === 'home') window.RadioHome?.sync();
    refreshPlaybackSource();
    renderStreamPrompt();
    if (AppState.currentPage === 'nowplaying') {
        if (changedTrack || state.catalogId !== undefined) refreshPlayingCollection();
        renderStationModes();
        if (AppState.playerState.stationModes?.status === 'idle') requestStationModes();
    }

    // Update now playing info
    if (state.track) {
        DOM.nowPlayingTitle.textContent = state.track;
    }
    const largeTitle = document.getElementById('np-large-title');
    if (largeTitle && state.track) largeTitle.textContent = state.track;
    if (changedTrack || state.artist !== undefined) {
        const largeArtist = document.getElementById('np-large-artist');
        DOM.nowPlayingArtist.textContent = state.artist || '--';
        if (largeArtist) largeArtist.textContent = state.artist || 'Select a station';
        bindPlayingArtist(DOM.nowPlayingArtist);
        bindPlayingArtist(largeArtist);
    }
    const largeAlbum = document.getElementById('np-large-album');
    if (largeAlbum && state.album) largeAlbum.textContent = state.album;
    renderPlayerArtwork();
    preloadUpcomingArtwork(AppState.playerState.upcomingArtwork);

    // Marquee scroll for overflowing text in mini mode
    if (state.track || state.artist) {
        requestAnimationFrame(() => {
            checkMarquee(DOM.nowPlayingTitle);
            checkMarquee(DOM.nowPlayingArtist);
        });
    }

    // Sync mini thumb button visuals with track feedback state
    if (state.track !== undefined || AppState.playerState.trackToken) {
        const miniThumbUp = document.getElementById('mini-thumb-up');
        const miniThumbDown = document.getElementById('mini-thumb-down');
        // Check the merged AppState.playerState.feedback so partial updates don't clear the thumbs!
        if (miniThumbUp) miniThumbUp.classList.toggle('liked', AppState.playerState.feedback === 'thumbUp');
        if (miniThumbDown) miniThumbDown.classList.toggle('disliked', AppState.playerState.feedback === 'thumbDown');

        // Also sync Now Playing page thumb buttons
        const npThumbUp = document.getElementById('np-thumbup');
        const npThumbDown = document.getElementById('np-thumbdown');
        if (npThumbUp) npThumbUp.classList.toggle('liked', AppState.playerState.feedback === 'thumbUp');
        if (npThumbDown) npThumbDown.classList.toggle('disliked', AppState.playerState.feedback === 'thumbDown');

        // Also sync the main player heart
        const heartBtn = document.getElementById('heart-btn');
        if (heartBtn) heartBtn.classList.toggle('liked', AppState.playerState.feedback === 'thumbUp');
    }

    // Update play/pause button
    if (state.isPlaying !== undefined) {
        DOM.playIcon.innerHTML = state.isPlaying
            ? '<path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/>'
            : '<path d="M8 5v14l11-7z"/>';
        DOM.playPauseBtn.setAttribute('aria-label', state.isPlaying ? 'Pause' : 'Play');
    }

    // Update progress (only if we don't have a live audio element overriding it)
    const audioEl = document.querySelector('audio');
    if (state.duration > 0 && !audioEl && !progressScrubbing) {
        const progress = (state.time / state.duration) * 100;
        DOM.progressFill.style.width = `${progress}%`;
        DOM.currentTime.textContent = formatTime(state.time);
        DOM.totalTime.textContent = formatTime(state.duration);
        syncClassicProgress();
    }

    if (state.history !== undefined || state.trackToken !== undefined) {
        const list = document.querySelector('.np-history .history-list');
        if (list) updateHistoryList(list, getPastSongs(AppState.playerState.history));
        if (classicHistoryOpen) renderClassicHistory();
    }

    updateClassicPlayerUI();
}

// ============================================================================
// Progress bar scrubbing (click or drag to seek)
// ============================================================================

// While a bar is being dragged the UI shows the dragged position instead of the
// playing one, and the song is only sought once, when the drag is released.
let progressScrubbing = false;
let activeProgressScrub = null;

function currentTrackDuration() {
    const audioEl = document.querySelector('audio');
    return audioEl && Number.isFinite(audioEl.duration) && audioEl.duration > 0
        ? audioEl.duration : AppState.playerState.duration || 0;
}

function showScrubbedPosition(fraction) {
    DOM.progressFill.style.width = `${fraction * 100}%`;
    DOM.currentTime.textContent = formatTime(fraction * currentTrackDuration());
    syncClassicProgress();
}

// Put the bars back on the real playback position (a drag was cancelled).
function restoreProgressPosition() {
    const audioEl = document.querySelector('audio');
    const duration = currentTrackDuration();
    const time = audioEl && Number.isFinite(audioEl.currentTime) ? audioEl.currentTime : AppState.playerState.time || 0;
    DOM.progressFill.style.width = duration > 0 ? `${Math.min(100, time / duration * 100)}%` : '0%';
    DOM.currentTime.textContent = formatTime(time);
    syncClassicProgress();
}

function seekToFraction(fraction) {
    if (AppState.playerState.onDemand && !AppState.playerState.catalogCanSeek) return;
    const audioEl = document.querySelector('audio');
    if (audioEl && audioEl.duration) {
        audioEl.currentTime = fraction * audioEl.duration;
        // Update UI immediately
        syncReplayControl(audioEl.currentTime);
        showScrubbedPosition(fraction);
        DOM.currentTime.textContent = formatTime(audioEl.currentTime);
        syncClassicProgress();
    } else {
        // Fallback if no audio element
        window.api.player.seek(fraction * AppState.playerState.duration);
    }
}

function createProgressScrubber(bar) {
    if (!bar) return;
    let pointerId = null; // null while idle
    let fraction = 0;

    const fractionAt = event => {
        const rect = bar.getBoundingClientRect();
        return rect.width > 0 ? Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)) : 0;
    };
    const stop = () => {
        try { bar.releasePointerCapture(pointerId); } catch { /* Already released. */ }
        pointerId = null;
        progressScrubbing = false;
        activeProgressScrub = null;
        bar.classList.remove('scrubbing');
    };
    const cancel = () => {
        if (pointerId === null) return;
        stop();
        restoreProgressPosition();
    };

    bar.addEventListener('pointerdown', event => {
        if (event.button !== 0 || event.isPrimary === false || pointerId !== null ||
            (AppState.playerState.onDemand && !AppState.playerState.catalogCanSeek)) return;
        pointerId = event.pointerId;
        progressScrubbing = true;
        activeProgressScrub = { cancel };
        bar.classList.add('scrubbing');
        // Keeps the drag going when the pointer leaves the bar or the window.
        try { bar.setPointerCapture(pointerId); } catch { /* Not supported everywhere. */ }
        event.preventDefault(); // No text selection while dragging.
        fraction = fractionAt(event);
        showScrubbedPosition(fraction);
    });
    bar.addEventListener('pointermove', event => {
        if (pointerId === null || event.pointerId !== pointerId) return;
        fraction = fractionAt(event);
        showScrubbedPosition(fraction);
    });
    bar.addEventListener('pointerup', event => {
        if (pointerId === null || event.pointerId !== pointerId) return;
        fraction = fractionAt(event);
        stop();
        seekToFraction(fraction); // A plain click is just a drag that never moved.
    });
    bar.addEventListener('pointercancel', event => { if (event.pointerId === pointerId) cancel(); });
    bar.addEventListener('lostpointercapture', event => { if (event.pointerId === pointerId) cancel(); });
}

// ============================================================================
// Classic mini player ("Use legacy miniplayer")
// ============================================================================

let useLegacyMiniplayer = false;
let legacyMiniplayerPending = false;
let classicHistoryOpen = false;

function isClassicMini() {
    return document.body.classList.contains('classic-mini');
}

// Mirror the shared player state into the classic view. The footer elements stay
// the source of truth for playback; this view only displays state and forwards clicks.
function updateClassicPlayerUI() {
    if (!isClassicMini()) return;
    const state = AppState.playerState;
    const lines = [];
    const setText = (id, text) => {
        const element = document.getElementById(id);
        if (!element) return;
        // The text sits in an inner span so a long line can scroll inside its fixed-width box.
        const inner = element.querySelector('.classic-line-text') || element;
        inner.textContent = text;
        element.title = text;
        // Measure only when the text changed, so an unrelated update (a thumb, play/pause)
        // does not restart a scrolling line from the beginning.
        if (inner.dataset.marqueeText !== text) {
            inner.dataset.marqueeText = text;
            lines.push(inner);
        }
    };
    setText('classic-artist', state.artist || '');
    setText('classic-track', state.track || 'Not Playing');
    // The line keeps its height when there is no album so nothing below it moves.
    setText('classic-album', state.album || '');
    // Scroll any line that runs off the right side (measured once the new text is laid out).
    if (lines.length) requestAnimationFrame(() => lines.forEach(checkClassicMarquee));
    const icon = document.getElementById('classic-play-icon');
    if (icon) {
        icon.innerHTML = state.isPlaying
            ? '<path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/>'
            : '<path d="M8 5v14l11-7z"/>';
    }
    document.getElementById('classic-play')?.setAttribute('aria-label', state.isPlaying ? 'Pause' : 'Play');
    document.getElementById('classic-thumb-up')?.classList.toggle('liked', state.feedback === 'thumbUp');
    document.getElementById('classic-thumb-down')?.classList.toggle('disliked', state.feedback === 'thumbDown');
    syncClassicProgress();
}

// The footer bar stays the source of truth for progress; the classic bar copies it
// wherever the footer is updated, so both always show the same position and times.
function syncClassicProgress() {
    if (!isClassicMini()) return;
    const width = DOM.progressFill.style.width || '0%';
    const fill = document.getElementById('classic-progress-fill');
    if (fill) fill.style.width = width;
    const setText = (id, source) => {
        const element = document.getElementById(id);
        if (element) element.textContent = source.textContent;
    };
    setText('classic-current-time', DOM.currentTime);
    setText('classic-total-time', DOM.totalTime);
    document.getElementById('classic-progress-bar')?.setAttribute('aria-valuenow', String(Math.round(parseFloat(width) || 0)));
}

// The same Recently Played list as the full player: artwork, titles and thumbs.
function renderClassicHistory() {
    const panel = document.getElementById('classic-history');
    if (!panel || !classicHistoryOpen) return;
    if (!panel.firstElementChild) {
        panel.innerHTML = `
            <h3 class="tune-title">RECENTLY PLAYED</h3>
            <div class="history-list"></div>
        `;
    }
    updateHistoryList(panel.querySelector('.history-list'), getPastSongs(AppState.playerState.history));
}

function setClassicHistory(open) {
    if (!open && !classicHistoryOpen) return;
    classicHistoryOpen = open && isClassicMini();
    const panel = document.getElementById('classic-history');
    const button = document.getElementById('classic-history-btn');
    document.body.classList.toggle('classic-history-open', classicHistoryOpen);
    if (button) {
        button.setAttribute('aria-expanded', String(classicHistoryOpen));
        button.setAttribute('aria-label', classicHistoryOpen ? 'Hide song history' : 'Show song history');
    }
    if (!panel) return;
    panel.hidden = !classicHistoryOpen;
    if (classicHistoryOpen) renderClassicHistory();
    else {
        panel.querySelectorAll('.history-art').forEach(cancelPlayerArtwork);
        panel.innerHTML = '';
    }
}

async function loadMiniplayerSettings() {
    try {
        useLegacyMiniplayer = (await window.api.settings?.getLegacyMiniplayer()) === true;
    } catch (error) {
        console.warn('[UI] Could not load the miniplayer setting:', error);
    }
}

// ============================================================================
// Volume
// ============================================================================

const VOLUME_THUMB_PX = 11; // matches .volume-slider::-webkit-slider-thumb
const CLASSIC_VOLUME_THUMB_PX = 14; // matches .classic-volume-slider::-webkit-slider-thumb
const VOLUME_POPOVER_LINGER_MS = 700;
const VOLUME_POPOVER_RELEASE_MS = 250;
let currentVolume = 100;
let normalizeVolumeEnabled = false;
let normalizeVolumePending = false;

function renderNormalizeVolumeToggle() {
    const toggle = document.getElementById('normalize-volume-toggle');
    if (!toggle) return;
    toggle.checked = normalizeVolumeEnabled;
    toggle.disabled = normalizeVolumePending;
    const status = document.getElementById('normalize-volume-status');
    if (status) status.textContent = normalizeVolumeEnabled ? window.visualizer?.normalizationError || '' : '';
}

async function loadNormalizeVolumeSettings() {
    try {
        normalizeVolumeEnabled = (await window.api.settings?.getNormalizeVolume?.()) === true;
        window.visualizer?.setNormalizationEnabled?.(normalizeVolumeEnabled);
    } catch (error) {
        console.warn('[UI] Could not load volume normalization preference:', error);
    }
}
window.addEventListener('panedora-normalization-status', renderNormalizeVolumeToggle);

function clampVolumePercent(value) {
    const percent = Math.round(Number(value));
    return Number.isFinite(percent) ? Math.min(100, Math.max(0, percent)) : 100;
}

// Once the visualizer's gain node exists it owns the volume (so the bars keep
// their full height) and the element stays at 1.0. Before that, the element does.
function applyVolume(percent, audioEl = document.querySelector('audio')) {
    currentVolume = clampVolumePercent(percent);
    const volume = currentVolume / 100;
    DOM.volumeSlider.value = String(currentVolume);
    DOM.volumeSlider.style.setProperty('--volume-fill', currentVolume + '%');
    const classicSlider = document.getElementById('classic-volume-slider');
    if (classicSlider) {
        classicSlider.value = String(currentVolume);
        classicSlider.style.setProperty('--volume-fill', currentVolume + '%');
    }
    if (window.visualizer && window.visualizer.audioContext) {
        window.visualizer.setVolume(volume);
        if (audioEl) audioEl.volume = 1.0;
    } else if (audioEl) {
        audioEl.volume = volume;
    }
}

function saveVolume() {
    try {
        Promise.resolve(window.api.settings?.saveVolume(currentVolume)).catch(() => {});
    } catch { /* A missed save only means the last level is not remembered. */ }
}

// Restore the remembered level before any audio exists. The audio element and
// visualizer pick it up when they are created.
async function loadVolumeSettings() {
    try {
        const saved = await window.api.settings?.getVolume();
        if (Number.isFinite(saved?.volume)) {
            applyVolume(saved.volume);
        }
    } catch (error) {
        console.warn('[UI] Could not load the saved volume:', error);
    }
}

// A slider and its percentage bubble. The bubble follows the thumb and shows only
// while the slider is being adjusted. Used by the footer and the classic player.
function createVolumeControl(slider, popover, thumbPx = VOLUME_THUMB_PX) {
    if (!slider) return;
    let scrubbing = false;
    let timer = null;

    function show() {
        if (!popover) return;
        clearTimeout(timer);
        timer = null;
        const travel = Math.max(0, slider.offsetWidth - thumbPx);
        popover.textContent = `${currentVolume}%`;
        popover.style.left = `${slider.offsetLeft + thumbPx / 2 + (currentVolume / 100) * travel}px`;
        popover.classList.add('visible');
    }

    function hide(delay = 0) {
        clearTimeout(timer);
        timer = null;
        if (!popover) return;
        if (delay > 0) timer = setTimeout(() => {
            timer = null;
            popover.classList.remove('visible');
        }, delay);
        else popover.classList.remove('visible');
    }

    slider.addEventListener('input', (e) => {
        const percent = parseInt(e.target.value);
        window.api.player.setVolume(percent);
        applyVolume(percent);
        show();
        // Keyboard changes have no release event, so let the popover fade on its own.
        if (!scrubbing) hide(VOLUME_POPOVER_LINGER_MS);
    });
    // 'change' fires once when the drag is released (or after a keyboard step).
    slider.addEventListener('change', saveVolume);
    slider.addEventListener('pointerdown', () => {
        scrubbing = true;
        show();
    });
    slider.addEventListener('blur', () => hide());
    for (const event of ['pointerup', 'pointercancel']) {
        document.addEventListener(event, () => {
            if (!scrubbing) return;
            scrubbing = false;
            hide(VOLUME_POPOVER_RELEASE_MS);
        }, true);
    }
}

let feedbackPending = false;
async function handleThumb(isPositive) {
    const { onDemand, trackToken, feedback } = AppState.playerState;
    if (onDemand || feedbackPending || !trackToken || !rateLimitOk('thumb')) return;
    feedbackPending = true;
    try {
        // The player can advance before this click arrives. A late dislike
        // should update the displayed song in History, never skip its successor.
        const wanted = isPositive ? 'thumbUp' : 'thumbDown';
        const result = feedback === wanted
            ? await window.api.player.undoFeedback(trackToken)
            : await (isPositive ? window.api.player.thumbUp(trackToken) : window.api.player.thumbDown(trackToken));
        if (!result?.success) showErrorToast(result?.error || 'Could not update your thumb. Please try again.');
    } catch {
        showErrorToast('Could not update your thumb. Please try again.');
    } finally {
        feedbackPending = false;
        // Main sends the confirmed rating. Failed writes leave it unchanged.
        updatePlayerUI({});
    }
}

// Thumb a song in Recently Played. Behaves like the mini player: tapping the
// active thumb removes it, tapping the other one switches it.
async function handleHistoryThumb(trackToken, isPositive) {
    if (feedbackPending || !trackToken || !rateLimitOk('thumb')) return;
    feedbackPending = true;
    try {
        const item = (AppState.playerState.history || []).find(h => h.trackToken === trackToken);
        const result = item?.feedback === (isPositive ? 'liked' : 'disliked')
            ? await window.api.player.undoFeedback(trackToken)
            : await (isPositive ? window.api.player.thumbUp(trackToken) : window.api.player.thumbDown(trackToken));
        if (!result?.success) showErrorToast(result?.error || 'Could not update your thumb. Please try again.');
    } catch {
        showErrorToast('Could not update your thumb. Please try again.');
    } finally {
        feedbackPending = false;
        // Main sends the confirmed history. Failed writes leave it unchanged.
        updatePlayerUI({});
    }
}

// ============================================================================
// Player Controls
// ============================================================================

function playStation(station) {
    // Reflect the selection immediately without rebuilding Home or resetting scroll.
    const id = station.id || station.stationId;
    const match = AppState.stations.find(s => (s.id || s.stationId) === id);
    if (match && !isShuffleCollectionStation(match)) {
        match.lastUpdated = new Date().toISOString();
        if (match.homeIndex > 0) {
            for (const other of AppState.stations) {
                if (other.homeIndex < match.homeIndex) other.homeIndex++;
            }
            match.homeIndex = 0;
        }
        renderStationsList();
        if (AppState.currentPage === 'home') updateHomeGrids();
    }

    returnAfterSelection(window.api.content.playItem(station));
}

function clearSearch() {
    AppState.catalogArtist = null;
    AppState.searchResults = null;
    AppState.searchQuery = DOM.searchInput.value = '';
}

// Search with debounce
const debouncedSearch = debounce(async (query) => {
    if (!AppState.isLoggedIn || query !== AppState.searchQuery || query.length < 2) return;
    try {
        await window.api.content.search(query);
    } catch {
        if (query !== AppState.searchQuery) return;
        AppState.searchResults = { failed: true };
        if (AppState.currentPage === 'search') renderSearchPage();
    }
}, 300);

// ============================================================================
// Event Listeners
// ============================================================================

function updateMiniPlayerLayout() {
    if (!document.body.classList.contains('mini-mode')) return;
    const footer = document.querySelector('.player-footer');
    const playback = footer?.querySelector('.control-buttons');
    const volume = footer?.querySelector('.volume-controls');
    if (!playback || !volume) return;
    const style = getComputedStyle(footer);
    const paddingLeft = parseFloat(style.paddingLeft) || 0;
    const paddingRight = parseFloat(style.paddingRight) || 0;
    const contentLeft = paddingLeft + (parseFloat(style.borderLeftWidth) || 0);
    const width = footer.getBoundingClientRect().width;
    const gap = parseFloat(style.columnGap) || 0;
    const contentWidth = footer.clientWidth - paddingLeft - paddingRight;
    const playbackWidth = playback.getBoundingClientRect().width;
    const volumeWidth = volume.getBoundingClientRect().width;
    if (!playbackWidth || !volumeWidth || contentWidth <= playbackWidth + volumeWidth + 2 * gap) return;

    // Keep the original compact positions until the window center reaches
    // playback. A fixed-width playback cell avoids squeezing its pill toward
    // the thumbs while the song information is growing.
    const compactColumn = (contentWidth - (width - 540) - 6 - volumeWidth) / 2;
    const compactSpacing = 3 + (compactColumn - playbackWidth) / 2;
    const compactPlaybackLeft = contentLeft + compactColumn + compactSpacing;
    const playbackLeft = Math.max(compactPlaybackLeft, (width - playbackWidth) / 2);
    const left = playbackLeft - contentLeft - gap;
    const columns = `${left.toFixed(3)}px ${playbackWidth.toFixed(3)}px minmax(0, 1fr)`;
    if (footer.style.getPropertyValue('--mini-player-columns') !== columns) {
        footer.style.setProperty('--mini-player-columns', columns);
    }

    // Settle at a comfortable gap by 680px. Further width expands the text
    // only up to its 180px cap, leaving spare space before centered playback.
    const progress = Math.max(0, Math.min(1, (width - 540) / 140));
    const thumbsGap = compactSpacing + (32 - compactSpacing) * progress;
    const songWidth = `${Math.max(0, playbackLeft - contentLeft - thumbsGap).toFixed(3)}px`;
    if (footer.style.getPropertyValue('--mini-song-width') !== songWidth) {
        footer.style.setProperty('--mini-song-width', songWidth);
    }
}

async function requestSignOut(event) {
    const button = event.currentTarget;
    button.disabled = true;
    try {
        await window.api.auth.logout();
    } catch {
        showErrorToast('Could not confirm sign-out. Please try again.');
    } finally {
        button.disabled = false;
    }
}

function initEventListeners() {
    document.getElementById('retry-profile-save')?.addEventListener('click', async event => {
        const button = event.currentTarget;
        button.disabled = true;
        try {
            if (await window.api.auth.retrySave()) document.getElementById('profile-warning').hidden = true;
            else showErrorToast('Could not save this profile. Check disk space and write access, then try again.');
        } catch {
            showErrorToast('Could not confirm the save. Please try again.');
        } finally {
            button.disabled = false;
        }
    });
    document.getElementById('update-download')?.addEventListener('click', () => answerUpdateNotice('download'));
    document.getElementById('update-later')?.addEventListener('click', () => answerUpdateNotice('later'));
    document.getElementById('station-remove-confirm')?.addEventListener('click', () => removeSelectedStation());
    document.getElementById('station-remove-cancel')?.addEventListener('click', () => closeStationRemoval());
    document.getElementById('station-remove-close')?.addEventListener('click', () => closeStationRemoval());
    document.getElementById('station-remove-dialog')?.addEventListener('cancel', event => {
        event.preventDefault();
        closeStationRemoval();
    });
    document.getElementById('stream-take-over')?.addEventListener('click', () => answerStreamPrompt(true));
    document.getElementById('stream-keep-listening')?.addEventListener('click', () => answerStreamPrompt(false));
    document.getElementById('stream-dialog-close')?.addEventListener('click', () => answerStreamPrompt(false));
    document.getElementById('stream-conflict-dialog')?.addEventListener('cancel', event => {
        event.preventDefault();
        answerStreamPrompt(false);
    });
    document.addEventListener('pointerdown', event => {
        if (!event.target.closest('.station-mode-picker')) closeStationModeMenu();
    });
    window.addEventListener('resize', positionStationModeMenu);
    window.addEventListener('resize', positionSettingsMenus);
    const mainScroll = document.getElementById('main-scroll');
    mainScroll.addEventListener('scroll', positionStationModeMenu);
    mainScroll.addEventListener('scroll', positionSettingsMenus);
    // Navigation
    DOM.navItems.forEach(item => {
        item.addEventListener('click', (e) => {
            e.preventDefault();
            // Only an explicit second click starts a new search. Back and
            // navigation from another page keep the last query and results.
            const resetSearch = item.dataset.page === 'search' && AppState.currentPage === 'search';
            if (resetSearch) clearSearch();
            renderPage(item.dataset.page);
            if (resetSearch) DOM.searchInput.focus({ preventScroll: true });
        });
    });

    // Logout
    document.getElementById('logout-btn')?.addEventListener('click', requestSignOut);

    // Search input
    DOM.searchInput.addEventListener('input', (e) => {
        cancelArtistLookup();
        AppState.catalogArtist = null;
        AppState.catalogAlbum = null;
        updateHeaderVisibility();
        AppState.searchQuery = e.target.value.trim();
        AppState.searchResults = null;
        if (AppState.currentPage === 'search') renderSearchPage();
        debouncedSearch(AppState.searchQuery);
    });

    // Player controls
    DOM.playPauseBtn.addEventListener('click', () => {
        const audioEl = document.querySelector('audio');
        if (AppState.playerState.streamBlocked || !AppState.playerState.audioURL) {
            window.api.player.play();
        } else if (AppState.playerState.isPlaying && (audioEl?.error || audioEl?.ended || AppState.playerState.stationLoading)) {
            pausePlayerPlayback();
        } else if (audioEl) {
            if (audioEl.paused) {
                // Wait for Pandora's resume approval before playing buffered audio.
                window.api.player.play();
            } else {
                audioEl.pause();
            }
        } else {
            // No audio element yet — just tell main to toggle
            window.api.player.toggle();
        }
    });
    // DOM.prevBtn event listener moved down
    DOM.nextBtn.addEventListener('click', () => { if (rateLimitOk('skip')) nextPlayerTrack(); });
    DOM.heartBtn.addEventListener('click', () => handleThumb(true));

    // Handle window resizes (like toggling mini player mode) to recalculate scrolling text limits
    window.addEventListener('resize', debounce(() => {
        if (AppState.playerState.track || AppState.playerState.artist) {
            checkMarquee(DOM.nowPlayingTitle);
            checkMarquee(DOM.nowPlayingArtist);
        }
    }, 100));
    window.addEventListener('resize', updateMiniPlayerLayout);
    if (typeof ResizeObserver !== 'undefined') {
        const observer = new ResizeObserver(updateMiniPlayerLayout);
        for (const selector of ['.player-footer', '.control-buttons', '.volume-controls']) {
            const element = document.querySelector(selector);
            if (element) observer.observe(element);
        }
    }

    // Click on now playing section to open Now Playing page
    if (DOM.nowPlayingArt) {
        DOM.nowPlayingArt.onclick = () => renderPage('nowplaying');
        DOM.nowPlayingArt.style.cursor = 'pointer';
    }
    if (DOM.nowPlayingTitle) {
        DOM.nowPlayingTitle.addEventListener('click', () => renderPage('nowplaying'));
        DOM.nowPlayingTitle.style.cursor = 'pointer';
    }
    bindPlayingArtist(DOM.nowPlayingArtist);

    syncReplayControl();
    DOM.prevBtn.addEventListener('click', replayOrPrevious);

    // Volume
    createVolumeControl(DOM.volumeSlider, DOM.volumePopover);
    createVolumeControl(document.getElementById('classic-volume-slider'), document.getElementById('classic-volume-popover'), CLASSIC_VOLUME_THUMB_PX);

    // Classic mini player: every control reuses the behavior of its footer counterpart.
    const onClassic = (id, handler) => document.getElementById(id)?.addEventListener('click', handler);
    onClassic('classic-prev', () => document.getElementById('prev-btn')?.click());
    onClassic('classic-play', () => DOM.playPauseBtn.click());
    onClassic('classic-next', () => document.getElementById('next-btn')?.click());
    onClassic('classic-thumb-up', () => handleThumb(true));
    onClassic('classic-thumb-down', () => handleThumb(false));
    onClassic('classic-expand', () => window.api.window.toggleMini());
    onClassic('classic-history-btn', () => setClassicHistory(!classicHistoryOpen));

    const lyricsBtn = document.getElementById('lyrics-btn');
    if (lyricsBtn) {
        lyricsBtn.addEventListener('click', toggleLyrics);
    }

    const miniPlayerBtn = document.getElementById('mini-player-btn');
    if (miniPlayerBtn) {
        miniPlayerBtn.addEventListener('click', () => {
            window.api.window.toggleMini();
        });
    }

    // Expand/collapse volume slider on hover in mini mode
    const volumeControls = document.querySelector('.volume-controls');
    if (volumeControls) {
        let volumeCollapseTimer = null;

        volumeControls.addEventListener('mouseenter', () => {
            if (document.body.classList.contains('mini-mode')) {
                if (volumeCollapseTimer) {
                    clearTimeout(volumeCollapseTimer);
                    volumeCollapseTimer = null;
                }
                DOM.volumeSlider.classList.remove('collapsed');
            }
        });

        volumeControls.addEventListener('mouseleave', () => {
            if (document.body.classList.contains('mini-mode')) {
                volumeCollapseTimer = setTimeout(() => {
                    DOM.volumeSlider.classList.add('collapsed');
                    volumeCollapseTimer = null;
                }, 500);
            }
        });
    }

    // Custom title bar controls
    const titleMinBtn = document.getElementById('titlebar-minimize');
    const titleMaxBtn = document.getElementById('titlebar-maximize');
    const titleCloseBtn = document.getElementById('titlebar-close');
    if (titleMinBtn) titleMinBtn.addEventListener('click', () => window.api.window.minimize());
    if (titleMaxBtn) titleMaxBtn.addEventListener('click', () => window.api.window.maximize());
    if (titleCloseBtn) titleCloseBtn.addEventListener('click', () => window.api.window.close());

    document.getElementById('mini-thumb-up')?.addEventListener('click', () => handleThumb(true));
    document.getElementById('mini-thumb-down')?.addEventListener('click', () => handleThumb(false));

    // Progress bar seeking: click or drag, on the footer bar and the classic player's bar
    createProgressScrubber(DOM.progressBar);
    createProgressScrubber(document.getElementById('classic-progress-bar'));
}

// ============================================================================
// API Event Handlers
// ============================================================================

function initAPIListeners() {
    window.api.library?.onUpdate(window.DesktopLibrary.receive);
    initWhatsNew();
    const shortcuts = window.api.shortcuts;
    if (shortcuts) {
        const applySettings = settings => {
            if (!settings) return;
            shortcutSettings = settings;
            updateKeyboardShortcutsSettings();
        };
        for (const type of ['keydown', 'keyup']) document.addEventListener(type, event => {
            const action = shortcutSettings?.recording;
            if (!action) return;
            if (!(event.key === 'Tab' && !event.ctrlKey && !event.altKey && !event.metaKey)) {
                event.preventDefault();
                event.stopImmediatePropagation();
            }
            void shortcuts.capture(action, {
                type: type === 'keydown' ? 'keyDown' : 'keyUp', key: event.key, code: event.code,
                control: event.ctrlKey, alt: event.altKey, shift: event.shiftKey, meta: event.metaKey,
                isAutoRepeat: event.repeat, isComposing: event.isComposing
            }).catch(() => showErrorToast('Could not record this shortcut. Please try again.'));
        }, true);
        shortcuts.onSettings(applySettings);
        shortcuts.onAction(action => {
            if (!AppState.isLoggedIn || document.querySelector('dialog[open]')) return;
            if (Object.hasOwn(SHORTCUT_CONTROLS, action)) SHORTCUT_CONTROLS[action].run();
        });
        void shortcuts.get().then(settings => {
            if (!shortcutSettings) applySettings(settings);
        }).catch(() => showErrorToast('Could not load keyboard shortcuts.'));
    }

    let discordStatusRevision = 0;
    window.api.discord?.onStatus(status => {
        discordStatusRevision++;
        discordStatus = status;
        renderDiscordSettings();
    });
    const statusRevision = discordStatusRevision;
    window.api.discord?.getStatus().then(status => {
        if (discordStatusRevision !== statusRevision) return;
        discordStatus = status;
        renderDiscordSettings();
    }).catch(() => {});
    window.api.onUpdateNotice?.(notice => {
        updateNoticeEventRevision++;
        receiveUpdateNotice(notice);
    });
    // Only the attached element can play or send events. A speculative element stays paused.
    let currentAudio = null;
    let currentAudioToken = null;
    let currentAudioGeneration = null;
    let usedPreloadedAudio = false;
    let lastHeard = null;
    let preparation = null;
    let replacementAudio = null;
    // A decoder can play a few frames and then fail. Wait for a second of
    // playback before clearing the error count or starting an early preload.
    const startupSeconds = 1;
    const releasePreparedAudio = slot => {
        if (!slot || (slot !== preparedMixAudio && slot !== replacementAudio)) return;
        if (slot === preparedMixAudio) preparedMixAudio = replacementAudio;
        replacementAudio = null;
        clearTimeout(slot.timer);
        slot.audio.removeAttribute('src');
        slot.audio.load();
    };
    const discardPreparedAudio = () => {
        releasePreparedAudio(replacementAudio);
        releasePreparedAudio(preparedMixAudio);
    };
    const warmNextStation = async remaining => {
        const state = AppState.playerState;
        if (!state.shuffleMix?.canPreload || !window.api.player.prepareMix || state.queue?.length ||
            state.stationLoading || !state.isPlaying || state.streamBlocked || state.onDemand ||
            !Number.isFinite(remaining) || remaining <= 0 || currentAudio.paused || currentAudio.ended ||
            (remaining > 20 && (currentAudio.currentTime < startupSeconds || currentAudio.readyState < 3)) ||
            currentAudio.error || currentAudio.seeking || currentAudio.readyState < 2 ||
            currentAudioToken !== state.trackToken || currentAudioGeneration !== state.playbackGeneration) return;
        // Keep a healthy early preload for both Next and natural ends. A detached
        // player can lose data or stall minutes after the original request.
        let refreshId;
        let recovery = false;
        const firstAttempt = !preparation || preparation.playbackGeneration !== currentAudioGeneration ||
            preparation.trackToken !== currentAudioToken ||
            (preparation.rewound && preparation.requestFinished && !preparedMixAudio);
        if (!firstAttempt) {
            if (remaining > 20 || !preparation.requestFinished) return;
            // The first attempt may itself be late, for example when Up
            // next clears. Give it the same single retry as an early miss.
            // A ready buffer that is later lost may also recover once.
            if (preparation.remaining <= 20 && !preparation.rewound) {
                if (preparation.recovery ||
                    (!preparation.firstAttempt && !preparation.buffered && !preparation.refreshId)) return;
                recovery = true;
            }
            const slot = preparedMixAudio;
            if (slot) {
                // The pause report and mode check still have to finish after
                // 'ended'. Keep the original playable until a refresh is ready.
                const now = Date.now();
                const usable = item => item.expires > now && !item.audio.error && item.ready && item.audio.readyState >= 2;
                const bufferGrace = 3000;
                const loading = item => item.expires > now && !item.audio.error && now - item.created < bufferGrace;
                if (usable(slot)) {
                    // Leave time for both the pause report and the mode check.
                    // After a failed refresh give the final download a head
                    // start before expiry or the last progress tick, whichever
                    // comes first. Keep the original available for Next.
                    const untilExpiry = slot.expires - now;
                    if (untilExpiry > remaining * 1000 + 35000) return;
                    const retryRefresh = preparation.rewound || Math.min(remaining * 1000, untilExpiry) <= bufferGrace;
                    if (slot.id === preparation.refreshId && !retryRefresh) return;
                    if (replacementAudio) {
                        // A ready replacement may already be selected by main.
                        if (!retryRefresh || replacementAudio.ready || loading(replacementAudio)) return;
                        window.api.player.mixBuffer(replacementAudio.id, false);
                        releasePreparedAudio(replacementAudio);
                    }
                    refreshId = slot.id;
                } else {
                    if (loading(slot)) return;
                    // Both timers can be late after sleep. If the original
                    // is lost, keep a viable replacement but retire a stalled
                    // one before using the final recovery attempt.
                    if (replacementAudio) {
                        if (usable(replacementAudio) || loading(replacementAudio)) return;
                        window.api.player.mixBuffer(replacementAudio.id, false);
                    }
                    window.api.player.mixBuffer(slot.id, false);
                    discardPreparedAudio();
                }
            } else if (!preparation.retry && !preparation.refreshId) return;
        }
        const expected = { trackToken: currentAudioToken, playbackGeneration: currentAudioGeneration, remaining };
        if (firstAttempt && remaining <= 20) expected.firstAttempt = true;
        if (refreshId) expected.refreshId = refreshId;
        const attempt = preparation = { ...expected, recovery };
        console.log('[Smart Shuffle] Preloading next station...');
        const candidate = await window.api.player.prepareMix(expected).catch(() => ({ retry: true }));
        attempt.requestFinished = true;
        if (candidate?.retry) {
            attempt.retry = true;
            return;
        }
        const latest = AppState.playerState;
        if (!candidate || preparation !== attempt ||
            expected.trackToken !== latest.trackToken || expected.playbackGeneration !== latest.playbackGeneration ||
            !latest.isPlaying || latest.stationLoading || latest.streamBlocked || latest.queue?.length ||
            currentAudio.paused || currentAudio.ended || currentAudio.error || !AppState.isLoggedIn) return;
        if (candidate.expires <= Date.now()) {
            attempt.retry = true;
            window.api.player.mixBuffer(candidate.id, false);
            return;
        }
        if (!refreshId) discardPreparedAudio();
        const audio = document.createElement('audio');
        audio.crossOrigin = 'anonymous';
        audio.preload = 'auto';
        // Keep the element detached and never call play() while warming it.
        const slot = { ...candidate, audio, created: Date.now() };
        if (preparedMixAudio) replacementAudio = slot;
        else preparedMixAudio = slot;
        const failed = () => {
            if (preparedMixAudio !== slot && replacementAudio !== slot) return;
            attempt.retry = true;
            window.api.player.mixBuffer(slot.id, false);
            releasePreparedAudio(slot);
        };
        slot.timer = setTimeout(failed, slot.expires - Date.now());
        audio.addEventListener('loadeddata', async () => {
            if ((preparedMixAudio !== slot && replacementAudio !== slot) || audio.error) return;
            if (slot.expires <= Date.now() || (replacementAudio === slot && currentAudio.ended)) return failed();
            console.log('[Smart Shuffle] Next song buffered successfully');
            slot.ready = attempt.buffered = true;
            // Next can reach main before this notification. Keep both elements
            // until main confirms the replacement or identifies the winner.
            const original = replacementAudio === slot ? preparedMixAudio : null;
            const accepted = await window.api.player.mixBuffer(slot.id, true);
            if (replacementAudio !== slot) {
                // The replacement can fail while its reply is in flight.
                // If main retired the original, allow the usual final retry
                // even when this reply arrives after the last timeupdate.
                if (accepted === true && attempt.retry && preparation === attempt && original &&
                    preparedMixAudio === original && original.handoffGeneration == null) {
                    releasePreparedAudio(original);
                    void warmNextStation(currentTrackDuration() - currentAudio.currentTime);
                }
                return;
            }
            if (accepted === false) return releasePreparedAudio(slot);
            releasePreparedAudio(preparedMixAudio);
            preloadUpcomingArtwork([]);
        }, { once: true });
        audio.addEventListener('error', failed, { once: true });
        audio.src = candidate.audioURL;
        preloadUpcomingArtwork([]);
    };
    function takePreparedAudio(state) {
        if (replacementAudio && state.preparingId === replacementAudio.id) releasePreparedAudio(preparedMixAudio);
        const slot = preparedMixAudio;
        if (!slot) return null;
        // Feedback or collection updates can arrive while the main process
        // checks the new station. Keep the buffer only for this handoff.
        if (state.preparingId === slot.id) {
            releasePreparedAudio(replacementAudio);
            slot.handoffGeneration = state.playbackGeneration;
        }
        // Once main selects the buffer, new queue edits are for the song
        // after it. Queue-only updates omit loading and generation.
        const loading = state.stationLoading ?? AppState.playerState.stationLoading;
        const generation = state.playbackGeneration ?? AppState.playerState.playbackGeneration;
        if (loading && slot.handoffGeneration != null && slot.handoffGeneration === generation &&
            !state.streamBlocked && state.preparedId == null) return null;
        if (state.preparedId === slot.id && slot.stationId === state.stationId &&
            state.trackToken === slot.trackToken && state.audioURL === slot.audioURL &&
            state.isPlaying && !state.streamBlocked && slot.expires > Date.now() &&
            !slot.audio.error && slot.audio.readyState >= 2 && slot.audio.paused &&
            (!window.visualizer?.audioContext || window.visualizer.adoptAudio?.(slot.audio))) {
            clearTimeout(slot.timer);
            preparedMixAudio = null;
            return slot.audio;
        }
        if (state.queue?.length || state.streamBlocked || state.isPlaying === false ||
            (state.playbackGeneration !== undefined && state.playbackGeneration !== currentAudioGeneration) ||
            (state.trackToken !== undefined && state.trackToken !== currentAudioToken)) discardPreparedAudio();
        return null;
    }
    let discordAudioPlaying = false;
    let discordHasPlayed = false;
    let lastDiscordPosition = 0;
    let lastDiscordReport = 0;
    let catalogStarted = false;
    let lastCatalogReport = 0;
    const reportCatalogPlayback = () => {
        if (!AppState.playerState.onDemand || !AppState.playerState.isPlaying || AppState.playerState.stationLoading ||
            currentAudioToken !== AppState.playerState.trackToken || currentAudioGeneration !== AppState.playerState.playbackGeneration ||
            currentAudio.paused || currentAudio.ended || currentAudio.error || currentAudio.seeking || currentAudio.readyState < 2) return;
        if (catalogStarted && Date.now() - lastCatalogReport < 30000) return;
        window.api.player.catalogEvent({ ...catalogPosition(), kind: catalogStarted ? 'progress' : 'started' });
        catalogStarted = true;
        lastCatalogReport = Date.now();
    };
    const reportDiscordPlayback = () => {
        if (!currentAudio || currentAudioToken !== AppState.playerState.trackToken ||
            currentAudioGeneration !== AppState.playerState.playbackGeneration) return;
        lastDiscordReport = Date.now();
        const hasSource = !!currentAudio.getAttribute('src') && !currentAudio.ended && !currentAudio.error &&
            !AppState.playerState.streamBlocked;
        const report = {
            trackToken: currentAudioToken,
            playbackGeneration: currentAudioGeneration,
            playing: discordAudioPlaying && !currentAudio.paused && hasSource,
            paused: discordHasPlayed && currentAudio.paused && hasSource,
            position: Number.isFinite(currentAudio.currentTime) ? currentAudio.currentTime : 0,
            duration: Number.isFinite(currentAudio.duration) ? currentAudio.duration : 0
        };
        const { shuffleMix, trackIndex, stationLoading } = AppState.playerState;
        const trace = shuffleMix?.traceModes === true;
        // A refill can reuse both the token and generation at a new index.
        if (report.playing && report.trackToken && (!trace || !stationLoading) &&
            (lastHeard?.trackToken !== report.trackToken || lastHeard.playbackGeneration !== report.playbackGeneration ||
                (trace && lastHeard.trackIndex !== trackIndex))) {
            const heard = { trackToken: report.trackToken, playbackGeneration: report.playbackGeneration,
                ...(trace && { trackIndex, usedPreloadedAudio }) };
            const tuneMode = shuffleMix?.tuneMode;
            lastHeard = heard;
            window.api.player.heard?.(heard)?.then(message => {
                const state = AppState.playerState;
                if (message && lastHeard === heard && AppState.isLoggedIn && state.isPlaying &&
                    state.shuffleMix?.tuneMode === tuneMode &&
                    !state.stationLoading && !state.streamBlocked && state.trackToken === heard.trackToken &&
                    state.playbackGeneration === heard.playbackGeneration) showMixToast(message);
            });
        }
        window.api.discord?.reportPlayback(report);
        window.api.notifications?.reportPlayback({ trackToken: report.trackToken,
            playbackGeneration: report.playbackGeneration, playing: report.playing,
            interrupted: !report.playing && hasSource && !currentAudio.paused && currentAudio.readyState > 0 &&
                AppState.playerState.isPlaying });
    };
    let consecutiveErrors = 0; // Prevent chain-skipping on stale/expired URLs
    let audioRevision = 0;
    let recoveryTimer = null;
    let failedAudioRevision = null;
    let freshPlaylistTried = false;
    let endedRevision = null;
    let shufflePlayback = null;
    const cancelRecovery = () => {
        if (recoveryTimer !== null) clearTimeout(recoveryTimer);
        recoveryTimer = null;
    };
    const playbackSucceeded = () => {
        if (!currentAudio || currentAudio.paused || currentAudio.error || currentAudio.ended) return;
        // Play can restart the same ended element after an empty station refill.
        endedRevision = null;
        if (!(currentAudio.currentTime >= startupSeconds)) return;
        // Restoring currentTime after load() isn't proof the retry made progress.
        if (shufflePlayback?.stalledAt === currentAudio.currentTime && currentAudio.readyState < 3) return;
        cancelRecovery();
        consecutiveErrors = 0;
        freshPlaylistTried = false;
        failedAudioRevision = null;
    };
    // Watch startup, then only arm another check when the stream runs dry.
    // Repeated buffering events at the same position share one deadline.
    const watchShufflePlayback = () => {
        if (!shufflePlayback) return;
        const stalledAt = currentAudio.currentTime >= startupSeconds ? currentAudio.currentTime : null;
        if (recoveryTimer !== null) {
            if (shufflePlayback.stalledAt === stalledAt) return;
            cancelRecovery();
        }
        shufflePlayback.stalledAt = stalledAt;
        const revision = audioRevision;
        recoveryTimer = setTimeout(() => {
            if (audioRevision !== revision || !shufflePlayback) return;
            recoveryTimer = null;
            const state = AppState.playerState;
            if (!AppState.isLoggedIn || !state.isPlaying || state.streamBlocked || state.stationLoading ||
                currentAudio.paused || currentAudio.ended || currentAudio.error || currentAudio.seeking ||
                (stalledAt === null ? currentAudio.currentTime >= startupSeconds : currentAudio.currentTime !== stalledAt) ||
                (currentAudio.currentTime > 0 && currentAudio.readyState >= 3)) return;
            audioRevision++;
            if (shufflePlayback.retried) {
                stopRecovery('Playback stalled. Press Play to try again.');
                return;
            }
            // If the buffered start never played, the retry loads a new source.
            usedPreloadedAudio = false;
            currentAudio.load();
            if (stalledAt !== null) currentAudio.currentTime = stalledAt;
            void playAudio(true);
        }, 15000);
    };
    const playAudio = async (retry = false) => {
        const revision = audioRevision;
        if (shufflePlayback) {
            cancelRecovery();
            shufflePlayback.retried = retry;
            if (retry || currentAudio.currentTime < startupSeconds || currentAudio.readyState < 3) watchShufflePlayback();
        }
        try {
            await currentAudio.play();
            if (revision !== audioRevision || currentAudio.paused) return;
            playbackSucceeded();

            const visualizer = window.visualizer;
            if (!visualizer) return;
            visualizer.init(currentAudio);
            if (!visualizer.isVisualizing && AppState.currentEffect?.startsWith('reactive-')) {
                const canvas = document.getElementById('reactive-canvas');
                if (canvas) visualizer.start(canvas, AppState.currentEffect.replace('reactive-', ''));
            }
        } catch (error) {
            if (revision !== audioRevision || error.name === 'AbortError') return;
            console.error('[UI] Playback failed.');
            // play() can reject without a media error or pause event. Leave
            // actual source failures to the normal audio recovery handler.
            const state = AppState.playerState;
            if (!currentAudio?.paused || currentAudio.error || currentAudio.ended ||
                !AppState.isLoggedIn || !state.isPlaying || state.stationLoading || state.streamBlocked) return;
            stopRecovery('Playback could not start. Press Play to try again.');
        }
    };
    const stopRecovery = (message = 'Audio could not be loaded after refreshing the songs. Check your connection and press Play to try again.') => {
        cancelRecovery();
        discardPreparedAudio();
        preparation = null;
        updatePlayerUI({ isPlaying: false });
        // A terminal media error can leave paused false. All Play controls
        // need a paused element before they can request a fresh source.
        currentAudio.pause();
        window.api.player.pause(catalogPosition());
        showErrorToast(message);
    };
    const requestFreshPlaylist = () => {
        if (!AppState.isLoggedIn || !AppState.playerState.isPlaying || AppState.playerState.streamBlocked ||
            AppState.playerState.stationLoading) return;
        cancelRecovery();
        freshPlaylistTried = true;
        consecutiveErrors = 0;
        failedAudioRevision = audioRevision;
        const revision = audioRevision;
        const expected = { trackToken: currentAudioToken, playbackGeneration: AppState.playerState.playbackGeneration };
        if (AppState.playerState.onDemand) expected.elapsed = currentAudio.currentTime;
        else expected.trackIndex = AppState.playerState.trackIndex;
        window.api.player.recoverAudio(expected).catch(() => {
            if (revision === audioRevision && expected.playbackGeneration === AppState.playerState.playbackGeneration &&
                AppState.isLoggedIn && AppState.playerState.isPlaying && !AppState.playerState.streamBlocked) stopRecovery();
        });
    };

    const handleAudioError = () => {
        const state = AppState.playerState;
        if (!currentAudio.getAttribute('src') || !currentAudio.error || currentAudio.error.code === 1 ||
            failedAudioRevision === audioRevision || state.streamBlocked || !AppState.isLoggedIn ||
            !state.isPlaying || state.stationLoading) return;

        console.error('[UI] Audio element error code:', currentAudio.error.code);
        cancelRecovery();
        failedAudioRevision = audioRevision;
        consecutiveErrors++;

        // Try two queued alternatives on radio. Only one fresh playlist
        // is automatic until audio succeeds.
        if (state.onDemand || consecutiveErrors >= 3) {
            if (freshPlaylistTried) stopRecovery();
            else requestFreshPlaylist();
            return;
        }

        const revision = audioRevision;
        const expected = { trackToken: currentAudioToken, playbackGeneration: state.playbackGeneration,
            trackIndex: state.trackIndex };
        const stillFailed = () => {
            const latest = AppState.playerState;
            return revision === audioRevision && expected.playbackGeneration === latest.playbackGeneration &&
                AppState.isLoggedIn && latest.isPlaying && !latest.streamBlocked && !latest.stationLoading && currentAudio.error;
        };
        recoveryTimer = setTimeout(async () => {
            recoveryTimer = null;
            if (!stillFailed()) return;
            // A failed queue lookup can leave the broken source selected.
            // Preserve the queue and refresh radio once.
            const result = await window.api.player.next({ ...expected, audioRecovery: true }).catch(() => ({ success: false }));
            if (result?.success !== false || !stillFailed()) return;
            if (freshPlaylistTried) stopRecovery();
            else requestFreshPlaylist();
        }, 2000);
    };

    // Player state updates
    window.api.onState((state) => {
        // Station/mode changes start a new attempt. An automatic refresh carries
        // the same error budget so a bad connection cannot cause an endless loop.
        if (state.playbackGeneration !== undefined && state.playbackGeneration !== AppState.playerState.playbackGeneration &&
            !state.audioRecovery) {
            consecutiveErrors = 0;
            freshPlaylistTried = false;
            failedAudioRevision = null;
        }
        const previous = AppState.playerState;
        if (state.resetMixPreload || (previous.shuffleMix && state.shuffleMix &&
            previous.shuffleMix.tuneMode !== state.shuffleMix.tuneMode)) {
            // A new mode or next station invalidates only the detached audio.
            // Let the next timeupdate prepare again without pausing this song.
            discardPreparedAudio();
            preparation = null;
            dismissMixToast();
        }
        if (state.queue?.length || state.streamBlocked || state.isPlaying === false) preparation = null;
        let warmed = takePreparedAudio(state);
        if (replayBuffer && state.replayId === replayBuffer.id) {
            const { audio, timer, cancel } = replayBuffer;
            clearTimeout(timer);
            replayBuffer = null;
            if (audio.src === state.audioURL && audio.readyState >= 2 && !audio.error &&
                (!window.visualizer?.audioContext || window.visualizer.adoptAudio?.(audio))) warmed = audio;
            else cancel();
        } else if (replayBuffer && (state.streamBlocked || state.stationLoading || state.pausePlayback ||
            (state.trackIndex !== undefined && state.trackIndex !== previous.trackIndex) ||
            (state.trackToken !== undefined && state.trackToken !== previous.trackToken))) replayBuffer.cancel();
        if (warmed) {
            const old = currentAudio;
            currentAudio = null;
            old.pause();
            old.removeAttribute('src');
            old.load();
            old.remove();
        }
        updatePlayerUI(state);
        if (state.isPlaying === false || state.streamBlocked || state.pausePlayback) cancelRecovery();
        if ((state.streamBlocked || state.pausePlayback) && currentAudio) currentAudio.pause();

        // Audio Playback override
        if (state.audioURL) {
            if (!currentAudio) {

                const element = currentAudio = warmed || document.createElement('audio');
                // Old events may already be queued when the detached player takes over.
                const listen = (event, listener) => element.addEventListener(event, () => {
                    if (element === currentAudio) listener();
                });
                document.body.appendChild(currentAudio);
                applyVolume(currentVolume, currentAudio);

                listen('seeking', () => {
                    if (AppState.playerState.albumPlayback || AppState.playerState.stationCanPrevious) syncReplayControl(currentAudio.currentTime);
                    if (currentAudio.seeking) window.visualizer?.beginNormalizationSeek?.();
                });
                const finishNormalizationSeek = () => {
                    if (!currentAudio.seeking) window.visualizer?.finishNormalizationSeek?.();
                };
                listen('seeked', finishNormalizationSeek);
                // Seeking back outside the final window creates a new ending.
                // Keep the current audio buffer and reset only its retry limit.
                listen('seeked', () => {
                    if (!preparation || currentTrackDuration() - currentAudio.currentTime <= 20) return;
                    preparation.recovery = false;
                    // A final read or download may still be in flight. Treat
                    // it as an early attempt for the new ending if it stalls.
                    if (preparation.remaining <= 20 && !preparation.buffered) preparation.rewound = true;
                });
                // A source refresh can cancel a seek and resume without a seeked event.
                listen('playing', finishNormalizationSeek);

                // Presence observes audio events; it never controls playback or waits on Discord.
                for (const event of ['pause', 'ended', 'error', 'emptied', 'waiting', 'seeking']) {
                    listen(event, () => {
                        if (event === 'pause' && !currentAudio.paused || event === 'ended' && !currentAudio.ended ||
                            event === 'error' && !currentAudio.error || event === 'seeking' && !currentAudio.seeking) return;
                        if (event === 'waiting' && currentAudio.readyState >= 3) return;
                        if (event === 'emptied' && currentAudio.readyState !== 0) return;
                        discordAudioPlaying = false;
                        reportDiscordPlayback();
                    });
                }
                for (const event of ['playing', 'seeked']) {
                    listen(event, () => {
                        if (event === 'seeked' && currentAudio.paused) { reportDiscordPlayback(); return; }
                        if (currentAudio.paused || currentAudio.ended || currentAudio.error || currentAudio.readyState < 3) return;
                        if (archive && currentAudioToken === AppState.playerState.trackToken && AppState.playerState.isPlaying) {
                            archive.sample(AppState.playerState, currentAudio.currentTime);
                        }
                        discordHasPlayed = discordAudioPlaying = true;
                        reportDiscordPlayback();
                    });
                }

                for (const event of ['pause', 'ended', 'waiting', 'seeking']) {
                    listen(event, () => archive?.interrupt());
                }
                // Sync time with UI
                listen('playing', reportCatalogPlayback);
                listen('timeupdate', () => {
                    if (AppState.playerState.albumPlayback || AppState.playerState.stationCanPrevious) syncReplayControl(currentAudio.currentTime);
                    reportCatalogPlayback();
                    // A queued media event can be handled after the source/readiness
                    // changed. Actual progress also proves playback, so one missed
                    // 'playing' event cannot silence Discord reports indefinitely.
                    const wasPlaying = discordAudioPlaying;
                    if (currentAudio.currentTime > lastDiscordPosition && !currentAudio.paused && !currentAudio.ended &&
                        !currentAudio.error && !currentAudio.seeking && currentAudio.readyState >= 2) {
                        if (archive && currentAudioToken === AppState.playerState.trackToken && AppState.playerState.isPlaying) {
                            archive.sample(AppState.playerState, currentAudio.currentTime);
                        }
                        discordHasPlayed = discordAudioPlaying = true;
                        playbackSucceeded();
                    }
                    lastDiscordPosition = currentAudio.currentTime;
                    if (discordAudioPlaying && (!wasPlaying || Date.now() - lastDiscordReport >= 15000)) reportDiscordPlayback();
                    syncLyrics(currentAudio.currentTime);
                    if (!AppState.playerState.isPlaying) return;
                    const duration = Number.isFinite(currentAudio.duration) && currentAudio.duration > 0
                        ? currentAudio.duration : AppState.playerState.duration || 0;
                    if (duration > 0 && AppState.playerState.shuffleMix?.smart?.preload) {
                        void warmNextStation(duration - currentAudio.currentTime);
                    }
                    if (!progressScrubbing) {
                        const progress = duration > 0 ? Math.min(100, currentAudio.currentTime / duration * 100) : 0;
                        DOM.progressFill.style.width = `${progress}%`;
                        DOM.currentTime.textContent = formatTime(currentAudio.currentTime);
                        DOM.totalTime.textContent = formatTime(duration);
                        syncClassicProgress();
                    }
                });

                // Prevent rapid skipping by notifying main process only once per natural end
                listen('ended', () => {
                    if (!currentAudio.ended || endedRevision === audioRevision || !currentAudio.getAttribute('src')) return;
                    endedRevision = audioRevision;
                    console.log('[UI] Track ended naturally, requesting next');
                    nextPlayerTrack(true);
                });

                listen('error', handleAudioError);
                // Sync the play/pause icon whenever the audio element's state changes
                // (covers OS media keys, headphone buttons, etc.)
                listen('play', () => {
                    if (currentAudio.paused || !currentAudio.getAttribute('src') || AppState.playerState.streamBlocked) return;
                    AppState.playerState.isPlaying = true;
                    updatePlayerUI({ isPlaying: true });
                    window.api.player.play();
                });
                listen('pause', () => {
                    // Ignore pause events if the track just ended (the 'ended' handler takes over)
                    if (currentAudio.ended || !currentAudio.paused || currentAudio.error || !currentAudio.getAttribute('src')) return;
                    // Don't echo a pause already applied by the main process.
                    if (!AppState.playerState.isPlaying) return;
                    discardPreparedAudio();
                    preparation = null;
                    catalogStarted = false;
                    cancelRecovery();
                    AppState.playerState.isPlaying = false;
                    updatePlayerUI({ isPlaying: false });
                    window.api.player.pause(catalogPosition());
                });
                listen('playing', playbackSucceeded);
                for (const event of ['waiting', 'stalled', 'seeked']) {
                    listen(event, () => {
                        if (shufflePlayback && !currentAudio.paused && !currentAudio.ended && !currentAudio.error &&
                            currentAudio.readyState < 3) watchShufflePlayback();
                    });
                }

                // Register OS media key handlers (skip, replay, play, pause)
                if ('mediaSession' in navigator) {
                    navigator.mediaSession.setActionHandler('nexttrack', () => {
                        if (rateLimitOk('skip')) nextPlayerTrack();
                    });
                    navigator.mediaSession.setActionHandler('previoustrack', replayOrPrevious);
                    navigator.mediaSession.setActionHandler('play', () => {
                        if (AppState.playerState.streamBlocked) {
                            window.api.player.play();
                        } else if (currentAudio && currentAudio.paused) {
                            window.api.player.play();
                        }
                    });
                    navigator.mediaSession.setActionHandler('pause', () => {
                        pausePlayerPlayback();
                    });
                }
            }

            // A new playlist entry may reuse the same audio URL. Start that entry
            // at the beginning, while ordinary state updates preserve position.
            if (warmed || currentAudio.src !== state.audioURL || currentAudioToken !== state.trackToken || state.reloadAudio) {
                console.log('[UI] Loading new audio source');
                audioRevision++;
                cancelRecovery();
                shufflePlayback = state.preloadTransition ? { retried: false, stalledAt: null } : null;
                currentAudioToken = state.trackToken;
                currentAudioGeneration = state.playbackGeneration;
                usedPreloadedAudio = !!warmed && !state.replayId;
                discordHasPlayed = discordAudioPlaying = false;
                lastDiscordPosition = 0;
                DOM.progressFill.style.width = '0%';
                DOM.currentTime.textContent = '0:00';
                DOM.totalTime.textContent = formatTime(state.duration || 0);
                syncClassicProgress();
                catalogStarted = false;
                // A prepared playlist alone doesn't mean the buffered audio was used.
                if (warmed) {
                    if (!state.replayId) console.log('[Smart Shuffle] Using preloaded audio');
                } else {
                    if (state.preloadTransition) console.log('[Smart Shuffle] Falling back to normal playback · ' + state.preloadReason);
                    currentAudio.src = state.audioURL;
                }
                window.visualizer?.setNormalizationTrack?.(state.trackToken);
                if (state.resumeAt > 0 && state.catalogCanSeek) currentAudio.currentTime = state.resumeAt;
                if (state.albumPlayback || state.stationCanPrevious) syncReplayControl(state.resumeAt || 0);
                if (state.isPlaying !== false) void playAudio();

                // Update OS media session metadata (shows in Windows taskbar, lock screen, etc.)
                if ('mediaSession' in navigator) {
                    navigator.mediaSession.metadata = new MediaMetadata({
                        title: state.track || 'Unknown Track',
                        artist: state.artist || 'Unknown Artist',
                        album: state.album || '',
                        artwork: state.coverArt ? [{ src: state.coverArt, sizes: '500x500', type: 'image/jpeg' }] : []
                    });
                }

                // updatePlayerUI already applied Pandora's saved feedback.
                // Loading the audio must not clear the track's thumb state.
            } else {
                currentAudioGeneration = state.playbackGeneration;
                if (state.resumePlayback && currentAudio.paused) {
                    // A terminal media error need not fire again when play() is
                    // retried. An approved user resume explicitly retries fresh URLs.
                    if (currentAudio.error) requestFreshPlaylist();
                    else void playAudio();
                } else if (previous.stationModes?.changing && state.stationModes?.changing === false &&
                    state.isPlaying && currentAudio.error && failedAudioRevision !== audioRevision) {
                    // Tuning invalidated the old error timer but kept this
                    // failed element. Resume recovery for the same recording.
                    handleAudioError();
                }
                if (discordHasPlayed) reportDiscordPlayback();
            }
        } else if (state.audioURL === null && currentAudio) {
            // Clear audio if specifically set to null
            audioRevision++;
            shufflePlayback = null;
            currentAudioToken = null;
            currentAudioGeneration = null;
            discordHasPlayed = discordAudioPlaying = false;
            lastDiscordPosition = 0;
            cancelRecovery();
            currentAudio.pause();
            // Assigning an empty URL triggers a spurious media error during a
            // normal station switch, including a Smart Shuffle fallback.
            currentAudio.removeAttribute('src');
            currentAudio.load();
            window.visualizer?.setNormalizationTrack?.(null);
        }

        // NOTE: Audio play/pause state is now managed entirely by the audio element's
        // own 'play'/'pause' event listeners and the mediaSession handlers.
        // We do NOT force-sync audio state from main's isPlaying here, as it causes
        // race conditions with media key toggles (the IPC round-trip can let stale
        // state re-toggle the audio before the new state arrives).

        // Queue edits and other partial updates omit the current cover.
        void refreshArtworkTheme(AppState.playerState.coverArt);

        // Pausing, changing feedback or receiving mode details also emits a
        // full player state. Keep the active line and scroll position intact.
        const song = AppState.playerState;
        if (isLyricsMode && (previous.trackToken !== song.trackToken ||
            previous.track !== song.track || previous.artist !== song.artist)) {
            clearTimeout(lyricsTimer);
            lyricsRequest++;
            document.getElementById('lyrics-content').innerHTML = '<div class="lyrics-loading">Loading lyrics…</div>';
            lyricsTimer = setTimeout(toggleLyricsLogic, 350);
        }
    });

    // Collection/stations data
    window.api.onCollection((data) => {
        // Pandora's collection can lag behind a station just selected locally.
        const previousDates = new Map(AppState.stations.map(station => [station.id, station.lastUpdated]));
        AppState.stations = (data || []).map(station => {
            const previous = previousDates.get(station.id);
            return new Date(previous || 0) > new Date(station.lastUpdated || 0)
                ? { ...station, lastUpdated: previous } : station;
        });
        AppState.isLoading = false;
        renderStationsList();

        if (AppState.currentPage === 'home') {
            if (document.querySelector('#home-recent, #radio-home')) updateHomeGrids();
            else renderHomePage();
        } else if (AppState.currentPage === 'library') {
            renderLibraryPage();
        }
    });

    // Search results
    window.api.onSearchResults((data) => {
        // The user can edit or clear the field before the next request is sent.
        if (!AppState.isLoggedIn || data.query !== AppState.searchQuery) return;
        AppState.searchResults = data;
        if (AppState.currentPage === 'search') {
            renderSearchPage();
        }
    });

    // Login status updates
    const warning = document.getElementById('profile-warning');
    const profileMessage = warning?.querySelector?.('p');
    const loginWarning = profileMessage?.textContent;
    window.api.onLoginStatus((status) => {
        dismissMixToast();
        mixRequest++;
        pendingMixSave = null;
        document.querySelector('#mix-editor[open], #mix-shortcuts[open]')?.close();
        playerOrigin = libraryOrigin = null;
        if (immersive) immersive.previous = { page: 'home', top: 0 };
        AppState.isLoggedIn = status.isLoggedIn;
        AppState.signOutUnsaved = !!status.signOutUnsaved;
        AppState.profileDamaged = !!status.profileDamaged;
        if (profileMessage) profileMessage.textContent = loginWarning;
        if (warning) warning.hidden = !status.profileUnsaved;
        AppState.premium = !!(status.isLoggedIn && status.premium);
        AppState.appVersion = status.appVersion;
        document.querySelector('#settings-confirm[open]')?.close();
        window.RadioHome?.login(status);
        window.DesktopLibrary?.login(status);
        window.SongQueue?.login(status);
        whatsNew = status.isLoggedIn && status.whatsNew ? { ...status.whatsNew } : null;
        if (!status.isLoggedIn) closeImmersive();
        const archiveError = () => showErrorToast('Local listening history is unavailable.');
        if (archive) void archive.close().catch(archiveError);
        archive = null;
        if (status.isLoggedIn && status.historyKey && window.indexedDB) {
            try {
                archive = new ListeningHistory(status.historyKey, () => {}, archiveError,
                    rows => window.api.player.shuffleHistory(status.historySession, rows));
            }
            catch { archiveError(); }
        }
        document.querySelector('[data-page="history"]').hidden = !archive;

        if (status.isLoggedIn) {
            // Successfully logged in — backend will soon send UI:COLLECTION

            AppState.isLoading = false;
            renderPage('home');
            showPendingWhatsNew();
        } else {
            document.querySelector('#whats-new[open]')?.close();
            AppState.libraryFilter = '';
            // Logged out — clear data, pause audio, and show login form
            closeStationRemoval(true);
            AppState.isLoading = false;
            AppState.stations = [];
            discardPreparedAudio();
            lastHeard = preparation = null;
            replayBuffer?.cancel();
            AppState.playerState = { volume: 50 };
            successfulArtworkSources.clear();
            audioRevision++;
            currentAudioToken = null;
            cancelRecovery();

            clearSearch();
            // Clear physical UI text and artwork
            if (DOM.nowPlayingTitle) DOM.nowPlayingTitle.textContent = 'Not Playing';
            if (DOM.nowPlayingArtist) {
                DOM.nowPlayingArtist.textContent = '--';
                bindPlayingArtist(DOM.nowPlayingArtist);
            }
            if (DOM.nowPlayingArt) DOM.nowPlayingArt.src = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='56' height='56'%3E%3Crect fill='%23282828' width='56' height='56'/%3E%3C/svg%3E";
            activeProgressScrub?.cancel();
            if (DOM.progressFill) DOM.progressFill.style.width = '0%';
            if (DOM.currentTime) DOM.currentTime.textContent = '0:00';
            if (DOM.totalTime) DOM.totalTime.textContent = '0:00';
            syncClassicProgress();

            const audioEl = document.querySelector('audio');
            if (audioEl) {
                audioEl.pause();
                audioEl.src = '';
            }
            window.visualizer?.setNormalizationTrack?.(null);

            const stationsList = document.getElementById('stations-list');
            if (stationsList) stationsList.innerHTML = '';

            updatePlayerUI(AppState.playerState);
            renderPage('home');
        }
    });

    // Mini player mode toggle
    window.api.onMiniMode((data) => {
        cancelArtistLookup();
        document.body.classList.toggle('mini-mode', data.isMini);
        bindPlayingArtist(DOM.nowPlayingArtist);
        bindPlayingArtist(document.getElementById('np-large-artist'));
        const classic = data.isMini === true && data.legacy === true;
        document.body.classList.toggle('classic-mini', classic);
        if (!classic) setClassicHistory(false);
        renderUpdateNotice();
        updateFooterThumbVisibility();
        // Collapse volume slider by default in mini mode, reset when leaving
        if (data.isMini) {
            dismissMixToast();
            suspendWhatsNew({ pending: true });
            mixRequest++;
            document.querySelector('#song-queue[open]')?.close();
            document.querySelector('#settings-confirm[open]')?.close();
            document.querySelector('#archive-confirm[open]')?.close('cancel');
            if (shortcutSettings?.recording) void window.api.shortcuts.record(null).catch(() => {});
            document.querySelector('#mix-editor[open], #mix-shortcuts[open]')?.close();
            DOM.volumeSlider.classList.add('collapsed');
        } else {
            DOM.volumeSlider.classList.remove('collapsed');
            showPendingWhatsNew();
        }
        updateMiniPlayerLayout();
        if (classic) {
            updateClassicPlayerUI();
        }
        renderPlayerArtwork();
    });

    window.api.onError((data) => {
        if (data.preferenceUnsaved && AppState.isLoggedIn && warning?.hidden && profileMessage) {
            profileMessage.textContent = 'Panedora couldn’t save your settings. Restarting may restore the previous settings.';
            warning.hidden = false;
        }
        showErrorToast(data.message);
    });
}

let mixToast = null;
function dismissMixToast() {
    if (!mixToast) return;
    clearTimeout(mixToast.timer);
    mixToast.element.remove();
    mixToast = null;
}

function showMixToast(message) {
    if (document.body.classList.contains('mini-mode')) return;
    dismissMixToast();
    const element = document.createElement('div');
    element.className = 'mix-mode-toast';
    element.setAttribute('role', 'status');
    element.textContent = message;
    const error = document.querySelector('.error-toast');
    if (error) element.style.bottom = (window.innerHeight - error.getBoundingClientRect().top + 8) + 'px';
    document.body.appendChild(element);
    mixToast = { element, timer: setTimeout(dismissMixToast, 4000) };
}

function showErrorToast(message) {
    dismissMixToast();
    const toast = document.createElement('div');
    toast.className = 'error-toast';
    toast.textContent = message;
    toast.style.cssText = 'position:fixed;bottom:80px;left:50%;transform:translateX(-50%);background:rgba(239,68,68,0.9);color:#fff;padding:10px 20px;border-radius:8px;font-size:13px;z-index:10000;pointer-events:none;opacity:0;transition:opacity 0.3s;';
    document.body.appendChild(toast);
    requestAnimationFrame(() => { toast.style.opacity = '1'; });
    setTimeout(() => {
        toast.style.opacity = '0';
        setTimeout(() => toast.remove(), 300);
    }, 4000);
}

// ============================================================================
// Initialize Application
// ============================================================================

// Use macOS-style title bar (traffic lights on the left, centered title) only
// when macOS is positively detected. Any failure leaves the default layout.
function applyPlatformTitlebar() {
    try {
        if (window.api?.platform === 'darwin') document.body.classList.add('platform-mac');
    } catch (error) {
        console.warn('[UI] Platform detection failed, using default title bar:', error);
    }
}

async function init() {
    console.log('[UI] Initializing Panedora...');

    applyPlatformTitlebar();
    initDiagnostics();

    // Replace broken images with a dark placeholder
    document.addEventListener('error', (e) => {
        if (e.target.tagName === 'IMG' && !playerArtworkLoads.has(e.target) && !e.target.dataset.fallbackApplied) {
            e.target.dataset.fallbackApplied = 'true';
            e.target.src = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 180 180'%3E%3Crect fill='%23282828' width='180' height='180'/%3E%3Ctext x='90' y='100' text-anchor='middle' fill='%23555' font-size='36'%3E%E2%99%AA%3C/text%3E%3C/svg%3E";
        }
    }, true);

    // Restore saved theme and effect before rendering
    let theme = 'unavailable';
    let effect = 'unavailable';
    try {
        theme = loadSavedTheme();
        loadSavedColorblindMode();
        loadSavedLyricsStyle();
        effect = loadSavedEffect();
    } finally {
        window.api.diagnostics?.reportAppearance({ theme, effect });
    }

    initEventListeners();
    initAPIListeners();
    await loadVolumeSettings();
    loadEqualizer();
    await loadNormalizeVolumeSettings();
    await loadMiniplayerSettings();
    await loadSongNotificationSettings();

    // Request initial data
    await window.api.init();

    // Login shows Home before the station list arrives. Keep any page opened in the meantime.
    if (AppState.currentPage === 'home') renderPage('home');
    void checkForUpdateNotice();
}

// Start the app when DOM is ready
document.addEventListener('DOMContentLoaded', init);
