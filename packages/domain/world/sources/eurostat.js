import { daysBefore } from './text.js';
import { checkKey, sdmxRecords } from './sdmx.js';

const API = 'https://ec.europa.eu/eurostat/api/dissemination/sdmx/2.1/data';

/**
 * Eurostat's dissemination API (keyless), SDMX 2.1 as SDMX-CSV: one dataset and one key a source (`dataset:
 * "prc_hicp_minr", key: "M.RCH_A.TOTAL.EA+DE"`: HICP inflation, ECOICOP 2, since February 2026). The periods from 400
 * days before `since`. Eurostat's flags give the status: `p` provisional, `e` estimated (a flash estimate), `f`
 * forecast; `b` (a break) and the others stay in `data.obsStatus`. The euro area's code follows its members: `EA`
 * (changing composition) in HICP, `EA21` (with Bulgaria, 2026) in the national accounts and the labour force survey.
 */
export default {
    id: 'eurostat',
    describe: 'Eurostat dissemination API (SDMX-CSV, keyless): HICP, national accounts, unemployment, any dataset by key',
    terms: 'eurostat',
    classes: ['eurostat.observation'],
    needs: [],
    optional: [],
    minEvery: '1h',
    start: '400d',
    params: { dataset: 'string', key: 'string' },
    requests({ dataset, key }, { since } = {}) {
        if (!/^[a-z0-9_]+$/.test(dataset ?? '')) throw new Error(`eurostat: dataset is a dataset code (prc_hicp_minr), not ${JSON.stringify(dataset)}`);
        checkKey('eurostat', key);
        const window = since ? `startPeriod=${daysBefore(since, 400)}` : 'lastNObservations=13';
        return [{ url: `${API}/${dataset}/${key}?format=SDMX-CSV&${window}`, headers: { accept: 'application/vnd.sdmx.data+csv' } }];
    },
    parse({ dataset, key }, responses) {
        return responses.flatMap(response => sdmxRecords({ id: 'eurostat', cls: 'eurostat.observation', scheme: 'eurostat', flow: dataset, dims: checkKey('eurostat', key), response }));
    },
};
