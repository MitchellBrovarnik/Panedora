# Panedora

[![Download Panedora](https://img.shields.io/badge/Download-Latest%20release-7254C7?style=for-the-badge&logo=github&logoColor=white)](https://github.com/MitchellBrovarnik/Panedora/releases/latest)
[![Try the demo](https://img.shields.io/badge/Try_the_demo-panedora.app-287A8C?style=for-the-badge)](https://panedora.app/#demo-frame)
[![License: CC BY-NC-ND 4.0](https://img.shields.io/badge/License-CC%20BY--NC--ND%204.0-555555?style=for-the-badge)](LICENSE.md)

An unofficial Pandora desktop player for **Windows, macOS and Linux**, with customizable themes, station mixes, mini players and synchronized lyrics.

**Independent, unofficial project:** Panedora is not affiliated with, endorsed by, or sponsored by Pandora Media, LLC or its parent company, Sirius XM Holdings Inc.

> [!IMPORTANT]
> **Pandora Plus or Premium subscription required.** Panedora only works with an active Pandora Plus or Premium account and an internet connection. Free Pandora accounts are not supported.
>
> Both paid plans support stations. Premium also supports eligible on-demand songs, albums and the song queue. You can try the silent [interactive website demo](https://panedora.app/#demo-frame) without an account.

[Project purpose](#project-purpose) · [What's new](#whats-new-in-20) · [Getting started](#getting-started) · [Listening features](#listening-features) · [Privacy](#privacy-and-local-data) · [Architecture](#architecture) · [Development](#development-and-testing) · [Support](#support)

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

## Getting started

Download the installer for your operating system from the [latest release](https://github.com/MitchellBrovarnik/Panedora/releases/latest). **You do not need to compile the application locally.**

| Platform | Package | Installation |
| --- | --- | --- |
| **Windows** | `.exe` | Run the installer and choose the installation directory. |
| **macOS** | `.dmg` | Requires macOS 13 (Ventura) or later. Open the disk image and drag Panedora into Applications. |
| **Linux** | `.AppImage` or `.deb` | Make the AppImage executable and launch it, or install the Debian package with your package manager. |

1. Sign in with your Pandora Plus or Premium account. If Pandora requests verification, follow the separate verification window.
2. Choose a station on **Home** or browse **Your Library**.
3. Click the album artwork in the playback bar to open **Now Playing**.

### Windows SmartScreen Notice

> Windows may display **“Windows protected your PC”** for an unfamiliar or unsigned installer. If you downloaded Panedora from the official GitHub Releases page and trust the file, Windows may offer **More info → Run anyway**. If you are unsure about the download, do not continue.

### macOS Gatekeeper Notice

> macOS may warn that Panedora is from an unidentified developer or could not be verified. If you downloaded the correct build from the official GitHub Releases page and trust it, check **System Settings → Privacy & Security** for the app-specific **Open Anyway** option. See [Apple's guidance for opening apps safely](https://support.apple.com/en-us/102445).
>
> If macOS says that the app or disk image is damaged, download a fresh copy for your Mac. Do not disable Gatekeeper or ignore a damage or malware warning.

**Updates:** Release builds check GitHub at startup and every 24 hours. **Download update** opens the release page; **Later** postpones the reminder for that version.

**Uninstalling on Windows:** The uninstaller preserves your settings and saved sign-in by default. Select **Also remove local Panedora data** to delete them and local diagnostic logs.

## Listening features

### New Home (Beta)

**Classic remains the default.** Try the new layout through **Settings → Appearance → Home layout**. Pin favorite stations, access up to four saved mix shortcuts, open the larger player and replay eligible songs with Premium. Switch back to Classic whenever you like; pins and saved mixes are preserved.

### Stations & Custom Shuffle

- **Tune your station** directly in Now Playing using the modes available for your account and selected station.
- **Pandora Shuffle** uses your selections saved with Pandora.
- **Custom Shuffle** lets you save up to 50 named station mixes locally, each with its own listening mode. Panedora plays one song from each selected station per round. If a station does not support the chosen mode, the mix uses My Station for that station.

Choose **Edit mix** from Home or Library to create a mix or copy your Pandora selection.

### Smarter Shuffle

Each custom mix has three optional preferences, all off by default.

| Option | What it does |
| --- | --- |
| **Avoid recent repeats** | Favors songs you haven't heard in the past 12 hours. With Listening History enabled, recent plays are remembered across restarts. |
| **Prefer unthumbed songs** | Favors songs you haven't rated. Songs you've thumbed up can still play. |
| **Preload next station (Experimental)** | Buffers the next song and artwork in the background for faster transitions and skips. Unused preloads may consume extra data. |

Smart Shuffle uses the songs Pandora supplies. It cannot guarantee there will be no repeats or that every song will be unrated.

### Playback & radio

- **Thumbs up and down** tune your station. Click a highlighted rating again to remove it, including from Recently Played.
- **Song Replay** lets Plus and Premium listeners replay eligible radio songs directly from Recently Played. The separate History tab is a listening log.
- **Search** for songs, albums and artists. With Premium, play eligible recordings or browse an artist's catalog. With Plus, start stations from songs or artists.
- **Premium queue** — Add songs, drag to reorder them and resume interrupted albums. Choose whether Panedora stops, returns to your previous station or Shuffle mix, or starts song radio after on-demand playback.

Pandora determines [subscription and playback availability](https://developer.pandora.com/docs/getting-started/pandora-subscriptions-and-apis/). Individual recordings and actions may be unavailable even with Premium.

### Listening experience & personalization

![Panedora wide mini player](docs/assets/mini-wide.png)

- **Glassmorphism design** — Floating translucent panels, a collapsible navigation sidebar and artwork-driven colors.
- **Themes & visualizers** — Ten themes, including Adaptive and Adaptive+, along with animated backgrounds and audio-reactive bars, circles and waves.
- **Mini players & fullscreen** — Two always-on-top mini player layouts, cinematic fullscreen views and synchronized lyrics. Press **F11** for fullscreen.
- **Audio controls** — Five-band equalizer with presets, optional experimental volume normalization, media keys and custom shortcuts.
- **Redesigned Settings** — Searchable categories, visual previews, individual resets, system tray options and optional Discord Rich Presence.

### History, Statistics & Wrapped

Enable **Listening History** to save plays locally, search and filter the archive, export JSON and explore your listening habits. **Statistics and Panedora Wrapped** use only the history saved on your device. Download a yearly recap as a PNG. History is off by default and nothing is posted automatically.

## Architecture

Panedora is built with **Electron, vanilla JavaScript, HTML and CSS**, with Web Audio for visualizers and audio processing.

```mermaid
flowchart TD
    API["Pandora API"] <--> Main["Electron main process"]
    Main <--> Desktop["Tray, shortcuts and Discord"]
    Main <-->|IPC| Bridge["Preload bridge"]
    Bridge <--> UI["Renderer and audio"]
    UI --> Audio["Web Audio graph"]
    UI <--> History["IndexedDB history"]
```

- [Main process](main.js) — Handles playback state, station selection, playlists, the queue and desktop integrations.
- [Pandora client](pandora-api.js) and [catalog module](pandora-catalog.js) — Manage requests, sessions and on-demand selections.
- [Preload bridge](preload-ui.js) — Exposes named operations through Electron's context bridge. Context isolation is enabled and Node integration is disabled in the player.
- [Renderer](renderer.js), [Home](radio-home.js) and [styles](styles.css) — Shared player interface, themes, layout and artwork palette extraction.
- [Web Audio graph](visualizer.js) and [listening history](listening-history.js) — Local sound processing, visualizers and listening statistics.

## Development and testing

### A Note to Developers

> This project is source-available and intended for educational purposes. You are free to explore and learn from the code. However, under the CC BY-NC-ND 4.0 license, you may not distribute modified versions of this software. Additionally, to prevent abuse of the legacy Pandora API, please do not modify or tamper with any of the application's backend logic.

For local development, use Node.js 24 with npm (minimum Node.js 22.12.0).

```sh
npm ci
npm start
```

The first launch downloads Electron. Installed builds already include Electron and do not require Node.js.

- `npm test` — Automated tests for playback, settings, audio processing, history and integrations.
- `npm run test:electron:player` — Electron integration tests with sample responses and fixture audio.
- `npm run build:site-demo` — Regenerates the silent interactive website preview.

The [test workflow](.github/workflows/tests.yml) runs automated tests on GitHub Actions. See also [Discord setup and testing](docs/discord.md).

## Automated Builds & Releases

Panedora uses a [GitHub Actions build and release workflow](.github/workflows/release.yml). Publishing a version tag or release automatically builds the app on Windows, macOS and Linux runners and attaches the installers to the [Releases](https://github.com/MitchellBrovarnik/Panedora/releases) page.

**You do not need to compile the application locally.** Download your platform's installer directly from Releases.

For local packaging, run `npm run prepare-dist` and `npm run build`.

## Privacy and local data

**Listening history and Discord sharing are optional and off by default.** Panedora includes no analytics or advertising trackers.

- **Sign-in.** Panedora authenticates directly with Pandora. Saved passwords use Electron’s `safeStorage` when available, with an application-level encryption fallback. Sign out from the bottom of the sidebar to end the session. Signing out clears the queue and Recently Played for this session; saved mixes, listening history and preferences remain local.
- **Listening history.** The optional archive stores track metadata, ratings and approximate listening time locally. It excludes credentials, stream URLs, playback tokens and audio. Signing out leaves the archive on disk. Anyone with access to the local profile may be able to read it.
- **External services.** Lyrics requests send the artist and title to LRCLIB. Update checks request the latest public release from GitHub. Neither includes Pandora credentials. Panedora bundles its fonts.
- **Discord.** Sharing is off by default. To enable it, open Discord on the same computer, allow activity sharing and turn on **Settings → Integrations → Share what I’m listening to on Discord**. Discord receives song and artist information, album details, the artwork URL and playback timestamps. Pausing keeps the song visible with a Paused label and removes the progress timestamps.

## Support

If you enjoy Panedora, consider giving the project a ⭐ on GitHub. Feedback and feature suggestions are always welcome!

To share a diagnostic log, open **Settings → Support → Submit diagnostic log**, review the report and choose **Copy log**. Nothing is sent automatically.

[Report a bug](https://github.com/MitchellBrovarnik/Panedora/issues) with your operating system, Panedora version, steps to reproduce and what you expected to happen. Use [Discussions](https://github.com/MitchellBrovarnik/Panedora/discussions) for feature ideas.

## License and disclaimer

Panedora is source-available under [CC BY-NC-ND 4.0](LICENSE.md). You can study the source and share the unmodified work with attribution for noncommercial purposes. The license prohibits commercial use and distribution of modified versions. Please leave the Pandora backend integration unchanged.

Bundled assets retain their own licenses. [Inter](assets/Inter-OFL.txt) and the [Boxicons font](docs/assets/Boxicons-OFL.txt) use the SIL Open Font License 1.1. [Boxicons CSS](docs/assets/Boxicons-MIT.txt) uses MIT. Inter comes from the [official project](https://github.com/rsms/inter/tree/353b61b9f4430d5f420d56605a6e7993e0941470). The website uses Boxicons 2.1.4 with local font paths.

Panedora is an independent, unofficial third-party client for personal, noncommercial and educational use. It is not affiliated with, endorsed by, or sponsored by Pandora Media, LLC or its parent company, Sirius XM Holdings Inc. Pandora is a registered trademark of Pandora Media, LLC. This repository includes no proprietary Pandora assets or code.
