/**
 * KIRIM LOCK — yuk xati → qabul → MoySklad kirim qoidalari.
 * Bu faylni «oddiy» refactor bilan o‘zgartirmang.
 * Har o‘zgarishdan keyin: `pnpm run test:kirim` o‘tishi SHART.
 *
 * QOTIRILGAN QOIDALAR:
 * 1) jami dona = juft × qop (rang bo‘lsa: juft × har rang qop)
 * 2) pachka (packs.quantity) ≠ juft — katalog packSize juftga yozilmasin
 * 3) create/update: admin kiritgan juftni aynan qabul qiladi (rad etilmaydi, pairs_inflated yo‘q)
 * 4) supply oldidan juft shubhali → pairs_suspect (confirmPairs yo‘q) — hisob ko‘rsatiladi, admin tasdiqlaydi
 * 5) qabul → avtomatik MoySklad kirim (startAutoSupplyAfterAccept)
 * 6) MS 1018 delete soft — kirim yozishni to‘xtatmasin
 */

/** Odatiy poyabzal jufti yuqori chegarasi (katalog packSize chalkashuvi). */
export const KIRIM_MAX_PAIRS_PER_BOX = 12;

/** Pachkasiz juft juda katta bo‘lsa supplyda shubha. */
export const KIRIM_SUPPLY_PAIRS_SUSPECT = 30;

export type KirimPairsLine = {
  pairs?: number;
  boxes?: number;
  pachka?: number;
};

/**
 * Create/update: admin kiritgan juft aynan qabul qilinadi (rad etilmaydi).
 * Shubha faqat supply (MoySklad'ga yuborish) bosqichida — hisob ko‘rsatilib, tasdiq so‘raladi.
 */
export function pairsInflatedOnWrite(_line: KirimPairsLine): boolean {
  return false;
}

/** Supply yozish: juft shubhali — confirmPairs bo‘lmasa pairs_suspect. */
export function pairsSuspectOnSupply(line: KirimPairsLine): boolean {
  const pairs = Math.round(Number(line.pairs) || 0);
  const pachka = Math.round(Number(line.pachka) || 0);
  const boxes = Math.round(Number(line.boxes) || 0);
  if (!(pairs > 0)) return false;
  if (boxes > 0 && pairs > KIRIM_MAX_PAIRS_PER_BOX) return true;
  if (pachka > 1 && pairs >= pachka * 5) return true;
  if (!(pachka > 1) && pairs >= KIRIM_SUPPLY_PAIRS_SUSPECT && boxes > 0) return true;
  return false;
}

/**
 * Asosiy dona formulasi (ranglar yo‘q).
 * supply-assortment.pieceCount rangli variantni ham qo‘llab-quvvatlaydi —
 * lekin juft×qop asosi shu qoida bilan bir xil bo‘lishi shart.
 */
export function lockedPairsTimesBoxes(pairs: number, boxes: number): number {
  const p = Math.round(Number(pairs) || 0);
  const b = Math.round(Number(boxes) || 0);
  if (p > 0 && b > 0) return p * b;
  return 0;
}

/** packSizeOf: faqat pachka>1 — juft e’tiborsiz (pachka ≠ juft). */
export function lockedPackSizeOf(line: { pachka?: number; pairs?: number }): number {
  const pachka = Math.max(0, Math.round(Number(line.pachka) || 0));
  if (!(pachka > 1)) return 0;
  return pachka;
}

/** Source-lock markerlar — test/grep shu satrlarni kutadi. */
export const KIRIM_SOURCE_MARKERS = [
  "startAutoSupplyAfterAccept",
  "pairs_inflated",
  "pairs_suspect",
  "Soft always: 1018",
  "pairs hech qachon packSize dan",
  "clearShipmentPosted",
  "pairsInflatedOnWrite",
  "pairsSuspectOnSupply",
] as const;
