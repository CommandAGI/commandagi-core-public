/**
 * Classes of retail promotions (docs/mirrors.md § 4, docs/records.md § 2): what a retailer promotes in a market, read
 * logged out from a vantage there. Each is the retailer's own statement (an ad, a shelf price, a banner), so each is
 * `reported`. A record is an observation: two vantages that see one promotion make two records, in two threads.
 *
 * The product, the price and the promotion are flat fields (`productName`, `promotionalPrice`, `promotionType`), so the
 * record check holds each to its type and an operator reads it by name. Prices default to `published`: half a cent of
 * a printed price.
 */
const reported = { assertion: 'reported' };

export const PROMOTION_TYPES = Object.freeze(['discount', 'bogo', 'bundle', 'coupon', 'clearance', 'rollback', 'member-price', 'featured']);
export const SURFACES = Object.freeze(['weekly-ad', 'homepage', 'category', 'search', 'deals']);

const where = {
    retailer: { type: 'string', u: 'exact', semantic: 'id', describe: 'the retailer slug of the catalog (walmart, kroger, albertsons …): the parent, never a banner' },
    banner: { type: 'string?', u: 'exact', semantic: 'text', describe: 'the store banner the ad is under, as the source names it (Ralphs, Randalls, Jewel-Osco)' },
    market: { type: 'string', u: 'exact', semantic: 'id', describe: "the monitor's market (us-austin): where the vantage asked from" },
    postalCode: { type: 'string?', u: 'exact', semantic: 'code', describe: 'the ZIP the read named' },
    store: { type: 'string?', u: 'exact', semantic: 'id', describe: "the retailer's own store id, when the read named one" },
    surface: { type: SURFACES, u: 'exact', describe: 'where the retailer showed it: a weekly ad, the homepage, a category page, the results of a fixed search, a deals page' },
};

const product = {
    productId: { type: 'string?', u: 'exact', semantic: 'id', describe: "the retailer's or the publisher's item id (a Walmart item id, a TCIN, a Flipp item id)" },
    productName: { type: 'string', u: 'exact', semantic: 'text', describe: 'as printed; an ad line may name a range ("Select VTech & LeapFrog items")' },
    brand: { type: 'string?', u: 'exact', semantic: 'text' },
    gtin: { type: 'string?', u: 'exact', semantic: 'code', describe: 'GTIN-14 (a UPC padded), when the source gives one' },
    category: { type: 'string?', u: 'exact', semantic: 'text', describe: "the source's category path, levels joined by ' / '" },
    url: { type: 'string?', u: 'exact', semantic: 'url', describe: "the item's page at the retailer, tracking parameters removed" },
};

const priceU = { type: 'number?', unit: 'money', semantic: 'price', u: 'published' };

export default {
    'retail.promotion': {
        describe: 'One promoted item as a retailer showed it to one vantage: its price, the kind of promotion and its period',
        subject: '`store:<retailer>:<id>` when the read named a store, else `retailer:<slug>`',
        at: 'the start of the promotion (validFrom), else the day of the ad',
        key: '<source>:<item id>, or <source>:<hash of the retailer, the product, the price and the period>',
        // One promotion seen by two vantages (two ZIPs of one ad, a flyer and a search): the retailer, the product, the price
        // (or the offer's words, where no one price is printed) and the period.
        identity: [['retailer', 'productId', 'promotionalPrice', 'validFrom'], ['retailer', 'productName', 'promotionalPrice', 'validFrom'], ['retailer', 'productName', 'promotionText', 'validFrom']],
        fields: {
            ...where,
            ...product,
            regularPrice: { ...priceU, describe: 'the price without the promotion, when printed ("reg.", "was")' },
            promotionalPrice: { ...priceU, describe: 'the price with it, when one price is printed; null for "BOGO 50% off" or "$5 off"' },
            priceUnit: { type: 'string?', u: 'exact', semantic: 'text', describe: 'what the price buys, as printed ("/lb", "each", "3/" for 3 for the price)' },
            currency: { type: 'string', u: 'exact', semantic: 'currency', describe: 'ISO 4217' },
            percentOff: { type: 'number?', unit: '%', semantic: 'ratio', u: 'published', describe: 'the saving as a percentage, when the source states it' },
            amountOff: { ...priceU, describe: 'the saving in money, when the source states one amount ("$4 OFF", "Save $2")' },
            promotionType: { type: PROMOTION_TYPES, u: 'exact', describe: 'the kind of offer from the printed words; featured is an advertised price that names no saving' },
            promotionText: { type: 'string?', u: 'exact', semantic: 'text', describe: 'the offer as printed ("Buy 1 get 1 50% off", "$3 off 1", "with myWalgreens"), clipped to 300 characters' },
            headline: { type: 'string?', u: 'exact', semantic: 'text', describe: "the ad's or the banner's own title (Weekly Ad, October Savings Book)" },
            imageUrl: { type: 'string?', u: 'exact', semantic: 'url', describe: "the item's image in the ad" },
            imageHash: { type: 'string?', u: 'exact', semantic: 'id', describe: 'the sha-256 of the image bytes, when the read fetched them (retail-page); null when it did not' },
            validFrom: { type: 'string?', u: 'exact', semantic: 'time', describe: 'ISO 8601: a time, or a day where the source prints only a day (Costco)' },
            validTo: { type: 'string?', u: 'exact', semantic: 'time', describe: 'ISO 8601: a time, or the last day where the source prints only a day' },
            source: { type: 'string', u: 'exact', semantic: 'id', describe: "the publisher's id of the ad or page (flipp:8164581, the page's path)" },
        },
        quality: reported,
    },
    'retail.price': {
        describe: "One item's shelf price as a retailer showed it to one vantage, on promotion or not",
        subject: '`store:<retailer>:<id>` when the read named a store, else `retailer:<slug>`',
        at: 'the day the page says the price holds from, else the start of the read window the source names',
        key: '<source>:<item id>:<price>',
        identity: [['retailer', 'store', 'productId', 'price']],
        fields: {
            ...where,
            ...product,
            price: { type: 'number', unit: 'money', semantic: 'price', u: 'published', describe: 'what the item costs now' },
            regularPrice: { ...priceU, describe: 'the price without a promotion, when the page prints both' },
            priceUnit: { type: 'string?', u: 'exact', semantic: 'text' },
            currency: { type: 'string', u: 'exact', semantic: 'currency' },
            onPromotion: { type: 'boolean', u: 'exact', describe: 'the page marks the price as a promotion' },
            source: { type: 'string', u: 'exact', semantic: 'id' },
        },
        quality: reported,
    },
    'retail.creative': {
        describe: "A banner or an ad's cover: the copy and the image a retailer showed to one vantage, and where",
        subject: '`store:<retailer>:<id>` when the read named a store, else `retailer:<slug>`',
        at: 'the start of the creative (validFrom), else the day of the page',
        key: '<source>:<placement>:<hash of the headline, the text and the image>',
        identity: [['retailer', 'surface', 'headline', 'imageUrl']],
        fields: {
            ...where,
            placement: { type: 'string', u: 'exact', semantic: 'code', describe: "where on the surface (hero, carousel, cover, the source's module name)" },
            rank: { type: 'integer?', u: 'exact', semantic: 'count', describe: 'its order in the placement, from 1' },
            headline: { type: 'string?', u: 'exact', semantic: 'text' },
            text: { type: 'string?', u: 'exact', semantic: 'text', describe: 'the rest of its copy and its image alt text, clipped to 500 characters' },
            imageUrl: { type: 'string?', u: 'exact', semantic: 'url' },
            imageHash: { type: 'string?', u: 'exact', semantic: 'id', describe: 'the sha-256 of the image bytes, when the read fetched them (retail-page); null when it did not' },
            link: { type: 'string?', u: 'exact', semantic: 'url', describe: 'where it leads, tracking parameters removed' },
            promotionType: { type: [...PROMOTION_TYPES.filter(t => t !== 'featured'), null], u: 'exact', describe: 'the kind of offer its words name; null when they name none' },
            validFrom: { type: 'string?', u: 'exact', semantic: 'time', describe: 'ISO 8601: a time, or a day where the source prints only a day (Costco)' },
            validTo: { type: 'string?', u: 'exact', semantic: 'time', describe: 'ISO 8601: a time, or the last day where the source prints only a day' },
            source: { type: 'string', u: 'exact', semantic: 'id' },
        },
        quality: reported,
    },
};
