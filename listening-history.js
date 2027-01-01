// Local metadata only. Track tokens and stream URLs must never enter IndexedDB.
class ListeningHistory {
    constructor(account, changed, error, onRecent) {
        this.changed = changed;
        this.error = error;
        this.onRecent = onRecent;
        this.recentRevision = 0;
        this.key = 'history-settings-' + account;
        this.days = localStorage.getItem(this.key) || 'off';
        this.db = new Promise((resolve, reject) => {
            const open = indexedDB.open('panedora-history-' + account, 1);
            open.onupgradeneeded = () => {
                const plays = open.result.createObjectStore('plays', { keyPath: 'id' });
                plays.createIndex('started', 'started');
            };
            open.onsuccess = () => resolve(open.result);
            open.onerror = () => reject(open.error);
        });
        this.prune().catch(error);
        this.refreshRecent().catch(error);
    }

    // New plays reach the player directly. Read older plays once per login or
    // when History is enabled, without copying the full archive across IPC.
    async refreshRecent() {
        if (!this.onRecent || this.closed) return;
        const revision = ++this.recentRevision;
        const current = () => !this.closed && revision === this.recentRevision;
        const rows = [];
        if (this.days !== 'off') {
            const now = Date.now();
            // Match the player's Smarter Shuffle window when restoring saved plays.
            const cutoff = now - 12 * 60 * 60 * 1000;
            await this.scan(({ started, catalogId, artist, title }) => {
                if (!current() || started <= cutoff) return false;
                if (!Number.isSafeInteger(started) || started > now) return;
                if (typeof catalogId === 'string' && /^TR:\d{1,20}$/.test(catalogId)) {
                    rows.push({ started, catalogId });
                } else if (typeof artist === 'string' && artist.length <= 512 &&
                    typeof title === 'string' && title.length <= 512 && artist.trim() && title.trim()) {
                    rows.push({ started, artist, title });
                }
                return rows.length < 2000;
            });
        }
        if (current()) await this.onRecent(rows);
    }

    async write(action) {
        const db = await this.db;
        return new Promise((resolve, reject) => {
            const tx = db.transaction('plays', 'readwrite');
            tx.oncomplete = () => resolve();
            tx.onabort = () => reject(tx.error);
            try {
                action(tx.objectStore('plays'));
            } catch (error) {
                tx.abort();
                reject(error);
            }
        });
    }

    async prune() {
        if (this.closed) return;
        if (Number(this.days) > 0) {
            const cutoff = Date.now() - Number(this.days) * 86400000;
            const range = IDBKeyRange.upperBound(cutoff, true);
            // Shortening retention still applies to plays awaiting Undo.
            if (this.undo) {
                this.undo.rows = this.undo.rows.filter(row => row.started >= cutoff);
                if (this.undo.split?.started < cutoff) this.undo.split = null;
                if (!this.undo.rows.length && !this.undo.split) {
                    this.forgetUndo();
                    this.changed({ undo: true });
                }
            }
            await this.write(store => {
                const request = store.index('started').openKeyCursor(range);
                request.onsuccess = () => {
                    const cursor = request.result;
                    if (cursor) { store.delete(cursor.primaryKey); cursor.continue(); }
                };
            });
        }
        this.lastPrune = Date.now();
    }

    async configure(days) {
        if (this.closed || this.edit || !['off','30','90','365','forever'].includes(days)) return;
        const changed = (this.days === 'off') !== (days === 'off');
        if (days === 'off') this.finish();
        localStorage.setItem(this.key, days);
        this.days = days;
        if (changed) await this.refreshRecent();
        await this.prune();
    }

    get undoSeconds() {
        return this.undo ? Math.max(0, Math.ceil((this.undo.until - Date.now()) / 1000)) : 0;
    }

    forgetUndo() {
        if (!this.undo) return;
        clearTimeout(this.undo.timer);
        this.undo = null;
    }

    countdown() {
        const remaining = this.undo.until - Date.now();
        if (remaining <= 0) this.forgetUndo();
        else this.undo.timer = setTimeout(() => this.countdown(), Math.min(1000, remaining));
        // Updating the countdown must not rescan History or move keyboard focus.
        this.changed({ undo: true });
    }

    // The same play can span Clear and Undo. Keep its ID, combine unrounded
    // listening time once and retain the latest rating, even after a track change.
    rejoin(split, play = this.active) {
        if (!split) return;
        split.row.started = split.started;
        split.row.seconds += split.seconds;
        if (play?.row === split.row) {
            play.cleared = false;
            play.saved = -10;
            play.reported = null;
        }
    }

    async clear() {
        if (this.closed || this.edit || this.undoSeconds) return false;
        this.forgetUndo();
        const a = this.active;
        const split = a && !a.cleared ? { row: a.row, started: a.row.started, seconds: a.row.seconds } : null;
        if (split) {
            a.cleared = true;
            a.row.seconds = 0;
            a.saved = -10;
            a.reported = null;
        }
        let request;
        // Snapshot and delete in one transaction. No backup is written to
        // disk and a failed read also rolls back the deletion.
        await this.editArchive(store => {
            request = store.getAll();
            store.clear();
        }, success => {
            if (!success) this.rejoin(split, a);
            else if (!this.closed && (request.result.length || split)) {
                this.undo = { rows: request.result, split, until: Date.now() + 30000 };
                this.countdown();
            }
        });
        if (!this.closed) await this.onRecent?.([]);
        return true;
    }

    async undoClear() {
        if (this.closed || this.edit || !this.undoSeconds) return false;
        const { rows, split } = this.undo;
        await this.editArchive(store => {
            for (const row of rows) {
                if (row.id !== split?.row.id) store.put(row);
            }
            if (split) store.put({ ...split.row, started: split.started,
                seconds: Math.round(split.seconds + split.row.seconds) });
        }, success => {
            if (success) {
                this.rejoin(split);
                this.forgetUndo();
            }
        });
        await this.refreshRecent();
        return true;
    }

    // Playback continues during both transactions. Hold only the plays that
    // need writing and flush their latest values after the outcome is known.
    async editArchive(action, settle) {
        ++this.recentRevision;
        this.deferred = new Set();
        this.edit = this.write(action);
        this.changed({ undo: true });
        let success = false;
        try {
            await this.edit;
            success = true;
        } finally {
            settle(success);
            const deferred = this.deferred;
            this.deferred = this.edit = null;
            for (const play of deferred) this.save(true, play);
            if (!this.closed) this.changed({ list: true, insights: true, undo: true });
        }
    }

    // Traverse in reverse chronological order without loading years of plays
    // into memory. Returning false from visit ends a page early.
    async scan(visit) {
        const db = await this.db;
        if (this.closed) return;
        return new Promise((resolve, reject) => {
            const tx = db.transaction('plays');
            tx.oncomplete = () => resolve();
            tx.onabort = () => reject(tx.error);
            const request = tx.objectStore('plays').index('started').openCursor(null, 'prev');
            request.onsuccess = () => {
                const cursor = request.result;
                if (cursor && !this.closed && visit(cursor.value) !== false) cursor.continue();
            };
        });
    }

    sample(state, position, now = Date.now()) {
        if (this.closed || this.days === 'off' || !state.trackToken || !state.track) return;
        if (now - this.lastPrune > 86400000) {
            this.lastPrune = now;
            this.prune().catch(this.error);
        }
        if (this.active?.token !== state.trackToken) {
            this.finish();
            const row = { id: crypto.randomUUID(), started: now, title: state.track, artist: state.artist || '',
                album: state.album || '', station: state.stationName || 'On demand', feedback: state.feedback || '',
                seconds: 0, duration: Math.round(state.duration || 0) };
            if (typeof state.catalogId === 'string' && /^TR:\d{1,20}$/.test(state.catalogId)) row.catalogId = state.catalogId;
            this.active = { token: state.trackToken, row, position, now, saved: -10 };
        }
        const a = this.active;
        if (a.cleared) {
            a.cleared = false;
            a.row.started = now;
        }
        // Count audible progress, never a seek across minutes of a track.
        const delta = Math.min(position - a.position, (now - a.now) / 1000);
        if (delta > 0 && delta <= 10) a.row.seconds += delta;
        a.position = position;
        a.now = now;
        if (a.row.seconds - a.saved >= 10 || a.row.feedback !== (state.feedback || '')) {
            a.row.feedback = state.feedback || '';
            this.save();
        }
    }

    interrupt() {
        if (this.active) this.active.position = NaN;
        this.save(true);
    }

    save(flush = false, a = this.active) {
        if (!a) return;
        if (this.deferred) {
            this.deferred.add(a);
            return;
        }
        if (a.cleared) return;
        a.saved = a.row.seconds;
        const snapshot = { ...a.row, seconds: Math.round(a.saved) };
        this.write(store => store.put(snapshot)).then(() => {
            // An older checkpoint completing during Clear must not hide
            // the first post-clear update to this same play.
            if (this.closed || this.edit) return;
            // The list only displays new plays and ratings. Recount visible totals
            // at ranking/minute milestones and on pause, not on every checkpoint.
            const previous = a.reported?.seconds ?? 0;
            const list = snapshot.feedback !== a.reported?.feedback;
            const insights = snapshot.seconds > previous && (flush || list ||
                (previous < 10 && snapshot.seconds >= 10) ||
                Math.round(snapshot.seconds / 60) !== Math.round(previous / 60));
            if (!list && !insights) return;
            a.reported = snapshot;
            this.changed({ list, insights });
        }).catch(this.error);
    }

    finish() {
        this.save(true);
        this.active = null;
    }

    async close() {
        this.finish();
        this.closed = true;
        this.forgetUndo();
        if (this.edit) await this.edit.catch(() => {});
        (await this.db).close();
    }
}

function historyMatches(row, query, station) {
    return (!query || [row.title, row.artist, row.album].some(value => value.toLowerCase().includes(query))) &&
        (!station || row.station.toLowerCase().includes(station));
}

function archivePicker(id, label, choices) {
    return themedPicker('archive-' + id, label, choices, 'archive-picker');
}

function showArchive(history, root) {
    const ranges = [[0, 'All time'], [24, 'Last 24 hours'], [168, 'Last 7 days'], [720, 'Last 30 days']];
    const retention = [['off', 'Off'], [30, '30 days'], [90, '90 days'], [365, '1 year'], ['forever', 'Forever']];
    root.innerHTML = `<h1>History</h1>
        <div class="archive-tools">
          <div class="archive-retention">Save on this device ${archivePicker('days', 'Save on this device', retention)}</div>
          <button class="shortcut-button" id="archive-export" type="button">Export JSON</button>
          <button class="shortcut-button" id="archive-clear" type="button">Clear history</button>
          <button class="shortcut-button" id="archive-undo" type="button" hidden aria-label="Undo clear history">Undo <span aria-hidden="true"></span></button>
          <span class="settings-description" id="archive-status" role="status"></span>
        </div>
        <p class="settings-description">Listening history stays on this device after sign-out. Turning it off stops recording. Shorter retention deletes older entries.</p>
        <div id="archive-tabs"></div>
        <section id="archive-list"><div class="archive-tools">
          <input type="search" placeholder="Song, artist or album" aria-label="Search history">
          <input type="search" placeholder="Station" aria-label="Filter by station">
          ${archivePicker('range', 'Filter history by time', ranges)}
          </div>
          <div id="archive-rows"></div>
          <button id="archive-more" class="shortcut-button" type="button" hidden>Show more</button>
        </section>
        <dialog class="stream-dialog" id="archive-confirm" aria-labelledby="archive-confirm-title" aria-describedby="archive-confirm-description">
          <div class="stream-dialog-copy">
            <h2 id="archive-confirm-title"></h2>
            <p id="archive-confirm-description"></p>
          </div>
          <form method="dialog" class="stream-dialog-actions">
            <button class="stream-dialog-secondary" type="submit" value="cancel" autofocus>Cancel</button>
            <button class="station-remove-confirm" id="archive-confirm-action" type="submit" value="confirm"></button>
          </form>
        </dialog>`;
    const find = id => root.querySelector('#archive-' + id);
    const [search, station] = root.querySelectorAll('#archive-list input[type="search"]');
    const range = find('range'), rows = find('rows'), more = find('more');
    const confirmation = find('confirm');
    let revision = 0, limit = 50;
    const valid = () => !history.closed && root.contains(rows);
    const refresh = async () => {
        if (!valid()) return;
        const current = ++revision;
        const query = search.value.trim().toLowerCase(), filter = station.value.trim().toLowerCase();
        const hours = Number(range.value);
        const cutoff = hours > 0 ? Date.now() - hours * 3600000 : -Infinity;
        const results = [];
        await history.scan(row => {
            if (revision !== current || !valid() || row.started < cutoff) return false;
            if (historyMatches(row, query, filter)) results.push(row);
            return results.length <= limit;
        });
        if (revision !== current || !valid()) return;
        more.hidden = results.length <= limit;
        rows.replaceChildren();
        let group;
        for (const row of results.slice(0, limit)) {
            const time = new Date(row.started);
            if (group !== time.toDateString()) {
                group = time.toDateString();
                const heading = document.createElement('h3');
                heading.textContent = group;
                rows.append(heading);
            }
            const item = document.createElement('div');
            item.className = 'archive-row';
            for (const value of [time.toLocaleTimeString([], { hour:'numeric', minute:'2-digit' }), row.title,
                row.artist, row.station, { thumbUp:'Liked', thumbDown:'Disliked' }[row.feedback] || '']) {
                const cell = document.createElement('span');
                cell.textContent = value;
                cell.title = value;
                item.append(cell);
            }
            rows.append(item);
        }
        if (!results.length) rows.textContent = history.days === 'off' ? 'Choose how long to save your plays to start recording.' : 'No plays found.';
    };
    const updateInsights = archiveInsights(history, root, find, valid);
    const reload = () => { updateInsights(); refresh().catch(history.error); };
    const refilter = () => { limit = 50; reload(); };
    let confirmAction;
    const ask = (title, description, label, action) => {
        if (confirmAction) return;
        find('confirm-title').textContent = title;
        find('confirm-description').textContent = description;
        find('confirm-action').textContent = label;
        confirmAction = action;
        confirmation.returnValue = '';
        confirmation.showModal();
    };
    confirmation.onclose = () => {
        const action = confirmAction;
        confirmAction = null;
        if (action && confirmation.returnValue === 'confirm' && valid()) action();
    };
    const clear = find('clear'), undo = find('undo'), status = find('status');
    const updateUndo = () => {
        if (!valid()) return;
        const seconds = history.undoSeconds || 0;
        const busy = !!history.edit;
        const focused = document.activeElement;
        clear.hidden = !!seconds;
        undo.hidden = !seconds;
        clear.disabled = undo.disabled = find('days').disabled = find('export').disabled = busy;
        undo.querySelector('span').textContent = '(' + seconds + 's)';
        const message = busy ? (seconds ? 'Restoring history…' : 'Clearing history…') :
            seconds ? 'History cleared.' : '';
        if (status.textContent !== message) status.textContent = message;
        if (focused === undo && !seconds) clear.focus({ preventScroll: true });
    };
    history.changed = ({ list, insights, undo }) => {
        if (undo || list) updateUndo();
        if (list) refresh().catch(history.error);
        if (insights) updateInsights();
    };
    more.onclick = () => { limit += 50; reload(); };
    for (const input of [search, station]) input.oninput = refilter;
    bindThemedPicker(find('range-picker'), 0, refilter);
    const setRetention = bindThemedPicker(find('days-picker'), history.days, requested => {
        const apply = () => history.configure(requested).then(reload).catch(history.error).finally(() => {
            setRetention(history.days);
        });
        if (Number(requested)) {
            setRetention(history.days);
            ask('Change history retention?', `Plays older than ${requested} days will be deleted from this device.`, 'Change retention', apply);
        } else {
            apply();
        }
    });
    clear.onclick = () => {
        ask('Clear listening history?', 'This clears your plays and statistics on this device. You have 30 seconds to undo. Signing out or quitting ends that window early.',
            'Clear history', () => history.clear().then(() => {
                if (valid() && !undo.hidden) undo.focus({ preventScroll: true });
            }).catch(history.error));
    };
    undo.onclick = () => {
        if (!valid()) return;
        history.undoClear().then(restored => {
            if (!valid()) return;
            updateUndo();
            if (restored) {
                status.textContent = 'History restored.';
                clear.focus({ preventScroll: true });
            }
        }).catch(history.error);
    };
    find('export').onclick = async () => {
        try {
            const records = [];
            await history.scan(row => records.push(row));
            if (!valid()) return;
            const link = document.createElement('a');
            link.download = 'Panedora-history.json';
            link.href = URL.createObjectURL(new Blob([JSON.stringify(records)], { type:'application/json' }));
            link.click();
            setTimeout(() => URL.revokeObjectURL(link.href), 5000);
        } catch { history.error(); }
    };
    updateUndo();
    reload();
}

const RECAP_WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const recapHourLabel = hour => `${String(hour % 24).padStart(2, '0')}:00`;

// One pass over the archive. The aggregate retains counts, not individual plays.
function recap(year) {
    const artists = new Map(), tracks = new Map(), stations = new Map(), first = new Map();
    const hours = Array(24).fill(0);
    const weekdays = Array(7).fill(0);
    let plays = 0, seconds = 0, previous = 0;
    const add = (map, key) => { if (key) map.set(key, (map.get(key) || 0) + 1); };
    const rank = map => [...map].sort((a,b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0,5);
    return {
        visit(row) {
            const date = new Date(row.started), y = date.getFullYear();
            if (year && y === year - 1) previous += row.seconds;
            if (row.artist && row.seconds >= 10) first.set(row.artist, Math.min(first.get(row.artist) ?? y, y));
            if (year && y !== year) return;
            seconds += row.seconds;
            hours[date.getHours()] += row.seconds;
            weekdays[(date.getDay() + 6) % 7] += row.seconds;
            if (row.seconds < 10) return;
            plays++;
            add(artists, row.artist);
            add(tracks, row.title + ' — ' + row.artist);
            add(stations, row.station);
        },
        result() {
            const peak = hours.indexOf(Math.max(...hours));
            const debut = new Map([...artists].filter(([artist]) => first.get(artist) === year));
            return { plays, minutes: Math.round(seconds / 60), previous: Math.round(previous / 60),
                artists: rank(artists), songs: rank(tracks), stations: rank(stations), discovery: rank(debut)[0]?.[0],
                unique: tracks.size, hours, weekdays, peak, personality: peak < 5 || peak >= 22 ? 'Night owl' :
                    peak < 10 ? 'Early bird' : peak < 17 ? 'Daytime listener' : 'Evening listener' };
        }
    };
}

function recapCount(value, noun) {
    return value.toLocaleString() + ' ' + noun + (value === 1 ? '' : 's');
}

function downloadRecap(year, stats) {
    const canvas = document.createElement('canvas');
    canvas.width = 1080;
    canvas.height = 1350;
    const ctx = canvas.getContext('2d');
    const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#9077ff';
    ctx.fillStyle = '#10101b';
    ctx.fillRect(0, 0, 1080, 1350);
    ctx.strokeStyle = accent;
    ctx.lineWidth = 18;
    for (let i = 0; i < 14; i++) {
        ctx.beginPath();
        ctx.arc(970, 140, 50 + i * 34, 0, Math.PI * 2);
        ctx.globalAlpha = .56 - i * .035;
        ctx.stroke();
    }
    ctx.globalAlpha = 1;
    ctx.fillStyle = '#fff';
    function line(text, y, size, weight = 700) {
        ctx.font = weight + ' ' + size + 'px Inter, sans-serif';
        ctx.fillText(text, 74, y, 925);
    }
    line('Panedora    /    Wrapped    ' + year, 116, 38);
    line(stats.minutes.toLocaleString(), 370, 170);
    line(stats.minutes === 1 ? 'minute listened' : 'minutes listened', 431, 48, 400);
    line(stats.personality + '    ·    ' + recapCount(stats.unique, 'different song'), 536, 38);
    let y = 670;
    for (const [label, value] of [['TOP ARTIST', stats.artists[0]?.[0]], ['TOP SONG', stats.songs[0]?.[0]],
        ['MOST PLAYED SOURCE', stats.stations[0]?.[0]], ['TOP NEW ARTIST', stats.discovery]]) {
        if (!value) continue;
        ctx.globalAlpha = .68;
        line(label, y, 26);
        ctx.globalAlpha = 1;
        line(value, y + 66, 52);
        y += 156;
    }
    const link = document.createElement('a');
    link.download = 'Panedora-Wrapped-' + year + '.png';
    link.href = canvas.toDataURL('image/png');
    link.click();
}

function renderRecapBars(chart, values, labels, peak) {
    const peakSeconds = Math.max(1, values[peak]);
    const tooltip = document.createElement('div');
    tooltip.className = 'recap-chart-tooltip';
    tooltip.setAttribute('aria-hidden', 'true');
    tooltip.innerHTML = '<strong></strong><span></span>';
    tooltip.hidden = true;
    const [tooltipLabel, tooltipDuration] = tooltip.children;
    let hovered, focused, active;

    function updateTooltip() {
        const bar = hovered || focused;
        if (bar === active) return;
        active?.removeAttribute('data-highlighted');
        active = bar;
        tooltip.hidden = !bar;
        if (!bar) return;

        bar.setAttribute('data-highlighted', '');
        tooltipLabel.textContent = bar.dataset.period;
        tooltipDuration.textContent = bar.dataset.duration;
        const center = bar.offsetLeft + bar.offsetWidth / 2;
        const half = tooltip.offsetWidth / 2;
        tooltip.style.left = `${Math.max(half, Math.min(center, chart.clientWidth - half))}px`;
        tooltip.style.bottom = `calc(${bar.firstElementChild.style.height} + 8px)`;
    }

    const bars = values.map((seconds, index) => {
        const bar = document.createElement('button');
        bar.type = 'button';
        bar.className = 'recap-bar';
        bar.tabIndex = index === peak ? 0 : -1;
        bar.dataset.period = labels[index];
        const wholeHours = Math.floor(seconds / 3600);
        const minutes = Math.floor(seconds / 60) % 60;
        const remainder = seconds % 60;
        const duration = [wholeHours && `${wholeHours} hr`, minutes && `${minutes} min`,
            remainder && `${remainder} sec`].filter(Boolean).join(' ');
        bar.dataset.duration = duration ? `${duration} listened` : 'No listening';
        bar.setAttribute('aria-label', `${bar.dataset.period}, ${bar.dataset.duration}`);
        const fill = document.createElement('span');
        fill.className = 'recap-bar-fill';
        fill.style.height = `${Math.max(3, 100 * seconds / peakSeconds)}%`;
        bar.append(fill);

        bar.addEventListener('pointerenter', () => { hovered = bar; updateTooltip(); });
        bar.addEventListener('pointerleave', () => { hovered = null; updateTooltip(); });
        bar.addEventListener('pointerdown', () => { focused = null; updateTooltip(); });
        bar.addEventListener('focus', () => {
            if (bar.matches(':focus-visible')) {
                focused = bar;
                updateTooltip();
            }
        });
        bar.addEventListener('blur', () => { focused = null; updateTooltip(); });
        bar.addEventListener('keydown', event => {
            if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
            event.preventDefault();
            const step = event.key === 'ArrowLeft' ? -1 : 1;
            const next = bars[(index + step + values.length) % values.length];
            chart.querySelector('.recap-bar[tabindex="0"]').tabIndex = -1;
            next.tabIndex = 0;
            next.focus();
        });
        return bar;
    });
    chart.replaceChildren(...bars, tooltip);
}

function archiveInsights(history, root, find, valid) {
    const tabs = find('tabs');
    const panel = document.createElement('section');
    panel.id = 'archive-recap';
    root.append(panel);
    const year = new Date().getFullYear();
    const years = Array.from({ length: Math.max(1, year - 2026 + 1) }, (_, offset) => [year - offset, year - offset]);
    tabs.innerHTML = `<div class="archive-views" role="group" aria-label="History views">
        <button type="button" data-view="list">History</button>
        <button type="button" data-view="stats">Statistics</button>
        <button type="button" data-view="wrapped">Wrapped</button>
      </div>${archivePicker('year', 'Recap year', years)}`;
    const views = tabs.querySelectorAll('[data-view]');
    const yearPicker = find('year-picker');
    let active, revision = 0;
    let chartGrouping = 'hour';
    async function display(view, refresh = false) {
        const run = ++revision;
        active = view;
        for (const button of views) button.setAttribute('aria-pressed', String(button.dataset.view === view));
        find('list').hidden = view !== 'list';
        panel.hidden = view === 'list';
        yearPicker.hidden = view !== 'wrapped';
        if (panel.hidden) return;
        if (!refresh) panel.textContent = 'Counting local plays…';
        const target = view === 'wrapped' ? Number(find('year').value) : 0;
        const tally = recap(target);
        await history.scan(row => {
            if (!valid() || revision !== run) return false;
            tally.visit(row);
        });
        if (!valid() || revision !== run) return;
        const data = tally.result();
        if (!data.hours.some(Boolean)) {
            panel.textContent = 'No listening time saved for this period.';
            return;
        }
        // A live recount keeps the same view and button order. Capture focus
        // after the asynchronous scan so we respect any navigation during it.
        const controls = refresh ? [...panel.querySelectorAll('button')] : [];
        const focused = controls.indexOf(document.activeElement);
        const tabStop = controls.findIndex(button => button.matches('.recap-bar[tabindex="0"]'));
        panel.innerHTML = `<div class="recap-hero">
          <p>${target ? 'PANEDORA WRAPPED　/　' + target : 'ALL SAVED HISTORY'}</p>
          <h2>${recapCount(data.minutes, 'minute')}</h2>
          <p>${recapCount(data.plays, 'play')} · ${recapCount(data.unique, 'song')} · ${data.personality}</p>
          ${data.previous ? '<p>' + recapCount(data.previous, 'minute') + ' recorded the previous year</p>' : ''}
          ${target ? '<button class="shortcut-button archive-save-recap" type="button">Save recap as PNG</button>' : ''}</div>
          <div class="recap-chart-header">
            <h3></h3>
            <div class="archive-views" role="group" aria-label="Group listening time by">
              <button type="button" data-grouping="hour">Hour of day</button>
              <button type="button" data-grouping="weekday">Day of week</button>
            </div>
          </div>
          <div class="recap-chart">
            <div class="recap-bars" role="group"></div>
            <div class="recap-weekdays" aria-hidden="true">${RECAP_WEEKDAYS.map(day => `<span>${day.slice(0, 3)}</span>`).join('')}</div>
          </div>
          <div class="recap-lists"></div>
          <p class="settings-description">Only listening saved on this device is included. Plays count toward rankings after 10 seconds. The chart credits listening time to the hour or weekday each song started.${target ? ' A year may be incomplete if you started saving history partway through it, or if older plays expired or were cleared.' : ''}</p>`;
        panel.querySelector('.archive-save-recap')?.addEventListener('click', () => downloadRecap(target, data));
        const chartHeader = panel.querySelector('.recap-chart-header h3');
        const chartLayout = panel.querySelector('.recap-chart');
        const chart = panel.querySelector('.recap-bars');
        const weekdayLabels = panel.querySelector('.recap-weekdays');
        const groupingButtons = panel.querySelectorAll('[data-grouping]');
        const renderChart = () => {
            const byWeekday = chartGrouping === 'weekday';
            const values = byWeekday ? data.weekdays : data.hours;
            const labels = byWeekday ? RECAP_WEEKDAYS : data.hours.map((_, hour) => `${recapHourLabel(hour)}–${recapHourLabel(hour + 1)}`);
            const peak = byWeekday ? values.indexOf(Math.max(...values)) : data.peak;
            const title = byWeekday ? 'Listening by day of week' : 'Listening by hour';
            chartHeader.textContent = `${title} · busiest ${byWeekday ? `on ${labels[peak]}` : `at ${recapHourLabel(peak)}`}`;
            chart.setAttribute('aria-label', title);
            chartLayout.classList.toggle('recap-weekday-chart', byWeekday);
            weekdayLabels.hidden = !byWeekday;
            for (const button of groupingButtons) button.setAttribute('aria-pressed', String(button.dataset.grouping === chartGrouping));
            renderRecapBars(chart, values, labels, peak);
        };
        for (const button of groupingButtons) {
            button.onclick = () => {
                if (chartGrouping === button.dataset.grouping) return;
                chartGrouping = button.dataset.grouping;
                renderChart();
            };
        }
        renderChart();
        for (const [title, list] of [['Artists',data.artists],['Songs',data.songs],['Sources',data.stations]]) {
            const column = document.createElement('section');
            const header = document.createElement('h3');
            header.textContent = title;
            column.append(header);
            for (const [name,count] of list) {
                const line = document.createElement('p');
                line.textContent = count + ' ×　' + name;
                column.append(line);
            }
            panel.querySelector('.recap-lists').append(column);
        }
        if (target && data.discovery) {
            const note = document.createElement('p');
            note.textContent = 'Most-played artist first saved in ' + target + ' · ' + data.discovery;
            panel.querySelector('.recap-hero').append(note);
        }
        if (controls.length) {
            const updated = panel.querySelectorAll('button');
            if (tabStop >= 0) {
                chart.querySelector('.recap-bar[tabindex="0"]').tabIndex = -1;
                updated[tabStop].tabIndex = 0;
            }
            if (focused >= 0) updated[focused].focus({ preventScroll: true });
        }
    }
    const open = view => display(view).catch(history.error);
    for (const button of views) button.onclick = () => open(button.dataset.view);
    bindThemedPicker(yearPicker, year, () => open(active));
    open('list');
    return () => { if (valid() && active !== 'list') display(active, true).catch(history.error); };
}
