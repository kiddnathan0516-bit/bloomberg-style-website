// Prints today's market indicators in the terminal.  Usage: npm run markets
import path from "node:path";
process.env.LOCAL_STORE_DIR ||= path.resolve(".data");
const { refreshMarkets } = await import("../lib/markets.js");

const signed = (n: number | undefined, unit = "%") => (n == null ? "-" : `${n > 0 ? "+" : ""}${n.toFixed(2)}${unit}`);
const { rows } = await refreshMarkets();
console.table(
  rows.map((r) => ({
    Indicator: r.name,
    Latest: r.value == null ? "unavailable" : r.value.toFixed(2) + (r.kind === "price" ? "" : "%"),
    Day: signed(r.day?.pct),
    Week: signed(r.week?.pct),
    "vs prior month": r.kind === "cpi" ? signed(r.month?.pct) : signed(r.month?.abs, " pt"),
    "As of": r.asOf ?? "-",
    Source: `${r.source ?? "-"}${r.stale ? " (not updated)" : ""}`,
  })),
);
if (rows.some((r) => r.stale)) process.exitCode = 1;
