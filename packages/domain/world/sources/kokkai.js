import { json, daysBefore, DAY_CLOCK } from './text.js';

/**
 * Japan's Diet: the minutes of its meetings through the National Diet Library's Kokkai Kaigiroku API (`meeting_list`,
 * keyless), one record per meeting with its speakers (no speech text). A read asks for the house's meetings held from
 * 30 days before `since` (the adapter's `start` makes a first read's `since` a day ago). Minutes are
 * published days to weeks after a meeting, so a meeting arrives late and once.
 */
export default {
    id: 'kokkai',
    describe: "Japan's National Diet: meeting minutes with their speakers (NDL Kokkai Kaigiroku API meeting_list), keyless",
    classes: ['legislature.meeting'],
    terms: 'kokkai',
    needs: [],
    optional: [],
    minEvery: '6h',
    start: '1d',
    params: { house: ['衆議院', '参議院', '両院'] },
    requests({ house }, { since } = {}) {
        // Without `from` the API answers a house's meetings in its own order, not the newest first.
        const from = daysBefore(since, 30);
        const query = new URLSearchParams({ ...(from ? { from } : {}), nameOfHouse: house, maximumRecords: '100', recordPacking: 'json' });
        return [{ url: `https://kokkai.ndl.go.jp/api/meeting_list?${query}`, headers: { accept: 'application/json' } }];
    },
    parse(_params, responses) {
        const out = [];
        for (const response of responses) {
            const body = json(response);
            if (body.message) throw new Error(`kokkai: ${String(body.message).slice(0, 200)}`);
            for (const m of body.meetingRecord ?? []) {
                if (!m.issueID || !/^\d{4}-\d{2}-\d{2}$/.test(m.date ?? '')) continue;
                const speakers = [...new Set((m.speechRecord ?? []).map(s => s.speaker).filter(s => s && s !== '会議録情報'))];
                out.push({
                    key: m.issueID,
                    class: 'legislature.meeting',
                    at: m.date,
                    title: `${m.nameOfHouse} ${m.nameOfMeeting} ${m.issue} (第${m.session}回国会, ${m.date})`,
                    about: `legislature:JP:${m.nameOfHouse === '衆議院' ? 'representatives' : m.nameOfHouse === '参議院' ? 'councillors' : 'joint'}`,
                    data: {
                        legislature: 'JP', house: m.nameOfHouse, id: m.issueID, name: m.nameOfMeeting, session: m.session ?? null, issue: m.issue ?? null,
                        date: m.date, speakers, speeches: (m.speechRecord ?? []).filter(s => s.speaker !== '会議録情報').length, url: m.meetingURL ?? null,
                    },
                    quality: { clock: DAY_CLOCK },
                });
            }
        }
        return out;
    },
};
