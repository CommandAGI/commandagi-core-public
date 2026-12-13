/**
 * The sign-in dialog, one for a guest on the hosted site (app.js) and for every page that needs an account
 * (react/pages.jsx NotLinked). Two steps in one fixed-size card, so moving between them never changes the layout:
 *
 *   1  the logo, Continue with <provider> for each OAuth provider, or an email and Next, Forgot password?, Sign up
 *   2  Enter your password: the email, the password (shown or hidden), Log in at the foot
 *
 * `door` is the platform door (/platform.json). Hosted, the site's Auth.js answers in place: its providers
 * (`/api/auth/providers`), an OAuth start (a form post to `/api/auth/signin/<id>`), and the password check
 * (`/api/auth/callback/credentials`); Sign up and Forgot password are the site's own pages. On a local host a provider
 * is the host's browser sign-in on the platform's own page (react/platform.js signIn), started at that provider, and the
 * password goes once to the host, which trades it at the platform for the account's key (signInWithPassword); the page
 * keeps neither. In the phone app (`window.commandagi.signInWith`) a provider runs in the system's auth session, and the
 * access token it returns becomes the site's session (`/api/auth/callback/app`).
 *
 * `onClose` makes it dismissible (×, Escape, a click outside); a page that needs an account has nothing behind it, so it
 * gives none. `fixed` covers the window instead of the nearest positioned box (a pane). Resolves to the element once
 * the providers are known, so it is drawn whole.
 */
import { h } from './dom.js';
import { l10n } from './i18n.js';
import { loadPlatform, signIn as hostSignIn, signInWithPassword } from './react/platform.js';

/** Full-colour marks of the sign-in providers, from packages/appkit/ui/src/components/brandMarks.ts (generated art). */
// i18n-ignore: SVG path data, never read as words
const MARKS = {
    google: { vb: "0 0 256 262", body: "<g><path d=\"M255.878,133.451 C255.878,122.717 255.007,114.884 253.122,106.761 L130.55,106.761 L130.55,155.209 L202.497,155.209 C201.047,167.249 193.214,185.381 175.807,197.565 L175.563,199.187 L214.318,229.21 L217.003,229.478 C241.662,206.704 255.878,173.196 255.878,133.451\" fill=\"#4285F4\"></path><path d=\"M130.55,261.1 C165.798,261.1 195.389,249.495 217.003,229.478 L175.807,197.565 C164.783,205.253 149.987,210.62 130.55,210.62 C96.027,210.62 66.726,187.847 56.281,156.37 L54.75,156.5 L14.452,187.687 L13.925,189.152 C35.393,231.798 79.49,261.1 130.55,261.1\" fill=\"#34A853\"></path><path d=\"M56.281,156.37 C53.525,148.247 51.93,139.543 51.93,130.55 C51.93,121.556 53.525,112.853 56.136,104.73 L56.063,103 L15.26,71.312 L13.925,71.947 C5.077,89.644 0,109.517 0,130.55 C0,151.583 5.077,171.455 13.925,189.152 L56.281,156.37\" fill=\"#FBBC05\"></path><path d=\"M130.55,50.479 C155.064,50.479 171.6,61.068 181.029,69.917 L217.873,33.943 C195.245,12.91 165.798,0 130.55,0 C79.49,0 35.393,29.301 13.925,71.947 L56.136,104.73 C66.726,73.253 96.027,50.479 130.55,50.479\" fill=\"#EB4335\"></path></g>" },
    github: { vb: "0 0 256 250", body: "<g fill=\"currentColor\"><g><path d=\"M128.00106,0 C57.3172926,0 0,57.3066942 0,128.00106 C0,184.555281 36.6761997,232.535542 87.534937,249.460899 C93.9320223,250.645779 96.280588,246.684165 96.280588,243.303333 C96.280588,240.251045 96.1618878,230.167899 96.106777,219.472176 C60.4967585,227.215235 52.9826207,204.369712 52.9826207,204.369712 C47.1599584,189.574598 38.770408,185.640538 38.770408,185.640538 C27.1568785,177.696113 39.6458206,177.859325 39.6458206,177.859325 C52.4993419,178.762293 59.267365,191.04987 59.267365,191.04987 C70.6837675,210.618423 89.2115753,204.961093 96.5158685,201.690482 C97.6647155,193.417512 100.981959,187.77078 104.642583,184.574357 C76.211799,181.33766 46.324819,170.362144 46.324819,121.315702 C46.324819,107.340889 51.3250588,95.9223682 59.5132437,86.9583937 C58.1842268,83.7344152 53.8029229,70.715562 60.7532354,53.0843636 C60.7532354,53.0843636 71.5019501,49.6441813 95.9626412,66.2049595 C106.172967,63.368876 117.123047,61.9465949 128.00106,61.8978432 C138.879073,61.9465949 149.837632,63.368876 160.067033,66.2049595 C184.49805,49.6441813 195.231926,53.0843636 195.231926,53.0843636 C202.199197,70.715562 197.815773,83.7344152 196.486756,86.9583937 C204.694018,95.9223682 209.660343,107.340889 209.660343,121.315702 C209.660343,170.478725 179.716133,181.303747 151.213281,184.472614 C155.80443,188.444828 159.895342,196.234518 159.895342,208.176593 C159.895342,225.303317 159.746968,239.087361 159.746968,243.303333 C159.746968,246.709601 162.05102,250.70089 168.53925,249.443941 C219.370432,232.499507 256,184.536204 256,128.00106 C256,57.3066942 198.691187,0 128.00106,0 Z M47.9405593,182.340212 C47.6586465,182.976105 46.6581745,183.166873 45.7467277,182.730227 C44.8183235,182.312656 44.2968914,181.445722 44.5978808,180.80771 C44.8734344,180.152739 45.876026,179.97045 46.8023103,180.409216 C47.7328342,180.826786 48.2627451,181.702199 47.9405593,182.340212 Z M54.2367892,187.958254 C53.6263318,188.524199 52.4329723,188.261363 51.6232682,187.366874 C50.7860088,186.474504 50.6291553,185.281144 51.2480912,184.70672 C51.8776254,184.140775 53.0349512,184.405731 53.8743302,185.298101 C54.7115892,186.201069 54.8748019,187.38595 54.2367892,187.958254 Z M58.5562413,195.146347 C57.7719732,195.691096 56.4895886,195.180261 55.6968417,194.042013 C54.9125733,192.903764 54.9125733,191.538713 55.713799,190.991845 C56.5086651,190.444977 57.7719732,190.936735 58.5753181,192.066505 C59.3574669,193.22383 59.3574669,194.58888 58.5562413,195.146347 Z M65.8613592,203.471174 C65.1597571,204.244846 63.6654083,204.03712 62.5716717,202.981538 C61.4524999,201.94927 61.1409122,200.484596 61.8446341,199.710926 C62.5547146,198.935137 64.0575422,199.15346 65.1597571,200.200564 C66.2704506,201.230712 66.6095936,202.705984 65.8613592,203.471174 Z M75.3025151,206.281542 C74.9930474,207.284134 73.553809,207.739857 72.1039724,207.313809 C70.6562556,206.875043 69.7087748,205.700761 70.0012857,204.687571 C70.302275,203.678621 71.7478721,203.20382 73.2083069,203.659543 C74.6539041,204.09619 75.6035048,205.261994 75.3025151,206.281542 Z M86.046947,207.473627 C86.0829806,208.529209 84.8535871,209.404622 83.3316829,209.4237 C81.8013,209.457614 80.563428,208.603398 80.5464708,207.564772 C80.5464708,206.498591 81.7483088,205.631657 83.2786917,205.606221 C84.8005962,205.576546 86.046947,206.424403 86.046947,207.473627 Z M96.6021471,207.069023 C96.7844366,208.099171 95.7267341,209.156872 94.215428,209.438785 C92.7295577,209.710099 91.3539086,209.074206 91.1652603,208.052538 C90.9808515,206.996955 92.0576306,205.939253 93.5413813,205.66582 C95.054807,205.402984 96.4092596,206.021919 96.6021471,207.069023 Z\" fill=\"currentColor\"></path></g></g>" },
    apple: { vb: "0 0 256 315", body: "<g fill=\"currentColor\"><g><path d=\"M213.803394,167.030943 C214.2452,214.609646 255.542482,230.442639 256,230.644727 C255.650812,231.761357 249.401383,253.208293 234.24263,275.361446 C221.138555,294.513969 207.538253,313.596333 186.113759,313.991545 C165.062051,314.379442 158.292752,301.507828 134.22469,301.507828 C110.163898,301.507828 102.642899,313.596301 82.7151126,314.379442 C62.0350407,315.16201 46.2873831,293.668525 33.0744079,274.586162 C6.07529317,235.552544 -14.5576169,164.286328 13.147166,116.18047 C26.9103111,92.2909053 51.5060917,77.1630356 78.2026125,76.7751096 C98.5099145,76.3877456 117.677594,90.4371851 130.091705,90.4371851 C142.497945,90.4371851 165.790755,73.5415029 190.277627,76.0228474 C200.528668,76.4495055 229.303509,80.1636878 247.780625,107.209389 C246.291825,108.132333 213.44635,127.253405 213.803394,167.030988 M174.239142,50.1987033 C185.218331,36.9088319 192.607958,18.4081019 190.591988,0 C174.766312,0.636050225 155.629514,10.5457909 144.278109,23.8283506 C134.10507,35.5906758 125.195775,54.4170275 127.599657,72.4607932 C145.239231,73.8255433 163.259413,63.4970262 174.239142,50.1987249\" fill=\"currentColor\"></path></g></g>" },
    microsoft: { vb: "0 0 256 256", body: "<g><polygon fill=\"#F1511B\" points=\"121.666095 121.666095 0 121.666095 0 0 121.666095 0\"></polygon><polygon fill=\"#80CC28\" points=\"256 121.666095 134.335356 121.666095 134.335356 0 256 0\"></polygon><polygon fill=\"#00ADEF\" points=\"121.663194 256.002188 0 256.002188 0 134.336095 121.663194 134.336095\"></polygon><polygon fill=\"#FBBC09\" points=\"256 256.002188 134.335356 256.002188 134.335356 134.336095 256 134.336095\"></polygon></g>" },
    discord: { vb: "0 0 256 199", body: "<g><path d=\"M216.856339,16.5966031 C200.285002,8.84328665 182.566144,3.2084988 164.041564,0 C161.766523,4.11318106 159.108624,9.64549908 157.276099,14.0464379 C137.583995,11.0849896 118.072967,11.0849896 98.7430163,14.0464379 C96.9108417,9.64549908 94.1925838,4.11318106 91.8971895,0 C73.3526068,3.2084988 55.6133949,8.86399117 39.0420583,16.6376612 C5.61752293,67.146514 -3.4433191,116.400813 1.08711069,164.955721 C23.2560196,181.510915 44.7403634,191.567697 65.8621325,198.148576 C71.0772151,190.971126 75.7283628,183.341335 79.7352139,175.300261 C72.104019,172.400575 64.7949724,168.822202 57.8887866,164.667963 C59.7209612,163.310589 61.5131304,161.891452 63.2445898,160.431257 C105.36741,180.133187 151.134928,180.133187 192.754523,160.431257 C194.506336,161.891452 196.298154,163.310589 198.110326,164.667963 C191.183787,168.842556 183.854737,172.420929 176.223542,175.320965 C180.230393,183.341335 184.861538,190.991831 190.096624,198.16893 C211.238746,191.588051 232.743023,181.531619 254.911949,164.955721 C260.227747,108.668201 245.831087,59.8662432 216.856339,16.5966031 Z M85.4738752,135.09489 C72.8290281,135.09489 62.4592217,123.290155 62.4592217,108.914901 C62.4592217,94.5396472 72.607595,82.7145587 85.4738752,82.7145587 C98.3405064,82.7145587 108.709962,94.5189427 108.488529,108.914901 C108.508531,123.290155 98.3405064,135.09489 85.4738752,135.09489 Z M170.525237,135.09489 C157.88039,135.09489 147.510584,123.290155 147.510584,108.914901 C147.510584,94.5396472 157.658606,82.7145587 170.525237,82.7145587 C183.391518,82.7145587 193.761324,94.5189427 193.539891,108.914901 C193.539891,123.290155 183.391518,135.09489 170.525237,135.09489 Z\" fill=\"#5865F2\" fill-rule=\"nonzero\"></path></g>" }
};
const MARK_OF = { 'microsoft-entra-id': 'microsoft' };
const NAMES = { google: 'Google', github: 'GitHub', apple: 'Apple', 'microsoft-entra-id': 'Microsoft', discord: 'Discord' };
const ORDER = ['google', 'apple', 'github', 'microsoft-entra-id', 'discord'];

function mark(id) {
    const art = MARKS[MARK_OF[id] ?? id];
    const span = h('span', { class: 'cagi-signin-mark', 'aria-hidden': 'true' });
    if (art)
        span.innerHTML = `<svg viewBox="${art.vb}" preserveAspectRatio="xMidYMid meet" width="20" height="20">${art.body}</svg>`;
    return span;
}

/** The OAuth providers and whether a password works here. Hosted, Auth.js says; a local host's door lists the platform's. */
async function waysIn(door, hosted) {
    if (!hosted)
        return { providers: door?.providers ?? [], password: !!door?.password };
    try {
        const r = await fetch('/api/auth/providers', { signal: AbortSignal.timeout(5000) });
        const all = r.ok ? Object.values(await r.json()) : [];
        // The site always signs in with a password (its log-in page); an unread list does not take that away.
        return { providers: all.filter(p => p.type === 'oauth' || p.type === 'oidc').map(p => ({ id: p.id, name: p.name })), password: !all.length || all.some(p => p.type === 'credentials') };
    }
    catch {
        return { providers: [], password: true };
    }
}

/** The site's sign-in token. A site that does not answer it (down, or an error page in its place) is said in plain words: a person never reads "Unexpected token '<'". */
async function csrf() {
    const token = await fetch('/api/auth/csrf').then(r => r.json()).then(j => j?.csrfToken ?? null, () => null);
    if (!token)
        throw Error(l10n('workbench.ui.sign-in-is-not-answering', 'Sign-in is not answering right now. Try again in a moment.'));
    return token;
}
/** Where a hosted sign-in returns: `/` on the app host (`app.commandagi.com`, sites/app.site.json). */
const SIGNED_IN = '/';

/** A text field whose label sits in the box and rises when it has a value (the X / Twitter field). */
function field({ type = 'text', label, autocomplete, value = '', disabled = false }) {
    const input = h('input', { type, placeholder: ' ', autocomplete, value, disabled, required: true, spellcheck: false });
    return { input, el: h('label', { class: 'cagi-signin-field' }, input, h('span', {}, label)) };
}

export async function signInDialog({ door, message = null, onClose = null, fixed = false }) {
    const hosted = !!door?.signIn, back = encodeURIComponent(SIGNED_IN);
    const { providers, password } = await waysIn(door, hosted);
    providers.sort((a, b) => (ORDER.indexOf(a.id) + 1 || 99) - (ORDER.indexOf(b.id) + 1 || 99));
    const status = h('p', { class: 'cagi-signin-status', role: 'status', hidden: true });
    const say = (text, bad = true) => { status.textContent = text ?? ''; status.hidden = !text; status.classList.toggle('bad', bad); };
    // Signed in: every surface reads the door again (react/platform.js listeners, app.js reloadAccount).
    const signedIn = async () => {
        await loadPlatform({ fresh: true });
        dispatchEvent(new CustomEvent('commandagi:account'));
        onClose?.();
    };
    const page = (href, label, cls) => href ? h('a', { class: cls, ...(hosted ? { href: `${href}?callbackUrl=${back}` } : { href, target: '_blank', rel: 'noopener' }) }, label) : null;
    const signUp = () => h('p', { class: 'cagi-signin-foot' }, l10n('workbench.ui.no-account-yet', 'Don\'t have an account?'), ' ', page(door?.signUp ?? (hosted ? '/signup' : null), l10n('workbench.ui.sign-up', 'Sign up')));
    const forgot = cls => page(door?.forgotPassword ?? (hosted ? '/forgot-password' : null), l10n('workbench.ui.forgot-password', 'Forgot password?'), cls);
    // `data-keep`: what a wait does not change (the close button stays live; the second step's email stays shut).
    const busy = on => card.querySelectorAll('button, input').forEach(b => { if (!b.dataset.keep)
        b.disabled = on; });
    // A local host: the platform's page in a new tab, at the provider when one was chosen; the dialog waits for the link.
    const viaBrowser = async provider => {
        busy(true);
        say(l10n('workbench.ui.finish-signing-in-in-your-browser', 'Finish signing in in your browser.'), false);
        try {
            await hostSignIn({ provider });
            await signedIn();
        }
        catch (e) {
            say(e.message);
        }
        finally {
            busy(false);
        }
    };
    // The phone app: the provider runs in the system's auth session, which returns the app's access token; the token
    // becomes this site's session (the `app` provider). A provider page inside the web view would end in the browser.
    const viaApp = async id => {
        busy(true);
        say(null);
        try {
            const token = await window.commandagi.signInWith(id);
            if (!token)
                return;
            const r = await fetch('/api/auth/callback/app', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-auth-return-redirect': '1' }, body: new URLSearchParams({ token, csrfToken: await csrf(), callbackUrl: SIGNED_IN }) });
            const { url } = await r.json().catch(() => ({}));
            if (!r.ok || !url || new URL(url, location.href).searchParams.get('error'))
                throw Error(l10n('workbench.ui.app-sign-in-refused', 'The app signed in, but this page could not. Try again.'));
            await signedIn();
        }
        catch (e) {
            say(e.message);
        }
        finally {
            busy(false);
        }
    };
    const oauth = async id => {
        if (!hosted)
            return viaBrowser(id);
        if (typeof window.commandagi?.signInWith === 'function')
            return viaApp(id);
        busy(true);
        try {
            const form = h('form', { method: 'post', action: `/api/auth/signin/${encodeURIComponent(id)}`, hidden: true },
                h('input', { type: 'hidden', name: 'csrfToken', value: await csrf() }),
                h('input', { type: 'hidden', name: 'callbackUrl', value: SIGNED_IN }));
            document.body.append(form);
            form.submit();
        }
        catch (e) {
            busy(false);
            say(e.message);
        }
    };

    const title = `cagi-signin-${Math.random().toString(36).slice(2)}`;
    const body = h('div', { class: 'cagi-signin-body' });
    const close = onClose ? h('button', { type: 'button', class: 'cagi-signin-close', 'aria-label': l10n('workbench.ui.close', 'Close'), 'data-keep': '1', onClick: () => onClose() }, '×') : null;
    // Over the window (with a close) the card is a modal dialog; in a pane it is that pane's content, not a modal: the
    // shell's sheet yields Escape to a modal dialog, and one inside a pane would keep any sheet from closing.
    const card = h('div', { class: 'cagi-signin-card', role: onClose ? 'dialog' : 'region', 'aria-modal': onClose ? 'true' : null, 'aria-labelledby': title },
        // i18n-ignore: the brand's name
        h('div', { class: 'cagi-signin-head' }, close, h('span', { class: 'brand-logo cagi-signin-logo', role: 'img', 'aria-label': 'CommandAGI' })),
        body);
    let email = '';

    function first() {
        const mail = field({ type: 'email', label: l10n('workbench.ui.email-field', 'Email'), autocomplete: 'email', value: email });
        const next = h('button', { type: 'submit', class: 'cagi-signin-pill is-solid' }, l10n('workbench.ui.next-step', 'Next'));
        const form = password
            ? h('form', { class: 'cagi-signin-stack', onSubmit: e => { e.preventDefault(); email = mail.input.value.trim(); if (email)
                    second(); } }, mail.el, next)
            : null;
        body.replaceChildren(h('div', { class: 'cagi-signin-column' },
            h('h2', { id: title }, l10n('workbench.ui.sign-in-to-commandagi', 'Sign in to CommandAGI')),
            message ? h('p', { class: 'cagi-signin-lede' }, message) : null,
            providers.length ? h('div', { class: 'cagi-signin-stack' }, providers.map(p => h('button', { type: 'button', class: 'cagi-signin-pill', onClick: () => void oauth(p.id) }, mark(p.id), l10n('workbench.ui.continue-with-provider', 'Continue with {provider}', { provider: NAMES[p.id] ?? p.name })))) : null,
            providers.length && form ? h('div', { class: 'cagi-signin-or' }, h('span', {}, l10n('workbench.ui.or', 'Or'))) : null,
            form,
            forgot('cagi-signin-pill is-ghost'), // i18n-ignore: class names
            status,
            signUp()));
        // Over the window it takes focus; in a pane it waits to be clicked, so it never takes a key from another pane.
        if (onClose)
            queueMicrotask(() => (form ? mail.input : card).focus());
    }

    function second() {
        const mail = field({ type: 'email', label: l10n('workbench.ui.email-field', 'Email'), value: email, disabled: true });
        // A refused password ends the wait: the email stays as it was entered, not a field to type in again.
        mail.input.dataset.keep = '1';
        const pass = field({ type: 'password', label: l10n('workbench.ui.password', 'Password'), autocomplete: 'current-password' });
        const eye = h('button', { type: 'button', class: 'cagi-signin-eye', 'aria-label': l10n('workbench.ui.show-password', 'Show password'), onClick: () => {
                const shown = pass.input.type === 'text';
                pass.input.type = shown ? 'password' : 'text';
                eye.classList.toggle('on', !shown);
            } });
        pass.el.append(eye);
        const logIn = h('button', { type: 'submit', class: 'cagi-signin-pill is-solid is-big' }, l10n('workbench.ui.log-in', 'Log in'));
        const submit = async e => {
            e.preventDefault();
            busy(true);
            say(null);
            try {
                if (!hosted) {
                    await signInWithPassword({ email, password: pass.input.value }).catch(err => {
                        throw err.status === 401 ? Error(l10n('workbench.ui.wrong-email-or-password', 'That email and password do not match an account.')) : err;
                    });
                    return await signedIn();
                }
                const r = await fetch('/api/auth/callback/credentials', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-auth-return-redirect': '1' }, body: new URLSearchParams({ email, password: pass.input.value, csrfToken: await csrf(), callbackUrl: SIGNED_IN }) });
                const { url } = await r.json().catch(() => ({}));
                if (!r.ok || !url || new URL(url, location.href).searchParams.get('error'))
                    throw Error(l10n('workbench.ui.wrong-email-or-password', 'That email and password do not match an account.'));
                await signedIn();
            }
            catch (err) {
                say(err.message);
                busy(false);
                pass.input.focus();
            }
        };
        body.replaceChildren(h('form', { class: 'cagi-signin-column is-wide', onSubmit: submit },
            h('h2', { id: title }, l10n('workbench.ui.enter-your-password', 'Enter your password')),
            h('div', { class: 'cagi-signin-stack' }, mail.el, pass.el),
            forgot('cagi-signin-link'),
            status,
            h('div', { class: 'cagi-signin-end' },
                logIn,
                h('button', { type: 'button', class: 'cagi-signin-link', onClick: () => { say(null); first(); } }, l10n('workbench.ui.use-another-way', 'Use another way to sign in')),
                signUp())));
        queueMicrotask(() => pass.input.focus());
    }

    first();
    const overlay = h('div', { class: 'cagi-signin' + (fixed ? ' fixed' : '') }, card);
    if (onClose) {
        overlay.addEventListener('click', e => { if (e.target === overlay)
            onClose(); });
        overlay.addEventListener('keydown', e => { if (e.key === 'Escape')
            onClose(); });
    }
    card.tabIndex = -1;
    return overlay;
}
