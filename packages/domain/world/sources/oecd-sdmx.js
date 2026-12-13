import { daysBefore } from './text.js';
import { checkKey, sdmxRecords } from './sdmx.js';

const API = 'https://sdmx.oecd.org/public/rest/data';

/**
 * The OECD Data Explorer's SDMX REST API (keyless), as SDMX-CSV (`format=csvfile`): one dataflow and one key a source.
 * `flow` is the full reference `<agency>,<dataflow>,<version>` (`OECD.SDD.STES,DSD_STES@DF_CLI,4.1`: the composite
 * leading indicators); a record's series is the dataflow's own id and the key (`DF_CLI.USA.M.LI...AA...H`). The
 * periods from 400 days before `since`.
 */
export default {
    id: 'oecd-sdmx',
    describe: 'OECD Data Explorer SDMX REST (keyless): composite leading indicators, prices, rates, any dataflow by key',
    terms: 'oecd',
    classes: ['oecd.observation'],
    needs: [],
    optional: [],
    minEvery: '1h',
    start: '400d',
    params: { flow: 'string', key: 'string' },
    requests({ flow, key }, { since } = {}) {
        if (!/^[A-Z0-9._]+,[A-Za-z0-9_@]+,[0-9.]+$/.test(flow ?? '')) throw new Error(`oecd-sdmx: flow is <agency>,<dataflow>,<version>, not ${JSON.stringify(flow)}`);
        checkKey('oecd-sdmx', key);
        const window = since ? `startPeriod=${daysBefore(since, 400)}` : 'lastNObservations=13';
        // The server answers HTTP 500 to `accept-language: *` (what Node's fetch sends): a language is named.
        return [{ url: `${API}/${flow}/${key}?${window}&format=csvfile`, headers: { accept: 'application/vnd.sdmx.data+csv', 'accept-language': 'en' } }];
    },
    parse({ flow, key }, responses) {
        const short = flow.split(',')[1].split('@').pop();
        return responses.flatMap(response => sdmxRecords({ id: 'oecd-sdmx', cls: 'oecd.observation', scheme: 'oecd', flow: short, dims: checkKey('oecd-sdmx', key), response }));
    },
};
