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

function historyMatches(row, query, station) {
    return (!query || [row.title, row.artist, row.album].some(value => value.toLowerCase().includes(query))) &&
        (!station || row.station.toLowerCase().includes(station));
}

function showArchive(history, root) {
    const ranges = [[0, 'All time'], [24, 'Last 24 hours'], [168, 'Last 7 days'], [720, 'Last 30 days']];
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
          <div class="archive-range station-mode-picker" id="archive-range-picker">
            <button class="station-mode-select" id="archive-range" type="button" aria-label="Filter history by time, All time"
              aria-haspopup="listbox" aria-expanded="false" aria-controls="archive-range-menu">
              <span id="archive-range-value">All time</span>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
            </button>
            <div class="station-mode-menu" id="archive-range-menu" role="listbox" aria-label="History time range" hidden>
              ${ranges.map(([hours, label]) => `<button class="station-mode-option" type="button" role="option" tabindex="-1"
                value="${hours}" aria-selected="${hours === 0}"><span class="station-mode-option-name">${label}</span>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m5 12 4 4L19 6"/></svg>
              </button>`).join('')}
            </div>
          </div>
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
    const range = find('range'), picker = find('range-picker'), menu = find('range-menu');
    const options = [...menu.querySelectorAll('[role="option"]')];
    let selectedRange = options[0];
    const confirmation = find('confirm');
    let revision = 0, limit = 50;
    const valid = () => !history.closed && root.contains(rows);
    const refresh = async () => {
        if (!valid()) return;
        const current = ++revision;
        const query = search.value.trim().toLowerCase(), filter = station.value.trim().toLowerCase();
        const hours = Number(selectedRange.value);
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
    const setRangeMenuOpen = open => {
        menu.hidden = !open;
        range.setAttribute('aria-expanded', String(open));
        if (open) selectedRange.focus({ preventScroll: true });
    };
    range.onclick = () => setRangeMenuOpen(menu.hidden);
    picker.addEventListener('focusout', event => {
        if (!picker.contains(event.relatedTarget)) setRangeMenuOpen(false);
    });
    picker.onkeydown = event => {
        if (event.key === 'Escape' && !menu.hidden) {
            event.preventDefault();
            event.stopPropagation();
            range.focus();
            setRangeMenuOpen(false);
        } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
            event.preventDefault();
            if (menu.hidden) {
                setRangeMenuOpen(true);
                return;
            }
            const index = options.indexOf(document.activeElement);
            const next = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1
                : (index + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length;
            options[next].focus();
        }
    };
    for (const option of options) {
        option.onclick = () => {
            range.focus();
            setRangeMenuOpen(false);
            if (option === selectedRange) return;
            selectedRange.setAttribute('aria-selected', 'false');
            selectedRange = option;
            selectedRange.setAttribute('aria-selected', 'true');
            const label = option.querySelector('.station-mode-option-name').textContent;
            find('range-value').textContent = label;
            range.setAttribute('aria-label', `Filter history by time, ${label}`);
            refilter();
        };
    }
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
