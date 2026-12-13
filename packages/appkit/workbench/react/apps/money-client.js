/**
 * The money app's door to the platform (`/money/*` and `/accounts/me/*` through the one platform door /platform/v1;
 * docs/financial-accounts.md § the contract) and the words of a transfer's states, shared by the money app
 * (./money.jsx) and the company's money part (./company-money.jsx).
 */
import { l10n } from '../../i18n.js';
import { call, cloudTransport } from '../../grants.js';
import { pageToken } from '../platform.js';

const transport = () => cloudTransport({ host: !!pageToken(), token: pageToken() });
/** One call to `/money/*` or `/accounts/me/*`. Rejects with the platform's own sentence. */
export const moneyCall = (path, init = {}) => call(transport(), path, init);

export const STATE_WORDS = () => ({
    recorded: l10n('workbench.ui.money-state-recorded', 'Recorded, not sent yet'),
    submitted: l10n('workbench.ui.money-state-submitted', 'Sent to the bank'),
    pending: l10n('workbench.ui.money-state-pending', 'Pending'),
    settled: l10n('workbench.ui.money-state-settled', 'Done'),
    'needs-approval': l10n('workbench.ui.money-state-needs-approval', 'Waits for approval'),
    refused: l10n('workbench.ui.money-state-refused', 'Refused'),
    returned: l10n('workbench.ui.money-state-returned', 'Returned'),
    canceled: l10n('workbench.ui.money-state-canceled', 'Canceled'),
    unknown: l10n('workbench.ui.money-state-unknown', 'Unknown: it may have happened'),
});
