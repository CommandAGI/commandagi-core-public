/**
 * THE NAMES A PERSON READS FOR A CARRIER'S SERVICE CODES (docs/shipping.md § service names): data, read by
 * `serviceNameOf` in ../shipping.js. A code no table names reads "<carrier> <code>".
 *
 * `easypost`: EasyPost's own service codes (a rate's `service`), by the interface's carrier id. The names are EasyPost's
 * `human_readable` from its carrier metadata (GET /v2/metadata/carriers?types=service_levels, read 2026-11-04 with
 * CommandAGI's production key; the answer for these carriers is tests/workbench/fixtures/shipping/easypost/
 * carrier-metadata.response.json), with the registered-mark signs dropped. Where EasyPost gives no name or a wrong one,
 * the name is the carrier's own, and `CORRECTED` says from where; the test holds every other name to the metadata.
 */
export const CARRIER_NAMES = Object.freeze({ usps: 'USPS', ups: 'UPS', fedex: 'FedEx', 'dhl-express': 'DHL Express' });

export const SOURCES = Object.freeze({
    'easypost-metadata': { name: 'EasyPost carrier metadata (service levels)', url: 'https://docs.easypost.com/docs/carrier-metadata', read: '2026-11-04' },
    'ups-rating': { name: 'UPS Rating API, service codes (as ./ups.js names them)', url: 'https://developer.ups.com/api/reference/rating' },
    'ups-ground-saver': { name: 'UPS Ground Saver', url: 'https://www.ups.com/us/en/support/shipping-support/shipping-costs-rates/ups-ground-saver', read: '2026-11-04' },
    'fedex-rate': { name: 'FedEx Rate API, its documented response (the service INTERNATIONAL_PRIORITY, FedEx International Priority, which EasyPost codes FEDEX_INTERNATIONAL_PRIORITY)', url: 'https://developer.fedex.com/api/en-us/catalog/rate/v1/docs.html' },
    'dhl-products': { name: 'MyDHL API 3.4.1, product names (EasyPost gives none for DHL Express)', url: 'https://developer.dhl.com/api-reference/dhl-express-mydhl-api' },
});

/** Codes whose name is not EasyPost's metadata name: why, and the source of the name used. */
export const CORRECTED = Object.freeze({
    'ups/UPSGroundsaverGreaterThan1lb': { source: 'ups-ground-saver', why: 'EasyPost writes "UPS Ground Saver (Greater than 1 lb)"; the weight is EasyPost\'s split of one UPS service' },
    'ups/UPSGroundsaverLessThan1lb': { source: 'ups-ground-saver', why: 'not in the metadata, though EasyPost rates it' },
    'ups/2ndDayAirAM': { source: 'ups-rating', why: 'the metadata gives no name' },
    'fedex/SMART_POST': { source: 'easypost-metadata', why: 'EasyPost writes "FedEx Ground Economy (formerly FedEx SmartPost)"; a person reads the service\'s name, not its history' },
    'fedex/FEDEX_INTERNATIONAL_PRIORITY': { source: 'fedex-rate', why: 'EasyPost writes "FedEx International (First)", the name of another service' },
    ...Object.fromEntries(['ExpressWorldwide', 'ExpressWorldwideNonDoc', 'ExpressWorldwideB2C', 'ExpressWorldwideB2CNonDoc', 'Express900', 'Express900NonDoc', 'Express1030', 'Express1030NonDoc', 'Express1200', 'Express1200NonDoc', 'EconomySelect', 'EconomySelectNonDoc', 'ExpressEasy', 'ExpressEasyNonDoc', 'ExpressEnvelope', 'DomesticExpress', 'DomesticExpress1030', 'DomesticExpress1200', 'DomesticEconomySelect', 'EuroPack', 'EuropackNonDoc', 'SameDay'].map(c => [`dhl-express/${c}`, { source: 'dhl-products', why: 'the metadata gives no name' }])),
});

export const EASYPOST = Object.freeze({
    usps: Object.freeze({
        First: 'First-Class Mail', Priority: 'Priority Mail', Express: 'Priority Mail Express', GroundAdvantage: 'USPS Ground Advantage',
        LibraryMail: 'Library Mail', MediaMail: 'Media Mail', FirstClassMailInternational: 'First-Class Mail International',
        FirstClassPackageInternationalService: 'First-Class Package International Service', PriorityMailInternational: 'Priority Mail International',
        ExpressMailInternational: 'Priority Mail Express International',
    }),
    ups: Object.freeze({
        Ground: 'UPS Ground', UPSGroundsaverGreaterThan1lb: 'UPS Ground Saver', UPSGroundsaverLessThan1lb: 'UPS Ground Saver',
        UPSStandard: 'UPS Standard', UPSSaver: 'UPS Worldwide Saver', Express: 'UPS Worldwide Express', ExpressPlus: 'UPS Worldwide Express Plus',
        Expedited: 'UPS Worldwide Expedited', NextDayAir: 'UPS Next Day Air', NextDayAirSaver: 'UPS Next Day Air Saver',
        NextDayAirEarlyAM: 'UPS Next Day Air A.M.', '2ndDayAir': 'UPS 2nd Day Air', '2ndDayAirAM': 'UPS 2nd Day Air A.M.', '3DaySelect': 'UPS 3-Day Select',
    }),
    fedex: Object.freeze({
        FEDEX_2_DAY: 'FedEx 2 Day', FEDEX_2_DAY_AM: 'FedEx 2 Day (AM)', FEDEX_EXPRESS_SAVER: 'FedEx Express Saver', FEDEX_GROUND: 'FedEx Ground',
        FEDEX_INTERNATIONAL_CONNECT_PLUS: 'FedEx International (Connect Plus)', FIRST_OVERNIGHT: 'FedEx First (Overnight)',
        GROUND_HOME_DELIVERY: 'FedEx Ground (Home Delivery)', INTERNATIONAL_ECONOMY: 'FedEx International (Economy)',
        INTERNATIONAL_FIRST: 'FedEx International First', FEDEX_INTERNATIONAL_PRIORITY: 'FedEx International Priority',
        PRIORITY_OVERNIGHT: 'FedEx Priority Overnight',
        SMART_POST: 'FedEx Ground Economy', STANDARD_OVERNIGHT: 'FedEx Standard Overnight',
    }),
    'dhl-express': Object.freeze({
        ExpressWorldwide: 'DHL Express Worldwide', ExpressWorldwideNonDoc: 'DHL Express Worldwide', ExpressWorldwideB2C: 'DHL Express Worldwide B2C',
        ExpressWorldwideB2CNonDoc: 'DHL Express Worldwide B2C', Express900: 'DHL Express 9:00', Express900NonDoc: 'DHL Express 9:00',
        Express1030: 'DHL Express 10:30', Express1030NonDoc: 'DHL Express 10:30', Express1200: 'DHL Express 12:00', Express1200NonDoc: 'DHL Express 12:00',
        EconomySelect: 'DHL Economy Select', EconomySelectNonDoc: 'DHL Economy Select', ExpressEasy: 'DHL Express Easy', ExpressEasyNonDoc: 'DHL Express Easy',
        ExpressEnvelope: 'DHL Express Envelope', DomesticExpress: 'DHL Domestic Express', DomesticExpress1030: 'DHL Domestic Express 10:30',
        DomesticExpress1200: 'DHL Domestic Express 12:00', DomesticEconomySelect: 'DHL Domestic Economy Select', EuroPack: 'DHL Europack',
        EuropackNonDoc: 'DHL Europack', SameDay: 'DHL Same Day',
    }),
});
