// Local metadata only. Track tokens and stream URLs must never enter IndexedDB.
class ListeningHistory {
    constructor(account, changed, error) {
        this.changed = changed;
        this.error = error;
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
    }

    async write(action) {
        if (this.closed) return;
        const db = await this.db;
        return new Promise((resolve, reject) => {
            const tx = db.transaction('plays', 'readwrite');
            tx.oncomplete = () => resolve();
            tx.onabort = () => reject(tx.error);
            action(tx.objectStore('plays'));
        });
    }

    async prune() {
        if (Number(this.days) > 0) {
            const range = IDBKeyRange.upperBound(Date.now() - Number(this.days) * 86400000, true);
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
        if (!['off','30','90','365','forever'].includes(days)) return;
        if (days === 'off') this.finish();
        localStorage.setItem(this.key, days);
        this.days = days;
        await this.prune();
    }

    async clear() {
        this.active = null;
        await this.write(store => store.clear());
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
            this.active = { token: state.trackToken, row, position, now, saved: -10 };
        }
        const a = this.active;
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
        this.save();
    }

    save() {
        if (!this.active) return;
        const a = this.active;
        a.saved = a.row.seconds;
        const snapshot = { ...a.row, seconds: Math.round(a.saved) };
        this.write(store => store.put(snapshot)).then(() => {
            if (!this.closed && snapshot.seconds === 0) this.changed();
        }).catch(this.error);
    }

    finish() {
        this.save();
        this.active = null;
    }

    async close() {
        this.finish();
        this.closed = true;
        (await this.db).close();
    }
}

function historyMatches(row, query, day, station) {
    return (!query || [row.title, row.artist, row.album].some(value => value.toLowerCase().includes(query))) &&
        (!station || row.station.toLowerCase().includes(station)) &&
        (!day || new Date(row.started).toDateString() === new Date(day + 'T12:00:00').toDateString());
}

function showArchive(history, root) {
    root.innerHTML = `<h1>History</h1>
        <div class="archive-tools">
          <label class="archive-retention">Save on this device <select id="archive-days">
          <option value="off">Off</option><option value="30">30 days</option><option value="90">90 days</option>
          <option value="365">1 year</option><option value="forever">Forever</option></select></label>
          <button class="shortcut-button" id="archive-export" type="button">Export JSON</button>
          <button class="shortcut-button" id="archive-clear" type="button">Clear history</button>
        </div>
        <p class="settings-description">Listening history stays on this device after sign-out. Turning it off stops recording. Shorter retention deletes older entries.</p>
        <div id="archive-tabs"></div>
        <section id="archive-list"><div class="archive-tools">
          <input type="search" placeholder="Song, artist or album" aria-label="Search history">
          <input type="search" placeholder="Station" aria-label="Filter by station">
          <select id="archive-range" aria-label="Filter history by time">
            <option value="all">All time</option>
            <option value="24">Last 24 hours</option>
            <option value="168">Last 7 days</option>
            <option value="720">Last 30 days</option>
            <option value="date" hidden>Specific date</option>
          </select>
          <span class="archive-date-picker">
            <button id="archive-pick-date" class="shortcut-button" type="button" aria-label="Choose a specific date">
              <svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 10h18"/>
              </svg>
              <span id="archive-date-label">Pick a date</span>
            </button>
            <input id="archive-date" type="date" tabindex="-1" aria-hidden="true" max="9999-12-31">
          </span>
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
    const days = find('days'), rows = find('rows'), more = find('more');
    const range = find('range'), date = find('date'), pickDate = find('pick-date'), dateLabel = find('date-label');
    const confirmation = find('confirm');
    let revision = 0, limit = 50;
    const valid = () => !history.closed && root.contains(rows);
    const refresh = async () => {
        if (!valid()) return;
        const current = ++revision;
        const query = search.value.trim().toLowerCase(), filter = station.value.trim().toLowerCase();
        const day = range.value === 'date' ? date.value : '';
        const hours = Number(range.value);
        const cutoff = hours > 0 ? Date.now() - hours * 3600000 : -Infinity;
        const results = [];
        await history.scan(row => {
            if (revision !== current || !valid() || row.started < cutoff) return false;
            if (historyMatches(row, query, day, filter)) results.push(row);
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
    const reload = () => refresh().catch(history.error);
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
    history.changed = reload;
    more.onclick = () => { limit += 50; reload(); };
    for (const input of [search, station]) input.oninput = refilter;
    const updateDateLabel = () => {
        const formatted = date.value && new Date(date.value + 'T12:00:00').toLocaleDateString([], { dateStyle: 'medium' });
        dateLabel.textContent = formatted || 'Pick a date';
        pickDate.setAttribute('aria-label', formatted ? `Choose a specific date, selected ${formatted}` : 'Choose a specific date');
    };
    range.onchange = () => {
        if (range.value !== 'date') {
            date.value = '';
            updateDateLabel();
        }
        refilter();
    };
    pickDate.onclick = () => date.showPicker();
    date.onchange = () => {
        range.value = date.value ? 'date' : 'all';
        updateDateLabel();
        refilter();
    };
    days.value = history.days;
    days.onchange = () => {
        const requested = days.value;
        const apply = () => history.configure(requested).then(reload).catch(history.error).finally(() => {
            days.value = history.days;
        });
        if (Number(requested)) {
            days.value = history.days;
            ask('Change history retention?', `Plays older than ${requested} days will be deleted from this device.`, 'Change retention', apply);
        } else {
            apply();
        }
    };
    find('clear').onclick = () => {
        ask('Clear listening history?', 'This permanently deletes this account’s listening history from this device.',
            'Clear history', () => history.clear().then(reload).catch(history.error));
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
    reload();
}
