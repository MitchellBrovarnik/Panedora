/**
 * Panedora - Configuration Storage
 * Simple file-based storage (no external dependencies)
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Buffer } = require('node:buffer');
const os = require('os');
const { app, safeStorage } = require('electron');

// Storage file path
const getConfigPath = () => {
    const userDataPath = app.getPath('userData');
    return path.join(userDataPath, 'panedora-config.json');
};

// Default config
const defaultConfig = {
    credentials: null,
    authToken: null,
    csrfToken: null,
    listenerId: null
};
const signedOut = { ...defaultConfig, shuffleStation: null };
const signOutMarker = () => getConfigPath() + '.signed-out';

// Match listening history's account key without keeping a login email after sign-out.
function accountKey(email) {
    const account = typeof email === 'string' && email.trim().toLowerCase();
    return account ? crypto.createHash('sha256').update(account).digest('hex') : null;
}

const afterPlaybackChoices = new Set(['stop', 'return', 'radio']);

// Zero means My Station. Only null means there is nothing to restore.
function validReturnMode(id) {
    return Number.isSafeInteger(id) && id >= 0;
}

// The legacy records could belong to different listeners. Never infer
// ownership from whichever login happens to be active during the upgrade.
function migratePlayback(stored, afterPlayback, stationRecency, shuffleReturnModes) {
    const choices = accountKey(afterPlayback?.account);
    const stations = accountKey(stationRecency?.account);
    const profiles = { ...stored.playbackByAccount };
    if (choices && afterPlaybackChoices.has(afterPlayback.choice)) {
        profiles[choices] = { afterPlayback: afterPlayback.choice, ...profiles[choices] };
    }
    const dates = stationRecency?.playedAt;
    if (stations && dates && typeof dates === 'object' && !Array.isArray(dates)) {
        const playedAt = Object.fromEntries(Object.entries(dates).filter(([id, date]) =>
            id && typeof date === 'string' && Number.isFinite(Date.parse(date))));
        profiles[stations] = { playedAt, ...profiles[stations] };
    }
    const owner = accountKey(shuffleReturnModes?.account);
    const modes = shuffleReturnModes?.modes;
    if (owner && modes && typeof modes === 'object' && !Array.isArray(modes)) {
        const valid = Object.entries(modes).filter(([stationId, modeId]) => stationId && validReturnMode(modeId));
        if (valid.length) {
            const returnModes = { ...Object.fromEntries(valid), ...profiles[owner]?.returnModes };
            profiles[owner] = { ...profiles[owner], returnModes };
        }
    }
    stored.playbackByAccount = profiles;
}

// Only back up preferences. Never copy or restore credentials, tokens, device
// identifiers or session records containing the listener's email address.
const preferenceKeys = [
    'defaultHomeLayout', 'whatsNewVersion', 'updateSnooze', 'discordEnabled', 'songNotificationsEnabled',
    'normalizeVolume', 'volume', 'keyboardShortcuts', 'legacyMiniplayer', 'wideMiniBounds',
    'classicMiniBounds', 'tray', 'localMixes', 'playbackByAccount'
];

function preferencesOnly(config) {
    return Object.fromEntries(preferenceKeys.filter(key => Object.hasOwn(config, key)).map(key => [key, config[key]]));
}

// Missing files are normal on a fresh install. A damaged file needs recovery,
// and other I/O errors (including locked files) must block replacement.
function readObject(file) {
    try {
        const value = JSON.parse(fs.readFileSync(file, 'utf8'));
        return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
    } catch (error) {
        if (error.code === 'ENOENT') return undefined;
        if (error instanceof SyntaxError) return null;
        throw error;
    }
}

function readConfig() {
    const file = getConfigPath();
    const data = readObject(file);
    if (!data) {
        const backup = readObject(file + '.bak');
        const settings = preferencesOnly(backup || {});
        if (Object.keys(settings).length) {
            console.warn('[Config] Recovered settings from backup. Please sign in again.');
            return { ...defaultConfig, ...settings };
        }
        if (data === null || backup === null) {
            // Startup writes (including CSRF and volume) cannot replace damaged
            // files. A successful manual login can start a fresh profile only
            // after preserving the originals intact in the same directory.
            if (!pendingChanges?.credentials) {
                profileDamaged = true;
                return null;
            }
            const suffix = '.damaged-' + crypto.randomUUID();
            if (backup !== undefined) fs.renameSync(file + '.bak', file + '.bak' + suffix);
            if (data !== undefined) fs.renameSync(file, file + suffix);
        }
        return { ...defaultConfig, defaultHomeLayout: 'radio' };
    }
    const { localMix, afterPlayback, stationRecency, shuffleReturnModes, ...stored } = data;
    if (afterPlayback || stationRecency || shuffleReturnModes) {
        migratePlayback(stored, afterPlayback, stationRecency, shuffleReturnModes);
    }
    // Migrate the old single mix under its original owner on the next config write.
    const owner = accountKey(localMix?.account);
    if (owner && Array.isArray(localMix.ids)) {
        const { mode, ids, presets, activePreset } = localMix;
        stored.localMixes = { [owner]: { mode, ids, presets, activePreset }, ...stored.localMixes };
    }
    return { ...defaultConfig, ...stored };
}

function replaceFile(file, data) {
    const temp = file + '.' + crypto.randomUUID() + '.tmp';
    try {
        fs.writeFileSync(temp, data, { encoding: 'utf8', mode: 0o600, flag: 'wx', flush: true });
        fs.renameSync(temp, file);
    } catch (error) {
        if (error.code !== 'EEXIST') {
            try { fs.unlinkSync(temp); } catch { /* Already removed or inaccessible. */ }
        }
        throw error;
    }
}

let configCache = null;
let pendingChanges = null;
let lastBackup = null;
let markerId = null;
let profileDamaged = false;
let unsaved = false;
let roundSaveTimer = null;

function writeConfig(config) {
    if (!configCache) return false;
    const file = getConfigPath();
    try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        // Record which sign-out this save supersedes in the same atomic
        // replacement. A locked marker must not clear a later manual login.
        replaceFile(file, JSON.stringify({ ...config, completedSignOut: markerId ?? undefined }, null, 2));
    } catch (error) {
        if (config === configCache) unsaved = true;
        console.error('[Config] Error writing config:', error.code || error.name);
        return false;
    }
    unsaved = false;
    // Any successful profile write includes the latest in-memory round.
    if (roundSaveTimer !== null) {
        clearTimeout(roundSaveTimer);
        roundSaveTimer = null;
    }
    // Only retire a pending sign-out after replacing the old saved login.
    if (markerId !== null) {
        try {
            fs.rmSync(signOutMarker(), { force: true });
            markerId = null;
        } catch (error) {
            console.warn('[Config] Could not remove sign-out marker:', error.code || error.name);
        }
    }
    // A backup failure must not undo a successful save (especially sign-out).
    try {
        const settings = JSON.stringify(preferencesOnly(config));
        if (settings !== lastBackup) {
            replaceFile(file + '.bak', settings);
            lastBackup = settings;
        }
    } catch (error) {
        console.warn('[Config] Could not update settings backup:', error.code || error.name);
    }
    return true;
}

function loadConfig() {
    try {
        // An empty string identifies markers written by the original recovery code.
        markerId = fs.readFileSync(signOutMarker(), 'utf8');
    } catch (error) {
        if (error.code !== 'ENOENT') {
            console.error('[Config] Cannot check pending sign-out:', error.code || error.name);
            return false;
        }
        markerId = null;
    }
    try {
        configCache = readConfig();
    } catch (error) {
        console.error('[Config] Cannot load profile. Saving paused.', error.code || error.name);
        return false;
    }
    if (!configCache) return false;
    profileDamaged = false;
    // A new manual login during recovery takes precedence over the old sign-out.
    if (markerId !== null && markerId !== configCache.completedSignOut) Object.assign(configCache, signedOut);
    if (markerId === null && !pendingChanges) return true;
    Object.assign(configCache, pendingChanges);
    pendingChanges = null;
    return writeConfig(configCache);
}

function getConfig() {
    if (!configCache) loadConfig();
    return configCache || { ...defaultConfig, ...pendingChanges };
}

// Keep session changes such as sign-out effective in memory during an I/O
// failure. Retry the read before saving them over the original settings.
function updateConfig(changes) {
    if (!configCache) {
        pendingChanges = { ...pendingChanges, ...changes };
        return loadConfig();
    }
    return writeConfig(Object.assign(configCache, changes));
}

function setConfig(key, value) {
    return updateConfig({ [key]: value });
}

function playbackPreferences(stored = getConfig()) {
    const key = accountKey(stored.credentials?.email);
    return (key && stored.playbackByAccount?.[key]) || {};
}

function savePlaybackPreferences(changes, stored = getConfig(), { retryOnFailure = false } = {}) {
    const key = accountKey(stored.credentials?.email);
    if (!key) return false;
    const profiles = stored.playbackByAccount;
    const playbackByAccount = { ...profiles, [key]: { ...profiles?.[key], ...changes } };
    if (retryOnFailure) return updateConfig({ playbackByAccount });
    const next = { ...stored, playbackByAccount };
    if (!writeConfig(next)) return false;
    configCache = next;
    return true;
}

// ---------------------------------------------------------------------------
// Encryption helpers
// ---------------------------------------------------------------------------
// Primary: Electron safeStorage (uses OS keychain — Keychain on macOS,
//          DPAPI on Windows, libsecret on Linux).
// Fallback: AES-256-GCM with a key derived from machine-specific values.
//           Not as strong as an OS keychain, but the password is never stored
//           in plain text — opening the config file only shows an encrypted blob.
// ---------------------------------------------------------------------------

// Derive a deterministic 256-bit key from machine-specific values.
// The same machine + OS user will always produce the same key, but copying
// the config file to another machine (or user) makes it useless.
let _appKey = null;
function getAppKey() {
    if (_appKey) return _appKey;
    const material = [
        os.hostname(),
        os.userInfo().username,
        os.homedir(),
        app.getPath('userData')
    ].join('|');
    _appKey = crypto.createHash('sha256').update(material).digest();
    return _appKey;
}

// AES-256-GCM encrypt → returns "iv:authTag:ciphertext" (all hex)
function appEncrypt(str) {
    const key = getAppKey();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    let encrypted = cipher.update(str, 'utf8', 'hex');
    encrypted += cipher.final('hex');
    const tag = cipher.getAuthTag().toString('hex');
    return iv.toString('hex') + ':' + tag + ':' + encrypted;
}

// AES-256-GCM decrypt ← expects "iv:authTag:ciphertext" (all hex)
function appDecrypt(str) {
    const parts = str.split(':');
    if (parts.length !== 3) throw new Error('Invalid encrypted format');
    const key = getAppKey();
    const iv = Buffer.from(parts[0], 'hex');
    const tag = Buffer.from(parts[1], 'hex');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    let decrypted = decipher.update(parts[2], 'hex', 'utf8');
    decrypted += decipher.final('utf8');
    return decrypted;
}

async function encryptString(str) {
    try {
        // Electron's async provider can be available even with Linux basic_text.
        // Keep using Panedora's existing fallback on those installations.
        if (safeStorage.getSelectedStorageBackend?.() !== 'basic_text' &&
            await safeStorage.isAsyncEncryptionAvailable()) {
            const encrypted = await safeStorage.encryptStringAsync(str);
            return 'safe:' + encrypted.toString('base64');
        }
    } catch {
        console.warn('[Config] OS credential storage is unavailable.');
    }
    return 'aes:' + appEncrypt(str);
}

async function decryptString(str) {
    if (str.startsWith('safe:')) {
        // The async reader accepts existing safeStorage bytes. Only a successful
        // login saves a new envelope, including when Electron requests rotation.
        try {
            const { result } = await safeStorage.decryptStringAsync(Buffer.from(str.slice(5), 'base64'));
            return result;
        } catch {
            // A locked keyring can recover on a later launch. Leave the record intact.
            console.warn('[Config] Could not unlock the saved login.');
            return null;
        }
    }

    if (str.startsWith('aes:')) {
        // Encrypted with app-level AES
        try {
            return appDecrypt(str.slice(4));
        } catch (e) {
            console.warn('[Config] App decryption failed:', e.message);
            return null;
        }
    }

    // Older profiles can have an unprefixed password.
    return str;
}

// Keychain calls can finish after another login or sign-out.
let pendingSave = null;

const DEFAULT_VOLUME = 100;

// Whole percent from 0 to 100, or null for anything that is not a finite number.
function clampVolume(value) {
    if (typeof value !== 'number' || !Number.isFinite(value)) return null;
    return Math.min(100, Math.max(0, Math.round(value)));
}

// A window rectangle with whole-number, finite coordinates and a positive size, or null.
function validBounds(bounds) {
    if (!bounds || typeof bounds !== 'object') return null;
    const { x, y, width, height } = bounds;
    if (![x, y, width, height].every(value => typeof value === 'number' && Number.isFinite(value))) return null;
    if (width <= 0 || height <= 0) return null;
    return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
}

function restoredVolume(value) {
    return clampVolume(value) ?? DEFAULT_VOLUME;
}

module.exports = {
    profileDamaged: () => profileDamaged,
    hasUnsavedProfile: () => unsaved || !!pendingChanges,
    // Flush the latest intended profile. Signing in to another account during
    // a write failure supersedes the earlier request to remove the old login.
    flushProfile: () => configCache ? (!unsaved && roundSaveTimer === null) || writeConfig(configCache)
        : !pendingChanges || loadConfig(),

    // Credentials (encrypted at rest)
    getCredentials: async () => {
        // A reload during sign-in must not start a second login for the old account.
        if (pendingSave) await pendingSave;
        const creds = getConfig().credentials;
        if (!creds || pendingSave) return null;
        const current = () => !pendingSave && creds === getConfig().credentials;

        if (creds.passwordEncrypted) {
            const password = await decryptString(creds.passwordEncrypted);
            if (!password || !current()) return null;
            return { email: creds.email, password };
        }

        // Migrate old plain-text "password" field to encrypted format
        if (creds.password) {
            const passwordEncrypted = await encryptString(creds.password);
            if (!current()) return null;
            setConfig('credentials', { email: creds.email, passwordEncrypted });
            return { email: creds.email, password: creds.password };
        }

        return { email: creds.email, password: '' };
    },
    setCredentials: async (email, password, isCurrent = () => true) => {
        const save = encryptString(password);
        pendingSave = save;
        try {
            const passwordEncrypted = await save;
            if (pendingSave !== save || !isCurrent()) return;
            const previous = getConfig().credentials;
            // A transient keyring failure must not downgrade an existing OS-protected login.
            if (passwordEncrypted.startsWith('aes:') && previous?.passwordEncrypted?.startsWith('safe:') &&
                accountKey(previous.email) === accountKey(email)) return;
            setConfig('credentials', { email, passwordEncrypted });
        } finally {
            if (pendingSave === save) pendingSave = null;
        }
    },
    clearCredentials: () => {
        pendingSave = null;
        setConfig('credentials', null);
    },

    // Read before the API initializes a new profile with its first CSRF token.
    hasProfile: () => fs.existsSync(getConfigPath()) || fs.existsSync(getConfigPath() + '.bak'),
    getDefaultHomeLayout: () => getConfig().defaultHomeLayout === 'radio' ? 'radio' : 'classic',
    getWhatsNewVersion: () => getConfig().whatsNewVersion,
    setWhatsNewVersion: version => setConfig('whatsNewVersion', version),

    // Update reminders belong to this installation and survive account sign-out.
    getUpdateSnooze: () => getConfig().updateSnooze || null,
    setUpdateSnooze: value => setConfig('updateSnooze', value),

    // Optional sharing preference belongs to this installation; default is off.
    getDiscordEnabled: () => getConfig().discordEnabled === true,
    setDiscordEnabled: enabled => {
        // A failed opt-in must not start sharing or be silently enabled later.
        // Opting out takes effect immediately even if the profile is locked.
        if (enabled !== true) return setConfig('discordEnabled', false);
        const next = { ...getConfig(), discordEnabled: true };
        if (!writeConfig(next)) return false;
        configCache = next;
        return true;
    },

    // Optional native song notifications; only a successful write updates the cache.
    getSongNotificationsEnabled: () => getConfig().songNotificationsEnabled === true,
    setSongNotificationsEnabled: enabled => {
        if (typeof enabled !== 'boolean') return false;
        const next = { ...getConfig(), songNotificationsEnabled: enabled };
        if (!writeConfig(next)) return false;
        configCache = next;
        return true;
    },

    getNormalizeVolume: () => getConfig().normalizeVolume === true,
    getAfterPlayback: () => {
        const choice = playbackPreferences().afterPlayback;
        return afterPlaybackChoices.has(choice) ? choice : 'stop';
    },
    setAfterPlayback: choice => afterPlaybackChoices.has(choice) && savePlaybackPreferences({ afterPlayback: choice }),
    setNormalizeVolume: enabled => {
        if (typeof enabled !== 'boolean') return false;
        const next = { ...getConfig(), normalizeVolume: enabled };
        if (!writeConfig(next)) return false;
        configCache = next;
        return true;
    },

    // Always remember the last volume, including mute, across restarts and sign-out.
    getVolumeSettings: () => ({ volume: restoredVolume(getConfig().volume) }),
    setVolume: volume => {
        const value = clampVolume(volume);
        return value !== null && setConfig('volume', value);
    },

    getKeyboardShortcuts: () => getConfig().keyboardShortcuts,
    setKeyboardShortcuts: settings => {
        const next = { ...getConfig(), keyboardShortcuts: settings };
        if (!writeConfig(next)) return false;
        configCache = next;
        return true;
    },

    // Optional classic (album-art-first) mini player; default is the wide mini player.
    getLegacyMiniplayer: () => getConfig().legacyMiniplayer === true,
    setLegacyMiniplayer: enabled => setConfig('legacyMiniplayer', enabled === true),

    // Where the classic mini player was last left (position and size). Null until it is moved.
    getWideMiniBounds: () => validBounds(getConfig().wideMiniBounds),
    setWideMiniBounds: bounds => setConfig('wideMiniBounds', validBounds(bounds)),
    getClassicMiniBounds: () => validBounds(getConfig().classicMiniBounds),
    setClassicMiniBounds: bounds => setConfig('classicMiniBounds', validBounds(bounds)),

    // Auth Token (from login response)
    getAuthToken: () => getConfig().authToken,
    setAuthToken: (token) => setConfig('authToken', token),
    clearAuthToken: () => setConfig('authToken', null),

    // CSRF Token (from cookies)
    getCsrfToken: () => getConfig().csrfToken,
    // Every library page checks this cookie. Avoid a synchronous profile
    // replacement for an unchanged token, but retry a failed save.
    setCsrfToken: token => configCache && !unsaved && configCache.csrfToken === token
        ? true : setConfig('csrfToken', token),

    // A stable player identity prevents each catalog selection looking like another device.
    getPlaybackDeviceId: () => {
        if (!getConfig().playbackDeviceId) setConfig('playbackDeviceId', crypto.randomUUID());
        return getConfig().playbackDeviceId;
    },

    // Listener ID (user ID)
    getTrayOptions: () => {
        const options = getConfig().tray || {};
        return { close:options.close === true, minimize:options.minimize === true, startHidden:options.startHidden === true };
    },
    setTrayOptions: changes => {
        // A change can be the first successful read after a locked startup.
        // Merge only the toggled option with the recovered profile.
        const current = getConfig();
        const next = { ...current, tray: { ...current.tray, ...changes } };
        if (!writeConfig(next)) return false;
        configCache = next;
        return true;
    },
    getListenerId: () => getConfig().listenerId,
    setListenerId: (id) => setConfig('listenerId', id),

    // Keep each login's local shuffle preferences independent of the current session.
    getLocalMix: () => {
        const stored = getConfig();
        const key = accountKey(stored.credentials?.email);
        const mix = key && stored.localMixes?.[key];
        if (!Array.isArray(mix?.ids)) return { mode:'pandora', ids:[] };
        return { mode:mix.mode, ids:mix.ids, presets:mix.presets || [], activePreset:mix.activePreset,
            ...(Array.isArray(mix.rounds) ? { rounds: mix.rounds } : {}),
            ...(typeof mix.lastShuffle === 'string' ? { lastShuffle: mix.lastShuffle } : {}),
            ...(mix.tuneMode ? { tuneMode: mix.tuneMode } : {}), ...(mix.smart ? { smart: mix.smart } : {}) };
    },
    setLocalMix: ({ mode, ids, presets, activePreset, tuneMode, smart, lastShuffle, rounds }, onRoundWriteFailure) => {
        const stored = getConfig();
        const key = accountKey(stored.credentials?.email);
        if (!key) return false;
        const mix = { mode, ids, presets, activePreset };
        if (rounds?.length) mix.rounds = rounds;
        if (lastShuffle) mix.lastShuffle = lastShuffle;
        if (mode === 'custom' && tuneMode) mix.tuneMode = tuneMode;
        if (mode === 'custom' && smart) mix.smart = smart;
        const localMixes = { ...stored.localMixes, [key]: mix };
        const next = { ...stored, localMixes };
        // Never make a prepared handoff wait for two flushed file writes.
        // Other settings writes and before-quit already flush the latest cache.
        // The timer carries no profile data across sign-out or account changes.
        if (onRoundWriteFailure && configCache) {
            configCache = next;
            if (roundSaveTimer === null) {
                roundSaveTimer = setTimeout(() => {
                    roundSaveTimer = null;
                    if (!writeConfig(configCache)) onRoundWriteFailure();
                }, 100);
                roundSaveTimer.unref?.();
            }
            return true;
        }
        if (!writeConfig(next)) return false;
        configCache = next;
        return true;
    },
    getShuffleReturnMode: stationId => {
        const modeId = playbackPreferences().returnModes?.[stationId];
        return validReturnMode(modeId) ? modeId : null;
    },
    setShuffleReturnMode: (stationId, modeId) => {
        if (!stationId || (modeId !== null && !validReturnMode(modeId))) return false;
        // The live station can stay tuned after sign-out. Keep its pending
        // restore with this listener's preferences until direct playback.
        const stored = getConfig();
        const modes = { ...playbackPreferences(stored).returnModes, [stationId]: modeId };
        if (modeId === null) delete modes[stationId];
        // New saves must reach disk before changing Pandora. A consumed
        // restore must stay cleared in memory and retry with the next save.
        return savePlaybackPreferences({ returnModes: modes }, stored, { retryOnFailure: modeId === null });
    },
    // Pandora does not always return Shuffle in the regular station collection.
    getRememberedShuffle: () => {
        const stored = getConfig();
        const account = stored.credentials?.email?.trim().toLowerCase();
        const shuffle = stored.shuffleStation;
        if (!account || shuffle?.account !== account || !shuffle.stationId) return null;
        return { stationId: shuffle.stationId, name: 'Shuffle Stations', isShuffle: true, lastPlayed: shuffle.lastPlayed };
    },
    rememberShuffle: (station) => {
        const account = getConfig().credentials?.email?.trim().toLowerCase();
        if (!account || !station?.stationId) return;
        setConfig('shuffleStation', {
            account, stationId: station.stationId,
            lastPlayed: station.lastPlayed || station.lastUpdated || station.dateCreated || null
        });
    },

    // Pandora also reports individual station plays for Custom Shuffle. Use
    // those dates only to fill empty slots on first use. Local choices from
    // older versions take priority, then only explicit picks move to the front.
    homeStationOrder: stations => {
        const stored = getConfig();
        const { homeOrder, playedAt } = playbackPreferences(stored);
        const ids = new Set(stations.map(station => station.id));
        if (!ids.size) return [];
        const time = date => new Date(date || 0).getTime() || 0;
        const previous = Array.isArray(homeOrder) ? homeOrder : [];
        const order = previous.length ? previous.filter(id => ids.delete(id)) :
            [...stations].sort((a, b) => time(playedAt?.[b.id]) - time(playedAt?.[a.id]) ||
                time(b.lastUpdated) - time(a.lastUpdated)).map(station => station.id);
        if (previous.length) order.push(...ids);
        if (order.length !== previous.length || order.some((id, i) => id !== previous[i])) {
            savePlaybackPreferences({ homeOrder: order }, stored, { retryOnFailure: true });
        }
        return order;
    },

    // Pandora can return old play dates immediately after a station selection.
    // Keep only the last play date per station, isolated by account.
    getStationRecency: () => ({ ...playbackPreferences().playedAt }),
    rememberStationPlayed: (stationId, playedAt) => {
        if (!stationId || typeof playedAt !== 'string' || !Number.isFinite(Date.parse(playedAt))) return;
        const stored = getConfig();
        const { homeOrder, playedAt: dates } = playbackPreferences(stored);
        const changes = { playedAt: { ...dates, [stationId]: playedAt } };
        if (Array.isArray(homeOrder)) changes.homeOrder = [stationId, ...homeOrder.filter(id => id !== stationId)];
        savePlaybackPreferences(changes, stored, { retryOnFailure: true });
    },
    forgetStationRecency: stationId => {
        const stored = getConfig();
        const { homeOrder, playedAt: dates } = playbackPreferences(stored);
        const playedAt = { ...dates };
        if (!Object.hasOwn(playedAt, stationId) && !(Array.isArray(homeOrder) && homeOrder.includes(stationId))) return;
        delete playedAt[stationId];
        const changes = { playedAt };
        if (Array.isArray(homeOrder)) changes.homeOrder = homeOrder.filter(id => id !== stationId);
        savePlaybackPreferences(changes, stored, { retryOnFailure: true });
    },

    // Check if logged in
    isLoggedIn: () => {
        const token = getConfig().authToken;
        return token !== null && token !== undefined;
    },

    // Clear only session tokens (keep credentials for auto-relogin on next launch)
    clearTokens: () => {
        setConfig('authToken', null);
        setConfig('csrfToken', null);
    },

    // Keep device settings and each account's local mixes and playback preferences.
    clearAll: () => {
        pendingSave = null;
        for (let attempt = 0; attempt < 2; attempt++) {
            if (updateConfig(signedOut)) return true;
        }
        // The profile itself may be locked while the directory is writable.
        // Suppress auto-login across restarts until we can finish the save.
        try {
            const id = crypto.randomUUID();
            if (markerId === null) fs.writeFileSync(signOutMarker(), id, { flag: 'wx', mode: 0o600, flush: true });
            else replaceFile(signOutMarker(), id);
            markerId = id;
        } catch (error) {
            console.error('[Config] Could not save sign-out marker:', error.code || error.name);
        }
        return false;
    }
};
