"use client";
/**
 * The contacts list: the address book's `.vcf` files, searched as you type. A row edits its card when the address book
 * keeps it whole (`edit`), opens its file when it does not (a photo or several addresses is edited as text), or removes
 * it (only the file goes).
 * Old commandagi drew `RefIndexView` over the account's index; this draws the files that index came from.
 */
import { createElement as h, useEffect, useMemo, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Button, Icons, Input } from '../../../ui/src/index.ts';
import { l10n } from '../../i18n.js';

const initials = c => (c.name || c.email).split(/[\s@.]+/).filter(Boolean).slice(0, 2).map(w => w[0].toUpperCase()).join('') || '?';

export function ContactsList({ contacts, open, edit, remove, writable }) {
    const router = useRouter();
    const pathname = usePathname();
    const searchParams = useSearchParams();
    const urlQ = searchParams?.get('q') ?? '';
    const [q, setQ] = useState(urlQ);
    useEffect(() => { setQ(urlQ); }, [urlQ]);
    useEffect(() => {
        if (!router?.replace)
            return;
        const cur = searchParams?.get('q') ?? '';
        const normalized = q.trim() ? q : '';
        if (normalized === cur)
            return;
        const timer = setTimeout(() => {
            const params = new URLSearchParams(searchParams?.toString?.() ?? '');
            if (q.trim())
                params.set('q', q);
            else
                params.delete('q');
            const qs = params.toString();
            const base = pathname || '/';
            router.replace(qs ? `${base}?${qs}` : base, { scroll: false });
        }, 250);
        return () => clearTimeout(timer);
    }, [q, urlQ, pathname, router, searchParams]);
    const [busy, setBusy] = useState(null);
    const [error, setError] = useState(null);
    const shown = useMemo(() => {
        const needle = q.trim().toLowerCase();
        return needle ? contacts.filter(c => [c.name, c.email, c.organization, c.phone, ...(c.tags ?? [])].some(v => String(v ?? '').toLowerCase().includes(needle))) : contacts;
    }, [contacts, q]);
    const drop = async c => {
        setBusy(c.path);
        setError(null);
        try {
            await remove(c.path);
            router.refresh();
        }
        catch (e) {
            setError(e.message);
        }
        finally {
            setBusy(null);
        }
    };
    return h('div', { className: 'flex flex-col gap-4' },
        h(Input, { name: 'q', type: 'search', shape: 'pill', value: q, onChange: e => setQ(e.target.value), placeholder: l10n('workbench.ui.search-count-contacts', 'Search {count, plural, one {# contact} other {# contacts}}', { count: contacts.length }), 'aria-label': l10n('workbench.ui.search-contacts', 'Search contacts') }),
        error ? h('p', { className: 'text-bad text-sm', role: 'alert' }, error) : null,
        shown.length === 0 ? h('p', { className: 'text-text-soft text-sm' }, q ? l10n('workbench.ui.no-contact-matches', 'No contact matches') : l10n('workbench.ui.no-contacts', 'No contacts')) : h('ul', { className: 'divide-line divide-y rounded-2xl border border-line', 'data-testid': 'contacts' },
            shown.map(c => h('li', { key: c.path, className: 'flex items-center gap-3 px-4 py-3' },
                h('span', { className: 'bg-panel-2 text-text-soft grid h-9 w-9 shrink-0 place-items-center rounded-full text-xs font-semibold', 'aria-hidden': true }, initials(c)),
                h('button', { type: 'button', onClick: () => (edit && c.editable ? edit(c) : open?.(c.path)), title: c.path, className: 'min-w-0 flex-1 text-left' },
                    h('span', { className: 'text-text-strong block truncate text-sm font-medium hover:underline' }, c.name || c.email),
                    h('span', { className: 'text-text-soft block truncate text-xs' }, [c.name ? c.email : null, c.organization, c.phone].filter(Boolean).join(' · '))),
                writable && remove ? h(Button, { size: 'sm', variant: 'ghost', disabled: busy === c.path, onClick: () => drop(c), 'aria-label': l10n('workbench.ui.remove-value', 'Remove {value}', { value: c.name || c.email }) }, h(Icons.Trash, { className: 'h-4 w-4' })) : null))));
}
