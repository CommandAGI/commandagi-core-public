/** Types for attribution.js, the notices FRED and the Census Bureau require (docs/statistics.md § notices). */
export interface Notice { term: string; notice: string; attribution: string; holder: string; url: string }
export interface Owner { series: string; owner: string; credit: string }
export interface Attribution { notices: Notice[]; owners?: Owner[] }
export declare function termOfSeries(series: string): string | null;
export declare function attributionOfSeries(series: Iterable<string>): Attribution | null;
export declare function mergeAttributions(list: (Attribution | null | undefined)[]): Attribution | null;
export declare function seriesOfRows(rows: { series?: string }[]): Set<string>;
export declare function seriesOfText(text: string): Set<string>;
export declare function attributionOfText(text: string): Attribution | null;
export declare function noticeProblems(markdown: string, texts: string[]): string[];
