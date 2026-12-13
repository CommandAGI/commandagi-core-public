/**
 * Every source adapter, listed once (docs/sources.md § the catalog), as drivers.js lists every device protocol. An
 * adapter is pure: `requests(params, { secrets, since })` says what to fetch, `parse(params, responses)` turns the
 * answers into records `{ key, class, at, title, about, data }`. It reads no clock, opens no connection and keeps no
 * state; the runtime fetches, adds provenance and drops known keys. A request may ask `as: "bytes"` (its response then has
 * `bytes`), an adapter may name follow-up requests with `more(params, responses)`, and `parse` may be async
 * (docs/sources.md § what an adapter takes and gives). A stream adapter (`stream` in place of `requests` and `parse`) is
 * read by a host that holds its connection open (docs/scripts.md § stream mode); a mailbox adapter (`mailbox`) reads
 * the thread owner's own mailbox on the worker; a drive adapter (`drive`) reads files of the thread owner's own Drive
 * on the worker; a session adapter (`session`) is a program a host runs with the
 * account's logged-in session (docs/sources.md § mailbox and session adapters). `needs` and `optional` name fields of a
 * service account (`<service>.<FIELD>`, ./services.js): the runtime chooses the account. `rate` declares the limits of
 * one account of the service its reads are made with (./pacer.js). A page adapter (`reader: "page"`, with `pages` and `extract` in place of `requests` and
 * `parse`) names pages a browser renders, and reads their HTML (docs/sources.md § page adapters).
 */
import fred from './sources/fred.js';
import bls from './sources/bls.js';
import treasuryAuctions from './sources/treasury-auctions.js';
import treasuryDebt from './sources/treasury-debt.js';
import treasuryRates from './sources/treasury-rates.js';
import fedPress from './sources/fed-press.js';
import fedCalendar from './sources/fed-calendar.js';
import fomcDecisions from './sources/fomc-decisions.js';
import bea from './sources/bea.js';
import secFilings from './sources/sec-filings.js';
import secDailyIndex from './sources/sec-daily-index.js';
import secFacts from './sources/sec-facts.js';
import eia from './sources/eia.js';
import censusEits from './sources/census-eits.js';
import censusAcs from './sources/census-acs.js';
import usdaNass from './sources/usda-nass.js';
import fec from './sources/fec.js';
import congress from './sources/congress.js';
import lda from './sources/lda.js';
import comtrade from './sources/comtrade.js';
import massive from './sources/massive.js';
import alpacaData from './sources/alpaca-data.js';
import rss from './sources/rss.js';
import gdeltDoc from './sources/gdelt-doc.js';
import gdeltEvents from './sources/gdelt-events.js';

import finraShortVolume from './sources/finra-short-volume.js';
import finraOtc from './sources/finra-otc.js';
import cftcCot from './sources/cftc-cot.js';
import secFtd from './sources/sec-ftd.js';
import sec13f from './sources/sec-13f.js';
import nyfedMarkets from './sources/nyfed-markets.js';
import ofr from './sources/ofr.js';
import treasuryTic from './sources/treasury-tic.js';
import dtccSdr from './sources/dtcc-sdr.js';

import federalRegister from './sources/federal-register.js';
import regulationsGov from './sources/regulations-gov.js';
import courtlistener from './sources/courtlistener.js';
import findCaseLaw from './sources/find-case-law.js';
import cjeu from './sources/cjeu.js';
import hudoc from './sources/hudoc.js';
import ofacSdn from './sources/ofac-sdn.js';
import unSanctions from './sources/un-sanctions.js';
import euSanctions from './sources/eu-sanctions.js';
import usitcHts from './sources/usitc-hts.js';
import arxiv from './sources/arxiv.js';
import githubReleases from './sources/github-releases.js';
import githubPresence from './sources/github-presence.js';
import agentverse from './sources/agentverse.js';
import siteViews from './sources/site-views.js';
import huggingface from './sources/huggingface.js';
import alpacaStream from './sources/alpaca-stream.js';
import aliexpressStore from './sources/aliexpress-store.js';
import alibabaSupplier from './sources/alibaba-supplier.js';
import facebookMarketplace from './sources/facebook-marketplace.js';
import xProfile from './sources/x-profile.js';
import xApi from './sources/x-api.js';
import xBookmarks from './sources/x-bookmarks.js';
import xBookmarksApi from './sources/x-bookmarks-api.js';

import emailNotifications from './sources/email-notifications.js';
import telegramUser from './sources/telegram-user.js';
import signalLinked from './sources/signal-linked.js';
import whatsapp from './sources/whatsapp.js';
import wechat from './sources/wechat.js';
import ebayMessages from './sources/ebay-messages.js';
import reverbConversations from './sources/reverb-conversations.js';
import xDm from './sources/x-dm.js';
import gmail from './sources/gmail.js';
import outlook from './sources/outlook.js';
import flipp from './sources/flipp.js';
import retailPage from './sources/retail-page.js';
import wholeFoods from './sources/whole-foods.js';
import costco from './sources/costco.js';
import traderJoes from './sources/trader-joes.js';

import metaAdLibrary from './sources/meta-ad-library.js';
import googleAdsTransparency from './sources/google-ads-transparency.js';
import tiktokCommercialLibrary from './sources/tiktok-commercial-library.js';
import tranco from './sources/tranco.js';
import siteFront from './sources/site-front.js';
import searchSerp from './sources/search-serp.js';
import braveSearch from './sources/brave-search.js';
import appStoreCharts from './sources/app-store-charts.js';
import googleTrends from './sources/google-trends.js';
import wikipediaTop from './sources/wikipedia-top.js';
import streetView from './sources/street-view.js';

import azureRetailPrices from './sources/azure-retail-prices.js';
import vastAi from './sources/vast-ai.js';
import cloudStatus from './sources/cloud-status.js';
import opensky from './sources/opensky.js';
import imfPortwatch from './sources/imf-portwatch.js';
import caisoOasis from './sources/caiso-oasis.js';
import twseRevenue from './sources/twse-revenue.js';
import coingecko from './sources/coingecko.js';
import ethereumRpc from './sources/ethereum-rpc.js';
import solanaRpc from './sources/solana-rpc.js';
import defillama from './sources/defillama.js';
import tetherTransparency from './sources/tether-transparency.js';
import circleSupply from './sources/circle-supply.js';
import ecbData from './sources/ecb-data.js';
import boeIadb from './sources/boe-iadb.js';
import boj from './sources/boj.js';
import nbs from './sources/nbs.js';
import pboc from './sources/pboc.js';
import imfSdmx from './sources/imf-sdmx.js';
import owid from './sources/owid.js';
import npmDownloads from './sources/npm-downloads.js';
import polymarket from './sources/polymarket.js';
import kalshi from './sources/kalshi.js';
import objectives from './sources/objectives.js';
import unhcr from './sources/unhcr.js';
import btsT100 from './sources/bts-t100.js';
import pypiDownloads from './sources/pypi-downloads.js';
import worldbank from './sources/worldbank.js';
import oecdSdmx from './sources/oecd-sdmx.js';
import eurostat from './sources/eurostat.js';
import bisStats from './sources/bis-stats.js';

import wikidataOffice from './sources/wikidata-office.js';
import wikidataCulture from './sources/wikidata-culture.js';
import blueskyTrends from './sources/bluesky-trends.js';
import legistar from './sources/legistar.js';
import congressLegislators from './sources/congress-legislators.js';
import openfda from './sources/openfda.js';
import clinicaltrials from './sources/clinicaltrials.js';
import cdcSocrata from './sources/cdc-socrata.js';
import usptoOdp from './sources/uspto-odp.js';
import ietfDatatracker from './sources/ietf-datatracker.js';
import w3c from './sources/w3c.js';

import ucdp from './sources/ucdp.js';
import acled from './sources/acled.js';
import usaspending from './sources/usaspending.js';
import samGov from './sources/sam-gov.js';
import defenseContracts from './sources/defense-contracts.js';
import tradeCsl from './sources/trade-csl.js';
import unPress from './sources/un-press.js';
import treasuryMts from './sources/treasury-mts.js';
import treasuryDts from './sources/treasury-dts.js';
import ukParliament from './sources/uk-parliament.js';
import tradingHalts from './sources/trading-halts.js';
import etfHoldings from './sources/etf-holdings.js';
import canadaParliament from './sources/canada-parliament.js';
import europarl from './sources/europarl.js';
import eurLex from './sources/eur-lex.js';
import kokkai from './sources/kokkai.js';
import openstates from './sources/openstates.js';
import nvdCve from './sources/nvd-cve.js';
import cisaKev from './sources/cisa-kev.js';
import githubAdvisories from './sources/github-advisories.js';
import osv from './sources/osv.js';
import npmRegistry from './sources/npm-registry.js';
import pypi from './sources/pypi.js';
import cratesIo from './sources/crates-io.js';
import dockerHub from './sources/docker-hub.js';
import openalex from './sources/openalex.js';
import crossref from './sources/crossref.js';
import lmarena from './sources/lmarena.js';
import openreview from './sources/openreview.js';
import modelCatalog from './sources/model-catalog.js';

import sbirGovTopics from './sources/sbir-gov-topics.js';
import dsipTopics from './sources/dsip-topics.js';
import grantsGov from './sources/grants-gov.js';
import edgarSearch from './sources/edgar-search.js';
import nihReporter from './sources/nih-reporter.js';
import nsfAwards from './sources/nsf-awards.js';
import nsfSolicitations from './sources/nsf-solicitations.js';
import euFunding from './sources/eu-funding.js';
import innovateUk from './sources/innovate-uk.js';
import sbaLoans from './sources/sba-loans.js';
import usagovChallenges from './sources/usagov-challenges.js';
import programPage from './sources/program-page.js';
import perceive from './sources/perceive.js';

const ADAPTERS = [fred, bls, treasuryAuctions, treasuryDebt, treasuryRates, fedPress, fedCalendar, fomcDecisions, bea, secFilings, secDailyIndex, secFacts, eia, censusEits, censusAcs, usdaNass, fec, congress, lda, comtrade, massive, alpacaData, alpacaStream, rss, gdeltDoc, gdeltEvents,
    finraShortVolume, finraOtc, cftcCot, secFtd, sec13f, nyfedMarkets, ofr, treasuryTic, dtccSdr,
    federalRegister, regulationsGov, courtlistener, findCaseLaw, cjeu, hudoc, ofacSdn, unSanctions, euSanctions, usitcHts, arxiv, githubReleases, githubPresence, agentverse, siteViews, huggingface,
    aliexpressStore, alibabaSupplier, facebookMarketplace, xProfile, xApi, xBookmarks, xBookmarksApi,
    emailNotifications, telegramUser, signalLinked, whatsapp, wechat, ebayMessages, reverbConversations, xDm, gmail, outlook,
    flipp, retailPage, wholeFoods, costco, traderJoes,
    metaAdLibrary, googleAdsTransparency, tiktokCommercialLibrary, tranco, siteFront, searchSerp, braveSearch, appStoreCharts, googleTrends, wikipediaTop, streetView,
    azureRetailPrices, vastAi, cloudStatus, opensky, imfPortwatch, caisoOasis, twseRevenue,
    coingecko, ethereumRpc, solanaRpc, defillama, tetherTransparency, circleSupply,
    ecbData, boeIadb, boj, nbs, pboc, imfSdmx, worldbank, oecdSdmx, eurostat, bisStats,
    wikidataOffice, wikidataCulture, blueskyTrends, legistar, congressLegislators, openfda, clinicaltrials, cdcSocrata, usptoOdp, ietfDatatracker, w3c,
    ucdp, acled, usaspending, samGov, defenseContracts, tradeCsl, unPress,
    treasuryMts, treasuryDts, ukParliament, tradingHalts, etfHoldings, canadaParliament, europarl, eurLex, kokkai, openstates,
    nvdCve, cisaKev, githubAdvisories, osv, npmRegistry, pypi, cratesIo, dockerHub, openalex, crossref, lmarena, openreview, modelCatalog,
    sbirGovTopics, dsipTopics, grantsGov, edgarSearch, nihReporter, nsfAwards, nsfSolicitations, euFunding, innovateUk, sbaLoans, usagovChallenges, programPage, perceive, owid, npmDownloads, pypiDownloads, unhcr, btsT100, polymarket, kalshi, objectives];


export const SOURCES = Object.freeze(Object.fromEntries(ADAPTERS.map(a => [a.id, Object.freeze(a)])));

export function sourceById(id) {
    return Object.hasOwn(SOURCES, id) ? SOURCES[id] : null;
}

const TYPES = {
    string: v => typeof v === 'string' && v.trim() !== '',
    'string[]': v => Array.isArray(v) && v.every(s => typeof s === 'string' && s.trim() !== ''),
    number: v => typeof v === 'number' && Number.isFinite(v),
    boolean: v => typeof v === 'boolean',
    object: v => v !== null && typeof v === 'object' && !Array.isArray(v),
};

/**
 * The problems of `params` against an adapter's schema (docs/sources.md § params); an empty list means they fit. A
 * schema entry is a type ("string", "string[]", "number", "boolean", "object"; a trailing "?" makes it optional) or a list of the
 * strings allowed (`null` among them makes it optional).
 */
export function checkParams(adapter, params) {
    if (!adapter) return ['no such source adapter'];
    if (params == null || typeof params !== 'object' || Array.isArray(params)) return ['params is an object'];
    const errors = [];
    for (const [name, type] of Object.entries(adapter.params)) {
        const value = params[name];
        if (Array.isArray(type)) {
            // A list of the values allowed; `null` among them makes the param optional (absent is null).
            if (!type.includes(value ?? null)) errors.push(`${name} is one of ${type.filter(t => t !== null).map(t => JSON.stringify(t)).join(', ')}${type.includes(null) ? ', or absent' : ''}`);
            continue;
        }
        const optional = type.endsWith('?'), base = optional ? type.slice(0, -1) : type;
        if (value === undefined || value === null) { if (!optional) errors.push(`${name} is required`); continue; }
        if (!TYPES[base](value)) errors.push(`${name} is a ${base}`);
    }
    for (const name of Object.keys(params)) if (!Object.hasOwn(adapter.params, name)) errors.push(`${name} is not a param of ${adapter.id}`);
    return errors;
}
