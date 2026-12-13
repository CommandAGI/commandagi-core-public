// THE LINES OF A KERNEL'S ANSWER, BODY BY BODY (docs/local-platform.md § body by body): what the platform's door and
// the local host do to a place's lines as they pass them on. Pure: no network.
const plain = o => !!o && typeof o === 'object' && !Array.isArray(o);

/**
 * One line of an answer streamed body by body (an observe asked `delivery: "chunks"`: docs/local-platform.md § body by
 * body) as `callKernel` (./kernels.js) gives a whole answer: the stream's `end` line names where it ran as `ran` does
 * (`{ kernel, build, place }`, the build the line names). Every other line is as it came.
 */
export function placedLine(line, kernel, place) {
    if (!line.includes('"end"'))
        return line;
    let chunk;
    try {
        chunk = JSON.parse(line);
    }
    catch {
        return line;
    }
    if (!plain(chunk) || chunk.kind !== 'end')
        return line;
    const build = plain(chunk.ran) && typeof chunk.ran.build === 'string' ? chunk.ran.build : null;
    return JSON.stringify({ ...chunk, ran: { kernel, build, place } });
}
