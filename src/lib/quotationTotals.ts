export type DiscountType = 'none' | 'percent' | 'flat';

export interface QuotationTotals {
  subtotal: number;
  gstRate: number;
  gstAmount: number;
  subtotalWithGst: number;
  baseDiscountAmount: number;
  waivedGstAmount: number;
  discountAmount: number;
  finalAmount: number;
}

/**
 * Computes quotation totals:
 * 1. GST is added to Subtotal first (`subtotalWithGst = subtotal + gstAmount`).
 * 2. Discount is applied on `subtotalWithGst`.
 * 3. When `waiveGst` is enabled, the GST amount is added to the discount
 *    so the client sees the gross total and a larger discount.
 */
export function calculateQuotationTotals(
  subtotal: number,
  discountType: string | null | undefined,
  discountValue: number | string | null | undefined,
  gstRate: number | string | null | undefined,
  waiveGst = false
): QuotationTotals {
  const safeSubtotal = Math.max(0, Number(subtotal) || 0);
  const safeGstRate = Math.max(0, Number(gstRate) || 0);
  const gstAmount = safeGstRate > 0 ? (safeSubtotal * safeGstRate) / 100 : 0;
  const subtotalWithGst = safeSubtotal + gstAmount;

  const val = Math.max(0, Number(discountValue) || 0);
  const discountBase = waiveGst && gstAmount > 0 ? safeSubtotal : subtotalWithGst;
  let baseDiscountAmount = 0;
  if (discountType === 'percent') {
    baseDiscountAmount = (discountBase * val) / 100;
  } else if (discountType === 'flat') {
    baseDiscountAmount = val;
  }

  const waivedGstAmount = waiveGst && gstAmount > 0 ? gstAmount : 0;
  const discountAmount = baseDiscountAmount + waivedGstAmount;
  const finalAmount = Math.max(0, subtotalWithGst - discountAmount);

  return {
    subtotal: safeSubtotal,
    gstRate: safeGstRate,
    gstAmount,
    subtotalWithGst,
    baseDiscountAmount,
    waivedGstAmount,
    discountAmount,
    finalAmount,
  };
}
