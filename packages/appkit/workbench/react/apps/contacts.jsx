/**
 * The contacts app over plain `.vcf` files (pim-files.js, docs/formats.md): old commandagi's contacts page
 * (web-app-worker routes/app/contacts: page shell, "new contact" sheet, layout messages) over the files. Each `.vcf`
 * is a contact (its first card, keyed by its address). "New contact" writes `contacts/<email>.vcf` (the account
 * drive's layout); a row edits its card (saving a known address updates it), a card the book cannot keep whole opens as
 * text, and remove deletes the file.
 *
 * Two sources (local-pim.jsx): the project's files (default, watched) and, with a linked account, `my account`: the
 * drive's `contacts/` folder, the files the api worker's address book indexes.
 *
 *   /app/contacts                the project's
 *   /app/contacts?on=account     the account's
 */
import { createElement as h } from 'react';
import { createTranslator } from 'next-intl';
import { Icons, Squircle } from '../../../ui/src/index.ts';
import { pages } from '../pages.jsx';
import { appIntl } from '@web/i18n/app';
import { PageShell } from '@web/components/PageShell.tsx';
import { NewContactButton } from '@web/routes/app/contacts/NewContactButton.tsx';
import { loadContacts, saveContact, deleteContact } from './pim-files.js';
import { ContactsList } from './contacts-client.jsx';
import { editContact } from './pim-editors.js';
import { withProjectFiles, sourceFor, SourceSwitch, Notice, unreadableNote } from './local-pim.jsx';
import { FilesWatch } from './watch-client.jsx';
import { l10n } from '../../i18n.js';

/** Replaces the "new contact" server action: writes one file in the shown source. */
const creatorFor = (files, roots) => async input => {
    try {
        await saveContact(files, input, { roots });
        return { ok: true };
    }
    catch (e) {
        return { ok: false, error: e.message };
    }
};

async function ContactsHome({ searchParams }) {
    const { on } = await searchParams;
    const t = createTranslator({ ...(await appIntl()), namespace: 'app.contacts.page' });
    const source = await sourceFor(on, 'contacts');
    const { files, kind, roots } = source;
    const writable = typeof files.write === 'function';
    const { contacts, unreadable } = await loadContacts(files, { roots });
    const newButton = writable ? h(NewContactButton, { create: creatorFor(files, roots) }) : null;
    return h(PageShell, { title: t('title'), subtitle: kind === 'account' ? l10n('workbench.ui.the-vcf-files-in-contacts-of', 'The .vcf files in contacts/ of your account') : l10n('workbench.ui.every-vcf-file-in-value', 'Every .vcf file in {value}', { value: files.name || l10n('workbench.ui.this-folder', 'This folder') }), action: contacts.length ? newButton : null },
        h(FilesWatch, { files, match: p => /\.vcf$/i.test(p) }),
        h(SourceSwitch, { kind, linked: source.linked, project: files.name, href: to => `/app/contacts${to === 'account' ? '?on=account' : ''}` }),
        unreadable.length ? h(Notice, null, unreadableNote(unreadable)) : null,
        !writable ? h(Notice, null, l10n('workbench.ui.this-folder-is-read-only-open-a-folder-to-add-contacts', 'This folder is read-only: open another folder to add contacts')) : null,
        contacts.length === 0
            ? h('div', { className: 'py-10 text-center' },
                h(Squircle, { radius: 10, className: 'bg-panel-2 text-text-soft mx-auto grid h-16 w-16 place-items-center' }, h(Icons.User, { className: 'h-8 w-8' })),
                h('h2', { className: 'text-text-strong mt-5 text-lg font-semibold' }, t('noContactsYet')),
                h('p', { className: 'text-text-soft mx-auto mt-1 max-w-sm' }, t('addSomeoneToAddressBook')),
                newButton ? h('div', { className: 'mt-6 flex justify-center' }, newButton) : null)
            : h(ContactsList, { contacts, writable, edit: c => editContact(files, c), open: typeof files.open === 'function' ? path => files.open(path) : undefined, remove: path => deleteContact(files, path) }));
}

export default withProjectFiles(pages({
    '/app/contacts': { page: ContactsHome }
}, { home: '/app/contacts' }), () => l10n('workbench.ui.the-address-book', 'The address book'));
