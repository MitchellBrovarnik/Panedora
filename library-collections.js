// The collection is separate from station ratings and catalog search. Only
// items in the listener's lists count. Related annotations can include other
// artists and albums and are used solely for metadata about listed IDs.
const types = { artists: 'AR', albums: 'AL', playlists: 'PL', songs: 'TR' };
const size = 40;
const maxPages = 50;
const text = value => typeof value === 'string' && !!value.trim();
const scalar = value => text(value) || Number.isSafeInteger(value);
const number = value => {
    if (typeof value === 'string' && /^\d+$/.test(value)) value = Number(value);
    return Number.isSafeInteger(value) && value >= 0 && value <= 1000000 ? value : null;
};

function summarize(summary, item, annotation, type) {
    if (annotation && typeof annotation === 'object' && !Array.isArray(annotation)) summary.withAnnotation++;
    const meta = annotation || {};
    if (text(item.name) || text(meta.name)) summary.withName++;
    if ([item, meta].some(row => text(row.icon?.artId) || text(row.icon?.artUrl) || text(row.artId) ||
        text(row.thorLayers) || row.art?.length || row.albumArt?.length)) summary.withArtwork++;
    if (scalar(item.addedTime)) summary.withAddedTime++;
    if (type === 'AL') {
        const saved = number(item.collectedTrackCount ?? meta.collectedTrackCount);
        const total = number(meta.trackCount ?? item.trackCount ?? (Array.isArray(meta.tracks) ? meta.tracks.length : null));
        if (!saved || !total || saved > total) summary.trackCoverage.unknown++;
        else if (saved === total) summary.trackCoverage.full++;
        else summary.trackCoverage.partial++;
    }
    if (type === 'PL') {
        const editable = meta.editable ?? item.editable;
        summary.editable[editable === true ? 'yes' : editable === false ? 'no' : 'unknown']++;
        if (number(meta.totalTracks ?? item.totalTracks ?? meta.trackCount ?? item.trackCount) !== null) summary.withTrackCount++;
    }
    if (type === 'TR' && /^AL:\d+$/.test(item.albumPandoraId || meta.albumId)) summary.withAlbumId++;
}

function listing(category, type) {
    const summary = { outcome: 'not checked', reported: null, pages: 0, accepted: 0, duplicates: 0,
        rejected: 0, withAnnotation: 0, withName: 0, withArtwork: 0, withAddedTime: 0 };
    if (type === 'AL') summary.trackCoverage = { full: 0, partial: 0, unknown: 0 };
    if (type === 'PL') Object.assign(summary, { editable: { yes: 0, no: 0, unknown: 0 }, withTrackCount: 0 });
    if (type === 'TR') summary.withAlbumId = 0;
    const ids = new Set();
    let offset = 0, version;
    const playlist = type === 'PL';
    const stage = 'saved' + category[0].toUpperCase() + category.slice(1);

    async function next(read, sameListener) {
        const request = { offset, limit: size, annotationLimit: size,
            sortOrder: playlist ? 'MOST_RECENT_MODIFIED' : type === 'AR' ? 'ALPHA' : 'MOST_RECENT_ADDED' };
        const reply = playlist
            ? await read(stage, '/v6/collections/getSortedPlaylists',
                { request, isRecentModifiedPlaylists: false, allowedTypes: ['TR', 'AM'] })
            : await read(stage, '/v6/collections/getSortedByTypes', { request: { ...request, typePrefixes: [type] } });
        if (!reply) return 'incomplete';
        if (!sameListener(reply)) return 'listener changed';
        if (reply.offset != null && number(reply.offset) !== offset) return 'unexpected offset';
        if (scalar(reply.version)) {
            if (version !== undefined && version !== String(reply.version)) return 'collection changed';
            version = String(reply.version);
        }
        if (reply.totalCount != null) {
            const count = number(reply.totalCount);
            if (count === null || (summary.reported !== null && summary.reported !== count)) return 'unreliable total';
            summary.reported = count;
        }
        // Pandora may omit items for a confirmed empty list.
        const rows = reply.items === undefined && summary.reported === 0 ? [] : reply.items;
        if (!Array.isArray(rows)) return 'missing list';
        summary.pages++;
        const before = ids.size;
        for (const item of rows) {
            const id = item?.pandoraId;
            if (typeof id !== 'string' || !id.startsWith(type + ':') ||
                !(playlist ? /^PL:\d{1,20}(:\d{1,20})?$/ : /^(AR|AL|TR):\d{1,20}$/).test(id)) {
                summary.rejected++;
                continue;
            }
            if (ids.has(id)) { summary.duplicates++; continue; }
            ids.add(id);
            summarize(summary, item, reply.annotations?.[id], type);
        }
        offset += rows.length;
        summary.accepted = ids.size;
        if (summary.reported !== null && ids.size > summary.reported) return 'unreliable total';
        if (ids.size === summary.reported && !summary.rejected) return ids.size ? 'complete' : 'empty';
        if (!rows.length) return summary.reported === null ? 'no total' : 'incomplete';
        if (ids.size === before) return 'no new rows';
        if (summary.reported === null && rows.length < size) return 'no total';
        if (summary.pages >= maxPages) return 'page limit';
        return 'more';
    }
    return { summary, ids, next };
}

async function checkSavedCollections({ read, valid, listenerId }) {
    const lists = {}, summaries = {};
    for (const [category, type] of Object.entries(types)) {
        lists[category] = listing(category, type);
        summaries[category] = lists[category].summary;
    }
    // Compare identity only in memory. Never include it in the report.
    const identity = { listenerId: scalar(listenerId) ? String(listenerId) : null, listenerPandoraId: null };
    function sameListener(reply) {
        for (const key of Object.keys(identity)) {
            if (reply[key] == null) continue;
            if (!scalar(reply[key])) return false;
            identity[key] ??= String(reply[key]);
            if (identity[key] !== String(reply[key])) return false;
        }
        return true;
    }
    // Check one page of every category before following a large list further.
    let pending = Object.values(lists);
    while (pending.length && valid()) {
        for (const list of pending) {
            if (!valid()) break;
            list.summary.outcome = await list.next(read, sameListener);
            if (list.summary.outcome === 'listener changed') return null;
        }
        pending = pending.filter(list => list.summary.outcome === 'more');
    }
    for (const summary of Object.values(summaries)) {
        if (summary.outcome === 'more') summary.outcome = 'incomplete';
    }
    function listed(category, id) {
        const list = lists[category];
        if (list.ids.has(id)) return true;
        return ['complete', 'empty'].includes(list.summary.outcome) ? false : null;
    }
    return { summaries, listed };
}

module.exports = { checkSavedCollections };
