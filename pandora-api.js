/**
 * Panedora - REST API Client
 * Direct communication with Pandora's REST API
 */

const config = require('./config');
const { PandoraCatalog } = require('./pandora-catalog');

// A Pandora error can include a warning track, playback URLs, tokens and ad
// targeting. Log only fixed descriptions and bounded, known diagnostic fields.
function logApiError(description, error) {
    const details = [];
    const { status, errorCode, errorString, trackType } = error ?? {};
    if (Number.isInteger(status) && status >= 100 && status <= 599) details.push(`HTTP ${status}`);
    if (errorString === 'STREAM_VIOLATION' || trackType === 'SimStreamViolation' || trackType === 'SimStreamViolationItem') {
        details.push('STREAM_VIOLATION');
    } else if (Number.isInteger(errorCode) && errorCode > 0 && errorCode <= 9999) {
        details.push(`Pandora code ${errorCode}`);
    } else if (error?.error === 'Request timed out') {
        details.push('timeout');
    }
    console.error(`[API] ${description}${details.length ? ' (' + details.join(', ') + ')' : ''}`);
}

function retryAfterMs(headers) {
    const value = headers?.get?.('Retry-After')?.trim();
    if (!value) return undefined;
    if (/^\d+$/.test(value)) {
        const delay = Number(value) * 1000;
        return Number.isSafeInteger(delay) ? delay : Infinity;
    }
    // Date.parse alone also accepts malformed delays such as "-1" and "1.5".
    if (!/^[A-Za-z]{3,9}[, ]/.test(value) || !/\d\d:\d\d:\d\d/.test(value)) return undefined;
    const target = Date.parse(value);
    if (!Number.isFinite(target)) return undefined;
    const serverDate = Date.parse(headers.get('Date'));
    const now = Date.now();
    const base = Number.isFinite(serverDate) ? Math.min(serverDate, now) : now;
    return Math.max(0, target - base);
}

class PandoraAPI {
    constructor() {
        this.baseUrl = 'www.pandora.com';
        this.apiPath = '/api';
        this.authToken = config.getAuthToken();
        // Stored tokens alone do not prove a Premium subscription.
        this.premiumAuthToken = null;
        this.catalog = new PandoraCatalog(this, () => config.getPlaybackDeviceId());
        this.sessionGeneration = 0;
        this.loginGeneration = 0;
        this.stationListGeneration = 0;
        this.onSessionExpired = null; // Callback for main process
        this.onVerificationRequired = null;

        // Use a fresh token if Chromium has no cookie. Requests adopt the cookie
        // already in the shared session, including changes made during verification.
        this.csrfToken = this.generateCsrfToken();
        config.setCsrfToken(this.csrfToken);
    }

    /**
     * Generate a random CSRF token
     */
    generateCsrfToken() {
        return require('crypto').randomBytes(16).toString('hex');
    }

    getUserAgent() {
        return require('electron').session.defaultSession.getUserAgent();
    }

    static needsVerification(error) {
        return error?.status === 403 && Number(error.errorCode) === 1215;
    }

    /**
     * Build request headers.
     * Omits X-AuthToken for login endpoints — login authenticates via
     * username/password in the body, and sending a stale token causes
     * Pandora to reject the request after the token has expired.
     */
    _buildHeaders(endpoint) {
        const isLogin = endpoint === '/v1/auth/login';
        const headers = {
            'Content-Type': 'application/json',
            'X-CsrfToken': this.csrfToken || '',
            // Match the verification window's actual browser identity.
            'User-Agent': this.getUserAgent(),
            'Accept': 'application/json, text/plain, */*',
            'Accept-Language': 'en-US,en;q=0.9',
            'Origin': 'https://www.pandora.com',
            'Referer': 'https://www.pandora.com/'
        };
        if (!isLogin) {
            headers['X-AuthToken'] = this.authToken || '';
        }
        return headers;
    }

    static assertCurrent(isCurrent) {
        if (!isCurrent()) {
            throw Object.assign(new Error('The session or station changed. Please try again.'), { cancelled: true });
        }
    }

    /** Make an API request, respecting cancellation across recovery attempts. */
    async request(endpoint, data = {}, options = {}) {
        const url = `https://${this.baseUrl}${this.apiPath}${endpoint}`;
        const generation = this.sessionGeneration;
        const isCurrent = () => generation === this.sessionGeneration && (options.isCurrent?.() ?? true);
        const beforeRequest = () => {
            PandoraAPI.assertCurrent(isCurrent);
            options.beforeRequest?.();
        };
        let verificationUsed = false;
        let sessionRefreshUsed = false;
        // Each recovery can run once. Verification may reveal an expired auth
        // token, so let the normal session refresh handle that next response.
        while (true) {
            try {
                PandoraAPI.assertCurrent(isCurrent);
                const response = await this._requestInternal(url, endpoint, data, beforeRequest, options.signal);
                PandoraAPI.assertCurrent(isCurrent);
                return response;
            } catch (error) {
                PandoraAPI.assertCurrent(isCurrent);
                // Background work must never trigger sign-in or a verification window.
                if (options.background) throw error;
                if (PandoraAPI.needsVerification(error) && this.onVerificationRequired && !verificationUsed) {
                    verificationUsed = true;
                    let verified;
                    try {
                        verified = await this.onVerificationRequired(error, url);
                    } catch (verificationError) {
                        logApiError('Could not open verification', verificationError);
                        throw { ...error, message: 'Could not open Pandora verification. Please try signing in again.' };
                    }
                    if (!verified) {
                        throw { ...error, message: 'Pandora verification was cancelled. Sign in again to retry.' };
                    }
                    continue;
                }

                if ((error.status === 401 || error.errorCode === 1000) &&
                    endpoint !== '/v1/auth/login' && this.onSessionExpired && !sessionRefreshUsed) {
                    sessionRefreshUsed = true;
                    const relogged = await this.onSessionExpired({ isCurrent });
                    PandoraAPI.assertCurrent(isCurrent);
                    if (relogged) continue;
                }
                throw error;
            }
        }
    }

    /**
     * Internal request method to retry without infinite loops
     */
    async _requestInternal(url, endpoint, data, beforeRequest, signal) {
        const { net, session } = require('electron');
        const cookies = await session.defaultSession.cookies.get({ url, name: 'csrftoken' });
        // Prefer the most specific cookie if Pandora supplied a scoped token.
        const csrfCookie = cookies.sort((a, b) => (b.path || '').length - (a.path || '').length)[0];
        if (csrfCookie?.value) {
            this.csrfToken = csrfCookie.value;
            config.setCsrfToken(this.csrfToken);
        } else {
            this.csrfToken = this.csrfToken || this.generateCsrfToken();
            await session.defaultSession.cookies.set({
                url: 'https://www.pandora.com',
                name: 'csrftoken',
                value: this.csrfToken,
                domain: '.pandora.com',
                path: '/',
                secure: true
            });
        }
        // Cookie access, verification and reauthentication can all yield. Check
        // cancellation and eligibility again immediately before sending anything.
        beforeRequest();
        const headers = this._buildHeaders(endpoint);

        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 30000);

        try {
            const response = await net.fetch(url, {
                method: 'POST',
                headers: headers,
                body: JSON.stringify(data),
                signal: signal ? AbortSignal.any([controller.signal, signal]) : controller.signal,
                credentials: 'include'
            });

            const bodyText = await response.text();
            const status = { status: response.status };
            // Keep the server's delay even on a plain-text response. The body
            // must never override the status or the Retry-After header.
            if (response.status === 429) status.retryAfterMs = retryAfterMs(response.headers);
            let json;
            try {
                json = JSON.parse(bodyText);
            } catch (e) {
                throw { error: 'Invalid JSON', body: bodyText, ...status };
            }

            if (response.ok) {
                return json;
            } else {
                throw { ...json, ...status };
            }
        } catch (error) {
            if (error.name === 'AbortError' && error.status !== 429) {
                throw { error: 'Request timed out', message: 'Request timed out' };
            }
            throw error;
        } finally {
            clearTimeout(timeout);
        }
    }

    // Explicit sign-ins replace the session. Refreshes stay in that session,
    // but only the newest login attempt may save authentication or credentials.
    _beginLogin({ isCurrent = () => true, refreshSession = false } = {}) {
        PandoraAPI.assertCurrent(isCurrent);
        if (!refreshSession) this.sessionGeneration++;
        const session = this.sessionGeneration;
        const attempt = ++this.loginGeneration;
        return () => session === this.sessionGeneration && attempt === this.loginGeneration && isCurrent();
    }

    async login(username, password, options = {}) {
        let isCurrent;
        try {
            isCurrent = this._beginLogin(options);
        } catch (error) {
            return { success: false, cancelled: true, error: error.message };
        }
        // A cancelled refresh must not erase the existing session's proof. A
        // mode change still requires this refresh to succeed before submission.
        if (!options.refreshSession) this.premiumAuthToken = null;
        try {
            const response = await this.request('/v1/auth/login', {
                username,
                password,
                existingAuthToken: null,
                keepLoggedIn: true
            }, { isCurrent });
            PandoraAPI.assertCurrent(isCurrent);
            if (response.authToken) {
                // Check subscription: require positive proof of paid status
                const isPaid = this._checkLoginSubscription(response);
                if (!isPaid) {
                    this.premiumAuthToken = null;
                    return {
                        success: false,
                        error: 'Panedora requires a Pandora Premium or Plus subscription. Free-tier accounts are not supported.'
                    };
                }

                // The keychain can prompt or take time. A cancelled attempt must
                // not save credentials or publish a token for a different account.
                try {
                    await config.setCredentials(username, password, isCurrent);
                } catch {
                    console.warn('[API] Signed in but could not save credentials.');
                }
                PandoraAPI.assertCurrent(isCurrent);
                this.authToken = response.authToken;
                this.premiumAuthToken = PandoraAPI.hasPremiumSubscription(response) ? response.authToken : null;
                config.setAuthToken(response.authToken);

                if (response.listenerId) {
                    config.setListenerId(response.listenerId);
                }

                return { success: true, ...response };
            }

            this.premiumAuthToken = null;
            return { success: false, error: 'No auth token received' };
        } catch (error) {
            if (error.cancelled || !isCurrent()) return { success: false, cancelled: true, error: error.message };
            this.premiumAuthToken = null;
            logApiError('Login failed', error);
            const message = PandoraAPI.needsVerification(error) && error.message === 'Invalid request'
                ? 'Pandora is still requiring browser verification. Sign in again to retry the check.'
                : error.message || 'Login failed';
            return { success: false, error: message, status: error.status, errorCode: error.errorCode };
        }
    }

    /**
     * Check subscription status from login response fields.
     * The v1 REST API embeds subscription info in config.branding, config.flags,
     * highQualityStreamingEnabled, adkv.iat, and smartConversionDisabled.
     * Returns true if the account is a paid subscriber (Premium or Plus).
     */
    _checkLoginSubscription(response) {
        const freeSignals = [];
        const paidSignals = [];
        const cfg = response.config || {};
        const flags = cfg.flags || [];
        const adkv = response.adkv || {};

        // --- config.branding: "Pandora" = free, anything else (PandoraPremium, PandoraPlus, etc.) = paid ---
        if (cfg.branding && cfg.branding !== 'Pandora') {
            paidSignals.push('branding=' + cfg.branding);
        } else if (cfg.branding === 'Pandora') {
            freeSignals.push('branding=Pandora');
        }

        // --- config.flags: ad-free flags = paid, ad-supported flags = free ---
        if (flags.includes('onDemand')) paidSignals.push('flag:onDemand');
        if (flags.includes('adFreeSkip')) paidSignals.push('flag:adFreeSkip');
        if (flags.includes('adFreeReplay')) paidSignals.push('flag:adFreeReplay');
        if (flags.includes('highQualityStreamingAvailable')) paidSignals.push('flag:highQualityStreaming');
        if (flags.includes('adSupportedSkip')) freeSignals.push('flag:adSupportedSkip');
        if (flags.includes('adSupportedReplay')) freeSignals.push('flag:adSupportedReplay');

        // --- highQualityStreamingEnabled ---
        if (response.highQualityStreamingEnabled === true) paidSignals.push('highQualityStreaming');
        if (response.highQualityStreamingEnabled === false) freeSignals.push('noHighQualityStreaming');

        // --- adkv.iat: "1" = has interactive ads (free), "0" = no ads (paid) ---
        if (adkv.iat === '0') paidSignals.push('noInteractiveAds');
        if (adkv.iat === '1') freeSignals.push('hasInteractiveAds');

        // --- smartConversionDisabled: true = paid (no upsell needed), false = free ---
        if (response.smartConversionDisabled === true) paidSignals.push('smartConversionDisabled');
        if (response.smartConversionDisabled === false) freeSignals.push('smartConversionEnabled');

        // If we found ANY paid signals, allow (paid overrides any false positives)
        if (paidSignals.length > 0) {
            return true;
        }

        // If we found free signals, block
        if (freeSignals.length > 0) {
            return false;
        }

        // No signals at all — block to be safe
        return false;
    }

    static hasPremiumSubscription(response) {
        const cfg = response?.config || {};
        // Plus and free accounts must not gain Premium modes through ad-free
        // flags, audio quality, or a temporary rewarded-access session.
        if (!response?.authToken || cfg.branding === 'PandoraPlus' || cfg.branding === 'Pandora') return false;
        return cfg.branding === 'PandoraPremium' ||
            (Array.isArray(cfg.flags) && cfg.flags.includes('onDemand'));
    }

    hasPremiumAccess() {
        return !!this.premiumAuthToken && this.premiumAuthToken === this.authToken;
    }

    /**
     * Clear local auth state and logout
     */
    logout() {
        this.sessionGeneration++;
        this.loginGeneration++;
        this.authToken = null;
        this.premiumAuthToken = null;
        this.csrfToken = this.generateCsrfToken();
        return config.clearAll();
    }

    /**
     * Return a complete collection, or null so the caller keeps the last one.
     */
    async getStations() {
        const session = this.sessionGeneration;
        const generation = ++this.stationListGeneration;
        const isCurrent = () => session === this.sessionGeneration && generation === this.stationListGeneration;
        const pageSize = 250;
        const stations = new Map();
        let startIndex = 0;
        let total = null;
        try {
            // Bound requests even if Pandora keeps sending full pages without a total.
            for (let page = 0; page < 100; page++) {
                const response = await this.request('/v1/station/getStations', { pageSize, startIndex }, { isCurrent });
                const rows = response?.stations;
                if (!isCurrent() || !Array.isArray(rows)) return null;
                if (response.totalStations != null) {
                    const value = response.totalStations;
                    const count = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
                    if (!Number.isSafeInteger(count) || count < 0 || (total !== null && count !== total)) return null;
                    total = count;
                }
                const before = stations.size;
                for (const station of rows) {
                    if (!station?.stationId) return null;
                    const id = String(station.stationId);
                    if (!stations.has(id)) stations.set(id, station);
                }
                if (rows.length && stations.size === before) return null;
                if (total === null ? rows.length < pageSize : stations.size >= total) {
                    return [...stations.values()];
                }
                if (!rows.length) return null;
                // Offsets count rows, including overlap between pages.
                startIndex += rows.length;
            }
            return null;
        } catch (error) {
            if (!error?.cancelled) logApiError('Failed to get stations', error);
            return null;
        }
    }

    /**
     * Get the Shuffle (QuickMix) station
     */
    async getShuffleStation() {
        try {
            return await this.request('/v1/station/shuffle', {});
        } catch (error) {
            logApiError('Failed to get shuffle station', error);
            return null;
        }
    }

    /**
     * Create a new station from a seed (artist or track)
     */
    async createStation(musicToken) {
        try {
            const response = await this.request('/v1/station/createStation', {
                musicToken,
                pandoraId: musicToken
            });

            return response;
        } catch (error) {
            logApiError('Failed to create station', error);
            return null;
        }
    }

    // Interactive radio uses its own endpoints. Mode IDs must come from Pandora,
    // including curated/mood modes; a menu position is not a mode ID.
    static parseStationModes(response, premiumAccess = false) {
        const data = response?.result || response;
        if (response?.stat === 'fail' || response?.errorCode ||
            (!Array.isArray(data?.availableModes) && data?.interactiveRadioAvailable !== false)) {
            throw new Error('Invalid station modes response');
        }
        const modeId = value => {
            if (typeof value !== 'number' && !(typeof value === 'string' && /^\d+$/.test(value))) return null;
            const id = Number(value);
            return Number.isSafeInteger(id) && id >= 0 ? id : null;
        };
        const seen = new Set();
        const modes = (data.availableModes || []).flatMap(mode => {
            const id = modeId(mode?.modeId);
            if (id === null || seen.has(id) || typeof mode?.modeName !== 'string' || !mode.modeName.trim()) return [];
            seen.add(id);
            // Artist Only requires Premium even if its restriction flag is omitted.
            const premiumOnly = mode.isPremiumOnly === true || id === 5 || mode.modeName.trim().toLowerCase() === 'artist only';
            return [{
                id,
                name: mode.modeName,
                description: typeof mode.modeDescription === 'string' ? mode.modeDescription : '',
                available: mode.isModeAvailable === true && (!premiumOnly || premiumAccess === true),
                premiumOnly
            }];
        });
        return {
            success: true,
            available: data.interactiveRadioAvailable !== false && modes.length > 0,
            currentModeId: modeId(data.currentModeId),
            modes
        };
    }

    async getStationModes(stationId, options = {}) {
        try {
            const response = await this.request('/v1/interactiveradio/getAvailableModesSimple', { stationId }, options);
            if (PandoraAPI.isStreamConflict(response)) throw response;
            return PandoraAPI.parseStationModes(response, this.hasPremiumAccess());
        } catch (error) {
            return {
                success: false,
                cancelled: error.cancelled === true,
                streamConflict: PandoraAPI.isStreamConflict(error),
                error: 'Could not load station modes. Please try again.'
            };
        }
    }

    async setStationMode(stationId, modeId, options = {}) {
        if (!Number.isSafeInteger(modeId) || modeId < 0) {
            return { success: false, modeRequestSent: false, error: 'Choose a mode offered by this station.' };
        }
        const generation = this.sessionGeneration;
        const background = options.background === true;
        let modeRequestSent = false;
        // A skip cancels speculative reads. After dispatch the write can still
        // land at Pandora, so let the handoff wait for its actual result.
        const isCurrent = () => generation === this.sessionGeneration &&
            ((background && modeRequestSent) || (!options.signal?.aborted && (options.isCurrent?.() ?? true)));
        try {
            // Re-read Pandora's offered modes so a stale menu or direct IPC call
            // cannot select an unavailable mode.
            const offered = await this.getStationModes(stationId, { isCurrent, background, signal: options.signal });
            PandoraAPI.assertCurrent(isCurrent);
            if (!offered.success) return { ...offered, modeRequestSent: false };
            if (background && (offered.currentModeId == null || offered.currentModeId !== options.expectedModeId)) {
                return { ...offered, success: false, modeRequestSent: false, error: 'The station mode changed during preload.' };
            }
            // A mix's preferred mode may have returned since the fallback
            // was picked. Apply the same eligibility checks to the fresh choice.
            if (options.resolveMode) modeId = options.resolveMode(offered);
            const selected = offered.modes.find(mode => mode.id === modeId);
            if (!offered.available || !selected?.available) {
                return { ...offered, success: false, modeRequestSent: false, error: 'Choose a mode available for your station and subscription.' };
            }
            if (options.resolveMode && offered.currentModeId === modeId) return offered;
            // Eligibility is tied to the current verified login and Pandora's
            // fresh station offer. Signing in again here replaces the session
            // that owns the playing stream and can create a self-conflict.
            // Only foreground requests may renew and retry.
            const deadline = background ? AbortSignal.timeout(8000) : undefined;
            const response = await this.request('/v1/interactiveradio/setAndGetAvailableModes', { stationId, modeId }, {
                isCurrent, background, signal: deadline,
                beforeRequest: () => {
                    // Automatic login may have downgraded the account since the
                    // first attempt. Every retry must pass the same Premium gate.
                    if (selected.premiumOnly && !this.hasPremiumAccess()) {
                        throw new Error('This mode requires a verified Pandora Premium subscription.');
                    }
                    // Register a sent change once, even if a foreground request
                    // renews its session. Preloads also require a save hook.
                    if ((background && (deadline.aborted || !options.onModeRequest)) ||
                        (!modeRequestSent && options.onModeRequest?.() === false)) {
                        throw Object.assign(new Error('Mode change cancelled.'), { cancelled: true });
                    }
                    modeRequestSent = true;
                }
            });
            PandoraAPI.assertCurrent(isCurrent);
            if (PandoraAPI.isStreamConflict(response)) throw response;
            const result = PandoraAPI.parseStationModes(response, this.hasPremiumAccess());
            // Pandora can return HTTP 200 while silently keeping the old mode.
            if (!result.available || result.currentModeId !== modeId || !result.modes.some(mode => mode.id === modeId && mode.available)) {
                return { ...result, success: false, error: 'Pandora did not enable that mode. Choose another available mode.' };
            }
            return result;
        } catch (error) {
            return {
                success: false,
                cancelled: error.cancelled === true,
                modeRequestSent,
                streamConflict: PandoraAPI.isStreamConflict(error),
                error: 'Could not confirm the station mode. Please try again.'
            };
        }
    }

    /** Get playlist tracks for a station. */
    static isStreamConflict(value) {
        return value?.errorString === 'STREAM_VIOLATION' ||
            ['SimStreamViolation', 'SimStreamViolationItem'].includes(value?.trackType) ||
            (Array.isArray(value?.tracks) && value.tracks.some(track => PandoraAPI.isStreamConflict(track))) ||
            /SimStreamViolation/.test(value?.message || '');
    }

    async getPlaylist(stationId, isStationStart = false, startingAtTrackId = null, options = {}) {
        try {
            const response = await this.request('/v1/playlist/getFragment', {
                stationId,
                isStationStart,
                fragmentRequestReason: 'Normal',
                audioFormat: 'aacplus',
                startingAtTrackId: startingAtTrackId || null,
                onDemandArtistMessageArtistUidHex: null,
                onDemandArtistMessageIdHex: null
            }, options);
            if (PandoraAPI.isStreamConflict(response)) {
                return { tracks: [], streamConflict: true, error: 'Another device is streaming.' };
            }
            const playlist = { tracks: response.tracks || [], error: response.error || null };
            // Optional metadata on the existing reply is only a hint. Never
            // use it in place of the separate station mode confirmation.
            if (options.inspectModes) playlist.modeHint = response.currentModeId ?? response.modeId;
            return playlist;
        } catch (error) {
            if (PandoraAPI.isStreamConflict(error)) {
                return { tracks: [], streamConflict: true, error: 'Another device is streaming.' };
            }
            if (!options.background) logApiError('Failed to get playlist', error);
            return { tracks: [], error: 'Failed to load playlist. Please try again.' };
        }
    }

    /**
     * Resume normally, or take over only after the user chooses Let me listen.
     */
    async playbackResumed(forceActive = false) {
        try {
            const response = await this.request('/v1/station/playbackResumed', { forceActive: forceActive === true });
            if (PandoraAPI.isStreamConflict(response)) {
                return { success: false, streamConflict: true, error: 'Another device is streaming.' };
            }
            return { success: true };
        } catch (error) {
            return {
                success: false,
                streamConflict: PandoraAPI.isStreamConflict(error),
                error: 'Could not resume Pandora playback. Please try again.'
            };
        }
    }

    /**
     * Add feedback (thumbs up/down)
     */
    async addFeedback(trackToken, isPositive) {
        try {
            const response = await this.request('/v1/station/addFeedback', {
                trackToken,
                isPositive
            });

            return { success: true, feedbackId: response?.feedbackId, ...response };
        } catch (error) {
            logApiError('Failed to add feedback', error);
            return { success: false, error };
        }
    }

    /**
     * Delete feedback (undo thumbs up/down)
     */
    async deleteFeedback(feedbackId, options = {}) {
        try {
            const response = await this.request('/v1/station/deleteFeedback', { feedbackId }, options);
            return { success: !!response && typeof response === 'object' && !Array.isArray(response) &&
                !response.error && !response.errorString && !response.errors?.length && !Number(response.errorCode) &&
                response.stat !== 'fail' && response.status !== 'fail' && !(Number(response.status) >= 400) &&
                (response.success === undefined || response.success === true) };
        } catch {
            return { success: false };
        }
    }

    /**
     * Report track started (for scrobbling/analytics)
     */
    async trackStarted(stationId, trackToken) {
        try {
            await this.request('/v1/station/trackStarted', {
                stationId,
                trackToken
            });
            return true;
        } catch (error) {
            logApiError('Failed to report track started', error);
            return false;
        }
    }

    /**
     * Report playback paused
     */
    async playbackPaused(stationId, trackToken, signal) {
        try {
            await this.request('/v1/station/playbackPaused', {
                stationId,
                trackToken
            }, signal ? { signal, isCurrent: () => !signal.aborted } : undefined);
            return true;
        } catch (error) {
            if (signal?.aborted) return false;
            logApiError('Failed to report pause', error);
            return false;
        }
    }

    /**
     * Get highest resolution artwork from art array
     */
    static getHighResArt(artArray) {
        return PandoraAPI.getArtUrls(artArray)[0] || null;
    }

    static getArtUrls(artArray) {
        if (!Array.isArray(artArray)) return [];
        // Some entries have a size but no URL. Keep other supplied resolutions
        // available if the largest image fails to load.
        const artwork = artArray.filter(art => typeof art?.url === 'string' && art.url.trim());
        artwork.sort((a, b) => (Number(b.size) || 0) - (Number(a.size) || 0));
        return [...new Set(artwork.map(art => art.url.trim()))];
    }

    /**
     * Check if currently authenticated
     */
    isAuthenticated() {
        return this.authToken !== null && this.authToken !== undefined;
    }

    /**
     * Verify the current session has a paid subscription.
     * Re-authenticates with stored credentials to check subscription fields
     * from the login response (the v1 REST API has no standalone subscription endpoint).
     * Returns true if paid, false if free/unknown.
     */
    async verifySubscription() {
        const isCurrent = this._beginLogin({ refreshSession: true });
        this.premiumAuthToken = null;
        try {
            const creds = await config.getCredentials();
            PandoraAPI.assertCurrent(isCurrent);
            if (!creds?.email || !creds?.password) {
                return true; // Can't verify without credentials, allow to avoid lock-out
            }

            const response = await this.request('/v1/auth/login', {
                username: creds.email,
                password: creds.password,
                existingAuthToken: null,
                keepLoggedIn: true
            }, { isCurrent });
            PandoraAPI.assertCurrent(isCurrent);

            if (!response.authToken) {
                return false;
            }

            // Update the auth token (it may have changed)
            this.authToken = response.authToken;
            this.premiumAuthToken = PandoraAPI.hasPremiumSubscription(response) ? response.authToken : null;
            config.setAuthToken(response.authToken);

            return this._checkLoginSubscription(response);
        } catch (e) {
            if (e.cancelled || !isCurrent()) return false;
            logApiError('Subscription re-check failed', e);
            // If we can't verify, allow — better than locking out paying users
            return true;
        }
    }

    /**
     * Restore auth from stored config
     */
    restoreAuth() {
        this.sessionGeneration++;
        this.loginGeneration++;
        this.authToken = config.getAuthToken();
        this.premiumAuthToken = null;
        this.csrfToken = config.getCsrfToken();
        return this.isAuthenticated();
    }

    /**
     * Remove a station
     */
    async removeStation(stationId) {
        try {
            await this.request('/v1/station/removeStation', {
                stationId
            });
            return true;
        } catch (error) {
            logApiError('Failed to remove station', error);
            return false;
        }
    }

    /**
     * Search for songs, artists, and stations
     */
    async search(query) {
        if (!query || query.length < 2) {
            return { songs: [], artists: [], stations: [] };
        }

        if (this.hasPremiumAccess()) {
            try {
                return await this.catalog.search(query);
            } catch (err) {
                if (err?.cancelled) return { songs: [], artists: [], stations: [] };
                // Existing station search still works if catalog search is unavailable.
            }
        }
        try {
            const response = await this.request('/v1/search/fullSearch', {
                query,
                types: ['TR', 'AR', 'SF', 'AL', 'PL'],  // TR=tracks, AR=artists, SF=station, AL=albums, PL=playlists
                listener: null,
                start: 0,
                count: 50  // Request more results to match web
            });

            // Parse results into consistent format
            let items = [];
            if (response.items) {
                items = response.items;
            } else if (response.tracks || response.artists || response.albums || response.stations) {
                // Fallback to old structure if present
                items = [
                    ...(response.tracks || []).map(t => ({ ...t, type: 'song' })),
                    ...(response.artists || []).map(a => ({ ...a, type: 'artist' })),
                    ...(response.albums || []).map(a => ({ ...a, type: 'album' })),
                    ...(response.stations || []).map(s => ({ ...s, type: 'station' }))
                ];
            }

            const results = {
                onDemand: this.hasPremiumAccess(),
                albums: this.hasPremiumAccess() ? items.filter(i => i.type === 'album' || i.type === 'AL').map(a => ({
                    id: a.pandoraId, name: a.name || a.albumTitle, artist: a.artistName,
                    image: PandoraAPI.getHighResArt(a.art || a.albumArt), type: 'album'
                })) : [],
                songs: items.filter(i => i.type === 'song' || i.type === 'TR' || i.type === 'track').map(t => ({
                    id: t.pandoraId || (/^S\d+$/.test(t.musicId) ? 'TR:' + t.musicId.slice(1) : t.musicId),
                    title: t.songTitle || t.name,
                    artist: t.artistName,
                    album: t.albumTitle,
                    image: PandoraAPI.getHighResArt(t.albumArt || t.art),
                    trackToken: t.trackToken,
                    pandoraId: t.pandoraId,
                    type: 'song'
                })),
                artists: items.filter(i => i.type === 'artist' || i.type === 'AR').map(a => ({
                    id: a.pandoraId || a.musicId,
                    name: a.name,
                    image: PandoraAPI.getHighResArt(a.art),
                    listenerCount: a.listenerCount,
                    type: 'artist'
                })),
                stations: items.filter(i => i.type === 'station' || i.type === 'SF' || i.type === 'ST').map(s => ({
                    id: s.stationId || s.pandoraId || s.musicId,
                    stationId: s.stationId,
                    stationFactoryPandoraId: s.stationFactoryPandoraId,
                    pandoraId: s.pandoraId,
                    name: s.name,
                    art: s.art,
                    image: PandoraAPI.getHighResArt(s.art),
                    type: 'station'
                }))
            };

            return results;
        } catch (error) {
            logApiError('Search failed', error);
            return { songs: [], artists: [], stations: [] };
        }
    }
}

module.exports = PandoraAPI;
