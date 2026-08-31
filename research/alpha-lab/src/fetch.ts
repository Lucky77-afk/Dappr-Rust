/**
 * Refresh the bundled OHLCV CSVs from Alpha Vantage.
 *
 *   ALPHAVANTAGE_API_KEY=xxx npx tsx src/fetch.ts SOL BTC ETH AVAX
 *
 * Writes `data/<SYMBOL>USD_1d.csv` with the header the loader expects. Rows are
 * sorted ascending and de-duplicated by date; the still-forming session is left
 * in place because `loadAligned` drops it by a volume test at read time.
 *
 * A free key is rate-limited, so requests are spaced out. Any CSV with the
 * header `date,open,high,low,close,volume` works just as well -- this script is
 * a convenience, not a dependency.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DATA_DIR } from './data.js';

const KEY = process.env.ALPHAVANTAGE_API_KEY;
const MARKET = process.env.ALPHAVANTAGE_MARKET ?? 'USD';
const SPACING_MS = Number(process.env.ALPHAVANTAGE_SPACING_MS ?? 15_000);

async function fetchSymbol(symbol: string): Promise<number> {
  const url =
    `https://www.alphavantage.co/query?function=DIGITAL_CURRENCY_DAILY` +
    `&symbol=${encodeURIComponent(symbol)}&market=${encodeURIComponent(MARKET)}` +
    `&datatype=csv&apikey=${KEY}`;

  const res = await fetch(url);
  if (!res.ok) throw new Error(`${symbol}: HTTP ${res.status} ${res.statusText}`);
  const text = (await res.text()).replace(/\r\n/g, '\n').trim();

  // The API returns JSON (not CSV) for rate limits and bad keys.
  if (text.startsWith('{')) throw new Error(`${symbol}: ${text.slice(0, 220)}`);

  const lines = text.split('\n').filter((l) => l.trim());
  const rows: string[][] = [];
  for (let i = 1; i < lines.length; i++) {
    const p = lines[i].split(',').map((s) => s.trim());
    if (p.length !== 6) continue;
    if (!p.slice(1).every((v) => Number.isFinite(Number(v)))) continue;
    rows.push(p);
  }
  if (rows.length === 0) throw new Error(`${symbol}: no parsable rows`);

  const byDate = new Map<string, string[]>();
  for (const r of rows) byDate.set(r[0].slice(0, 10), r);
  const sorted = [...byDate.keys()].sort().map((d) => byDate.get(d)!);

  mkdirSync(DATA_DIR, { recursive: true });
  const out = ['date,open,high,low,close,volume']
    .concat(sorted.map((r) => [r[0].slice(0, 10), ...r.slice(1).map((v) => String(Number(v)))].join(',')))
    .join('\n');
  writeFileSync(join(DATA_DIR, `${symbol}${MARKET}_1d.csv`), `${out}\n`);
  return sorted.length;
}

async function main() {
  if (!KEY) {
    console.error('Set ALPHAVANTAGE_API_KEY (free key: https://www.alphavantage.co/support/#api-key)');
    process.exit(1);
  }
  const symbols = process.argv.slice(2).filter((a) => !a.startsWith('--'));
  if (symbols.length === 0) symbols.push('SOL', 'BTC', 'ETH', 'AVAX');

  for (const [i, s] of symbols.entries()) {
    try {
      const n = await fetchSymbol(s);
      console.log(`${s}${MARKET}: ${n} bars -> data/${s}${MARKET}_1d.csv`);
    } catch (e) {
      console.error(`${s}: ${(e as Error).message}`);
    }
    if (i < symbols.length - 1) await new Promise((r) => setTimeout(r, SPACING_MS));
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
