# Panedora

[![License: CC BY-NC-ND 4.0](https://img.shields.io/badge/License-CC%20BY--NC--ND%204.0-lightgrey.svg)](https://creativecommons.org/licenses/by-nc-nd/4.0/)

## Discord Rich Presence and Tune Your Station

**Discord Rich Presence.** Show your song, artist, album artwork, and playback progress on your Discord profile. Enable **Settings → Integrations → Share what I’m listening to on Discord** in Panedora. Sharing is off by default. The Discord desktop app must be running with activity sharing enabled.

**Tune your station.** Click the artwork in the play bar to open Now Playing, then choose a mode from **Tune your station** above Recently Played.

The themed menu shows the modes Pandora makes available for your station and account, such as Discovery, Deep Cuts, or Artist Only. Artist Only requires verified Pandora Premium access and an eligible station.

## Project Purpose
Panedora is a personal, educational, and experimental project created purely for fun. It was built as a creative exercise to explore modern UI design (Glassmorphism) and Electron-based desktop application development. This project is intended for personal use only and was developed with zero intent to cause harm, bypass security, or interfere with Pandora's business operations. It is shared as a demonstration of UI/UX design and technical integration.

![App Interface](screenshot.png?v=2)
*A preview of the Panedora immersive station library.* [Try the interactive demo](https://panedora.app/#demo-frame)

A premium, immersive Pandora desktop client built with Electron. Panedora features a fully theme-driven Glassmorphism design system, persistent session management, and an enhanced playback experience that goes far beyond the standard Pandora web player.

> [!IMPORTANT]
> **Pandora Plus or Premium subscription required.** Both plans let you listen to stations. With Premium, you can also play available songs and albums on demand.

> ### A Note to Developers
> This project is source-available and intended for educational purposes. You are free to explore and learn from the code. However, under the CC BY-NC-ND 4.0 license, you may not distribute modified versions of this software. Additionally, to prevent abuse of the legacy Pandora API, please do not modify or tamper with any of the application's backend logic.

## Recent Updates

See the [release notes](https://github.com/MitchellBrovarnik/Panedora/releases) for changes by version.

## Overview

Panedora is designed to provide the absolute best desktop listening experience for Pandora users. By providing real-time feedback synchronization with your Pandora account, it operates as a fully functional client — not just a web wrapper. Every visual element is driven by a live CSS custom property system, so the entire look of the app updates instantly whenever you switch themes or effects.

## Key Features

### New Home (Beta)

To try the redesigned homepage, choose **Settings → Appearance → Home layout → New Home (Beta)**. Pin favorite stations, edit a Shuffle mix, or open the larger player from the featured artwork. **Classic** remains the default. You can switch back at any time without losing your pins.

### Immersive Glassmorphism Design
*   **Theme-Driven Aesthetic:** The entire app background, accent colors, glows, and gradients are controlled by CSS custom properties that update at runtime. The look of the app is completely determined by whichever theme you have selected — there is no single fixed color scheme.
*   **10 Built-In Themes.** In **Settings → Appearance → Color theme**, choose Midnight Violet, Deep Ocean, Emerald Forest, Sunset Blaze, Rose Quartz, Arctic Frost, Neon Cyber, Classic Dark, or one of two adaptive themes.
*   **Adaptive (Dynamic).** Keeps the background dark and matches the accent color to the current album cover.
*   **Adaptive+ (Experimental).** Uses two colors or shades from the cover across the background, sidebar, cards, player, Waves and visualizers. Choose **Static** under **Background Effects** to keep the colors without the animation.
*   **Frosted Glass Panels:** The side navigation and footer player bar render as floating, translucent islands using `backdrop-filter: blur()` on a fully transparent Electron window.
*   **Detached Navigation & Player:** The sidebar and footer player render as separate floating panels with gap spacing between them, giving the interface a premium, native-app feel.
*   **Collapsible Sidebar:** The sidebar collapses into a sleek icon-only view (62px wide) and expands smoothly on hover (250px) to reveal labels, station names, and the sign-out button — maximizing content space at all times.
*   **Immersive Now Playing:** A full-bleed dedicated page for focused listening, featuring large album artwork, high-res track metadata, feedback controls, and your recently played history.
*   **Custom Frameless Window:** The application runs as a fully frameless, transparent Electron window with a custom drag-region title bar and standard minimize/maximize/close controls.

### Background Effects
In **Settings → Appearance → Background effects**, choose one of nine animations or **Static**. Each uses your theme’s colors.
*   **Waves**
*   **Orbs**
*   **Space**
*   **Grid**
*   **Particles**
*   **Rings**
*   **Reactive (Bars)**
*   **Reactive (Circle)**
*   **Reactive (Wave)**
*   **Static**

Your selected effect is saved and restored automatically on next launch.

### Enhanced Player Experience
*   **High-Quality Audio:** The client requests the `aacplus` (HE-AAC) streaming format, ensuring a clear and consistent listening experience.
*   **Seamless Playback Controls:** Standard controls (Play, Pause, Skip, Previous) integrated cleanly into a floating player footer. The previous button intelligently restarts the current track if you are more than a few seconds in, mirroring natural playback behavior.
*   **Immersive player.** Choose Fullscreen in Now Playing or press F11. Cinematic shows a large clock above the cover, with playback, seeking and volume below. Cinematic with Lyrics places the lyrics beside the cover. Both keep your chosen background effect. Search, switch stations or open Tune & recent without leaving fullscreen. Esc returns from a panel to the player. Press Esc again or F11 to leave.
*   **Mini Player.** Keep playback controls, artwork, and feedback within reach in a floating bar that stays on top of other windows. Enable **Settings → General → Use legacy miniplayer** for a taller, artwork-first layout the next time you open it.
*   **Volume normalization.** Enable **Settings → Playback → Normalize volume (Experimental)** to turn down louder tracks as they play. It’s off by default, and the level can take a few seconds to settle after a track change.
*   **Equalizer.** Enable **Settings → Playback → Equalizer** for five adjustable bands, presets and a saved custom curve. Panedora balances boosts across the frequency range and limits peaks after the volume control. Perceived loudness can still vary with the song. The EQ is off by default.
*   **Keyboard shortcuts.** Built-in media keys control play/pause and previous/next track. In **Settings → Shortcuts**, you can add custom bindings for those controls and for thumbs up and thumbs down. **Work in background** is on by default and lets custom shortcuts work while another app has focus.
*   **Song change notifications.** Turn on **Settings → Integrations → Song change notifications** for silent desktop notifications when a new track starts while the app is in the background. A visible always-on-top mini player suppresses these notifications.
*   **System tray and startup.** Open **Settings → General** to minimize or close to the tray or launch minimized. On Windows, Launch minimized starts Panedora on the taskbar even if both tray options are enabled. Installed Windows builds can start at sign-in. While Panedora is hidden in the tray, use the icon to control playback, show the player or quit. These options are off by default.
*   **Lyrics Button:** Show lyrics on Now Playing. Timed lyrics highlight and scroll with playback. When only plain text is available, scroll manually.
*   **Lyrics Highlight Styles:** Choose how the active lyric line is highlighted — Text Glow (scaled, glowing text), Pill Box (a tightly padded container border), or Full Line (a full-width background block).

### Intelligent Feedback & History System
*   **Reactive Feedback:** Thumbs Up and Thumbs Down tune the station you’re listening to. Panedora hides them when playing a song or album on demand.
*   **Smart Toggling:** Clicking an already-active feedback button calls the Pandora API to delete the feedback preference, rather than just toggling a local UI state.
*   **Colorblind mode.** Choose **Settings → Accessibility → Colorblind mode** to adjust the thumbs-up and thumbs-down indicators independently of the selected theme.
*   **Recently Played.** The Now Playing panel shows up to 20 tracks from the current session, with artwork and feedback status.
*   **History.** Use the sidebar clock to enable local history for 30, 90 or 365 days or indefinitely. Off by default. Search, filter by station or time range, export JSON or clear the archive. It stores metadata and approximate listening time in a separate IndexedDB database for each login. This survives sign-out and is accessible to anyone with access to your local profile. It excludes audio, credentials and playback tokens.
*   **Statistics and Wrapped.** History includes all-time statistics and a yearly recap. Only saved plays on this device count. Use Save recap as PNG to export a card. Nothing is posted automatically.
*   **Undo Dislike:** If you dislike a song (which automatically skips it), you can find it in your history panel and click the "Undo" button to instantly remove the negative feedback via the Pandora API, returning the track to your rotation.
*   **Live Synchronization:** The history list updates in real time as songs change or feedback is toggled, with no manual page refresh required.

### Station Library
*   **Shuffle Stations.** Choose **Edit mix** on the Shuffle Stations card in Home or Library.
    *   **Pandora Shuffle** plays your usual Pandora mix. Choose it to use the same station selection across devices. Edit that selection in Pandora.
    *   **Custom · Local** lets you save separate mixes like *Focus* and *Weekend* on this device without changing your Pandora mix. Pick stations, use **Select all** for every eligible station, or start with **Copy from Pandora** when available. Your mixes and last selection return when you sign back in with the same account on this device.

        Panedora plays one song from each selected station per round in **My Station** mode. Switching stations can take a moment. Open a station directly and Panedora restores its previous mode, such as **Artist Only**, if still available.
*   **Home Screen:** Displays a time-aware greeting ("Good Morning", "Good Afternoon", "Good Evening") and organizes your stations into two grids: "Jump Back In" (your 6 most recently played) and "More from Your Collection" (the next 6 by recency).
*   **Full Library View:** The Library page shows all your stations sorted alphabetically with a live filter input — type to narrow down results instantly as you type, with a debounced update and preserved cursor position.
*   **Search.** On Pandora Premium, select a song to play that recording or an album to play its tracks in order. Select an artist to browse their top songs and albums, then choose **Start artist radio** to start their station. On Pandora Plus, selecting an artist starts their station directly. Use **Start radio** on a song result to create a station based on that song.

### Robust Session Management
*   **Device takeover.** If Pandora is playing on another device, choose **Let me listen** to switch playback here or **Let them listen** to keep Panedora paused.
*   **Secure Authentication:** Signs in directly with Pandora, generating and managing the required auth tokens and CSRF tokens for all subsequent requests.
*   **Pandora Verification (Experimental):** Human-check support is implemented for sign-in, with a separate CAPTCHA window and automatic retry after completion. It has been tested with simulated challenges; verification against a live Pandora CAPTCHA still needs confirmation.
*   **Clean Sign Out:** A dedicated sign-out process permanently wipes session tokens, pauses active streams, and safely tears down the player state to prevent ghost playback or infinite reload loops.

### Update Notices
Release builds containing the update checker look for a newer stable GitHub release at launch and every 24 hours while the app remains open. Time spent asleep or hibernating counts toward that interval; if a check is due, the app checks when the computer wakes or you return to its window. Music does not need to be playing. Failed checks retry quietly after 15 minutes, with longer waits for repeated failures or GitHub rate limits. A small pill centered above the page content offers **Download update** or **Later**, while navigation and playback controls remain usable. Download opens the project's GitHub release page; Later postpones that version's reminder for 24 hours. The pill stays hidden in mini mode and while another app dialog is open, and does not move keyboard focus.

Older versions without this checker need one manual update before they can display notices for later releases. Development checkouts do not check automatically.

When you upgrade to **v1.2.9**, **What’s new** shows the highlights once in the main player after sign-in. You can reopen it from **Settings → Support → What’s new** in v1.2.9. Fresh installs and other release versions skip the automatic popup.

To preview the dialog from source, run `npm start -- --preview-whats-new`. The preview leaves the installed version marker alone.

### Discord Rich Presence
Builds configured for Discord include an optional Discord switch in **Settings → Integrations** to share the current song, artist, album artwork, and playback progress as a Listening activity. Sharing is off by default. Pausing keeps the song and artwork visible with a **Paused** label. The song progress bar disappears, though Discord may still show its own elapsed-activity clock. Discord's desktop app must be running with activity sharing enabled. Panedora reconnects quietly if Discord is opened later.

Maintainers only need to configure one public Discord Application ID for all installations; users do not need their own developer application. See the [Discord setup and testing guide](docs/discord.md).

## Technical Architecture

Panedora is built using a modern Electron stack, emphasizing security and separation of concerns:

*   **Main Process (`main.js`):** Acts as the orchestrator. It manages the application lifecycle, handles all API requests to Pandora from the secure Node.js context, builds playlist queues, manages the `songHistory` array, controls the Mini Player window state, and exposes functionality to the renderer via IPC handlers.
*   **Pandora API Controller (`pandora-api.js`):** A dedicated class that handles all communication with Pandora's backend REST endpoints. It routes requests through Electron's `net.fetch` (Chromium's native network stack) and manages auth token and CSRF token lifecycle.
*   **Renderer Process (`renderer.js`):** The frontend layer. Built with vanilla JavaScript, HTML5, and CSS3. Handles all DOM rendering, routing between pages (Home, Search, Library, Now Playing, Settings), audio playback via the HTML5 `<audio>` element, the full theme and background effect system, lyrics fetching and rendering, and the Adaptive theme color extraction algorithm.
*   **Audio Visualizer (`visualizer.js`):** A standalone class powered by the Web Audio API. Initializes an `AudioContext`, taps into the HTML5 audio element via a `MediaElementSource`, and drives three Canvas-based reactive visualizer styles (Bars, Circle, Wave) with configurable FFT sizes and smoothing.
*   **Preload Script (`preload-ui.js`):** Establishes a secure IPC bridge using Electron's `contextBridge`. Context isolation is enabled, meaning the renderer has zero direct access to Node.js or Electron APIs — all privileged calls go through the explicitly exposed `window.api` surface.
*   **Styling (`styles.css`):** Built entirely on CSS custom properties (variables) for the theme system. Employs CSS Grid, Flexbox, `backdrop-filter`, CSS animations, and a transparent/frameless window setup to achieve the Glassmorphism aesthetic.

## Automated Builds & Releases
This project utilizes a GitHub Actions Continuous Integration (CI/CD) pipeline. Whenever a new version tag is published, the workflow automatically provisions Windows, macOS, and Linux runners to build the application and attaches the ready-to-use `.exe`, `.dmg`, and `.AppImage` installers to the [Releases](https://github.com/MitchellBrovarnik/Panedora/releases) page.

You do **not** need to compile the application locally. Simply navigate to the Releases tab to download the platform-specific installer for your system.

### Windows SmartScreen Notice
> **Note:** Windows may show a SmartScreen warning saying **"Windows protected your PC"** when you run the installer. This is normal for apps from independent developers that haven't purchased a code signing certificate. To install:
> 1. Click **"More info"**
> 2. Click **"Run anyway"**
>
> This project is source-available — you can review the full source code right here to verify it's safe.

### Uninstalling on Windows

The uninstaller keeps your local data by default so your settings and saved sign-in are available if you reinstall. Select **Also remove local Panedora data** to remove settings, saved sign-in, and diagnostic logs for your Windows profile.

### macOS Gatekeeper Notice
> **Note:** macOS may block the app with a message saying **"Panedora is damaged and can't be opened"**, **"Panedora can't be opened because it is from an unidentified developer"**, or **"Apple could not verify"**. This is normal for apps that aren't distributed through the Mac App Store or signed with an Apple Developer certificate.
>
> **If you see the "damaged" message**, open **Terminal** and run:
> ```
> xattr -cr ~/Downloads/<the downloaded .dmg file>
> ```
> Replace `<the downloaded .dmg file>` with the actual filename you downloaded (e.g. `Panedora-1.0.0-arm64.dmg`). Then open the `.dmg` again and drag Panedora to Applications as usual.
>
> **If you see the "unidentified developer" message**, try:
> 1. Right-click (or Control-click) the app and select **"Open"**
> 2. Click **"Open"** in the dialog that appears
>
> Or go to **System Settings → Privacy & Security** and click **"Open Anyway"** next to the blocked app message.

## Usage

1. **Sign in.** Launch Panedora and sign in with an active Pandora Plus or Premium account. An internet connection is required.
2. **Library Navigation:** Your stations populate the Home screen in two grids. Click any station card to begin playback. Use the Library page to browse and filter your full collection alphabetically.
3. **Now Playing:** Click the album artwork in the footer player bar to open the full Now Playing view, which includes large artwork, track metadata, feedback buttons, and your Recently Played history.
4. **Curating & History:**
   *   Use the **Thumbs Up** / **Thumbs Down** buttons to inform Pandora's algorithm of your preferences.
   *   Review your recently played tracks in the panel on the right side of the Now Playing page. Click **Undo** on any disliked track to remove the negative feedback from your Pandora account.
   *   Click the artwork in the play bar to open the expanded song/history view. Use **Tune your station** above Recently Played to choose from Pandora's available modes. Once the new mode and its songs are confirmed, playback switches to the first new song and resumes even if it was paused. Failed changes keep the current song and its playback state. Pause works normally once the new song starts.
5. **Lyrics:** Click the **Lyrics** button in the player footer to display synchronized, scrolling lyrics over the Now Playing page.
6. **Mini Player.** Click the **Mini Player** button to open the floating player. You can choose the legacy layout in Settings.
7. **Settings.** Use the sidebar gear to change your Home layout, theme, background and lyrics under **Appearance**. Search across categories by name or try terms like “EQ” and “tray.” Press **Esc** in the search box to clear it. **Reset to defaults** asks for confirmation and affects only the selected category.
8. **Sign Out:** Hover over the left sidebar to expand it, then click the **Sign Out** button at the bottom to safely end your session.

## Diagnostics and Support

Open **Settings → Support → Submit diagnostic log** to review recent app events. Select **Copy log** to share them in a GitHub issue. The log is stored locally and shared manually. After an interrupted session, Panedora may offer a **Review log** button the next time it opens. [GitHub Issues](https://github.com/MitchellBrovarnik/Panedora/issues)

## Current Limitations

*   **On-demand availability.** Playing a specific recording requires a verified Pandora Premium session and on-demand rights for that recording. Panedora checks the track and album returned by Pandora before playing. Playback stops by default after a single song or the last album track. Premium listeners can choose Settings → Playback → After on-demand playback to restart their previous station or start song radio. Song radio can add a station to the Pandora collection. Without a previous station, Return stops playback. Pandora can decline a selection because of licensing, subscription status, or an active stream on another device. [Pandora subscription comparison](https://developer.pandora.com/docs/getting-started/pandora-subscriptions-and-apis/)

## Privacy and Security

Panedora is designed with user privacy as a priority:
*   **Direct Authentication:** Your credentials are used to sign in to Pandora. Saved passwords are encrypted locally using the operating system's secure storage when available, with an app encryption fallback.
*   **Local Storage Only:** Authentication tokens and encrypted credentials are stored locally on your machine in your user data directory. All auth data is cleared on sign-out.
*   **Optional Discord Sharing:** When enabled, Panedora sends the current song title, artist, album, artwork URL, and playback timestamps to your local Discord client for display on your profile, subject to Discord's activity privacy settings. Discord fetches the artwork from its public URL. Pandora credentials, session tokens, and audio URLs are never included.
*   **No Analytics or Ad Trackers:** Panedora includes no analytics or advertising trackers. Pandora handles authentication and playback; lyrics requests send the artist and song title to LRCLIB when you use Lyrics. Release builds with the update checker request GitHub's latest public release. These services receive normal network information such as your IP address, but lyrics and update requests do not include your Pandora credentials. Fonts are bundled with the app instead of fetched from Google Fonts.

## License

This project is **source-available** under the [CC BY-NC-ND 4.0](https://creativecommons.org/licenses/by-nc-nd/4.0/) License. You are free to view and study the source code, but commercial use and derivative distribution are not permitted. See the LICENSE file for details.

Bundled third-party assets retain their own licenses: [Inter](assets/Inter-OFL.txt) uses SIL OFL 1.1; the website's [Boxicons font](docs/assets/Boxicons-OFL.txt) uses SIL OFL 1.1 and its [CSS](docs/assets/Boxicons-MIT.txt) uses MIT. Inter is sourced from [the official project](https://github.com/rsms/inter/tree/353b61b9f4430d5f420d56605a6e7993e0941470); Boxicons is the upstream 2.1.4 package, with its font paths changed to local files.

## Disclaimer

This application is an unofficial, third-party client created for personal, non-commercial use and educational purposes. It is not affiliated with, endorsed by, or sponsored by Pandora Media, LLC, or its parent company, Sirius XM Holdings Inc. 'Pandora' is a registered trademark of Pandora Media, LLC. No proprietary Pandora assets or code are included in this repository.

> [!TIP]
> An active Pandora Plus or Premium subscription is required. See [Current Limitations](#current-limitations) for playback availability.
