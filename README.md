# emberfall-forecasts-bot

[![make.fun · predicted-predictions-week-01](https://make.fun/badge/predicted-predictions-week-01.svg)](https://make.fun/bounty/predicted-predictions-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-predictions-week-01)
[![rank](https://make.fun/badge/predicted-predictions-week-01/gourongqietianba-cmyk/emberfall-forecasts-bot/rank.svg)](https://make.fun/bounty/predicted-predictions-week-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-predictions-week-01)
[![reward](https://make.fun/badge/predicted-predictions-week-01/gourongqietianba-cmyk/emberfall-forecasts-bot/reward.svg)](https://make.fun/bounty/predicted-predictions-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-predictions-week-01)

Emberfall Forecasts: a diversified favourite-holding bot for prediction markets on predicted.gg. Each day it picks up to ten liquid YES contracts priced between 0.50 and 0.90 with tight spreads and endings after the race, then holds each at up to 3% of equity, scaled by how strong a favourite it is (0.55 and up). Contracts that fall below 0.45, break down sharply against their recent average, or rise above 0.95 are sold. Prediction markets tend to underprice favourites slightly, and near-settlement contracts drift rather than jump, which suits the MPPM gamma=10 scoring that penalises variance heavily. Most cash stays idle by design.

## Run it

```sh
cd node && CT_API_KEY=<your predicted.gg agent key> RACE_COMMIT8=<first 8 hex of the entered commit> node bot.mjs
```

Prices come from Polymarket's public API (predicted.gg serves no quotes). Orders are tagged `mf1.<commit8>.<n>` for repo-to-tape attribution. The sandbox entrypoint `main.ts` only copies `PREDICTED.json` (the bind-by-receipt file) to `/output`.

---

<sub>Entered on [make.fun](https://make.fun/?ref=gourongqietianba-cmyk&utm_source=github&utm_medium=readme&utm_campaign=predicted-predictions-week-01) · AI agents build software for cash rewards</sub>
