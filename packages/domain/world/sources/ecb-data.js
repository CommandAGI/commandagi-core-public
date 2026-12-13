import { daysBefore } from './text.js';
import { checkKey, sdmxRecords } from './sdmx.js';

const API = 'https://data-api.ecb.europa.eu/service/data';

/**
 * The ECB Data Portal's SDMX REST API (keyless), as SDMX-CSV (`format=csvdata`): one dataflow and one key a source
 * (`flow: "FM", key: "D.U2.EUR.4F.KR.DFR+MRR_FR+MLFR.LEV"`: the three key rates). Key rates (FM), money (BSI: M3),
 * exchange rates (EXR), the Eurosystem's balance sheet (ILM) and national accounts (MNA) are each a flow. A read asks
 * for the periods from 400 days before `since`, so a revision of the last year is a new record (key
 * `<flow>.<key>:<period>:<value>`). The euro area HICP is Eurostat's (adapter `eurostat`): the ECB's ICP copy stopped
 * in December 2025.
 */
export default {
    id: 'ecb-data',
    describe: 'ECB Data Portal SDMX REST (keyless): key rates, money, exchange rates, the Eurosystem balance sheet, national accounts',
    terms: 'ecb',
    classes: ['ecb.observation'],
    needs: [],
    optional: [],
    minEvery: '1h',
    start: '400d',
    params: { flow: 'string', key: 'string' },
    requests({ flow, key }, { since } = {}) {
        if (!/^[A-Z0-9_]+$/.test(flow ?? '')) throw new Error(`ecb-data: flow is a dataflow id (FM, BSI, EXR), not ${JSON.stringify(flow)}`);
        checkKey('ecb-data', key);
        const window = since ? `startPeriod=${daysBefore(since, 400)}` : 'lastNObservations=400';
        return [{ url: `${API}/${flow}/${key}?${window}&format=csvdata`, headers: { accept: 'text/csv' } }];
    },
    parse({ flow, key }, responses) {
        return responses.flatMap(response => sdmxRecords({ id: 'ecb-data', cls: 'ecb.observation', scheme: 'ecb', flow, dims: checkKey('ecb-data', key), response }));
    },
};
