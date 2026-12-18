import type { Usage } from "@earendil-works/pi-ai";

export const categories = ["input", "output", "cacheRead", "cacheWrite"] as const;
export type Rates = Pick<Usage, typeof categories[number]>;
export type Currency = "USD" | "CNY";
type InputRates = Pick<Rates, "input" | "output"> & Partial<Pick<Rates, "cacheRead" | "cacheWrite">>;
export type Pricing = { currency: Currency; multiplier?: number } & (
  | { mode: "request"; amount: number }
  | { mode: "tokens"; rates: InputRates; tiers?: { aboveInput: number; rates: InputRates }[] }
);

function invalid(): never { throw Error("model_price_invalid"); }
function fields(value: object, allowed: string[]) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).some(k => !allowed.includes(k))) invalid();
}
function nonnegative(n: number) {
  if (!Number.isFinite(n) || n < 0) invalid();
  return n;
}
function normalize(r: InputRates): Rates {
  fields(r, [...categories]);
  const input = nonnegative(r.input);
  return { input, output: nonnegative(r.output),
    cacheRead: r.cacheRead === undefined ? input : nonnegative(r.cacheRead),
    cacheWrite: r.cacheWrite === undefined ? input : nonnegative(r.cacheWrite) };
}

// Price an entire request at the highest matching input threshold. No implicit FX conversion.
export function preparePrice(price?: Pricing, legacy?: Rates) {
  if (legacy !== undefined) {
    if (price !== undefined || !legacy || categories.some(k => !Number.isFinite(legacy[k]))) invalid();
    price = { currency: "USD", mode: "tokens", rates: legacy };
  }
  if (price === undefined) return;
  if (!price || (price.currency !== "USD" && price.currency !== "CNY")) invalid();
  const { currency, mode } = price;
  const factor = nonnegative(price.multiplier === undefined ? 1 : price.multiplier);
  const rounded = (nano: number) => {
    const result = Math.ceil(nano * factor);
    return Number.isSafeInteger(result) ? result : invalid();
  };
  if (mode === "request") {
    fields(price, ["currency", "mode", "amount", "multiplier"]);
    const fixed = rounded(nonnegative(price.amount) * 1e9);
    return { currency, mode, reserve: () => fixed, charge: () => fixed };
  }
  if (mode !== "tokens") return invalid();
  fields(price, ["currency", "mode", "rates", "tiers", "multiplier"]);
  const levels = [{ aboveInput: -1, rates: normalize(price.rates) }];
  if (price.tiers !== undefined) {
    if (!Array.isArray(price.tiers) || price.tiers.length > 100) invalid();
    for (const tier of price.tiers) {
      fields(tier, ["aboveInput", "rates"]);
      if (!Number.isSafeInteger(tier.aboveInput) || tier.aboveInput <= levels.at(-1)!.aboveInput) invalid();
      levels.push({ aboveInput: tier.aboveInput, rates: normalize(tier.rates) });
    }
  }
  return { currency, mode,
    reserve(window: number, maxTokens: number) {
      return Math.max(...levels.filter(t => t.aboveInput < window).map(({ rates: r }) =>
        rounded((window * Math.max(r.input, r.cacheRead, r.cacheWrite) + maxTokens * r.output) * 1000)));
    },
    charge(u: Rates) {
      const context = u.input + u.cacheRead + u.cacheWrite;
      const { rates } = levels.findLast(t => context > t.aboveInput)!;
      return rounded(categories.reduce((sum, k) => sum + u[k] * rates[k], 0) * 1000);
    },
  };
}

export function ledger(budget?: number) {
  if (budget !== undefined && (!Number.isFinite(budget) || budget < 0 || !Number.isSafeInteger(Math.floor(budget * 1e9))))
    throw Error("model_config_invalid");
  return { budget: budget === undefined ? undefined : Math.floor(budget * 1e9), reserved: 0, spent: 0, uncertain: 0 };
}
