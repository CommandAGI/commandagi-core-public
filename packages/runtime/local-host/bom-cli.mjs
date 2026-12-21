#!/usr/bin/env node
/**
 * `commandagi bom quote` — JSON-first multi-distributor BOM quoting CLI.
 *
 * Zero external dependencies:
 *   - RFC-4180 CSV parser (`parseBomCsv`) with flexible header normalization
 *   - Read-only Mouser Search V1 & DigiKey Product Information V4 quoting
 *   - Offline / dry-run mode (0 network calls) using local BOM unit prices & stock
 *   - Automatic `.env.api` lookup for distributor keys (never leaked in output or errors)
 */
import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

export const BOM_USAGE = `commandagi bom quote [--file] <bom.csv> [--units <n>] [--limit <n>] [--offline] [--json]
                                                 quote a CSV bill of materials via Mouser Search V1 & DigiKey Prod V4
                                                 (or parse and price locally with --offline / --dry-run; exit 2 on invalid args or missing file)`;

const MOUSER_PART_SEARCH_URL = 'https://api.mouser.com/api/v1/search/partnumber';
const DIGIKEY_PROD_HOST = 'https://api.digikey.com';
const DIGIKEY_SANDBOX_HOST = 'https://sandbox-api.digikey.com';
const DEFAULT_TIMEOUT_MS = 15_000;
const USER_AGENT = 'commandagi-bom-cli/1.0';

const ENV_KEY_NAMES = Object.freeze([
    'MOUSER_SEARCH_API_KEY',
    'SVC__MOUSER__MAIN__API_KEY',
    'DIGIKEY_CLIENT_ID',
    'DIGIKEY_CLIENT_SECRET',
    'SVC__DIGIKEY__MAIN__CLIENT_ID',
    'SVC__DIGIKEY__MAIN__CLIENT_SECRET',
    'DIGIKEY_SANDBOX',
]);

const BOOLEAN_FLAGS = new Set(['json', 'offline', 'dry-run', 'help']);
const VALUED_FLAGS = new Set(['file', 'units', 'limit', 'distributor', 'timeout-ms']);

const HEADER_ALIASES = Object.freeze({
    mpn: 'mpn',
    part_number: 'mpn',
    manufacturer_part_number: 'mpn',
    mfr_part_number: 'mpn',
    mfg_part_number: 'mpn',
    mfr_pn: 'mpn',
    part_no: 'mpn',
    qty: 'qty',
    quantity: 'qty',
    count: 'qty',
    qty_order: 'qtyOrder',
    ref: 'ref',
    designator: 'ref',
    designators: 'ref',
    reference: 'ref',
    references: 'ref',
    refdes: 'ref',
    description: 'description',
    desc: 'description',
    value: 'description',
    manufacturer: 'manufacturer',
    mfr: 'manufacturer',
    mfg: 'manufacturer',
    brand: 'manufacturer',
    lcsc: 'lcsc',
    jlc: 'lcsc',
    jlcpcb: 'lcsc',
    lcsc_part: 'lcsc',
    lcsc_part_number: 'lcsc',
    unit_price: 'unitPrice',
    price: 'unitPrice',
    unit_usd: 'unitPrice',
    cost: 'unitPrice',
    stock: 'stock',
    available: 'stock',
    qty_available: 'stock',
    supplier: 'supplier',
    vendor: 'supplier',
    category: 'category',
    id: 'id',
    line_id: 'id',
    url: 'url',
});

function usageError(message, code = 'usage_error') {
    return Object.assign(new Error(message), { exitCode: 2, code });
}

function defaultWrite(text) {
    process.stdout.write(text);
}

function defaultSetExitCode(code) {
    process.exitCode = code;
}

function roundMoney(n) {
    return Math.round((n + Number.EPSILON) * 10_000) / 10_000;
}

function roundPct(n) {
    return Math.round((n + Number.EPSILON) * 100) / 100;
}

function parseDotEnvValue(raw) {
    const trimmed = raw.trim();
    if (trimmed.length >= 2 && ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))))
        return trimmed.slice(1, -1);
    const commentIdx = trimmed.search(/\s+#/);
    return (commentIdx >= 0 ? trimmed.slice(0, commentIdx) : trimmed).trim();
}

function readKeysFromEnvFile(filePath) {
    let text;
    try {
        text = readFileSync(filePath, 'utf8');
    }
    catch {
        return {};
    }
    const found = {};
    for (const rawLine of text.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#'))
            continue;
        const normalized = line.startsWith('export ') ? line.slice(7).trim() : line;
        const eq = normalized.indexOf('=');
        if (eq <= 0)
            continue;
        const name = normalized.slice(0, eq).trim();
        if (!ENV_KEY_NAMES.includes(name))
            continue;
        const value = parseDotEnvValue(normalized.slice(eq + 1));
        if (value)
            found[name] = value;
    }
    return found;
}

function findEnvFileValues({ envFile, cwd = process.cwd() } = {}) {
    if (envFile === false)
        return {};
    if (typeof envFile === 'string' && envFile)
        return readKeysFromEnvFile(envFile);
    let dir = path.resolve(cwd);
    for (let depth = 0; depth < 8; depth++) {
        const candidate = path.join(dir, '.env.api');
        if (existsSync(candidate))
            return readKeysFromEnvFile(candidate);
        const parent = path.dirname(dir);
        if (parent === dir)
            break;
        dir = parent;
    }
    return {};
}

function resolveDistributorCredentials({ env = process.env, envFile, cwd = process.cwd(), loadEnvFile = false } = {}) {
    const fileEnv = loadEnvFile ? findEnvFileValues({ envFile, cwd }) : {};
    const getFrom = (source, name) => {
        const val = typeof source?.[name] === 'string' ? source[name].trim() : '';
        return val || null;
    };
    const get = name => getFrom(env, name) ?? getFrom(fileEnv, name);
    const resolvePair = (source, idKey, secretKey) => {
        const clientId = getFrom(source, idKey);
        const clientSecret = getFrom(source, secretKey);
        return clientId && clientSecret ? { clientId, clientSecret } : null;
    };

    const mouserKey = get('MOUSER_SEARCH_API_KEY') ?? get('SVC__MOUSER__MAIN__API_KEY');
    // Resolve DigiKey (clientId, clientSecret) strictly as an atomic pair from the same source & key family.
    const digikeyPair = resolvePair(env, 'DIGIKEY_CLIENT_ID', 'DIGIKEY_CLIENT_SECRET')
        ?? resolvePair(env, 'SVC__DIGIKEY__MAIN__CLIENT_ID', 'SVC__DIGIKEY__MAIN__CLIENT_SECRET')
        ?? resolvePair(fileEnv, 'DIGIKEY_CLIENT_ID', 'DIGIKEY_CLIENT_SECRET')
        ?? resolvePair(fileEnv, 'SVC__DIGIKEY__MAIN__CLIENT_ID', 'SVC__DIGIKEY__MAIN__CLIENT_SECRET');
    const sandboxRaw = (get('DIGIKEY_SANDBOX') ?? '').toLowerCase();
    const digikeySandbox = sandboxRaw === '1' || sandboxRaw === 'true';
    const secrets = [];
    for (const secret of [
        mouserKey,
        digikeyPair?.clientId,
        digikeyPair?.clientSecret,
        getFrom(env, 'DIGIKEY_CLIENT_ID'),
        getFrom(env, 'DIGIKEY_CLIENT_SECRET'),
        getFrom(env, 'SVC__DIGIKEY__MAIN__CLIENT_ID'),
        getFrom(env, 'SVC__DIGIKEY__MAIN__CLIENT_SECRET'),
        getFrom(fileEnv, 'DIGIKEY_CLIENT_ID'),
        getFrom(fileEnv, 'DIGIKEY_CLIENT_SECRET'),
        getFrom(fileEnv, 'SVC__DIGIKEY__MAIN__CLIENT_ID'),
        getFrom(fileEnv, 'SVC__DIGIKEY__MAIN__CLIENT_SECRET'),
    ]) {
        if (secret && !secrets.includes(secret))
            secrets.push(secret);
    }
    return {
        mouser: mouserKey ? { apiKey: mouserKey } : null,
        digikey: digikeyPair ? { clientId: digikeyPair.clientId, clientSecret: digikeyPair.clientSecret, sandbox: digikeySandbox } : null,
        secrets,
    };
}

function redactSecrets(text, secrets = []) {
    let out = String(text ?? '');
    for (const secret of secrets) {
        if (!secret)
            continue;
        out = out.split(secret).join('[REDACTED]');
        const encoded = encodeURIComponent(secret);
        if (encoded && encoded !== secret)
            out = out.split(encoded).join('[REDACTED]');
    }
    // Also scrub query-param apiKey values defensively.
    out = out.replace(/([?&]apiKey=)[^&\s"']+/gi, '$1[REDACTED]');
    out = out.replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1[REDACTED]');
    return out;
}

function parseNumeric(raw) {
    if (typeof raw === 'number')
        return Number.isFinite(raw) ? raw : null;
    if (typeof raw !== 'string')
        return null;
    const cleaned = raw.replace(/[$,\s]/g, '').replace(/[^0-9.+-eE]/g, '');
    if (!cleaned || !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(cleaned))
        return null;
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : null;
}

function parseStock(raw) {
    if (typeof raw === 'number')
        return Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : null;
    if (typeof raw !== 'string')
        return null;
    const trimmed = raw.trim();
    if (!trimmed)
        return null;

    // Pure non-negative integer (with optional thousands commas): "50000", "1,250", "0"
    if (/^\d{1,3}(?:,\d{3})*$|^\d+$/.test(trimmed)) {
        const n = Number(trimmed.replace(/,/g, ''));
        return Number.isSafeInteger(n) && n >= 0 ? n : null;
    }

    // Explicit out-of-stock, backorder, none, or lead-time-only phrases must return 0,
    // never extract a lead-time or order-quantity integer as available stock.
    if (/\b(?:out\s+of\s+stock|no\s+stock|non[- ]?stocked|none|back[- ]?order(?:ed)?|on\s+order|lead\s*time|discontinued|obsolete|unavailable|not\s+available)\b/i.test(trimmed))
        return 0;

    // Explicit count with stock qualifier: "25,000 In Stock", "0 In Stock", "500 Available", "250 pcs"
    const leadingCount = /^(\d{1,3}(?:,\d{3})*|\d+)\s*(?:in\s+stock|available|on\s+hand|pcs?|pieces?|units?|ea|each)\b/i.exec(trimmed);
    if (leadingCount) {
        const n = Number(leadingCount[1].replace(/,/g, ''));
        return Number.isSafeInteger(n) && n >= 0 ? n : null;
    }

    const trailingCount = /^(?:in\s+stock|available|stock|qty)\s*[:=-]?\s*(\d{1,3}(?:,\d{3})*|\d+)\b/i.exec(trimmed);
    if (trailingCount) {
        const n = Number(trailingCount[1].replace(/,/g, ''));
        return Number.isSafeInteger(n) && n >= 0 ? n : null;
    }

    return null;
}

function isValidMpn(mpn) {
    if (typeof mpn !== 'string')
        return false;
    const trimmed = mpn.trim();
    if (!trimmed || trimmed.length > 256)
        return false;
    if (/[\x00-\x1f\x7f\\]/.test(trimmed))
        return false;
    if (trimmed === '.' || trimmed === '..')
        return false;
    const hasDotSegment = value => value.split('/').some(seg => seg === '.' || seg === '..');
    if (hasDotSegment(trimmed))
        return false;
    if (/%2e|%2f|%5c/i.test(trimmed)) {
        try {
            const decoded = decodeURIComponent(trimmed);
            if (decoded === '.' || decoded === '..' || decoded.includes('\\') || hasDotSegment(decoded))
                return false;
        }
        catch {
            return false;
        }
    }
    return true;
}

function inferCurrency(explicitCurrency, rawPrice) {
    if (typeof explicitCurrency === 'string' && explicitCurrency.trim())
        return explicitCurrency.trim().toUpperCase();
    if (typeof rawPrice === 'string') {
        if (rawPrice.includes('€'))
            return 'EUR';
        if (rawPrice.includes('£'))
            return 'GBP';
        if (rawPrice.includes('¥'))
            return 'JPY';
    }
    return 'USD';
}

function normalizeHeader(raw) {
    return String(raw ?? '')
        .replace(/^\uFEFF/, '')
        .trim()
        .toLowerCase()
        .replace(/[\s-]+/g, '_')
        .replace(/[^a-z0-9_]/g, '')
        .replace(/_+/g, '_')
        .replace(/^_|_$/g, '');
}

/**
 * RFC-4180-safe CSV parser. Handles quoted fields with embedded commas,
 * escaped double quotes (`""`), and CRLF/LF/CR line endings.
 */
function parseCsvRows(csvText) {
    const text = String(csvText ?? '').replace(/^\uFEFF/, '');
    const rows = [];
    let row = [];
    let field = '';
    let inQuotes = false;
    let fieldStart = true;

    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (inQuotes) {
            if (ch === '"') {
                if (text[i + 1] === '"') {
                    field += '"';
                    i++;
                }
                else {
                    inQuotes = false;
                }
            }
            else {
                field += ch;
            }
            continue;
        }
        if (ch === '"' && fieldStart) {
            inQuotes = true;
            fieldStart = false;
            continue;
        }
        if (ch === ',') {
            row.push(field);
            field = '';
            fieldStart = true;
            continue;
        }
        if (ch === '\r' || ch === '\n') {
            if (ch === '\r' && text[i + 1] === '\n')
                i++;
            row.push(field);
            field = '';
            fieldStart = true;
            if (row.some(cell => cell.trim() !== ''))
                rows.push(row);
            row = [];
            continue;
        }
        field += ch;
        fieldStart = false;
    }
    if (inQuotes)
        throw usageError('unterminated quoted field in CSV input', 'invalid_csv');
    if (field.length > 0 || row.length > 0) {
        row.push(field);
        if (row.some(cell => cell.trim() !== ''))
            rows.push(row);
    }
    return rows;
}

/**
 * Parse a BOM CSV string into normalized line objects.
 *
 * Recognizes flexible headers including:
 *   mpn | part_number | manufacturer_part_number
 *   qty | quantity
 *   ref | designator | reference
 *   description | value
 *   manufacturer
 *   lcsc | jlc
 *   unit_price | price | unit_usd
 */
export function parseBomCsv(csvText) {
    const rows = parseCsvRows(csvText);
    if (rows.length === 0)
        return [];
    const rawHeaders = rows[0];
    const mapped = rawHeaders.map(header => {
        const norm = normalizeHeader(header);
        return { norm, canonical: HEADER_ALIASES[norm] ?? null };
    });

    // When both `description` and `value` exist, prefer `description` over `value`.
    const hasExplicitDescription = mapped.some(h => h.norm === 'description' || h.norm === 'desc');
    const lines = [];
    for (let r = 1; r < rows.length; r++) {
        const cells = rows[r];
        const line = {
            line: r,
            id: null,
            mpn: null,
            qty: 1,
            ref: null,
            description: null,
            manufacturer: null,
            lcsc: null,
            unitPrice: null,
            stock: null,
            supplier: null,
            category: null,
            url: null,
        };
        let qtySeen = false;
        for (let c = 0; c < mapped.length; c++) {
            const { norm, canonical } = mapped[c];
            if (!canonical)
                continue;
            const rawVal = cells[c] === undefined ? '' : String(cells[c]).trim();
            if (!rawVal)
                continue;
            if (canonical === 'mpn' && !line.mpn) {
                line.mpn = rawVal;
            }
            else if (canonical === 'qty' && !qtySeen) {
                const n = parseNumeric(rawVal);
                if (n !== null && n > 0) {
                    line.qty = n;
                    qtySeen = true;
                }
            }
            else if (canonical === 'ref' && !line.ref) {
                line.ref = rawVal;
            }
            else if (canonical === 'description') {
                if (!line.description || (hasExplicitDescription && (norm === 'description' || norm === 'desc')))
                    line.description = rawVal;
            }
            else if (canonical === 'manufacturer' && !line.manufacturer) {
                line.manufacturer = rawVal;
            }
            else if (canonical === 'lcsc' && !line.lcsc) {
                line.lcsc = rawVal;
            }
            else if (canonical === 'unitPrice' && line.unitPrice === null) {
                const n = parseNumeric(rawVal);
                if (n !== null && n >= 0)
                    line.unitPrice = n;
            }
            else if (canonical === 'stock' && line.stock === null) {
                const s = parseStock(rawVal);
                if (s !== null)
                    line.stock = s;
            }
            else if (canonical === 'supplier' && !line.supplier) {
                line.supplier = rawVal;
            }
            else if (canonical === 'category' && !line.category) {
                line.category = rawVal;
            }
            else if (canonical === 'id' && !line.id) {
                line.id = rawVal;
            }
            else if (canonical === 'url' && !line.url) {
                line.url = rawVal;
            }
        }
        // Skip rows that have neither an MPN, an LCSC code, nor a description.
        if (!line.mpn && !line.lcsc && !line.description)
            continue;
        lines.push(line);
    }
    return lines;
}

function parsePositiveInt(raw) {
    const n = parseNumeric(raw);
    if (n === null || n <= 0)
        return null;
    return Math.ceil(n);
}

function selectPriceBreak(breaks, orderQty) {
    if (!Array.isArray(breaks) || breaks.length === 0)
        return null;
    const valid = breaks
        .filter(b => Number.isFinite(b.quantity) && b.quantity > 0 && Number.isFinite(b.unitPrice) && b.unitPrice >= 0)
        .sort((a, b) => a.quantity - b.quantity);
    if (valid.length === 0)
        return null;
    let chosen = valid[0];
    for (const brk of valid) {
        if (brk.quantity <= orderQty)
            chosen = brk;
        else
            break;
    }
    return chosen;
}

function computeMoqPricing(breaks, requiredQty, explicitMoq = null) {
    const valid = (Array.isArray(breaks) ? breaks : [])
        .filter(b => Number.isFinite(b.quantity) && b.quantity > 0 && Number.isFinite(b.unitPrice) && b.unitPrice >= 0)
        .sort((a, b) => a.quantity - b.quantity);
    const lowestBreakQty = valid.length > 0 ? valid[0].quantity : null;
    const minOrderQty = parsePositiveInt(explicitMoq);
    const moq = Math.max(1, minOrderQty ?? 1, lowestBreakQty ?? 1);
    const orderQty = Math.max(requiredQty, moq);
    const moqExcessQty = Math.max(0, orderQty - requiredQty);
    const chosen = selectPriceBreak(valid, orderQty);
    return {
        validBreaks: valid,
        moq,
        orderQty,
        moqExcessQty,
        chosen,
    };
}

function compareQuotesByPrice(a, b) {
    const aExt = a.extendedPrice ?? Infinity;
    const bExt = b.extendedPrice ?? Infinity;
    if (aExt !== bExt)
        return aExt - bExt;
    const aUnit = a.unitPrice ?? Infinity;
    const bUnit = b.unitPrice ?? Infinity;
    if (aUnit !== bUnit)
        return aUnit - bUnit;
    const aExcess = a.moqExcessQty ?? 0;
    const bExcess = b.moqExcessQty ?? 0;
    if (aExcess !== bExcess)
        return aExcess - bExcess;
    return (b.stock ?? -1) - (a.stock ?? -1);
}

function packageTypeRank(name) {
    if (typeof name !== 'string' || !name.trim())
        return 2;
    const lower = name.toLowerCase();
    if (lower.includes('cut tape') || /\(ct\)/i.test(name))
        return 0;
    if (lower.includes('digi-reel') || lower.includes('digireel'))
        return 2;
    if (lower.includes('tape & reel') || lower.includes('tape and reel') || /\(tr\)/i.test(name))
        return 3;
    return 1;
}

function quoteOrderQty(q, requiredQty) {
    return Number.isFinite(q?.orderQty) && q.orderQty >= requiredQty
        ? q.orderQty
        : Math.max(requiredQty, parsePositiveInt(q?.moq) ?? 1);
}

function isRedirectStatus(status) {
    return status >= 300 && status < 400;
}

function normalizeMouserPart(part, requiredQty, requestedMpn) {
    const breaks = (Array.isArray(part?.PriceBreaks) ? part.PriceBreaks : [])
        .map(b => ({
            quantity: parseNumeric(b?.Quantity),
            unitPrice: parseNumeric(b?.Price),
            currency: inferCurrency(b?.Currency, b?.Price),
        }))
        .filter(b => b.quantity !== null && b.unitPrice !== null);
    const explicitMoq = parsePositiveInt(part?.Min ?? part?.MinOrderQty ?? part?.MinimumOrderQuantity);
    const pricing = computeMoqPricing(breaks, requiredQty, explicitMoq);
    const stock = parseStock(part?.AvailabilityInStock) ?? parseStock(part?.Availability);
    const unitPrice = pricing.chosen ? pricing.chosen.unitPrice : null;
    const currency = pricing.chosen?.currency ?? 'USD';
    const inStock = stock !== null ? stock >= pricing.orderQty : false;
    return {
        distributor: 'mouser',
        sku: typeof part?.MouserPartNumber === 'string' ? part.MouserPartNumber : null,
        mpn: typeof part?.ManufacturerPartNumber === 'string' ? part.ManufacturerPartNumber : requestedMpn,
        manufacturer: typeof part?.Manufacturer === 'string' ? part.Manufacturer : null,
        description: typeof part?.Description === 'string' ? part.Description : null,
        stock,
        inStock,
        currency,
        unitPrice,
        breakQty: pricing.chosen?.quantity ?? null,
        moq: pricing.moq,
        orderQty: pricing.orderQty,
        moqExcessQty: pricing.moqExcessQty,
        extendedPrice: unitPrice !== null ? roundMoney(unitPrice * pricing.orderQty) : null,
        priceBreaks: pricing.validBreaks.map(b => ({ qty: b.quantity, unitPrice: b.unitPrice })),
        url: typeof part?.ProductDetailUrl === 'string' ? part.ProductDetailUrl : null,
    };
}

async function fetchMouserQuote({ mpn, requiredQty, apiKey, fetchImpl, timeoutMs, secrets, onCall }) {
    if (!isValidMpn(mpn))
        throw new Error('invalid_mpn');
    const url = `${MOUSER_PART_SEARCH_URL}?apiKey=${encodeURIComponent(apiKey)}`;
    onCall();
    const res = await fetchImpl(url, {
        method: 'POST',
        headers: {
            accept: 'application/json',
            'content-type': 'application/json',
            'user-agent': USER_AGENT,
        },
        body: JSON.stringify({
            SearchByPartRequest: {
                mouserPartNumber: mpn,
                partSearchOptions: 'Exact',
            },
        }),
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
    });
    if (isRedirectStatus(res.status))
        throw new Error(`mouser_redirect_refused:${res.status}`);
    const body = await res.json().catch(() => null);
    if (!res.ok)
        throw new Error(`mouser_http_${res.status}`);
    const errors = Array.isArray(body?.Errors) ? body.Errors : [];
    if (errors.length > 0) {
        const msg = errors.map(e => e?.Code ?? e?.Message ?? 'api_error').join('; ');
        throw new Error(`mouser_api_error:${redactSecrets(msg, secrets)}`);
    }
    const parts = Array.isArray(body?.SearchResults?.Parts) ? body.SearchResults.Parts : [];
    if (parts.length === 0)
        return null;
    const targetLower = mpn.toLowerCase();
    const exactMatches = parts.filter(p => String(p?.ManufacturerPartNumber ?? '').trim().toLowerCase() === targetLower);
    const candidates = (exactMatches.length > 0 ? exactMatches : parts)
        .map(p => normalizeMouserPart(p, requiredQty, mpn));
    candidates.sort((a, b) => {
        if (a.inStock !== b.inStock)
            return a.inStock ? -1 : 1;
        return compareQuotesByPrice(a, b);
    });
    return candidates[0];
}

function normalizeDigiKeyProduct(product, requiredQty, requestedMpn, responseCurrency) {
    const variations = Array.isArray(product?.ProductVariations) ? product.ProductVariations : [];
    const productStock = parseStock(product?.QuantityAvailable ?? null);
    const variationStocks = variations
        .map(v => parseStock(v?.QuantityAvailableforPackageType ?? v?.QuantityAvailable ?? null))
        .filter(s => s !== null);
    const maxVariationStock = variationStocks.length > 0 ? Math.max(...variationStocks) : null;
    const totalStock = productStock !== null
        ? Math.max(productStock, maxVariationStock ?? 0)
        : (variationStocks.length > 0 ? variationStocks.reduce((sum, s) => sum + s, 0) : null);
    const currency = inferCurrency(responseCurrency ?? product?.Currency, null);
    const candidates = [];

    for (const v of variations) {
        const breaks = (Array.isArray(v?.StandardPricing) ? v.StandardPricing : [])
            .map(b => ({
                quantity: parseNumeric(b?.BreakQuantity),
                unitPrice: parseNumeric(b?.UnitPrice),
            }))
            .filter(b => b.quantity !== null && b.unitPrice !== null);
        const explicitMoq = parsePositiveInt(v?.MinimumOrderQuantity ?? product?.MinimumOrderQuantity);
        const pricing = computeMoqPricing(breaks, requiredQty, explicitMoq);
        const varStock = parseStock(v?.QuantityAvailableforPackageType ?? v?.QuantityAvailable ?? null);
        const stock = varStock ?? productStock;
        const unitPrice = pricing.chosen ? pricing.chosen.unitPrice : parseNumeric(product?.UnitPrice);
        const inStock = stock !== null ? stock >= pricing.orderQty : false;
        const packageType = typeof v?.PackageType?.Name === 'string' && v.PackageType.Name.trim()
            ? v.PackageType.Name.trim()
            : null;
        candidates.push({
            distributor: 'digikey',
            sku: typeof v?.DigiKeyProductNumber === 'string' ? v.DigiKeyProductNumber : null,
            mpn: typeof product?.ManufacturerProductNumber === 'string' ? product.ManufacturerProductNumber : requestedMpn,
            manufacturer: typeof product?.Manufacturer?.Name === 'string' ? product.Manufacturer.Name : null,
            description: typeof product?.Description?.ProductDescription === 'string' ? product.Description.ProductDescription : null,
            ...(packageType ? { packageType } : {}),
            stock,
            totalStock,
            inStock,
            currency,
            unitPrice,
            breakQty: pricing.chosen?.quantity ?? null,
            moq: pricing.moq,
            orderQty: pricing.orderQty,
            moqExcessQty: pricing.moqExcessQty,
            extendedPrice: unitPrice !== null ? roundMoney(unitPrice * pricing.orderQty) : null,
            priceBreaks: pricing.validBreaks.map(b => ({ qty: b.quantity, unitPrice: b.unitPrice })),
            url: typeof product?.ProductUrl === 'string' ? product.ProductUrl : null,
        });
    }

    if (candidates.length === 0) {
        const unitPrice = parseNumeric(product?.UnitPrice);
        const explicitMoq = parsePositiveInt(product?.MinimumOrderQuantity);
        const moq = explicitMoq ?? 1;
        const orderQty = Math.max(requiredQty, moq);
        const moqExcessQty = Math.max(0, orderQty - requiredQty);
        const inStock = productStock !== null ? productStock >= orderQty : false;
        return {
            distributor: 'digikey',
            sku: null,
            mpn: typeof product?.ManufacturerProductNumber === 'string' ? product.ManufacturerProductNumber : requestedMpn,
            manufacturer: typeof product?.Manufacturer?.Name === 'string' ? product.Manufacturer.Name : null,
            description: typeof product?.Description?.ProductDescription === 'string' ? product.Description.ProductDescription : null,
            stock: productStock,
            totalStock: productStock,
            inStock,
            currency,
            unitPrice,
            breakQty: unitPrice !== null ? moq : null,
            moq,
            orderQty,
            moqExcessQty,
            extendedPrice: unitPrice !== null ? roundMoney(unitPrice * orderQty) : null,
            priceBreaks: unitPrice !== null ? [{ qty: moq, unitPrice }] : [],
            url: typeof product?.ProductUrl === 'string' ? product.ProductUrl : null,
        };
    }

    candidates.sort((a, b) => {
        if (a.inStock !== b.inStock)
            return a.inStock ? -1 : 1;
        const priceCmp = compareQuotesByPrice(a, b);
        if (priceCmp !== 0)
            return priceCmp;
        return packageTypeRank(a.packageType) - packageTypeRank(b.packageType);
    });
    return candidates[0];
}

async function fetchDigiKeyToken({ host, clientId, clientSecret, fetchImpl, timeoutMs, secrets, onCall }) {
    onCall();
    const res = await fetchImpl(`${host}/v1/oauth2/token`, {
        method: 'POST',
        headers: {
            accept: 'application/json',
            'content-type': 'application/x-www-form-urlencoded',
            'user-agent': USER_AGENT,
        },
        body: new URLSearchParams({
            client_id: clientId,
            client_secret: clientSecret,
            grant_type: 'client_credentials',
        }).toString(),
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
    });
    if (isRedirectStatus(res.status))
        throw new Error(`digikey_token_redirect_refused:${res.status}`);
    const body = await res.json().catch(() => null);
    if (!res.ok || typeof body?.access_token !== 'string' || !body.access_token) {
        const detail = typeof body?.detail === 'string' ? body.detail : '';
        throw new Error(`digikey_token_failed:${res.status}${detail ? `:${redactSecrets(detail, secrets)}` : ''}`);
    }
    secrets.push(body.access_token);
    return body.access_token;
}

async function fetchDigiKeyQuote({ host, mpn, requiredQty, clientId, clientSecret, token, fetchImpl, timeoutMs, onCall }) {
    if (!isValidMpn(mpn))
        throw new Error('invalid_mpn');
    const url = `${host}/products/v4/search/${encodeURIComponent(mpn)}/productdetails`;
    onCall();
    const res = await fetchImpl(url, {
        method: 'GET',
        headers: {
            Authorization: `Bearer ${token}`,
            'X-DIGIKEY-Client-Id': clientId,
            'X-DIGIKEY-Locale-Currency': 'USD',
            'X-DIGIKEY-Locale-Site': 'US',
            accept: 'application/json',
            'user-agent': USER_AGENT,
        },
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
    });
    if (isRedirectStatus(res.status))
        throw new Error(`digikey_redirect_refused:${res.status}`);
    if (res.status === 404)
        return null;
    const body = await res.json().catch(() => null);
    if (!res.ok)
        throw new Error(`digikey_http_${res.status}`);
    const product = body?.Product;
    if (!product || typeof product !== 'object')
        return null;
    return normalizeDigiKeyProduct(product, requiredQty, mpn, body?.SearchLocaleUsed?.Currency);
}

function selectBestQuote(quotes, requiredQty) {
    const priced = quotes.filter(q => q && typeof q.unitPrice === 'number' && Number.isFinite(q.unitPrice));
    if (priced.length === 0)
        return { best: null, flags: ['unquoted'] };

    const usdPriced = priced.filter(q => (q.currency ?? 'USD').toUpperCase() === 'USD');
    const hasCurrencyMismatch = usdPriced.length < priced.length;
    const extraFlags = hasCurrencyMismatch ? ['currency_mismatch'] : [];

    if (usdPriced.length === 0)
        return { best: null, flags: [...extraFlags, 'unquoted'] };

    const inStock = usdPriced
        .filter(q => q.stock !== null && q.stock >= quoteOrderQty(q, requiredQty))
        .sort(compareQuotesByPrice);
    if (inStock.length > 0)
        return { best: inStock[0], flags: extraFlags };

    const partialStock = usdPriced
        .filter(q => q.stock !== null && q.stock > 0)
        .sort(compareQuotesByPrice);
    if (partialStock.length > 0)
        return { best: partialStock[0], flags: [...extraFlags, 'insufficient_stock'] };

    const unknownStock = usdPriced
        .filter(q => q.stock === null)
        .sort(compareQuotesByPrice);
    if (unknownStock.length > 0)
        return { best: unknownStock[0], flags: extraFlags };

    const zeroStock = [...usdPriced].sort(compareQuotesByPrice);
    return { best: zeroStock[0], flags: [...extraFlags, 'out_of_stock'] };
}

/**
 * Quote parsed BOM lines against live Mouser Search V1 and DigiKey Prod V4 APIs
 * (or locally when `offline` / `dryRun` is true).
 */
export async function quoteBomLines(lines = [], opts = {}) {
    const {
        units = 1,
        limit,
        offline = false,
        dryRun = false,
        fetchImpl = globalThis.fetch,
        env = process.env,
        envFile,
        cwd = process.cwd(),
        timeoutMs = DEFAULT_TIMEOUT_MS,
        now,
    } = opts;

    const isOffline = Boolean(offline || dryRun);
    if (!Number.isFinite(units) || units <= 0)
        throw usageError(`units must be a positive number, got "${units}"`);
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 0))
        throw usageError(`limit must be a non-negative integer, got "${limit}"`);

    const sourceLines = Array.isArray(lines) ? lines : [];
    const targetLines = limit !== undefined ? sourceLines.slice(0, limit) : sourceLines;

    const loadEnvFile = !isOffline && (opts.envFile !== undefined || opts.env === undefined);
    const creds = isOffline
        ? { mouser: null, digikey: null, secrets: [] }
        : resolveDistributorCredentials({ env, envFile, cwd, loadEnvFile });

    let networkCalls = 0;
    const onCall = () => { networkCalls++; };

    const distributorStats = {
        mouser: { configured: Boolean(creds.mouser), queried: 0, errors: 0 },
        digikey: { configured: Boolean(creds.digikey), queried: 0, errors: 0 },
    };

    let digikeyToken = null;
    let digikeyTokenError = null;
    const digikeyHost = creds.digikey?.sandbox ? DIGIKEY_SANDBOX_HOST : DIGIKEY_PROD_HOST;
    if (!isOffline && creds.digikey && targetLines.some(l => isValidMpn(l?.mpn))) {
        if (typeof fetchImpl !== 'function') {
            digikeyTokenError = 'no fetch implementation available';
        }
        else {
            try {
                digikeyToken = await fetchDigiKeyToken({
                    host: digikeyHost,
                    clientId: creds.digikey.clientId,
                    clientSecret: creds.digikey.clientSecret,
                    fetchImpl,
                    timeoutMs,
                    secrets: creds.secrets,
                    onCall,
                });
            }
            catch (err) {
                digikeyTokenError = redactSecrets(err?.message ?? String(err), creds.secrets);
                distributorStats.digikey.errors++;
            }
        }
    }

    const quotedLines = [];
    const flagCounts = {
        out_of_stock: 0,
        insufficient_stock: 0,
        unquoted: 0,
        missing_mpn: 0,
        invalid_mpn: 0,
        currency_mismatch: 0,
    };

    let quotedCount = 0;
    let inStockCount = 0;
    let totalCost = 0;
    let inStockTotalCost = 0;
    let outOfStockEstimatedCost = 0;
    let localBaselineTotal = 0;

    for (const raw of targetLines) {
        const lineQty = Number.isFinite(raw?.qty) && raw.qty > 0 ? raw.qty : 1;
        const requiredQty = lineQty * units;
        const mpn = typeof raw?.mpn === 'string' && raw.mpn.trim() ? raw.mpn.trim() : null;
        const mpnValid = mpn !== null && isValidMpn(mpn);
        const localUnitPrice = typeof raw?.unitPrice === 'number' && Number.isFinite(raw.unitPrice) && raw.unitPrice >= 0
            ? raw.unitPrice
            : null;
        const localStock = typeof raw?.stock === 'number' && Number.isFinite(raw.stock) && raw.stock >= 0
            ? Math.floor(raw.stock)
            : null;

        if (localUnitPrice !== null)
            localBaselineTotal += localUnitPrice * requiredQty;

        const quotes = [];
        const errors = [];
        const lineFlags = [];

        if (!mpn)
            lineFlags.push('missing_mpn');
        else if (!mpnValid) {
            lineFlags.push('invalid_mpn');
            errors.push({ distributor: 'all', error: 'invalid_mpn' });
        }

        if (isOffline) {
            if (localUnitPrice !== null && (mpn === null || mpnValid)) {
                const inStock = localStock !== null ? localStock >= requiredQty : true;
                quotes.push({
                    distributor: 'local',
                    sku: raw?.lcsc ?? null,
                    mpn,
                    manufacturer: raw?.manufacturer ?? null,
                    description: raw?.description ?? null,
                    stock: localStock,
                    inStock,
                    currency: 'USD',
                    unitPrice: localUnitPrice,
                    breakQty: 1,
                    moq: 1,
                    orderQty: requiredQty,
                    moqExcessQty: 0,
                    extendedPrice: roundMoney(localUnitPrice * requiredQty),
                    priceBreaks: [{ qty: 1, unitPrice: localUnitPrice }],
                    url: raw?.url ?? null,
                });
            }
        }
        else if (mpnValid) {
            if (typeof fetchImpl !== 'function') {
                errors.push({ distributor: 'all', error: 'no fetch implementation available' });
            }
            else {
                const tasks = [];
                if (creds.mouser) {
                    distributorStats.mouser.queried++;
                    tasks.push((async () => {
                        try {
                            const q = await fetchMouserQuote({
                                mpn,
                                requiredQty,
                                apiKey: creds.mouser.apiKey,
                                fetchImpl,
                                timeoutMs,
                                secrets: creds.secrets,
                                onCall,
                            });
                            if (q)
                                quotes.push(q);
                        }
                        catch (err) {
                            distributorStats.mouser.errors++;
                            errors.push({
                                distributor: 'mouser',
                                error: redactSecrets(err?.message ?? String(err), creds.secrets),
                            });
                        }
                    })());
                }
                if (creds.digikey) {
                    if (digikeyToken) {
                        distributorStats.digikey.queried++;
                        tasks.push((async () => {
                            try {
                                const q = await fetchDigiKeyQuote({
                                    host: digikeyHost,
                                    mpn,
                                    requiredQty,
                                    clientId: creds.digikey.clientId,
                                    clientSecret: creds.digikey.clientSecret,
                                    token: digikeyToken,
                                    fetchImpl,
                                    timeoutMs,
                                    onCall,
                                });
                                if (q)
                                    quotes.push(q);
                            }
                            catch (err) {
                                distributorStats.digikey.errors++;
                                errors.push({
                                    distributor: 'digikey',
                                    error: redactSecrets(err?.message ?? String(err), creds.secrets),
                                });
                            }
                        })());
                    }
                    else if (digikeyTokenError) {
                        errors.push({ distributor: 'digikey', error: digikeyTokenError });
                    }
                }
                await Promise.all(tasks);
            }
        }

        const selection = selectBestQuote(quotes, requiredQty);
        for (const f of selection.flags) {
            if (!lineFlags.includes(f))
                lineFlags.push(f);
        }

        for (const f of lineFlags) {
            if (Object.hasOwn(flagCounts, f))
                flagCounts[f]++;
        }

        const bestQuote = selection.best;
        if (bestQuote && (bestQuote.currency ?? 'USD').toUpperCase() === 'USD') {
            quotedCount++;
            const lineCost = bestQuote.extendedPrice ?? roundMoney(bestQuote.unitPrice * (bestQuote.orderQty ?? requiredQty));
            totalCost += lineCost;
            if (!lineFlags.includes('insufficient_stock') && !lineFlags.includes('out_of_stock')) {
                inStockCount++;
                inStockTotalCost += lineCost;
            }
            else {
                outOfStockEstimatedCost += lineCost;
            }
        }

        quotedLines.push({
            line: raw?.line ?? quotedLines.length + 1,
            ...(raw?.id ? { id: raw.id } : {}),
            mpn,
            qty: lineQty,
            requiredQty,
            ...(raw?.ref ? { ref: raw.ref } : {}),
            ...(raw?.description ? { description: raw.description } : {}),
            ...(raw?.manufacturer ? { manufacturer: raw.manufacturer } : {}),
            ...(raw?.lcsc ? { lcsc: raw.lcsc } : {}),
            ...(localUnitPrice !== null ? { localUnitPrice } : {}),
            ...(localStock !== null ? { localStock } : {}),
            bestQuote,
            quotes,
            flags: lineFlags,
            ...(errors.length > 0 ? { errors } : {}),
        });
    }

    const totalLines = quotedLines.length;
    const roundedTotalCost = roundMoney(totalCost);
    const roundedInStockTotalCost = roundMoney(inStockTotalCost);
    const roundedOutOfStockEstimatedCost = roundMoney(outOfStockEstimatedCost);
    const summary = {
        units,
        parsedLines: sourceLines.length,
        totalLines,
        quotedLines: quotedCount,
        inStockLines: inStockCount,
        outOfStockLines: flagCounts.out_of_stock,
        insufficientStockLines: flagCounts.insufficient_stock,
        unquotedLines: flagCounts.unquoted,
        currencyMismatchLines: flagCounts.currency_mismatch,
        invalidMpnLines: flagCounts.invalid_mpn,
        coveragePct: totalLines > 0 ? roundPct((quotedCount / totalLines) * 100) : 0,
        inStockCoveragePct: totalLines > 0 ? roundPct((inStockCount / totalLines) * 100) : 0,
        totalCost: roundedTotalCost,
        totalPerUnitCost: units > 0 ? roundMoney(roundedTotalCost / units) : 0,
        inStockTotalCost: roundedInStockTotalCost,
        inStockPerUnitCost: units > 0 ? roundMoney(roundedInStockTotalCost / units) : 0,
        outOfStockEstimatedCost: roundedOutOfStockEstimatedCost,
        localBaselineTotal: roundMoney(localBaselineTotal),
        currency: 'USD',
        flags: flagCounts,
    };

    return {
        ok: true,
        quotedAt: now ?? new Date().toISOString(),
        offline: isOffline,
        networkCalls,
        distributors: distributorStats,
        summary,
        lines: quotedLines,
    };
}

function parseCliArgs(argv) {
    const positionals = [];
    const flags = {};
    let endOfFlags = false;
    for (let i = 0; i < argv.length; i++) {
        const arg = String(argv[i]);
        if (endOfFlags || !arg.startsWith('-') || arg === '-') {
            positionals.push(arg);
            continue;
        }
        if (arg === '--') {
            endOfFlags = true;
            continue;
        }
        if (arg === '-h') {
            flags.help = true;
            continue;
        }
        if (!arg.startsWith('--'))
            throw usageError(`unknown option: ${arg}\n${BOM_USAGE}`);
        const eq = arg.indexOf('=');
        const name = eq >= 0 ? arg.slice(2, eq) : arg.slice(2);
        const inlineVal = eq >= 0 ? arg.slice(eq + 1) : undefined;
        if (BOOLEAN_FLAGS.has(name)) {
            flags[name] = inlineVal === undefined ? true : inlineVal !== 'false' && inlineVal !== '0';
            continue;
        }
        if (VALUED_FLAGS.has(name)) {
            if (inlineVal !== undefined)
                flags[name] = inlineVal;
            else if (i + 1 < argv.length)
                flags[name] = String(argv[++i]);
            else
                throw usageError(`option --${name} requires a value\n${BOM_USAGE}`);
            continue;
        }
        throw usageError(`unknown option: --${name}\n${BOM_USAGE}`);
    }
    return { positionals, flags };
}

function formatHumanSummary(result) {
    const s = result.summary;
    const mode = result.offline ? 'offline' : 'live';
    const lines = [
        `BOM Quote (${mode}, units=${s.units}): ${s.quotedLines}/${s.totalLines} quoted (${s.coveragePct}%), total $${s.totalCost.toFixed(4)} ${s.currency} ($${s.totalPerUnitCost.toFixed(4)}/unit)`,
        `Stock: ${s.inStockLines} in-stock ($${s.inStockTotalCost.toFixed(4)}), ${s.insufficientStockLines} insufficient_stock, ${s.outOfStockLines} out_of_stock (oos/shortfall est. $${s.outOfStockEstimatedCost.toFixed(4)}), ${s.unquotedLines} unquoted`,
    ];
    for (const item of result.lines) {
        const label = item.mpn ?? item.lcsc ?? `line-${item.line}`;
        let price = 'unquoted';
        if (item.bestQuote) {
            const orderQty = item.bestQuote.orderQty ?? item.requiredQty;
            const qtyLabel = orderQty > item.requiredQty
                ? `${orderQty} (moq ${item.bestQuote.moq ?? orderQty}, req ${item.requiredQty})`
                : `${orderQty}`;
            price = `${item.bestQuote.distributor} $${item.bestQuote.unitPrice.toFixed(4)} x ${qtyLabel} = $${item.bestQuote.extendedPrice.toFixed(4)}`;
        }
        const flagSuffix = item.flags.length > 0 ? ` [${item.flags.join(', ')}]` : '';
        lines.push(`  ${label}: ${price}${flagSuffix}`);
    }
    return `${lines.join('\n')}\n`;
}

function formatHumanError(out) {
    return `Failed to quote BOM (${out.code ?? 'error'}): ${out.error ?? 'unknown error'}\n`;
}

function emit(write, asJson, payload, formatHuman) {
    if (asJson)
        write(`${JSON.stringify(payload, null, 2)}\n`);
    else
        write(formatHuman(payload));
    return payload;
}

/**
 * `commandagi bom` CLI handler.
 *
 * Supports:
 *   commandagi bom quote --file <bom.csv> [--units <n>] [--limit <n>] [--offline] [--json]
 */
export async function bomCli(argv = [], opts = {}) {
    const {
        write = defaultWrite,
        setExitCode = defaultSetExitCode,
        fetchImpl,
        env,
        envFile,
        cwd,
        now,
    } = opts;

    const { positionals, flags } = parseCliArgs(argv);
    const asJson = Boolean(flags.json);
    const sub = positionals[0];

    if (flags.help || !sub || sub === 'help') {
        const out = { ok: true, usage: BOM_USAGE };
        return emit(write, asJson, out, () => `${BOM_USAGE}\n`);
    }

    if (sub !== 'quote')
        throw usageError(`unknown bom command "${sub}" (expected: quote)\n${BOM_USAGE}`);

    const hasFileFlag = typeof flags.file === 'string' && flags.file.trim().length > 0;
    if (positionals.length > 2)
        throw usageError(`unexpected argument "${positionals[2]}"\n${BOM_USAGE}`);
    if (hasFileFlag && positionals.length > 1)
        throw usageError(`unexpected argument "${positionals[1]}" (already specified --file)\n${BOM_USAGE}`);

    const rawFile = hasFileFlag ? flags.file.trim() : (typeof positionals[1] === 'string' ? positionals[1].trim() : '');
    if (!rawFile)
        throw usageError(`bom quote requires --file <bom.csv> or positional <bom.csv>\n${BOM_USAGE}`);

    let units = 1;
    if (flags.units !== undefined) {
        units = Number(flags.units);
        if (!Number.isFinite(units) || units <= 0)
            throw usageError(`--units must be a positive number, got "${flags.units}"`);
    }

    let limit;
    if (flags.limit !== undefined) {
        limit = Number(flags.limit);
        if (!Number.isInteger(limit) || limit < 0)
            throw usageError(`--limit must be a non-negative integer, got "${flags.limit}"`);
    }

    let timeoutMs = DEFAULT_TIMEOUT_MS;
    if (flags['timeout-ms'] !== undefined) {
        timeoutMs = Number(flags['timeout-ms']);
        if (!Number.isInteger(timeoutMs) || timeoutMs <= 0)
            throw usageError(`--timeout-ms must be a positive integer, got "${flags['timeout-ms']}"`);
    }

    const fail = (code, error) => {
        setExitCode(2);
        return emit(write, asJson, { ok: false, code, error }, formatHumanError);
    };

    const filePath = path.resolve(rawFile);
    let csvText;
    try {
        csvText = await readFile(filePath, 'utf8');
    }
    catch (err) {
        return fail('read_error', err?.message ?? `failed to read "${rawFile}"`);
    }

    let parsedLines;
    try {
        parsedLines = parseBomCsv(csvText);
    }
    catch (err) {
        return fail(err?.code ?? 'invalid_csv', err?.message ?? String(err));
    }

    if (parsedLines.length === 0)
        return fail('empty_bom', `no valid BOM rows found in "${rawFile}"`);

    const result = await quoteBomLines(parsedLines, {
        units,
        ...(limit !== undefined ? { limit } : {}),
        offline: Boolean(flags.offline || flags['dry-run']),
        timeoutMs,
        ...(fetchImpl !== undefined ? { fetchImpl } : {}),
        ...(env !== undefined ? { env } : {}),
        ...(envFile !== undefined ? { envFile } : {}),
        ...(cwd !== undefined ? { cwd } : {}),
        ...(now !== undefined ? { now } : {}),
    });

    const out = { ...result, file: filePath };
    return emit(write, asJson, out, formatHumanSummary);
}
