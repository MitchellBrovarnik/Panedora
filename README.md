# Panedora

[![Download latest release](https://img.shields.io/badge/Download-Latest%20Release-7050C7?style=flat&logo=github&logoColor=white)](https://github.com/MitchellBrovarnik/Panedora/releases/latest)
[![License: CC BY-NC-ND 4.0](https://img.shields.io/badge/License-CC%20BY--NC--ND%204.0-lightgrey.svg?style=flat)](LICENSE.md)

Panedora is an unofficial Pandora desktop player for **Windows, macOS and Linux**, with customizable themes, station mixes, mini players and synchronized lyrics.

**Independent, unofficial project:** Panedora is not affiliated with, endorsed by, or sponsored by Pandora Media, LLC or its parent company, Sirius XM Holdings Inc.

[Try the interactive demo](https://panedora.app/#demo-frame) · [Release notes](https://github.com/MitchellBrovarnik/Panedora/releases)

> [!IMPORTANT]
> Listening requires an internet connection and a **Pandora Plus or Premium** subscription. Both plans support stations. Premium adds on-demand playback and a song queue for eligible recordings. The silent website demo uses sample data and needs no account.

[Getting started](#getting-started) · [New Home (Beta)](#new-home-beta) · [Listening features](#listening-features) · [Architecture](#architecture) · [Development and testing](#development-and-testing) · [Privacy](#privacy-and-local-data) · [Support](#support)

![Panedora’s New Home (Beta) mockup with Night Drive Radio playing, purple and pink Adaptive+ colors, three pinned stations, the Road Trip mix and Play again](docs/screenshot.png)

## Getting started

Choose your operating system’s installer from the [latest release](https://github.com/MitchellBrovarnik/Panedora/releases/latest).

| Platform | Package | Installation |
| --- | --- | --- |
| Windows | `.exe` | Run the installer and choose the installation directory. |
| macOS | `.dmg` | Panedora 2.0 requires macOS 13 (Ventura) or later. Open the disk image and drag Panedora into Applications. |
| Linux | `.AppImage` or `.deb` | Make the AppImage executable and launch it, or install the Debian package with your package manager. |

1. Sign in with your Pandora account. If Pandora requests verification, complete the check in the separate window. Panedora retries sign-in automatically.
2. Pick a station on **Home** or filter your stations in **Your Library**.
3. Click the artwork in the bottom player bar to open **Now Playing**. Change station modes, rate tracks or revisit recent songs here.

### Installation warnings

> [!NOTE]
> **Windows SmartScreen:** An unsigned installer may show “Windows protected your PC.” Only proceed if you downloaded the installer from this repository’s [Releases](https://github.com/MitchellBrovarnik/Panedora/releases) page and trust the download. If you choose to proceed, select **More info → Run anyway**. Access to the source code does not verify the downloaded installer.

> [!NOTE]
> **macOS Gatekeeper:** If macOS says it cannot verify the developer, first confirm you downloaded the app from this repository’s Releases page. If you still want to open it, try opening it once, then go to **System Settings → Privacy & Security → Open Anyway** if offered. If macOS reports the file is damaged, download a fresh copy for your Mac. If the warning persists, report it rather than bypassing the check.

On Windows, uninstalling keeps settings and saved sign-in by default. Select **Also remove local Panedora data** if you want to delete those files and diagnostic logs for your Windows profile.

## New Home (Beta)

Fresh installs and the [interactive demo](https://panedora.app/#demo-frame) start on **New Home (Beta)**. Upgrading keeps your current layout.

**Classic** shows up to six recent stations under **Jump Back In** and the next six under **More from Your Collection**.

**New Home (Beta)** puts a featured station beside your shortcuts. Pin favorites from Home or Library, edit a Shuffle mix, or click the featured artwork during playback to open the larger player. Premium listeners can replay eligible songs from **Play again**.

With **New Home** enabled, **Your Library** shows pinned stations just below **Shuffle Stations**, newest first. Unpinned stations follow in alphabetical order. **Classic** keeps your pins saved and lists stations alphabetically.

On New Home, **Jump back in** shows up to eight of your newest pins (six in smaller windows). It skips the featured station and fills any open spots with recent stations.

Both layouts remember the stations you choose in Panedora for each account. On first use, your saved choices come first and Pandora’s recent stations fill the remaining spots. After that, only choosing a station or starting radio yourself moves it to the front. Custom Shuffle, automatic returns after an album, and newer play dates from Pandora leave the order alone, even after a restart.

To switch layouts, open **Settings → Appearance → Home layout** and select **New Home (Beta)** or **Classic**. Switching layouts preserves pins and saved mixes.

## Listening features

### Stations and Shuffle

**Tune your station** shows the modes Pandora offers for that station and account, such as Discovery, Deep Cuts and Artist Only. Artist Only requires Premium.

On the Shuffle Stations card, choose **Edit mix → Custom · Local** to save named mixes on this computer. Pick stations, weights and snoozes on the left. On the right, choose a listening mode and shuffle style, check round progress and adjust playback options. If a station doesn’t offer the chosen mode, it plays in My Station until the mode returns. **Pandora Shuffle** still uses the selection saved with Pandora.

**Even** is the default shuffle style. Each station gets one turn per round. Choose **Weighted** in **Edit mix** to give selected stations **1×**, **2×** or **3×** turns. A mix with weights 3×, 2× and 1× plays six songs per round. Panedora spreads the extra turns out and avoids back-to-back stations when possible. With two stations at 3× and 1×, some consecutive turns are unavoidable.

**Save** and **Save and play** are available when you have changes to save. **Save** keeps the current rotation playing. Your new weights apply the next time you start that mix. **Save and play** applies them immediately. Finished turns still count up to the new limit for each station. If you only snooze or wake stations in the playing mix, **Save and play** keeps the current song and resumes it if paused.

Choose **Snooze** beside a selected station to skip it in this mix for 1 hour, 6 hours, 24 hours, 7 days or until you choose **Wake now**. Save to apply the change. The current song can finish. Other mixes and individual station playback stay available.

In **Edit mix**, **All** shows every available station. **Awake** and **Snoozed** show only stations selected for this mix. Search narrows the list and the three counts. **Select matches** and **Clear matches** affect only visible stations. A timed snooze shows the time left and the local wake time once saved.

Keep at least one station awake. If you snooze every station in the current rotation and add a new one, the new one joins on save. Snoozes survive restarts and signing back into the same account. The round counts only awake stations, and waking a station restores any turns it still has due in the current round.

Each saved mix remembers its own shuffled order on this computer. Switch mixes or quit halfway through a song and you’ll return to the unfinished station. Pandora may play a different song. Finishing a song, skipping it or giving it a thumbs-down advances the round. Preloading a station leaves its turn available. After the last turn, Panedora shuffles again.

Open **Edit mix → Round progress** to see how many turns you’ve finished. Choose **Restart round → Confirm restart** to save your edits, reshuffle the selected mix and play its first song immediately. The counter starts at zero completed turns. Choose **Keep round** to cancel before confirming. Turn off **Remember progress** and save to shuffle from scratch each time.

**Smarter Shuffle** can favor songs you haven’t heard in the last 12 hours or songs without a thumbs-up. With History enabled, recent plays carry across restarts on this device. In New Home, you can pick up to four saved mixes to show alongside Pandora Shuffle.

**Preload next station** prepares one station ahead in a local mix. Panedora checks the next station’s listening mode, changes it on Pandora if needed and buffers the next song. This can use extra data. Saving this switch on the playing mix takes effect immediately. Turning it off stops future preparation, but cannot undo a change already sent. With preloading off, Panedora waits until you reach the station to apply the mix’s mode.

Other devices may see the changed mode. When you play the station individually on this computer, Panedora tries to restore its previous mode for that account. You can do this immediately or after quitting or signing out and back in. Restoration depends on the mode still being available.

On New Home, the idle local mix cover follows its saved stations. During playback it shows the current and upcoming stations. Rearranging **Jump back in** leaves the mix artwork alone.

On stations, Pandora Shuffle and Custom Shuffle, **Previous track** is available for the first 10 seconds if Pandora allows the preceding song to be replayed. It then switches to **Replay**. To go back later, restart the current song with **Replay**, wait 1.5 seconds, then select **Previous track**.

With Plus or Premium, you can also replay eligible songs and rate them in **Recently played** in Now Playing or the classic mini player. **History** is a separate listening log.

### Library and station ratings

Panedora imports your library in the background the first time you sign in on this computer. Later launches use the saved copy for your account. To pick up changes made in Pandora, choose **Settings → General → Pandora library → Sync from Pandora**. You can keep listening or cancel the sync.

- **Liked** includes both likes and dislikes. Select **Remove like** or **Remove dislike** beside a song, check the station and confirm. Panedora verifies that rating with Pandora before removing it. Other stations keep their ratings. Selecting a song title on Premium plays it on demand, where station thumbs are unavailable.
- **Mixes** contains your local Custom Shuffle station presets. On Premium, open **Playlists** to browse your saved Pandora playlists. Opening one loads its tracks without interrupting playback. Use Pandora to create or edit playlists.
- **Play playlist** starts at the first available song. Choose a song to start there and wrap around once, or use **Shuffle** for a random order. Each available position plays once per pass, including repeated songs. **Repeat playlist** loops that order. Turn it off to finish the current pass. The track list keeps its original numbering and highlights the current song.
- In **Albums**, click a cover or use the up and down arrow keys. Collected songs follow Pandora’s release order and keep their original track numbers, even if you only saved part of the album. Panedora caches the order on this device for your account. If it’s unavailable, you can still browse the saved songs. **Play album** starts the full album.
- On Premium, use the **bookmark** in Search, Browse artist, Now Playing or Library to collect a song or album on Pandora. A filled bookmark means it's saved. Click it and confirm to remove the item. The **+** button still queues a song, and station ratings stay separate.
- A partially filled bookmark means Pandora reports that only some songs on the album are collected. Choose **Collect full album** or **Remove collected songs**. Removing an album can also remove its songs from your collection.
- Panedora refreshes **Songs**, **Albums** and **Artists** after a collection edit without scanning station ratings. Artists come from the songs and albums you've collected. **Browse artist** shows the wider catalog.
- **Artists** uses Pandora’s artist IDs to separate artists who share a name. If Pandora omits an ID and the name is ambiguous, the item stays in **Songs** or **Albums**. If you used an earlier Library preview, run **Sync from Pandora** once to fill in available IDs.
- Songs collected through an album share the same bookmark in Songs, Albums, artist pages and the player. A single or another edition with a different Pandora track ID has its own bookmark.
- If Pandora takes a few seconds to show a song change, Panedora checks again automatically without resending the edit. If you sign out or quit during an edit, Panedora checks these three lists the next time you sign in.

### Search and the Premium queue

On Premium, click an artist name in the playback bar, under the cover in **Now Playing**, or in its **Recently played** list to browse top songs, albums and singles or start artist radio. When Pandora supplies several artist credits, choose the one you want. If the credit is unclear, search by artist name. **Back** returns to your previous view without interrupting playback. On Home, **Play again** still starts the song with one click.

With Plus or Premium, you can search for songs, artists and stations. Both plans support artist radio. Premium adds album search, on-demand playback and a queue for eligible recordings.

Open an album from Search or an artist page to see its tracks without interrupting playback. **Play album** starts at the beginning. Select a track to start there and wrap around once. For example, starting at track 5 of 10 plays tracks 5–10, then 1–4. **Shuffle** plays the available album tracks once in random order. The list stays in album order and highlights the current track.

**Repeat album** beside **Shuffle** loops that same order, starting with the song you chose or the first song in the shuffled order. Repeat starts off for each new album. Turn it off to finish the current pass and use your **After on-demand playback** setting.

After the first song in the playback order, **Previous track** switches to **Replay** after 10 seconds on eligible tracks. To go back after that, click **Replay**, wait 1.5 seconds, then click **Previous track**. On the first song, **Replay** restarts the song.

Select **+** beside a song to add it to **Up next**. Open **Song queue** beside Lyrics to reorder or play tracks. When the queue interrupts an album or playlist, playback resumes at the next track after the queue finishes. Quitting or signing out clears the queue.

On-demand playback stops when it finishes by default. In **Settings → Playback → After on-demand playback**, you can return to the previous station or start song radio instead. Pandora determines playback availability.

### Mini player, fullscreen and settings

![Wide mini player with artwork, ratings, transport and volume controls](docs/assets/mini-wide.png)

Keep the mini player above your other windows or switch to the taller legacy layout in **Settings → General**. Each layout remembers its own position. Press **F11** for **Cinematic** artwork or **Cinematic with Lyrics**. Timed lyrics follow playback when available.

Settings search finds individual controls. Search for “EQ” or “tray,” or reset one category without resetting the others. Appearance includes **Adaptive+**, which uses two colors from the current cover. Playback settings include a five-band EQ and experimental volume normalization.

Turn on local **History** to search, filter and export your plays. **Statistics** and **Wrapped** use only plays saved on this device. Save a yearly recap as PNG without posting it anywhere.

After confirming **Clear history**, you have 30 seconds to select **Undo** in History. Plays recorded in the meantime are kept. Panedora holds the cleared plays in memory only. Signing out or quitting ends the undo window early.

## Architecture

Panedora uses Electron, vanilla JavaScript, HTML and CSS. The main process selects tracks. The renderer owns the audio element and reports when playback actually starts. That distinction matters when a stream is buffering, the listener changes stations, or Discord needs an accurate playback position.

```mermaid
flowchart TD
    API["Pandora API"] <--> Main["Electron main process"]
    Main <--> Desktop["Tray, shortcuts and Discord"]
    Main <-->|IPC| Bridge["Preload bridge"]
    Bridge <--> UI["Renderer and audio"]
    UI --> Audio["Web Audio graph"]
    UI <--> History["IndexedDB history"]
```

[The main process](main.js) manages sign-in, the current station, playlists, the Premium queue and desktop integrations. [The Pandora client](pandora-api.js) handles network requests and session tokens. [The catalog module](pandora-catalog.js) resolves on-demand selections, including the track order for an album.

[The preload script](preload-ui.js) exposes named operations and events through Electron’s `contextBridge`. The player window runs with context isolation enabled and Node integration disabled. For example, adding a song calls a queue operation through `window.api`. The main process checks the sending window and frame, Premium access and the recording ID before editing the queue.

[The renderer](renderer.js) shares one audio element across the main window, fullscreen and mini player. Switching views changes which controls are visible. [New Home and the queue controls](radio-home.js) read the same playback state as Classic, so opening a preview never requires a second stream.

### When a song ends during a search selection

Suppose track A is playing, B is queued, and the listener clicks C in Search. A ends before Pandora finishes looking up C. If the player treats those events independently, it can start B over the listener’s choice or lose B from the queue.

Panedora tracks the playback generation and the revision of the latest selection. Asynchronous operations check those values before applying results. A successful selection of C takes priority and leaves B queued. If the lookup for C fails, the pending queue advance can still proceed.

The [player state tests](tests/player-state.test.js) reproduce this race by holding the catalog response, sending the end-of-track event and then releasing the response. They check both the track that starts and the item still in the queue. Other cases cover late playlist refills, expired audio URLs and a pause during recovery.

### Real-time audio processing

[The Web Audio graph](visualizer.js) separates the listener’s volume from the gain applied by normalization and the equalizer. An analyser provides frequency data for the Canvas visualizers. The loudness meter reads the source before these gain changes, so moving the volume slider cannot distort its estimate.

**Loudness normalization.** A live stream gives the player no advance knowledge of the loudest part of a song. The [meter worklet](loudness-worklet.js) estimates stereo loudness using K-weighting and gating based on ITU-R BS.1770. It targets −16 LUFS and can attenuate by up to 18 dB. It leaves quiet recordings at their original level.

A sustained loud opening can trigger a provisional reduction after about 800 ms. The full estimate starts after roughly three seconds of qualifying audio and uses a rolling window of up to ten seconds. A track change invalidates old meter messages, so a late reading from one song cannot turn down the next.

**Equalization and peak control.** Five peaking filters cover 60 Hz, 250 Hz, 1 kHz, 4 kHz and 12 kHz. Panedora estimates their combined frequency response to compensate for overlapping boosts. After the volume stage, a [second worklet](eq-peak-worklet.js) checks for sample peaks that would overload the output. It applies the same gain to both channels to preserve stereo balance. If the worklet cannot load, the graph reserves extra headroom using the estimated peak response.

### Colors from album artwork

Adaptive+ samples each cover on a 50 × 50 canvas. The [palette extractor](renderer.js) filters out nearly transparent, gray and extreme-lightness pixels, then groups the remaining colors into 24 hue bins. Saturated midtones carry more weight. If a cover has one dominant hue, the second color can be another shade of it.

The renderer publishes the palette through [CSS custom properties](styles.css) shared by the background, controls and panels. Each extraction has a revision number. If the listener skips twice before the first cover finishes loading, the older result cannot repaint the current song.

### Measuring listening time

[Listening history](listening-history.js) uses a separate IndexedDB database for each login. A start-time index lets the app read recent plays first and stop when a page is full. The same index lets it remove expired records without loading the entire archive.

Dragging the playhead forward two minutes should never add two minutes to Wrapped. The recorder credits at most the time elapsed between samples and ignores large jumps. The statistics view counts listening time separately from rankings, which require at least ten seconds of playback.

## Development and testing

Panedora is a personal, educational project exploring desktop interface design, streaming audio and Electron application development. For development, use Node.js 24 with npm to match the test and packaging workflows. The minimum Node.js version is 22.12.0.

```sh
npm ci
npm start
```

The first launch downloads the Electron binary. To prepare for offline development, run `npx install-electron` after `npm ci` while online. Installed builds include Electron and need no separate Node.js installation.

Panedora 2.1 uses [GitHub release notes](https://github.com/MitchellBrovarnik/Panedora/releases) and skips the automatic **What’s new** dialog. Run `npm start -- --preview-whats-new` to preview it without changing the saved dismissal. Source runs skip automatic update checks.

For a future announcement, update the highlights in `index.html` and set `WHATS_NEW_RELEASE_VERSION` in `main.js` to the release version. Leave it `null` to skip the dialog.

### Test coverage

The [test workflow](.github/workflows/tests.yml) runs the Node test suite and exercises the Electron player on Linux. A separate Windows job tests native keyboard shortcuts.

| Command | What it exercises |
| --- | --- |
| `npm test` | Node tests for playback, audio processing, history, settings and integrations, including renderer interactions in jsdom. |
| `npm run test:electron:player` | The real Electron window, preload bridge, IPC and audio element using intercepted network responses, fixture audio and a local Discord server. |
| `npx electron tests/electron-history-smoke.js` | Clear and undo in an isolated history database, including statistics, reload, account separation and the 30-second deadline. |
| `npx electron tests/electron-shortcuts-smoke.js` | Shortcut capture, assignment and playback controls on Windows. |

[Normalization tests](tests/volume-normalization.test.js) feed the meter sustained tones, short bursts and silence. [Discord tests](tests/discord-presence.test.js) split messages across socket reads and simulate missing acknowledgements. The [Electron player suite](tests/electron-player-smoke.js) checks device takeover, audio recovery, layout changes and the upgrade preview without a live Pandora account.

The Linux workflow also runs `npm run test:electron` to exercise [sign-in verification](tests/electron-verification-smoke.js) against a simulated challenge. Support for live Pandora challenges remains experimental.

### Automated builds and releases

The [GitHub Actions release workflow](.github/workflows/release.yml) builds the app on separate Windows, macOS and Linux runners. Once all builds succeed, the workflow attaches the installers to the matching release. You don’t need to compile Panedora yourself. Download the package for your system from [Releases](https://github.com/MitchellBrovarnik/Panedora/releases/latest).

To package the app locally, run `npm run build`. If the desktop interface changes, regenerate the website demo with `npm run build:site-demo` and verify the snapshot with `node scripts/build-site-demo.js --check`.

## Privacy and local data

- **Sign-in.** Panedora authenticates directly with Pandora. Saved passwords use Electron’s `safeStorage` when available, with an application-level encryption fallback. Sign out from the bottom of the sidebar to end the session. Signing out clears the queue and the current session’s Recently Played list. When you sign back in on this device, Panedora restores your local mixes, pending individual station modes, station order and **After on-demand playback** setting for that account. Device preferences also survive sign-out.
- **Settings recovery.** Panedora keeps a local backup of preferences and saved mixes. If the main settings file is damaged, Panedora can restore those preferences. The backup excludes saved sign-ins and session tokens, so you may need to sign in again.
- **Listening history.** The optional archive stores track metadata, ratings and approximate listening time locally. It excludes credentials, stream URLs, playback tokens and audio. Signing out leaves the archive on disk. Anyone with access to the local profile may be able to read it.
- **External services.** Lyrics requests send the artist and title to LRCLIB. Update checks request the latest public release from GitHub. Neither includes Pandora credentials. Panedora bundles its fonts and includes no analytics or advertising trackers.
- **Discord.** Sharing is off by default. To enable it, open Discord on the same computer, allow activity sharing and turn on **Settings → Integrations → Share what I’m listening to on Discord**. Discord receives song and artist information, album details, the artwork URL and playback timestamps. Pausing keeps the song visible with a Paused label and removes the progress timestamps.

## Support

After an interrupted session, Panedora may offer **Review log** on the next launch. You can also open **Settings → Support → Submit diagnostic log**. Review the local report and choose **Copy log** to share it manually. Opening the report does not send it anywhere.

If a collection edit fails, the log can show which step failed, the reason and the number of requests. It omits song titles, account IDs and raw Pandora replies.

### Measure station preloading

Station preloading works on a normal launch whenever **Preload next station** is on in the mix. For a timing report, fully quit Panedora, including the tray icon. From a desktop checkout with dependencies installed, run `npm start -- --preload-station-mode`. This flag only enables diagnostics.

Play a mix, let a few songs finish naturally and try some skips. **Before quitting or signing out**, use **Settings → Support → Submit diagnostic log → Copy log**. The optional `shuffleModes.summary` covers up to 300 recent events in memory. The report uses station numbers and omits station names, song names, playback tokens and URLs.

- Each `preload` attempt shows the initial mode, any requested change and its outcome. `changeMs` includes the final eligibility check. `readyMs` measures the time from beginning preparation to a usable audio buffer.
- Compare `beforeStart`, `reported`, `trackModeHint` (when available) and `usedPreloadedAudio`. A ready buffer can still be discarded at the switch. Look for `fallback` on a miss.
- `switchToPlayingMs` measures from the start of the station switch in Panedora until the audio element reports playback. Pauses during a switch are excluded. The summary separates skips and natural endings, with median, 95th percentile and maximum times in milliseconds.

Start normally with `npm start` to turn off timing reports. The separate command below records song selection details instead.

### Check the listening mode in a local shuffle

From a desktop checkout with dependencies installed, run `npm start -- --shuffle-diagnostics`. Choose **Edit mix → My Station → Save and play**. Let a few songs finish naturally and skip a few others. Open the diagnostic log and copy it **before quitting or signing out**. Opening the station individually can restore its previous mode.

The optional `shuffleModes` section keeps the last 60 events in memory. Station numbers are local to this run. A `heard` event means audio played. A `failed` event records a failed playlist or mode check. Preparing the next song alone adds no song to the log.

- `savedReturnMode` is the mode Panedora had already saved to restore on individual playback. A null value means there was no pending restore when this turn began. Check `beforeStart` for the live mode Pandora reported at the time.
- Compare `requested`, `beforeStart`, `changes`, `target` and `reported`. The list of changes covers the foreground switch. The mode may have changed earlier during preload, or the station can reset itself when started. **Unknown** means Pandora supplied no usable mode. Optional playlist and track mode hints are separate from the station check.
- `playlist` describes where the song came from. `usedPreloadedAudio` says whether the buffered audio itself played. `sameAsDiscardedFirstSong` compares recording IDs when Panedora replaced an initial playlist. A null result means there was too little information to compare.
- `stationArtistPositions` lists every song whose artist matches the station name, allowing a trailing “Radio”. Compare these positions with `pick` in Pandora’s original playlist, counting songs from 1. A missing station name gives a null result. `artistUnknownPositions` flags missing artist names. Renamed stations and multiple seeds can make this comparison misleading.
- `selection` shows the active preferences, songs considered at playback and how Panedora chose among them. `changedPick` tells you if it passed over the first eligible song. With both preferences enabled, avoiding a repeat from the past 12 hours takes priority over preferring unthumbed songs. Ties keep Pandora’s order. For a queue spanning two playlists, `positionBasis` and `queuePick` identify positions in the remaining queue.

The trace can explain Panedora’s pick, but only Pandora knows why it offered those songs. The trace adds no Pandora requests. It can show which positions were recent or thumbed. It excludes thumb direction, names, recording and station IDs, URLs and playback tokens. A normal launch leaves tracing off.

[Report a bug](https://github.com/MitchellBrovarnik/Panedora/issues) with your operating system, Panedora version, steps to reproduce and what you expected to happen. Use [Discussions](https://github.com/MitchellBrovarnik/Panedora/discussions) for feature ideas.

If Panedora makes listening on your desktop a little better, consider starring the repo.

## License and disclaimer

### A note to developers

Panedora is source-available for educational purposes under [CC BY-NC-ND 4.0](LICENSE.md). You’re welcome to explore and learn from the code. You may share the unmodified work with attribution for noncommercial purposes, but the license does not permit distributing modified versions. To help prevent abuse of the legacy Pandora API, please leave the Pandora backend integration unchanged.

Bundled assets retain their own licenses. [Inter](assets/Inter-OFL.txt) and the [Boxicons font](docs/assets/Boxicons-OFL.txt) use the SIL Open Font License 1.1. [Boxicons CSS](docs/assets/Boxicons-MIT.txt) uses MIT. Inter comes from the [official project](https://github.com/rsms/inter/tree/353b61b9f4430d5f420d56605a6e7993e0941470). The website uses Boxicons 2.1.4 with local font paths.

Panedora is an independent, unofficial project for personal, noncommercial and educational use. It is unaffiliated with Pandora Media, LLC or its parent company, Sirius XM Holdings Inc. Pandora is a registered trademark of Pandora Media, LLC. This repository includes no proprietary Pandora assets or code.
