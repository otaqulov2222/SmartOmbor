import { Capacitor, registerPlugin } from "@capacitor/core";
import { LocalNotifications } from "@capacitor/local-notifications";
import type { BackgroundGeolocationPlugin, Location } from "@capacitor-community/background-geolocation";
import { fetchServerWorkHours, sendAgentLocation, setTrackingFlag } from "./api";
import { DEFAULT_WORK_HOURS, isWithinWorkHours, type ServerWorkHours } from "./workHours";

const BackgroundGeolocation = registerPlugin<BackgroundGeolocationPlugin>("BackgroundGeolocation");

let watcherId: string | null = null;
let webWatchId: number | null = null;
let lastSentAt = 0;
let cachedHours: ServerWorkHours = DEFAULT_WORK_HOURS;
const MIN_INTERVAL_MS = 25_000;

export interface TrackerPoint {
  lat: number;
  lng: number;
  accuracy: number | null;
  at: number;
}

async function handleLocation(loc: {
  latitude: number;
  longitude: number;
  accuracy?: number;
  speed?: number | null;
  bearing?: number | null;
}, force = false): Promise<boolean> {
  if (!isWithinWorkHours(new Date(), cachedHours) && !force) return false;
  const now = Date.now();
  if (!force && now - lastSentAt < MIN_INTERVAL_MS) return false;
  lastSentAt = now;
  await sendAgentLocation({
    lat: loc.latitude,
    lng: loc.longitude,
    accuracy: typeof loc.accuracy === "number" && Number.isFinite(loc.accuracy) ? loc.accuracy : null,
    speed: typeof loc.speed === "number" && Number.isFinite(loc.speed) ? loc.speed : null,
    heading: typeof loc.bearing === "number" && Number.isFinite(loc.bearing) ? loc.bearing : null,
    source: Capacitor.isNativePlatform() ? "native" : "live",
  });
  return true;
}

export async function startTracking(
  onPoint: (p: TrackerPoint) => void,
  onError: (msg: string) => void,
  onWorkHours?: (h: ServerWorkHours) => void,
): Promise<void> {
  cachedHours = await fetchServerWorkHours();
  onWorkHours?.(cachedHours);

  if (Capacitor.isNativePlatform()) {
    try {
      await LocalNotifications.requestPermissions();
    } catch {
      // optional
    }
    if (watcherId) {
      await BackgroundGeolocation.removeWatcher({ id: watcherId }).catch(() => undefined);
      watcherId = null;
    }
    watcherId = await BackgroundGeolocation.addWatcher(
      {
        backgroundTitle: "Bordo Agent GPS",
        backgroundMessage: "Ish vaqtida joylashuv fonda kuzatilmoqda",
        requestPermissions: true,
        stale: false,
        distanceFilter: 25,
      },
      async (location?: Location, error?: { code?: string; message?: string }) => {
        if (error) {
          if (error.code === "NOT_AUTHORIZED") {
            onError("Joylashuv ruxsati berilmadi. Sozlamalardan «Har doim» ni tanlang.");
            try {
              await BackgroundGeolocation.openSettings();
            } catch {
              // ignore
            }
          } else {
            onError(error.message || "GPS xato");
          }
          return;
        }
        if (location) {
          onPoint({
            lat: location.latitude,
            lng: location.longitude,
            accuracy: location.accuracy ?? null,
            at: Date.now(),
          });
          try {
            await handleLocation(location);
          } catch (e) {
            onError(e instanceof Error ? e.message : String(e));
          }
        }
      },
    );
    await setTrackingFlag(true);
    return;
  }

  // Web fallback
  if (!navigator.geolocation) {
    onError("Brauzer GPS qo'llab-quvvatlamaydi");
    return;
  }
  webWatchId = navigator.geolocation.watchPosition(
    async (pos) => {
      onPoint({
        lat: pos.coords.latitude,
        lng: pos.coords.longitude,
        accuracy: pos.coords.accuracy ?? null,
        at: Date.now(),
      });
      try {
        await handleLocation({
          latitude: pos.coords.latitude,
          longitude: pos.coords.longitude,
          accuracy: pos.coords.accuracy,
          speed: pos.coords.speed,
          bearing: pos.coords.heading,
        });
      } catch (e) {
        onError(e instanceof Error ? e.message : String(e));
      }
    },
    (err) => onError(err.message),
    { enableHighAccuracy: true, maximumAge: 15_000, timeout: 25_000 },
  );
  await setTrackingFlag(true);
}

export async function stopTracking(): Promise<void> {
  if (watcherId) {
    await BackgroundGeolocation.removeWatcher({ id: watcherId }).catch(() => undefined);
    watcherId = null;
  }
  if (webWatchId != null) {
    navigator.geolocation.clearWatch(webWatchId);
    webWatchId = null;
  }
  await setTrackingFlag(false);
}
