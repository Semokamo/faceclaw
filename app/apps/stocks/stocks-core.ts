/**
 * Pure parts of the Stocks app (no NativeScript): the symbol list, Finnhub
 * quote parsing and the formatting shared by the app and its Glanceboard widget.
 */

/** Finnhub's free tier allows 60 calls a minute; a list longer than this is cut. */
export const MAX_STOCK_SYMBOLS = 12;
const SYMBOL_PATTERN = /^[A-Z0-9.:^=-]{1,20}$/;

export type StockQuote = {
  symbol: string;
  price: number;
  /** Change since the previous close, in percent. */
  changePercent: number;
};

/** "aapl, msft  nvda" -> ["AAPL", "MSFT", "NVDA"]: upper-cased, deduplicated, invalid entries dropped. */
export function parseStockSymbols(text: string | null | undefined): string[] {
  const symbols: string[] = [];
  for (const part of String(text ?? "").split(/[\s,;]+/)) {
    const symbol = part.trim().toUpperCase();
    if (!SYMBOL_PATTERN.test(symbol) || symbols.includes(symbol)) continue;
    symbols.push(symbol);
    if (symbols.length >= MAX_STOCK_SYMBOLS) break;
  }
  return symbols;
}

/** The stored form of a symbol list. */
export function normalizeStockSymbols(text: string | null | undefined): string {
  return parseStockSymbols(text).join(", ");
}

/**
 * A Finnhub /quote body ({c: current, dp: percent change, ...}) as a quote, or
 * null when it has no price (Finnhub answers an unknown symbol with zeros).
 */
export function parseFinnhubQuote(symbol: string, body: unknown): StockQuote | null {
  if (!body || typeof body !== "object") return null;
  const { c, dp } = body as { c?: unknown; dp?: unknown };
  if (typeof c !== "number" || !Number.isFinite(c) || c <= 0) return null;
  return { symbol, price: c, changePercent: typeof dp === "number" && Number.isFinite(dp) ? dp : 0 };
}

/** Two decimals, none from 10,000 up so big prices still fit a widget row. */
export function formatStockPrice(price: number): string {
  return price >= 10_000 ? Math.round(price).toString() : price.toFixed(2);
}

export function formatStockChange(changePercent: number): string {
  const rounded = Math.round(changePercent * 100) / 100;
  return `${rounded > 0 ? "+" : rounded < 0 ? "-" : ""}${Math.abs(rounded).toFixed(2)}%`;
}
