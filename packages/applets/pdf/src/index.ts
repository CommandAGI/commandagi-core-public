/**
 * THE PDF ENGINE (docs/creative-apps.md § pdf): read, render, comment, organize, fill and prepare forms, sign (a
 * picture of a signature, or a certificate), redact, protect, compress, compare, OCR and export a PDF, write a
 * watermark or background and page transitions, writing every edit into the .pdf itself; and build the PDF a
 * `.pdf.tsx` declares. Every operation takes a version (`Pdf`) and gives the next one; `PdfSession` keeps the history
 * for undo.
 */
export { openPdf, Pdf, PasswordError } from "./document.ts";
export type { Rect, Point, Rgb, PageInfo, TextItem, SearchHit, Bookmark, Attachment, Layer, Metadata, FieldInfo, FieldType, AnnotationInfo, SignatureInfo, OpenOptions } from "./document.ts";
export { configurePdfAssets, pdfjs } from "./pdfjs.ts";
export { edit, editPdf, type EditOptions, type SaveMode, type Protection, type Permissions } from "./edit.ts";
export { annotate, annotateMany, reply, updateAnnotation, deleteAnnotations, STAMP_NAMES, type AnnotationSpec, type AnnotationChange, type TextMarkup, type ReviewState } from "./annotate.ts";
export { reorderPages, movePages, rotatePages, deletePages, insertBlankPage, insertPagesFrom, extractPages, splitPdf, combinePdfs, parseRanges, splitByOf, type SplitBy, type SplitParams } from "./organize.ts";
export { setOutline, setPageLabels, setMetadata, attachFile, removeAttachments, type LabelRange, type MetadataChange } from "./structure.ts";
export { fillForm, addFields, moveField, removeFields, flattenForm, addRadioOptions, renameField, setFieldProperties, tabOrder, setTabOrder, type FieldValue, type NewField, type FieldProperties, type TabOrder } from "./forms.ts";
export { placeSignature, type SignatureMark } from "./fillsign.ts";
export { signWithCertificate, verifySignatures, selfSignedIdentity, identityFromP12, identityToP12, type Identity, type SignOptions, type SignatureCheck, type SignatureValidation, type TimestampSource } from "./certificate.ts";
export { readCrl, readOcsp, judgeRevocation, type Crl, type OcspResponse, type OcspSingle, type RevocationVerdict } from "./revocation.ts";
export { requestTimestamp, timestampRequest, tokenOfResponse, checkTimestamp, type TimestampCheck } from "./tsa.ts";
export { addValidationData, type ValidationOptions, type ValidationReport } from "./ltv.ts";
export { redact, textUnderMarks, type RedactionMark, type RedactOptions, type RedactionReport } from "./redact.ts";
export { protect, unprotect, rightsOf, protectionOf, type Rights, type ProtectParams } from "./protect.ts";
export { compress, type CompressOptions, type CompressReport } from "./optimize.ts";
export { compare, compareText, comparePages, wordsOf, diff, type Comparison, type TextChange, type PageDifference, type Word } from "./compare.ts";
export { ocr, recognize, type OcrOptions, type RecognizeParams, type OcrPage, type OcrWord } from "./ocr.ts";
export { exportImages, exportText, printReady, type PageImage, type ExportParams } from "./export.ts";
export { renderPage, renderPageCanvas, encodeCanvas, encodeRaster, decodeImage as decodeImageFile, type Raster } from "./raster.ts";
export { decodeImage as decodeImageXObject } from "./images.ts";
/** pdf-lib (the writer the engine edits with), for callers that build a PDF from nothing. */
export { PDFDocument as PdfLibDocument, PDFDict, PDFName, StandardFonts, rgb, degrees } from "@cantoo/pdf-lib";
export { PdfSession, type Step } from "./session.ts";
export { pageObjects, editText, transformObjects, deleteObjects, replaceImage, addImage, addText, type PageObject, type TextBlock, type ImageObject, type ObjectMove, type TextEdit, type TextReport, type Align } from "./objects.ts";
export { setHeaderFooter, removePagination, paginationOf, addBates, batesFiles, headerFooterOf, headerFooterParams, batesOf, batesParams, batesNumber, type HeaderFooter, type Band, type Bates, type BatesPosition, type HeaderFooterParams, type BatesParams } from "./pagination.ts";
export { setWatermark, watermarkOf, removeWatermark, watermarkSpec, watermarkParams, type Watermark, type WatermarkInfo, type WatermarkParams, type WatermarkPosition } from "./watermark.ts";
export { pageTransitions, setPageTransitions, transitionSpec, transitionPages, type PageTransition, type TransitionEffect, type TransitionParams } from "./transitions.ts";
export { Fonts, typesetter, standardWrites, type Setter, type Style, type Family, type Face } from "./unicode.ts";
export { buildPdf, specOfMark, markOfSpec, addMark, updateMark, removeMark, addReply, movePagesIn, removePagesIn, insertPagesIn, rotatePagesIn, setFill, setBookmarksIn, setMetaIn, setBandIn, setBatesIn, fieldMarkOf, renameFieldIn, addRadioOptionsIn, moveFieldIn, setFieldIn, orderFieldsIn, PAGE_SIZES, type PdfDoc, type PdfMark, type PdfPage, type PdfBookmark, type PdfReply, type BuildOptions, type Built } from "./code.ts";
export { applyOperations, type Operation, type OperationResult } from "./operations.ts";
export { scanHidden, removeHidden, repeatsOf, removeRepeats, HIDDEN_CATEGORIES, type HiddenCategory, type HiddenFound, type HiddenReport, type Repeat, type RepeatKind } from "./hidden.ts";
export { layerInfo, layerOrder, renameLayer, setLayerDefault, lockLayer, setLayerOrder, setLayerRadioGroups, deleteLayer, mergeLayer, setAnnotationLayer, type LayerInfo, type LayerOrderItem, type DeleteLayerParams, type MergeLayerParams } from "./layers.ts";
export { createPdf, type CreateParams } from "./organize.ts";
