/** Reads an amount as people type it, in both languages: 186, 186.50, 186,5, 1.250 or $1,250.00. Whole cents, or null. No thousands begin with a zero: 0.050 is no 50. */
export function readAmount(text: string): number | null {
  const m = text.replace(/[\s$]/g, '').match(/^([1-9]\d{0,2}(?:[.,]\d{3})+|\d{1,7})(?:[.,](\d{1,2}))?$/);
  return m ? Number(m[1].replace(/[.,]/g, '')) * 100 + Number((m[2] ?? '').padEnd(2, '0')) : null;
}
