import { moyskladToken } from "./connection";
import { logger } from "./logger";
import { assertMsMethodAllowed, MsSafetyError } from "./ms-safety";

const BASE = "https://api.moysklad.ru/api/remap/1.2";
/** Bitta MoySklad fetch — nginx 504 oldidan uziladi. */
const FETCH_MS = 35_000;

function fetchSignal() {
  return AbortSignal.timeout(FETCH_MS);
}

export class MoySkladError extends Error {
  retryAfterMs?: number;
  constructor(
    message: string,
    readonly status: number,
    readonly moyCode?: number,
    readonly parameter?: string,
    readonly path?: string,
  ) {
    super(message);
  }
}

export function permissionDenied(error: unknown): boolean {
  if (!(error instanceof MoySkladError)) return false;
  if (error.moyCode === 1016 || error.moyCode === 1017 || error.moyCode === 1018 || error.moyCode === 1061) return true;
  return error.status === 403 || /нет прав|доступ запрещ|ruxsat yetarli emas|API ruxsati yo‘q/i.test(error.message);
}

export function writeDropped(error: unknown): boolean {
  if (error instanceof MoySkladError) return error.status === 429 || error.status === 502 || error.status === 503 || error.status === 504;
  if (!(error instanceof Error)) return false;
  const cause = error.cause as { code?: string } | undefined;
  return error.name === "TimeoutError" || error.name === "AbortError" || error.message === "fetch failed" || cause?.code === "UND_ERR_CONNECT_TIMEOUT" || cause?.code === "ECONNRESET" || cause?.code === "ETIMEDOUT";
}

export function moyskladConfigured(): boolean {
  return Boolean(moyskladToken());
}

interface ListMeta {
  size: number;
  limit: number;
  offset: number;
}

interface ListResponse<T> {
  meta: ListMeta;
  rows: T[];
}

export async function moyskladBinary(url: string): Promise<{ type: string; body: Buffer }> {
  const token = moyskladToken();
  if (!token) throw new MoySkladError("MOYSKLAD_TOKEN is not set", 503);
  const absolute = url.startsWith("http") ? url : `https://api.moysklad.ru${url}`;
  const first = await fetch(absolute, {
    method: "GET",
    headers: { Authorization: `Bearer ${token}` },
    redirect: "manual",
    signal: fetchSignal(),
  });
  const location = first.status >= 300 && first.status < 400 ? first.headers.get("location") : null;
  const response = location ? await fetch(location, { method: "GET", signal: fetchSignal() }) : first;
  if (!response.ok) {
    throw new MoySkladError(`MoySklad image ${response.status}`, response.status);
  }
  return {
    type: response.headers.get("content-type") || "image/jpeg",
    body: Buffer.from(await response.arrayBuffer()),
  };
}

export async function moyskladSend<T>(path: string, body?: unknown, method: "POST" | "PUT" | "DELETE" = "POST"): Promise<T> {
  const token = moyskladToken();
  if (!token) throw new MoySkladError("MOYSKLAD_TOKEN is not set", 503);
  try {
    assertMsMethodAllowed(method, path, body);
  } catch (error) {
    if (error instanceof MsSafetyError) {
      logger.error({ path, method, err: error.message }, "MS safety lock blocked request");
      throw new MoySkladError(error.message, error.status);
    }
    throw error;
  }
  let last: unknown;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    await takeSlot();
    try {
      const response = await fetch(`${BASE}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json;charset=utf-8",
          ...(method === "DELETE" ? {} : { "Content-Type": "application/json" }),
        },
        ...(method === "DELETE" ? {} : { body: JSON.stringify(body) }),
        signal: fetchSignal(),
      });
      if (!response.ok) {
        const retryAfter = response.headers.get("retry-after");
        const text = await response.text();
        throw attachRetryAfter(parseMoySkladFailure(response.status, text, path, true), retryAfter);
      }
      if (response.status === 204) return {} as T;
      return (await response.json()) as T;
    } catch (error) {
      last = error;
      const tooMany = error instanceof MoySkladError && error.status === 429;
      const retry = tooMany || (method !== "POST" && (networkFailure(error) || temporaryMoySklad(error)));
      if (!retry || attempt === 5) throw error;
    } finally {
      freeSlot();
    }
    await new Promise((resolve) => setTimeout(resolve, retryDelay(last, attempt)));
  }
  throw last;
}

let maxInFlight = 6;
let minGapMs = 50;
const DEFAULT_MAX_IN_FLIGHT = 6;
const DEFAULT_MIN_GAP_MS = 50;
let inFlight = 0;
let lastStart = 0;
let reservedSlots = 0;
const waiters: Array<() => void> = [];

/** KPI settlements kabi qisqa burst — 10–15s ichida tugash uchun. */
export function setMoySkladMaxInFlight(n: number) {
  maxInFlight = Math.max(2, Math.min(10, Math.floor(n)));
  flushWaiters();
}

export function resetMoySkladMaxInFlight() {
  maxInFlight = DEFAULT_MAX_IN_FLIGHT;
  flushWaiters();
}

/** Agent modal burst — MIN_GAP ni vaqtincha qisqartirish (429 bo‘lmasa). */
export function setMoySkladMinGapMs(n: number) {
  minGapMs = Math.max(0, Math.min(200, Math.floor(n)));
}

export function resetMoySkladMinGapMs() {
  minGapMs = DEFAULT_MIN_GAP_MS;
}

/** Kirim paytida katalog sync slotlarni yeb qo‘ymasligi uchun. */
export function reserveMoySkladSlots(count: number) {
  reservedSlots = Math.max(0, Math.min(maxInFlight - 2, count));
  flushWaiters();
}

export function releaseMoySkladSlots() {
  reservedSlots = 0;
  flushWaiters();
}

function slotLimit() {
  return Math.max(2, maxInFlight - reservedSlots);
}

function flushWaiters() {
  while (waiters.length && inFlight < slotLimit()) {
    const next = waiters.shift();
    if (!next) break;
    inFlight += 1;
    next();
  }
}

async function takeSlot(): Promise<void> {
  if (inFlight >= slotLimit()) {
    await new Promise<void>((resolve) => {
      waiters.push(() => {
        resolve();
      });
    });
  } else {
    inFlight += 1;
  }
  const pause = lastStart + minGapMs - Date.now();
  if (pause > 0) await new Promise((resolve) => setTimeout(resolve, pause));
  lastStart = Date.now();
}

function freeSlot() {
  inFlight -= 1;
  flushWaiters();
}

function attachRetryAfter(error: MoySkladError, header: string | null): MoySkladError {
  const seconds = header ? Number(header) : NaN;
  if (Number.isFinite(seconds) && seconds > 0) error.retryAfterMs = Math.min(20_000, Math.max(1_000, seconds * 1000));
  return error;
}

function networkFailure(error: unknown): boolean {
  if (!(error instanceof Error) || error instanceof MoySkladError) return false;
  const cause = error.cause as { code?: string } | undefined;
  return error.name === "TimeoutError" || error.name === "AbortError" || error.message === "fetch failed" || cause?.code === "UND_ERR_CONNECT_TIMEOUT" || cause?.code === "ECONNRESET" || cause?.code === "ETIMEDOUT";
}

function temporaryMoySklad(error: unknown): boolean {
  return error instanceof MoySkladError && (error.status === 502 || error.status === 503 || error.status === 504);
}

function retryDelay(error: unknown, attempt: number) {
  if (error instanceof MoySkladError && error.status === 429) {
    // MS: 200+ xato/min → API blok. 429 da sekinroq kutamiz.
    return error.retryAfterMs ?? Math.min(30_000, 3000 * (attempt + 1));
  }
  return 500 * (attempt + 1);
}

function parseMoySkladFailure(status: number, body: string, path?: string, log = false): MoySkladError {
  if (status === 429) {
    return new MoySkladError("MoySklad so‘rov limiti", 429, undefined, undefined, path);
  }
  if (status === 502 || status === 503 || status === 504) {
    return new MoySkladError("MoySklad vaqtincha javob bermadi", status, undefined, undefined, path);
  }
  const trimmed = body.replace(/\s+/g, " ").trim();
  if (!trimmed || /<html|<!doctype/i.test(trimmed)) {
    return new MoySkladError(`MoySklad ${status}`, status, undefined, undefined, path);
  }
  try {
    const parsed = JSON.parse(body) as { errors?: Array<{ code?: number; error?: string; parameter?: string }> };
    const first = parsed.errors?.[0];
    const code = first?.code;
    const parameter = first?.parameter?.trim() || undefined;
    const text = first?.error?.trim();
    if (log) logger.warn({ path, status, moyCode: code, parameter }, "MoySklad write failed");
    let message = text ? text.slice(0, 160) : `MoySklad ${status}`;
    if (code === 1061) message = "MoySklad API ruxsati yo‘q";
    else if (code === 1016) message = "MoySkladda ruxsat yetarli emas";
    else if (code === 1017) message = "MoySkladda tahrirlashga ruxsat yo‘q";
    else if (code === 1018) message = parameter
      ? `MoySkladda ${parameter} yaratishga ruxsat yo‘q`
      : "MoySkladda yangi obyekt yaratishga ruxsat yo‘q";
    return new MoySkladError(message, status, code, parameter, path);
  } catch {
    return new MoySkladError(`MoySklad ${status}: ${trimmed.slice(0, 160)}`, status, undefined, undefined, path);
  }
}

export async function moysklad<T>(path: string, opts?: { maxAttempts?: number }): Promise<T> {
  const token = moyskladToken();
  if (!token) {
    throw new MoySkladError("MOYSKLAD_TOKEN is not set", 503);
  }

  const maxAttempts = Math.max(1, Math.min(8, opts?.maxAttempts ?? 8));
  let last: unknown;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    await takeSlot();
    try {
      const response = await fetch(`${BASE}${path}`, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json;charset=utf-8",
          "Accept-Encoding": "gzip",
        },
        signal: fetchSignal(),
      });

      if (!response.ok) {
        const retryAfter = response.headers.get("retry-after");
        const body = await response.text();
        throw attachRetryAfter(parseMoySkladFailure(response.status, body, path), retryAfter);
      }

      return (await response.json()) as T;
    } catch (error) {
      last = error;
      const retry = networkFailure(error) || temporaryMoySklad(error) || (error instanceof MoySkladError && error.status === 429);
      if (!retry || attempt === maxAttempts - 1) throw error;
    } finally {
      freeSlot();
    }
    await new Promise((resolve) => setTimeout(resolve, retryDelay(last, attempt)));
  }
  throw last;
}

export async function moyskladAll<T>(path: string): Promise<{ rows: T[]; size: number }> {
  const limit = 1000;
  const joiner = path.includes("?") ? "&" : "?";
  const first = await moysklad<ListResponse<T>>(`${path}${joiner}limit=${limit}&offset=0`);
  const size = first.meta.size;
  const rows = [...first.rows];
  for (let offset = limit; offset < size; offset += limit) {
    const page = await moysklad<ListResponse<T>>(`${path}${joiner}limit=${limit}&offset=${offset}`);
    rows.push(...page.rows);
  }
  return { rows, size };
}

export function idFromHref(href: string | undefined): string {
  if (!href) return "";
  const clean = href.split("?")[0] ?? href;
  return clean.split("/").pop() ?? "";
}

export function money(value: number | undefined | null): number | null {
  if (value == null || Number.isNaN(value)) return null;
  return Math.round(value) / 100;
}
