/**
 * THE SHELL'S DECLARED OPERATIONS, every module of them (docs/operations-and-tools.md § the shell). One entry per
 * surface, each a pure module beside this one:
 *
 *   { root, messages, operations, agents }
 *
 *   root        the namespace of its message keys (`workbench.world`): `<root>.operations.<id>.label | .description |
 *               .params.<field> | .values.<field>.<value>`, and `<root>.errors.<key>` for a refusal
 *   messages    its English catalog ({ operations, errors? }); es and zh-Hans are in the shell's catalogs
 *               (workbench/messages/<locale>/workbench.json), held by scripts/workbench/i18n.mjs
 *   operations  the declarations ({ id, label, params, run(params, ctx), defaults?, authority?, readOnly? })
 *   agents      [{ op, agent, host?, tool? }]: the operations an agent reaches, each with the surface its tool is made
 *               with (operationAppTool). `host` names the local host's handler that gives `run` its context
 *               (local-host/mcp.mjs HOSTS). Absent, the tool is the platform's: the api Worker makes its record from
 *               the same entry (routes/mcp/_declared.ts `declaredTool`), named `tool` when the platform's name is not
 *               the surface's own (`send_text`)
 *
 * What reads this list: the layer's bundle (appkit-ui/operations/shell.ts passes each declaration through
 * `defineOperation`), the local host's MCP (a tool per `agents` entry with a `host`), the api Worker (a record per entry
 * without one), the shell's catalogs check (i18n.mjs) and check-operations, which holds each entry to its tool. A module here imports no DOM, no network and not the layer.
 */
import { WORLD } from './world-operations.js';
import { DEVICE } from './device-operations.js';
import { RUN } from './run-operations.js';
import { GIT } from './git-operations.js';
import { NETWORK } from './network-operations.js';
import { COMPANY } from './company-operations.js';
import { COMPANY_PEOPLE } from './company-people-operations.js';
import { REVIEW } from './review-operations.js';
import { POSTAL } from './postal-operations.js';
import { PHONE } from './phone-operations.js';
import { MARKET } from './market-operations.js';
import { WEB } from './web-operations.js';
import { RELEASE } from './release-operations.js';

export const SHELL_DECLARED = [WORLD, DEVICE, RUN, GIT, NETWORK, COMPANY, COMPANY_PEOPLE, REVIEW, POSTAL, PHONE, MARKET, WEB, RELEASE];
