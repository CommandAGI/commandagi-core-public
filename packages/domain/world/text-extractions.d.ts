/** Text extraction records retain evidence/locators independently of media retention. Pure normalization, no I/O. */
export interface TextExtractionContext {
    input_ref: string;
    content_ref?: string | null;
    input_fingerprint?: string | null;
    observed_at: string;
    method: string;
    language?: string | null;
    extractor?: { name: string; model: string | null } | null;
    rights?: { license?: string | null; redistribution?: 'unknown' | 'permitted' | 'restricted'; source_ref?: string | null };
    retention?: { text?: 'retained'; source_media?: 'not-retained' | 'retained' | 'unknown' };
    coverage?: { state?: 'partial' | 'complete'; scope?: string; omissions?: string[] };
    terms?: string[];
}
export interface TextLocator {
    start_ms?: number | null; end_ms?: number | null;
    page?: number | null;
    region?: { x: number; y: number; width: number; height: number; unit: 'normalized' | 'pixel' } | null;
    /** UTF-16 offsets in the supplied text, so JS slice(start,end) retrieves the original segment. */
    char_start?: number | null; char_end?: number | null;
}
export interface TextSegment { text: string; locator?: TextLocator; confidence?: number | null }
export interface TextExtractionRecord {
    key: string; class: 'text.extracted'; at: string; about: string; title: string;
    data: {
        text: string; input_ref: string; content_ref: string | null; input_fingerprint: string | null; observed_at: string; method: string;
        language: string | null; extractor: { name: string; model: string | null } | null;
        locator: Required<TextLocator>; confidence: number | null;
        rights: { license: string | null; redistribution: 'unknown' | 'permitted' | 'restricted'; source_ref: string | null };
        retention: { text: 'retained'; source_media: 'not-retained' | 'retained' | 'unknown' };
        coverage: { state: 'partial' | 'complete'; scope: string; omissions: string[] }; segment: number;
    };
    terms: string[]; quality: { assertion: 'reported'; confidence?: number };
    provenance: { source: string; url: string; via: string; reader: string; fetchedAt: string };
}
export declare const TEXT_EXTRACTION_LIMITS: Readonly<{ inputBytes: number; outputBytes: number; segments: number; segmentBytes: number }>;
export declare function isTextSourceRef(value: unknown): boolean;
export declare function textExtraction(context: TextExtractionContext): Required<TextExtractionContext>;
export declare function extractText(context: TextExtractionContext, segments: TextSegment[]): TextExtractionRecord[];
export declare function extractCaptions(text: string, format: 'vtt' | 'srt', context: TextExtractionContext): TextExtractionRecord[];
export declare function extractPlainText(text: string, context: TextExtractionContext, locator?: Pick<TextLocator, 'page' | 'region'>): TextExtractionRecord[];
export declare function textExtractionDataProblems(data: unknown): string[];
