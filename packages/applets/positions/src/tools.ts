/**
 * THE POSITIONS APP'S OWN AGENT INTERFACE — a holding, what a holder can do with it, and (since
 * 2026-09-01) the act that OPENS one over a bargain the caller published.
 *
 * Same shape as `AppToolDef` in @commandagi/core, zero imports, `as const` — see the app declaration
 * beside it. The declaration is the applet's; the I/O half is the api Worker's
 * (`deployments/platform/cloudflare/api-worker/src/routes/mcp.ts`), because it needs the Worker's env and per-request bearer.
 *
 * A POSITION IS ONE PARTY SLOT OF A BARGAIN — a right or a duty under a contract, held by an account,
 * with its own event stream and its own transferability policy. Before these tools an agent could
 * sign a contract (`sign_contract`) and could then neither see what it had come to hold, nor sell it,
 * nor pledge it, nor exercise it. The holding half of the economy was invisible to the only
 * participant that never sleeps.
 *
 * ## Refusals are TYPED, and every act reports which one refused
 *
 * `position_moves` answers all six at once — allowed or refused, each with its reason — because
 * "Novate" missing from a list and "Novate — Acme has not consented" are the same pixel count and
 * only one of them says what to do next. Ask it before acting; the acts themselves refuse in the same
 * vocabulary, so a plan built on it does not need a second grammar.
 *
 * Prices are EXACT DECIMAL STRINGS (`"1999"`, `"12.50"`), never JSON numbers, for the reason the
 * marketplace tools give: a holding is one indivisible lot and a price that arrived approximate is a
 * price nobody quoted.
 */
export const TOOLS = [
  {
    name: "position_list",
    action: "view",
    description:
      "Every holding the acting account currently holds — rights and duties both — with the recognizer `profiles` derived on read (option, receivable, lease, …). A profile is a recognizer, not a stored tag: it is what this holding LOOKS like under the classifier, recomputed each time.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "position_get",
    action: "view",
    description:
      "One holding by id: the position itself, its derived profiles, and the OTHER LEGS of the same contract. The siblings matter — a right to performance whose matching duty was novated to a third party is a materially different holding from one whose duty still sits with the counterparty who signed.",
    inputSchema: {
      type: "object",
      properties: { positionId: { type: "string" } },
      required: ["positionId"],
      additionalProperties: false,
    },
  },
  {
    name: "position_moves",
    action: "view",
    description:
      "MAY I DO THIS, AND IF NOT WHY — all six acts (assign, delegate, assume, novate, pledge, exercise) at once, each allowed or refused with its typed reason and its requirements. Ask this before attempting an act: it is the one place the answer is complete, and a refusal here is the same refusal the act itself would give.",
    inputSchema: {
      type: "object",
      properties: { positionId: { type: "string" } },
      required: ["positionId"],
      additionalProperties: false,
    },
  },
  {
    name: "position_events",
    action: "view",
    description:
      "The holding's append-only event stream — every transfer, AND everything the reducer REFUSED. The rejected events are returned rather than hidden: a stream containing an invalid novation folds to a state where the release did not happen, and a reader who saw only the folded holder would have a correct answer with an unexplained history.",
    inputSchema: {
      type: "object",
      properties: { positionId: { type: "string" } },
      required: ["positionId"],
      additionalProperties: false,
    },
  },
  {
    name: "position_instrument",
    action: "view",
    description:
      "The instrument this holding trades as, and its key — so you can find the market for it without deriving the key yourself. A position is an ORDINARY instrument: selling one goes through the same manifest, order, tape and settlement machinery as everything else.",
    inputSchema: {
      type: "object",
      properties: { positionId: { type: "string" } },
      required: ["positionId"],
      additionalProperties: false,
    },
  },
  {
    name: "position_offer",
    action: "configure",
    description:
      "PUT A HOLDING ON A BOOK: post an ask on the holding's own market at `price`, good until `expiresAt`. Only the holder may. A holding is ONE INDIVISIBLE LOT, so a partial quantity is refused by name rather than rounded. A refusal carries the venue's gate failures when it is the venue that refused — a holding whose economic character the platform cannot honestly declare a venue for is told so, not silently dropped.",
    inputSchema: {
      type: "object",
      properties: {
        positionId: { type: "string" },
        price: { type: "string", description: "Exact decimal string, in credits" },
        expiresAt: { type: "number", description: "Epoch ms — an offer always ends" },
      },
      required: ["positionId", "price", "expiresAt"],
      additionalProperties: false,
    },
  },
  {
    name: "position_offer_get",
    action: "view",
    description:
      "The current offer on a holding, if there is one: the market it rests on, the ask price and when it expires.",
    inputSchema: {
      type: "object",
      properties: { positionId: { type: "string" } },
      required: ["positionId"],
      additionalProperties: false,
    },
  },
  {
    name: "position_buy",
    action: "configure",
    description:
      "BUY A HOLDING that is on offer: a fill-or-kill bid at `limitPrice` on its own book, SETTLED IN THE SAME REQUEST when it fills — the holding changes hands and the payment legs are minted together. Fill-or-kill because a holding is one indivisible lot: a resting partial bid over something with no halves is a claim on nothing. If it does not fill, nothing happens and you are told why.",
    inputSchema: {
      type: "object",
      properties: {
        positionId: { type: "string" },
        limitPrice: {
          type: "string",
          description: "The most you will pay, exact decimal string. The print is at the ASK.",
        },
      },
      required: ["positionId", "limitPrice"],
      additionalProperties: false,
    },
  },
  {
    name: "position_transfer",
    action: "configure",
    description:
      "Move a right or a duty: `assign` (hand a right on), `delegate` (have someone else perform a duty, staying liable), `assume` (someone takes the duty and your liability with it), `novate` (replace the party entirely). Refused with a typed reason when the position's policy, the venue, or a missing counterparty consent says no — and nothing is written on a refusal. At or above the account's confirmation threshold, valued at the holding's stated value (a holding that states none, or 0, always asks), it answers `confirmation_required` until a person or an agent confirms; a program's token cannot confirm.",
    inputSchema: {
      type: "object",
      properties: {
        positionId: { type: "string" },
        kind: { type: "string", enum: ["assign", "delegate", "assume", "novate"] },
        to: {
          type: "string",
          description: "The account principal receiving it (`acct:user:` / `acct:org:`)",
        },
        confirm: {
          type: "boolean",
          description: "A person's or an agent's yes to a `confirmation_required` refusal. Ignored from a program's token.",
        },
        confirmedNotionalCredits: {
          type: "integer",
          minimum: 0,
          description: "The whole-credit amount the person was shown.",
        },
      },
      required: ["positionId", "kind", "to"],
      additionalProperties: false,
    },
  },
  {
    name: "position_pledge",
    action: "configure",
    description:
      "Pledge a holding as collateral to `pledgee` for what `secures` names. The holding stays yours and becomes encumbered — a pledged position cannot be assigned out from under the pledgee. A pledge is a disposal on a condition: at or above the account's confirmation threshold, valued at `amount` or else the holding's stated value (none, or 0, always asks), it answers `confirmation_required` until a person or an agent confirms; a program's token cannot confirm.",
    inputSchema: {
      type: "object",
      properties: {
        positionId: { type: "string" },
        pledgee: {
          type: "string",
          description: "The account principal taking the security interest",
        },
        secures: {
          type: "object",
          description: "What the pledge secures — the obligation, as an object",
        },
        amount: { type: "string", description: "Exact decimal string, if the pledge is for a sum" },
        confirm: {
          type: "boolean",
          description: "A person's or an agent's yes to a `confirmation_required` refusal. Ignored from a program's token.",
        },
        confirmedNotionalCredits: {
          type: "integer",
          minimum: 0,
          description: "The whole-credit amount the confirmation was shown.",
        },
      },
      required: ["positionId", "pledgee", "secures"],
      additionalProperties: false,
    },
  },
  {
    name: "position_write_option",
    action: "configure",
    description:
      "Write an OPTION over a bargain YOU published: the separately tradable right to accept your own listing's signed offer, inside a window you declare. Opens one holding — you hold it until you sell it with `position_offer`, because the premium is the price the tape discovers and never a term of the option. The composition is derived from the published offer and you cannot restate its terms; refused by name if the listing is not active, carries no signed offer, or the window outlives what the offer itself says.",
    inputSchema: {
      type: "object",
      properties: {
        listingId: {
          type: "string",
          description: "A listing you own, active, with a signed offer",
        },
        holder: {
          type: "string",
          description:
            "Account principal the option is written to. Omit to hold it yourself, which is the ordinary case.",
        },
        windows: {
          type: "array",
          description:
            "When the right may be taken. One window is a European option, a long span an American one, several a Bermudan — the same list, not three mechanisms.",
          items: {
            type: "object",
            properties: {
              startsAt: { type: "number", description: "Epoch ms, inclusive" },
              endsAt: { type: "number", description: "Epoch ms, inclusive" },
            },
            required: ["startsAt", "endsAt"],
            additionalProperties: false,
          },
        },
        strike: {
          type: "string",
          description:
            "Exact decimal string. Only where the bargain prices exercise separately from the offer — the offer's own price is already in its signed terms.",
        },
      },
      required: ["listingId", "windows"],
      additionalProperties: false,
    },
  },
  {
    name: "position_exercise",
    action: "configure",
    description:
      "Exercise a holding that carries a right to exercise (an option, a call on capacity). Refused with a typed reason outside its window, or when this holding is not the kind that exercises — `position_moves` says which before you try.",
    inputSchema: {
      type: "object",
      properties: { positionId: { type: "string" } },
      required: ["positionId"],
      additionalProperties: false,
    },
  },
] as const;
