import { bodyOf, decodeEntities, pathOf, DAY_CLOCK } from './text.js';

const SITE = 'https://www.pbc.gov.cn';
/** The English site's press releases: an index of years, each year a list page. */
const PRESS = `${SITE}/en/3688110/3688172/index.html`;

/**
 * The People's Bank of China's English press releases (keyless HTML): the index names each year's list page, newest
 * first; `more` reads the newest year's list. Each item is one `pboc.release` (key its address, `at` the day the list
 * prints). The PBoC's robots.txt disallows every reader but Baidu's, so no script reads it: the source is written and
 * commented out (`entities/central-banks/pboc`). Does not cover: the release's text, the Chinese site, the statistical
 * releases' tables.
 */
export default {
    id: 'pboc',
    describe: "People's Bank of China English press releases (HTML list pages); its robots.txt disallows readers but Baidu's",
    terms: 'pboc',
    classes: ['pboc.release'],
    needs: [],
    optional: [],
    minEvery: '1h',
    params: {},
    requests() {
        return [{ url: PRESS, headers: { accept: 'text/html' } }];
    },
    more(_params, responses) {
        const index = responses[0];
        if (responses.length > 1 || !index || index.status < 200 || index.status > 299) return [];
        const year = /href="(\/en\/3688110\/3688172\/[^"]+\/index\.html)"[^>]*>\s*20\d\d\s*</.exec(index.text ?? '');
        return year ? [{ url: `${SITE}${year[1]}`, headers: { accept: 'text/html' } }] : [];
    },
    parse(_params, responses) {
        const records = [];
        bodyOf(responses[0]);
        const lists = responses.slice(1);
        if (!lists.length) throw new Error(`pboc: ${pathOf(PRESS)} names no year's list`);
        for (const response of lists) {
            const html = bodyOf(response);
            for (const m of html.matchAll(/<span class="prhhdata">\s*(\d{4}-\d{2}-\d{2})\s*<\/span>\s*<a href="([^"]+)"[^>]*\stitle="([^"]+)"/g)) {
                const url = new URL(m[2], SITE).href, title = decodeEntities(m[3]).trim();
                records.push({ key: url, class: 'pboc.release', at: m[1], title: `PBoC: ${title}`, about: 'central-bank:pboc', data: { url, headline: title, date: m[1], kind: 'press' }, quality: { clock: DAY_CLOCK } });
            }
        }
        return records;
    },
};
