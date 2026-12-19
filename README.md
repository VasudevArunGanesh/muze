# Muze

Muze is a local-first desktop music player for Windows. It scans a music folder on your machine, builds an artist and album library, plays your files locally, and gives you a focused interface for browsing, rating, reviewing, and revisiting your collection.

The app is built with Electron, React, TypeScript, Howler, Zustand, and electron-vite. The built-in YouTube download feature is powered by [yt-dlp](https://github.com/yt-dlp/yt-dlp) and ffmpeg (bundled automatically — no separate install required).

## Features

### Library-first music browsing

![Muze library view placeholder](docs/images/library-view.png)

Browse your collection by artist, album, song, rating, or recently played tracks. Muze reads your folder structure and audio metadata to build a clean local library without requiring a cloud account or streaming service.

### Artist and album views

![Muze artist view placeholder](docs/images/artist-view.png)

Artists are grouped from folders inside your music directory. Albums use embedded metadata where available, and album covers are loaded from common image filenames such as `cover.jpg`, `folder.png`, `album.webp`, and similar files.

### Download from YouTube

![Muze download view placeholder](docs/images/download-view.png)

Paste a YouTube video or playlist link to add a track straight into your library. Muze fetches the title, artist, and thumbnail and lets you review or edit them before anything is downloaded — nothing touches disk until you confirm. Audio is downloaded, converted to MP3, tagged, and saved directly into the right `Artist/Album` folder, with the video thumbnail used as cover art if the folder doesn't already have one.

Playlist links download every track in playlist order (not alphabetical order) — each track gets a track-number tag so your library view keeps that order too — and one unavailable video in a playlist won't stop the rest from downloading.

This is the one feature in Muze that needs an internet connection: once to fetch the yt-dlp tool itself (a few seconds, cached afterward), and per download to reach YouTube. Everything else in Muze works fully offline.

### Full playback controls

![Muze player bar placeholder](docs/images/player-bar.png)

The bottom player bar includes playback, previous and next track controls, shuffle, repeat modes, volume, timeline scrubbing, and links back to the current artist or album.

### Mini player

![Muze mini player placeholder](docs/images/mini-player.png)

When the window is resized small enough, Muze switches into a compact mini player with the same music controls, cover art, blurred artwork background, and animated rain-glass effect.

### Fullscreen rain player

![Muze fullscreen player placeholder](docs/images/fullscreen-player.png)

The fullscreen player expands the mini player aesthetic across the whole display, using the current album or artist artwork as the basis for the background and rain effect.

### Ratings, reviews, and recent plays

![Muze ratings placeholder](docs/images/ratings-view.png)

Rate songs and albums, write short reviews, and return to recently played tracks. Muze stores ratings, reviews, play history, and play counts locally in your app data directory (`muze-knowledge.db`).

### Local Knowledge Graph & Graph Explorer

![Muze graph explorer placeholder](docs/images/graph-explorer.png)

Muze indexes your local library into a local-first SQLite knowledge graph connecting files, recordings, primary and featured artists, collaborations, releases, works, genres, tags, ratings, and play events.

- **Interactive Graph Explorer:** Opens with a clean overview of artists linked by shared genres (`shares_genre`). Click any node to expand up to 25 top connections onto the canvas, or click an expanded node to collapse its branch.
- **Featured Artists & Collaborations:** Automatically extracts and links featured/guest artists (`featured_artist` and `collaborated_with` edges) from MusicBrainz credits and local track metadata without merging artist names together.
- **Focused Search & Entity Filters:** Search across artists, tracks, releases, and genres with deduplicated results; selecting a result isolates its neighborhood on the canvas, or filter visible entity types dynamically.
- **Play Neighborhood:** Inspect any Artist, Genre, Tag, Release, Work, or Track in the right detail sidebar and click **Play Neighborhood** (or **+ Queue**) to play all connected local tracks immediately.

### Sonic Walk (Graph-Powered Radio)

Turn on **Sonic Walk** from the player bar or any node in the Graph Explorer sidebar to start an endless radio session guided by your knowledge graph. Each next track is chosen across collaborations, shared genres, shared tags, and two-hop artist bridges—weighted by your personal ratings, recency avoidance, and artist variety—with a live indicator in the player bar explaining *why* the current track was chosen.

### Six Degrees of Music

![Muze six degrees placeholder](docs/images/six-degrees.png)

Find the shortest musical connection between any two artists, tracks, albums, or genres in your library using the **6 Degrees** panel in the Graph Explorer (or **Path** in any node's detail sidebar). Muze traces and highlights the chain on the canvas and builds a **Play This Bridge** transition playlist stepping from start to destination.

### Genre Galaxy, Enrichment Intelligence & Track Intelligence

![Muze genre galaxy placeholder](docs/images/genre-galaxy.png)

- **Genre Galaxy:** Visualizes the distribution of genres across your tracks and artists.
- **Enrichment Intelligence:** Tracks local indexing progress, entity/edge counts, and background resolution against MusicBrainz and AcoustID (`fpcalc` Chromaprint audio fingerprinting).
- **Track Intelligence:** Open detailed provenance on any song to see its canonical MusicBrainz ID, primary and featured artists, genres, tags, works, local file hash, and AcoustID fingerprint status.

### Customization

![Muze settings placeholder](docs/images/settings.png)

Choose a music folder, rescan your library, change the accent color, and adjust the base font size from the settings panel.

## Music Folder Layout

Muze works best with a folder structure like this:

```text
Music/
  Artist Name/
    artist.jpg
    Album Name/
      cover.jpg
      01 - First Song.flac
      02 - Second Song.flac
    Another Album (2024)/
      folder.png
      01 - Track.mp3
    Loose Single.m4a
```

Supported audio extensions include:

```text
.mp3, .flac, .wav, .alac, .m4a, .aac, .ogg, .wma, .aiff, .ape, .opus
```

Supported artwork extensions include:

```text
.jpg, .jpeg, .png, .webp
```

Artist images are detected from names such as `artist`, `photo`, `profile`, `avatar`, or `folder` in the artist folder. Album covers are detected from names such as `cover`, `folder`, `album`, `artwork`, or `front` in the album folder.

Loose audio files placed directly inside an artist folder appear under an automatic `Singles & Loose Tracks` collection. Tracks added through the built-in YouTube downloader are saved into this exact same layout automatically — as a loose single if you leave the album blank, or into `Artist/Album/` if you give one — so they behave identically to files you added yourself.

## Installation For Users

1. Download the latest Windows installer from the project's Releases page.
2. Run the Muze installer.
3. Launch Muze.
4. Select your music folder when prompted.
5. Let Muze scan your library.

After installation, your music stays on your computer. Muze reads local files and stores app data locally.

## Developer Setup

### Requirements

- Node.js 20 or newer
- npm
- Windows is the primary target for packaging

### Clone and install

```bash
git clone <repository-url>
cd muze
npm install
```

### Graph Enrichment

- need to download and paste fpcalc.exe at ./resources/bin
- [`fpcalc zip`](https://getmusicbee.com/download/plugins/fpcalc.zip)

### YouTube download feature

The download feature needs two extra packages on top of the base install:

```bash
npm install ffmpeg-static node-id3
```

- **ffmpeg-static** bundles a prebuilt ffmpeg binary per platform, used to convert downloaded audio to MP3.
- **node-id3** writes the ID3 tags (title, artist, album, track number, embedded cover art) onto the finished file.

`yt-dlp` itself isn't an npm dependency — Muze downloads the standalone executable directly from its GitHub releases the first time the feature is used, and caches it in the app's user-data folder for every download after that.

### Run in development

```bash
npm run dev
```

This starts the Electron development app through electron-vite.

### Build the app

```bash
npm run build
```

This compiles the Electron main process, preload script, and renderer into the `out/` directory.

### Create a Windows installer

```bash
npm run dist:win
```

Installer output is written to the `release/` directory.

If you're packaging with `asar` enabled (the electron-builder default), add this so ffmpeg's bundled binary is unpacked and runnable from inside the packaged app:

```json
{
  "build": {
    "asarUnpack": ["**/node_modules/ffmpeg-static/**"]
  }
}
```

## Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Start the Electron app in development mode. |
| `npm run build` | Build main, preload, and renderer output. |
| `npm run preview` | Preview the production build. |
| `npm run dist` | Build and package the app with electron-builder. |
| `npm run dist:win` | Build and create a Windows installer. |

## Project Structure

```text
src/
  main/          Electron main process, library scanner, SQLite knowledge graph, MusicBrainz/AcoustID enrichment, YouTube download engine
  preload/       Safe IPC bridge exposed to the renderer
  renderer/      React UI, player state, library views, knowledge graph visualizer, settings, styles
resources/       App icon, bundled binaries (fpcalc), and packaged resources
out/             Build output
release/         Installer output after packaging
```

## Local Data

Muze stores settings, ratings, reviews, play history, and the local SQLite knowledge graph (`muze-knowledge.db`) in Electron's app data directory for the current user. The music files themselves are not copied into the app; Muze keeps references to the files in your selected music folder.

Tracks added through the YouTube downloader are written directly into your selected music folder, alongside everything else — they aren't stored separately or treated differently once downloaded. The one thing Muze does cache in its app-data folder is the `yt-dlp` executable itself, so it doesn't need to be re-downloaded on every use.

## Notes

- Muze is designed as a local-first desktop app, not a streaming client. Core playback, library browsing, and querying your local knowledge graph work offline; internet access is only used for optional features (YouTube downloads, synced lyrics lookup, and background MusicBrainz/AcoustID metadata enrichment).
- The app is dark-themed.
- Windows packaging is configured through `electron-builder`.
- If screenshots are added, place them under `docs/images/` (such as `graph-explorer.png`, `six-degrees.png`, `genre-galaxy.png`, `enrichment-dashboard.png`, and `track-intelligence.png`) and ensure the filenames match the placeholders above.
