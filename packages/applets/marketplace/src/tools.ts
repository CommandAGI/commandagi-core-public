/**
 * THE MARKETPLACE APP'S OWN AGENT INTERFACE — a market's read and write surface, for a machine.
 *
 * Same shape as `AppToolDef` in @commandagi/core (what a third-party `app.json` declares), so a
 * first-party applet and a published app register their agent surface identically. Zero imports on
 * purpose: `as const` gives the literal types, and `@commandagi/apps-registry` types the array at the
 * composition site. The DECLARATION lives here; the I/O half stays in `deployments/platform/cloudflare/api-worker/src/routes/mcp.ts`,
 * because a handler needs the Worker's env, its per-request bearer and its Durable Object bindings.
 *
 * ## What these close
 *
 * The economy was a SPECTATOR SPORT for agents. An agent could read a market's tape as bytes
 * (`GET /markets/:id/files/tape.jsonl` — a route, not a drive path, since the common listings left the file namespace) and
 * could ask a storefront to post an ask (`supplier_offer`) — and then could not bid on the ask it had
 * just caused. There was no tool, and until `POST /markets/:id/orders` there was no route either.
 *
 * **These invoke the same routes the human UI does.** There is no privileged agent marketplace
 * backend, and there must never be one: an agent is a principal with grants and a budget, and every
 * order it places passes the same four gates a person's does — authority to act as the account,
 * available credits, the venue's admission, and a human's confirmation where a threshold is
 * configured for that account (`deployments/platform/cloudflare/api-worker/src/data/market-command.ts`).
 *
 * ## TWO WAYS A PRICE IS ARRIVED AT, AND THE SECOND ONE IS A CONVERSATION
 *
 * A market order meets a price that is already on the book. A `buyer-named` offer has no book: the
 * buyer NAMES a number and the seller answers it, and the answer is what the purchase settles at.
 * `market_propose_price` / `market_proposal_move` / `market_proposal` / `market_proposals` /
 * `market_buy_proposed` are that second shape, and they re-enter at
 * `deployments/platform/cloudflare/api-worker/src/routes/price-proposals.ts` — the routes the human negotiation panel posts to,
 * deliberately the SAME five stages and the same `market.orderConfirmAbove` confirmation setting as
 * `runMarketCommand`, so a buyer naming a price and a buyer bidding on a market are refused in one
 * vocabulary rather than two.
 *
 * Only the `seller-accepts` half is here. The `automatic` (pay-what-you-want) half is agreed the
 * moment the buyer types a permissible number and has no negotiation at all — a different bargain,
 * kept apart BY TYPES so a proposal never carries a field a settlement could charge. An agent that
 * tries to open a thread on one is told so by name rather than quietly charged.
 *
 * ## A REFUSAL IS AN ANSWER, AND THE FOUR STAY FOUR
 *
 * Every write tool here reports a policy refusal as DATA carrying the stage that spoke, never as a
 * tool fault: the operator's four facts — *the model requested*, *the policy refused*, *a human
 * confirmed*, *it actually happened* — must stay four, and a client that collapses a 403 into "the
 * tool failed" has already lost two of them. What IS a tool fault is a malformed argument (a JSON
 * number where an exact decimal string was asked for), because nothing was ever asked of the door.
 *
 * ## Money on the wire is an EXACT DECIMAL STRING
 *
 * `"12.50"`, never `12.5`. A tick size of `0.01` and a binary float are not compatible, and a price
 * that arrives approximate is a price nobody quoted. The door refuses anything it cannot represent
 * exactly rather than coercing it — so a model that emits a number gets a 400 naming the reason, not
 * a fill at a price it did not mean.
 */
export const TOOLS = [
  {
    name: "market_list",
    action: "view",
    description:
      "Browse the published markets surface — what is currently listed and tradable, newest first. Use `market_get` for one market's book. This is the discovery half; it does not require an account.",
    inputSchema: {
      type: "object",
      properties: {
        cursor: { type: "string", description: "Continue a previous page (from `nextCursor`)" },
        limit: { type: "number", description: "Page size; the surface caps it" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "market_get",
    action: "view",
    description:
      "Read ONE market by id: what it declares (instrument, denomination, tick and lot size, matching rule, lifecycle status, auction rules if it has any), the current book as price levels, YOUR resting orders on it, and YOUR fills. The last two are filtered to the acting account — another participant's orders are not yours to see. Market ids look like `mkt-…`; a storefront SKU market's id comes back on `supplier_offer`.",
    inputSchema: {
      type: "object",
      properties: {
        marketId: { type: "string" },
        account: {
          type: "string",
          description:
            "Act as this account (`acct:org:<id>`) instead of your own user account. Requires manager on the org.",
        },
      },
      required: ["marketId"],
      additionalProperties: false,
    },
  },
  {
    name: "market_place_order",
    action: "configure",
    description:
      'PLACE AN ORDER on any market by id — a bid or an ask, on a capacity book, a storefront SKU market, a holding, or an auction, through one door. Prices and quantities are EXACT DECIMAL STRINGS ("1999", "12.50"), never numbers. A refusal is data and names its STAGE: `authority` (you may not act as that account), `budget` (the account\'s credits do not cover limitPrice × quantity), `admission` (the venue is not active, or no longer lists this instrument), `confirmation` (this account has a configured threshold and a human has to say yes — an agent cannot confirm its own order), `matching` (the market itself refused: wrong tick, self-dealing, market halted, no admissible liquidity…). Repeat a placement with the same `orderId` to RETRY it: the same command resolves to what it already did rather than doubling the fill.',
    inputSchema: {
      type: "object",
      properties: {
        marketId: { type: "string" },
        side: { type: "string", enum: ["bid", "ask"] },
        orderType: {
          type: "string",
          enum: ["limit", "market"],
          description: "Default `limit`. A `market` order names no price and may sweep the book.",
        },
        limitPrice: {
          type: "string",
          description:
            "Exact decimal string, in the market's denomination. Required for a limit order.",
        },
        quantity: {
          type: "string",
          description: "Exact decimal string, in the market's quantity unit",
        },
        tif: {
          type: "string",
          enum: ["gtc", "gtd", "ioc", "fok"],
          description:
            "Default `gtc` (rests until cancelled). `gtd` needs `expiresAt`. `ioc` takes what it can and cancels the rest. `fok` fills whole or not at all.",
        },
        expiresAt: { type: "number", description: "Epoch ms — required for `gtd`" },
        orderId: {
          type: "string",
          description: "Your own id for this order; also the retry key. Omit and one is minted.",
        },
        geo: {
          type: "object",
          description:
            "WHERE this order is, as a pin. A TERM of the order, not a label: `radiusM` fences it, and a counterparty that declares no location then becomes undecidable rather than admissible. It is also what puts the order on the platform's located map layers — an order with no pin is on the book and on no map. Declare it for anything physical (a robot, a machine, a delivery); omit it for anything that has no place.",
          properties: {
            lat: { type: "number", description: "Degrees, -90…90" },
            lng: { type: "number", description: "Degrees, -180…180" },
            radiusM: {
              type: "number",
              description:
                "How far this order reaches, in metres. Omit for 'anywhere' — omitting is NOT zero.",
            },
          },
          required: ["lat", "lng"],
          additionalProperties: false,
        },
        account: { type: "string", description: "Act as this account (`acct:org:<id>`)" },
      },
      required: ["marketId", "side", "quantity"],
      additionalProperties: false,
    },
  },
  {
    name: "market_cancel_order",
    action: "configure",
    description:
      "Cancel one of YOUR resting orders on any market. Only the account that placed it may — a cancel from anyone else is refused, not ignored. Cancelling something that is not resting answers `order_not_open` and writes nothing: the tape is a history of the book, and an attempt that moved nothing is an attempt.",
    inputSchema: {
      type: "object",
      properties: {
        marketId: { type: "string" },
        orderId: { type: "string" },
        account: { type: "string", description: "Act as this account (`acct:org:<id>`)" },
      },
      required: ["marketId", "orderId"],
      additionalProperties: false,
    },
  },
  // ── Buyer-named pricing: a buyer names a price and the seller must answer ──────────────────
  //
  // The `seller-accepts` half of buyer-named discovery, and NEVER the `automatic` (pay-what-you-want)
  // half — that one is agreed the moment the buyer types a permissible number and has no negotiation
  // at all. The two are different bargains and the platform keeps them apart BY TYPES: a proposal
  // never carries a field a settlement could charge. An agent asking to open a negotiation on a
  // pay-what-you-want offer is told so by name rather than being quietly charged.
  {
    name: "market_propose_price",
    action: "configure",
    description:
      "NAME A PRICE on an offer whose seller chose to approve each one. Nothing is owed and nothing is charged: the amount goes on the record and the SELLER must accept, counter or reject it. `amount` is an EXACT DECIMAL STRING (\"250\"), in credits, and must be a whole number of them — the ledger moves whole credits and rounding an agreed price is the one thing this rail refuses. A refusal is data and names its STAGE: `authority` (you may not act as that account), `admission` (the offer is not on sale, its bargain is not buyer-named, or it has no published offer document to negotiate against), `budget` (your account's credits do not cover what you just offered to pay — a proposal you cannot honour wastes the seller's answer), `confirmation` (this account has a configured threshold and a human has to say yes; an agent cannot confirm its own proposal), `negotiation` (the offer's own terms refused it — below the seller's declared minimum, or you already have an open thread on this listing).",
    inputSchema: {
      type: "object",
      properties: {
        listingId: { type: "string" },
        amount: {
          type: "string",
          description:
            "Exact decimal string, in credits, a whole number of them. Never a JSON number.",
        },
        expiresAt: {
          type: "number",
          description: "Epoch ms after which an unanswered thread lapses. Omit for no deadline.",
        },
        account: {
          type: "string",
          description:
            "Act as this account (`acct:org:<id>`) instead of your own. Requires manager on the org.",
        },
      },
      required: ["listingId", "amount"],
      additionalProperties: false,
    },
  },
  {
    name: "market_proposal_move",
    action: "configure",
    description:
      "ANSWER an open price negotiation — `counter` a different number, `accept` the one on the table, `reject` it, or `withdraw` your own. WHICH SIDE you are answering for is derived from the thread and your account and is never something you state. Two rules the door enforces rather than trusting you with: nobody may accept the amount THEY THEMSELVES named (that is not a negotiation, it is pay-what-you-want with the other party's approval forged), and `accept` takes NO amount — it is at the standing one, and passing a number is refused rather than ignored. `counter` needs `amount` as an exact decimal string in whole credits.",
    inputSchema: {
      type: "object",
      properties: {
        proposalId: { type: "string" },
        kind: { type: "string", enum: ["counter", "accept", "reject", "withdraw"] },
        amount: {
          type: "string",
          description:
            "Exact decimal string, in credits. Required for `counter`; refused on the other three.",
        },
        offerSignature: {
          type: "string",
          description:
            "Seller embodiment signature over the exact negotiated offer terms for this move, when the seller holds custody.",
        },
        account: { type: "string", description: "Act as this account (`acct:org:<id>`)" },
      },
      required: ["proposalId", "kind"],
      additionalProperties: false,
    },
  },
  {
    name: "market_proposal",
    action: "view",
    description:
      "Read ONE price negotiation: every move in order, the amount currently on the table and who put it there, whose turn it is, and — once somebody has accepted — the exact agreed amount. Readable only by the two parties. The agreed amount is what `market_buy_proposed` settles at; a thread that is merely open has none, and that absence is the point.",
    inputSchema: {
      type: "object",
      properties: {
        proposalId: { type: "string" },
        account: { type: "string", description: "Act as this account (`acct:org:<id>`)" },
      },
      required: ["proposalId"],
      additionalProperties: false,
    },
  },
  {
    name: "market_proposals",
    action: "view",
    description:
      'List price negotiations. With `listingId`, the ones on that offer — every one if you are its seller, your own if you are a buyer. Without it, `as: "buyer"` (the default) lists what YOU have offered on and `as: "seller"` is your inbox across every listing you sell. This is where a seller finds that somebody named a price and is waiting.',
    inputSchema: {
      type: "object",
      properties: {
        listingId: { type: "string" },
        as: { type: "string", enum: ["buyer", "seller"] },
        account: { type: "string", description: "Act as this account (`acct:org:<id>`)" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "market_buy_proposed",
    action: "configure",
    description:
      "BUY at a price the seller has ACCEPTED. The exact agreed amount is what is escrowed — read off the negotiation, never re-derived and never rounded — and the purchase refuses rather than charging anything else: a thread that is not accepted, one belonging to another buyer, and one whose seller has republished edited terms since it opened are three named refusals, not three ways to be charged a plausible number. `idempotencyKey` makes a retry resolve to the purchase it already made.",
    inputSchema: {
      type: "object",
      properties: {
        listingId: { type: "string" },
        proposalId: { type: "string" },
        idempotencyKey: {
          type: "string",
          description: "Your own retry key. Omit and one is minted for this call only.",
        },
        account: { type: "string", description: "Act as this account (`acct:org:<id>`)" },
      },
      required: ["listingId", "proposalId"],
      additionalProperties: false,
    },
  },
  {
    name: "market_venue",
    action: "view",
    description:
      "Read the VENUE a market clears on: its lifecycle state (declared / active / refused), which gates it cleared or failed, how it settles (the rail, the account, the custodian — a `paper` or `simulation` venue moves no real money and says so), and which instruments it lists. A market whose venue is not active cannot be traded on, and this is where that shows.",
    inputSchema: {
      type: "object",
      properties: { venueId: { type: "string" } },
      required: ["venueId"],
      additionalProperties: false,
    },
  },
] as const;
