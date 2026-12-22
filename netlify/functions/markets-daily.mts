// Saves the market indicators every weekday at 22:30 UTC, after the US stock market closes.
// Netlify runs scheduled functions only on the published site, not on previews.
import type { Config } from "@netlify/functions";
import { refreshMarkets } from "../../lib/markets.js";

export default async () => {
  const { rows } = await refreshMarkets();
  console.log(`[markets] saved ${rows.filter((r) => !r.stale).length}/${rows.length} indicators`);
};

export const config: Config = { schedule: "30 22 * * 1-5" };
