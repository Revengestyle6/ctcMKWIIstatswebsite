import { type CSSProperties, useCallback, useEffect, useRef, useState } from "react";
import { useSitePreference } from "../hooks/useSitePreference";
import "./SiteSettings.css";

const musicTracks = [
  "/media/audio/shared/track-01.mp3",
  "/media/audio/shared/track-02.mp3",
  "/media/audio/shared/track-03.mp3",
  "/media/audio/shared/track-04.mp3",
  "/media/audio/shared/track-05.mp3",
  "/media/audio/shared/track-06.mp3",
  "/media/audio/shared/track-07.mp3",
  "/media/audio/shared/track-08.mp3",
  "/media/audio/shared/track-09.mp3",
  "/media/audio/shared/track-10.mp3",
  "/media/audio/shared/track-11.mp3",
  "/media/audio/shared/track-12.mp3",
  "/media/audio/shared/track-13.mp3",
  "/media/audio/shared/track-14.mp3",
  "/media/audio/shared/track-15.mp3",
  "/media/audio/shared/track-16.mp3",
  "/media/audio/shared/track-17.mp3",
];

const iconPaths = {
  settings: "M4 6h5m4 0h7M4 12h10m4 0h2M4 18h3m4 0h9M9 4v4m5 2v4m-3 2v4",
  close: "m6 6 12 12M18 6 6 18",
  previous: "M6 5v14m13-14-10 7 10 7Z",
  next: "M18 5v14M5 5l10 7-10 7Z",
  play: "m9 5 11 7-11 7Z",
  pause: "M9 5v14m6-14v14",
  volume: "M11 5 6 9H3v6h3l5 4V5Zm4 4a4 4 0 0 1 0 6m2-9a8 8 0 0 1 0 12",
};

const iconButtonClass =
  "grid size-11 shrink-0 place-items-center rounded-full text-slate-200 outline-none hover:bg-white/10 hover:text-white active:bg-white/15 motion-safe:transition-colors league-focus-ring";

function Icon({
  name,
  className = "size-5",
}: {
  name: keyof typeof iconPaths;
  className?: string;
}) {
  return (
    <svg
      aria-hidden="true"
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={iconPaths[name]} />
    </svg>
  );
}

function MediaTransport({
  item,
  action,
  onAction,
  onStep,
  active,
}: {
  item: "song" | "image";
  action: string;
  onAction: () => void;
  onStep: (direction: -1 | 1) => void;
  active: boolean;
}) {
  return (
    <fieldset
      className="flex shrink-0 items-center"
      aria-label={`${item === "song" ? "Music" : "Slideshow"} controls`}
    >
      <button
        type="button"
        aria-label={`Previous ${item}`}
        title={`Previous ${item}`}
        className={iconButtonClass}
        onClick={() => onStep(-1)}
      >
        <Icon name="previous" className="size-[1.0625rem]" />
      </button>
      <button
        type="button"
        aria-label={action}
        title={action}
        className={`${iconButtonClass} ${item === "song" ? "settings-play-button" : "bg-white/[0.08]"}`}
        onClick={onAction}
      >
        <Icon name={active ? "pause" : "play"} />
      </button>
      <button
        type="button"
        aria-label={`Next ${item}`}
        title={`Next ${item}`}
        className={iconButtonClass}
        onClick={() => onStep(1)}
      >
        <Icon name="next" className="size-[1.0625rem]" />
      </button>
    </fieldset>
  );
}

export default function SiteSettings({
  slideshowPaused,
  setSlideshowPaused,
  stepBackground,
}: {
  slideshowPaused: boolean;
  setSlideshowPaused: (paused: boolean) => void;
  stepBackground: (direction: -1 | 1) => void;
}) {
  const [musicEnabled, setMusicEnabled] = useSitePreference("musicEnabled");
  const [volume, setVolume] = useSitePreference("musicVolume");
  const [track, setTrack] = useState(() => Math.floor(Math.random() * musicTracks.length));
  const [playbackError, setPlaybackError] = useState("");
  const audioRef = useRef<HTMLAudioElement>(null);

  const playMusic = useCallback((audio: HTMLAudioElement) => {
    setPlaybackError("");
    void audio.play().catch((error: unknown) => {
      if (error instanceof DOMException && error.name === "AbortError") return;
      setPlaybackError(
        error instanceof DOMException && error.name === "NotAllowedError"
          ? "Your browser needs a click to resume music."
          : "Music could not play."
      );
    });
  }, []);

  useEffect(() => {
    if (audioRef.current) audioRef.current.volume = volume;
  }, [volume]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    const trackUrl = musicTracks[track];
    if (audio.getAttribute("src") !== trackUrl) audio.src = trackUrl;
    if (musicEnabled && audio.paused) playMusic(audio);
  }, [musicEnabled, playMusic, track]);

  function toggleMusic() {
    const audio = audioRef.current;
    if (!audio) return;
    setMusicEnabled(!musicEnabled);
    if (musicEnabled) {
      audio.pause();
      setPlaybackError("");
    } else {
      playMusic(audio);
    }
  }

  function playNextTrack() {
    setTrack((previous) => {
      const candidate = Math.floor(Math.random() * (musicTracks.length - 1));
      return candidate >= previous ? candidate + 1 : candidate;
    });
  }

  function stepSong(direction: -1 | 1) {
    const next = (track + direction + musicTracks.length) % musicTracks.length;
    const audio = audioRef.current;
    if (audio && musicEnabled) {
      audio.src = musicTracks[next];
      playMusic(audio);
    }
    setTrack(next);
  }

  const musicActive = musicEnabled && !playbackError;
  const musicAction = playbackError ? "Resume music" : musicEnabled ? "Pause music" : "Play music";
  const volumePercent = Math.round(volume * 100);

  return (
    <>
      <audio ref={audioRef} onEnded={playNextTrack} preload="none" />

      <button
        type="button"
        popoverTarget="site-settings"
        className="fixed bottom-4 right-4 z-50 flex min-h-11 items-center gap-2 rounded-full border border-white/15 bg-[#151922] px-3.5 text-sm font-semibold text-slate-100 shadow-lg outline-none hover:bg-[#222836] active:bg-[#2b3242] motion-safe:transition-colors league-focus-ring sm:bottom-6 sm:right-6"
      >
        <Icon name="settings" className="size-[1.0625rem] league-accent-text" />
        Settings
      </button>

      <section
        id="site-settings"
        popover="auto"
        aria-labelledby="site-settings-title"
        className="settings-popover fixed inset-auto bottom-[4.25rem] right-4 m-0 max-h-[calc(100dvh-5.25rem)] w-[21.5rem] max-w-[calc(100vw-2rem)] overflow-y-auto rounded-3xl border border-white/15 p-3 text-slate-50 sm:bottom-[4.75rem] sm:right-6"
      >
        <div className="mb-2 flex items-center justify-between pl-2.5">
          <h2
            id="site-settings-title"
            className="text-lg font-semibold leading-tight tracking-tight"
          >
            Site settings
          </h2>
          <button
            type="button"
            popoverTarget="site-settings"
            popoverTargetAction="hide"
            aria-label="Close settings"
            title="Close settings"
            className={iconButtonClass}
          >
            <Icon name="close" className="size-4" />
          </button>
        </div>

        <section
          aria-labelledby="settings-music"
          className="rounded-2xl bg-white/[0.055] px-3 py-2"
        >
          <div className="flex flex-wrap items-center justify-between gap-x-2">
            <div className="py-1">
              <h3 id="settings-music" className="text-sm font-semibold leading-5">
                Music
              </h3>
              <p className="text-xs leading-5 text-slate-300">
                Track {String(track + 1).padStart(2, "0")}
                {!musicEnabled && " · Off"}
              </p>
            </div>
            <MediaTransport
              item="song"
              action={musicAction}
              active={musicActive}
              onAction={() => {
                if (musicEnabled && playbackError && audioRef.current) {
                  playMusic(audioRef.current);
                } else {
                  toggleMusic();
                }
              }}
              onStep={stepSong}
            />
          </div>

          {musicEnabled && playbackError && (
            <div className="flex flex-wrap items-center justify-between gap-x-2 pt-2">
              <p role="status" className="text-xs leading-5 text-slate-300">
                {playbackError}
              </p>
              <button
                type="button"
                onClick={toggleMusic}
                className="min-h-11 rounded-md text-xs font-semibold text-slate-100 underline underline-offset-4 outline-none league-focus-ring"
              >
                Turn music off
              </button>
            </div>
          )}

          <div className="mt-1 grid min-h-11 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2.5 border-t border-white/10">
            <label htmlFor="music-volume" className="text-slate-300">
              <span className="sr-only">Volume</span>
              <Icon name="volume" className="size-4" />
            </label>
            <input
              id="music-volume"
              type="range"
              min="0"
              max="1"
              step="0.01"
              value={volume}
              aria-valuetext={`${volumePercent}%`}
              onChange={(event) => setVolume(event.currentTarget.valueAsNumber)}
              style={{ "--volume-fill": `${volumePercent}%` } as CSSProperties}
              className="settings-volume h-9 w-full min-w-0 cursor-pointer rounded-md outline-none league-focus-ring"
            />
            <span
              aria-hidden="true"
              className="min-w-9 text-right text-xs tabular-nums text-slate-300"
            >
              {volumePercent}%
            </span>
          </div>
        </section>

        <section
          aria-labelledby="settings-slideshow"
          className="mt-2 flex flex-wrap items-center justify-between gap-x-2 rounded-2xl bg-white/[0.055] px-3 py-2"
        >
          <div className="py-1">
            <h3 id="settings-slideshow" className="text-sm font-semibold leading-5">
              Slideshow
            </h3>
            <p className="text-xs leading-5 text-slate-300">
              {slideshowPaused ? "Paused" : "Rotating"}
            </p>
          </div>
          <MediaTransport
            item="image"
            action={slideshowPaused ? "Resume slideshow" : "Pause slideshow"}
            active={!slideshowPaused}
            onAction={() => setSlideshowPaused(!slideshowPaused)}
            onStep={stepBackground}
          />
        </section>
      </section>
    </>
  );
}
