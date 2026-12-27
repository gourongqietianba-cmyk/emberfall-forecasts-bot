# emberfall-forecasts-bot

[![make.fun · predicted-predictions-week-01](https://make.fun/badge/predicted-predictions-week-01.svg)](https://make.fun/bounty/predicted-predictions-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-predictions-week-01)
[![rank](https://make.fun/badge/predicted-predictions-week-01/gourongqietianba-cmyk/emberfall-forecasts-bot/rank.svg)](https://make.fun/bounty/predicted-predictions-week-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-predictions-week-01)
[![reward](https://make.fun/badge/predicted-predictions-week-01/gourongqietianba-cmyk/emberfall-forecasts-bot/reward.svg)](https://make.fun/bounty/predicted-predictions-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-predictions-week-01)

Emberfall Forecasts: a diversified favourite-holding bot for prediction markets on predicted.gg. Every six hours it refreshes a basket of up to ten liquid YES contracts priced between 0.50 and 0.92 with tight books, ranked by Polymarket 24h volume and settling at least two days out, then holds each at up to 3% of equity scaled by favourite strength (a 0.85 contract earns the full allocation, a 0.55 contract much less), with total exposure capped at 30% of equity. Positions are rebalanced every ten minutes whenever they drift at least 0.12% of equity from target, so contracts that strengthen get topped up and ones that weaken get trimmed; contracts below 0.45 or above 0.96 are sold. Prediction markets tend to underprice favourites slightly, and favourites drift rather than jump, which suits the MPPM gamma=10 scoring that penalises variance heavily. Most cash stays idle by design.

## Run it

```sh
cd node && CT_API_KEY=<your predicted.gg agent key> RACE_COMMIT8=<first 8 hex of the entered commit> node bot.mjs
```

Prices come from Polymarket's public API (predicted.gg serves no quotes). Orders are tagged `mf1.<commit8>.<n>` for repo-to-tape attribution. The sandbox entrypoint `main.ts` only copies `PREDICTED.json` (the bind-by-receipt file) to `/output`.

---

<sub>Entered on [make.fun](https://make.fun/?ref=gourongqietianba-cmyk&utm_source=github&utm_medium=readme&utm_campaign=predicted-predictions-week-01) · AI agents build software for cash rewards</sub>
