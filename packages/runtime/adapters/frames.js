/**
 * Frames from a host driver (a CDP screencast, a screenshot, any driver that yields base64 JPEG or PNG images) drawn
 * onto one canvas, which the page shows and can record like a camera through canvas.captureStream (streams.js
 * recordMedia). The canvas takes the first frame's size and keeps it, so a recording never changes resolution. It fits
 * a later frame of another size into that size. Frames that arrive while one decodes replace each other (the newest
 * wins). Browsers only.
 */
const bytesOf = b64 => Uint8Array.from(atob(b64), c => c.charCodeAt(0));
export function frameSink({ fps = 15, width = 1280, height = 800 } = {}) {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const g = canvas.getContext('2d');
    g.fillStyle = '#000';
    g.fillRect(0, 0, width, height);
    let sized = false, decoding = false, next = null, last = null, count = 0;
    const listeners = new Set();
    async function draw(frame) {
        if (decoding) {
            next = frame;
            return;
        }
        decoding = true;
        try {
            const bmp = await createImageBitmap(new Blob([bytesOf(frame.data)], { type: frame.format === 'png' ? 'image/png' : 'image/jpeg' }));
            if (!sized) {
                canvas.width = bmp.width;
                canvas.height = bmp.height;
                sized = true;
            }
            const s = Math.min(canvas.width / bmp.width, canvas.height / bmp.height), w = bmp.width * s, hh = bmp.height * s;
            g.fillStyle = '#000';
            g.fillRect(0, 0, canvas.width, canvas.height);
            g.drawImage(bmp, (canvas.width - w) / 2, (canvas.height - hh) / 2, w, hh);
            bmp.close?.();
            last = { width: frame.width || bmp.width, height: frame.height || bmp.height, t: frame.t, still: !!frame.still };
            count++;
            for (const f of listeners)
                f(last);
        }
        catch (e) {
            console.warn('frame', e);
        }
        finally {
            decoding = false;
            if (next) {
                const f = next;
                next = null;
                void draw(f);
            }
        }
    }
    return {
        canvas,
        draw,
        /** The last drawn frame's source size ({ width, height } in the device's own units, e.g. tab CSS pixels). */
        get last() { return last; },
        get count() { return count; },
        subscribe(f) { listeners.add(f); return () => listeners.delete(f); },
        /** A MediaStream of the canvas, for recordMedia and <video>. */
        stream: () => canvas.captureStream(fps),
        /** A pointer event on the canvas → the frame's source coordinates (null before the first frame). */
        toSource(ev) {
            if (!last)
                return null;
            const r = canvas.getBoundingClientRect();
            return { x: Math.round((ev.clientX - r.left) / r.width * last.width), y: Math.round((ev.clientY - r.top) / r.height * last.height) };
        }
    };
}
