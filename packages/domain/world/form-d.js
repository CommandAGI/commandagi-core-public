import { descendants, kid, kids, parseXml, textOf } from './xml.js';

/**
 * A Form D filing's `primary_doc.xml` (SEC's `edgarSubmission`, schema X0708), read by its element tree: the offering's
 * size, what was sold, the investors, the industry group. Pure. A field the filer left out is null; a size the filer
 * wrote as a word ("Indefinite") is null with `offeringIndefinite: true`, never a guessed number.
 * → the fields of an edgar.filing.d record's `data`, or null when the text is not a Form D submission.
 */
const text = el => { const t = el ? textOf(el).trim() : ''; return t === '' ? null : t; };
/** A dollar amount or count: a whole or decimal number, else null. */
const number = el => { const t = text(el); return t !== null && /^-?\d+(\.\d+)?$/.test(t) ? Number(t) : null; };
const flag = el => { const t = text(el)?.toLowerCase(); return t === 'true' ? true : t === 'false' ? false : null; };
const day = el => { const t = text(el); return t !== null && /^\d{4}-\d{2}-\d{2}$/.test(t) ? t : null; };
const path = (el, ...names) => names.reduce((e, n) => (e ? kid(e, n) : undefined), el);

/**
 * The related persons that are entities (a fund's general partner, its manager), by name and relationships. The SEC's
 * instructions have an entity filed with the first name "N/A" and its name as the last name. A natural person is
 * counted (`naturalPersons`) and never named: the records built from these files are public (docs/capital.md § investors).
 */
function relatedOf(list) {
    const entities = [];
    let naturalPersons = 0;
    for (const info of descendants(list, 'relatedPersonInfo')) {
        const name = kid(info, 'relatedPersonName');
        const first = text(kid(name, 'firstName')), last = text(kid(name, 'lastName'));
        if (first !== null && first.toUpperCase() !== 'N/A') { naturalPersons++; continue; }
        if (last === null) continue;
        entities.push({ name: last, relationships: kids(kid(info, 'relatedPersonRelationshipList'), 'relationship').map(text).filter(Boolean) });
    }
    return { entities, naturalPersons };
}

export function formDOf(xml) {
    let root;
    try { root = parseXml(xml); } catch { return null; }
    if (root.local !== 'edgarSubmission') return null;
    const offering = kid(root, 'offeringData');
    if (!offering) return null;
    const sales = kid(offering, 'offeringSalesAmounts');
    const offered = kid(sales, 'totalOfferingAmount');
    const firstSale = path(offering, 'typeOfFiling', 'dateOfFirstSale');
    const fund = path(offering, 'industryGroup', 'investmentFundInfo');
    const issuer = kid(root, 'primaryIssuer');
    const related = relatedOf(kid(root, 'relatedPersonsList'));
    return {
        industryGroup: text(path(offering, 'industryGroup', 'industryGroupType')),
        fundType: text(kid(fund, 'investmentFundType')),
        revenueRange: text(path(offering, 'issuerSize', 'revenueRange')) ?? text(path(offering, 'issuerSize', 'aggregateNetAssetValueRange')),
        exemptions: kids(kid(offering, 'federalExemptionsExclusions'), 'item').map(text).filter(Boolean),
        isAmendment: flag(path(offering, 'typeOfFiling', 'newOrAmendment', 'isAmendment')),
        firstSale: day(kid(firstSale, 'value')),
        firstSaleYetToOccur: flag(kid(firstSale, 'yetToOccur')) ?? false,
        moreThanOneYear: flag(path(offering, 'durationOfOffering', 'moreThanOneYear')),
        minimumInvestment: number(kid(offering, 'minimumInvestmentAccepted')),
        offeringAmount: number(offered),
        offeringIndefinite: text(offered)?.toLowerCase() === 'indefinite',
        amountSold: number(kid(sales, 'totalAmountSold')),
        amountRemaining: number(kid(sales, 'totalRemaining')),
        investors: number(path(offering, 'investors', 'totalNumberAlreadyInvested')),
        nonAccreditedInvestors: number(path(offering, 'investors', 'numberNonAccreditedInvestors')),
        hasNonAccreditedInvestors: flag(path(offering, 'investors', 'hasNonAccreditedInvestors')),
        salesCommissions: number(path(offering, 'salesCommissionsFindersFees', 'salesCommissions', 'dollarAmount')),
        findersFees: number(path(offering, 'salesCommissionsFindersFees', 'findersFees', 'dollarAmount')),
        grossProceedsUsed: number(path(offering, 'useOfProceeds', 'grossProceedsUsed', 'dollarAmount')),
        entityType: text(kid(issuer, 'entityType')),
        jurisdictionOfInc: text(kid(issuer, 'jurisdictionOfInc')),
        yearOfInc: number(path(issuer, 'yearOfInc', 'value')),
        relatedPersons: descendants(kid(root, 'relatedPersonsList'), 'relatedPersonInfo').length,
        relatedEntities: related.entities,
        naturalPersons: related.naturalPersons,
    };
}
