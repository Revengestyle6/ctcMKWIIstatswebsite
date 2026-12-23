import { type JSX, type Ref, useEffect, useImperativeHandle, useState } from "react";
import { useLeague } from "../context/LeagueContext";

export type BackgroundSlideshowControls = {
  step: (direction: -1 | 1) => void;
};

type BackgroundSlideshowProps = {
  paused: boolean;
  ref: Ref<BackgroundSlideshowControls>;
};

export default function BackgroundSlideshow({
  paused,
  ref,
}: BackgroundSlideshowProps): JSX.Element {
  const { league, config } = useLeague();
  return (
    <LeagueBackgroundSlideshow key={league} images={config.backgrounds} paused={paused} ref={ref} />
  );
}

function LeagueBackgroundSlideshow({
  images,
  paused,
  ref,
}: BackgroundSlideshowProps & { images: readonly string[] }): JSX.Element {
  const count = images.length;
  const [current, setCurrent] = useState(() => Math.floor(Math.random() * count));

  useImperativeHandle(
    ref,
    () => ({
      step(direction) {
        if (count < 2) return;
        setCurrent((index) => (index + direction + count) % count);
      },
    }),
    [count]
  );

  useEffect(() => {
    if (paused || count < 2) return;
    const timeout = setTimeout(() => {
      const candidate = Math.floor(Math.random() * (count - 1));
      setCurrent(candidate >= current ? candidate + 1 : candidate);
    }, 15000);
    return () => clearTimeout(timeout);
  }, [count, current, paused]);

  const imageUrl = images[current];

  return (
    <div className="fixed inset-0 z-0 overflow-hidden league-page-fallback" aria-hidden="true">
      {imageUrl ? (
        <img
          key={imageUrl}
          src={imageUrl}
          alt=""
          className="absolute inset-0 h-full w-full object-cover"
        />
      ) : (
        <div className="absolute inset-0 league-background-fallback" />
      )}
      <div className="absolute inset-0 z-10 bg-black/45" />
    </div>
  );
}
