// Only normalized library metadata belongs here. Never persist Pandora's
// response objects, playback URLs, feedback tokens or login credentials.
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');

const types = {
    artists: /^AR:\d{1,20}$/, albums: /^AL:\d{1,20}$/,
    songs: /^TR:\d{1,20}$/, playlists: /^PL:\d{1,20}(:\d{1,20})?$/
};
const categories = Object.keys(types);
const active = new Map();

function isArtistId(value) {
    return typeof value === 'string' && types.artists.test(value);
}

function stationKey(value) {
    if (Number.isSafeInteger(value) && value >= 0) return String(value);
    return typeof value === 'string' && /^[\w:-]{1,128}$/.test(value) ? value : null;
}

function artwork(value) {
    if (typeof value !== 'string' || !value || value.length > 4096) return null;
    try {
        const url = new URL(value);
        if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return null;
        url.protocol = 'https:';
        url.hash = '';
        // Pandora's playlist collages need their layer and size parameters.
        // Don't retain signed URLs or arbitrary query data from the service.
        const layers = url.hostname === 'dyn-images.p-cdn.com' && url.searchParams.get('l');
        url.search = layers ? '?l=' + encodeURIComponent(layers) + '&w=500&h=500' : '';
        return url.href;
    } catch { return null; }
}

// Compare only numeric Pandora collection revisions. When either is
// missing, keep the existing protection for edits during an import.
function numericVersion(value) {
    if ((typeof value === 'string' || Number.isSafeInteger(value)) && /^\d{1,20}$/.test(value)) return String(value);
}

function compareVersions(a, b) {
    if (!numericVersion(a) || !numericVersion(b)) return 0;
    return Number(BigInt(a) - BigInt(b));
}

function timestamp(value) {
    return Number.isSafeInteger(value) && value > 0 && value <= 8640000000000000 ? value : null;
}

function metadata(row, category) {
    if (typeof row?.id !== 'string' || !types[category].test(row.id)) return null;
    const item = { id: row.id };
    for (const key of ['name', 'artist', 'album']) {
        if (typeof row[key] === 'string' && row[key].trim()) item[key] = row[key].trim().slice(0, 512);
    }
    const image = artwork(row.image);
    if (image) item.image = image;
    if (Number.isFinite(row.duration) && row.duration > 0) item.duration = row.duration;
    return item;
}

// Only cache complete, ordered recording IDs. A collected subset would
// incorrectly renumber a partially saved release starting at track one.
function albumTrackIds(ids, total) {
    if (!Array.isArray(ids) || !ids.length || ids.length > 2000 || (total != null && total !== ids.length)) return;
    if (ids.every(id => typeof id === 'string' && types.songs.test(id))) return ids.slice();
}

// A malformed replacement is not proof that an older entry was removed.
// Validate the whole list before touching either the in-memory or disk copy.
function validated(rows, category, previous, additions) {
    if (!Array.isArray(rows)) return null;
    const unique = new Map();
    const music = category === 'albums' || category === 'songs';
    const prior = music && previous ? new Map(previous.map(row => [row.id, row])) : null;
    const added = additions?.length ? new Map(additions.map(row => [row?.id, row?.artistId])) : null;
    for (const row of rows) {
        const item = metadata(row, category || 'songs');
        if (!item) return null;
        if (category) {
            // A refresh can omit metadata present in the add response or
            // cache. Carry it forward only for the exact recording/release.
            const old = prior?.get(item.id);
            if (music) {
                const artistId = [row.artistId, added?.get(item.id), old?.artistId].find(isArtistId);
                if (artistId) item.artistId = artistId;
            }
            if (typeof row.albumId === 'string' && types.albums.test(row.albumId)) item.albumId = row.albumId;
            if (timestamp(row.addedTime)) item.addedTime = row.addedTime;
            if (Number.isSafeInteger(row.trackCount) && row.trackCount >= 0) item.trackCount = row.trackCount;
            if (category === 'albums') {
                if (typeof row.partial === 'boolean') item.partial = row.partial;
                // Edits and sync both replace this list. Pandora may omit the
                // track list even when only the collected song count changed.
                const ids = albumTrackIds(row.trackIds, item.trackCount) ||
                    albumTrackIds(old?.trackIds, item.trackCount);
                if (ids) item.trackIds = ids;
            }
            unique.set(item.id, item);
        } else {
            if (typeof row.positive !== 'boolean') return null;
            item.positive = row.positive;
            unique.set(item.id + ':' + item.positive, item);
        }
    }
    return [...unique.values()];
}

class LibraryStore {
    constructor({ directory, account, premium }) {
        if (typeof account !== 'string' || !account.trim()) throw new TypeError('A library needs a listener.');
        const key = account.includes('@') ? account.trim().toLowerCase() : account.trim();
        this.owner = createHash('sha256').update(key).digest('hex');
        this.file = path.join(directory, 'library', this.owner + '.json');
        this.premium = premium === true;
        this.saved = {};
        this.stations = new Map();
        this.lastSync = null;
        this.attempted = false;
        this.edits = new Map();
        this.versions = {};
        this.refreshed = new Set();
        this.collectionEdits = new Map();
    }

    load() {
        if (this.closed) return Promise.resolve(false);
        if (this.loading) return this.loading;
        // A rapid sign-out and sign-in can overlap the previous final write.
        // Retire that session before reading this listener's file again.
        const previous = active.get(this.file);
        active.set(this.file, this);
        this.loading = this.restore(previous?.close()).then(() => !this.readFailed);
        return this.loading;
    }

    async restore(previous) {
        await previous;
        try {
            const data = JSON.parse(await fs.readFile(this.file, 'utf8'));
            if (data?.version !== 1 || data.owner !== this.owner) return;
            this.attempted = data.attempted === true;
            this.interruptedEdit = data.interruptedEdit === true;
            this.lastSync = timestamp(data.lastSync);
            for (const category of categories) {
                const rows = validated(data.saved?.[category], category);
                this.saved[category] = rows || [];
                if (rows) this.versions[category] = numericVersion(data.versions?.[category]);
            }
            for (const [id, rows] of Object.entries(data.stations || {})) {
                if (stationKey(id)) this.replace(id, validated(rows) || []);
            }
        } catch (error) {
            // A missing or damaged cache is recoverable. A temporary read
            // error must not cause an unreadable library to be overwritten.
            if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) this.readFailed = true;
        } finally {
            this.loaded = true;
            this.edits.clear();
        }
    }

    snapshot() {
        const visible = !this.closed;
        const output = { lastSync: visible ? this.lastSync : null, attempted: visible && this.attempted };
        for (const category of categories) {
            output[category] = visible && this.premium ? (this.saved[category] || []).map(item =>
                item.trackIds ? { ...item, trackIds: item.trackIds.slice() } : { ...item }) : [];
        }
        const liked = new Map(), disliked = new Map();
        if (visible) {
            for (const [id, rows] of this.stations) {
                for (const row of rows) {
                    const group = row.positive ? liked : disliked;
                    if (!group.has(row.id)) group.set(row.id, { ...row, stationIds: [] });
                    group.get(row.id).stationIds.push(id);
                }
            }
        }
        return { ...output, liked: [...liked.values()], disliked: [...disliked.values()] };
    }

    begin() {
        if (!this.loaded || this.closed || this.importing) return false;
        this.importing = true;
        this.edits.clear();
        if (!this.attempted) {
            this.attempted = true;
            this.changed(true);
        }
        return true;
    }

    collection(category, items, version) {
        if (!this.importing || !this.premium || !categories.includes(category)) return false;
        const order = compareVersions(version, this.versions[category]);
        const pending = this.collectionEdits.get(category);
        // A first import may be the only source for unrelated rows. Overlay
        // edits on that list unless it predates the last complete snapshot.
        if (order < 0 && (!pending || compareVersions(version, pending.baseVersion) < 0)) return true;
        if (this.refreshed.has(category) && order <= 0) return true;
        const rows = validated(items, category, this.saved[category]);
        if (!rows) return false;
        // Pending changes protect against an overlapping import. A newer
        // complete revision already includes or supersedes those changes.
        if (order > 0) this.collectionEdits.delete(category);
        const edits = order > 0 ? null : pending?.rows;
        if (!edits) this.versions[category] = numericVersion(version);
        this.saved[category] = edits ? [...edits.values()].filter(Boolean)
            .concat(rows.filter(row => !edits.has(row.id))) : rows;
        this.changed();
        return true;
    }

    collectedItem(id) {
        const category = id.startsWith('AL:') ? 'albums' : 'songs';
        return this.saved[category]?.find(row => row.id === id);
    }

    hasCollected(id) {
        return !!this.collectedItem(id);
    }

    playlist(id) {
        if (this.closed || !this.premium || !this.loaded || this.readFailed ||
            typeof id !== 'string' || !types.playlists.test(id)) return;
        return this.saved.playlists?.find(item => item.id === id);
    }

    needsAlbumOrder(id) {
        if (this.closed || !this.premium || !this.loaded || this.readFailed || typeof id !== 'string' ||
            !types.albums.test(id)) return false;
        return this.saved.albums?.some(album => album.id === id && !album.trackIds) === true;
    }

    cacheAlbumOrder(id, ids) {
        if (!this.needsAlbumOrder(id)) return false;
        const album = this.saved.albums.find(row => row.id === id);
        const order = albumTrackIds(ids, album.trackCount);
        if (!order) return false;
        album.trackIds = order;
        this.changed(true);
        return true;
    }

    applyCollectionChange({ lists, target, confirmed, tracks, versions, version }, adding) {
        if (this.closed || !this.loaded || this.readFailed || !this.premium) return false;
        if (!lists[target] && !confirmed) return false;
        for (const category of ['songs', 'albums', 'artists']) {
            // While this edit was waiting for other categories, a manual
            // sync may already have delivered a newer copy of this list.
            const revision = versions[category] ?? version;
            if (compareVersions(revision, this.versions[category]) < 0) continue;
            const changes = category === target ? [confirmed] : category === 'songs' ? tracks : null;
            if (lists[category]) {
                const rows = validated(lists[category], category, this.saved[category], adding ? changes : null);
                if (!rows) return false;
                this.saved[category] = rows;
                this.versions[category] = numericVersion(revision);
                this.collectionEdits.delete(category);
                if (this.importing) this.refreshed.add(category);
                continue;
            }
            // A failed list read cannot erase other rows. Keep only changes
            // explicitly confirmed for this ID or tracks on this album.
            if (!changes?.length) continue;
            const rows = validated(changes, category);
            if (!rows) return false;
            const prior = new Map((this.saved[category] || []).map(row => [row.id, row]));
            const edits = new Map();
            for (const row of rows) {
                if (category === 'albums') {
                    row.partial = false;
                    row.trackIds ??= albumTrackIds(prior.get(row.id)?.trackIds, row.trackCount);
                }
                edits.set(row.id, adding ? { ...prior.get(row.id), ...row } : null);
                prior.delete(row.id);
            }
            this.saved[category] = [...edits.values()].filter(Boolean).concat([...prior.values()]);
            if (this.importing && !this.refreshed.has(category)) {
                const pending = this.collectionEdits.get(category) || { baseVersion: this.versions[category], rows: new Map() };
                for (const [id, row] of edits) pending.rows.set(id, row);
                this.collectionEdits.set(category, pending);
            }
            // The write may be the only known revision if its list read failed.
            this.versions[category] = numericVersion(revision) ?? this.versions[category];
        }
        this.changed(true);
        return true;
    }

    // The caller supplies a verified, complete station list. Keep any live
    // changes to stations created after that list was fetched.
    prune(ids) {
        if (!this.importing || !(Array.isArray(ids) || ids instanceof Set)) return false;
        const keep = new Set(Array.from(ids, stationKey));
        if (keep.has(null)) return false;
        for (const id of this.stations.keys()) {
            if (!keep.has(id)) this.replace(id, []);
        }
        this.changed();
        return true;
    }

    station(stationId, ratings) {
        const id = stationKey(stationId);
        if (!this.importing || !id) return false;
        const rows = validated(ratings);
        if (!rows) return false;
        this.replace(id, rows);
        this.changed();
        return true;
    }

    replace(id, rows) {
        const edits = this.edits.get(id);
        if (edits) {
            rows = rows.filter(row => !edits.has(row.id));
            for (const row of edits.values()) if (row) rows.push(row);
        }
        if (rows.length) this.stations.set(id, rows);
        else this.stations.delete(id);
    }

    hasRating(stationId, recordingId, positive) {
        const rows = this.stations.get(stationId);
        // A removal targets exactly one sign on one station. Refuse conflicting
        // cached entries rather than clearing both signs for that recording.
        return !!rows?.some(row => row.id === recordingId && row.positive === positive) &&
            !rows.some(row => row.id === recordingId && row.positive !== positive);
    }

    rate(stationId, track, positive) {
        const id = stationKey(stationId);
        const item = metadata(track, 'songs');
        if (this.closed || !id || !item || (positive !== null && typeof positive !== 'boolean')) return false;
        // Keep explicit removals too. A slow load or station read could
        // otherwise bring an undone thumb straight back into the library.
        if (!this.edits.has(id)) this.edits.set(id, new Map());
        this.edits.get(id).set(item.id, positive === null ? null : { ...item, positive });
        this.replace(id, this.stations.get(id) || []);
        if (this.loaded && !this.importing) this.edits.clear();
        this.changed(true);
        return true;
    }

    finish(complete, musicOnly = false) {
        if (!this.importing) return false;
        this.importing = false;
        this.edits.clear();
        this.refreshed.clear();
        this.collectionEdits.clear();
        if (musicOnly || (complete && this.premium)) this.interruptedEdit = false;
        if (complete === true && !musicOnly) this.lastSync = Date.now();
        this.changed(true);
        return true;
    }

    changed(immediate = false) {
        this.dirty = true;
        // Checkpoint long imports without serializing the whole library
        // for every pair of station requests.
        if (!this.timer || immediate) {
            clearTimeout(this.timer);
            this.timer = setTimeout(() => this.flush(), immediate ? 0 : 10000);
            this.timer.unref?.();
        }
    }

    async write() {
        const temp = this.file + '.' + randomUUID() + '.tmp';
        try {
            const data = JSON.stringify({ version: 1, owner: this.owner, attempted: this.attempted,
                interruptedEdit: this.interruptedEdit || undefined,
                lastSync: this.lastSync, saved: this.saved, versions: this.versions, stations: Object.fromEntries(this.stations) });
            await fs.mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 });
            await fs.writeFile(temp, data, { flag: 'wx', mode: 0o600, flush: true });
            await fs.rename(temp, this.file);
            return true;
        } catch {
            await fs.unlink(temp).catch(() => {});
            this.dirty = true;
            return false;
        }
    }

    async flush() {
        if (this.closing) return this.closing;
        if (!this.loaded) await this.loading;
        clearTimeout(this.timer);
        this.timer = null;
        if (!this.loaded || this.readFailed) return false;
        while (this.writing || this.dirty) {
            if (!this.writing) {
                this.dirty = false;
                this.writing = this.write().finally(() => { this.writing = null; });
            }
            if (!await this.writing) return false;
        }
        return true;
    }

    close({ interruptedEdit = false } = {}) {
        if (this.closing) return this.closing;
        if (interruptedEdit) {
            // The server may have changed the collection before cancellation.
            // Save only a flag on this listener's cache, never a write to retry.
            this.interruptedEdit = true;
            this.dirty = true;
        }
        this.closed = true;
        this.importing = false;
        this.closing = this.flush().finally(() => {
            this.saved = {};
            this.stations.clear();
            this.edits.clear();
            this.collectionEdits.clear();
            if (active.get(this.file) === this) active.delete(this.file);
        });
        return this.closing;
    }
}

module.exports = { LibraryStore, stationKey, artwork, compareVersions, albumTrackIds, isArtistId };
