"use client";
/**
 * Refreshes a pane when the project's files change on disk (docs/next.md §2, wave F `pim`), e.g. an agent writes an
 * `.ics`. The host's watch (local-host/watch.mjs, `files.watch`) names the paths; the page runs again, as after its own
 * write. Renders nothing. A source with no watch (a browser folder, a hosted project) does not refresh until reopened.
 */
import { useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';

/** `match(path) → bool` selects the files the page draws. A burst too big to name (`more`) always refreshes. */
export function FilesWatch({ files, match, delayMs = 150 }) {
    const router = useRouter();
    const timer = useRef(null);
    useEffect(() => {
        if (typeof files?.watch !== 'function')
            return undefined;
        const stop = files.watch(({ paths = [], more = false }) => {
            if (!more && match && !paths.some(p => match(p)))
                return;
            clearTimeout(timer.current);
            timer.current = setTimeout(() => router.refresh(), delayMs);
        });
        return () => { stop?.(); clearTimeout(timer.current); };
    }, [files]);
    return null;
}
