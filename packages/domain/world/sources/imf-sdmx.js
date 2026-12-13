import { daysBefore } from './text.js';
import { checkKey, sdmxRecords } from './sdmx.js';

const API = 'https://api.imf.org/external/sdmx/2.1/data';

/**
 * The IMF's SDMX 2.1 API (api.imf.org, keyless), as SDMX-CSV (asked by the Accept header): one dataflow and one key
 * a source. `flow` is `<agency>,<dataflow>` (`IMF.RES,WEO`: the World Economic Outlook; `IMF.STA,CPI`: consumer prices,
 * the successor of IFS's prices). The periods from about three years before `since`, so a WEO read holds the
 * outlook's projections too. A WEO year after the row's `LATEST_ACTUAL_ANNUAL_DATA` is a projection:
 * `quality.status: forecast`. A new WEO (April, October) that changes a year's value is a new record.
 */
export default {
    id: 'imf-sdmx',
    describe: 'IMF SDMX 2.1 API (keyless): the World Economic Outlook, IMF statistics datasets by key',
    terms: 'imf',
    classes: ['imf.observation'],
    needs: [],
    optional: [],
    minEvery: '6h',
    start: '400d',
    params: { flow: 'string', key: 'string' },
    requests({ flow, key }, { since } = {}) {
        if (!/^[A-Z0-9.]+,[A-Z0-9_]+$/.test(flow ?? '')) throw new Error(`imf-sdmx: flow is <agency>,<dataflow> (IMF.RES,WEO), not ${JSON.stringify(flow)}`);
        checkKey('imf-sdmx', key);
        const window = since ? `?startPeriod=${daysBefore(since, 1100).slice(0, 4)}` : '';
        return [{ url: `${API}/${flow}/${key}${window}`, headers: { accept: 'application/vnd.sdmx.data+csv;version=1.0.0' } }];
    },
    parse({ flow, key }, responses) {
        const statusOf = row => {
            // `2025`, or a fiscal year `FY2025/26` (India's): WEO files a fiscal year under the year it starts.
            const actual = /(\d{4})/.exec(row.LATEST_ACTUAL_ANNUAL_DATA ?? '')?.[1];
            return actual && /^\d{4}$/.test(row.TIME_PERIOD) && Number(row.TIME_PERIOD) > Number(actual) ? 'forecast' : null;
        };
        return responses.flatMap(response => sdmxRecords({ id: 'imf-sdmx', cls: 'imf.observation', scheme: 'imf', flow: flow.split(',')[1], dims: checkKey('imf-sdmx', key), response, statusOf }));
    },
};
