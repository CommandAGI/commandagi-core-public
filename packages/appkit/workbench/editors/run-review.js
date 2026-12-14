/**
 * The run replay's review parts (editors/run.js; docs/testing.md § test review): the annotations over the video, the
 * Annotations tab, the file-versions card, the test verdict with its harness log, the conversation writes, and a
 * batch's runs. The pure rules are in ../review.js and domain/world/annotations.js.
 *
 * The pin and the reply are declared operations (domain/world/review-operations.js) composed in place: the moment, the
 * place and the annotation are pointed at, not typed, so no op panel opens. The composers here bound their text with
 * the record's own constants, and editors/run.js applies each declaration with `applyReview`.
 *
 * A write is one record appended to this browser's own strand of the conversation (../conversation.js appendNote). An
 * erasure of a pin or a comment is the drive's door (../conversation.js eraseNote): the act is recorded, then the line
 * becomes its marker, and the replay no longer shows the item.
 */
import { h, button, tool, toolSep } from '../dom.js';
import { markdownText } from '../markdown-text.js';
import { attachTrackpadGestures } from '../trackpad.js';
import { icon } from '../icons.js';
import { openMenu } from '../menu.js';
import { annotationsOf, TEXT_MAX, REPLY_MAX } from '../../../domain/world/annotations.js';
import { readChat } from '../conversation.js';
import { offset } from '../../../domain/world/streamview.js';
import { SETTINGS } from '../../../domain/world/settings.js';
import { lineChanges, versionAt, lastWritten, failureCause, failureLine, nearPlayhead, resolvePath, batchOrder, batchesInOrder, previousRun, REVIEW_LAYOUTS } from '../review.js';
import { l10n } from '../i18n.js';
import { layer } from '../op-panel.js';
/** What `why` of an erase command may hold (domain/world/sync.js eraseCommand). */
const WHY_MAX = 300;
const decode = b => new TextDecoder().decode(b);
const join = (dir, name) => dir ? `${dir}/${name}` : name;
const ms = t => Date.parse(t);
/** The kind of screen device a recorded journey drove (run.json `test.platform`), in the person's words. */
export const platformWord = p => ({ browser: l10n('workbench.ui.platform-browser', 'Browser'), linux: l10n('workbench.ui.platform-linux', 'Linux'), macos: l10n('workbench.ui.platform-macos', 'macOS'), windows: l10n('workbench.ui.platform-windows', 'Windows'), android: l10n('workbench.ui.platform-android', 'Android'), ios: l10n('workbench.ui.platform-ios', 'iOS') })[p] ?? p ?? null;
export const stateWords = () => ({ open: l10n('workbench.ui.annotation-waits-for-your-answer', 'Waits for your answer'), answered: l10n('workbench.ui.annotation-answered', 'Answered'), remark: l10n('workbench.ui.annotation-remark', 'Remark'), pin: l10n('workbench.ui.annotation-pin', 'Pin'), withdrawn: l10n('workbench.ui.annotation-withdrawn', 'Withdrawn') });

/**
 * Apply a declared operation from a composer, as an op panel's Apply does: the layer checks the value against the
 * declaration's params, then `run` writes. A value the declaration refuses is not written.
 */
export async function applyReview(op, value, ctx) {
    const L = await layer(), { params, issues } = L.checkParams(op, value);
    if (issues.length)
        throw Error(issues.map(L.describeIssue).join('; '));
    return op.run(params, ctx);
}
/**
 * Pins and banners over a video (the annotations near the playhead). `video` is the player element, `frame` its
 * positioned box. A press on the paused picture places a person's pin (`onPin({ at, text })`); a press while it plays
 * pauses it (`onPause`). → { layer, update(t, annotations, { focus, paused }), compose(at), cancel }.
 */
export function videoOverlay(video, frame, { onPick, onPin, onPause }) {
    const layer = h('div', { class: 'ra-layer' }), banners = h('div', { class: 'ra-banners' }), marks = h('div', { class: 'ra-marks' });
    layer.append(marks, banners);
    frame.append(layer);
    let draft = null, paused = true, lastKey = '';
    const place = () => {
        // The picture: a <video>, or a Motion-JPEG player's frame (editors/mjpeg.js), each fitted into its box.
        const vr = (video.picture ?? video).getBoundingClientRect(), fr = frame.getBoundingClientRect();
        // Out of the page for a moment (a shell render re-attaches the pane): keep the last place.
        if (!vr.width || !vr.height)
            return;
        // Before the picture's size is known, the layer covers the box; loadedmetadata places it again.
        const vw = video.videoWidth || vr.width, vh = video.videoHeight || vr.height, scale = Math.min(vr.width / vw, vr.height / vh) || 0;
        const w = vw * scale, hh = vh * scale;
        Object.assign(layer.style, { left: `${vr.left - fr.left + (vr.width - w) / 2}px`, top: `${vr.top - fr.top + (vr.height - hh) / 2}px`, width: `${w}px`, height: `${hh}px` });
    };
    const fraction = e => { const r = layer.getBoundingClientRect(); return { x: Math.max(0, Math.min(1, (e.clientX - r.left) / (r.width || 1))), y: Math.max(0, Math.min(1, (e.clientY - r.top) / (r.height || 1))) }; };
    const cancel = () => { draft?.remove(); draft = null; };
    function compose(at) {
        cancel();
        const text = h('textarea', { class: 'ra-note', rows: 2, maxLength: TEXT_MAX, placeholder: l10n('workbench.ui.what-matters-here-enter-saves-esc', 'What matters here (Enter saves, Esc cancels)'), 'aria-label': l10n('workbench.ui.new-pin', 'New pin') });
        const status = h('span', { class: 'ra-status', role: 'status' });
        const save = async () => {
            if (!text.value.trim())
                return text.focus();
            status.textContent = l10n('workbench.ui.saving', 'Saving…');
            try {
                await onPin({ at, text: text.value.trim() });
                cancel();
            }
            catch (err) {
                status.textContent = l10n('workbench.ui.not-saved-message', 'Not saved: {message}', { message: err.message });
            }
        };
        text.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            void save();
        } if (e.key === 'Escape') {
            e.preventDefault();
            cancel();
        } });
        draft = h('div', { class: 'ra-pin draft' + (at.x > 0.6 ? ' flip' : ''), style: { left: `${at.x * 100}%`, top: `${at.y * 100}%` } }, h('span', { class: 'ra-dot' }, '+'), h('div', { class: 'ra-form' }, text, h('div', { class: 'ra-actions' }, status, h('span', { class: 'ed-grow' }), button(l10n('workbench.keys.cancel', 'Cancel'), cancel), button(l10n('workbench.ui.pin', 'Pin'), () => void save(), { class: 'primary' }))));
        marks.append(draft);
        text.focus();
    }
    layer.addEventListener('pointerdown', e => {
        if (e.button !== 0 || e.target.closest('.ra-pin, .ra-banner'))
            return;
        e.preventDefault();
        if (!paused)
            return onPause();
        compose(fraction(e));
    });
    // The press's own focus change would take the keyboard from the note it opens.
    layer.addEventListener('mousedown', e => { if (!e.target.closest('textarea, button'))
        e.preventDefault(); });
    // The picture can change inside an unchanged box (a JPEG-frame player's controls appear under it; its first frame
    // loads), so the layer follows the picture's own box and load as well as the box's.
    const resize = new ResizeObserver(place);
    resize.observe(frame);
    if (video.picture)
        resize.observe(video.picture);
    video.addEventListener('loadedmetadata', place);
    video.picture?.addEventListener('load', place);
    return {
        layer,
        update(t, annotations, { focus = null, isPaused = true, numbers } = {}) {
            paused = isPaused;
            layer.classList.toggle('placing', isPaused);
            place();
            requestAnimationFrame(place);
            const shown = nearPlayhead(annotations, t, { focus });
            const key = shown.map(a => `${a.id}:${a.state}:${a.id === focus}`).join('|');
            if (key === lastKey)
                return;
            lastKey = key;
            const words = stateWords();
            const bubble = a => h('span', { class: 'ra-bubble' }, h('span', { class: 'ra-kind' }, `${numbers.get(a.id)} · ${words[a.state]}`), h('span', {}, a.text));
            marks.replaceChildren(...shown.filter(a => a.at).map(a => h('button', { type: 'button', class: `ra-pin s-${a.state}` + (a.at.x > 0.6 ? ' flip' : '') + (a.id === focus ? ' focus' : ''), style: { left: `${a.at.x * 100}%`, top: `${a.at.y * 100}%` }, 'data-id': a.id, 'aria-label': l10n('workbench.ui.annotation-n-text', 'Annotation {n}: {text}', { n: numbers.get(a.id), text: a.text }), onClick: () => onPick(a) }, h('span', { class: 'ra-dot' }, String(numbers.get(a.id))), bubble(a))), ...(draft ? [draft] : []));
            banners.replaceChildren(...shown.filter(a => !a.at).map(a => h('button', { type: 'button', class: `ra-banner s-${a.state}`, 'data-id': a.id, onClick: () => onPick(a) }, bubble(a))));
        },
        compose,
        cancel,
        dispose() { resize.disconnect(); layer.remove(); }
    };
}

/** The zoom of each shape of video (a phone's tall one, a desktop's wide one), kept while the page lives: "review all" keeps it. */
const zoomOf = new Map();
/**
 * A video that zooms past its box: fit (1, the default), larger steps of it, or the box's width; a larger picture
 * scrolls. Ctrl+wheel zooms around the pointer. → { el, key(k) → whether it took the key, dispose }.
 */
export function zoomable(media) {
    const video = media.querySelector('video') ?? media.querySelector('img');
    const scroll = h('div', { class: 'rv-zoom-scroll' }, media);
    const label = h('button', { type: 'button', class: 'rv-zoom-level', title: l10n('workbench.ui.zoom-ctrl-wheel-click-to-fit', 'Zoom (Ctrl+wheel, + and −); click to fit'), onClick: () => set(1) });
    const controls = h('div', { class: 'rv-zoom' }, button('−', () => step(-1), { class: 'quiet', title: l10n('workbench.ui.zoom-out', 'Zoom out'), 'aria-label': l10n('workbench.ui.zoom-out', 'Zoom out') }), label, button('+', () => step(1), { class: 'quiet', title: l10n('workbench.ui.zoom-in', 'Zoom in'), 'aria-label': l10n('workbench.ui.zoom-in', 'Zoom in') }), button(l10n('workbench.ui.fit-the-width', 'Fit the width'), () => { set(widthZoom()); scroll.scrollTop = 0; }, { class: 'quiet' }));
    const el = h('div', { class: 'rv-zoom-box' }, scroll, controls);
    const size = () => ({ vw: video?.videoWidth || video?.naturalWidth || 0, vh: video?.videoHeight || video?.naturalHeight || 0 });
    const shape = () => { const { vw, vh } = size(); return vw && vh < vw ? 'wide' : 'tall'; };
    const fitScale = () => { const { vw, vh } = size(); return vw && vh ? Math.min(scroll.clientWidth / vw, scroll.clientHeight / vh) : 0; };
    const widthZoom = () => { const { vw } = size(), f = fitScale(); return vw && f ? Math.max(1, scroll.clientWidth / (vw * f)) : 1; };
    let z = 1;
    function lay() {
        const { vw, vh } = size(), f = fitScale(), big = z > 1.001 && f > 0;
        el.classList.toggle('fit', !big);
        Object.assign(media.style, big ? { width: `${Math.round(vw * f * z)}px`, height: `${Math.round(vh * f * z)}px` } : { width: '', height: '' });
        label.textContent = big ? `${Math.round(z * 100)}%` : l10n('workbench.ui.fit', 'Fit');
    }
    function set(next, around = null) {
        const before = z, r = scroll.getBoundingClientRect(), px = around ? around.x - r.left : scroll.clientWidth / 2, py = around ? around.y - r.top : scroll.clientHeight / 2;
        const fx = (scroll.scrollLeft + px) / Math.max(1, scroll.scrollWidth), fy = (scroll.scrollTop + py) / Math.max(1, scroll.scrollHeight);
        z = Math.max(1, Math.min(8, next));
        zoomOf.set(shape(), z);
        lay();
        // The point under the pointer (or the centre) stays where it was.
        if (z !== before) {
            scroll.scrollLeft = fx * scroll.scrollWidth - px;
            scroll.scrollTop = fy * scroll.scrollHeight - py;
        }
    }
    const step = dir => set(dir > 0 ? z * 1.25 : z / 1.25);
    const detachGestures = attachTrackpadGestures(scroll, {
        onZoom(factor, cursor) {
            set(z * factor, { x: cursor.clientX, y: cursor.clientY });
        },
    });
    const resize = new ResizeObserver(() => lay());
    resize.observe(scroll);
    const ready = () => { z = zoomOf.get(shape()) ?? 1; lay(); };
    video?.addEventListener('loadedmetadata', ready);
    video?.addEventListener('load', ready);
    ready();
    return {
        el,
        key(k) { if (k === '+' || k === '=')
            step(1);
        else if (k === '-')
            step(-1);
        else if (k === '0')
            set(1);
        else
            return false; return true; },
        dispose() { detachGestures(); resize.disconnect(); }
    };
}

/** The speed review's choices (settings.js `review.rate`, `review.dwell`): the values a person picks from. */
export const REVIEW_RATES = SETTINGS['review.rate'].choices, REVIEW_DWELLS = SETTINGS['review.dwell'].choices;
const reviewTitle = rate => l10n('workbench.ui.review-play-at-rate-stop-at-each-question', 'play the run at {rate}×, skip the idle stretches, stop at each annotation that waits for an answer', { rate });

/**
 * The Annotations tab: each annotation with its moment, words, state and thread; options as buttons; a reply box
 * (Enter sends); a person's own pin at the playhead. Its ⋯ sets the speed review's rate and its dwell at a remark or a
 * pin (`review` { rate, dwell }; `onReviewSettings(patch)` keeps them). With `onErase(ref, why)`, a pin and each comment
 * have an erase button that asks why first. → { el, set(annotations), focus(id), composePin(t), setReview(review) }.
 */
export function annotationsPanel({ start, onSeek, onAnswer, onPin, onReview, reviewAll = null, numbers, review = { rate: 4, dwell: 0 }, onReviewSettings = null, onErase = null }) {
    const el = h('div', { class: 'ra-panel' });
    const summary = h('span', { class: 'ra-summary' });
    const reviewBtn = button(icon('play'), () => onReview(), { class: 'icon-act', 'aria-label': l10n('workbench.ui.review', 'Review'), title: reviewTitle(review.rate), 'data-review': '' });
    const allBtn = reviewAll ? button(icon('loop'), () => reviewAll(), { class: 'icon-act', 'aria-label': l10n('workbench.ui.review-all', 'Review all'), title: l10n('workbench.ui.review-every-run-of-every-batch', 'Review every run from this one on, through every batch, in the order they were recorded'), 'data-review-all': '' }) : null;
    const moreBtn = onReviewSettings ? button(icon('more'), () => openMenu(moreBtn, reviewMenu(), { align: 'end' }), { class: 'icon-act', 'aria-label': l10n('workbench.ui.review-settings', 'Review settings'), title: l10n('workbench.ui.the-speed-review-s-rate-and-dwell', 'The speed review\'s rate, and how long it holds at a remark or a pin'), 'data-review-more': '' }) : null;
    const reviewMenu = () => [
        { head: l10n('workbench.ui.review-rate', 'Review rate') },
        ...REVIEW_RATES.map(rate => ({ label: l10n('workbench.ui.v', '{v}×', { v: rate }), current: rate === review.rate, data: { reviewRate: String(rate) }, run: () => onReviewSettings({ rate }) })),
        { sep: true },
        { head: l10n('workbench.ui.hold-at-a-remark-or-pin', 'Hold at a remark or pin') },
        ...REVIEW_DWELLS.map(dwell => ({ label: dwell ? l10n('workbench.ui.seconds-n', '{n} s', { n: dwell }) : l10n('workbench.ui.pass-as-a-caption', 'Pass as a caption'), current: dwell === review.dwell, data: { reviewDwell: String(dwell) }, run: () => onReviewSettings({ dwell }) })),
    ];
    const composer = h('div', { class: 'ra-compose', hidden: true });
    const list = h('ol', { class: 'ra-list' });
    el.append(h('div', { class: 'ra-head' }, summary, h('span', { class: 'ed-grow' }), reviewBtn, allBtn, moreBtn), composer, list);
    let annotations = [], focused = null;
    const words = stateWords();
    /** An erase button for one record; a press asks why in `into`, Enter erases, Esc cancels. */
    function eraser(ref, what, into) {
        if (!onErase || !ref)
            return null;
        return button(icon('trash', 14), e => {
            e.stopPropagation();
            const why = h('input', { type: 'text', class: 'ra-why', maxLength: WHY_MAX, placeholder: l10n('workbench.ui.why-erase-it-enter-erases-esc-cancels', 'Why erase it (Enter erases, Esc cancels)'), 'aria-label': l10n('workbench.ui.why-erase-it', 'Why erase it') });
            const status = h('span', { class: 'ra-status', role: 'status' });
            const close = () => into.querySelector('.ra-erase')?.remove();
            why.addEventListener('keydown', async (k) => {
                k.stopPropagation();
                if (k.key === 'Escape')
                    return close();
                if (k.key !== 'Enter' || !why.value.trim())
                    return;
                k.preventDefault();
                status.textContent = l10n('workbench.ui.erasing', 'Erasing…');
                try {
                    await onErase(ref, why.value.trim());
                }
                catch (err) {
                    status.textContent = l10n('workbench.ui.not-erased-message', 'Not erased: {message}', { message: err.message });
                }
            });
            close();
            into.append(h('div', { class: 'ra-erase', 'data-erase-for': `${ref.replica}#${ref.seq}` }, h('span', { class: 'ra-from' }, l10n('workbench.ui.erase-what-for-good', 'Erase {what} for good: the act is recorded, the words are not', { what })), why, status));
            why.focus();
        }, { class: 'icon-act ra-erase-btn', 'aria-label': l10n('workbench.ui.erase-what', 'Erase {what}', { what }), title: l10n('workbench.ui.erase-this-record-everywhere', 'Erase this record from the run on every copy; its seal still covers it'), 'data-erase': `${ref.replica}#${ref.seq}` });
    }
    function item(a) {
        const reply = h('textarea', { class: 'ra-reply', rows: 1, maxLength: REPLY_MAX, placeholder: a.state === 'open' ? l10n('workbench.ui.your-answer-enter-sends', 'Your answer (Enter sends)') : l10n('workbench.ui.a-comment-enter-sends', 'A comment (Enter sends)'), 'aria-label': l10n('workbench.ui.reply-to-annotation-n', 'Reply to annotation {n}', { n: numbers.get(a.id) }) });
        const status = h('span', { class: 'ra-status', role: 'status' });
        const send = async (option) => {
            const text = reply.value.trim();
            if (!text && !option)
                return reply.focus();
            status.textContent = l10n('workbench.ui.saving', 'Saving…');
            try {
                await onAnswer(a, { text, option });
                reply.value = '';
                status.textContent = '';
            }
            catch (err) {
                status.textContent = l10n('workbench.ui.not-saved-message', 'Not saved: {message}', { message: err.message });
            }
        };
        reply.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            void send();
        } });
        const chosen = new Set(a.replies.filter(r => r.option).map(r => r.option));
        const li = h('li', { class: `ra-item s-${a.state}` + (a.id === focused ? ' focus' : ''), 'data-id': a.id, 'data-state': a.state, onClick: e => { if (!e.target.closest('button, textarea, input'))
                onSeek(a); } });
        li.append(h('div', { class: 'ra-top' }, h('span', { class: `ra-n s-${a.state}` }, String(numbers.get(a.id))), h('span', { class: 'ra-at' }, offset(ms(a.moment), start)), h('span', { class: 'ra-state' }, words[a.state]), h('span', { class: 'ed-grow' }), h('span', { class: 'ra-from' }, a.from), a.pin ? eraser(a.ref, l10n('workbench.ui.this-pin', 'This pin'), li) : null),
            h('div', { class: 'ra-text' }, markdownText(a.text)),
            a.replies.length ? h('ul', { class: 'ra-thread' }, a.replies.map(r => h('li', { 'data-reply': r.ref ? `${r.ref.replica}#${r.ref.seq}` : null }, h('span', { class: 'ra-from' }, r.from), ' ', r.option ? h('span', { class: 'badge ok' }, r.option) : null, r.text && r.text !== r.option ? ` ${r.text}` : '', eraser(r.ref, l10n('workbench.ui.this-comment', 'This comment'), li)))) : null,
            a.options.length ? h('div', { class: 'ra-options' }, a.options.map((o, i) => button(`${i + 1}. ${o}`, () => void send(o), { class: chosen.has(o) ? 'primary' : '', 'data-option': o, title: l10n('workbench.ui.answer-with-this-option', 'Answer with this option (and the text typed, if any)') }))) : null,
            reply, status);
        return li;
    }
    const draw = () => {
        const open = annotations.filter(a => a.state === 'open').length;
        summary.textContent = l10n('workbench.ui.annotations-count-open', '{count, plural, one {# annotation} other {# annotations}} · {open} open', { count: annotations.length, open });
        reviewBtn.disabled = !annotations.length;
        list.replaceChildren(...(annotations.length ? annotations.map(item) : [h('li', { class: 'ra-empty' }, l10n('workbench.ui.no-annotations-yet-press-n', 'No annotations yet. Pause and click the picture, or press n, to pin one.'))]));
    };
    function composePin(t) {
        const text = h('textarea', { class: 'ra-note', rows: 2, maxLength: TEXT_MAX, placeholder: l10n('workbench.ui.a-pin-at-the-playhead-enter-saves', 'A pin at the playhead (Enter saves, Esc cancels)'), 'aria-label': l10n('workbench.ui.new-pin', 'New pin') });
        const status = h('span', { class: 'ra-status', role: 'status' });
        const close = () => { composer.hidden = true; composer.replaceChildren(); };
        text.addEventListener('keydown', async (e) => {
            e.stopPropagation();
            if (e.key === 'Escape')
                return close();
            if (e.key !== 'Enter' || e.shiftKey)
                return;
            e.preventDefault();
            if (!text.value.trim())
                return;
            status.textContent = l10n('workbench.ui.saving', 'Saving…');
            try {
                await onPin({ t, text: text.value.trim() });
                close();
            }
            catch (err) {
                status.textContent = l10n('workbench.ui.not-saved-message', 'Not saved: {message}', { message: err.message });
            }
        });
        composer.replaceChildren(h('div', { class: 'ra-top' }, h('span', { class: 'ra-n s-pin' }, '+'), h('span', { class: 'ra-at' }, offset(t, start))), text, status);
        composer.hidden = false;
        text.focus();
    }
    draw();
    return {
        el,
        set(next) { annotations = next; draw(); },
        setReview(next) { review = next; reviewBtn.title = reviewTitle(review.rate); },
        focus(id) {
            focused = id;
            for (const li of list.children)
                li.classList.toggle('focus', li.dataset.id === id);
            list.querySelector(`[data-id="${id}"]`)?.scrollIntoView({ block: 'nearest' });
        },
        focusReply(id) { list.querySelector(`[data-id="${id}"] .ra-reply`)?.focus({ preventScroll: true }); },
        composePin
    };
}

/** The flags row of the run's timeline: one flag per annotation at its moment, coloured by its state. */
export function flagsRow(svg, X, start, annotations, { onPick }) {
    const bar = svg('svg', { class: 'rv-lane rv-flags', viewBox: '0 0 1000 14', preserveAspectRatio: 'none', role: 'img', 'aria-label': l10n('workbench.ui.annotations', 'Annotations') });
    for (const a of annotations) {
        const x = X(ms(a.moment)), flag = svg('g', { class: `rv-flag s-${a.state}`, 'data-id': a.id }, svg('line', { x1: x, x2: x, y1: 1, y2: 14, 'vector-effect': 'non-scaling-stroke' }), svg('rect', { x, y: 1, width: 9, height: 6 }), svg('title', {}, `${offset(ms(a.moment), start)} · ${a.text}`));
        flag.addEventListener('pointerdown', e => { e.stopPropagation(); onPick(a); });
        bar.append(flag);
    }
    return bar;
}

/**
 * A recorded journey's steps on the run's clock: each step's screenshot (review.js stepsOf) as a thumbnail at its moment,
 * shown large while the pointer is on it, and kept large when pressed (a press also goes to its moment; a second press
 * or Escape lets it go). `read(file)` reads a file relative to the run's folder. → { el, setTime(t), key(k), dispose }.
 */
export function stepsStrip({ steps, start, end, read, onSeek }) {
    const span = Math.max(1, end - start), urls = [];
    const bigImg = h('img', { alt: '' }), caption = h('figcaption', { class: 'sv-note' });
    const big = h('figure', { class: 'rv-step-big', hidden: true, 'data-step-big': '' }, bigImg, caption);
    let selected = null, hovered = null, current = -1;
    const thumbs = steps.map((s, i) => {
        const img = h('img', { alt: s.label, loading: 'lazy', draggable: false });
        const b = h('button', { type: 'button', class: 'rv-step', 'data-step': String(i), 'aria-pressed': 'false', 'aria-label': l10n('workbench.ui.step-n-label', 'Step {n}: {label}', { n: i + 1, label: s.label }), title: `${offset(s.t, start)} · ${s.label}`, style: { left: `${Math.min(100, Math.max(0, (s.t - start) / span * 100))}%` },
            onClick: () => select(i), onPointerenter: () => { hovered = i; show(); }, onPointerleave: () => { hovered = null; show(); }, onFocus: () => { hovered = i; show(); }, onBlur: () => { hovered = null; show(); } }, img);
        void Promise.resolve(read(s.file)).then(f => {
            const url = f.href && !f.bytes?.byteLength ? f.href : URL.createObjectURL(new Blob([f.bytes], { type: /\.jpe?g$/i.test(s.file) ? 'image/jpeg' : 'image/png' }));
            if (url !== f.href)
                urls.push(url);
            img.src = url;
            if ((hovered ?? selected) === i)
                show();
        }, () => b.classList.add('missing'));
        return { s, b, img };
    });
    function show() {
        const k = hovered ?? selected;
        big.hidden = k === null;
        if (k === null)
            return;
        bigImg.src = thumbs[k].img.src;
        bigImg.alt = steps[k].label;
        caption.textContent = l10n('workbench.ui.step-n-at-time-label', 'Step {n} · {time} · {label}', { n: k + 1, time: offset(steps[k].t, start), label: steps[k].label });
    }
    function select(i) {
        selected = selected === i ? null : i;
        thumbs.forEach((t, k) => t.b.setAttribute('aria-pressed', String(k === selected)));
        if (selected !== null)
            onSeek(steps[i].t);
        show();
    }
    const el = h('div', { class: 'rv-steps', role: 'group', 'aria-label': l10n('workbench.ui.steps', 'Steps') }, h('div', { class: 'rv-steps-track' }, thumbs.map(t => t.b)), big);
    return {
        el,
        /** The step whose moment the playhead has reached is marked current. */
        setTime(t) {
            let k = -1;
            for (let i = 0; i < steps.length && steps[i].t <= t; i++)
                k = i;
            if (k === current)
                return;
            if (current >= 0)
                thumbs[current].b.removeAttribute('data-current');
            if (k >= 0)
                thumbs[k].b.dataset.current = '';
            current = k;
        },
        key(k) { if (k !== 'Escape' || selected === null)
            return false; select(selected); return true; },
        dispose() { for (const u of urls)
            URL.revokeObjectURL(u); }
    };
}

/**
 * The recorded case's toolbar: its layout (REVIEW_LAYOUTS: the video beside the code, stacked over it, the video alone,
 * the code alone; the two that show code need a watched file) and the wrap of long lines in the code and log panes.
 * Icon buttons, each with its tooltip; `layouts` false leaves only the wrap (a run that is not a recorded case).
 * → { el, set({ layout, wrap }) }.
 */
export function reviewTools({ layout, wrap, hasFile, onLayout, onWrap, layouts = true }) {
    const words = { beside: l10n('workbench.ui.video-beside-the-code', 'The video beside the code'), stacked: l10n('workbench.ui.video-over-the-code', 'The video over the code (for a narrow pane)'), video: l10n('workbench.ui.the-video-only', 'The video only'), code: l10n('workbench.ui.the-code-only', 'The code only') };
    const glyphs = { beside: 'columns', stacked: 'rows', video: 'film', code: 'code' };
    const buttons = Object.fromEntries(REVIEW_LAYOUTS.map(m => [m, tool(glyphs[m], words[m], () => onLayout(m), { class: 'quiet', 'data-layout': m, disabled: m !== 'video' && !hasFile })]));
    const wrapBtn = tool('wrap', l10n('workbench.ui.wrap-long-lines', 'Wrap long lines'), () => onWrap(!wrap), { class: 'quiet', title: l10n('workbench.ui.wrap-long-lines-in-the-code-and-the-log', 'Wrap long lines in the code and the harness log'), 'data-wrap': '' });
    const set = next => {
        ({ layout, wrap } = { layout, wrap, ...next });
        for (const [m, b] of Object.entries(buttons))
            b.setAttribute('aria-pressed', String(m === layout));
        wrapBtn.setAttribute('aria-pressed', String(!!wrap));
    };
    set({});
    return { el: h('div', { class: 'rv-tools', role: 'toolbar', 'aria-label': l10n('workbench.ui.the-replay-s-layout', 'The replay\'s layout') }, layouts ? [Object.values(buttons), toolSep()] : null, wrapBtn), set };
}

/**
 * A file-versions stream as a card: the version of the watched file at the playhead, the lines its last change added
 * or changed marked, a mark where lines went. Several files: a choice, "follow" shows the one written last.
 * → { el, setTime(t) }.
 */
export function fileVersionsCard(byFile, head) {
    const names = [...byFile.keys()];
    let pinned = names.length > 1 ? null : names[0] ?? null, lastKey = '';
    const pick = names.length > 1 ? h('select', { class: 'rv-speed', 'aria-label': l10n('workbench.ui.watched-file', 'Watched file'), onChange: e => { pinned = e.target.value || null; lastKey = ''; draw(at); } }, h('option', { value: '' }, l10n('workbench.ui.follow-the-file-written-last', 'Follow (the file written last)')), names.map(n => h('option', { value: n }, n))) : null;
    const title = h('span', { class: 'sv-note rv-file-name' }), code = h('pre', { class: 'rv-file source-code', tabIndex: 0 });
    let at = -Infinity;
    function draw(t) {
        at = t;
        const name = pinned ?? lastWritten(byFile, t) ?? names[0];
        const v = name ? versionAt(byFile.get(name), t) : null;
        const key = `${name}:${v?.index ?? -1}`;
        if (key === lastKey)
            return;
        lastKey = key;
        title.textContent = name ?? '';
        if (!v) {
            code.replaceChildren(h('span', { class: 'muted' }, l10n('workbench.ui.not-written-yet-at-this-moment', 'Not written yet at this moment')));
            return;
        }
        if (v.version.text === null) {
            code.replaceChildren(h('span', { class: 'muted' }, Number.isFinite(v.version.size) ? l10n('workbench.ui.too-large-to-keep-size-bytes', 'Too large to keep ({size} bytes)', { size: v.version.size }) : l10n('workbench.ui.the-file-is-missing-at-this-moment', 'The file is missing at this moment')));
            return;
        }
        const lines = v.version.text.split('\n'), before = typeof v.previous?.text === 'string' ? v.previous.text.split('\n') : null;
        const { added, removed } = lineChanges(before, lines);
        code.replaceChildren(...lines.map((line, i) => h('div', { class: 'rv-line' + (added.has(i) ? ' added' : '') + (removed.has(i) ? ' removed-before' : '') }, h('span', { class: 'rv-ln' }, String(i + 1)), h('span', {}, line || ' '))));
        code.querySelector('.added')?.scrollIntoView({ block: 'nearest' });
    }
    const el = h('div', { class: 'rv-files' }, head, h('div', { class: 'rv-file-bar' }, title, h('span', { class: 'ed-grow' }), pick), code);
    return { el, setTime: draw };
}

const LOG_BYTES = 524288;
/**
 * The test verdict of a recorded case (run.json `test`): passed, or failed with the thrown cause from its harness log
 * first, then the log with search. `log` is read relative to run.json. → an element.
 */
export function verdictCard({ test, verdict, error, logText, logName }) {
    const words = { passed: l10n('workbench.ui.passed', 'Passed'), failed: l10n('workbench.ui.failed', 'Failed'), interrupted: l10n('workbench.ui.interrupted', 'Interrupted'), recording: l10n('workbench.ui.recording', 'Recording') };
    const cause = verdict === 'failed' ? (logText ? failureCause(logText) : '') || test.error || '' : '';
    const lines = logText === null ? null : logText.slice(-LOG_BYTES).replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '').split(/\r?\n/);
    const search = h('input', { type: 'search', class: 'rv-log-search', placeholder: l10n('workbench.ui.search-the-log', 'Search the log'), 'aria-label': l10n('workbench.ui.search-the-log', 'Search the log'), spellcheck: false });
    const count = h('span', { class: 'sv-note' }), body = h('div', { class: 'rv-log', role: 'log', tabIndex: 0 });
    const show = () => {
        if (!lines)
            return;
        const q = search.value.trim().toLowerCase(), picked = [];
        lines.forEach((l, i) => { if (!q || l.toLowerCase().includes(q))
            picked.push(i); });
        count.textContent = q ? l10n('workbench.ui.matches-count', '{count, plural, one {# match} other {# matches}}', { count: picked.length }) : l10n('workbench.ui.lines-count', '{count, plural, one {# line} other {# lines}}', { count: lines.length });
        body.replaceChildren(...picked.slice(-4000).map(i => h('div', { class: 'rv-log-line' + (failureLine(lines[i]) ? ' bad' : '') }, h('span', { class: 'rv-ln' }, String(i + 1)), h('span', {}, lines[i] || ' '))));
    };
    search.addEventListener('input', show);
    search.addEventListener('keydown', e => e.stopPropagation());
    show();
    const log = h('details', { class: 'rv-log-box', open: verdict === 'failed' }, h('summary', {}, l10n('workbench.ui.harness-log-name', 'Harness log · {name}', { name: logName ?? '' })), lines ? h('div', { class: 'rv-log-tools' }, search, count) : null, lines ? body : h('span', { class: 'muted' }, error ?? l10n('workbench.ui.this-harness-left-no-log', 'This harness left no log')));
    log.addEventListener('toggle', () => { if (log.open)
        body.scrollTop = body.scrollHeight; });
    return h('div', { class: `rv-card rv-verdict v-${verdict}` }, h('div', { class: 'rv-card-head' }, h('strong', {}, test.case ?? test.harness ?? ''), h('span', { class: `badge ${verdict === 'passed' ? 'ok' : verdict === 'failed' ? 'danger' : 'warn'}`, 'data-verdict': verdict }, words[verdict] ?? verdict), h('span', { class: 'sv-note' }, [platformWord(test.platform), test.harness, test.engine, test.batch].filter(Boolean).join(' · '))), cause ? h('pre', { class: 'rv-cause' }, cause) : null, log);
}

/**
 * The runs of a `runs/` folder in recording order, each with its run.json and how many annotations wait for an answer.
 * A folder of runs is the batch: there is no file that lists them (the host's listing is the list).
 */
export async function listRuns(source, runsFolder, { open = true } = {}) {
    const dirs = (await source.list(runsFolder).catch(() => [])).filter(e => e.kind === 'directory');
    const runs = (await Promise.all(dirs.map(async d => {
        const dir = join(runsFolder, d.name);
        try {
            const run = JSON.parse(decode((await source.read(join(dir, 'run.json'))).bytes));
            const chat = open ? await readChat(source, dir) : { records: [] };
            const anns = annotationsOf(chat.records);
            return { ...run, path: join(dir, 'run.json'), dir, annotations: anns.length, open: anns.filter(a => a.state === 'open').length };
        }
        catch {
            return null;
        }
    }))).filter(Boolean);
    return batchOrder(runs);
}
/** The results folder a batch is in: the folder whose sub-folders are batches. */
const resultsOf = batch => batch.split('/').slice(0, -1).join('/');
/**
 * Every batch of the results folder that holds `batch`, in the order they were recorded (review.js batchesInOrder):
 * [{ batch, runs }], each batch's runs in recording order. The host's listing is the list.
 */
export async function listBatches(source, batch) {
    const results = resultsOf(batch), dirs = (await source.list(results).catch(() => [])).filter(e => e.kind === 'directory');
    return batchesInOrder(await Promise.all(dirs.map(async d => ({ batch: join(results, d.name), runs: await listRuns(source, join(join(results, d.name), 'runs'), { open: false }) }))));
}
/**
 * The same case recorded last before `run` in another batch of its results folder: by run.json `started`, never by a
 * folder's name (review.js previousRun). → its run.json path, or null.
 */
export async function previousCase(source, batch, run) {
    return previousRun((await listBatches(source, batch)).filter(b => b.batch !== batch), run)?.path ?? null;
}
/**
 * "review all": every run from `from` (a run.json path; the batch's first run when it is not one) to the last run of
 * the last batch, through every batch in recording order. → [{ path, batch, n, of }] (`n` of `of`: the batch's place).
 */
export async function reviewQueueFrom(source, batch, from = null) {
    const batches = await listBatches(source, batch);
    const all = batches.flatMap((b, i) => b.runs.map(r => ({ path: r.path, batch: b.batch, n: i + 1, of: batches.length })));
    const at = all.findIndex(x => x.path === from), first = at >= 0 ? at : all.findIndex(x => x.batch === batch);
    return first < 0 ? [] : all.slice(first);
}
/** The harness log of a recorded case, read relative to run.json (its verdict is run.json's own `test.status`). */
export async function readTestEvidence(source, runDir, test) {
    const logPath = test?.log ? resolvePath(runDir, test.log) : null;
    let logText = null, error = null;
    if (logPath)
        try {
            logText = decode((await source.read(logPath)).bytes);
        }
        catch (e) {
            error = e.message;
        }
    return { logText, logName: logPath?.split('/').pop() ?? null, error };
}
