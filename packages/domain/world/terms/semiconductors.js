/** The terms of the semiconductor sources (docs/records.md § 5; adapter `twse-revenue`). Read on 2026-10-13. */
export default {
    twse: {
        holder: 'Taiwan Stock Exchange Corporation (TWSE)',
        attribution: 'Source: Taiwan Stock Exchange (TWSE OpenAPI), Open Government Data License, version 1.0',
        redistribute: 'attribution',
        commercial: 'yes',
        thirdParty: 'the figures are the listed companies\' own reports, unaudited',
        url: 'https://data.gov.tw/license',
        source: 'read 2026-10-13: the OpenAPI (openapi.twse.com.tw, swagger info) names its terms of use (https://www.twse.com.tw/zh/page/terms/use.html) and the Open Government Data License (https://data.gov.tw/license), which allows commercial use with attribution. The site terms § 8 restrict reuse "但臺灣證券交易所已授權「政府資料開放平臺」提供公眾使用之本網站資料，不在此限" (data TWSE released through the government open data platform is excepted) and ask that a source be named; § 6 forbids downloads by crawlers "非依臺灣證券交易所同意之方式" (other than by a way TWSE agrees to): the OpenAPI is that way ("歡迎各位介接使用", you are welcome to connect to it).',
    },
};
