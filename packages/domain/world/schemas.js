/**
 * The schema catalog (docs/records.md § 2): every record class listed once, from one file per family in ./schemas/, as
 * drivers.js lists drivers. A class is `family.thing`; a family glob (`sec.filing.*`) is one schema for every class it
 * matches, the rest of the name taken from the data. Pure data.
 */
import attention from './schemas/attention.js';
import compute from './schemas/compute.js';
import conversation from './schemas/conversation.js';
import courts from './schemas/courts.js';
import crypto from './schemas/crypto.js';
import derived from './schemas/derived.js';
import econ from './schemas/econ.js';
import fed from './schemas/fed.js';
import flows from './schemas/flows.js';
import gov from './schemas/gov.js';
import market from './schemas/market.js';
import macro from './schemas/macro.js';
import marketplace from './schemas/marketplace.js';
import news from './schemas/news.js';
import nyfed from './schemas/nyfed.js';
import ofr from './schemas/ofr.js';
import sanctions from './schemas/sanctions.js';
import science from './schemas/science.js';
import retail from './schemas/retail.js';
import sec from './schemas/sec.js';
import sec13f from './schemas/sec-13f.js';
import semiconductors from './schemas/semiconductors.js';
import sense from './schemas/sense.js';
import software from './schemas/software.js';
import tic from './schemas/tic.js';
import treasury from './schemas/treasury.js';
import money from './schemas/money.js';
import people from './schemas/people.js';
import health from './schemas/health.js';
import patents from './schemas/patents.js';
import standards from './schemas/standards.js';
import conflict from './schemas/conflict.js';
import procurement from './schemas/procurement.js';
import exportControls from './schemas/export-controls.js';
import un from './schemas/un.js';
import fiscal from './schemas/fiscal.js';
import legislatures from './schemas/legislatures.js';
import marketStructure from './schemas/market-structure.js';
import security from './schemas/security.js';
import metrics from './schemas/metrics.js';
import models from './schemas/models.js';
import capital from './schemas/capital.js';
import statistics from './schemas/statistics.js';
import expectations from './schemas/expectations.js';
import tariffs from './schemas/tariffs.js';
import life from './schemas/life.js';
import culture from './schemas/culture.js';
import localGovernment from './schemas/local-government.js';
import pages from './schemas/pages.js';
import text from './schemas/text.js';
import objectives from './schemas/objectives.js';

const FILES = { attention, compute, conversation, courts, crypto, derived, econ, fed, flows, gov, macro, market, marketplace, news, nyfed, ofr, retail, sanctions, tariffs, science, sec, 'sec-13f': sec13f, semiconductors, sense, software, tic, treasury, money, people, health, patents, standards,
    conflict, procurement, 'export-controls': exportControls, un,
    fiscal, legislatures, 'market-structure': marketStructure,
    security, metrics, models, capital, statistics, expectations, life, culture, 'local-government': localGovernment, pages, text, objectives };

/** Merges the files' entries; a key in two files is a mistake the catalog refuses at import. */
export function mergeOnce(kind, files) {
    const all = {}, from = {};
    for (const [file, entries] of Object.entries(files)) {
        for (const [key, value] of Object.entries(entries)) {
            if (Object.hasOwn(all, key)) throw new Error(`${kind}: ${key} is in both ${from[key]} and ${file}`);
            all[key] = value;
            from[key] = file;
        }
    }
    return all;
}

export const SCHEMAS = Object.freeze(mergeOnce('schemas', FILES));

const GLOBS = Object.keys(SCHEMAS).filter(cls => cls.endsWith('*'))
    .sort((a, b) => b.length - a.length)
    .map(glob => [glob, new RegExp(`^${glob.split('*').map(s => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`)]);

/** The schema of a class: its own entry, else the longest family glob that matches it, else null. */
export function schemaOf(cls) {
    if (typeof cls !== 'string') return null;
    if (Object.hasOwn(SCHEMAS, cls)) return SCHEMAS[cls];
    const hit = GLOBS.find(([, re]) => re.test(cls));
    return hit ? SCHEMAS[hit[0]] : null;
}
