import { create } from 'zustand'
import { Howl, Howler } from 'howler'
import type { Song } from '../types'
import { useLibraryStore } from './libraryStore'

// The spectrum analyser needs CORS-clean samples from streamed HTML5 audio.
// Set this before Howler assigns a source to each pooled audio element.
const howlerInternals = Howler as unknown as {
  _obtainHtml5Audio?: () => HTMLAudioElement
}
const obtainHtml5Audio = howlerInternals._obtainHtml5Audio?.bind(Howler)
if (obtainHtml5Audio) {
  howlerInternals._obtainHtml5Audio = () => {
    const audio = obtainHtml5Audio()
    audio.crossOrigin = 'anonymous'
    return audio
  }
}

interface PlayerStore {
  currentSong: Song | null
  queue: Song[]
  queueIndex: number
  isPlaying: boolean
  volume: number
  currentTime: number
  duration: number
  shuffle: boolean
  repeat: 'none' | 'one' | 'all'

  // Graph-powered Sonic Walk state
  sonicWalk: boolean
  sonicWalkReason: string | null
  sonicWalkHistory: string[]
  sonicWalkReasons: Record<string, string>
  sonicWalkLoading: boolean

  // Internal howl instance (not serialised)
  _howl: Howl | null
  _ticker: ReturnType<typeof setInterval> | null

  playSong: (song: Song, queue?: Song[]) => void
  playAlbum: (songs: Song[], startIndex?: number) => void
  startSonicWalk: (seedSong: Song, initialReason?: string) => Promise<void>
  toggleSonicWalk: () => void
  stopSonicWalk: () => void
  togglePlay: () => void
  next: () => void
  prev: () => void
  seek: (time: number) => void
  setVolume: (v: number) => void
  toggleShuffle: () => void
  cycleRepeat: () => void
  addToQueue: (song: Song) => void
  clearQueue: () => void
}

function buildHowl(song: Song, onEnd: () => void, onLoad: (duration: number) => void): Howl {
  return new Howl({
    src: [song.mediaUrl ?? song.filePath],
    html5: true,   // stream large files rather than loading into memory
    format: [song.format, 'mp3'],   // fallback format hint
    volume: usePlayerStore.getState().volume,
    onend: onEnd,
    onload: function (this: Howl) {
      onLoad(this.duration())
    },
    onloaderror: (_id, err) => {
      console.error('Howl load error:', err)
    }
  })
}

export const usePlayerStore = create<PlayerStore>((set, get) => {
  const playInternal = (song: Song, queue: Song[] | undefined, preserveSonicWalk: boolean) => {
    const state = get()

    if (state._howl) {
      state._howl.stop()
      state._howl.unload()
    }
    if (state._ticker) clearInterval(state._ticker)

    const newQueue = queue ?? (state.queue.length > 0 ? state.queue : [song])
    const newIndex = newQueue.findIndex(s => s.id === song.id)

    const howl = buildHowl(
      song,
      () => get().next(),
      (duration) => set({ duration })
    )

    const ticker = setInterval(() => {
      const h = get()._howl
      if (h?.playing()) {
        set({ currentTime: h.seek() as number })
      }
    }, 500)

    howl.play()
    window.muze.recordPlay(song.id).catch(() => {})

    const nextSonicWalk = preserveSonicWalk ? state.sonicWalk : false
    const nextHistory = nextSonicWalk
      ? [...state.sonicWalkHistory.filter(id => id !== song.id), song.id].slice(-30)
      : []
    const nextReason = nextSonicWalk
      ? (state.sonicWalkReasons[song.id] ?? state.sonicWalkReason ?? 'Walking the knowledge graph')
      : null

    set({
      currentSong: song,
      queue: newQueue,
      queueIndex: newIndex,
      isPlaying: true,
      currentTime: 0,
      duration: 0,
      sonicWalk: nextSonicWalk,
      sonicWalkReason: nextReason,
      sonicWalkHistory: nextHistory,
      sonicWalkReasons: nextSonicWalk ? state.sonicWalkReasons : {},
      _howl: howl,
      _ticker: ticker
    })
  }

  const fetchNextSonicWalkSong = async (fromSongId: string, history: string[]): Promise<{ song: Song; reason: string } | null> => {
    const allSongs = useLibraryStore.getState().getAllSongs()
    if (allSongs.length === 0) return null
    const songMap = new Map(allSongs.map(s => [s.id, s]))

    let step = await window.muze.getSonicWalkNext(fromSongId, history)
    if (!step && history.length > 1) {
      // If trail exhausted within history window, relax exclusion to just current track
      step = await window.muze.getSonicWalkNext(fromSongId, [fromSongId])
    }
    if (!step) return null
    const nextSong = songMap.get(step.songId)
    if (!nextSong) return null
    return { song: nextSong, reason: step.reason }
  }

  const bufferNextSonicWalk = async (fromSongId: string) => {
    const state = get()
    if (!state.sonicWalk || state.sonicWalkLoading) return
    // Only pre-buffer if we are at the tail of the queue
    if (state.queueIndex < state.queue.length - 1) return

    set({ sonicWalkLoading: true })
    try {
      const result = await fetchNextSonicWalkSong(fromSongId, get().sonicWalkHistory)
      const latest = get()
      if (!latest.sonicWalk || latest.currentSong?.id !== fromSongId) {
        set({ sonicWalkLoading: false })
        return
      }
      if (result) {
        const alreadyTail = latest.queue[latest.queue.length - 1]?.id === result.song.id
        set({
          queue: alreadyTail ? latest.queue : [...latest.queue, result.song],
          sonicWalkReasons: { ...latest.sonicWalkReasons, [result.song.id]: result.reason },
          sonicWalkLoading: false
        })
      } else {
        set({ sonicWalkLoading: false })
      }
    } catch {
      set({ sonicWalkLoading: false })
    }
  }

  return {
  currentSong: null,
  queue: [],
  queueIndex: -1,
  isPlaying: false,
  volume: 0.8,
  currentTime: 0,
  duration: 0,
  shuffle: false,
  repeat: 'none',
  sonicWalk: false,
  sonicWalkReason: null,
  sonicWalkHistory: [],
  sonicWalkReasons: {},
  sonicWalkLoading: false,
  _howl: null,
  _ticker: null,

  playSong: (song: Song, queue?: Song[]) => {
    playInternal(song, queue, false)
  },

  playAlbum: (songs: Song[], startIndex = 0) => {
    if (songs.length === 0) return
    playInternal(songs[startIndex], songs, false)
  },

  startSonicWalk: async (seedSong: Song, initialReason?: string) => {
    set({
      sonicWalk: true,
      sonicWalkReason: initialReason ?? 'Sonic Walk active',
      sonicWalkHistory: [seedSong.id],
      sonicWalkReasons: { [seedSong.id]: initialReason ?? 'Sonic Walk seed' },
      sonicWalkLoading: false
    })
    playInternal(seedSong, [seedSong], true)
    await bufferNextSonicWalk(seedSong.id)
  },

  toggleSonicWalk: () => {
    const state = get()
    if (state.sonicWalk) {
      set({ sonicWalk: false, sonicWalkReason: null, sonicWalkLoading: false })
      return
    }
    if (!state.currentSong) return
    const seed = state.currentSong
    // Trim queued songs beyond current index so Sonic Walk steers immediately from here
    const trimmedQueue = state.queueIndex >= 0
      ? state.queue.slice(0, state.queueIndex + 1)
      : [seed]
    set({
      sonicWalk: true,
      sonicWalkReason: 'Graph radio active',
      sonicWalkHistory: [seed.id],
      sonicWalkReasons: { [seed.id]: 'Graph radio active' },
      queue: trimmedQueue,
      queueIndex: trimmedQueue.length - 1,
      sonicWalkLoading: false
    })
    void bufferNextSonicWalk(seed.id)
  },

  stopSonicWalk: () => {
    set({ sonicWalk: false, sonicWalkReason: null, sonicWalkLoading: false })
  },

  togglePlay: () => {
    const { _howl, isPlaying } = get()
    if (!_howl) return
    if (isPlaying) {
      _howl.pause()
      set({ isPlaying: false })
    } else {
      _howl.play()
      set({ isPlaying: true })
    }
  },

  next: () => {
    const { queue, queueIndex, repeat, shuffle, sonicWalk, currentSong } = get()

    if (sonicWalk && currentSong) {
      const nextIndex = queueIndex + 1
      if (nextIndex < queue.length) {
        const nextSong = queue[nextIndex]
        playInternal(nextSong, queue, true)
        void bufferNextSonicWalk(nextSong.id)
        return
      }
      // Tail reached before buffer completed: fetch dynamically
      set({ sonicWalkLoading: true })
      void fetchNextSonicWalkSong(currentSong.id, get().sonicWalkHistory)
        .then(result => {
          const latest = get()
          if (!latest.sonicWalk) {
            set({ sonicWalkLoading: false })
            return
          }
          if (result) {
            const updatedQueue = [...latest.queue, result.song]
            set({
              sonicWalkReasons: { ...latest.sonicWalkReasons, [result.song.id]: result.reason },
              sonicWalkLoading: false
            })
            playInternal(result.song, updatedQueue, true)
            void bufferNextSonicWalk(result.song.id)
          } else {
            latest._howl?.stop()
            set({ isPlaying: false, currentTime: 0, sonicWalkLoading: false, sonicWalkReason: 'End of graph trail' })
          }
        })
        .catch(() => set({ sonicWalkLoading: false }))
      return
    }

    if (queue.length === 0) return

    if (repeat === 'one') {
      playInternal(queue[queueIndex], queue, true)
      return
    }

    let nextIndex: number
    if (shuffle) {
      if (queue.length === 1) {
        if (repeat === 'all') {
          nextIndex = 0
        } else {
          get()._howl?.stop()
          set({ isPlaying: false, currentTime: 0 })
          return
        }
      } else {
        const candidates = queue.map((_, i) => i).filter(i => i !== queueIndex)
        nextIndex = candidates[Math.floor(Math.random() * candidates.length)]
      }
    } else {
      nextIndex = queueIndex + 1
      if (nextIndex >= queue.length) {
        if (repeat === 'all') {
          nextIndex = 0
        } else {
          // End of queue
          get()._howl?.stop()
          set({ isPlaying: false, currentTime: 0 })
          return
        }
      }
    }

    playInternal(queue[nextIndex], queue, false)
  },

  prev: () => {
    const { queue, queueIndex, currentTime, _howl, sonicWalk } = get()

    // If more than 3s in, restart current song
    if (currentTime > 3) {
      _howl?.seek(0)
      set({ currentTime: 0 })
      return
    }

    const prevIndex = Math.max(0, queueIndex - 1)
    if (queue.length > 0) {
      playInternal(queue[prevIndex], queue, sonicWalk)
    }
  },

  seek: (time: number) => {
    const { _howl } = get()
    if (_howl) {
      _howl.seek(time)
      set({ currentTime: time })
    }
  },

  setVolume: (v: number) => {
    const { _howl } = get()
    if (_howl) _howl.volume(v)
    set({ volume: v })
    window.muze.saveSettings({ volume: v }).catch(() => {})
  },

  toggleShuffle: () => set(s => ({ shuffle: !s.shuffle })),

  cycleRepeat: () => set(s => ({
    repeat: s.repeat === 'none' ? 'all' : s.repeat === 'all' ? 'one' : 'none'
  })),

  addToQueue: (song: Song) => set(s => ({ queue: [...s.queue, song] })),

  clearQueue: () => {
    const { _howl, _ticker } = get()
    _howl?.stop()
    _howl?.unload()
    if (_ticker) clearInterval(_ticker)
    set({
      queue: [],
      queueIndex: -1,
      currentSong: null,
      isPlaying: false,
      sonicWalk: false,
      sonicWalkReason: null,
      sonicWalkHistory: [],
      sonicWalkReasons: {},
      sonicWalkLoading: false,
      _howl: null,
      _ticker: null
    })
  }
  }
})
