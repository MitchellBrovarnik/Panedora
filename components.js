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

function bindThemedPicker(picker, initialValue, onSelect, positionMenu) {
    const trigger = picker.querySelector('.station-mode-select');
    const menu = picker.querySelector('[role="listbox"]');
    const options = [...menu.querySelectorAll('[role="option"]')];
    let selected;
    const setValue = value => {
        selected = options.find(option => option.value === String(value)) || options[0];
        for (const option of options) option.setAttribute('aria-selected', String(option === selected));
        const name = selected.querySelector('.station-mode-option-name').textContent;
        trigger.value = selected.value;
        trigger.querySelector('span').textContent = name;
        trigger.setAttribute('aria-label', `${menu.getAttribute('aria-label')}, ${name}`);
    };
    const setOpen = open => {
        if (open && trigger.getAttribute('aria-disabled') === 'true') return;
        menu.hidden = !open;
        trigger.setAttribute('aria-expanded', String(open));
        if (open) {
            // The menu positioner scrolls the focused option into its available height.
            selected.focus({ preventScroll: true });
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
