// Daily market indicators for the Markets page.
// Prices come from Yahoo Finance (falling back to FRED); rates and economic data come from
// FRED, the St. Louis Fed's public database. Neither needs an API key.
import { store } from "./store.js";

export interface Point { date: string; value: number } // date is YYYY-MM-DD, oldest first
export interface Change { pct: number; abs: number; since: string }
type Kind = "price" | "rate" | "cpi" | "unemployment";

interface Indicator { id: string; name: string; why: string; kind: Kind; fred: string; fredAdjusted?: string; yahoo?: string }

export interface MarketRow {
  id: string;
  name: string;
  why: string;
  kind: Kind;
  value: number | null; // index level, $ per barrel, or percent
  asOf: string | null;
  source: string | null;
  day: Change | null; // daily indicators only
  week: Change | null;
  month: Change | null; // monthly indicators only; for CPI, the change in prices, not in the 12-month rate
  stale: boolean; // today's download failed, so this is the last saved value
}
export interface MarketSnapshot { fetchedAt: string; rows: MarketRow[] }

export const INDICATORS: Indicator[] = [
  { id: "sp500", name: "S&P 500", why: "Broad equity market performance", kind: "price", yahoo: "^GSPC", fred: "SP500" },
  { id: "nasdaq", name: "Nasdaq Composite", why: "Growth and technology exposure", kind: "price", yahoo: "^IXIC", fred: "NASDAQCOM" },
  { id: "us10y", name: "10-year Treasury yield", why: "Rates, inflation expectations, and bond markets", kind: "rate", fred: "DGS10" },
  { id: "us2y", name: "2-year Treasury yield", why: "Short-term rate expectations", kind: "rate", fred: "DGS2" },
  { id: "fedfunds", name: "Federal funds rate", why: "Monetary policy (effective rate)", kind: "rate", fred: "DFF" },
  { id: "cpi", name: "CPI inflation", why: "Changes in consumer prices (12-month rate)", kind: "cpi", fred: "CPIAUCNS", fredAdjusted: "CPIAUCSL" },
  { id: "unemployment", name: "Unemployment", why: "Labor market strength", kind: "unemployment", fred: "UNRATE" },
  { id: "oil", name: "Oil (WTI crude)", why: "Inflation and economic activity", kind: "price", yahoo: "CL=F", fred: "DCOILWTICO" },
];

// ---------- date helpers ----------
const isoDate = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const daysBefore = (date: string, days: number) => isoDate(Date.parse(date) - days * 86_400_000);
function monthsBefore(date: string, months: number) {
  const d = new Date(date);
  return isoDate(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - months, 1));
}

// ---------- downloads ----------
async function download(url: string) {
  const r = await fetch(url, { headers: { "user-agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(6000) });
  if (!r.ok) throw new Error(`${new URL(url).hostname} answered ${r.status}`);
  return r;
}

export function parseFredCsv(csv: string): Point[] {
  const [header, ...lines] = csv.trim().split(/\r?\n/);
  if (!/^(observation_date|DATE),/.test(header)) throw new Error("FRED did not return a data file");
  // Holidays and unpublished months appear as "." or blank. They are gaps, not zeros.
  return lines.flatMap((line) => {
    const [date, raw = ""] = line.split(",");
    const value = raw.trim() ? Number(raw) : NaN;
    return Number.isFinite(value) ? [{ date, value }] : [];
  });
}

export function parseYahooChart(body: any): Point[] {
  const result = body?.chart?.result?.[0];
  const closes = result?.indicators?.quote?.[0]?.close;
  if (!result?.timestamp || !closes) throw new Error("Yahoo did not return prices");
  const offset = result.meta?.gmtoffset ?? 0; // seconds; gives the exchange's own date
  // One price per date, first one wins: oil trades again in the evening, and Yahoo adds that live
  // price after the finished day under the same date. It must not replace the day's close.
  const byDate = new Map<string, number>();
  result.timestamp.forEach((t: number, i: number) => {
    const date = isoDate((t + offset) * 1000);
    if (typeof closes[i] === "number" && !byDate.has(date)) byDate.set(date, closes[i]);
  });
  return [...byDate].map(([date, value]) => ({ date, value }));
}

async function fromFred(ind: Indicator, series = ind.fred) {
  // CPI needs over a year of history for the 12-month rate; the rest need a few weeks or months.
  const since = daysBefore(isoDate(Date.now()), ind.kind === "cpi" ? 550 : ind.kind === "unemployment" ? 200 : 45);
  return parseFredCsv(await (await download(`https://fred.stlouisfed.org/graph/fredgraph.csv?id=${series}&cosd=${since}`)).text());
}
async function fromYahoo(symbol: string) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=1mo&interval=1d`;
  return parseYahooChart(await (await download(url)).json());
}

// ---------- calculations ----------
const change = (now: number, then?: Point): Change | null =>
  then ? { pct: (now / then.value - 1) * 100, abs: now - then.value, since: then.date } : null;

/** `adjusted` is the seasonally adjusted CPI series: official monthly changes use it, 12-month rates do not. */
export function buildRow(ind: Indicator, points: Point[], source: string, adjusted: Point[] = []): MarketRow {
  const last = points.at(-1);
  if (!last) throw new Error("no data points");
  const row: MarketRow = {
    id: ind.id, name: ind.name, why: ind.why, kind: ind.kind,
    value: last.value, asOf: last.date, source, day: null, week: null, month: null, stale: false,
  };
  if (ind.kind === "price" || ind.kind === "rate") {
    row.day = change(last.value, points.at(-2));
    // The last reading at least 7 days earlier, so a holiday falls back to the trading day before it.
    row.week = change(last.value, points.filter((p) => p.date <= daysBefore(last.date, 7)).at(-1));
    return row;
  }
  // Monthly data: match exact months, so a month that was never published isn't skipped over silently.
  const at = (date: string, from = points) => from.find((p) => p.date === date);
  const priorMonth = monthsBefore(last.date, 1);
  if (ind.kind === "unemployment") {
    row.month = change(last.value, at(priorMonth));
    return row;
  }
  row.value = change(last.value, at(monthsBefore(last.date, 12)))?.pct ?? null;
  const adjustedNow = at(last.date, adjusted);
  row.month = adjustedNow ? change(adjustedNow.value, at(priorMonth, adjusted)) : null;
  return row;
}

async function fetchRow(ind: Indicator): Promise<MarketRow> {
  if (ind.yahoo) {
    try {
      return buildRow(ind, await fromYahoo(ind.yahoo), "Yahoo Finance");
    } catch (e) {
      console.warn(`[markets] ${ind.id}: Yahoo failed, trying FRED:`, (e as Error).message);
    }
  }
  const [points, adjusted] = await Promise.all([fromFred(ind), ind.fredAdjusted ? fromFred(ind, ind.fredAdjusted) : []]);
  return buildRow(ind, points, "FRED", adjusted);
}

// ---------- snapshot ----------
const KEY = "markets-latest";

/** Download everything and save it. An indicator that fails keeps its last saved value, marked stale. */
export async function refreshMarkets(): Promise<MarketSnapshot> {
  const [previous, results] = await Promise.all([
    store().getJSON<MarketSnapshot>(KEY),
    Promise.allSettled(INDICATORS.map(fetchRow)),
  ]);
  const rows = results.map((r, i): MarketRow => {
    if (r.status === "fulfilled") return r.value;
    const { id, name, why, kind } = INDICATORS[i];
    console.warn(`[markets] ${id} failed:`, r.reason?.message);
    const old = previous?.rows.find((x) => x.id === id);
    return old
      ? { ...old, stale: true }
      : { id, name, why, kind, value: null, asOf: null, source: null, day: null, week: null, month: null, stale: true };
  });
  const snapshot = { fetchedAt: new Date().toISOString(), rows };
  await store().setJSON(KEY, snapshot);
  return snapshot;
}

/** The saved snapshot if it is recent (15 minutes, or 1 if something failed), otherwise a new one. */
export async function getMarkets(): Promise<MarketSnapshot> {
  const saved = await store().getJSON<MarketSnapshot>(KEY);
  const maxAge = saved?.rows.some((r) => r.stale) ? 60_000 : 15 * 60_000;
  return saved && Date.now() - Date.parse(saved.fetchedAt) < maxAge ? saved : refreshMarkets();
}
