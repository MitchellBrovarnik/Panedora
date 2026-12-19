document.addEventListener('DOMContentLoaded', () => {
    'use strict';
    const $ = selector => document.querySelector(selector);
    const all = selector => document.querySelectorAll(selector);
    const body = document.body;
    const glyph = {
        play: '<path fill="currentColor" stroke="none" d="M5.5 4.6q0-2.5 2.3-1.2L21 11q1.7 1 0 2L7.8 20.6q-2.3 1.3-2.3-1.2z"/>',
        pause: '<path stroke-width="4" d="M8 5v14M16 5v14"/>',
        next: '<path d="M19 5v14"/><path d="m5 5 11 7-11 7Z" fill="currentColor"/>',
        sound: '<path stroke-width="2.2" d="M2 10v4m5-9v14m5-17v20m5-16v12m5-8v4"/>',
        mute: '<path d="M11 4 5 9H2v6h3l6 5V4Zm5 5 6 6m0-6-6 6"/>',
        full: '<path d="M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6"/>',
        download: '<path d="M12 3v12m-5-5 5 5 5-5M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4"/>',
        x: '<path d="M5 5l14 14M19 5 5 19"/>',
        menu: '<path d="M3 7h18M3 17h18"/>',
        out: '<path d="M5 19 19 5M6 5h13v13"/>',
        shuffle: '<path d="M3 6h3c5 0 7 12 12 12h3m-3-3 3 3-3 3M3 18h3q1.6 0 3.5-2.6M14 8q2-2 4-2h3m-3-3 3 3-3 3"/>',
        mini: '<rect x="2" y="4" width="20" height="16" rx="3"/><rect x="11" y="11" width="8" height="6" rx="1"/>',
        history: '<path d="M3 10a9 9 0 1 1 2 8M3 4v6h6m3-3v5l4 2"/>',
        lyrics: '<path d="M3 4h18v13H9l-6 4ZM8 8h8M8 12h5"/>',
        tune: '<path d="M3 7h4m5 0h9M3 17h10m5 0h3"/><circle cx="9.5" cy="7" r="2.5"/><circle cx="15.5" cy="17" r="2.5"/>',
        vol: '<path d="M11 4 5 9H2v6h3l6 5V4Zm4 4a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14"/>',
        replay: '<path stroke="none" fill="currentColor" d="M12 5V1L7 6l5 5V7a7 7 0 1 1-7 7H3a9 9 0 1 0 9-9Z"/>'
    };
    const icon = name => '<svg aria-hidden="true" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.85" ' +
        'stroke-linecap="round" stroke-linejoin="round" fill="none">' + glyph[name] + '</svg>';
    for (const node of all('[data-i]')) node.innerHTML = icon(node.dataset.i);

    const control = (action, image, label) =>
        '<button class="sim-' + action + '" data-do="' + action + '" aria-label="' + label + '" title="' + label + '">' +
        (image ? icon(image) : '') + '</button>';
    const meta = '<img alt="" class="cover"><div class="info"><strong></strong><span></span></div>';
    const rating = '<div class="votes">' + control('thumbUp', null, 'Thumbs up') +
        control('thumbDown', null, 'Thumbs down') + '</div>';
    const transport = '<div class="transport">' + control('replay', 'replay', 'Replay current song') +
        control('toggle', 'pause', 'Pause') + control('next', 'next', 'Next song') + '</div>';
    const slider = '<div class="simVol">' + icon('vol') + '<input type="range" min="0" max="100" aria-label="Sample volume"></div>';
    const timeline = '<div class="simSeek"><time></time><input aria-label="Classic player position" min="0" max="1000" type="range"><time></time></div>';
    $('[data-wide]').innerHTML = meta + rating + transport + slider + control('expand', 'full', 'Open full demo');
    $('[data-tall]').innerHTML = meta + timeline + transport + rating;

    function menu(open) {
        $('#navlinks').classList.toggle('open', open);
        $('#menu').setAttribute('aria-expanded', open);
        $('#menu i').innerHTML = icon(open ? 'x' : 'menu');
    }
    $('#menu').onclick = () => menu(!$('#navlinks').classList.contains('open'));
    document.addEventListener('click', event => {
        if (!event.composedPath().includes($('#menu')) && $('#navlinks').classList.contains('open')) menu(false);
    });
    $('.skip').onclick = () => { $('#intro').tabIndex = -1; };

    const frame = $('#demo-frame');
    const demo = $('#panedora-demo');
    const overlay = $('.overlay');
    const minis = $('.minis');
    const seek = $('.simSeek input');
    const volume = $('.simVol input');
    let player;
    let focusBefore;
    let lastVisibility;

    // Both previews use the player's own thumb artwork and accessible feedback palette.
    function syncThumbColors() {
        const style = player.getComputedStyle(player.document.body);
        for (const name of ['--text-2', '--feedback-up', '--feedback-up-fill', '--feedback-up-hover',
            '--feedback-down', '--feedback-down-fill', '--feedback-down-hover']) {
            minis.style.setProperty(name, style.getPropertyValue(name));
        }
    }
    const thumbColors = new MutationObserver(syncThumbColors);
    function connectThumbs() {
        for (const [action, direction] of [['thumbUp', 'up'], ['thumbDown', 'down']]) {
            const svg = player.document.querySelector('#mini-thumb-' + direction + ' svg');
            if (!svg) continue;
            for (const button of all('.sim-' + action)) {
                const copy = svg.cloneNode(true);
                copy.setAttribute('aria-hidden', 'true');
                button.replaceChildren(copy);
            }
        }
        thumbColors.disconnect();
        thumbColors.observe(player.document.documentElement, {
            attributes: true, attributeFilter: ['class', 'data-colorblind-mode']
        });
        syncThumbColors();
    }

    // Keep one sample clock running while any of its views are on screen.
    const visible = new Set([frame]);
    function updateVisibility() {
        if (!player) return;
        const on = !document.hidden && (visible.size > 0 || !overlay.hidden);
        if (lastVisibility === on) return;
        player.postMessage({ type: 'panedora-demo-visibility', visible: on },
            location.protocol === 'file:' ? '*' : location.origin);
        lastVisibility = on;
        if (on) sync();
    }
    if (window.IntersectionObserver) {
        const observer = new IntersectionObserver(entries => {
            for (const entry of entries) {
                if (entry.isIntersecting) visible.add(entry.target);
                else visible.delete(entry.target);
            }
            updateVisibility();
        });
        for (const node of [frame, minis, $('.activity-card')]) observer.observe(node);
    }
    document.addEventListener('visibilitychange', updateVisibility);

    // Show the desktop layout in the page. Expand at native size for touch and keyboard use.
    function fit() {
        const width = frame.clientWidth;
        if (!width || !frame.clientHeight) return;
        const viewport = overlay.hidden ? Math.max(1160, width) : width;
        const scale = width / viewport;
        demo.style.width = viewport + 'px';
        demo.style.height = Math.round(frame.clientHeight / scale) + 'px';
        demo.style.transform = 'scale(' + scale + ')';
        const small = overlay.hidden && width < 660;
        demo.tabIndex = small ? -1 : 0;
        $('#tapDemo').style.display = small ? 'block' : 'none';
    }
    if (window.ResizeObserver) new ResizeObserver(fit).observe(frame);
    window.addEventListener('resize', fit);

    function expand(open) {
        if (open !== overlay.hidden) return;
        if (open) {
            menu(false);
            focusBefore = document.activeElement;
            $('#demo').style.setProperty('--frameheight', $('#demo').offsetHeight + 'px');
        }
        overlay.hidden = !open;
        body.classList.toggle('pop', open);
        for (const node of all('.glassnav, main > section:not(.entry), footer, #intro, .skip, #demo figcaption')) {
            node.inert = open;
        }
        (open ? $('#dismiss') : focusBefore)?.focus({ preventScroll: true });
        fit();
        updateVisibility();
    }
    overlay.onclick = event => { if (event.target === overlay) expand(false); };
    $('#dismiss').onclick = () => expand(false);
    for (const button of all('[data-open]')) button.onclick = () => expand(true);
    document.addEventListener('keydown', event => {
        if (event.key !== 'Escape') return;
        expand(false);
        menu(false);
    });

    // The mini players forward actions to the embedded player, including its Previous/Replay cooldown.
    const formatTime = t => Math.floor(t / 60) + ':' + String(Math.floor(t) % 60).padStart(2, '0');
    const setText = (node, text) => { if (node.textContent !== text) node.textContent = text; };
    let lastTrack;
    let playing;
    function sync() {
        if (document.hidden || !demo.contentDocument) return;
        const state = player?.demoSnapshot?.();
        if (!state?.coverArt) return;
        if (lastTrack !== state.trackToken) {
            lastTrack = state.trackToken;
            const [first, second] = state.coverPalette;
            body.style.setProperty('--cl1', 'rgb(' + first + ')');
            body.style.setProperty('--cl2', 'rgb(' + second + ')');
            body.style.setProperty('--cover', 'url("assets/covers/cover-' + state.coverId + '.webp")');
            for (const art of all('.minis .cover, .activity-track img')) art.src = state.coverArt;
            for (const title of all('.minis .info strong, .activity-track strong')) title.textContent = state.track;
            for (const artist of all('.minis .info span, .activity-track span:first-of-type')) artist.textContent = state.artist;
        }

        // Pausing freezes progress, while the Discord activity keeps its listening label.
        const context = state.isShuffle ? state.shuffleMix?.name || 'Sample Shuffle' : state.stationName || state.album;
        setText($('.activity-track span:last-child'), context || '');
        const duration = state.duration || 1;
        const time = Math.max(0, Math.min(state.time || 0, duration));
        $('.activity-progress span').style.width = time / duration * 100 + '%';
        setText($('.activity-times span'), formatTime(time));
        setText($('.activity-times span:last-child'), formatTime(duration));
        setText($('.simSeek time'), formatTime(time));
        setText($('.simSeek time:last-child'), formatTime(duration));
        seek.value = time / duration * seek.max;
        seek.setAttribute('aria-valuetext', formatTime(time) + ' of ' + formatTime(duration));
        volume.value = demo.contentDocument.getElementById('volume-slider').value;
        for (const range of [seek, volume]) {
            range.style.setProperty('--part', range.value / range.max * 100 + '%');
        }

        const source = demo.contentDocument.getElementById('prev-btn');
        for (const button of all('.sim-replay')) {
            if (button.title !== source.title) {
                button.replaceChildren(source.querySelector('svg').cloneNode(true));
                button.title = source.title;
                button.setAttribute('aria-label', source.title);
            }
            button.disabled = source.disabled;
        }
        if (playing !== state.isPlaying) {
            playing = state.isPlaying;
            for (const button of all('.sim-toggle')) {
                button.innerHTML = icon(playing ? 'pause' : 'play');
                button.title = playing ? 'Pause' : 'Play';
                button.setAttribute('aria-label', button.title);
            }
        }
        for (const button of all('.votes button')) {
            button.disabled = !!state.onDemand;
            button.setAttribute('aria-pressed', !state.onDemand && button.dataset.do === state.feedback);
        }
        for (const button of all('.sim-next')) button.disabled = !!state.onDemand && !state.catalogCanSkip;
    }
    for (const button of all('[data-do]')) {
        button.onclick = () => {
            const state = player?.demoSnapshot?.();
            if (!state) return;
            const action = button.dataset.do;
            if (action === 'expand') expand(true);
            else if (action === 'replay') demo.contentDocument.getElementById('prev-btn').click();
            else if (action === state.feedback) player.api.player.undoFeedback(state.trackToken);
            else player.api.player[action]();
        };
    }
    seek.oninput = () => player?.seekToFraction(seek.value / seek.max);
    volume.oninput = () => player?.api.player.setVolume(Number(volume.value));

    window.addEventListener('message', event => {
        const originMatches = event.origin === location.origin ||
            (location.protocol === 'file:' && ['null', 'file://'].includes(event.origin));
        if (event.source !== demo.contentWindow || !originMatches) return;
        if (event.data?.type === 'panedora-demo-theme') {
            const accent = event.data.accent;
            if (typeof accent === 'string' && /^(?:#[0-9a-f]{6}|rgb\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*\))$/i.test(accent)) {
                frame.style.setProperty('--demo-accent', accent);
            }
            return;
        }
        if (event.data?.type !== 'panedora-demo-ready') return;
        demo.hidden = false;
        $('#demo-fallback').hidden = true;
        frame.setAttribute('aria-busy', 'false');
        fit();
        // Some browsers isolate file:// documents even when both files are local.
        if (!demo.contentDocument?.body) return;
        player = demo.contentWindow;
        connectThumbs();
        minis.inert = false;
        player.addEventListener('demo-playback', sync);
        player.addEventListener('keydown', event => {
            if (event.key === 'Escape' && !demo.contentDocument.fullscreenElement &&
                !demo.contentDocument.querySelector('dialog[open]')) expand(false);
        });
        lastVisibility = undefined;
        updateVisibility();
        sync();
    });
    fit();
    demo.src = demo.dataset.src;

    // Fetch latest release and update download links
    const releasePage = 'https://github.com/MitchellBrovarnik/Panedora/releases/latest';
    const isDownload = asset => typeof asset?.browser_download_url === 'string' &&
        asset.browser_download_url.startsWith('https://github.com/MitchellBrovarnik/Panedora/releases/download/');
    fetch('https://api.github.com/repos/MitchellBrovarnik/Panedora/releases/latest', { credentials: 'omit', referrerPolicy: 'no-referrer' })
        .then(res => {
            if (!res.ok) throw new Error('Release check unavailable');
            return res.json();
        })
        .then(release => {
            if (release.draft !== false || release.prerelease !== false) return;
            const assets = Array.isArray(release.assets) ? release.assets.filter(a => typeof a?.name === 'string' && isDownload(a)) : [];
            const winAsset = assets.find(a => a.name.endsWith('.exe'));
            const macAssets = assets.filter(a => a.name.endsWith('.dmg'));
            const linuxAsset = assets.find(a => a.name.endsWith('.AppImage'));

            if (winAsset) document.getElementById('download-win').href = winAsset.browser_download_url;
            const mac = document.getElementById('download-mac');
            if (macAssets.length === 1) {
                mac.href = macAssets[0].browser_download_url;
                const architecture = /arm64/i.test(macAssets[0].name) ? 'Apple Silicon'
                    : /(?:x64|amd64)/i.test(macAssets[0].name) ? 'Intel' : '';
                mac.querySelector('.download-btn').textContent = 'Download .dmg' + (architecture ? ' · ' + architecture : '');
                if (architecture) mac.setAttribute('aria-label', 'Download Panedora for macOS (' + architecture + ')');
            } else if (macAssets.length > 1) {
                mac.href = releasePage;
                mac.querySelector('.download-btn').textContent = 'Choose a macOS build';
            }
            if (linuxAsset) document.getElementById('download-linux').href = linuxAsset.browser_download_url;
            if (typeof release.tag_name === 'string' && /^v?\d+\.\d+\.\d+$/i.test(release.tag_name)) {
                document.getElementById('latest-release-label').textContent = 'Latest release: ' + release.tag_name;
                document.querySelector('.release-tag').hidden = false;
            }
        })
        .catch(() => {});
});
