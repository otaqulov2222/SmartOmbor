/**
 * MS SAFETY LOCK — egasi buyrug‘i (2026-11-25).
 *
 * QATIY:
 * 1) MoySkladdan HECH NIMA o‘chirilmaydi (DELETE umuman yo‘q).
 * 2) Soxta/test/probe hujjat yaratilmaydi (SO-RIGHTS, SO-DBG, SO-E2E, …).
 * 3) Token faqat haqiqiy tizim ishi: o‘qish + kerakli kirim yozish/yangilash.
 * 4) «Bilmay qoldim / o‘zi bo‘ldi» bahonasi yo‘q — bu fayl buzilmasin.
 *
 * O‘zgartirish faqat egasi aniq ruxsat berganda.
 */

/** Absolute: MS API DELETE taqiqlangan. */
export const MS_DELETE_ALLOWED = false;

/** Absolute: soxta/probe supply yaratish taqiqlangan. */
export const MS_FAKE_SUPPLY_ALLOWED = false;

export class MsSafetyError extends Error {
  constructor(
    message: string,
    readonly status = 403,
  ) {
    super(message);
    this.name = "MsSafetyError";
  }
}

const FAKE_SUPPLY_NAME = /^(SO-RIGHTS|SO-DBG|SO-VERIFY|SO-E2E|SO-MATRX|SO-PROBE|SO-TEST|SO-TMP)\b/i;

export function isFakeMsSupplyName(name: unknown): boolean {
  return FAKE_SUPPLY_NAME.test(String(name || "").trim());
}

export function assertMsMethodAllowed(method: string, path: string, body?: unknown): void {
  const m = String(method || "GET").toUpperCase();
  const p = String(path || "");

  if (m === "DELETE" && !MS_DELETE_ALLOWED) {
    throw new MsSafetyError(
      "MS DELETE taqiqlangan (hard lock). MoySkladda hech narsa o‘chirilmaydi.",
      403,
    );
  }

  if (!MS_FAKE_SUPPLY_ALLOWED && m === "POST" && /\/entity\/supply\/?(\?|$)/i.test(p)) {
    const name = body && typeof body === "object" ? (body as { name?: unknown }).name : "";
    const desc = body && typeof body === "object" ? (body as { description?: unknown }).description : "";
    if (
      isFakeMsSupplyName(name)
      || isFakeMsSupplyName(desc)
      || /rights probe|auto-delete|muzaffar test|avto-test|SO-RIGHTS/i.test(String(desc || ""))
    ) {
      throw new MsSafetyError(
        "Soxta/test MoySklad priyomka yaratish taqiqlangan (hard lock).",
        403,
      );
    }
  }
}
