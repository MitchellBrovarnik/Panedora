// Library owns the tab strip and collection views. The renderer retains the
// shared filter and the existing Stations grid, including pinning and removal.
(() => {
    'use strict';

    const titles = {
        stations: 'Stations', mixes: 'Mixes', liked: 'Liked',
        songs: 'Songs', artists: 'Artists', albums: 'Albums', playlists: 'Playlists'
    };
    const paths = {
        play: 'M6 4v16l14-8Z',
        add: 'M5 12h14M12 5v14',
        undo: 'M9 4 3 10l6 6M3 10h11a6 6 0 0 1 6 6v3',
        edit: 'M15 5l4 4M4 16l13-13a2 2 0 0 1 3 3L7 19l-4 1z',
        shuffle: 'M3 6h2c6 0 8 12 14 12h2m-3-3 3 3-3 3M3 18h2c6 0 8-12 14-12h2m-3-3 3 3-3 3',
        note: 'M9 17V6l11-3v11M9 10l11-3M9 17a3 3 0 1 1-6 0 3 3 0 1 1 6 0M20 14a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
        thumb: 'M3 10h4v11H3zM7 11l4-5 1-4c3 0 4 2 3 5l-1 3h6q2 0 1 4l-1 5q0 2-3 2H7',
        grid: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
        list: 'M4 6h1m4 0h11M4 12h1m4 0h11M4 18h1m4 0h11'
    };
    const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
    const dateFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
    const key = value => String(value ?? '').trim().toLowerCase();
    const title = item => item.name || 'Untitled';
    const count = (n, unit) => n.toLocaleString() + ' ' + unit + (n === 1 ? '' : unit.endsWith('mix') ? 'es' : 's');

    function date(time) {
        const added = new Date(time);
        return time && Number.isFinite(added.getTime()) ? dateFormat.format(added) : '';
    }

    function duration(seconds) {
        const length = Math.floor(seconds);
        return length > 0 && Number.isFinite(length) ? Math.floor(length / 60) + ':' + String(length % 60).padStart(2, '0') : '—';
    }

    function element(tag, className, ...children) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        node.append(...children);
        return node;
    }

    function icon(name) {
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('viewBox', '0 0 24 24');
        svg.setAttribute('aria-hidden', 'true');
        // Static paths only. All collection text goes through Node.append.
        svg.innerHTML = '<path d="' + paths[name] + '"/>';
        if (name === 'play') svg.setAttribute('fill', 'currentColor');
        return svg;
    }

    function art(item) {
        const cover = element('span', 'lv-art', icon('note'));
        if (/^(https:\/\/|data:image\/(png|jpeg|webp|gif);base64,)/i.test(item?.image)) {
            const image = element('img');
            image.alt = '';
            image.loading = 'lazy';
            image.referrerPolicy = 'no-referrer';
            image.onerror = () => image.remove();
            image.src = item.image;
            cover.append(image);
        }
        return cover;
    }

    function button(label, click, className, ...contents) {
        const node = element('button', className, ...contents);
        node.type = 'button';
        node.setAttribute('aria-label', label);
        node.onclick = click;
        return node;
    }

    function action(label, glyph, click, primary = false) {
        return button(label, click, 'lv-action' + (primary ? ' lv-primary' : ''), icon(glyph), label);
    }

    function picker(label, options, value, change) {
        const select = element('select', 'lv-picker');
        select.setAttribute('aria-label', label);
        if (window.HTMLSelectedContentElement) {
            const trigger = element('button', '', element('selectedcontent'));
            trigger.type = 'button';
            select.append(trigger);
        }
        for (const [id, text] of options) select.add(new Option(text, id));
        select.value = value;
        select.onchange = () => change(select.value);
        return select;
    }

    function choices(label, options, value, change) {
        const group = element('div', 'lv-choices');
        group.setAttribute('role', 'group');
        group.setAttribute('aria-label', label);
        for (const [id, text, glyph] of options) {
            const toggle = button(text, () => change(id), '', icon(glyph));
            if (glyph === 'thumb') toggle.append(text);
            toggle.dataset.choice = id;
            toggle.setAttribute('aria-pressed', id === value);
            toggle.title = text;
            group.append(toggle);
        }
        return group;
    }

    // Keep the first render bounded even for listeners with thousands of
    // ratings. Filtering and sorting always operate on the entire collection.
    function appendRows(parent, items, render, pageSize = 80, initial = pageSize) {
        let index = 0;
        function more(limit) {
            const page = items.slice(index, index + limit);
            const fragment = document.createDocumentFragment();
            for (const item of page) fragment.append(render(item));
            parent.dataset.limit = index + limit;
            index += page.length;
            const first = fragment.firstElementChild;
            parent.append(fragment);
            if (index < items.length) {
                const label = 'Show more (' + (items.length - index).toLocaleString() + ' left)';
                const next = button(label, () => {
                    next.remove();
                    const row = more(pageSize);
                    (row.querySelector('button, summary') || row).focus({ preventScroll: true });
                }, 'lv-action lv-more', label);
                parent.append(next);
            }
            return first;
        }
        more(initial);
    }

    function record(items) {
        const cover = element('div', 'lv-sleeve');
        if (!items.length) cover.append(art());
        for (const item of items.slice(0, items.length >= 4 ? 4 : 1)) cover.append(art(item));
        return element('div', 'lv-record', cover);
    }

    function syncText(status, library) {
        if (status.loading) return 'Loading saved library…';
        if (status.running) {
            if (status.retryInSeconds > 0) return 'Sync paused · Retrying in ' + status.retryInSeconds + 's';
            if (status.totalStations > 0 && status.station > 0) {
                return 'Syncing ratings · Station ' + status.station + ' of ' + status.totalStations;
            }
            return 'Syncing library…';
        }
        if (status.error || (library?.attempted && !library.lastSync)) return 'Library sync incomplete. Retry in Settings.';
        return '';
    }

    function mount(root, handlers) {
        const tabs = element('div', 'lv-tabs');
        tabs.setAttribute('role', 'tablist');
        tabs.setAttribute('aria-label', 'Library');
        const statusLine = element('span', 'lv-status');
        statusLine.setAttribute('role', 'status');
        const stationSort = picker('Sort stations', [['name', 'Name A–Z'], ['recent', 'Collected · Newest first'],
            ['oldest', 'Collected · Oldest first']], 'name', () => handlers.sortStations());
        stationSort.id = 'library-station-sort';
        const panel = element('div', 'lv-panel');
        panel.id = 'library-section';
        panel.setAttribute('role', 'tabpanel');
        root.classList.add('library-view');
        root.replaceChildren(element('div', 'lv-nav', tabs, statusLine, stationSort), panel);
        const grid = document.getElementById('library-cards');
        grid?.setAttribute('role', 'tabpanel');
        grid?.setAttribute('aria-labelledby', 'library-tab-stations');

        let data, query, stations, rating = 'liked', station = '', layout = 'grid', bothOnly = false;
        let removal;
        let orderTimer, requestedAlbum;
        let pages;
        const selected = {};
        const sort = { songs: 'recent', playlists: 'recent' };
        let resetPending = false;

        // Explicit tab navigation starts at the root. Back, sidebar returns and
        // background syncs use update() directly and preserve the current view.
        function activate(id) {
            delete selected[id];
            if (id === 'liked') {
                rating = 'liked';
                station = '';
                bothOnly = false;
            }
            if (id === 'stations') stationSort.value = 'name';
            if (id === 'playlists') layout = 'grid';
            if (Object.hasOwn(sort, id)) sort[id] = 'recent';
            resetPending = true;
            handlers.selectTab(id);
        }

        function buildTabs(premium) {
            tabs.replaceChildren();
            for (const id of Object.keys(titles)) {
                if (!premium && !['stations', 'mixes', 'liked'].includes(id)) continue;
                const tab = button(titles[id], () => activate(id), 'lv-tab', titles[id]);
                tab.dataset.tab = id;
                tab.id = 'library-tab-' + id;
                tab.setAttribute('role', 'tab');
                tab.setAttribute('aria-controls', id === 'stations' ? 'library-cards' : panel.id);
                tabs.append(tab);
            }
        }

        tabs.onkeydown = event => {
            if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.shiftKey || event.metaKey) return;
            const buttons = [...tabs.children];
            const i = buttons.indexOf(event.target);
            const dest = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: buttons.length - 1 };
            if (i < 0 || !Object.hasOwn(dest, event.key)) return;
            event.preventDefault();
            const next = buttons[(dest[event.key] + buttons.length) % buttons.length];
            next.focus();
            next.click();
        };

        function empty(text, hint = '') {
            return element('div', 'lv-empty', element('strong', '', text), element('p', '', hint));
        }

        function noItems(unit, filtered) {
            if (filtered) return empty('No matches', 'Try another search or filter.');
            if (data.status.running || data.status.loading) {
                return empty('Loading ' + unit + '…', 'You can keep listening while the library syncs.');
            }
            if (!data.library.lastSync || data.status.error) {
                return empty('No ' + unit + ' loaded', 'Sync your library in Settings to load this list.');
            }
            return empty('No ' + unit + ' yet');
        }

        function rows(parent, items, renderRow, size = 80) {
            appendRows(parent, items, renderRow, size, Math.max(size, pages.get(parent.className) || 0));
        }

        function matches(item) {
            return !query || [item.name, item.artist, item.album].some(value => key(value).includes(query));
        }

        function toolbar(label, ...controls) {
            const bar = element('div', 'lv-toolbar', element('h3', '', label), ...controls);
            panel.append(bar);
            return bar;
        }

        function sortBy(items, unit) {
            const tab = data.tab;
            const options = [['recent', 'Recently added'], ['name', 'Title A–Z']];
            if (tab === 'songs') options.push(['artist', 'Artist A–Z']);
            const field = sort[tab];
            items.sort((a, b) => field === 'recent' ? (b.addedTime || 0) - (a.addedTime || 0)
                : collator.compare(a[field] || '', b[field] || '') || collator.compare(title(a), title(b)));
            return toolbar(count(items.length, unit), picker('Sort ' + tab, options, field, value => {
                sort[tab] = value;
                render();
            }));
        }

        function choose(items, label) {
            const id = item => item.id ?? item.name;
            const current = items.find(item => id(item) === selected[data.tab]) || items[0];
            const bar = toolbar(count(items.length, label));
            if (items.length > 1) bar.append(picker('Choose ' + label, items.map(item =>
                [id(item), [title(item), item.artist].filter(Boolean).join(' · ')]), id(current), value => {
                selected[data.tab] = value;
                render();
            }));
            return { current, bar };
        }

        function matchesMix(item) {
            return matches(item) || item.ids.some(id => key(stations.get(String(id))?.name).includes(query));
        }

        function selectMix(item) {
            selected.mixes = item.name;
            if (!matchesMix(item)) handlers.clearFilter();
        }

        function mixes() {
            const all = data.mixes;
            const items = all.filter(matchesMix);
            const { current, bar } = choose(items, 'saved mix');
            bar.append(action('Pandora Shuffle', 'shuffle', () => handlers.playMix(null)),
                action('New mix', 'add', () => handlers.editMix(null)));
            if (!current) {
                panel.append(all.length ? empty('No matching mixes') : empty('No saved mixes', 'Choose New mix to combine your stations.'));
                return;
            }
            const { ids, name, weights, tuneMode, progress } = current;
            const members = ids.map(id => ({ id, item: stations.get(String(id)), turns: weights?.[id] ?? 1 }))
                .sort((a, b) => b.turns - a.turns);
            const available = members.filter(m => m.item && m.item.canShuffleStation !== false);
            const summary = [count(ids.length, 'station'), weights ? 'Weighted' : 'Even', tuneMode].filter(Boolean);
            const hero = element('div', 'lv-hero', record(available.map(m => m.item)), element('h2', '', name),
                element('p', '', summary.join(' · ')));
            if (progress?.total) {
                const meter = element('progress');
                meter.max = progress.total;
                meter.value = progress.completed;
                meter.setAttribute('aria-label', 'Round progress');
                hero.append(element('div', 'lv-round', 'Round progress', meter, progress.completed + ' / ' + progress.total));
            }
            const resume = current.rememberProgress !== false && progress?.total;
            const play = action(resume ? 'Resume mix' : 'Play mix', 'play', () => handlers.playMix(name), true);
            play.disabled = !available.length;
            hero.append(element('div', 'lv-actions', play, action('Edit mix', 'edit', () => handlers.editMix(name))));
            const list = element('section', 'lv-details', element('h3', '', 'Stations in this mix'));
            rows(list, members, ({ id, item, turns }) => {
                const name = item?.name || 'Unavailable station';
                const row = button('Play ' + name, () => handlers.playStation(id), 'lv-member', art(item),
                    element('span', 'lv-name', name), element('span', '', turns + '×'));
                row.disabled = !item || item.canShuffleStation === false;
                row.dataset.id = id;
                return row;
            });
            panel.append(element('div', 'lv-split', hero, list));
        }

        function sources(song) {
            const ids = song.stationIds || [];
            const first = station || ids[0];
            const name = id => stations.get(String(id))?.name || 'Unavailable station';
            const source = element('div', 'lv-sources');
            if (!first) return source;
            function stationLink(id) {
                if (!stations.has(String(id))) return element('span', '', name(id));
                const play = button('Play station ' + name(id), () => handlers.playStation(id), 'lv-station', name(id));
                play.title = 'Play station · ' + name(id);
                return play;
            }
            if (ids.length === 1) source.append(stationLink(first));
            else {
                const summary = element('summary', '', element('span', 'lv-name', name(first)),
                    element('span', 'lv-badge', '+' + (ids.length - 1)));
                summary.title = 'Show all stations';
                summary.setAttribute('aria-label', 'Stations for ' + title(song));
                source.append(element('details', '', summary, ...ids.map(stationLink)));
            }
            return source;
        }

        function closeRemoval() {
            if (!removal) return;
            const dialog = removal;
            removal = null;
            if (dialog.open) dialog.close();
            dialog.remove();
        }

        // Confirm a single station rating. Keep the dialog outside the list so
        // that incoming sync batches cannot change the selection or reset a save.
        function confirmRemoval(song, direction, label) {
            if (removal || !panel.isConnected || data.tab !== 'liked' || direction !== rating) return;
            const ids = station ? [station] : song.stationIds;
            const name = id => stations.get(String(id))?.name || 'Unavailable station';
            const dialog = element('dialog', 'stream-dialog lv-remove-dialog');
            removal = dialog;
            const heading = element('h2', '', label + '?');
            const track = element('div', 'lv-track', art(song), element('div', '',
                element('strong', '', title(song)), element('small', '', song.artist || '')));
            const copy = element('div', 'stream-dialog-copy', track);
            copy.id = 'lv-remove-copy';
            let select;
            if (ids.length === 1) {
                copy.append(element('p', '', 'Your rating on ', element('strong', '', name(ids[0])),
                    ' will be removed from Pandora and Panedora.'));
            } else {
                copy.append(element('p', '', 'Choose which station to update in Pandora and Panedora. Other stations keep their ratings.'));
                select = picker('Station to update', [['', 'Choose a station'], ...ids.map(id => [id, name(id)])],
                    '', () => { confirm.disabled = !select.value; status.textContent = ''; });
                copy.append(select);
            }
            const status = element('p', 'stream-dialog-status');
            status.setAttribute('role', 'status');
            copy.append(status);
            function dismiss() {
                if (removal !== dialog) return;
                closeRemoval();
                // The original trigger may have been replaced or removed during sync.
                const row = [...panel.querySelectorAll('.lv-row')].find(item => item.dataset.id === song.id);
                (row?.querySelector('.lv-remove') || panel.querySelector('[aria-pressed=true]'))?.focus({ preventScroll: true });
            }
            const cancel = button('Cancel', dismiss, 'stream-dialog-secondary', 'Cancel');
            const confirm = button(label, async () => {
                if (removal !== dialog || !dialog.isConnected || !dialog.open || confirm.disabled) return;
                const stationId = select ? select.value : ids[0];
                if (!data.library[direction]?.some(row => row.id === song.id && row.stationIds?.includes(stationId))) {
                    status.textContent = 'This rating changed. Close this window and check the updated list.';
                    confirm.disabled = true;
                    return;
                }
                cancel.disabled = confirm.disabled = true;
                if (select) select.disabled = true;
                status.textContent = 'Removing rating…';
                let result;
                try {
                    result = await handlers.removeRating({ stationId, recordingId: song.id, positive: direction === 'liked' });
                } catch {
                    // Only surface the safe message returned by the main process.
                }
                if (removal !== dialog) return;
                if (result?.success) return dismiss();
                status.textContent = result?.error || 'Could not remove your rating. Try again.';
                cancel.disabled = confirm.disabled = false;
                if (select) select.disabled = false;
                cancel.focus();
            }, 'stream-dialog-primary', label);
            confirm.disabled = !!select;
            dialog.setAttribute('aria-label', label + '?');
            dialog.setAttribute('aria-describedby', copy.id);
            dialog.append(heading, copy, element('div', 'stream-dialog-actions', cancel, confirm));
            dialog.oncancel = event => { if (cancel.disabled) event.preventDefault(); };
            dialog.onclose = dismiss;
            root.append(dialog);
            dialog.showModal();
            (select || cancel).focus();
        }

        let playingId;
        function markPlaying(row) {
            const active = row.dataset.id === playingId;
            row.classList.toggle('is-current', active);
            const target = row.querySelector('.lv-play') || row;
            if (active) target.setAttribute('aria-current', 'true');
            else target.removeAttribute('aria-current');
        }

        // A track or queue transition shouldn't redraw the list, move focus
        // or change the user's scroll position while browsing the album.
        function syncPlaying(id) {
            if (id === playingId) return;
            playingId = id;
            panel.querySelectorAll('.lv-songs .lv-row[data-id]').forEach(markPlaying);
        }

        function songList(items, mode = 'compact', positions) {
            const list = element('div', 'lv-songs lv-' + mode);
            if (mode !== 'compact') {
                const label = mode === 'collected' ? 'Date added' : rating === 'liked' ? 'Liked on' : 'Disliked on';
                list.append(element('div', 'lv-row lv-head', element('span', '', 'Title'),
                    element('span', 'lv-album', 'Album'), element('span', 'lv-meta', label), element('span', 'lv-time', 'Time')));
            }
            rows(list, items, song => {
                const number = positions?.get(song.id);
                const cover = positions?.size ? element('span', 'lv-art lv-track-number', number ?? '—') : art(song);
                const name = title(song);
                const track = element('span', 'lv-track', cover,
                    element('span', 'lv-name', element('strong', '', name), element('small', '', song.artist || '')));
                const row = element('div', 'lv-row');
                row.dataset.id = song.id;
                if (data.premium) {
                    const overlay = icon('play');
                    overlay.classList.add('lv-overlay');
                    cover.append(overlay);
                    const play = button('Play ' + name, () => handlers.playSong(song), 'lv-play', track);
                    if (number) play.setAttribute('aria-description', 'Track ' + number);
                    row.append(play);
                } else row.append(track);
                if (mode !== 'compact') {
                    const album = element('span', 'lv-album lv-name', song.album || '—');
                    album.title = song.album || '';
                    row.append(album, mode === 'feedback' ? sources(song) : element('span', 'lv-meta', date(song.addedTime) || '—'));
                }
                row.append(element('span', 'lv-time', duration(song.duration)));
                if (data.premium) {
                    const actions = element('div', 'lv-song-actions');
                    const queue = handlers.queueButton?.(song);
                    if (queue) {
                        queue.classList.add('lv-queue');
                        actions.append(queue);
                    }
                    const collect = handlers.collectionButton?.(song);
                    if (collect) actions.append(collect);
                    row.append(actions);
                }
                if (mode === 'feedback') {
                    const direction = rating;
                    const label = direction === 'liked' ? 'Remove like' : 'Remove dislike';
                    const remove = button(label + ' for ' + name, () => confirmRemoval(song, direction, label),
                        'lv-remove', icon('undo'), element('span', '', label));
                    remove.title = label;
                    remove.setAttribute('aria-haspopup', 'dialog');
                    remove.disabled = !song.stationIds?.length;
                    row.append(remove);
                }
                if (playingId === song.id) markPlaying(row);
                return row;
            });
            return list;
        }

        function feedback() {
            const { liked = [], disliked = [] } = data.library;
            // Compare recording IDs, not names. Different stations can have
            // opposite feedback for the same song.
            const down = new Set(disliked.map(item => item.id));
            const both = new Set(liked.filter(item => down.has(item.id)).map(item => item.id));
            if (!both.size) bothOnly = false;
            const ids = new Set([...liked, ...disliked].flatMap(item => item.stationIds || []));
            // Don't jump to all stations when the listener removes the last
            // rating matching a station they explicitly filtered by.
            if (station && stations.has(station)) ids.add(station);
            if (!ids.has(station)) station = '';
            const names = [...ids].map(id => [id, stations.get(String(id))?.name || 'Unavailable station'])
                .sort((a, b) => collator.compare(a[1], b[1]));
            const filter = item => (!bothOnly || both.has(item.id)) && (!station || item.stationIds?.includes(station)) && (matches(item)
                || item.stationIds?.some(id => key(stations.get(String(id))?.name).includes(query)));
            const rows = { liked: liked.filter(filter), disliked: disliked.filter(filter) };
            const toggles = choices('Ratings', [['liked', 'Liked ' + rows.liked.length, 'thumb'],
                ['disliked', 'Disliked ' + rows.disliked.length, 'thumb']], rating, value => {
                rating = value;
                render();
            });
            const select = picker('Filter ratings by station', [['', 'All stations'], ...names], station, value => {
                station = value;
                render();
            });
            const bar = element('div', 'lv-toolbar', toggles, select);
            if (both.size) {
                const label = 'Rated both ways · ' + both.size;
                const toggle = button(label, () => {
                    bothOnly = !bothOnly;
                    render();
                }, 'lv-action' + (bothOnly ? ' lv-primary' : ''), label);
                toggle.title = 'Only show recordings with both a thumbs up and a thumbs down. Switch between Liked and Disliked to compare stations.';
                toggle.setAttribute('aria-pressed', bothOnly);
                bar.append(toggle);
            }
            panel.append(bar);
            const items = rows[rating];
            if (!items.length) {
                panel.append(noItems(rating + ' songs', station || (query && data.library[rating]?.length)));
                return;
            }
            const votes = items.flatMap(item => station ? [station] : item.stationIds || []);
            const sentiment = rating === 'liked' ? 'up' : 'down';
            const label = count(votes.length, 'thumb') + ' ' + sentiment + ' across ' + count(new Set(votes).size, 'station');
            items.sort((a, b) => collator.compare(title(a), title(b)));
            panel.append(element('p', 'lv-votes', label), songList(items, 'feedback'));
        }

        function artistView(items, preferred = selected.artists) {
            const current = items.find(item => item.id === preferred) || items[0];
            const list = element('div', 'lv-artists', element('h3', '', count(items.length, 'artist')));
            for (const artist of items) {
                const link = button(title(artist), () => {
                    selected.artists = artist.id;
                    render();
                }, 'lv-member', art(artist), element('span', 'lv-name', title(artist)));
                link.setAttribute('aria-pressed', artist === current);
                link.dataset.id = artist.id;
                list.append(link);
            }
            // Older caches and some Pandora rows have only a display name.
            // Check the whole library, including categories mid-refresh, so
            // a filter or partial sync cannot make an ambiguous name unique.
            const name = key(current.name);
            const uniqueName = name && !data.library.artists.some(a => a.id !== current.id && key(a.name) === name) &&
                ![data.library.songs, data.library.albums].some(rows => rows?.some(item =>
                    item.artistId && item.artistId !== current.id && key(item.artist) === name));
            const byArtist = item => item.artistId ? item.artistId === current.id : uniqueName && key(item.artist) === name;
            const songs = (data.library.songs || []).filter(byArtist);
            const albums = (data.library.albums || []).filter(byArtist);
            const browse = button('Browse artist', () => handlers.openArtist(current), 'lv-action lv-primary', 'Browse artist ›');
            const banner = element('div', 'lv-banner', art(current), element('h2', '', title(current)), browse);
            banner.dataset.id = current.id;
            const detail = element('div', 'lv-artist-detail', banner);
            if (songs.length) detail.append(element('section', '', element('h3', '', 'Collected songs'), songList(songs)));
            if (albums.length) {
                const shelf = element('div', 'lv-shelf');
                rows(shelf, albums, album => {
                    const play = button('Play ' + title(album), () => handlers.openAlbum(album),
                        'lv-release', art(album), element('span', 'lv-name', title(album)));
                    const collect = handlers.collectionButton?.(album);
                    if (!collect) return play;
                    const card = element('div', 'lv-release-card', play, collect);
                    card.dataset.id = album.id;
                    return card;
                }, 12);
                detail.append(element('section', '', element('h3', '', 'Collected albums'), shelf));
            }
            if (!songs.length && !albums.length) detail.append(empty('No collected songs or albums', 'Browse this artist to find music on Pandora.'));
            panel.append(element('div', 'lv-artist-split', list, detail));
        }

        function albumView(items, preferred = selected.albums) {
            const current = items.find(item => item.id === preferred) || items[0];
            const list = element('div', 'lv-albums');
            list.setAttribute('role', 'group');
            list.setAttribute('aria-label', 'Collected albums');
            const detail = element('section', 'lv-album-detail');
            detail.setAttribute('aria-label', 'Selected album');
            const buttons = items.map((album, index) => {
                const label = [title(album), album.artist].filter(Boolean).join(' · ');
                const link = button(label, () => {
                    selected.albums = album.id;
                    if (link.getAttribute('aria-pressed') === 'true') return;
                    const previous = list.querySelector('[aria-pressed=true]');
                    previous.setAttribute('aria-pressed', 'false');
                    previous.tabIndex = -1;
                    link.setAttribute('aria-pressed', 'true');
                    link.tabIndex = 0;
                    showAlbum(detail, album);
                    detail.scrollTop = 0;
                }, 'lv-member', art(album), element('span', 'lv-name',
                    element('strong', '', title(album)), element('small', '', album.artist || '')));
                link.title = label;
                link.dataset.id = album.id;
                link.tabIndex = album === current ? 0 : -1;
                link.setAttribute('aria-pressed', album === current);
                link.onkeydown = event => {
                    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
                    const next = { ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: items.length - 1 };
                    if (!Object.hasOwn(next, event.key)) return;
                    event.preventDefault();
                    const target = buttons[next[event.key]];
                    if (target) {
                        target.focus();
                        target.click();
                    }
                };
                return link;
            });
            list.append(...buttons);
            const sidebar = element('section', 'lv-album-menu', element('h3', '', count(items.length, 'album')), list);
            showAlbum(detail, current);
            panel.append(element('div', 'lv-album-browser', sidebar, detail));
        }

        function showAlbum(detail, current) {
            const positions = new Map();
            current.trackIds?.forEach((id, index) => {
                if (!positions.has(id)) positions.set(id, index + 1);
            });
            // A saved album may have only some tracks collected separately.
            // Never call these the full track list or infer an album by title alone.
            const saved = data.library.songs || [];
            const matchesRelease = album => key(album.artist) === key(current.artist) && key(album.name) === key(current.name);
            const uniqueRelease = !positions.size && current.artist && current.name &&
                !data.library.albums.some(album => album.id !== current.id && matchesRelease(album));
            const songs = saved.filter(item => {
                if (item.albumId) return item.albumId === current.id;
                if (positions.size) return positions.has(item.id);
                if (item.artistId && current.artistId && item.artistId !== current.artistId) return false;
                return uniqueRelease && key(item.artist) === key(current.artist) && key(item.album) === key(current.name);
            });
            // Sort a copy of the saved rows, never the Songs tab or queue.
            // Keep unrecognized recordings at the end without inventing a number.
            const rank = item => positions.get(item.id) ?? Number.MAX_SAFE_INTEGER;
            if (positions.size) songs.sort((a, b) => rank(a) - rank(b));
            const info = [current.trackCount != null && count(current.trackCount, 'song'),
                current.partial && 'Partially collected', date(current.addedTime)];
            const actions = element('div', 'lv-actions', action('Play album', 'play', () => handlers.openAlbum(current), true));
            if (handlers.shuffleAlbum && current.trackCount !== 1) {
                actions.append(action('Shuffle album', 'shuffle', () => handlers.shuffleAlbum(current)));
            }
            const collect = handlers.collectionButton?.(current);
            if (collect) actions.append(collect);
            const name = element('h2', '', title(current));
            const artist = element('p', 'lv-album-artist', current.artist || '');
            name.title = name.textContent;
            artist.title = artist.textContent;
            const heading = element('div', 'lv-album-title', name, artist,
                element('small', '', info.filter(Boolean).join(' · ')), actions);
            const hero = element('div', 'lv-hero', record([current]), heading);
            hero.dataset.id = current.id;
            detail.replaceChildren(hero, element('section', 'lv-details', element('h3', '', 'Collected songs'),
                songs.length ? songList(songs, 'compact', positions) : empty('No individual songs collected', 'Play the album to hear all its tracks.')));

            // Wait for keyboard navigation to settle. Fresh snapshots while
            // syncing should neither repeat a failed lookup nor load every album.
            clearTimeout(orderTimer);
            if (requestedAlbum !== current.id || positions.size) requestedAlbum = null;
            if (!positions.size && !requestedAlbum && handlers.loadAlbumOrder &&
                (songs.length || saved.some(song => !song.albumId))) {
                orderTimer = setTimeout(() => {
                    if (!panel.contains(hero)) return;
                    requestedAlbum = current.id;
                    handlers.loadAlbumOrder(current.id);
                }, 120);
            }
        }

        function playlists(items) {
            sortBy(items, 'playlist').append(choices('Playlist layout',
                [['grid', 'Grid view', 'grid'], ['list', 'List view', 'list']], layout, value => {
                    layout = value;
                    render();
                }));
            const cards = element('div', 'lv-playlists lv-' + layout);
            rows(cards, items, item => {
                const info = [item.trackCount != null && count(item.trackCount, 'song'), date(item.addedTime)];
                const card = button('Browse ' + title(item), () => handlers.openPlaylist(item), 'lv-playlist',
                    art(item), element('span', 'lv-name', element('strong', '', title(item)),
                        element('small', '', info.filter(Boolean).join(' · '))));
                card.dataset.id = item.id;
                card.title = title(item);
                return card;
            }, 40);
            panel.append(cards);
        }

        function render(refresh = false) {
            const focus = document.activeElement;
            const control = node => node.dataset.choice || node.getAttribute('aria-label');
            const restore = panel.contains(focus) && control(focus);
            const listScroll = !resetPending && panel.querySelector('.lv-artists')?.scrollTop;
            resetPending = false;
            const albumScroll = refresh && panel.querySelector('.lv-albums')?.scrollTop;
            const trackScroll = refresh && panel.querySelector('.lv-album-detail')?.scrollTop;
            // A sync can insert a new first item before the displayed item.
            const displayed = refresh ? panel.querySelector('.lv-hero[data-id], .lv-banner[data-id]')?.dataset.id : undefined;
            // A partial snapshot can arrive while the listener is reading
            // a later page or has expanded a song's list of source stations.
            pages = new Map();
            const expanded = new Set();
            if (refresh) {
                for (const list of panel.querySelectorAll('[data-limit]')) pages.set(list.className, +list.dataset.limit);
                for (const list of panel.querySelectorAll('details[open]')) expanded.add(list.closest('[data-id]').dataset.id);
            }
            panel.replaceChildren();
            const { tab, library, premium } = data;
            panel.hidden = tab === 'stations';
            if (panel.hidden) return;
            panel.setAttribute('aria-labelledby', 'library-tab-' + tab);
            panel.classList.toggle('lv-premium', premium);
            if (tab === 'mixes') mixes();
            else if (tab === 'liked') feedback();
            else {
                const all = library[tab] || [];
                const items = all.filter(matches);
                if (!items.length) panel.append(noItems(tab, query && all.length));
                else if (tab === 'artists') artistView(items, displayed);
                else if (tab === 'albums') albumView(items, displayed);
                else if (tab === 'playlists') playlists(items);
                else {
                    sortBy(items, 'collected song');
                    panel.append(songList(items, 'collected'));
                }
            }
            if (listScroll && tab === 'artists') {
                const artists = panel.querySelector('.lv-artists');
                if (artists) artists.scrollTop = listScroll;
            }
            if (tab === 'albums') {
                if (displayed && displayed === panel.querySelector('.lv-hero')?.dataset.id) {
                    panel.querySelector('.lv-albums').scrollTop = albumScroll;
                    panel.querySelector('.lv-album-detail').scrollTop = trackScroll;
                } else {
                    panel.querySelector('.lv-albums [aria-pressed=true]')?.scrollIntoView?.({ block: 'nearest', container: 'nearest' });
                }
            }
            if (expanded.size) {
                for (const list of panel.querySelectorAll('details')) list.open = expanded.has(list.closest('[data-id]').dataset.id);
            }
            if (restore) {
                const id = focus.closest('[data-id]')?.dataset.id;
                const replacement = [...panel.querySelectorAll('button, select, summary')].find(el =>
                    control(el) === restore && el.closest('[data-id]')?.dataset.id === id);
                replacement?.focus({ preventScroll: true });
            }
        }

        function update(next) {
            const premium = next.premium === true;
            const status = next.status || {};
            const previous = data;
            if (premium !== previous?.premium) buildTabs(premium);
            const active = [...tabs.children].find(node => node.dataset.tab === next.tab) || tabs.firstElementChild;
            for (const tab of tabs.children) {
                tab.setAttribute('aria-selected', tab === active);
                tab.tabIndex = tab === active ? 0 : -1;
            }
            const message = syncText(status, next.library);
            if (statusLine.textContent !== message) statusLine.textContent = message;
            // Status ticks during a long import must not churn list DOM, focus or artwork.
            const tab = active.dataset.tab;
            stationSort.hidden = tab !== 'stations';
            if (tab !== 'albums' || !next.library?.albums?.some(row => row.id === requestedAlbum)) requestedAlbum = null;
            if (tab !== 'liked') closeRemoval();
            const refresh = !resetPending && previous?.tab === tab && previous.premium === premium && previous.query === next.query;
            if (refresh && previous.library === next.library && previous.stations === next.stations &&
                previous.mixes === next.mixes && previous.status.running === status.running &&
                previous.status.loading === status.loading && previous.status.error === status.error) return;
            data = { ...next, tab, status, premium, library: next.library || {}, mixes: next.mixes || [] };
            query = key(next.query);
            stations = new Map((next.stations || []).map(item => [String(item.stationId ?? item.id), item]));
            render(refresh);
        }

        return { update, selectMix, syncPlaying, destroy() { clearTimeout(orderTimer); closeRemoval(); } };
    }

    window.PanedoraLibrary = { mount };
})();
