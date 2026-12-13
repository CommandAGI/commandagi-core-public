/**
 * The terms catalog (docs/records.md § 5): each data owner's terms listed once, from one file per owner in ./terms/.
 * An adapter names its terms id (`terms: "fred"`), or a function of its params that gives the ids (rss: one per
 * outlet). A script whose terms include `redistribute: "no"` is private (docs/scripts.md § terms). A term with
 * `reads: "held"` is a written promise to its holder ("Until you answer, we do not read …"): no read of it runs on
 * any path until they answer (`heldTerms`, source-read.js and the script apply both refuse it). Pure data.
 */
import { mergeOnce } from './schemas.js';
import alpaca from './terms/alpaca.js';
import arxiv from './terms/arxiv.js';
import attention from './terms/attention.js';
import bea from './terms/bea.js';
import bls from './terms/bls.js';
import census from './terms/census.js';
import cftc from './terms/cftc.js';
import comtrade from './terms/comtrade.js';
import compute from './terms/compute.js';
import conversations from './terms/conversations.js';
import congress from './terms/congress.js';
import courtlistener from './terms/courtlistener.js';
import courts from './terms/courts.js';
import crypto from './terms/crypto.js';
import dtcc from './terms/dtcc.js';
import eia from './terms/eia.js';
import euSanctions from './terms/eu-sanctions.js';
import fec from './terms/fec.js';
import fed from './terms/fed.js';
import flows from './terms/flows.js';
import federalRegister from './terms/federal-register.js';
import finra from './terms/finra.js';
import fred from './terms/fred.js';
import github from './terms/github.js';
import huggingface from './terms/huggingface.js';
import lda from './terms/lda.js';
import macro from './terms/macro.js';
import marketplaces from './terms/marketplaces.js';
import massive from './terms/massive.js';
import news from './terms/news.js';
import nyfed from './terms/nyfed.js';
import ofac from './terms/ofac.js';
import usitc from './terms/usitc.js';
import ofr from './terms/ofr.js';
import regulationsGov from './terms/regulations-gov.js';
import retail from './terms/retail.js';
import sec from './terms/sec.js';
import semiconductors from './terms/semiconductors.js';
import treasury from './terms/treasury.js';
import treasuryTic from './terms/treasury-tic.js';
import unSanctions from './terms/un-sanctions.js';
import usdaNass from './terms/usda-nass.js';
import wikidata from './terms/wikidata.js';
import congressLegislators from './terms/congress-legislators.js';
import openfda from './terms/openfda.js';
import clinicaltrials from './terms/clinicaltrials.js';
import cdc from './terms/cdc.js';
import uspto from './terms/uspto.js';
import ietf from './terms/ietf.js';
import w3c from './terms/w3c.js';
import conflict from './terms/conflict.js';
import procurement from './terms/procurement.js';
import geopolitics from './terms/geopolitics.js';
import legislatures from './terms/legislatures.js';
import marketStructure from './terms/market-structure.js';
import security from './terms/security.js';
import packages from './terms/packages.js';
import scholarly from './terms/scholarly.js';
import models from './terms/models.js';
import statistics from './terms/statistics.js';
import capital from './terms/capital.js';
import predictionMarkets from './terms/prediction-markets.js';
import pages from './terms/pages.js';

export const TERMS = Object.freeze(mergeOnce('terms', {
    alpaca, arxiv, attention, bea, bls, census, cftc, comtrade, compute, congress, conversations, courtlistener, courts, crypto, dtcc, eia, 'eu-sanctions': euSanctions, fec, fed, flows,
    'federal-register': federalRegister, finra, fred, github, huggingface, lda, macro, marketplaces, massive, news, nyfed, ofac, ofr,
    'regulations-gov': regulationsGov, retail, sec, semiconductors, treasury, 'treasury-tic': treasuryTic, usitc, 'un-sanctions': unSanctions, 'usda-nass': usdaNass,
    wikidata, 'congress-legislators': congressLegislators, openfda, clinicaltrials, cdc, uspto, ietf, w3c,
    conflict, procurement, geopolitics, legislatures, 'market-structure': marketStructure,
    security, packages, scholarly, models, statistics, capital, 'prediction-markets': predictionMarkets, pages,
}));

/**
 * The terms of a source's records with these params: `[{ id, redistribute }]`, empty for an adapter that names none (it
 * reads public data). A term id the catalog does not list counts as `redistribute: "no"`: what was not read is not
 * passed on.
 */
export function termsOf(adapter, params = {}) {
    const t = adapter?.terms;
    const ids = typeof t === 'function' ? t(params ?? {}) : t;
    return (Array.isArray(ids) ? ids : ids ? [ids] : []).map(id => ({ id, redistribute: TERMS[id]?.redistribute ?? 'no' }));
}

/**
 * The terms of one read, once its records are known: `termsOf`, and the ids the adapter adds from what it read
 * (`readTerms(records)`: a chart whose licence is not open is `owid-restricted`).
 */
export function termsOfRead(adapter, params = {}, records = []) {
    const extra = adapter?.readTerms ? adapter.readTerms(records) : [];
    const seen = new Set(termsOf(adapter, params).map(t => t.id));
    return [...termsOf(adapter, params), ...extra.filter(id => !seen.has(id)).map(id => ({ id, redistribute: TERMS[id]?.redistribute ?? 'no' }))];
}

/**
 * The terms ids of this read whose holder is asked first: a term with `reads: "held"` is a written promise ("Until you
 * answer, we do not read …", the consent letter of `consent-requests/<holder>.md`). No read of it runs, on any path,
 * until the holder answers and the entry changes — the read's plan and the script's apply both refuse it. A term with
 * `reads: "person"` is a site no program can read (a bot challenge, a page drawn only by JavaScript): a person opens it,
 * and it is refused the same way.
 */
export const HELD_READS = Object.freeze(['held', 'person']);
export function heldTerms(adapter, params = {}) {
    const t = adapter?.terms;
    const ids = typeof t === 'function' ? t(params ?? {}) : t;
    return (Array.isArray(ids) ? ids : ids ? [ids] : []).filter(id => HELD_READS.includes(TERMS[id]?.reads));
}
