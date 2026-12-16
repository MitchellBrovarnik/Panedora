/**
 * Panedora - UI Components
 * Helper functions for generating Spotify-style UI elements
 */

function createCard(image, title, subtitle, dataId, { removable = false, browse = false } = {}) {
  const placeholder = `data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='180' height='180'%3E%3Crect fill='%23282828' width='180' height='180'/%3E%3C/svg%3E`;
  const id = `card_${Math.random().toString(36).slice(2, 11)}`;

  return `
    <div class="card" id="${id}" data-id="${escapeAttribute(dataId)}" tabindex="0">
      ${removable ? `<button class="card-remove-button" type="button" title="Remove station" aria-label="${escapeAttribute('Remove ' + title)}">
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="m4 4 8 8M12 4l-8 8"/></svg>
      </button>` : ''}
      <div class="card-image-container">
        <img class="card-image" src="${escapeAttribute(image || placeholder)}" alt="${escapeAttribute(title)}" loading="lazy">
        <button class="card-play-button" aria-label="${escapeAttribute((browse ? 'Browse ' : 'Play ') + title)}">
          <svg viewBox="0 0 24 24" fill="currentColor"><path d="${browse ? 'M9 5l7 7-7 7-1.5-1.5L13 12 7.5 6.5z' : 'M8 5v14l11-7z'}"/></svg>
        </button>
      </div>
      <div class="card-content">
        <h3 class="card-title">${escapeHtml(title)}</h3>
        <p class="card-subtitle">${escapeHtml(subtitle)}</p>
      </div>
    </div>`;
}

function createTrackRow(index, title, artist, duration, coverArt, dataId, showRadio = false) {
  const placeholder = `data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='40' height='40'%3E%3Crect fill='%23282828' width='40' height='40'/%3E%3C/svg%3E`;
  const id = `track_${Math.random().toString(36).slice(2, 11)}`;

  return `
    <div class="track-row" id="${id}" data-id="${escapeAttribute(dataId)}" tabindex="0">
      <div class="track-number"><span>${index}</span></div>
      <div class="track-info">
        <img class="track-art" src="${escapeAttribute(coverArt || placeholder)}" alt="">
        <div class="track-details">
          <span class="track-title">${escapeHtml(title)}</span>
          <span class="track-artist">${escapeHtml(artist)}</span>
        </div>
      </div>
      <div class="track-duration">${escapeHtml(duration || '--:--')}</div>
      ${showRadio ? '<button type="button" class="catalog-radio">Start radio</button>' : ''}
    </div>`;
}

function createStationListItem(name, id, type, isActive = false) {
  return `
    <div class="station-item ${isActive ? 'active' : ''}" data-id="${id}" data-type="${type}" tabindex="0">
      <span class="station-name">${escapeHtml(name)}</span>
      <button class="delete-btn" title="Delete Station">×</button>
    </div>`;
}

function createLoadingSpinner(message = 'Loading...') {
  return `<div class="loading-container"><div class="loading-spinner"></div><p>${escapeHtml(message)}</p></div>`;
}

function createEmptyState(title, message) {
  return `<div class="empty-state"><h3>${escapeHtml(title)}</h3><p>${escapeHtml(message)}</p></div>`;
}

function escapeHtml(text) {
  if (!text) return '';
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

function escapeAttribute(text) {
  return escapeHtml(String(text ?? '')).replace(/"/g, '&quot;');
}

function formatTime(seconds) {
  if (!seconds || isNaN(seconds)) return '0:00';
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

function debounce(func, wait) {
  let timeout;
  return function (...args) {
    clearTimeout(timeout);
    timeout = setTimeout(() => func(...args), wait);
  };
}

function themedPicker(id, label, choices, className) {
    return `<div class="${className} station-mode-picker" id="${id}-picker">
        <button class="station-mode-select" id="${id}" type="button"
          aria-haspopup="listbox" aria-expanded="false" aria-controls="${id}-menu">
          <span></span>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
        </button>
        <div class="station-mode-menu" id="${id}-menu" role="listbox" aria-label="${escapeAttribute(label)}" hidden>
          ${choices.map(([value, name]) => `<button class="station-mode-option" type="button" role="option" tabindex="-1"
            value="${escapeAttribute(value)}"><span class="station-mode-option-name">${escapeHtml(name)}</span>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m5 12 4 4L19 6"/></svg>
          </button>`).join('')}
        </div>
      </div>`;
}

function bindThemedPicker(picker, initialValue, onSelect, positionMenu, unlistedLabel) {
    const trigger = picker.querySelector('.station-mode-select');
    const menu = picker.querySelector('[role="listbox"]');
    const options = [...menu.querySelectorAll('[role="option"]')];
    let selected;
    const setValue = value => {
        selected = options.find(option => option.value === String(value)) || (unlistedLabel ? null : options[0]);
        for (const option of options) option.setAttribute('aria-selected', String(option === selected));
        const name = selected?.querySelector('.station-mode-option-name').textContent ?? unlistedLabel;
        trigger.value = selected?.value ?? value;
        trigger.querySelector('span').textContent = name;
        trigger.setAttribute('aria-label', `${menu.getAttribute('aria-label')}, ${name}`);
    };
    const setOpen = open => {
        if (open && trigger.getAttribute('aria-disabled') === 'true') return;
        menu.hidden = !open;
        trigger.setAttribute('aria-expanded', String(open));
        if (open) {
            // The menu positioner scrolls the focused option into its available height.
            (selected || options[0]).focus({ preventScroll: true });
            positionMenu?.();
        }
    };
    const close = () => {
        trigger.focus({ preventScroll: true });
        setOpen(false);
    };
    setValue(initialValue);
    trigger.onclick = () => setOpen(menu.hidden);
    picker.addEventListener('focusout', event => {
        if (!picker.contains(event.relatedTarget)) setOpen(false);
    });
    picker.onkeydown = event => {
        if (event.key === 'Escape' && !menu.hidden) {
            event.preventDefault();
            event.stopPropagation();
            close();
        } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
            event.preventDefault();
            if (menu.hidden) {
                setOpen(true);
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
            close();
            if (option === selected) return;
            setValue(option.value);
            onSelect(option.value);
        };
    }
    return setValue;
}

// Settings uses the same line icons, accents and selection states as the player.
function settingsIcon(name) {
    const paths = {
        appearance: 'M12 3a9 9 0 1 0 0 18 2 2 0 0 0 1.5-3.4 2.2 2.2 0 0 1 1.6-3.6H18a3 3 0 0 0 3-3c0-4.4-4-8-9-8zM7 12h.4M9 8h.4M14 7.5h.4M17 10.5h.4',
        general: 'M4 7h8m5 0h3M4 17h3m5 0h8M17 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0M12 17a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0',
        playback: 'M3 10v4m4-9v14m5-16v18m5-14v10m4-7v4',
        shortcuts: 'M4 5h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V7q0-2 2-2zM6 9h.1m3.9 0h.1m3.9 0h.1m3.9 0h.1M6 12h.1m3.9 0h.1m3.9 0h.1m3.9 0h.1M9 15h6',
        accessibility: 'M14 4a2 2 0 1 1-4 0 2 2 0 1 1 4 0M3 8q9 3 18 0M12 10v4m-5 7 5-7 5 7',
        integrations: 'M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7',
        support: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M9.5 9a2.6 2.6 0 1 1 4.3 2.2c-1 .8-1.8 1-1.8 2.3m0 3h.01',
        search: 'M17 10.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 1 1 13 0M15.5 15.5 21 21',
        clear: 'm6 6 12 12M6 18 18 6',
        reset: 'M3 4v6h6M3 10a9 9 0 1 1 2.4 8.1',
        check: 'M5 12l4 4 10-10'
    };
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
        stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[name]}"/></svg>`;
}

function settingsLayout(panels, preview) {
    const available = Object.entries(panels).filter(([, content]) => content);
    const label = id => id[0].toUpperCase() + id.slice(1);
    return `<div class="settings-page fade-in">
        <aside class="settings-sidebar">
            <h1>Settings</h1>
            <div class="settings-filter">
                ${settingsIcon('search')}
                <input type="search" id="settings-search" aria-label="Search settings" placeholder="Search settings" autocomplete="off" spellcheck="false">
                <button id="settings-clear" aria-label="Clear search" hidden>${settingsIcon('clear')}</button>
            </div>
            <nav aria-label="Settings categories">
                ${available.map(([id]) => `<button data-category="${id}" aria-controls="settings-${id}">
                    ${settingsIcon(id)}${label(id)}</button>`).join('')}
            </nav>
        </aside>
        <div class="settings-content">
            <p id="settings-results" role="status"></p>
            ${available.map(([id, content]) => `
                <section id="settings-${id}" class="settings-section" aria-labelledby="title-${id}" hidden>
                    <div class="settings-heading">
                        <h2 class="section-title" id="title-${id}">${label(id)}</h2>
                        ${preview || id === 'support' ? '' : `<button class="settings-reset" aria-label="Reset ${label(id)} to defaults">
                            ${settingsIcon('reset')}Reset to defaults</button>`}
                    </div>
                    ${content}
                </section>`).join('')}
        </div>
        <dialog id="settings-confirm" aria-labelledby="settings-confirm-title" aria-describedby="settings-confirm-text">
            <h2 id="settings-confirm-title"></h2>
            <p id="settings-confirm-text"></p>
            <div class="shortcut-actions">
                <button class="shortcut-button" id="settings-cancel" autofocus>Cancel</button>
                <button class="shortcut-button" id="settings-restore">Reset to defaults</button>
            </div>
        </dialog>
    </div>`;
}

function settingsSwatch(attribute, id, name, title, preview) {
    return `<button class="theme-swatch" data-${attribute}="${id}" title="${escapeAttribute(title)}" aria-pressed="false">
        ${preview}<span class="swatch-label">${name}</span>
        <span class="swatch-check">${settingsIcon('check')}</span>
    </button>`;
}
