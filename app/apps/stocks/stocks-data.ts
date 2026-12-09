/**
 * Stock quotes from Finnhub (finnhub.io, free key), shared by the Stocks app
 * and its Glanceboard widget: one cached list, refreshed at most every
 * REFRESH_INTERVAL_MS while something is showing it.
 */
import { ConfigSettingString } from "../../ui/dashboard-settings";
import { fetchWithUserAgent } from "../../util/http";
import { normalizeStockSymbols, parseFinnhubQuote, parseStockSymbols, type StockQuote } from "./stocks-core";

const FINNHUB_QUOTE_URL = "https://finnhub.io/api/v1/quote";
export const REFRESH_INTERVAL_MS = 60_000;

export const finnhubApiKeySetting = new ConfigSettingString({
  id: "finnhub-api-key",
  label: "Finnhub key",
  storageKey: "stocks.finnhubApiKey",
  defaultValue: "",
  inputKind: "password",
  editorTitle: "Finnhub API key",
  glassesEditTitle: "Edit Finnhub key",
  normalize: (value) => (value ?? "").trim(),
  formatValue: (value) => (value ? `${value.slice(0, 4)}...` : "(not set)"),
  description: "Free API key from finnhub.io, used by Stocks for quotes.",
});

export const stockSymbolsSetting = new ConfigSettingString({
  id: "stock-symbols",
  label: "Symbols",
  storageKey: "stocks.symbols",
  defaultValue: "AAPL, MSFT, NVDA",
  editorTitle: "Stock symbols, separated by commas",
  glassesEditTitle: "Edit stock symbols",
  normalize: normalizeStockSymbols,
  description: "The stocks to follow, like AAPL, MSFT, NVDA.",
});

export type StocksState =
  | { kind: "no-key" }
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready"; quotes: StockQuote[]; missing: string[]; updatedAtMs: number };

let state: StocksState = { kind: "loading" };
let lastFetchMs = 0;
let lastFetchKey = "";
let inFlight: Promise<void> | null = null;
const listeners = new Set<() => void>();

export function stocksState(): StocksState {
  return finnhubApiKeySetting.get() ? state : { kind: "no-key" };
}

export function onStocksChanged(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function setState(next: StocksState): void {
  state = next;
  for (const listener of listeners) {
    try {
      listener();
    } catch (error) {
      console.warn("stocks listener failed", error);
    }
  }
}

/** Fetch fresh quotes unless the last fetch (for the same key and symbols) is recent. Never throws. */
export function refreshStocks(force = false): Promise<void> {
  if (inFlight) return inFlight;
  const key = finnhubApiKeySetting.get();
  const symbols = parseStockSymbols(stockSymbolsSetting.get());
  const fetchKey = `${key}|${symbols.join(",")}`;
  if (!key) {
    setState({ kind: "no-key" });
    return Promise.resolve();
  }
  if (!force && fetchKey === lastFetchKey && Date.now() - lastFetchMs < REFRESH_INTERVAL_MS) return Promise.resolve();
  if (state.kind !== "ready" || fetchKey !== lastFetchKey) setState({ kind: "loading" });
  inFlight = fetchQuotes(key, symbols)
    .then((result) => {
      lastFetchMs = Date.now();
      lastFetchKey = fetchKey;
      setState({ kind: "ready", ...result, updatedAtMs: lastFetchMs });
    })
    .catch((error) => setState({ kind: "error", message: (error as Error)?.message ?? String(error) }))
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}

async function fetchQuotes(key: string, symbols: string[]): Promise<{ quotes: StockQuote[]; missing: string[] }> {
  const quotes: StockQuote[] = [];
  const missing: string[] = [];
  for (const symbol of symbols) {
    // The key goes in a header, not the URL, so it stays out of request logs.
    const response = await fetchWithUserAgent(`${FINNHUB_QUOTE_URL}?symbol=${encodeURIComponent(symbol)}`, {
      headers: { "X-Finnhub-Token": key },
    });
    if (response.status === 401 || response.status === 403) throw new Error("Finnhub refused the key");
    if (response.status === 429) throw new Error("Finnhub rate limit, try later");
    if (!response.ok) throw new Error(`Finnhub error ${response.status}`);
    const quote = parseFinnhubQuote(symbol, await response.json());
    if (quote) quotes.push(quote);
    else missing.push(symbol);
  }
  return { quotes, missing };
}
