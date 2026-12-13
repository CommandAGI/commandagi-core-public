/**
 * THE SELL APP'S OWN AGENT INTERFACE — the seller's side of the economy, for a machine.
 *
 * Same shape as `AppToolDef` in @commandagi/core, zero imports, `as const`. The declaration is the
 * applet's; the I/O half lives in `deployments/platform/cloudflare/api-worker/src/routes/mcp.ts`.
 *
 * An agent could already IMPORT a catalog and ask a storefront to post an ask (`supplier_sources`,
 * `supplier_sync`, `supplier_offer` — platform tools, because the ingest half is not this applet's).
 * What it could not do was look at the result: what it has published, whether the money can actually
 * reach anyone, and what a filled sale is now waiting on. A seller that cannot read its own payout
 * readiness cannot fix the one thing blocking it, and finds out by not being paid.
 *
 * ## WHICH SELLER ACTS AN AGENT MAY PERFORM, and the line between them
 *
 * The four gates Track C established stay distinguishable and never collapse into "tool success":
 * *a model requested it / policy refused it / a human confirmed it / it actually happened.* Every
 * verb below carries the first and can meet the second; none of them can forge the third.
 *
 * WRITES THAT ARE HERE. Listing status and the publication lifecycle. What they have in common is
 * that each is REVERSIBLE, moves no money, and is exactly the kind of thing having an agent is for:
 * a seller's robot goes offline and its listing should pause; a shopfront's preview stops resolving
 * and the publication should come down. Each is gated on AUTHORITY by the api (`callerIsSeller` over
 * the listing's `seller_account`, `ownPublication` over the publication's `publisher`) and on
 * ADMISSION (`activatePublication` checks the claim against the world and answers 422 with EVERY
 * problem). Neither gate is re-derived here, and nothing in this file is a permission.
 *
 * WRITES THAT ARE NOT HERE. `payouts_transfer` and `payouts_cash_out` — moving a balance to a bank goes
 * through `POST /payouts/transfer` and `POST /payouts/cash-out`, which a person's key and an agent's key
 * call alike, within the key's scopes (owner decision 2026-10-31); a program's token is refused
 * (`requirePrincipal`). This surface does not wrap them: it sells, it does not move money.
 *
 * AND THERE IS NO GLOBAL SPENDING PERMISSION ANYWHERE IN THIS SURFACE. Nothing here spends: a
 * listing is an offer, a publication is reach. The seller acts that COMMIT money — accepting a
 * buyer's named price, buying at an accepted one — live in `packages/applets/marketplace/src/tools.ts`
 * behind `runProposalCommand`'s budget and confirmation gates, where an agent cannot confirm its own
 * move because `proposalPrincipalOf` reads that fact off the credential.
 */
export const TOOLS = [
  {
    name: "sell_publications",
    action: "view",
    description:
      "What the acting account has PUBLISHED — every publication it owns, with its surface, its state (draft / active / withdrawn) and what it points at. A publication is how a listing becomes discoverable; an active one with no market behind it, or a market with no active publication, is the mismatch this is for finding.",
    inputSchema: {
      type: "object",
      properties: {
        account: {
          type: "string",
          description: "Act as this account (`acct:org:<id>`) instead of your own. Requires manager on the org.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "sell_publication",
    action: "view",
    description:
      "One publication by id, with what it resolves to right now — the listing or market it names, and whether that referent is still there. A publication whose referent is gone is the state a buyer meets as a dead link.",
    inputSchema: {
      type: "object",
      properties: { publicationId: { type: "string" } },
      required: ["publicationId"],
      additionalProperties: false,
    },
  },
  {
    name: "sell_payout_readiness",
    action: "view",
    description:
      "IS A TRANSFER DUE, AND IF NOT, EXACTLY WHY — the payable amount and EVERY block at once, never the first. `below_threshold` AND `identity_verification_required` are two different actions, and reporting one at a time turns a five-minute fix into two round trips. `not_onboarded` means the account was never bound to a payout rail: there is nowhere to send the money. This reads only — it never queues a batch, because a status line that moved money by being looked at would be a trap.",
    inputSchema: {
      type: "object",
      properties: {
        account: { type: "string", description: "Act as this account (`acct:org:<id>`)" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "sell_listing_status",
    action: "configure",
    description:
      "ACTIVATE, PAUSE OR DELIST one of your own listings. Only the account that SELLS it may — the check is on `seller_account`, so an org's listing answers to the org and not to whichever member happened to create it. This is the reversible half of selling and moves no money: pausing stops new buyers reaching the offer and touches nothing that has already been bought, and re-activating restores exactly what was there. It does NOT change price, terms or capacity — a bargain a buyer may already be reading is not something to edit through a status verb.",
    inputSchema: {
      type: "object",
      properties: {
        listingId: { type: "string" },
        status: {
          type: "string",
          enum: ["draft", "active", "paused", "delisted"],
          description:
            "The state to move the listing to. `paused` stops new buyers reaching it; `delisted` takes it off sale entirely. Both are reversible by setting `active` again.",
        },
      },
      required: ["listingId", "status"],
      additionalProperties: false,
    },
  },
  {
    name: "sell_publish",
    action: "configure",
    description:
      "CREATE A PUBLICATION — a shopfront row naming what you are offering — as a DRAFT. A draft reaches nobody: it is on no surface, and `sell_publication` 404s it for everyone but its publisher, so this verb makes something visible to you and to nothing else. Making it public is a separate act (`sell_publication_activate`), and the split is the point: the claim a publication makes about the world is checked when it is activated, not when it is written down. The publisher is taken from the VERIFIED acting account and can never be stated in the request.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string" },
        description: { type: "string" },
        subject: {
          type: "object",
          description:
            "What is being published — the subject reference the publication names (`{kind, id}`).",
          additionalProperties: true,
        },
        access: {
          type: "object",
          description: "How it may be reached. See the publication manifest's `access`.",
          additionalProperties: true,
        },
        tags: { type: "array", items: { type: "string" } },
        offerRefs: {
          type: "array",
          description: "`{contractId, contractHash}` pairs — the signed offers this publication sells.",
          items: { type: "object", additionalProperties: true },
        },
        marketRefs: {
          type: "array",
          description: "The markets this publication puts on the public surface.",
          items: { type: "object", additionalProperties: true },
        },
        account: {
          type: "string",
          description: "Act as this account (`acct:org:<id>`) instead of your own. Requires manager on the org.",
        },
      },
      required: ["title", "subject", "access"],
      additionalProperties: false,
    },
  },
  {
    name: "sell_publication_activate",
    action: "configure",
    description:
      "PUT A PUBLICATION ON THE COMMON SURFACE — where its claim stops being an assertion and gets checked against the world. A refusal answers 422 with EVERY problem at once rather than the first, because a publisher fixing their shopfront should learn everything that is wrong in one pass: a preview that is not public, an offer reference whose contract hash no longer matches, a market that does not exist. 422 and not 400 — the request was well formed and the CLAIM was false.",
    inputSchema: {
      type: "object",
      properties: {
        publicationId: { type: "string" },
        account: { type: "string", description: "Act as this account (`acct:org:<id>`)" },
      },
      required: ["publicationId"],
      additionalProperties: false,
    },
  },
  {
    name: "sell_publication_withdraw",
    action: "configure",
    description:
      "TAKE A PUBLICATION OFF THE COMMON SURFACE. It removes reach and touches NOTHING else: no offer is rewritten, no grant revoked, no market cancelled, and every reference survives — so re-activating restores exactly what was there. That is why an agent may do it: the worst outcome of a wrong call is that something is unlisted until somebody lists it again.",
    inputSchema: {
      type: "object",
      properties: {
        publicationId: { type: "string" },
        account: { type: "string", description: "Act as this account (`acct:org:<id>`)" },
      },
      required: ["publicationId"],
      additionalProperties: false,
    },
  },
] as const;
