// One instance per signed-in desktop session. Only the main process can
// choose an account, contact Pandora, or commit imported records to disk.
const { LibraryStore, compareVersions } = require('./library-store');
const { readLibrary, readAlbumOrder, lookupFeedback, changeCollection } = require('./library-reader');

const errors = {
    'rate limited': 'Pandora asked us to wait. Try syncing later.',
    'stream conflict': 'Sync paused because another device is listening. Try again later.',
    'verification required': 'Pandora needs verification. Finish signing in, then sync again.',
    'sign-in required': 'Sign in again to finish syncing.',
    'listener changed': 'The Pandora account changed. Sign in again before syncing.',
    cancelled: 'Sync cancelled. You can sync again in Settings.'
};
const saveWarning = 'Panedora could not save your library on this device.';
const collectionErrors = {
    'access denied': 'Pandora declined this collection change.',
    'conflicting change': 'Pandora replied with a different change. Check your collection before trying again.',
    'rate limited': 'Pandora asked us to wait. Check your collection again later.',
    'service error': 'Pandora is temporarily unavailable. Check your collection again later.',
    timeout: 'Pandora took too long to respond. Check your collection before trying again.',
    'time limit': 'Pandora took too long to update. Check your collection again later.',
    incomplete: 'Pandora returned an incomplete collection. Sync again to check the change.',
    unconfirmed: 'Pandora’s collection still shows the previous state. Check again later.'
};

class LibrarySync {
    constructor({ api, account, directory, listenerId, premium, isShuffleStation, publish,
        onCollectionFailure, read = readLibrary, store = new LibraryStore({ directory, account, premium }) }) {
        this.api = api;
        this.listenerId = listenerId;
        this.premium = premium;
        this.isShuffleStation = isShuffleStation;
        this.publish = publish;
        this.onCollectionFailure = onCollectionFailure;
        this.read = read;
        this.store = store;
        this.albumRequests = new Map();
        this.status = { running: false, loading: true };
    }

    send(withData = false) {
        if (this.closed) return;
        const update = { status: this.status };
        if (withData) update.library = this.store.snapshot();
        this.publish(update);
    }

    async open() {
        try {
            if (await this.store.load() === false) {
                this.status = { error: 'Could not read your library on this device. Restart Panedora to try again.', unavailable: true };
                this.send();
                return;
            }
            if (this.closed) return;
            const library = this.store.snapshot();
            this.status = { running: false };
            this.publish({ status: this.status, library });
            if (!library.attempted) this.start();
            else if (this.premium && this.store.interruptedEdit) this.start({ musicOnly: true });
        } catch {
            this.status = { running: false, error: 'Could not load your saved library. Try syncing again.' };
            this.send();
        }
    }

    start({ musicOnly = false } = {}) {
        if (this.closed || this.status.loading || this.status.unavailable || this.controller || !this.api.isAuthenticated() ||
            this.api.hasPremiumAccess() !== this.premium) return false;
        this.controller = new AbortController();
        this.status = { running: true, stage: 'Starting sync' };
        this.send();
        this.pending = this.run(this.controller, musicOnly);
        return true;
    }

    cancel() {
        if (!this.controller || this.controller.signal.aborted) return false;
        this.controller.abort();
        return true;
    }

    async run(controller, musicOnly) {
        const signal = controller.signal;
        const isCurrent = () => !this.closed && !signal.aborted && this.controller === controller &&
            this.api.isAuthenticated() && this.api.hasPremiumAccess() === this.premium;
        let result, rejected = false;
        try {
            this.store.begin();
            // Persist the one-time attempt even if the app quits mid-import.
            await this.store.flush();
            let stations = 0;
            if (isCurrent()) result = await this.read(this.api, {
                premium: this.premium, listenerId: this.listenerId, isShuffleStation: this.isShuffleStation,
                signal, isCurrent, musicOnly,
                progress: data => {
                    if (!isCurrent()) return;
                    this.status = { running: true, ...data };
                    this.send();
                },
                onStations: ids => { if (isCurrent() && !this.store.prune(ids)) rejected = true; },
                onCollection: (category, rows, version) => {
                    if (!isCurrent()) return;
                    if (!this.store.collection(category, rows, version)) rejected = true;
                    this.send(true);
                },
                onStation: (id, rows) => {
                    if (!isCurrent()) return;
                    if (!this.store.station(id, rows)) rejected = true;
                    // Batch partial snapshots so a large library isn't copied on every request.
                    if (++stations % 5 === 0) this.send(true);
                }
            });
        } catch {
            // Never send a raw API error (or any account identifiers) to the UI.
        }
        if (this.closed) return;
        const complete = isCurrent() && !rejected && result?.complete === true;
        const reason = signal.aborted ? 'cancelled' : result?.reason;
        this.store.finish(complete, musicOnly);
        const saved = await this.store.flush().catch(() => false);
        this.controller = null;
        const error = !saved ? saveWarning : complete ? null :
            errors[reason] || 'Sync incomplete. Try syncing again in Settings.';
        this.status = { running: false, error };
        this.send(true);
    }

    async loadAlbumOrder(id) {
        const current = () => !this.closed && this.premium && this.api.isAuthenticated() &&
            this.api.hasPremiumAccess() && this.store.needsAlbumOrder(id);
        if (!current() || this.albumRequests.has(id) || this.albumCooldown > Date.now()) return;
        const controller = new AbortController();
        this.albumRequests.set(id, controller);
        try {
            const ids = await readAlbumOrder(this.api, id, {
                listenerId: this.listenerId, signal: controller.signal, isCurrent: current
            });
            // Recheck against the latest album after any intervening sync
            // or collection edit. Never replace the current list of songs.
            if (current() && this.store.cacheAlbumOrder(id, ids)) this.send(true);
        } catch (error) {
            // Optional metadata. Leave the collected songs usable offline.
            if (error.message === 'rate limited') this.albumCooldown = Date.now() + 90000;
        } finally {
            this.albumRequests.delete(id);
        }
    }

    async setCollected(id, collected) {
        const failed = { success: false, error: 'Could not confirm the change on Pandora. Sync your library and try again.' };
        const isCurrent = () => !this.closed && !this.status.loading && !this.status.unavailable &&
            this.premium === true && this.api.isAuthenticated() && this.api.hasPremiumAccess();
        if (!isCurrent() || typeof id !== 'string' || typeof collected !== 'boolean' ||
            (!collected && !this.store.hasCollected(id))) return failed;
        if (this.collectionEdit) return { success: false, error: 'Another collection change is still in progress.' };
        // The album and its songs may have arrived after the UI rendered.
        // An album can be partially collected, so only deduplicate songs.
        const song = id.startsWith('TR:');
        if (song && collected && this.store.hasCollected(id)) {
            this.send(true);
            return { success: true, unchanged: true };
        }
        const category = song ? 'songs' : 'albums';
        const initialVersion = this.store.versions[category];
        const matches = () => {
            const item = this.store.collectedItem(id);
            return collected ? !!item && !item.partial : !item;
        };
        let stage = 'Updating collection', requests = 0;
        const fail = reason => {
            // Only internal categories and counts belong in diagnostics.
            this.onCollectionFailure?.({ stage, reason, requests });
            return { success: false, error: collectionErrors[reason] || errors[reason] || failed.error };
        };
        this.collectionEdit = new AbortController();
        try {
            const result = await changeCollection(this.api, { id, collected, listenerId: this.listenerId,
                previousAlbumId: song ? this.store.collectedItem(id)?.albumId : undefined,
                signal: this.collectionEdit.signal, isCurrent,
                progress: update => { stage = update.stage; requests++; },
                onSongConfirmed: () => {
                    if (isCurrent()) this.publish({ status: this.status, confirmedSong: { id, collected } });
                }
            });
            if (!isCurrent()) return failed;
            if (result.reason) {
                // An overlapping sync may have already published a complete,
                // strictly newer list while this read was still in flight.
                if (this.store.versions[category] !== initialVersion &&
                    compareVersions(this.store.versions[category], result.conflictingVersion) > 0 && matches()) {
                    return { success: true };
                }
                return fail(result.reason);
            }
            if (!this.store.applyCollectionChange(result, collected)) return fail('local update failed');
            this.send(true);
            const saved = await this.store.flush().catch(() => false);
            if (!isCurrent()) return failed;
            if (!matches()) return fail('conflicting change');
            if (!saved || this.status.error === saveWarning) {
                this.status = { ...this.status, error: saved ? null : saveWarning };
                this.send();
            }
            if (!saved) return { success: true, warning: 'Updated on Pandora. ' + saveWarning };
            if (result.incomplete || Object.keys(result.lists).length < 3) return { success: true,
                warning: 'Updated on Pandora. Sync your library to refresh the remaining details.' };
            return { success: true };
        } catch {
            return isCurrent() ? fail('local update failed') : failed;
        } finally {
            this.collectionEdit = null;
        }
    }

    // Only the station, recording and sign come from the UI. Resolve the
    // current deletion ID on Pandora, never from a renderer or disk snapshot.
    // The player commits successful edits through rate(), just like History.
    async deleteRemoteRating(stationId, recordingId, positive) {
        const stale = { success: false, error: 'Could not verify this rating on Pandora. Sync your library and try again.' };
        const failed = { success: false, error: 'Could not remove the rating on Pandora. Please try again.' };
        if (this.removal) return { success: false, error: 'Another removal is still in progress.' };
        const sameAccount = () => !this.closed && !this.status.loading && !this.status.unavailable &&
            this.api.isAuthenticated() && this.api.hasPremiumAccess() === this.premium;
        const isCurrent = () => sameAccount() && this.store.hasRating(stationId, recordingId, positive);
        if (!isCurrent()) return stale;
        this.removal = new AbortController();
        const { signal } = this.removal;
        try {
            const result = await lookupFeedback(this.api, { stationId, recordingId, positive,
                listenerId: this.listenerId, isCurrent, signal });
            if (result.feedbackId == null || !isCurrent()) {
                if (result.reason === 'rate limited') return { success: false, error: 'Pandora asked us to wait. Try again later.' };
                if (result.reason === 'listener changed') return { success: false, error: errors[result.reason] };
                return stale;
            }
            // Recheck the rating just before dispatch. After that a sync can
            // see the deletion before Pandora's reply reaches the player.
            const reply = await this.api.deleteFeedback(result.feedbackId, {
                background: true, signal, isCurrent: sameAccount,
                beforeRequest: () => { if (!isCurrent()) throw new Error('Rating changed'); }
            });
            if (reply?.success !== true || !sameAccount()) return failed;
            if (this.store.hasRating(stationId, recordingId, !positive)) {
                this.send(true);
                return { success: true, replacement: !positive };
            }
            return { success: true };
        } catch {
            return failed;
        } finally {
            this.removal = null;
        }
    }

    rate(stationId, track, positive) {
        if (this.closed || !stationId || !track.id) return;
        this.store.rate(String(stationId), track, positive);
        if (!this.status.loading) this.send(true);
        void this.store.flush().then(ok => {
            // A successful flush also saved any earlier pending ratings.
            if (this.closed || (ok && this.status.error !== saveWarning)) return;
            this.status = { ...this.status, error: ok ? null : saveWarning };
            this.send();
        });
    }

    close() {
        this.closed = true;
        for (const request of this.albumRequests.values()) request.abort();
        this.removal?.abort();
        this.collectionEdit?.abort();
        this.cancel();
        return this.store.close({ interruptedEdit: !!this.collectionEdit });
    }
}

module.exports = { LibrarySync };
