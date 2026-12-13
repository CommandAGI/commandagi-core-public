/**
 * THE TRADE TOOLS — orders at a venue from a market file of the account's files, for an agent in the cloud.
 *
 * Same shape as `AppToolDef` in @commandagi/core, zero imports, `as const`. The declaration is the applet's; the I/O
 * half is `deployments/platform/cloudflare/api-worker/src/routes/mcp/trading.ts`, which forwards to the api's
 * `/trading/*` routes (`routes/venue-orders.ts`, `data/market-actions.ts`). They are the local host's `market_venues`,
 * `market_order`, `market_account` and `market_cancel` (packages/runtime/local-host/mcp.mjs) for the cloud: the same
 * records (docs/formats.md § orders), the same venues, the same grants.
 *
 * ## Under a standing market grant, recorded first
 *
 * An order is an action under a MARKET GRANT the account made for you (settings → grants; an agent never makes or
 * widens one): the folder of the account's files whose `<name>.market.tsx` files you may order from, the venues and
 * the bounds (symbols, quantity, notional, orders a day). No per-action approval. The order is appended to the market
 * file BEFORE it goes anywhere, naming you and the grant, and then what became of it. Nothing is retried: a retry is a
 * new order you decide on. A cancel is safing: any market grant in force naming the venue covers it.
 *
 * ## Three modes, never mixed
 *
 * `sim` (matched once, here, against the prices the file recorded; nothing anyone holds); paper — a venue's own paper
 * or test account: `alpaca-paper`, `binance-testnet`, `tradier-sandbox` (a real venue, no money moves); and live — REAL
 * MONEY: `alpaca`, `coinbase`, `kraken`, `binance`, `binance-us`, `tradier` (packages/domain/world/venues.js). A paper
 * order never reaches a live account: the connection is chosen by the venue it is (its integration and its own
 * paper/live flag). The venue's key is injected, and each call signed, by the platform and never seen. Before an order
 * is recorded the symbol's rules at the venue are read and a ticket that breaks one is refused. IBKR's venues go through
 * the gateway on the account's own computer: its host's market_order, not these tools.
 *
 * The generic `integration_call` refuses an agent's write to a trading venue: these tools are the one way.
 */
export const TOOLS = [
  {
    name: "trade_venues",
    action: "view",
    description:
      "Where an order from a market file can go now: sim (simulated here against the prices the file recorded; never a position anything holds); the paper venues alpaca-paper, binance-testnet and tradier-sandbox (a venue's own paper or test account: a real venue, no money moves); and the live venues alpaca, coinbase, kraken, binance, binance-us and tradier (REAL MONEY). With each venue's connected accounts, the times in force it takes, how it writes a symbol, and whether it is reachable. Read-only; needs no grant.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "trade_order",
    action: "configure",
    description:
      "Place ONE order from a <name>.market.tsx of the account's files, as yourself, under your market grant (the account makes it at settings → grants: the folder, venues and bounds — symbols, quantity, notional, orders a day; without one you are refused and nothing is recorded or sent). The order is recorded in the file before it goes anywhere. sim: filled once, now, against the recorded best price (a limit that does not cross expires; nothing rests). a venue: the symbol's rules there are read first (price and quantity steps, minimum quantity and notional, whether it trades now) and a ticket that breaks one is refused with nothing recorded; then it is sent once to the one connected account of that venue (a live venue is REAL MONEY); accepted means the venue took it, not that it filled — read it back with trade_account; rejected (nothing placed), failed (not sent) or unknown (it may have been placed; a read-back finds it by its id). Never retried: a retry is a new order you decide on.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "The .market.tsx in the account's files (e.g. desk/aapl.market.tsx)" },
        sym: {
          type: "string",
          description:
            "The symbol as the venue writes it: AAPL, BTC/USD (alpaca), BTC-USD (coinbase), XBTUSD (kraken), BTCUSDT (binance), BTCUSD (binance-us); or an option contract in its one spelling: underlying, expiry, C or P, strike, and x<multiplier> only when it is not 100 (\"AAPL 2026-12-18 C 200\"). Alpaca, Tradier and sim take options; every crypto venue refuses one by name.",
        },
        side: { type: "string", enum: ["buy", "sell"] },
        qty: { type: "number", description: "Quantity above 0 (whole contracts for an option)" },
        type: { type: "string", enum: ["market", "limit", "stop", "stop-limit"] },
        limit: { type: "number", description: "Limit price (a limit or a stop-limit order)" },
        stop: { type: "number", description: "Stop price (a stop or a stop-limit order): the price whose being reached makes the order live" },
        takeProfit: {
          type: "string",
          description:
            "With stopLoss, makes a market or limit order a bracket: two exits on the other side that rest once the entry fills and end together (when one fills the venue cancels the other). The exit limit price, as decimal text (\"200.50\"): above the entry for a buy. Alpaca, Tradier and IBKR take a bracket; Binance takes a buy on a limit entry (its OTOCO order list) and Coinbase a buy (its attached trigger bracket, one order for both exits); every other venue refuses it by name.",
        },
        stopLoss: { type: "string", description: "With takeProfit, makes the order a bracket: the exit stop price, as decimal text, below the entry for a buy" },
        effect: {
          type: "string",
          enum: ["open", "close"],
          description: "An option order only: whether it opens or closes a position. Tradier needs it; Alpaca sends it when given.",
        },
        tif: {
          type: "string",
          description: "Time in force the venue takes (trade_venues lists them: day, gtc, ioc, fok); sim is ioc, a crypto market order ioc",
        },
        venue: {
          type: "string",
          enum: ["sim", "alpaca-paper", "alpaca", "coinbase", "kraken", "binance-testnet", "binance", "binance-us", "tradier-sandbox", "tradier"],
        },
        connection: {
          type: "string",
          description: "Which connected venue account (id or label), when the account has several of that kind",
        },
      },
      required: ["path", "sym", "side", "qty", "type", "venue"],
      additionalProperties: false,
    },
  },
  {
    name: "trade_account",
    action: "view",
    description:
      "Read a venue account back: value, buying power, cash, day change; positions with unrealized P/L; open orders. With path, also asks what became of that market file's pending orders on the venue and appends what changed (order-updates and fills, src venue) — the way an accepted order becomes partial, filled, cancelled or expired. Needs a market grant in force naming the venue.",
    inputSchema: {
      type: "object",
      properties: {
        venue: {
          type: "string",
          enum: ["alpaca-paper", "alpaca", "coinbase", "kraken", "binance-testnet", "binance", "binance-us", "tradier-sandbox", "tradier"],
        },
        path: { type: "string", description: "The .market.tsx whose pending orders to read back (optional)" },
        connection: { type: "string", description: "Which connected account, when several" },
      },
      required: ["venue"],
      additionalProperties: false,
    },
  },
  {
    name: "trade_cancel",
    action: "configure",
    description:
      "Cancel a resting venue order: an order of a market file (order: o-…) or the venue's order id (ref, with venue). Safing: any market grant in force naming the venue covers it, whatever its bounds. Recorded in the file (a cancel line with you as its principal) before it is sent, once; requested means the venue took the cancel, not that the order is cancelled — trade_account says what became of it.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "The .market.tsx to record the cancel in" },
        order: { type: "string", description: "The order id in that file (o-…)" },
        leg: { type: "string", enum: ["take-profit", "stop-loss"], description: "With order: cancel this one exit of a bracket whose entry has filled, by the exit's own venue id (a read-back records it). Where the venue keeps both exits in one order (Coinbase) or ends the pair together (Binance), the venue's cancel of one ends both. Cancelling the order while its entry is open cancels the whole bracket." },
        ref: { type: "string", description: "The venue's order id, for an order not placed from the file" },
        venue: {
          type: "string",
          enum: ["alpaca-paper", "alpaca", "coinbase", "kraken", "binance-testnet", "binance", "binance-us", "tradier-sandbox", "tradier"],
        },
        sym: { type: "string", description: "The symbol, with ref at a Binance venue (it cancels by symbol and id)" },
        connection: { type: "string", description: "Which connected account, when several" },
      },
      required: ["path"],
      additionalProperties: false,
    },
  },
  {
    name: "trade_amend",
    action: "configure",
    description:
      "Amend an order that rests at a venue: replace its quantity, its limit price or its time in force (name at least one, and only what changes). Not safing: the amended order must keep your market grant's venue and bounds and the symbol's rules at the venue, which are read first and refuse it with nothing recorded. The amendment is recorded in the file (an amend line with you as its principal) before it is sent, once; requested means the venue took the amendment, not that the order rests as amended — trade_account says what became of it. At Binance, which cancels and replaces, an answer saying the old order went and the new one did not reads failed: nothing rests there.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "The .market.tsx whose order is amended and recorded (e.g. desk/aapl.market.tsx)" },
        order: { type: "string", description: "The order in that file (o-…): it must rest at a venue, be a limit order, and the file must not say it is final" },
        qty: { type: "number", description: "The new quantity, above 0. Absent: the quantity stays" },
        limit: { type: "number", description: "The new limit price, above 0. Absent: the limit stays" },
        tif: { type: "string", description: "The new time in force, one the venue takes (trade_venues lists them). Absent: the time in force stays" },
        connection: { type: "string", description: "Which connected venue account (id or label), when the account has several of that kind" },
      },
      required: ["path", "order"],
      additionalProperties: false,
    },
  },
] as const;
