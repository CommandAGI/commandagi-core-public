import { bodyOf, clip, clocked, decodeEntities, plain } from './text.js';
import { aboutRetail, MARKET, money, promotionType, ymdOf } from './retail.js';

/**
 * Costco's warehouse savings (docs/sources.md § costco): the monthly savings book, national, on
 * `/warehouse-savings.html`. The page is server-rendered: each offer is a grid tile with the item's name, Costco's
 * item number, the price after the saving and the saving ("After $4 OFF"), and the channels it holds in ("Warehouse &
 * Online"). The period is the page's "Valid 9/21/26 - 10/18/26". One `retail.promotion` per tile, key
 * `costco:<item number>:<valid from>`: the same item in the next book is a new record. The regular price is the
 * price plus the saving, when the saving is in dollars.
 */
export default {
    id: 'costco',
    describe: "Costco's warehouse savings book (national): each item's price after the saving, the saving and the period; keyless, logged out",
    classes: ['retail.promotion'],
    terms: () => ['retail-costco'],
    needs: [],
    optional: [],
    minEvery: '6h',
    params: { market: 'string' },
    requests({ market }) {
        if (!MARKET.test(market)) throw new Error(`costco: market is like us, not ${JSON.stringify(market)}`);
        return [{ url: 'https://www.costco.com/warehouse-savings.html', headers: { accept: 'text/html' } }];
    },
    parse(params, responses) {
        const html = bodyOf(responses[0]);
        const valid = /Valid\s+(\d{1,2})\/(\d{1,2})\/(\d{2})\s*-\s*(\d{1,2})\/(\d{1,2})\/(\d{2})/.exec(html);
        if (!valid) throw new Error('costco: the page names no savings period ("Valid m/d/yy - m/d/yy")');
        const from = ymdOf(valid[3], valid[1], valid[2]), to = ymdOf(valid[6], valid[4], valid[5]);
        const records = [], seen = new Set();
        for (const tile of html.split('data-testid="Grid"').slice(1)) {
            if (!tile.includes('Text_prices_and_percentages_prices')) continue;
            // An item number, else the search code of a group offer ("Search WPOCT26": select appliances).
            const item = /\bItem\s+(\d{5,9})\b/.exec(tile)?.[1] ?? /\bSearch\s+([A-Z0-9]{4,12})\b/.exec(tile)?.[1];
            const link = /<a\b[^>]*href="(https:\/\/www\.costco\.com\/[^"]*)"[^>]*>\s*<span[^>]*>([\s\S]*?)<\/span>/.exec(tile);
            if (!item || !link || seen.has(item)) continue;
            seen.add(item);
            const name = clip(plain(link[2]), 300);
            const field = id => plain(new RegExp(`data-testid="Text_prices_and_percentages_${id}"[^>]*>([\\s\\S]*?)</(?:p|div)>`).exec(tile)?.[1] ?? '');
            const prices = [...tile.matchAll(/data-testid="Text_prices_and_percentages_prices"[^>]*>([\s\S]*?)<\/p>/g)].map(m => plain(m[1]).replace(/\s+/g, ''));
            const printed = prices.join(' - ');
            const before = field('prepend_text'), after = field('append_text');
            // Two forms: "$15.99 After $4 OFF" (the price after the saving), and "Save $2" (the saving itself; a
            // range "Save $60 - $700" is no number).
            const isSaving = /^save$/i.test(before);
            const range = prices.length > 1;
            const promotional = isSaving || range ? null : money(printed);
            const off = /\$\s*([\d,]+(?:\.\d{1,2})?)\s*OFF/i.exec(after);
            const saving = isSaving && !range ? money(printed) : off ? money(off[1]) : null;
            const percent = /(\d+)\s*%\s*OFF/i.exec(`${before} ${after}`);
            const offer = isSaving ? `Save ${printed}` : after;
            const channels = [...tile.matchAll(/data-testid="Text">(Warehouse|Online(?: Only)?)</g)].map(m => m[1]);
            const limit = /(Limit\s+\d+[^<]*)</.exec(tile)?.[1];
            const text = clip([offer, channels.length ? channels.join(' & ') : null, limit ? decodeEntities(limit) : null].filter(Boolean).join('. '), 300);
            const image = /<img\b[^>]*\bsrc="(https:\/\/[^"]+)"/.exec(tile)?.[1] ?? null;
            records.push({
                key: `costco:${item}:${from}`,
                class: 'retail.promotion',
                at: from,
                title: clip(`Costco: ${name}${promotional !== null ? ` $${promotional.toFixed(2)}` : ''} (${offer || 'savings book'}) to ${to}`, 300),
                about: aboutRetail('costco', null),
                data: {
                    retailer: 'costco',
                    banner: null,
                    market: params.market,
                    postalCode: null,
                    store: null,
                    surface: 'deals',
                    productId: item,
                    productName: name,
                    brand: null,
                    gtin: null,
                    category: null,
                    url: link[1],
                    regularPrice: promotional !== null && saving !== null ? Math.round((promotional + saving) * 100) / 100 : null,
                    amountOff: saving,
                    promotionalPrice: promotional,
                    priceUnit: null,
                    currency: 'USD',
                    percentOff: percent ? Number(percent[1]) : null,
                    promotionType: promotionType(offer, { percentOff: percent ? Number(percent[1]) : null }),
                    promotionText: text,
                    headline: 'Warehouse Savings',
                    imageUrl: image ? image.replace(/[?#].*$/s, '') : null,
                    imageHash: null,
                    validFrom: from,
                    validTo: to,
                    source: 'costco:warehouse-savings',
                },
            });
        }
        if (!records.length) throw new Error('costco: no offer on the page (a changed page, or a page for robots)');
        return clocked(records);
    },
};
