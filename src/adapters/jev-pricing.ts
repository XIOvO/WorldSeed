/** Global TypeSafe endpoint, ordinary context only. Amounts are integer billionths of USD. */
export const model = "jev-1.16.0";
const cutoff = Date.parse("2027-01-01T00:00:00Z");
export const rateNano = (at: number) => at < cutoff ? 21 : 42;
export const maxInput = 65_536;
export const reserve = maxInput * 42;
export const globalJevTariff = {
  id: "typesafe-jev-1.16.0-202612",
  reserveNanoUsd: reserve,
  estimate(inputTokens: number, _outputTokens: number, time: number) {
    if (inputTokens > maxInput) throw Error("usage_invalid");
    return inputTokens * rateNano(time);
  },
};
