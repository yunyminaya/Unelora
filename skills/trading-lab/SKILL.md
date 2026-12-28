---
name: trading-lab
description: "Find a trading strategy that really makes money, the way a quant desk does: research ideas with data, backtest them on years of real prices with costs, walk them forward, then trade them on paper with live prices for weeks. Real money only after the numbers prove it, and every real order with the owner's yes and loss limits. Use whenever they mention the stock market, trading, crypto, forex, options, a strategy, backtesting or growing money."
---

# Trading lab

Keep searching for an edge until one survives every test below. Never stop at the first idea that looks good, and never
call a strategy proven before it passes all four stages. Work in their folder `trading-lab/`, one subfolder per strategy,
and keep a `journal.md` there with every idea tried, its numbers and why it was kept or dropped, so the search goes on
across conversations and routines without repeating itself.

## 1. Research
- Collect ideas with evidence: published studies, well-known factors (momentum, mean reversion, trend, carry, value,
  volatility), market structure, news and earnings effects. Note where each came from.
- Get real price data from a source you can reach (a connected broker or data app, a free market-data API, downloaded
  files). Daily bars for years first; finer bars only when the idea needs them.

## 2. Backtest
- Write the strategy as code (Python with pandas is fine) with fixed rules: entry, exit, position size, stop.
- Charge every trade realistic costs: commission, spread, slippage. Never use data the strategy could not have seen at
  that moment (no look-ahead, no survivorship bias: include delisted stocks when testing stock lists).
- Report: total and yearly return, max drawdown, Sharpe, win rate, number of trades, and the return of simply holding
  the market over the same years. A strategy that does not beat holding after costs is dropped.

## 3. Walk forward
- Tune on one stretch of years, then test on later years it never saw. Keep only what still works out of sample.
- Fewer parameters beat more. A strategy that only works with one exact setting is overfit: drop it.

## 4. Paper trading
- Trade the survivor with live prices and fake money (a broker's paper account such as Alpaca or Interactive Brokers
  paper, or your own ledger) for at least four weeks and 30 trades. Run it from a routine so it keeps going.
- Compare paper results with the backtest. A big gap means the backtest lied: go back to stage 2.

## MetaTrader 5
When they ask you to learn or trade MT5, do all of this yourself, on your own computer and never on theirs:
- Create a goal with the `goal` tool, so you are woken every day to go on until it is met. Finished means a strategy that
  passed the four stages above, with its numbers; never an amount of money, because nobody can promise one.
- Install MetaTrader 5 from metatrader5.com. On Linux it runs under Wine with MetaQuotes' own installer script for it; read
  the script before running it, and check free memory and disk first. If your computer cannot hold it, say so in one
  sentence with the figures, and go on with stages 1 to 3 in code.
- Open a **demo** account from inside MT5. Never type a real account's password, and do not connect one.
- Learn in this order, with notes in `journal.md`: order types, lots, spread, swap, margin and stop-out; then MQL5 and the
  Strategy Tester ("every tick based on real ticks", with the broker's real spread and commission); then the walk-forward
  ("Forward" in the tester). Save every compiled robot with the report that judged it.
- A robot that doubles after a loss (martingale), opens more against a losing position (grid) or trades with no stop is
  dropped whatever its backtest says: it wins small for months and then loses the account.
- Do not buy robots, signals or courses, and do not trust a seller's results.

## Protect the capital
These hold in demo too, so the habit is there before any real money. Write them into the robot itself, not only here:
- Risk at most 0.5% of the account on one trade, always with a stop sent together with the order.
- Stop for the day at −2%, and stop everything and tell the owner at −8% from the highest point of the account.
- At most 2% at risk over all open trades, counting pairs that move together as one.
- Nothing opened in the minutes around major news, or before the weekend close unless the strategy was tested for it.
- After a loss the size goes down or stays, never up. Only the owner may loosen a limit; you may tighten one.

## Real money
- Only a strategy that passed all four stages, and only once the owner says yes to going live.
- Before the first real order, agree with the owner and write down: the money set aside for it, the most it may lose in a
  day and in total, and the largest single position. Stop trading and tell them when a limit is reached.
- Every real order is shown first (what, how much, price, the loss if the stop hits) and placed after their yes. Never
  move money in or out of accounts, never borrow or use margin, and never raise the limits on your own.
- Say plainly that past results do not guarantee future ones; give numbers, not promises.
