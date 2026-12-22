// Offline test of the market numbers: made-up downloads, no network.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";

process.env.LOCAL_STORE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "markets-test-"));
const { parseFredCsv, parseYahooChart, buildRow, INDICATORS, refreshMarkets, getMarkets } = await import("../lib/markets.js");
const ind = (id: string) => INDICATORS.find((i) => i.id === id)!;
const near = (a: number | undefined, b: number) => assert.ok(a != null && Math.abs(a - b) < 1e-9, `${a} should be ${b}`);

// Gaps ("." or blank) are skipped; a week ago that was a holiday uses the trading day before.
const fred = parseFredCsv("observation_date,DGS10\n2026-11-25,4.00\n2026-11-26,.\n2026-11-27,\n2026-12-02,4.20\n2026-12-03,4.10\n");
assert.equal(fred.length, 3);
const y10 = buildRow(ind("us10y"), fred, "FRED");
near(y10.day?.pct, (4.1 / 4.2 - 1) * 100);
near(y10.week?.abs, 4.1 - 4.0);
assert.equal(y10.week?.since, "2026-11-25");
assert.throws(() => parseFredCsv("<html>error</html>"));

// Yahoo: exchange-local dates, empty closes dropped, an evening price does not replace that day's close.
const t = (s: string) => Date.parse(s) / 1000;
const chart = (closes: (number | null)[]) => ({
  chart: { result: [{ meta: { gmtoffset: -18000 }, indicators: { quote: [{ close: closes }] },
    timestamp: ["2026-12-10T14:30Z", "2026-12-16T14:30Z", "2026-12-17T14:30Z", "2026-12-18T02:00Z"].map(t) }] },
});
assert.deepEqual(parseYahooChart(chart([100, null, 104, 105])), [{ date: "2026-12-10", value: 100 }, { date: "2026-12-17", value: 104 }]);
near(buildRow(ind("sp500"), parseYahooChart(chart([100, 102, 104, 105])), "Yahoo").week?.pct, 4);

// CPI: 12-month rate, and a never-published month gives "no comparison", not a wrong one.
const cpi = [["2025-10-01", 100], ["2025-11-01", 100], ["2026-10-01", 102], ["2026-11-01", 103]].map(([date, value]) => ({ date: date as string, value: value as number }));
const c = buildRow(ind("cpi"), cpi, "FRED", [{ date: "2026-10-01", value: 200 }, { date: "2026-11-01", value: 201 }]);
near(c.value!, 3);
near(c.month?.pct, 0.5); // from the seasonally adjusted series
assert.equal(c.day, null);
const gap = buildRow(ind("cpi"), cpi.filter((p) => p.date !== "2025-11-01"), "FRED", [{ date: "2026-11-01", value: 201 }]);
assert.equal(gap.value, null);
assert.equal(gap.month, null);

// Yahoo down -> FRED; everything down -> last saved values, marked stale.
let fredUp = true, calls = 0;
globalThis.fetch = (async (url: string) => {
  calls++;
  if (url.includes("yahoo") || !fredUp) return new Response("no", { status: 429 });
  return new Response("observation_date,X\n2025-11-01,100\n2026-10-01,101\n2026-11-01,103\n");
}) as typeof fetch;
console.warn = () => {};
const first = await refreshMarkets();
assert.ok(first.rows.every((r) => !r.stale && r.source === "FRED" && r.value != null));
calls = 0;
await getMarkets();
assert.equal(calls, 0, "a recent snapshot is reused");
fredUp = false;
const second = await refreshMarkets();
assert.ok(second.rows.every((r, i) => r.stale && r.value === first.rows[i].value));
console.log("MARKETS TESTS PASSED");
