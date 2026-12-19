# Panedora

[![Download Panedora](https://img.shields.io/badge/Download-Latest%20release-7254C7?style=for-the-badge&logo=github&logoColor=white)](https://github.com/MitchellBrovarnik/Panedora/releases/latest)
[![Try the demo](https://img.shields.io/badge/Try_the_demo-panedora.app-287A8C?style=for-the-badge)](https://panedora.app/#demo-frame)
[![License: CC BY-NC-ND 4.0](https://img.shields.io/badge/License-CC%20BY--NC--ND%204.0-555555?style=for-the-badge)](LICENSE.md)

An unofficial Pandora desktop player for **Windows, macOS and Linux**, with customizable themes, station mixes, mini players and synchronized lyrics.

**Independent project:** Panedora is not affiliated with, endorsed by, or sponsored by Pandora Media, LLC or its parent company, Sirius XM Holdings Inc.

> [!TIP]
> **An active Pandora Plus or Premium subscription is required.** Free Pandora accounts are not supported. Playback requires an internet connection.
>
> Both paid plans support stations. Premium also supports eligible on-demand songs, albums and the song queue. You can try the silent [interactive website demo](https://panedora.app/#demo-frame) without an account.

[Project purpose](#project-purpose) · [What's new](#whats-new-in-20) · [Getting started](#getting-started) · [New Home](#new-home-beta) · [Listening features](#listening-features) · [Privacy](#privacy-and-local-data) · [Architecture](#architecture) · [Development](#development-and-testing) · [Support](#support)

![Panedora desktop window with station artwork, sidebar navigation and playback controls](screenshot.png?v=2)

## Project purpose

Panedora is a personal, noncommercial and educational project I started for fun to explore modern desktop UI design, glassmorphism, streaming audio and Electron development. It is shared as a creative and technical learning project, with no intention of bypassing subscription requirements, circumventing security or interfering with Pandora's operations.

Panedora is free to download and continues to rely on your existing paid Pandora account.

## What's new in 2.0

| Feature | What you can do |
| --- | --- |
| **New Home (Beta)** | Pin stations, access saved mixes and enjoy a larger player. Classic remains the default. |
| **Custom Shuffle** | Create and save up to 50 station mixes with their own listening modes, without changing Pandora Shuffle. |
| **Smarter Shuffle** | Favor unrated songs and tracks you haven’t heard in the last 12 hours, with optional preloading for faster transitions. |
| **Song Replay** | Replay eligible songs directly from Recently Played on Plus and Premium. |
| **Premium Queue** | Queue and reorder songs, resume interrupted albums and choose what happens after on-demand playback ends. |
| **Listening History & Wrapped** | Save your listening history locally, explore your top artists and songs, and export yearly recaps. |
| **Adaptive+ & Fullscreen** | Enjoy dynamic two-tone artwork colors, cinematic layouts and synchronized lyrics. |
| **Equalizer** | Fine-tune your sound with five frequency bands and presets. |
| **Redesigned Settings** | Find controls with search, browse visual previews and reset individual categories. |
| **System Tray & Startup** | Keep music playing in the background, launch at sign-in or start minimized. |

[Full release notes and changelog →](https://github.com/MitchellBrovarnik/Panedora/releases)

## Player highlights

- **Two mini player layouts** — Keep playback controls on top of other windows. Each layout remembers its own position.
- **Ten themes, plus background effects** — Personalize colors, visualizers and lyric highlighting.
- **Tune your station** — Switch between the available Pandora station modes.
- **Discord Rich Presence** — Optionally show what you're listening to on your Discord profile.
- **Media keys and custom shortcuts** — Control playback without leaving your current app.

![Panedora wide mini player](docs/assets/mini-wide.png)

---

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

<details>
<summary><strong>Installation warnings, updates and Windows uninstall options</strong></summary>

Windows SmartScreen and macOS Gatekeeper may flag an unfamiliar or unsigned build. Check that the download came from this repository’s Releases page. If macOS reports a damaged disk image, download a fresh copy for your Mac before trying again.

Release builds check GitHub for updates at startup and every 24 hours. If a check comes due during sleep, Panedora checks again on wake or when you return. **Download update** opens the release page. **Later** postpones the reminder for that version by 24 hours. Older builds without the checker require a manual update.

The Windows uninstaller keeps your settings and saved sign-in by default. Select **Also remove local Panedora data** to delete those files and diagnostic logs for your Windows profile.

</details>

## New Home (Beta)

- **Classic** remains the default. It shows up to six recent stations under **Jump Back In** and the next six under **More from Your Collection**.

- **New Home (Beta)** puts a featured station beside your shortcuts. Pin favorites from Home or Library, edit a Shuffle mix, or click the featured artwork during playback to open the larger player. Premium listeners can replay eligible songs from **Play again**.

- **Pinned stations:** In Your Library, all your pins appear just below **Shuffle Stations**, newest first. Unpinned stations follow in alphabetical order. **Jump back in** shows up to eight of your newest pins (six in smaller windows). It skips the featured station and fills any open spots with recent stations.

| Action | How it works |
| --- | --- |
| Preview the layout | On upgrade to 2.0.0, Classic users can select **Try New Home** in **What’s new**. The preview uses your stations and leaves the saved layout unchanged. |
| End the preview | On Home, click **Exit preview** or press **Esc** to return to Classic and reopen **What’s new**. Music keeps playing. You can try the layout again before choosing **Got it**. |
| Save a layout | Choose **Settings → Appearance → Home layout** and select **New Home (Beta)** or **Classic**. Switching layouts preserves pins and saved mixes. |

The upgrade dialog appears after sign-in when the main window is visible. **Got it** dismisses it for this release. Signing out or restarting ends an unsaved preview. Both layouts remain available in Settings. Fresh installations skip the dialog.

## Listening features

### Station modes & Custom Shuffle

**Station modes:** On Now Playing, open **Tune your station** to see the modes Pandora offers for that station and account. Options can include Discovery, Deep Cuts and Artist Only. Artist Only requires Premium. A successful change starts the first song in the new mode, even if playback was paused. A failed change leaves the current song and playback state in place.

Choose **Edit mix** on the Shuffle Stations card in Home or Library. Filter stations by name and use the artwork to identify them.

- **Pandora Shuffle** uses the station selection saved with Pandora. Edit that selection in Pandora to keep it consistent across devices.
- **Custom · Local** lets you save up to 50 named mixes on this computer, separate from your Pandora Shuffle. Panedora plays one song from each selected station per round.
- **Listening modes:** Choose Discovery, Deep Cuts, Newly Released, Crowd Faves, Artist Only (Premium), Energy Boost, Relax or the default My Station. If a station doesn’t offer the chosen mode, it temporarily uses My Station. A brief notice appears once per affected station each Shuffle session outside the mini player. Opening a station directly restores its previous mode when available.

Name your mix and choose at least one station. **Copy from Pandora** can fill in the station list. Use **New mix** to save a different selection or listening preference; editing an existing mix’s name renames it.

### Smarter Shuffle

Each local mix has three optional settings. All start off.

- **Avoid recent repeats** favors songs you haven’t heard in the last 12 hours. With **History** on, the mix remembers plays on this device even after you restart or sign back into the same account. With History off, it uses only the current session. If every song Pandora offers is a repeat, the mix keeps playing.
- **Prefer unthumbed songs** favors songs you haven’t rated on the source station, based on the ratings Pandora sends. If all the choices have a thumbs up, the mix still plays one of them. With both preferences on, a song outside the 12-hour window wins over a recent repeat, even if you’ve thumbed it.
- **Preload next station (Experimental)** starts preparing one song and its artwork about a second into playback, once the current song has enough audio buffered. This can speed up early skips and natural transitions. The next song stays paused until the switch. An unused preload can cost extra data. Both song preferences work with preloading off. If the next station needs a mode change or the audio isn’t ready, Panedora switches normally.

**Resume your mix:** If you close Panedora while listening to Shuffle, New Home (Beta) features your last mix when you return. Choose **Play mix** to start a fresh round. Nothing plays automatically. Choosing a different mix in the picker won’t replace the featured mix until you listen to it.

**Mix shortcuts:** On New Home (Beta), Pandora Shuffle stays first, followed by your four most recently saved named mixes. If you have more, select **Choose mixes** to pick up to four or **Use latest four** to restore automatic ordering. **Edit mixes** always shows the full list under **Custom · Local**.

### Ratings & Song Replay

- **Thumbs up and down:** Ratings tune the station. To remove a rating, click the highlighted thumb again. If a thumbs-down skipped a song, find it under **Now Playing → Recently played** and click its highlighted thumbs-down. The panel keeps up to 20 previous tracks from this session, even with long-term history disabled. On-demand songs have no station rating controls.

- **Replay:** On stations and Shuffle, Replay restarts the current song. Plus and Premium listeners can also replay eligible songs from **Recently played** in Now Playing and the classic mini player. The separate **History** tab stays a listening log.

- **Previous:** On an album, the button shows Previous for the first 10 seconds of a track, then switches to **Replay**. Restarting the track gives you another 10 seconds to go back. The first track shows **Replay** from the start. The controls follow the playback options Pandora allows for each song.

- **Device takeover:** If Pandora is already playing on another device, **Let me listen** moves playback here. **Let them listen** keeps Panedora paused.

### Search and the Premium queue

- **Search:** Find artists, songs or albums. With Plus, selecting an artist starts their station. With Premium, you can browse an artist’s top songs and albums, play an eligible recording or start artist radio. Choose **Start radio** on a song result to create a station from it.

- **Queue and reorder:** Click **+** beside a song in Search or an eligible recent track to add it to **Up next**. Click the check mark to remove it. Open **Song queue** beside Lyrics. Drag a song to reorder it or focus it and press **Alt + ↑ / ↓**. Click a title to play it immediately. Both Home layouts share one queue. Each recording can appear once at a time. Signing out or quitting clears it.

- **Queue priority:** Queued songs play first when a track ends, you press Next or you give a station song a thumbs-down. If the queue interrupts an album, the next album track plays when the queue ends. Choosing a new song, album or station directly replaces that plan.

- **After-playback options:** Playback stops by default after the last on-demand song or album track. In **Settings → Playback → After on-demand playback**, Premium listeners can instead return to the previous station or start song radio. Song radio can add a station to your collection. You can skip the final song when Pandora allows it and the chosen destination is available. Returning to Shuffle continues the mix you were playing, even if you saved another mix in the meantime. Returning without a previous station stops playback.

Pandora determines [subscription and playback availability](https://developer.pandora.com/docs/getting-started/pandora-subscriptions-and-apis/). Individual recordings can be unavailable even with Premium.

### Mini player, fullscreen and lyrics

- **Always-on-top mini players:** Click Mini Player to keep a floating controller above your work. For a taller, artwork-first window, enable **Use legacy miniplayer** in **Settings → General** before opening it again. Each mini player remembers where you left it, including on a second monitor. The wide player also remembers its width.

- **Cinematic fullscreen:** Press **F11** for fullscreen. Choose **Cinematic** for a clock and large artwork or **Cinematic with Lyrics** for a side-by-side view. Search and switch stations without leaving fullscreen. **Esc** closes the current panel, then exits fullscreen.

- **Synchronized lyrics:** The Lyrics button opens lyrics in Now Playing. Timed lines follow playback automatically. When only plain text is available, scroll manually.

### Settings & personalization

Settings reopens on the last category you selected. Use the search box to find a control by name. Try “EQ” or “tray.” Press **Esc** in the search box to return to your previous category. **Reset to defaults** lists the affected preferences and asks for confirmation before resetting that category.

| Category | What you can change |
| --- | --- |
| **Appearance** | Choose a Home layout, one of ten themes, background effects and lyric highlighting. Adaptive matches the accent to the cover. Adaptive+ extends two colors across the player. Choose Static to keep the colors without animation. |
| **General** | Choose the mini player, startup and tray behavior. On Windows, Launch minimized starts on the taskbar even with tray options enabled. Installed builds can start at sign-in. |
| **Playback** | Enable the five-band EQ, save a custom curve or try experimental volume normalization. Both audio features start off. |
| **Shortcuts** | Add keys for playback and ratings alongside the standard media keys. **Work in background** lets custom bindings work while another app has focus. |
| **Accessibility** | Adjust thumbs-up and thumbs-down colors independently of the theme. |
| **Integrations** | Enable Discord sharing or silent song notifications. A visible, always-on-top mini player suppresses those notifications. |
| **Support** | Check the installed version and review diagnostic logs. |

### Listening History, Statistics & Wrapped

- **Listening History:** Off by default. Open the sidebar clock to keep plays for 30, 90 or 365 days, or indefinitely. Filter by station or date, search songs, export JSON or clear the archive.
- **Statistics & Wrapped:** Explore your listening habits using only plays saved on this device. Choose **Save recap as PNG** to export a yearly card. Nothing is posted automatically.

## Architecture

Built with Electron, vanilla JavaScript, HTML and CSS.

The main process selects tracks. The renderer owns the audio element and reports when playback actually starts. That distinction matters when a stream is buffering, the listener changes stations, or Discord needs an accurate playback position.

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

<details>
<summary><strong>Technical deep dive: playback state, audio processing, colors, history and Discord</strong></summary>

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

### Discord Rich Presence

[The Discord client](discord-rpc.js) communicates with the local desktop app through named pipes on Windows and Unix sockets on macOS and Linux. It buffers partial messages and matches acknowledgements to pending requests. [The presence controller](discord-presence.js) combines rapid updates and derives progress from timestamps, so a skip or seek can update the profile without sending a message every second.

If Discord closes, the controller retries in the background with increasing delays. Playback continues independently. [Discord setup and testing](docs/discord.md) covers the connection lifecycle and how to check the information shown on a profile.

</details>

## Development and testing

**A note to developers:** Panedora is source-available for learning and personal, noncommercial use. Under the CC BY-NC-ND 4.0 license, distribution of modified versions is not permitted. Please leave the Pandora backend integration unchanged.

For development, use Node.js 24 with npm to match the test and packaging workflows. The minimum Node.js version is 22.12.0.

```sh
npm ci
npm start
```

The first launch downloads the Electron binary. To prepare for offline development, run `npx install-electron` after `npm ci` while online. Installed builds include Electron and need no separate Node.js installation.

Run `npm start -- --preview-whats-new` to inspect the upgrade dialog without writing the installed-version marker. Source runs skip automatic update checks.

<details>
<summary><strong>Automated testing and release builds</strong></summary>

### Test coverage

The [test workflow](.github/workflows/tests.yml) runs over 400 automated tests, prepares the distribution and exercises the Electron player on Linux. A separate Windows job tests native keyboard shortcuts.

| Command | What it exercises |
| --- | --- |
| `npm test` | Node tests for playback, audio processing, history, settings and integrations, including renderer interactions in jsdom. |
| `npm run test:electron:player` | The real Electron window, preload bridge, IPC and audio element using intercepted network responses, fixture audio and a local Discord server. |
| `npx electron tests/electron-shortcuts-smoke.js` | Shortcut capture, assignment and playback controls on Windows. |

[Normalization tests](tests/volume-normalization.test.js) feed the meter sustained tones, short bursts and silence. [Discord tests](tests/discord-presence.test.js) split messages across socket reads and simulate missing acknowledgements. The [Electron player suite](tests/electron-player-smoke.js) checks device takeover, audio recovery, layout changes and the upgrade preview without a live Pandora account.

The Linux workflow also runs `npm run test:electron` to exercise [sign-in verification](tests/electron-verification-smoke.js) against a simulated challenge. Support for live Pandora challenges remains experimental.

### Builds and releases

Run `npm run prepare-dist` to assemble the application files under `dist/`. Use `npm run build` to package the app for the current platform with [electron-builder](electron-builder.config.js). When the desktop interface changes, regenerate the [website demo](scripts/build-site-demo.js) with `npm run build:site-demo`. Run `node scripts/build-site-demo.js --check` to verify the committed snapshot.

The [release workflow](.github/workflows/release.yml) takes the version from the release tag and builds on separate Windows, macOS and Linux runners. Each runner uploads its artifacts. Once all builds succeed, the upload job collects the installers and attaches them to the GitHub release, preserving existing release notes.

</details>

## Privacy and local data

**Listening history and Discord sharing are optional and off by default.** Panedora includes no analytics or advertising trackers.

- **Sign-in.** Panedora authenticates directly with Pandora. Saved passwords use Electron’s `safeStorage` when available, with an application-level encryption fallback. Sign out from the bottom of the sidebar to end the session. Signing out clears the queue and the current session’s Recently Played list. When you sign back in on this device, Panedora restores your local mixes, station order and **After on-demand playback** setting for that account. Device preferences also survive sign-out.
- **Listening history.** The optional archive stores track metadata, ratings and approximate listening time locally. It excludes credentials, stream URLs, playback tokens and audio. Signing out leaves the archive on disk. Anyone with access to the local profile may be able to read it.
- **External services.** Lyrics requests send the artist and title to LRCLIB. Update checks request the latest public release from GitHub. Neither includes Pandora credentials. Panedora bundles its fonts and includes no analytics or advertising trackers.
- **Discord.** Sharing is off by default. To enable it, open Discord on the same computer, allow activity sharing and turn on **Settings → Integrations → Share what I’m listening to on Discord**. Discord receives song and artist information, album details, the artwork URL and playback timestamps. Pausing keeps the song visible with a Paused label and removes the progress timestamps.

## Support

If you enjoy Panedora, consider giving the project a ⭐ on GitHub. Feedback and feature suggestions are always welcome!

After an interrupted session, Panedora may offer **Review log** on the next launch. You can also open **Settings → Support → Submit diagnostic log**. Review the local report and choose **Copy log** to share it manually. Opening the report does not send it anywhere.

[Report a bug](https://github.com/MitchellBrovarnik/Panedora/issues) with your operating system, Panedora version, steps to reproduce and what you expected to happen. Use [Discussions](https://github.com/MitchellBrovarnik/Panedora/discussions) for feature ideas.

## License and disclaimer

Panedora is source-available under [CC BY-NC-ND 4.0](LICENSE.md). You can study the source and share the unmodified work with attribution for noncommercial purposes. The license prohibits commercial use and distribution of modified versions. Please leave the Pandora backend integration unchanged.

Bundled assets retain their own licenses. [Inter](assets/Inter-OFL.txt) and the [Boxicons font](docs/assets/Boxicons-OFL.txt) use the SIL Open Font License 1.1. [Boxicons CSS](docs/assets/Boxicons-MIT.txt) uses MIT. Inter comes from the [official project](https://github.com/rsms/inter/tree/353b61b9f4430d5f420d56605a6e7993e0941470). The website uses Boxicons 2.1.4 with local font paths.

Panedora is an independent, unofficial third-party client for personal, noncommercial and educational use. It is not affiliated with, endorsed by, or sponsored by Pandora Media, LLC or its parent company, Sirius XM Holdings Inc. Pandora is a registered trademark of Pandora Media, LLC. This repository includes no proprietary Pandora assets or code.
