import { CheckCircle2, Crosshair, Maximize2, Minimize2, Map as MapIcon, Navigation, Route, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { kpiFetch, readAgentToken } from './api';
import { orderStopsByNearest } from './route-order';

export type RouteStop = {
  id: string;
  step: number;
  name: string;
  address?: string;
  phone?: string;
  lat: number;
  lng: number;
  exactGps?: boolean;
  unrouted?: boolean;
  debt?: string | number;
  visitedToday: boolean;
  visitedAt?: string | null;
  isNext?: boolean;
  distanceM?: number | null;
  agentName?: string;
};

export type AgentMarker = {
  id: string;
  fullName: string;
  lat: number | null;
  lng: number | null;
  heading?: number | null;
  speed?: number | null;
  visitedToday?: number;
  debtorsCount?: number;
};

type LatLng = { lat: number; lng: number; heading?: number | null; speed?: number | null };

let leafletPromise: Promise<any> | null = null;

function ensureLeaflet(): Promise<any> {
  const w = window as unknown as { L?: any };
  if (w.L) return Promise.resolve(w.L);
  if (leafletPromise) return leafletPromise;
  leafletPromise = new Promise((resolve, reject) => {
    if (!document.getElementById('leaflet-css')) {
      const link = document.createElement('link');
      link.id = 'leaflet-css';
      link.rel = 'stylesheet';
      link.href = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css';
      document.head.appendChild(link);
    }
    const script = document.createElement('script');
    script.src = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js';
    script.async = true;
    script.onload = () => resolve((window as unknown as { L?: any }).L);
    script.onerror = reject;
    document.head.appendChild(script);
  });
  return leafletPromise;
}

function bearingDeg(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const toDeg = (r: number) => (r * 180) / Math.PI;
  const dLng = toRad(lng2 - lng1);
  const y = Math.sin(dLng) * Math.cos(toRad(lat2));
  const x =
    Math.cos(toRad(lat1)) * Math.sin(toRad(lat2)) -
    Math.sin(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.cos(dLng);
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

function haversineM(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const rad = (n: number) => (n * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const x =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371000 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
}

/** Eng yaqin nuqta indeksi + masofa (m). */
function nearestOnPath(path: Array<[number, number]>, lat: number, lng: number) {
  let idx = 0;
  let dist = Infinity;
  for (let i = 0; i < path.length; i += 1) {
    const d = haversineM({ lat, lng }, { lat: path[i][0], lng: path[i][1] });
    if (d < dist) {
      dist = d;
      idx = i;
    }
  }
  return { idx, dist };
}

/**
 * Jonli GPS dan boshlab qolgan marshrut — strelka va chiziq orasida bo‘shliq qolmasin.
 * OSRM to‘liq path saqlanadi; harakatda faqat “qolgan” qismi chiziladi.
 */
function pathFromLive(path: Array<[number, number]>, lat: number, lng: number): Array<[number, number]> {
  if (!path.length) return [[lat, lng]];
  const { idx } = nearestOnPath(path, lat, lng);
  const rest = path.slice(idx);
  if (!rest.length) return [[lat, lng]];
  const head = rest[0];
  if (haversineM({ lat, lng }, { lat: head[0], lng: head[1] }) < 4) {
    return rest.length >= 2 ? rest : [[lat, lng], ...rest];
  }
  return [[lat, lng], ...rest];
}

function smoothHeading(prev: number | null, next: number) {
  if (prev == null || !Number.isFinite(prev)) return next;
  let delta = ((next - prev + 540) % 360) - 180;
  const abs = Math.abs(delta);
  // Katta burilish (telefonni to‘g‘rilash) — tez; mikro tebranish — sekin
  const k = abs > 28 ? 0.9 : abs > 10 ? 0.55 : 0.2;
  return (prev + delta * k + 360) % 360;
}

const OFF_ROUTE_M = 85;
const REROUTE_MOVE_M = 160;

function fmtDistance(m: number | null | undefined) {
  if (m == null || !Number.isFinite(m)) return '';
  return m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`;
}

function fmtEta(sec: number | null) {
  if (sec == null || !Number.isFinite(sec)) return '';
  const m = Math.max(1, Math.round(sec / 60));
  if (m < 60) return `~${m} daq`;
  const h = Math.floor(m / 60);
  const rest = m % 60;
  return rest ? `~${h} soat ${rest} daq` : `~${h} soat`;
}

async function fetchRoadRoute(points: Array<[number, number]>): Promise<{
  path: Array<[number, number]>;
  distanceM: number | null;
  durationSec: number | null;
  ok: boolean;
}> {
  if (points.length < 2) return { path: points, distanceM: null, durationSec: null, ok: false };
  const [[fromLat, fromLng], [toLat, toLng]] = points;
  const straight = {
    path: points,
    distanceM: Math.round(haversineM({ lat: fromLat, lng: fromLng }, { lat: toLat, lng: toLng })),
    durationSec: null as number | null,
    ok: false,
  };
  try {
    const mode = readAgentToken() ? 'agent' : 'admin';
    const q = new URLSearchParams({
      fromLat: String(fromLat),
      fromLng: String(fromLng),
      toLat: String(toLat),
      toLng: String(toLng),
    });
    const data = await kpiFetch<{
      ok?: boolean;
      path?: Array<[number, number]>;
      distanceM?: number | null;
      durationSec?: number | null;
    }>(`/kpi/route?${q.toString()}`, {}, mode);
    if (data.ok && data.path && data.path.length > 1) {
      return {
        path: data.path,
        distanceM: data.distanceM ?? straight.distanceM,
        durationSec: data.durationSec ?? null,
        ok: true,
      };
    }
  } catch {
    /* fall through to direct OSRM, then straight line */
  }
  try {
    const coords = `${fromLng.toFixed(6)},${fromLat.toFixed(6)};${toLng.toFixed(6)},${toLat.toFixed(6)}`;
    const url = `https://router.project-osrm.org/route/v1/driving/${coords}?overview=full&geometries=geojson&steps=false&alternatives=false`;
    const res = await fetch(url);
    if (!res.ok) return straight;
    const data = (await res.json()) as {
      code?: string;
      routes?: Array<{
        distance?: number;
        duration?: number;
        geometry?: { coordinates?: Array<[number, number]> };
      }>;
    };
    const route = data.routes?.[0];
    const geom = route?.geometry?.coordinates;
    if (data.code === 'Ok' && geom && geom.length > 1) {
      return {
        path: geom.map(([lng, lat]) => [lat, lng]),
        distanceM: route?.distance != null ? Math.round(route.distance) : straight.distanceM,
        durationSec: route?.duration != null ? Math.round(route.duration) : null,
        ok: true,
      };
    }
  } catch {
    /* offline */
  }
  return straight;
}

function agentIconHtml(label: string, deg: number) {
  return `
    <div class="rm-nav-arrow-wrap">
      <div class="rm-nav-pulse"></div>
      <div class="rm-nav-cone" style="transform: rotate(${deg}deg)"></div>
      <div class="rm-nav-arrow" style="transform: rotate(${deg}deg)">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none">
          <path d="M12 2L19.5 20.5L12 16.8L4.5 20.5L12 2Z" fill="#ffffff" stroke="#1d4ed8" stroke-width="1.6" stroke-linejoin="round"/>
        </svg>
      </div>
    </div>
    <div class="rm-pin-tag is-agent">${label}</div>
  `;
}

export function RouteMap({
  stops,
  agents = [],
  track = [],
  agentPos,
  agentName,
  selectedStopId,
  focusStopId = null,
  focusNonce = 0,
  follow = true,
  fullscreen = false,
  viewer = 'agent',
  onFullscreenChange,
  onSelectStop,
  onSelectAgent,
}: {
  stops: RouteStop[];
  agents?: AgentMarker[];
  track?: Array<{ lat: number; lng: number }>;
  agentPos?: LatLng | null;
  agentName?: string;
  selectedStopId?: string | null;
  /** When focusNonce bumps with focusStopId, pan map to that stop */
  focusStopId?: string | null;
  focusNonce?: number;
  follow?: boolean;
  fullscreen?: boolean;
  viewer?: 'agent' | 'admin';
  onFullscreenChange?: (open: boolean) => void;
  onSelectStop?: (stop: RouteStop) => void;
  onSelectAgent?: (agentId: string) => void;
}) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const boxRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<any>(null);
  const LRef = useRef<any>(null);
  const stopsLayerRef = useRef<any>(null);
  const routeLayerRef = useRef<any>(null);
  const activeRouteLayerRef = useRef<any>(null);
  const trackLayerRef = useRef<any>(null);
  const agentMarkerRef = useRef<any>(null);
  const activePathRef = useRef<{
    destId: string;
    fullPath: Array<[number, number]>;
    ok: boolean;
    distanceM: number | null;
    durationSec: number | null;
    originLat: number;
    originLng: number;
  } | null>(null);
  const activeLineRef = useRef<{ glow: any; main: any } | null>(null);
  const routeDrawGenRef = useRef(0);
  const followRef = useRef(follow);
  const userPanRef = useRef(false);
  const livePosRef = useRef<LatLng | null>(null);
  const smoothHeadingRef = useRef<number | null>(null);
  const compassRawRef = useRef<number | null>(null);
  const agentLabelRef = useRef('');
  const reroutePendingRef = useRef(false);
  const lastPanRef = useRef<{ lat: number; lng: number } | null>(null);
  const lastMarkerPosRef = useRef<{ lat: number; lng: number } | null>(null);
  const onSelectStopRef = useRef(onSelectStop);
  const onSelectAgentRef = useRef(onSelectAgent);
  const lastFocusNonceRef = useRef(0);
  const [rerouteNonce, setRerouteNonce] = useState(0);

  const [mapReady, setMapReady] = useState(false);
  const [active, setActive] = useState(false);
  const [followOn, setFollowOn] = useState(follow);
  const [fsLocal, setFsLocal] = useState(false);
  const isFullscreen = onFullscreenChange ? fullscreen : fsLocal;
  const setFullscreen = (open: boolean) => {
    if (onFullscreenChange) onFullscreenChange(open);
    else setFsLocal(open);
  };
  const [roadHint, setRoadHint] = useState<{ distanceM: number | null; durationSec: number | null; roadOk: boolean }>({
    distanceM: null,
    durationSec: null,
    roadOk: false,
  });
  const [compassHeading, setCompassHeading] = useState<number | null>(null);

  onSelectStopRef.current = onSelectStop;
  onSelectAgentRef.current = onSelectAgent;
  followRef.current = followOn;

  // Keep follow in sync when parent toggles (admin agent select)
  useEffect(() => {
    if (follow) {
      userPanRef.current = false;
      setFollowOn(true);
    }
  }, [follow]);

  const primaryAgent = agents.find((a) => a.lat != null && a.lng != null);
  const livePos: LatLng | null = useMemo(() => {
    if (agentPos?.lat != null && agentPos?.lng != null) {
      return { lat: agentPos.lat, lng: agentPos.lng, heading: agentPos.heading, speed: agentPos.speed };
    }
    if (primaryAgent?.lat != null && primaryAgent?.lng != null) {
      return {
        lat: primaryAgent.lat,
        lng: primaryAgent.lng,
        heading: primaryAgent.heading,
        speed: primaryAgent.speed,
      };
    }
    return null;
  }, [
    agentPos?.lat,
    agentPos?.lng,
    agentPos?.heading,
    agentPos?.speed,
    primaryAgent?.lat,
    primaryAgent?.lng,
    primaryAgent?.heading,
    primaryAgent?.speed,
  ]);

  const hasLiveGps = Boolean(livePos);
  livePosRef.current = livePos;

  // Masofa bo‘yicha qayta tartib — yo‘nalish/OSRM shu ketma-ketlikka bog‘lanadi
  const orderedStops = useMemo(() => {
    const origin = livePos
      ? { lat: livePos.lat, lng: livePos.lng }
      : null;
    return orderStopsByNearest(stops, origin) as RouteStop[];
  }, [stops, livePos?.lat, livePos?.lng]);

  const doneCount = orderedStops.filter((s) => s.visitedToday).length;
  const nextStop = useMemo(
    () => orderedStops.find((s) => s.isNext) || orderedStops.find((s) => !s.visitedToday) || null,
    [orderedStops],
  );
  const progressPct = orderedStops.length ? Math.round((doneCount / orderedStops.length) * 100) : 0;

  useEffect(() => {
    if (!mapReady || !focusStopId || !focusNonce) return;
    if (lastFocusNonceRef.current === focusNonce) return;
    const stop = orderedStops.find((s) => s.id === focusStopId);
    if (!stop || !Number.isFinite(stop.lat) || !Number.isFinite(stop.lng)) return;
    lastFocusNonceRef.current = focusNonce;
    const map = mapRef.current;
    if (!map) return;
    userPanRef.current = true;
    setFollowOn(false);
    const pts: Array<[number, number]> = [[stop.lat, stop.lng]];
    const live = livePosRef.current;
    if (live) pts.push([live.lat, live.lng]);
    if (pts.length > 1) map.fitBounds(pts, { padding: [56, 56], maxZoom: 15 });
    else map.setView(pts[0], Math.max(map.getZoom?.() || 14, 15), { animate: true });
  }, [mapReady, focusStopId, focusNonce, orderedStops]);

  useEffect(() => {
    let alive = true;
    const applyHeadingDom = (deg: number) => {
      const el = agentMarkerRef.current?.getElement?.() as HTMLElement | null;
      if (!el) return;
      const arrow = el.querySelector('.rm-nav-arrow') as HTMLElement | null;
      const cone = el.querySelector('.rm-nav-cone') as HTMLElement | null;
      if (arrow) arrow.style.transform = `rotate(${deg}deg)`;
      if (cone) cone.style.transform = `rotate(${deg}deg)`;
    };
    const onOrient = (e: DeviceOrientationEvent) => {
      const webkit = (e as DeviceOrientationEvent & { webkitCompassHeading?: number }).webkitCompassHeading;
      let h: number | null = null;
      if (typeof webkit === 'number' && Number.isFinite(webkit)) h = ((webkit % 360) + 360) % 360;
      else if (e.absolute && e.alpha != null && Number.isFinite(e.alpha)) h = (360 - e.alpha + 360) % 360;
      else if (e.alpha != null && Number.isFinite(e.alpha)) h = (360 - e.alpha + 360) % 360;
      if (h == null) return;
      const prev = compassRawRef.current;
      if (prev != null) {
        const delta = Math.abs(((h - prev + 540) % 360) - 180);
        // Mikro tebranishni yutamiz; telefonni buraganda (≥3°) darhol
        if (delta < 3) return;
      }
      compassRawRef.current = h;
      // Kompas ustun — telefon qayerga qarasa strelka shu tomonga
      smoothHeadingRef.current = smoothHeading(smoothHeadingRef.current, h);
      const deg = Math.round(smoothHeadingRef.current);
      applyHeadingDom(deg);
      setCompassHeading((cur) => {
        if (cur != null && Math.abs(((deg - cur + 540) % 360) - 180) < 4) return cur;
        return deg;
      });
    };
    const boot = async () => {
      const DOE = DeviceOrientationEvent as unknown as { requestPermission?: () => Promise<PermissionState> };
      try {
        if (typeof DOE.requestPermission === 'function') {
          await DOE.requestPermission();
        }
      } catch {
        /* iOS ruxsatisiz ham tinglaymiz */
      }
      if (!alive) return;
      window.addEventListener('deviceorientationabsolute', onOrient as EventListener, true);
      window.addEventListener('deviceorientation', onOrient as EventListener, true);
    };
    void boot();
    return () => {
      alive = false;
      window.removeEventListener('deviceorientationabsolute', onOrient as EventListener, true);
      window.removeEventListener('deviceorientation', onOrient as EventListener, true);
    };
  }, []);

  useEffect(() => {
    const onDocDown = (e: MouseEvent | TouchEvent) => {
      const el = wrapRef.current;
      if (!el) return;
      const target = e.target as Node | null;
      if (target && el.contains(target)) setActive(true);
      else setActive(false);
    };
    document.addEventListener('mousedown', onDocDown, true);
    document.addEventListener('touchstart', onDocDown, true);
    return () => {
      document.removeEventListener('mousedown', onDocDown, true);
      document.removeEventListener('touchstart', onDocDown, true);
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (active) {
      map.dragging?.enable();
      map.scrollWheelZoom?.enable();
      map.touchZoom?.enable();
      map.doubleClickZoom?.enable();
    } else {
      map.dragging?.disable();
      map.scrollWheelZoom?.disable();
      map.touchZoom?.disable();
      map.doubleClickZoom?.disable();
    }
  }, [active, mapReady]);

  // Init once + cleanup
  useEffect(() => {
    let alive = true;
    void ensureLeaflet().then((L) => {
      if (!alive || !boxRef.current || !L || mapRef.current) return;
      LRef.current = L;
      const map = L.map(boxRef.current, {
        center: [41.2995, 69.2401],
        zoom: 13,
        zoomControl: true,
        attributionControl: false,
        scrollWheelZoom: false,
        dragging: false,
        touchZoom: false,
        doubleClickZoom: false,
      });
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19 }).addTo(map);
      stopsLayerRef.current = L.layerGroup().addTo(map);
      routeLayerRef.current = L.layerGroup().addTo(map);
      activeRouteLayerRef.current = L.layerGroup().addTo(map);
      trackLayerRef.current = L.layerGroup().addTo(map);
      mapRef.current = map;
      map.on('dragstart', () => {
        userPanRef.current = true;
        setFollowOn(false);
      });
      setMapReady(true);
      setTimeout(() => map.invalidateSize?.(), 80);
    });
    return () => {
      alive = false;
      try {
        mapRef.current?.remove?.();
      } catch {
        /* ignore */
      }
      mapRef.current = null;
      agentMarkerRef.current = null;
      stopsLayerRef.current = null;
      routeLayerRef.current = null;
      activeRouteLayerRef.current = null;
      activeLineRef.current = null;
      activePathRef.current = null;
      trackLayerRef.current = null;
      setMapReady(false);
    };
  }, []);

  // Stops layer
  useEffect(() => {
    if (!mapReady) return;
    const L = LRef.current;
    const layer = stopsLayerRef.current;
    if (!L || !layer) return;
    layer.clearLayers();
    for (const s of orderedStops) {
      if (!Number.isFinite(s.lat) || !Number.isFinite(s.lng)) continue;
      const cls = s.unrouted ? 'is-unrouted' : s.visitedToday ? 'is-done' : s.isNext ? 'is-next' : 'is-wait';
      const label = s.unrouted ? '—' : s.visitedToday ? `${s.step}✓` : String(s.step);
      const approx = s.exactGps === false ? ' <em class="rm-approx">~</em>' : '';
      const icon = L.divIcon({
        className: 'rm-pin-wrap',
        html: `<div class="rm-pin ${cls} ${selectedStopId === s.id ? 'is-sel' : ''}"><span>${label}</span></div><div class="rm-pin-tag">${s.name.slice(0, 18)}${approx}</div>`,
        iconSize: [42, 42],
        iconAnchor: [21, 21],
      });
      const marker = L.marker([s.lat, s.lng], { icon }).addTo(layer);
      marker.on('click', () => onSelectStopRef.current?.(s));
    }
  }, [mapReady, orderedStops, selectedStopId]);

  // Track
  useEffect(() => {
    if (!mapReady) return;
    const L = LRef.current;
    const layer = trackLayerRef.current;
    if (!L || !layer) return;
    layer.clearLayers();
    if (track.length > 1) {
      L.polyline(
        track.map((t) => [t.lat, t.lng]),
        { color: '#38bdf8', weight: 3, opacity: 0.55, lineCap: 'round' },
      ).addTo(layer);
    }
  }, [mapReady, track]);

  const paintActiveLine = (
    L: any,
    layer: any,
    path: Array<[number, number]>,
    ok: boolean,
  ) => {
    if (path.length < 2) {
      layer.clearLayers();
      activeLineRef.current = null;
      return;
    }
    const glowOpts = { color: '#1e3a8a', weight: 7, opacity: 0.14, lineCap: 'round', lineJoin: 'round' };
    const mainOpts = {
      color: ok ? '#2563eb' : '#64748b',
      weight: 3.5,
      opacity: 0.95,
      dashArray: ok ? undefined : '5 7',
      lineCap: 'round' as const,
      lineJoin: 'round' as const,
    };
    if (activeLineRef.current?.glow && activeLineRef.current?.main) {
      activeLineRef.current.glow.setLatLngs(path);
      activeLineRef.current.main.setLatLngs(path);
      activeLineRef.current.main.setStyle(mainOpts);
      return;
    }
    layer.clearLayers();
    const glow = L.polyline(path, glowOpts).addTo(layer);
    const main = L.polyline(path, mainOpts).addTo(layer);
    activeLineRef.current = { glow, main };
  };

  // Live agent marker + follow — joy GPS dan; burilish telefon kompasidan
  useEffect(() => {
    if (!mapReady) return;
    const L = LRef.current;
    const map = mapRef.current;
    if (!L || !map) return;

    if (!livePos) {
      if (agentMarkerRef.current) {
        map.removeLayer(agentMarkerRef.current);
        agentMarkerRef.current = null;
      }
      lastMarkerPosRef.current = null;
      lastPanRef.current = null;
      return;
    }

    const dest = nextStop && !nextStop.visitedToday ? nextStop : null;
    // Ustuvorlik: kompas (telefon tomoni) → GPS kurs (yurishda) → oxirgi burchak
    let rawHeading = compassRawRef.current ?? compassHeading ?? livePos.heading ?? null;
    if ((rawHeading == null || !Number.isFinite(rawHeading)) && dest) {
      rawHeading = bearingDeg(livePos.lat, livePos.lng, dest.lat, dest.lng);
    }
    if (rawHeading == null || !Number.isFinite(rawHeading)) rawHeading = smoothHeadingRef.current ?? 0;
    // Kompas allaqachon DOM ga yozilgan; GPS yangilanganda ham bir xil burchakni saqlaymiz
    if (compassRawRef.current == null) {
      smoothHeadingRef.current = smoothHeading(smoothHeadingRef.current, rawHeading);
    }
    const deg = Math.round(smoothHeadingRef.current ?? rawHeading);
    const label = agentName || primaryAgent?.fullName || 'Agent';

    const prevPos = lastMarkerPosRef.current;
    const jump = prevPos ? haversineM(prevPos, livePos) : Infinity;
    const walking = (livePos.speed != null && livePos.speed >= 0.25) || jump >= 0.7;
    // Upstream filter bor — yurishda darhol, tinchda faqat real siljish
    const shouldMoveMarker = !prevPos || walking || jump >= 0.5;

    if (!agentMarkerRef.current) {
      const icon = L.divIcon({
        className: 'rm-pin-wrap',
        html: agentIconHtml(label, deg),
        iconSize: [48, 48],
        iconAnchor: [24, 24],
      });
      agentMarkerRef.current = L.marker([livePos.lat, livePos.lng], {
        icon,
        zIndexOffset: 1200,
      }).addTo(map);
      agentMarkerRef.current.on('click', () => {
        if (primaryAgent) onSelectAgentRef.current?.(primaryAgent.id);
      });
      agentLabelRef.current = label;
      lastMarkerPosRef.current = { lat: livePos.lat, lng: livePos.lng };
    } else {
      if (shouldMoveMarker) {
        agentMarkerRef.current.setLatLng([livePos.lat, livePos.lng]);
        lastMarkerPosRef.current = { lat: livePos.lat, lng: livePos.lng };
      }
      if (label !== agentLabelRef.current) {
        agentMarkerRef.current.setIcon(
          L.divIcon({
            className: 'rm-pin-wrap',
            html: agentIconHtml(label, deg),
            iconSize: [48, 48],
            iconAnchor: [24, 24],
          }),
        );
        agentLabelRef.current = label;
      } else {
        const el = agentMarkerRef.current.getElement?.() as HTMLElement | null;
        if (el) {
          const arrow = el.querySelector('.rm-nav-arrow') as HTMLElement | null;
          const cone = el.querySelector('.rm-nav-cone') as HTMLElement | null;
          if (arrow) arrow.style.transform = `rotate(${deg}deg)`;
          if (cone) cone.style.transform = `rotate(${deg}deg)`;
        }
      }
    }

    const markerLat = lastMarkerPosRef.current?.lat ?? livePos.lat;
    const markerLng = lastMarkerPosRef.current?.lng ?? livePos.lng;

    // Jonli chiziqni strelkaga yopishtirish (OSRM qayta so‘ralmasin)
    const active = activePathRef.current;
    const activeLayer = activeRouteLayerRef.current;
    if (active && activeLayer && dest && active.destId === dest.id) {
      const { dist } = nearestOnPath(active.fullPath, markerLat, markerLng);
      const moved = haversineM(
        { lat: active.originLat, lng: active.originLng },
        { lat: markerLat, lng: markerLng },
      );
      if (dist > OFF_ROUTE_M || moved > REROUTE_MOVE_M) {
        if (!reroutePendingRef.current) {
          reroutePendingRef.current = true;
          setRerouteNonce((n) => n + 1);
        }
      } else {
        const trimmed = pathFromLive(active.fullPath, markerLat, markerLng);
        paintActiveLine(L, activeLayer, trimmed, active.ok);
        // Qolgan masofa — yo‘l bo‘yicha (0.85 taxmin emas)
        let remainM = 0;
        for (let i = 1; i < trimmed.length; i += 1) {
          remainM += haversineM(
            { lat: trimmed[i - 1][0], lng: trimmed[i - 1][1] },
            { lat: trimmed[i][0], lng: trimmed[i][1] },
          );
        }
        if (trimmed.length < 2) {
          remainM = haversineM({ lat: markerLat, lng: markerLng }, dest);
        }
        const ratio = active.distanceM && active.distanceM > 0
          ? Math.min(1, Math.max(0, remainM / active.distanceM))
          : null;
        setRoadHint({
          distanceM: Math.round(remainM),
          durationSec: active.durationSec != null && ratio != null
            ? Math.max(0, Math.round(active.durationSec * ratio))
            : active.durationSec,
          roadOk: active.ok,
        });
      }
    }

    if (followRef.current && !userPanRef.current && shouldMoveMarker) {
      const lastPan = lastPanRef.current;
      const panJump = lastPan ? haversineM(lastPan, { lat: markerLat, lng: markerLng }) : Infinity;
      // Yurishda kamera kechikmasin — kichik siljishda ham tez kuzatsin
      if (panJump >= (walking ? 0.8 : 1.6)) {
        const z = Math.max(map.getZoom?.() || 14, 15);
        map.panTo([markerLat, markerLng], { animate: true, duration: walking ? 0.12 : 0.2 });
        if ((map.getZoom?.() || 0) < 15) map.setZoom(z, { animate: false });
        lastPanRef.current = { lat: markerLat, lng: markerLng };
      }
    }
  }, [mapReady, livePos, nextStop, compassHeading, agentName, primaryAgent]);

  const stopsKey = useMemo(() => {
    const originKey = livePos
      ? `${livePos.lat.toFixed(4)},${livePos.lng.toFixed(4)}`
      : 'none';
    return `${originKey}|${orderedStops.map((s) => `${s.step}:${s.id}:${s.visitedToday ? 1 : 0}`).join('|')}`;
  }, [orderedStops, livePos?.lat, livePos?.lng]);

  // Done (yashil) + plan (oltingugurt) — tartib o‘zgarsa OSRM qayta chiziladi
  useEffect(() => {
    if (!mapReady) return;
    let alive = true;
    const runId = ++routeDrawGenRef.current;
    const L = LRef.current;
    const layer = routeLayerRef.current;
    if (!L || !layer) return;

    const timer = window.setTimeout(() => {
      void (async () => {
        // Taxminiy (aniq GPS yo‘q) nuqtalar marshrut chizig‘iga kirmaydi
        const valid = orderedStops.filter((s) => !s.unrouted && Number.isFinite(s.lat) && Number.isFinite(s.lng));
        if (!valid.length) {
          if (runId !== routeDrawGenRef.current) return;
          layer.clearLayers();
          return;
        }
        const doneStops = valid.filter((s) => s.visitedToday);
        const pending = valid.filter((s) => !s.visitedToday);
        const pairs: Array<{ a: [number, number]; b: [number, number]; kind: 'done' | 'plan' }> = [];
        for (let i = 0; i < doneStops.length - 1; i += 1) {
          pairs.push({
            a: [doneStops[i].lat, doneStops[i].lng],
            b: [doneStops[i + 1].lat, doneStops[i + 1].lng],
            kind: 'done',
          });
        }
        // Agent → 1-chi nuqta (yo‘nalish boshlanishi)
        const live = livePosRef.current;
        if (live && pending.length) {
          pairs.push({
            a: [live.lat, live.lng],
            b: [pending[0].lat, pending[0].lng],
            kind: 'plan',
          });
        }
        for (let i = 0; i < pending.length - 1; i += 1) {
          pairs.push({
            a: [pending[i].lat, pending[i].lng],
            b: [pending[i + 1].lat, pending[i + 1].lng],
            kind: 'plan',
          });
        }
        const roads = await Promise.all(pairs.map((p) => fetchRoadRoute([p.a, p.b])));
        if (!alive || runId !== routeDrawGenRef.current) return;
        layer.clearLayers();
        pairs.forEach((p, idx) => {
          const path = roads[idx]?.path;
          if (!path || path.length < 2) return;
          if (p.kind === 'done') {
            L.polyline(path, { color: '#059669', weight: 3, opacity: 0.88, lineCap: 'round', lineJoin: 'round' }).addTo(layer);
          } else {
            L.polyline(path, {
              color: '#d97706',
              weight: 3,
              opacity: 0.9,
              dashArray: '10 7',
              lineCap: 'round',
              lineJoin: 'round',
            }).addTo(layer);
          }
        });
      })();
    }, 280);

    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [mapReady, stopsKey, orderedStops]);

  // Active live→next: OSRM faqat yangi nuqta / off-route / katta siljishda
  useEffect(() => {
    if (!mapReady) return;
    let alive = true;
    const L = LRef.current;
    const layer = activeRouteLayerRef.current;
    if (!L || !layer) return;

    const next = nextStop && !nextStop.visitedToday ? nextStop : null;
    const live = livePosRef.current;
    if (!live || !next) {
      layer.clearLayers();
      activeLineRef.current = null;
      activePathRef.current = null;
      reroutePendingRef.current = false;
      setRoadHint({ distanceM: null, durationSec: null, roadOk: false });
      return;
    }

    const existing = activePathRef.current;
    if (existing && existing.destId === next.id && !reroutePendingRef.current) {
      const { dist } = nearestOnPath(existing.fullPath, live.lat, live.lng);
      const moved = haversineM(
        { lat: existing.originLat, lng: existing.originLng },
        { lat: live.lat, lng: live.lng },
      );
      if (dist <= OFF_ROUTE_M && moved <= REROUTE_MOVE_M) {
        paintActiveLine(L, layer, pathFromLive(existing.fullPath, live.lat, live.lng), existing.ok);
        return;
      }
    }

    const fromLat = live.lat;
    const fromLng = live.lng;
    const timer = window.setTimeout(() => {
      void (async () => {
        const road = await fetchRoadRoute([
          [fromLat, fromLng],
          [next.lat, next.lng],
        ]);
        if (!alive) return;
        const here = livePosRef.current;
        const originLat = here?.lat ?? fromLat;
        const originLng = here?.lng ?? fromLng;
        const fullPath: Array<[number, number]> = road.path.length >= 2
          ? road.path
          : [[originLat, originLng], [next.lat, next.lng]];
        activePathRef.current = {
          destId: next.id,
          fullPath,
          ok: road.ok,
          distanceM: road.distanceM,
          durationSec: road.durationSec,
          originLat,
          originLng,
        };
        activeLineRef.current = null;
        paintActiveLine(L, layer, pathFromLive(fullPath, originLat, originLng), road.ok);
        setRoadHint({
          distanceM: road.distanceM ?? Math.round(haversineM({ lat: originLat, lng: originLng }, next)),
          durationSec: road.durationSec,
          roadOk: road.ok,
        });
        reroutePendingRef.current = false;
      })();
    }, 180);

    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [mapReady, nextStop?.id, nextStop?.lat, nextStop?.lng, nextStop, hasLiveGps, rerouteNonce]);

  // Fit whole sequence when stops load. Skip only while live GPS follow is actively driving the camera.
  useEffect(() => {
    if (!mapReady) return;
    const map = mapRef.current;
    if (!map) return;
    if (followOn && hasLiveGps && !userPanRef.current) return;
    const bounds: Array<[number, number]> = [];
    if (livePos) bounds.push([livePos.lat, livePos.lng]);
    for (const s of orderedStops) {
      if (Number.isFinite(s.lat) && Number.isFinite(s.lng)) bounds.push([s.lat, s.lng]);
    }
    if (bounds.length === 1) map.setView(bounds[0], 14);
    else if (bounds.length > 1) map.fitBounds(bounds, { padding: [48, 48], maxZoom: 14 });
  }, [mapReady, orderedStops.length, agentName, followOn, hasLiveGps]); // eslint-disable-line react-hooks/exhaustive-deps

  const fitWholeRoute = () => {
    const map = mapRef.current;
    if (!map) return;
    userPanRef.current = true;
    setFollowOn(false);
    const bounds: Array<[number, number]> = [];
    if (livePos) bounds.push([livePos.lat, livePos.lng]);
    for (const s of orderedStops) {
      if (Number.isFinite(s.lat) && Number.isFinite(s.lng)) bounds.push([s.lat, s.lng]);
    }
    if (bounds.length === 1) map.setView(bounds[0], 14);
    else if (bounds.length > 1) map.fitBounds(bounds, { padding: [44, 44], maxZoom: 14 });
  };

  const panToStop = (stop: RouteStop, keepFollow = false) => {
    onSelectStop?.(stop);
    const map = mapRef.current;
    if (!map || !Number.isFinite(stop.lat) || !Number.isFinite(stop.lng)) return;
    if (!keepFollow) {
      userPanRef.current = true;
      setFollowOn(false);
    }
    const pts: Array<[number, number]> = [[stop.lat, stop.lng]];
    if (livePos) pts.push([livePos.lat, livePos.lng]);
    if (pts.length > 1) map.fitBounds(pts, { padding: [56, 56], maxZoom: 15 });
    else map.setView(pts[0], Math.max(map.getZoom?.() || 14, 15), { animate: true });
  };

  // Fullscreen navigator: lock scroll + resize Leaflet to show whole 1→N chain
  useEffect(() => {
    const prev = document.body.style.overflow;
    if (isFullscreen) {
      document.body.style.overflow = 'hidden';
      setActive(true);
    } else {
      document.body.style.overflow = prev || '';
    }
    const t = window.setTimeout(() => {
      try {
        mapRef.current?.invalidateSize?.(true);
        if (!isFullscreen) return;
        // Prefer whole day chain so 1→2→3… all visible (don't fight live follow later)
        const map = mapRef.current;
        if (!map) return;
        userPanRef.current = true;
        setFollowOn(false);
        const bounds: Array<[number, number]> = [];
        if (livePos) bounds.push([livePos.lat, livePos.lng]);
        for (const s of orderedStops) {
          if (Number.isFinite(s.lat) && Number.isFinite(s.lng)) bounds.push([s.lat, s.lng]);
        }
        if (bounds.length === 1) map.setView(bounds[0], 14);
        else if (bounds.length > 1) map.fitBounds(bounds, { padding: [36, 36], maxZoom: 14 });
      } catch {
        /* ignore */
      }
    }, 160);
    return () => {
      document.body.style.overflow = prev || '';
      window.clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isFullscreen, orderedStops]);

  // Esc closes fullscreen navigator
  useEffect(() => {
    if (!isFullscreen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFullscreen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isFullscreen]);

  const focusNext = () => {
    if (!nextStop) return;
    panToStop(nextStop);
  };

  const recenter = () => {
    userPanRef.current = false;
    setFollowOn(true);
    const map = mapRef.current;
    if (map && livePos) {
      map.setView([livePos.lat, livePos.lng], Math.max(map.getZoom?.() || 15, 15), { animate: true });
    }
  };

  return (
    <div className={`rm-card ${isFullscreen ? 'is-fullscreen' : ''}`}>
      {isFullscreen ? (
        <div className="rm-fs-top">
          <div>
            <b>{agentName || 'Navigator'}</b>
            <span>{doneCount}/{orderedStops.length} · {nextStop ? `#${nextStop.step} ${nextStop.name}` : 'tugadi'}</span>
          </div>
          <button type="button" className="btn btn-primary" onClick={() => setFullscreen(false)}>
            <X size={16} /> Yopish
          </button>
        </div>
      ) : agentName ? (
        <div className="rm-agent-banner">
          <b>{agentName}</b>
          <span>{hasLiveGps ? 'Jonli' : 'GPS yo‘q'} · {doneCount}/{orderedStops.length}</span>
        </div>
      ) : null}
      <div className="rm-chain-bar">
        <div className="rm-chain-meta">
          <div className="rm-progress-block">
            <b>{doneCount} / {orderedStops.length}</b>
            <div className="rm-progress"><i style={{ width: `${progressPct}%` }} /></div>
          </div>
          {nextStop ? (
            <span className="rm-next-hint">
              <b>#{nextStop.step} {nextStop.name}</b>
              {roadHint.distanceM != null ? ` · ${fmtDistance(roadHint.distanceM)}` : ''}
              {roadHint.durationSec != null ? ` · ${fmtEta(roadHint.durationSec)}` : ''}
            </span>
          ) : orderedStops.length ? (
            <span className="rm-next-hint is-ok">Tugadi ✓</span>
          ) : null}
        </div>
        <div className="rm-chain-actions">
          <button type="button" className={`btn ${followOn ? 'btn-primary' : ''}`} onClick={recenter} disabled={!hasLiveGps}>
            <Crosshair size={14} /> <span className="rm-btn-label">{followOn ? 'Kuzatuv' : 'Menga qarat'}</span>
          </button>
          <button type="button" className="btn" onClick={fitWholeRoute} disabled={!orderedStops.length}>
            <Route size={14} /> <span className="rm-btn-label">Butun marshrut</span>
          </button>
          {nextStop ? (
            <button type="button" className="btn btn-primary" onClick={focusNext}>
              <MapIcon size={14} /> <span className="rm-btn-label">#{nextStop.step}</span>
            </button>
          ) : null}
          <button
            type="button"
            className={`btn ${isFullscreen ? '' : 'btn-primary'}`}
            onClick={() => setFullscreen(!isFullscreen)}
          >
            {isFullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
            <span className="rm-btn-label">{isFullscreen ? 'Kichik' : 'To‘liq ekran'}</span>
          </button>
        </div>
      </div>

      {orderedStops.length > 0 ? (
        <div className="rm-steps" role="list">
          {orderedStops.map((s, idx) => (
            <div className="rm-step-item" key={s.id} role="listitem">
              <button
                type="button"
                className={`rm-node ${s.visitedToday ? 'is-done' : s.isNext ? 'is-next' : ''} ${selectedStopId === s.id ? 'is-sel' : ''}`}
                onClick={() => panToStop(s)}
                title={s.name}
              >
                <span className="rm-node-num">
                  {s.visitedToday ? <CheckCircle2 size={15} /> : s.unrouted ? '—' : s.step}
                </span>
                <span className="rm-node-name">{s.name}</span>
              </button>
              {!s.unrouted && idx < orderedStops.length - 1 && !orderedStops[idx + 1].unrouted ? (
                <span className={`rm-connector ${s.visitedToday ? 'is-done' : ''}`} />
              ) : null}
            </div>
          ))}
        </div>
      ) : null}

      <div ref={wrapRef} className={`rm-canvas-wrap ${active || isFullscreen ? 'is-active' : ''} ${followOn ? 'is-follow' : ''}`}>
        <div ref={boxRef} className="rm-canvas" />
        {!hasLiveGps ? (
          <div className="rm-gps-banner">{viewer === 'admin' ? 'Agent GPS yo‘q' : 'GPS yo‘q'}</div>
        ) : null}
        {followOn && hasLiveGps ? (
          <div className="rm-follow-badge"><Navigation size={12} /> Jonli</div>
        ) : null}
      </div>

      {isFullscreen ? (
        <div className="rm-fs-dock">
          <button type="button" className={`btn ${followOn ? 'btn-primary' : ''}`} onClick={recenter} disabled={!hasLiveGps}>
            <Crosshair size={16} /> Men
          </button>
          <button type="button" className="btn" onClick={fitWholeRoute} disabled={!orderedStops.length}>
            <Route size={16} /> 1→{orderedStops.length}
          </button>
          {nextStop ? (
            <button type="button" className="btn btn-primary" onClick={focusNext}>
              <MapIcon size={16} /> #{nextStop.step}
            </button>
          ) : null}
          <button type="button" className="btn" onClick={() => setFullscreen(false)}>
            <X size={16} /> Yopish
          </button>
        </div>
      ) : (
        <div className="rm-legend">
          <span><i className="rm-dot is-agent" /> Siz</span>
          <span><i className="rm-dot is-done" /> Borildi</span>
          <span><i className="rm-dot is-next" /> Hozirgi</span>
          <span><i className="rm-dot is-wait" /> 1→2→3…</span>
        </div>
      )}
    </div>
  );
}
