/**
 * @commandagi/2d-core/image — surfaces, regions, tiles, and portable codecs.
 *
 * The layer that makes "what shape are these pixels" an explicit, checkable value instead of a
 * per-app convention. A `SurfaceDescriptor` names sample format, colour space, alpha convention,
 * storage location, extent, tiling and mips; every operator reads and writes through normalized float
 * accessors, so one implementation serves every format.
 */
export * from "./region.js";
export * from "./surface.js";
export * from "./ops.js";
export * from "./tile.js";
export * from "./codec/png.js";
// JPEG: BASELINE only, and it refuses everything else by name. A photograph imported into a document
// is a JPEG far more often than a PNG, so without this "the engine works headlessly" was only true of
// documents nobody had imported a photo into.
export * from "./codec/jpeg.js";
// And its encoder, so an export is one file wherever it is made (the editor, the Worker).
export * from "./codec/jpeg-encode.js";
// Lossless WebP, read and written: an export with alpha that is the same bytes in the editor and in the Worker.
// Lossy and animated WebP are refused by name.
export * from "./codec/webp.js";
// GIF: the first frame, which is what a placed picture shows.
export * from "./codec/gif.js";
// The decoders by what the bytes are: what a headless reader calls for a picture a document names.
export * from "./codec/decode.js";
