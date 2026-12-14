// Price-mark rules. Pure: decides which CoinGecko sample stands for "the price at payment time"
// and whether "today's rate" is fresh enough to compare against.

export const MAX_HISTORIC_OFFSET_SEC = 60 * 60; // a sample further than 1 hour from the payment is not used
export const MAX_CURRENT_AGE_SEC = 15 * 60; // today's rate older than 15 minutes blocks the comparison
export const KEYLESS_HISTORY_DAYS = 365; // CoinGecko public API limit

export const MARK_REFUSALS = {
  history_out_of_range: {
    title: 'This transfer is more than 365 days old, past the limit of free price history',
    detail: 'CoinGecko\'s public API only serves SOL prices for the last 365 days. Without the price on the day of the transfer, Fair Return will not guess what it was worth.',
    fix: 'Agree the original local-currency value from your own records. Whoever runs Fair Return can lift the limit with a paid CoinGecko key (COINGECKO_API_KEY with COINGECKO_API_PLAN=pro).',
  },
  history_unavailable: {
    title: 'The price at the time of the transfer is not available right now',
    detail: 'CoinGecko did not return a price sample within one hour of the transfer, so we will not estimate the original value.',
    fix: 'Try again in a minute.',
  },
  current_stale: {
    title: 'Today\'s SOL rate is out of date',
    detail: 'The latest CoinGecko rate we could get is more than 15 minutes old. A same-value amount based on it could be wrong.',
    fix: 'Try again in a minute. Returning the original SOL amount does not depend on today\'s rate.',
  },
  current_unavailable: {
    title: 'Today\'s SOL rate is not available right now',
    detail: 'CoinGecko did not answer, so we cannot work out the same-value amount.',
    fix: 'Try again in a minute. Returning the original SOL amount does not depend on today\'s rate.',
  },
};

/**
 * @param {Array<[number, number]>} prices  CoinGecko market_chart "prices": [ms, price]
 * @param {number} paymentTimeSec
 */
export function pickHistoricMark(prices, paymentTimeSec) {
  const valid = (prices || []).filter((p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]) && p[1] > 0);
  if (!valid.length) return { ok: false, code: 'history_unavailable', ...MARK_REFUSALS.history_unavailable };
  const t = paymentTimeSec * 1000;
  let best = valid[0];
  for (const p of valid) if (Math.abs(p[0] - t) < Math.abs(best[0] - t)) best = p;
  const offsetSec = Math.round((best[0] - t) / 1000);
  if (Math.abs(offsetSec) > MAX_HISTORIC_OFFSET_SEC) {
    return { ok: false, code: 'history_unavailable', ...MARK_REFUSALS.history_unavailable };
  }
  return {
    ok: true,
    mark: { price: best[1], sampleTime: Math.round(best[0] / 1000), offsetSec, resolution: resolutionOf(valid) },
  };
}

function resolutionOf(points) {
  if (points.length < 2) return 'single sample';
  const gaps = [];
  for (let i = 1; i < points.length; i++) gaps.push(points[i][0] - points[i - 1][0]);
  gaps.sort((a, b) => a - b);
  const median = gaps[Math.floor(gaps.length / 2)] / 60000;
  if (median <= 10) return '5-minute';
  if (median <= 90) return 'hourly';
  return 'daily';
}

export function historyInRange(paymentTimeSec, nowSec, hasKey = false) {
  return hasKey || nowSec - paymentTimeSec <= KEYLESS_HISTORY_DAYS * 86400 - 3600;
}

/**
 * @param {{price:number, updatedAt:number}|null} mark  updatedAt = CoinGecko last_updated_at (seconds)
 */
export function checkCurrentMark(mark, nowSec) {
  if (!mark || !Number.isFinite(mark.price) || mark.price <= 0 || !Number.isFinite(mark.updatedAt)) {
    return { ok: false, code: 'current_unavailable', ...MARK_REFUSALS.current_unavailable };
  }
  const ageSec = Math.max(0, Math.round(nowSec - mark.updatedAt));
  if (ageSec > MAX_CURRENT_AGE_SEC) {
    return { ok: false, code: 'current_stale', ageSec, ...MARK_REFUSALS.current_stale };
  }
  return { ok: true, ageSec };
}
