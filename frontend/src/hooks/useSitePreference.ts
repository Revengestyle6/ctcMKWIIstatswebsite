import { useState } from "react";

const defaults = {
  slideshowPaused: false,
  musicEnabled: false,
  musicVolume: 0.3,
};

type SitePreferences = typeof defaults;

export function useSitePreference<Key extends keyof SitePreferences>(key: Key) {
  const storageKey = `mkw-stats:settings:v1:${key}`;
  const [value, setValue] = useState(() => {
    const fallback = defaults[key];
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(storageKey) ?? "null");
      if (typeof saved === "number" && (saved < 0 || saved > 1)) return fallback;
      if (typeof saved === typeof fallback) return saved as SitePreferences[Key];
    } catch {
      // Use the default when storage is unavailable or invalid.
    }
    return fallback;
  });

  function update(next: SitePreferences[Key]) {
    setValue(next);
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      // The preference still applies for this visit.
    }
  }

  return [value, update] as const;
}
