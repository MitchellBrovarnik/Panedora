// LRCLIB lookups stay in the main process. Only the artist and title leave
// Panedora. Compare album and duration here to distinguish recordings.
const normalize = value => String(value || '').normalize('NFKD').toLowerCase()
    .replace(/\p{M}/gu, '').replace(/[^\p{L}\p{N}]+/gu, '');
const leadArtist = value => value.split(/\s+(?:feat\.?|ft\.?|featuring|with)\s+|, | & /i)[0].trim();

// Keep meaningful titles, including parentheticals and live/remix designations.
function baseTitle(title) {
    const suffix = /(?:\s*[(\[]|\s+-\s+)(?:feat\.? |ft\.? |featuring |album version\b|explicit\b|clean\b|(?:\d{4} )?remaster(?:ed)?\b).*$/i;
    return title.replace(suffix, '').replace(/\s+(?:feat\.?|ft\.?|featuring)\s+.+$/i, '').trim() || title;
}

function evaluate(record, song) {
    const title = record?.trackName || record?.name;
    if (!title || !record.artistName || record.instrumental) return null;
    const exactArtist = normalize(record.artistName) === normalize(song.artist);
    const exactTitle = normalize(title) === normalize(song.title);
    if (!exactArtist && normalize(leadArtist(record.artistName)) !== normalize(leadArtist(song.artist))) return null;
    if (!exactTitle && normalize(baseTitle(title)) !== normalize(baseTitle(song.title))) return null;
    const album = song.album && normalize(record.albumName) === normalize(song.album);
    const delta = song.duration > 0 && record.duration > 0 ? Math.abs(song.duration - record.duration) : null;
    // Avoid highlighting the wrong edit or accepting a different collaboration.
    if ((!exactArtist || !exactTitle) && !album && (delta === null || delta > 2)) return null;
    const timed = record.syncedLyrics?.trim();
    const plain = record.plainLyrics?.trim();
    const synced = /\[\d{1,3}:[0-5]\d(?:[.:]\d{1,3})?\]/.test(timed) && (delta === null || delta <= 2);
    const lyrics = synced ? timed : plain;
    if (!lyrics) return null;
    const score = (synced ? 100 : 0) + (delta === null ? 0 : Math.max(0, 6 - delta)) +
        (album ? 4 : 0) + (exactTitle ? 2 : 0) + (exactArtist ? 2 : 0);
    return { lyrics, synced, score };
}

function createLyricsLookup(version, request = fetch) {
    const headers = { 'User-Agent': 'Panedora/' + version + ' (https://panedora.app)' };
    let retryAt = 0;
    const limited = 'Lyrics requests are temporarily limited. Try again later.';
    async function query(endpoint, fields) {
        if (Date.now() < retryAt) throw new Error(limited);
        const url = 'https://lrclib.net/api/' + endpoint + '?' + new URLSearchParams(fields);
        const response = await request(url, { headers, signal: AbortSignal.timeout(10000) });
        if (response.status === 404) return [];
        if (response.status === 429) {
            const delay = Math.max(1, Number(response.headers.get('Retry-After')) || 60);
            retryAt = Date.now() + delay * (1000 + Math.random() * 250);
            throw new Error(limited);
        }
        if (!response.ok) throw new Error('Service unavailable');
        const data = await response.json();
        return Array.isArray(data) ? data : [data];
    }

    return async function lookup(artist, title, album, duration) {
        const missing = { success: false, error: 'Lyrics not found for this track.' };
        if (!artist || !title) return missing;
        const song = { artist, title, album, duration };
        let best;
        const consider = records => {
            for (const record of records) {
                const candidate = evaluate(record, song);
                if (candidate && (!best || candidate.score > best.score)) best = candidate;
            }
        };
        try {
            consider(await query('get', { artist_name: artist, track_name: title }));
            // A successful response can still be empty, untimed or for another edit.
            if (!best?.synced) {
                await new Promise(resolve => setTimeout(resolve, 200));
                consider(await query('search', { artist_name: leadArtist(artist), track_name: baseTitle(title) }));
            }
        } catch (error) {
            if (!best) return { success: false, error: error.message === limited ? limited : 'Could not load lyrics. Try again later.' };
        }
        return best ? { success: true, lyrics: best.lyrics } : missing;
    };
}

module.exports = { createLyricsLookup };
