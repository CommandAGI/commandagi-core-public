/* THE PANE'S EDITORS, AS DATA — which editor opens which file, in the order the pane resolves them.
   `registry.js` mounts this list; `scripts/checks/check-openers.mjs` reads it, because "a file kind with
   nothing that opens it" is not a question the apps registry alone can answer: a pane editor opens a file
   without being an app (`.graph.json` has no app and opens in `graph-explorer`).

   Nothing here touches the DOM at import time (the declaration half of each module is plain data), so a
   Node process can ask this list a question. Keep it the one list: a second copy of these imports drifts
   and then the check answers about editors the pane does not mount. */
import table from './table.js';
import doc from './doc.js';
import gerber from './gerber.js';
import gcode from './gcode.js';
import eda from './eda.js';
import kicad from './kicad.js';
import image from './image.js';
import font from './font.js';
import laserSvg from './laser-svg.js';
import model from './model.js';
import { video } from './video.js';
import stream from './stream.js';
import run from './run.js';
import sim from './sim.js';
import trials from './trials.js';
import tail from './tail.js';
import text from './text.js';
import binary from './binary.js';
import graph from './graph.js';
import chart from './chart.js';
import market from './market.js';
import mail from './mail.js';
import phone from './phone.js';
import postal from './postal.js';
import testplan from './testplan.js';
import rollout from './rollout.js';
import { requirementsEditor, systemEditor, interfaceEditor, flowEditor } from './systems.js';
import release from './release.js';
import logistics from './logistics.js';
import calibration from './calibration.js';
import brand from './brand.js';
import script from './script.js';
import skill from './skill.js';
import supplier from './supplier.js';
import harness from './harness.js';
import firmware from './firmware.js';
import instance from './instance.js';
import connector from './connector.js';
import scout from './scout.js';
import geoPart from './geo-parts.js';
import geoRun from './geo-run.js';
import { triggers, mounts, attachments } from './thread-files.js';
import routing from './routing.js';
import replacement from './replacement.js';
import product from './product.js';
import cart from './cart.js';
import storefront from './storefront.js';
import { opportunity, experiment } from './opportunity.js';
import optimize from './optimize.js';
import declaredForm from './declared-form.js';
import calendarView from './calendar.js';
import webSearch from './web-search.js';
import webPage from './web-page.js';
import dataSource from './data-source.js';
import businessIntelligence from './business-intelligence.js';
import institutionalOps from './institutional-ops.js';
import relationshipGraph from './relationship-graph.js';
import processIntelligence from './process-intelligence.js';

/** `text` is registered with the one extension a new, unnamed text document may start as. `declared-form` is the floor
 *  of every declared document (editors.js `floor`): a kind with no surface of its own opens there, never as code. */
export default [
    graph, market, mail, phone, postal, testplan, rollout, release, logistics, calibration, brand, script, skill, supplier, harness, firmware, instance, connector, scout,
    geoPart, geoRun, triggers, mounts, attachments, routing, replacement, product, cart, storefront, opportunity, experiment, optimize,
    requirementsEditor, systemEditor, interfaceEditor, flowEditor,
    calendarView, webSearch, dataSource, businessIntelligence, institutionalOps, relationshipGraph, processIntelligence, stream, run, sim, trials, table, chart, doc,
    gerber, gcode, eda, kicad, image, font, laserSvg, model, video, tail, webPage,
    declaredForm, { ...text, untitled: '.txt' }, binary,
];
