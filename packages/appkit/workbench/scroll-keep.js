// A redraw builds every element again, and a new element starts at the top. keepScroll records the scroll of each
// scrolled element under a key that survives the rebuild, and the returned function puts it back.
// Key: the pane (data-pane) or the dock the element is in, then its data-scroll-key, else its path of tag.class[n].
const sig = el => el.localName + (el.classList?.[0] ? '.' + el.classList[0] : '');
const keyOf = (el, root) => {
    const parts = [];
    let at = el, anchor = '';
    while (at && at !== root) {
        if (at.dataset?.scrollKey) {
            parts.push('k:' + at.dataset.scrollKey);
            break;
        }
        const parent = at.parentElement, same = parent ? [...parent.children].filter(c => sig(c) === sig(at)) : [at];
        parts.push(sig(at) + '[' + same.indexOf(at) + ']');
        if (at.dataset?.pane) {
            anchor = 'pane:' + at.dataset.pane;
            parts.pop();
            break;
        }
        at = parent;
    }
    return anchor + '/' + parts.reverse().join('>');
};
/** Records the scroll of every scrolled element under `root`; returns restore(root), or null when nothing is scrolled. */
export function keepScroll(root) {
    const seen = new Map();
    for (const el of root.querySelectorAll('*'))
        if (el.scrollTop > 0 || el.scrollLeft > 0)
            seen.set(keyOf(el, root), { top: el.scrollTop, left: el.scrollLeft });
    if (!seen.size)
        return null;
    return (to = root) => {
        for (const el of to.querySelectorAll('*')) {
            const at = seen.get(keyOf(el, to));
            if (!at)
                continue;
            if (el.scrollTop !== at.top)
                el.scrollTop = at.top;
            if (el.scrollLeft !== at.left)
                el.scrollLeft = at.left;
        }
    };
}
