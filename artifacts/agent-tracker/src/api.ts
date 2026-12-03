import { Preferences } from "@capacitor/preferences";
import { DEFAULT_WORK_HOURS, type ServerWorkHours } from "./workHours";

export const API_BASE = "https://bordoombor.uz";
const TOKEN_KEY = "bordo_agent_token";
const AGENT_KEY = "bordo_agent_info";
const TRACKING_KEY = "bordo_tracking_enabled";
const WORK_HOURS_KEY = "bordo_work_hours";

export interface AgentInfo {
  id: string;
  fullName: string;
  login: string;
}

export async function getToken(): Promise<string | null> {
  const { value } = await Preferences.get({ key: TOKEN_KEY });
  return value || null;
}

export async function saveSession(token: string, agent: AgentInfo): Promise<void> {
  await Preferences.set({ key: TOKEN_KEY, value: token });
  await Preferences.set({ key: AGENT_KEY, value: JSON.stringify(agent) });
}

export async function getSavedAgent(): Promise<AgentInfo | null> {
  const { value } = await Preferences.get({ key: AGENT_KEY });
  if (!value) return null;
  try {
    return JSON.parse(value) as AgentInfo;
  } catch {
    return null;
  }
}

export async function clearSession(): Promise<void> {
  await Preferences.remove({ key: TOKEN_KEY });
  await Preferences.remove({ key: AGENT_KEY });
  await Preferences.remove({ key: TRACKING_KEY });
}

export async function setTrackingFlag(enabled: boolean): Promise<void> {
  await Preferences.set({ key: TRACKING_KEY, value: enabled ? "1" : "0" });
}

export async function getTrackingFlag(): Promise<boolean> {
  const { value } = await Preferences.get({ key: TRACKING_KEY });
  return value === "1";
}

export async function fetchServerWorkHours(): Promise<ServerWorkHours> {
  try {
    const res = await fetch(`${API_BASE}/api/kpi/agent/work-hours`);
    if (res.ok) {
      const data = (await res.json()) as Partial<ServerWorkHours>;
      if (data.start && data.end && Array.isArray(data.offDays)) {
        const merged: ServerWorkHours = {
          start: data.start,
          end: data.end,
          offDays: data.offDays,
          tz: data.tz || "Asia/Tashkent",
        };
        await Preferences.set({ key: WORK_HOURS_KEY, value: JSON.stringify(merged) });
        return merged;
      }
    }
  } catch {
    // offline fallback
  }
  const { value } = await Preferences.get({ key: WORK_HOURS_KEY });
  if (value) {
    try {
      return JSON.parse(value) as ServerWorkHours;
    } catch {
      // ignore
    }
  }
  return DEFAULT_WORK_HOURS;
}

export async function loginAgent(login: string, password: string): Promise<{ token: string; agent: AgentInfo }> {
  const res = await fetch(`${API_BASE}/api/kpi/agent/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ login: login.trim(), password }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    token?: string;
    agent?: AgentInfo;
    error?: string;
    message?: string;
  };
  if (!res.ok || !data.token || !data.agent) {
    throw new Error(data.error || data.message || `Login xato (${res.status})`);
  }
  await saveSession(data.token, data.agent);
  return { token: data.token, agent: data.agent };
}

export async function sendAgentLocation(payload: {
  lat: number;
  lng: number;
  accuracy: number | null;
  speed: number | null;
  heading: number | null;
  source?: string;
}): Promise<void> {
  const token = await getToken();
  if (!token) throw new Error("Token yo'q");
  const res = await fetch(`${API_BASE}/api/kpi/agent/location`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      lat: payload.lat,
      lng: payload.lng,
      accuracy: payload.accuracy,
      speed: payload.speed,
      heading: payload.heading,
      source: payload.source ?? "native",
    }),
  });
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error || `Location xato (${res.status})`);
  }
}
