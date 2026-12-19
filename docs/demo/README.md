# Website demo

The preview starts on **New Home (Beta)** with **Adaptive+**. Use the toolbar to toggle the two-color theme. Switch to **Classic** under **Settings → Appearance → Home layout**. Reset or reload to return to New Home. `demo.js` supplies fictional music and an in-memory player. The preview has no login, Pandora requests or audio.

Search for Northbound to browse an artist, try a song, play an album in order or start radio. In Library, choose Edit mix and switch to Custom. Copy sample mix picks up to three stations. Save keeps the current playback going, while Save and play starts the new selection. Reloading or choosing Reset clears all sample choices.

The first load shows a song at 0:44. Reset starts at 0:00 and clears Recently Played. Skip a track to see Previous for the first ten seconds, then Replay. Select one of the last eight songs from Recently Played to replay it. Replay and Previous share a 1.5-second cooldown.

The standalone demo and the landing page use the same player. The embedded window emits `demo-playback` after an update. The page reads `demoSnapshot()` and uses `api.player` and `seekToFraction()` to control the sample player. The seven covers live under `../assets/covers/`. Their precomputed color pairs in `demo.js` follow the same numeric IDs.

After changing the app UI or the demo adapter, run `npm run build:site-demo` and commit the regenerated `index.html`, `app.js`, and `app.css` here. The source check in `tests/site-demo.test.js` catches stale generated files.

The three reactive backgrounds receive synthetic analyser data. Motion pauses when the preview is out of view, the tab is hidden, or the visitor pauses it. Reduced-motion visitors start with motion off and can enable it themselves. Reset clears the sample session.
