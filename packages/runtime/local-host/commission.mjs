/**
 * The bench runner's Node entry (docs/commissioning.md). The walk itself is `world/commission-run.js`, shared with the
 * workbench, so a page driver's checklist is walked by the same steps and earns a report the same way. What is Node's
 * here is the session: the drivers that open in this process (./machine.mjs). `scripts/workbench/commission.mjs` is its
 * command line.
 *
 *   commission({ driver, channel, unit, config, level, options, principal, io, machine, recorder }) → { report, validation }
 */
import { openMachine } from './machine.mjs';
import { commissionRun } from '../../domain/world/commission-run.js';
export const commission = ({ open = openMachine, ...options } = {}) => commissionRun({ ...options, open });
