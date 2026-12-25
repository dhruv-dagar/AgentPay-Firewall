// Inputs and API responses use rupees. Only compare and send integer paise.
export function toPaise(rupees: unknown): number | null {
  if (typeof rupees !== "number" || !Number.isFinite(rupees) || rupees < 0) return null;
  const paise = Math.round(rupees * 100);
  return Number.isSafeInteger(paise) && paise / 100 === rupees ? paise : null;
}
