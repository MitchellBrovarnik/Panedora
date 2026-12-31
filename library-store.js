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

// A malformed replacement is not proof that an older entry was removed.
// Validate the whole list before touching either the in-memory or disk copy.
function validated(rows, category) {
    if (!Array.isArray(rows)) return null;
    const unique = new Map();
    for (const row of rows) {
        const item = metadata(row, category || 'songs');
        if (!item) return null;
        if (category) {
            if (typeof row.albumId === 'string' && types.albums.test(row.albumId)) item.albumId = row.albumId;
            if (timestamp(row.addedTime)) item.addedTime = row.addedTime;
            if (Number.isSafeInteger(row.trackCount) && row.trackCount >= 0) item.trackCount = row.trackCount;
            if (category === 'albums' && typeof row.partial === 'boolean') item.partial = row.partial;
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
            this.lastSync = timestamp(data.lastSync);
            for (const category of categories) {
                this.saved[category] = validated(data.saved?.[category], category) || [];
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
            output[category] = visible && this.premium ? (this.saved[category] || []).map(item => ({ ...item })) : [];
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

    collection(category, items) {
        if (!this.importing || !this.premium || !categories.includes(category)) return false;
        // An interactive edit already fetched a newer copy during this sync.
        if (this.refreshed.has(category)) return true;
        const rows = validated(items, category);
        if (!rows) return false;
        const edits = this.collectionEdits.get(category);
        this.saved[category] = edits ? [...edits.values()].filter(Boolean)
            .concat(rows.filter(row => !edits.has(row.id))) : rows;
        this.changed();
        return true;
    }

    hasCollected(id) {
        const category = id.startsWith('AL:') ? 'albums' : 'songs';
        return this.saved[category]?.some(row => row.id === id) === true;
    }

    applyCollectionChange({ lists, target, confirmed }, adding) {
        if (this.closed || !this.loaded || this.readFailed || !this.premium) return false;
        const updates = {};
        for (const category of ['songs', 'albums', 'artists']) {
            if (lists[category]) updates[category] = validated(lists[category], category);
        }
        if (!updates[target]) {
            // Never wipe a category on a partial read. Apply just the ID
            // Pandora acknowledged and retain the rest of the cache.
            if (!confirmed) return false;
            const rows = this.saved[target] || [];
            const prior = rows.find(row => row.id === confirmed.id);
            const next = rows.filter(row => row.id !== confirmed.id);
            if (adding) {
                const [row] = validated([confirmed], target) || [];
                if (!row) return false;
                next.unshift({ ...prior, ...row, ...(target === 'albums' ? { partial: false } : {}) });
            }
            this.saved[target] = next;
            // If the first import is still fetching this list, keep the
            // other rows it discovers and override just the confirmed ID.
            if (this.importing && !this.refreshed.has(target)) {
                if (!this.collectionEdits.has(target)) this.collectionEdits.set(target, new Map());
                this.collectionEdits.get(target).set(confirmed.id, adding ? next[0] : null);
            }
        }
        for (const [category, rows] of Object.entries(updates)) {
            if (!rows) continue;
            this.saved[category] = rows;
            if (this.importing) this.refreshed.add(category);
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

    finish(complete) {
        if (!this.importing) return false;
        this.importing = false;
        this.edits.clear();
        this.refreshed.clear();
        this.collectionEdits.clear();
        if (complete === true) this.lastSync = Date.now();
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
                lastSync: this.lastSync, saved: this.saved, stations: Object.fromEntries(this.stations) });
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

    close() {
        if (this.closing) return this.closing;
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

module.exports = { LibraryStore, stationKey, artwork };
