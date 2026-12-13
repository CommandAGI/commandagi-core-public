/**
 * The frames half of a capture session (capture/index.mjs): what a 'frames' source hands its caller. A source pushes
 * each JPEG with the time it stands for; the caller takes them with frames(onFrame). Frames that come before the
 * caller listens wait (at most `hold`), so the first frame is never lost and `firstFrameMs` is the first frame's own
 * time, not the moment someone started to listen.
 */
import { jpegSize } from '../../../domain/world/mjpeg.js';

export function frameFeed({ hold = 64 } = {}) {
    let listener = null, size = null, first = null, count = 0, error = null;
    const waiting = [];
    return {
        get size() { return size; },
        get firstFrameMs() { return first; },
        get count() { return count; },
        get error() { return error; },
        /** One captured JPEG at epoch ms `t`. A frame that is not a JPEG is refused: the source is broken. */
        push(jpeg, t) {
            const s = jpegSize(jpeg);
            if (!s)
                throw Error('the capture tool gave a frame that is not a JPEG');
            size ??= s;
            first ??= t;
            count++;
            const frame = { jpeg, t };
            if (listener)
                listener(frame);
            else {
                waiting.push(frame);
                if (waiting.length > hold)
                    waiting.shift();
            }
        },
        listen(onFrame) {
            listener = onFrame;
            for (const f of waiting.splice(0))
                onFrame(f);
        },
        fail(e) { error ??= e; },
        /** What close() answers for a frames source. */
        result(extra = {}) {
            const problem = error ?? (count ? null : Error('no frame was captured'));
            return { status: problem ? 'interrupted' : 'complete', firstFrameMs: first, ...(problem ? { error: problem.message } : {}), ...extra };
        }
    };
}
