import { useEffect, useState } from "react";

// The transcript and inspector can both display the same live call. Give all
// visible durations one time sample, and release the timer after the last one.
let sample: number | undefined;
let timer: number | undefined;
const listeners = new Set<(now: number) => void>();

export function useRunClock(active: boolean) {
  const [now, setNow] = useState(() => sample ?? Date.now());
  useEffect(() => {
    if (!active) return;
    listeners.add(setNow);
    if (timer === undefined) {
      sample = Date.now();
      timer = window.setInterval(() => {
        sample = Date.now();
        for (const listener of listeners) listener(sample);
      }, 1000);
    }
    setNow(sample ?? Date.now());
    return () => {
      listeners.delete(setNow);
      if (!listeners.size) {
        window.clearInterval(timer);
        timer = sample = undefined;
      }
    };
  }, [active]);
  return now;
}
