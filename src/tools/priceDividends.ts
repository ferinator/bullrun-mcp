import { bullrunGet } from "../bullrun.js";

/** Answer of /api/prices/{ticker}/dividends: some stored histories have past dividends taken out of earlier prices. */
interface PriceDividends {
  dividends?: { exDate: string; amount: number | null; factor: number | null }[];
  completeFrom?: string | null;
}

export interface ClosePoint { date: string; close: number }

interface QuotedBar {
  tradeDate: string;
  closePrice?: number | null;
  openPrice?: number | null;
  highPrice?: number | null;
  lowPrice?: number | null;
}

/** The dividends earlier prices of a listing are reduced by, or null when that cannot be read. */
export async function readPriceDividends(ticker: string): Promise<PriceDividends | null> {
  try { return await bullrunGet<PriceDividends>(`/api/prices/${encodeURIComponent(ticker)}/dividends`); }
  catch { return null; }
}

/** What a caller has to know before quoting the change between two stored closes, or null. */
export function dividendWarning(known: PriceDividends | null, first: ClosePoint | null, last: ClosePoint | null, currency: string | null | undefined): string | null {
  if (!first || !last || !Array.isArray(known?.dividends)) return null;
  const inside = known.dividends.filter(d => d.exDate > first.date && d.exDate <= last.date);
  if (!inside.length) return null;
  const unit = currency ? ` ${currency}` : "";
  const list = inside.slice(0, 8).map(d => d.amount == null ? d.exDate : `${d.exDate}${unit} ${Number(d.amount.toPrecision(6))}`).join(", ");
  const certain = known.completeFrom != null && first.date >= known.completeFrom && inside.every(d => d.factor != null);
  const start = `Closes before an ex-dividend date below are stored reduced by that dividend, so changes across it include the dividend: ${list}${inside.length > 8 ? ` and ${inside.length - 8} earlier` : ""}.`;
  if (!certain) return `${start} The change of the price alone cannot be stated with certainty.`;
  const factor = inside.reduce((product, d) => product * (d.factor as number), 1);
  const quoted = first.close / factor;
  const change = (last.close / quoted - 1) * 100;
  return `${start} As quoted, the price went from ${Number(quoted.toPrecision(6))} on ${first.date} to ${Number(last.close.toPrecision(6))} on ${last.date}: ${change >= 0 ? "+" : ""}${change.toFixed(2)}% for the price alone.`;
}

/** Bars with the prices as quoted: what is known to have been taken out of earlier ones goes back in. */
export function quotedBars<T extends QuotedBar>(known: PriceDividends | null, rows: T[]): T[] {
  const found = (Array.isArray(known?.dividends) ? known.dividends : []).filter(d => d.factor != null);
  if (!found.length) return rows;
  return rows.map(row => {
    const kept = found.reduce((product, d) => d.exDate > row.tradeDate ? product * (d.factor as number) : product, 1);
    if (kept === 1) return row;
    const quoted = (price: number | null | undefined) => price == null ? price : Number((price / kept).toPrecision(6));
    return { ...row, closePrice: quoted(row.closePrice), openPrice: quoted(row.openPrice), highPrice: quoted(row.highPrice), lowPrice: quoted(row.lowPrice) };
  });
}
