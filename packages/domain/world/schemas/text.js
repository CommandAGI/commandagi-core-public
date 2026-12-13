/** Content extracted to text from any source. The source locator and extraction evidence survive independently of media retention. */
const text = describe => ({ type: 'string', u: 'exact', semantic: 'text', describe });
const optional = describe => ({ type: 'string?', u: 'exact', semantic: 'text', describe });
export default {
    'text.extracted': {
        describe: 'One source-located segment of native text, captions, OCR or ASR; extraction does not establish the truth of the words or permission to publish them',
        subject: 'source:<file reference or upstream resource URL>',
        at: 'the explicitly supplied observation time, never a guessed publication or spoken time',
        key: 'text:<sha256 of source, fingerprint, observation, method and extracted segment>',
        fields: {
            text: text('the extracted plain text; consumers must display it as text, never executable HTML'),
            input_ref: text('the original file reference or credential-free HTTPS resource URL'),
            content_ref: optional('underlying media or document reference when the input is a caption/text artifact; not the input bytes whose fingerprint is recorded'),
            input_fingerprint: optional('source bytes/version fingerprint, or null when unavailable'),
            observed_at: { type: 'time', u: 'exact', semantic: 'time', describe: 'when this extraction was observed' },
            method: text('the supplied extraction method: native-text, caption, asr, ocr or another declared method'),
            language: optional('the supplied language tag; unknown stays null'),
            extractor: { type: 'object?', u: 'exact', describe: 'the supplied extractor { name, model }; unknown is null' },
            locator: { type: 'object', u: 'exact', describe: 'source locator: start_ms/end_ms, 1-based page, explicit region rectangle and UTF-16 char_start/char_end; unknown fields null' },
            confidence: { type: 'number?', u: 'exact', describe: 'extractor-supplied confidence 0–1, null when not supplied' },
            rights: { type: 'object', u: 'exact', describe: 'upstream license, evidence source_ref and redistribution decision, unknown by default; permitted needs license evidence and text format does not clear rights' },
            retention: { type: 'object', u: 'exact', describe: 'text retained; source_media retained, not-retained or unknown independently' },
            coverage: { type: 'object', u: 'exact', describe: 'partial/complete for an explicit scope, with omissions; never a claim of full source history' },
            segment: { type: 'integer', u: 'exact', semantic: 'count', describe: 'zero-based segment within this extraction' },
        },
        quality: { assertion: 'reported' },
    },
};
