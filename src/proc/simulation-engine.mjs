// Copyright (c) 2026 Javea Guiri. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See LICENSE file in the project root for full license terms.
// src/proc/simulation-engine.mjs
//
// Simulation engine for workflow step arrays.
// Pure module — no I/O, no AWS SDK, no Slack SDK.
//
// Exports:
//   runLevel0ShapeCheck     — per-step shape against PGC_StepType, composed not hand-authored
//   runSimulation           — full Level 0 + Level 1 + Level 2 validation
//   runLevel1StaticAnalysis — structural analysis only (used by pre-write guards)

import vm from 'vm';
import * as acorn from 'acorn';
import { resolveInput, resolvePath } from './template-resolver.mjs';
import { resolveOutputWrites }       from './state-utils.mjs';

// Known valid routing token pattern — "next", "end", "cancel",
// a bare step key (e.g. "3", "3a", "1R"), or "step:<key>" for backwards compatibility.
const ROUTING_TOKEN_RE = /^(next|end|cancel|step:.+|[a-zA-Z0-9][a-zA-Z0-9_]*)$/;

// MAX_GATE_FIELDS — the most fields one gate may ask for in a single presentation.
// Past this a gate does not degrade, it fails to render at all, and the run wedges
// waiting for a message that was never posted. Enforcing it here catches the design
// before the workflow is registered; without this check the only detection is at
// runtime, with a user already waiting. Mirrors the design budget stated in
// design_workflow_process — a form over this size must become a selection gate that
// picks one record followed by a small form to edit it.
const MAX_GATE_FIELDS = 40;

/** Does a value have this contract type? Text must be non-empty; a number finite. */
function valueHasType(value, type) {
  if (type === 'string') return typeof value === 'string' && value.trim() !== '';
  if (type === 'number') return typeof value === 'number' && Number.isFinite(value);
  if (type === 'array')  return Array.isArray(value);
  if (type === 'object') return value !== null && typeof value === 'object' && !Array.isArray(value);
  return typeof value === type;
}

/** How many group headings a form draws: one wherever a field's group differs from the field before. */
export function countGroupHeadings(fields) {
  let headings = 0;
  let last;
  for (const f of fields ?? []) {
    const group = f?.group;
    if (group !== undefined && group !== null && group !== '' && String(group) !== last) headings += 1;
    last = group === undefined || group === null || group === '' ? undefined : String(group);
  }
  return headings;
}

// WIDGET_OPTION_LIMIT — the most options each form field type can carry. These are
// Slack's element ceilings, mirrored here the same way MAX_GATE_FIELDS mirrors a design
// budget: past them Slack rejects the whole message, so the gate never posts and the run
// wedges waiting for a click on something that was never rendered. The authority is
// callback.mjs's constant of the same name; this copy exists because simulation-engine is
// a pure PROC module and may not import the experience tier to ask. A multi_select has no
// cap: every surface draws a long one within its own limits (Slack pages it, the web lists
// it whole — docs/arch-web-app.md §5.4), so its whole set is what a workflow should give.
const WIDGET_OPTION_LIMIT = {
  select:       100,
  radio:        10,
  checkbox:     10,
};

// ---------------------------------------------------------------------------
// runSimulation — exported for the HTTP simulate-workflow endpoint.
// Called identically from executeSimulate (step type) and simulate-workflow.mjs
// (standalone HTTP handler). No WorkflowRun required.
//
// @param {object[]} steps           — workflow step array to validate
// @param {object|null} mockOutputs  — mock outputs keyed by step number string
// @param {object[]|null} simulationPaths — named execution paths
// @param {object} runInput          — simulated run.input (available as {{input.*}})
// @param {string} [traceId]
// @returns {SimulateWorkflowResponse}
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// buildErrorSummary — the single rendering of why a simulation failed.
//
// Every consumer that needs to tell a human or an LLM what went wrong reads this
// string: create_workflow's failure gates (steps 21c/27), the regeneration brief
// handed to generate_workflow_steps, Novia's simulate_workflow tool, and
// troubleshoot-workflow.mjs. None of them re-derive it — a summary that disagrees
// with `passed` is how a run ends up reporting "no specific issues reported" while
// the engine is holding a real failure.
//
// Only gating issues appear here. Soft warnings are in `issues` for anyone who
// wants them, but they never block a workflow, so they are not "why it failed".
// ---------------------------------------------------------------------------

/**
 * staticOptions / staticSpecialButtons — a gate's `options` and `special_buttons` may each
 * be an inline array OR a {{template}} reference to an array a preceding step built.
 * `buildDialog` resolves both; simulation is a pure function with no local_state, so a
 * template reference contributes no statically-known options — it is not an empty gate,
 * it is an unknown one, and callers must already treat it that way (see `optionsAreStatic`).
 *
 * Returning [] rather than the raw value is what keeps every call site honest. Spreading a
 * string yields its individual characters, and `.find` on one throws outright: L2 crashed
 * with a 500 on `list_entity` step 27 — a live `list_selection` gate whose options are
 * `"{{list_view.gate_options}}"`. Because `register_workflow` refuses any array failing
 * L0+L1+L2, that crash meant no workflow with a dynamic option list could be registered
 * at all.
 */
const staticOptions        = s => (Array.isArray(s?.options)         ? s.options         : []);
const staticSpecialButtons = s => (Array.isArray(s?.special_buttons) ? s.special_buttons : []);

function buildErrorSummary({ shapeIssues = [], staticIssues = [], routingMatrix = null, smokeTest = null }) {
  const lines = [];

  // A warning says so. Every line here used to read the same whether it blocked the write
  // or not, so a warning sat beside an error looking exactly like a second thing to fix —
  // session 1196 spent four repair rounds partly on an option-set warning that was never
  // what refused her patch. The issue objects have carried `severity` all along; only this
  // rendering dropped it.
  const push = (list, cap, prefix) => {
    list.slice(0, cap).forEach(i => {
      const severity = i.severity === 'warning' ? '[warning] ' : '';
      lines.push(`- ${severity}${prefix}Step ${i.step ?? '?'}: ${i.detail || i.check || 'validation issue'}`);
    });
    if (list.length > cap) lines.push(`- ...and ${list.length - cap} more`);
  };

  push(shapeIssues, 8, '[shape] ');
  push(staticIssues, 8, '');
  if (routingMatrix && !routingMatrix.passed) {
    push(routingMatrix.issues ?? [], 5, '[routing] ');
  }
  if (smokeTest && !smokeTest.passed) {
    push((smokeTest.issues ?? []).filter(i => i.hard), 5, '[data-flow] ');
  }

  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Level 0 — shape
//
// The level below L1. L1 asks whether a step array is a coherent program;
// L0 asks whether each element is a step of the type it claims to be. That
// question is answerable on a sketch — a routing topology with no content yet —
// which is why it is the level that replaced the `skeleton` flag: instead of
// running L1 with four checks switched off, a sketch is validated at L0 and a
// filled array at L0+L1+L2.
//
// Every assertion is composed from `PGC_StepType.input_contract` and none is
// written here. The contract's `field` names already encode placement —
// "input.tableName" sits under the step's input object, "gate_type" at the step
// root — so a required field is a dot path resolved against the step. Adding a
// step type, or making one of its fields required, changes what L0 enforces
// with no edit to this file. The hand-authored 5-type `servRequired` map this
// replaces was the same assertion for a fifth of the registry.
//
// The contracts are passed in, never fetched: this module is pure. When they
// are absent L0 reports `ran: false` rather than passing — a validator that
// silently no-ops when its input is missing is worse than no validator, because
// its silence reads as a pass.
// ---------------------------------------------------------------------------

/**
 * @param {object[]} steps
 * @param {object[]|null} stepTypeContracts  PGC_StepType rows — { step_type, input_contract }
 * @returns {{ ran: boolean, passed: boolean, issues: object[], reason?: string }}
 */
export function runLevel0ShapeCheck(steps, { stepTypeContracts = null } = {}) {
  if (!Array.isArray(stepTypeContracts) || stepTypeContracts.length === 0) {
    return {
      ran:    false,
      passed: false,
      issues: [],
      reason: 'PGC_StepType contracts were not supplied — shape was not checked',
    };
  }

  const contractByType = new Map(stepTypeContracts.map(c => [c.step_type, c]));
  const issues = [];

  const checkOne = (step, stepKey, { nested = false } = {}) => {
    const contract = contractByType.get(step?.type);
    if (!contract) {
      issues.push({
        check:         'unknown_step_type',
        step:          stepKey,
        failure_class: 'unknown_step_type',
        detail:        `Step "${stepKey}" has type "${step?.type}", which is not a live step type. Valid types: ${[...contractByType.keys()].sort().join(', ')}`,
      });
      return;
    }

    for (const field of contract.input_contract ?? []) {
      if (!field.required) continue;
      // "input.*" (llm_call's open token set) names a family, not a field.
      if (String(field.field).includes('*')) continue;

      // An item_step's own output_key is never read: the iterator collects each
      // item's return value into frame.results and writes THAT array to its own
      // output_key on the parent frame (run-workflow.mjs:1425, :1434). So a
      // contract requiring output_key states a truth about the step type in
      // top-level position only. This is a rule about nesting, applied once —
      // not a per-type exception list.
      if (nested && field.field === 'output_key') continue;

      // `one_of` — the engine accepts several names for one thing, so requiring a single
      // name would reject a step the engine runs perfectly. executeNotify reads
      // `message_template ?? message`, and L0 rejecting the second form meant a live,
      // working workflow could not be re-registered (flashcard_quiz_session step 20).
      // The requirement is that the group is satisfied, not that a particular name is used.
      const names   = Array.isArray(field.one_of) && field.one_of.length > 0
        ? field.one_of
        : [field.field];
      const present = names.some(name => {
        const v = resolvePath(step, name);
        return v !== undefined && v !== null && v !== '';
      });

      if (!present) {
        const label = names.length > 1
          ? `one of ${names.map(n => `"${n}"`).join(' or ')}`
          : `required field "${field.field}"`;
        issues.push({
          check:         'missing_required_field',
          step:          stepKey,
          failure_class: 'missing_required_field',
          detail:        `${step.type} step "${stepKey}" is missing ${label}. ${field.description ?? ''}`.trim(),
        });
      }
    }
  };

  // An array field may describe its items (`items.properties`): each declared property, when
  // present, must have one of its types — text non-empty — and must come with the properties its
  // `with` names. Composed from the contract like the required check, so a contract that describes
  // its items is enforced with no edit here. A "{{template}}" array is built at run time and is not
  // countable here, as the gate-size check below says too.
  const checkItems = (step, stepKey) => {
    const contract = contractByType.get(step?.type);
    for (const field of contract?.input_contract ?? []) {
      const props = field.items?.properties;
      const value = props ? resolvePath(step, field.field) : undefined;
      if (!Array.isArray(value)) continue;
      value.forEach((item, i) => {
        if (!item || typeof item !== 'object') return;
        const where = `${step.type} step "${stepKey}" ${field.field}[${i}]${item.name ? ` ("${item.name}")` : ''}`;
        for (const [name, rule] of Object.entries(props)) {
          if (item[name] === undefined) continue;
          const types = [].concat(rule.type ?? []);
          if (types.length && !types.some(t => valueHasType(item[name], t))) {
            issues.push({ check: 'malformed_array_item', step: stepKey, failure_class: 'malformed_array_item',
              detail: `${where}: ${name} must be ${types.join(' or ')}. ${field.description ? 'See the contract for ' + field.field + '.' : ''}`.trim() });
          }
          const missing = (rule.with ?? []).filter(w => item[w] === undefined || item[w] === null || item[w] === '');
          if (missing.length) {
            issues.push({ check: 'malformed_array_item', step: stepKey, failure_class: 'malformed_array_item',
              detail: `${where}: ${name} comes with ${missing.join(', ')}, which is missing.` });
          }
        }
      });
    }
  };

  // The envelope every step carries regardless of type. `step` and `type` appear in no
  // input_contract — they are what the contract is selected BY — so composing assertions
  // from the contracts alone leaves the most load-bearing field in the format unchecked.
  // run-workflow compares frame.current_step against `step`; without it nothing routes.
  //
  // Missing it is not a quiet defect downstream. A 19-step array using `step_label`
  // (session 1121) passed shape, then produced seven L1 dead_routing_target issues each
  // reading `Step "undefined" routes to "6" but no step with key "6" exists` — because
  // every key collapsed to the same "undefined" and so every target looked dead. One
  // repeated field-name mistake, reported seven times as something else.
  //
  // Four structural rules, not a per-type list: the maintenance-free property holds.
  const seenKeys = new Set();
  steps.forEach((s, i) => {
    const rawKey = s?.step;
    const where  = `index ${i}`;

    if (rawKey === undefined || rawKey === null || rawKey === '') {
      issues.push({
        check:         'missing_step_key',
        step:          where,
        failure_class: 'missing_step_key',
        detail:        `The step at ${where} has no "step" key. Every step carries "step" — the string the engine routes to, and the only way another step can name it.`,
      });
      return;
    }
    if (typeof rawKey !== 'string') {
      issues.push({
        check:         'non_string_step_key',
        step:          String(rawKey),
        failure_class: 'non_string_step_key',
        detail:        `The step at ${where} has "step": ${JSON.stringify(rawKey)}. Step keys are strings and are compared by exact equality — an unquoted 3 is not the same as "3".`,
      });
      return;
    }
    if (seenKeys.has(rawKey)) {
      issues.push({
        check:         'duplicate_step_key',
        step:          rawKey,
        failure_class: 'duplicate_step_key',
        detail:        `Step key "${rawKey}" appears more than once. Keys are how routing names a step, so a duplicate makes every route to it ambiguous.`,
      });
      return;
    }
    seenKeys.add(rawKey);
  });

  for (const s of steps) {
    const stepKey = String(s?.step);
    checkOne(s, stepKey);
    checkItems(s, stepKey);
    // An iterator's item_step is a step definition and is held to the same
    // contract. It carries no `step` key of its own, so it is reported against
    // its parent's.
    if (s?.type === 'iterator' && s.item_step && typeof s.item_step === 'object') {
      checkOne(s.item_step, `${stepKey}.item_step`, { nested: true });
    }
  }

  return { ran: true, passed: issues.length === 0, issues };
}

export function runSimulation({ steps, mockOutputs, simulationPaths, runInput = {}, stepTypeContracts = null, level = 2, lockedSkeleton = null, traceId }) {
  console.info('simulation-engine: runSimulation — starting', {
    stepCount: steps.length,
    hasMocks:  !!mockOutputs,
    pathCount: Array.isArray(simulationPaths) ? simulationPaths.length : 0,
    level,
    hasContracts: Array.isArray(stepTypeContracts) && stepTypeContracts.length > 0,
    traceId,
  });

  // ── Level 0 — Shape ──────────────────────────────────────────────────────
  const shapeResult = runLevel0ShapeCheck(steps, { stepTypeContracts });

  // Asking for level 0 and supplying no contracts is a caller error, not a pass:
  // the only thing requested is the one thing that could not run.
  if (level === 0 && !shapeResult.ran) {
    return {
      passed:              false,
      level,
      total_issues:        1,
      error_summary:       `- ${shapeResult.reason}`,
      paths_run:           0,
      paths_passed:        0,
      paths_failed:        0,
      shape_analysis:      shapeResult,
      static_analysis:     null,
      state_flow:          {},
      unreferenced_writes: [],
      path_results:        [],
    };
  }

  if (shapeResult.ran && !shapeResult.passed) {
    console.info('simulation-engine: runSimulation — Level 0 failed', {
      issueCount: shapeResult.issues.length, traceId,
    });
    return {
      passed:              false,
      level,
      total_issues:        shapeResult.issues.length,
      error_summary:       buildErrorSummary({ shapeIssues: shapeResult.issues }),
      paths_run:           0,
      paths_passed:        0,
      paths_failed:        0,
      shape_analysis:      shapeResult,
      static_analysis:     null,
      state_flow:          {},
      unreferenced_writes: [],
      path_results:        [],
    };
  }

  if (level === 0) {
    console.info('simulation-engine: runSimulation — Level 0 passed, stopping at requested level', { traceId });
    return {
      passed:              true,
      level,
      total_issues:        0,
      error_summary:       '',
      paths_run:           0,
      paths_passed:        0,
      paths_failed:        0,
      shape_analysis:      shapeResult,
      static_analysis:     null,
      state_flow:          {},
      unreferenced_writes: [],
      path_results:        [],
    };
  }

  // ── Level 1 — Static analysis ────────────────────────────────────────────
  const level1Result  = runLevel1StaticAnalysis(steps);
  const staticIssues  = [...level1Result.issues, ...checkSkeletonDrift(steps, lockedSkeleton)];
  const stateFlow     = level1Result.state_flow;
  const unrefWrites   = level1Result.unreferenced_writes;

  // L1 gates on hard issues only. Until the frozen-date check no L1 issue carried a
  // `severity`, so this filter is a no-op for every pre-existing check and the gate keeps
  // exactly the behaviour it had. A warning must not short-circuit the return below, because
  // doing so would also skip Levels 2a and 2b — an advisory finding cannot be allowed to
  // suppress the data-flow trace.
  const staticHard  = staticIssues.filter(i => i.severity !== 'warning');
  const staticWarn  = staticIssues.filter(i => i.severity === 'warning');

  if (staticHard.length > 0) {
    console.info('simulation-engine: runSimulation — Level 1 failed', {
      issueCount: staticHard.length, warningCount: staticWarn.length, traceId,
    });
    return {
      passed:              false,
      level,
      total_issues:        staticIssues.length,
      error_summary:       buildErrorSummary({ staticIssues }),
      paths_run:           0,
      paths_passed:        0,
      paths_failed:        0,
      shape_analysis:      shapeResult,
      static_analysis:     { passed: false, issues: staticIssues },
      state_flow:          stateFlow,
      unreferenced_writes: unrefWrites,
      path_results:        [],
    };
  }

  // ── Level 2a — Routing matrix (static graph reachability + terminal check) ─
  const routingMatrix = runRoutingMatrix(steps, traceId);

  // ── Level 2b — js_transform smoke test ──────────────────────────────────
  const smokeTest = runJsTransformSmokeTest(steps, traceId, stateFlow);

  // The trace is the thing a reader trusts to say where a key comes from, and for a
  // js_transform L1 can only report the declaration — which is the step's intent, not its
  // effect. The smoke test has just executed the expression under the real output_key rule,
  // so the executed writes replace the declared ones and the declaration is kept alongside
  // when they differ. Without this the trace does not merely omit the defect: it asserts
  // the key exists, and a repair aimed at that assertion is confirmed by the harness.
  for (const [stepKey, { declared, written }] of Object.entries(smokeTest.resolved_writes ?? {})) {
    const flow = stateFlow[stepKey];
    if (!flow) continue;
    flow.writes = [...written].sort();
    if (declared.some(k => !written.includes(k))) flow.declared_writes = [...declared].sort();
  }

  const l2Passed = routingMatrix.passed && smokeTest.passed;

  // Level 1 + 2a + 2b passed check — if no paths supplied, skip legacy path execution.
  if (!Array.isArray(simulationPaths) || simulationPaths.length === 0) {
    console.info('simulation-engine: runSimulation — routing matrix + smoke test complete (no legacy paths)', {
      l2Passed,
      routingMatrixPassed: routingMatrix.passed,
      smokeTestPassed:     smokeTest.passed,
      traceId,
    });
    return {
      passed:              l2Passed,
      level,
      total_issues:        routingMatrix.issues.length + smokeTest.issues.length + staticWarn.length,
      error_summary:       buildErrorSummary({ routingMatrix, smokeTest }),
      paths_run:           0,
      paths_passed:        0,
      paths_failed:        0,
      shape_analysis:      shapeResult,
      static_analysis:     { passed: true, issues: staticWarn },
      state_flow:          stateFlow,
      unreferenced_writes: unrefWrites,
      path_results:        [],
      routing_matrix:      routingMatrix,
      smoke_test:          smokeTest,
    };
  }

  // ── Level 2c — Legacy path execution (kept for diagnostics reference) ────
  // path_results is informational — result.passed is determined by routing_matrix + smoke_test.
  const seenPathNames = new Set();
  const uniquePaths   = simulationPaths.filter(path => {
    if (seenPathNames.has(path.path_name)) return false;
    seenPathNames.add(path.path_name);
    return true;
  });
  const pathResults = uniquePaths.map(
    path => executeSimPath(steps, path, mockOutputs, runInput)
  );

  const pathsPassed = pathResults.filter(r => r.passed).length;
  const pathsFailed = pathResults.filter(r => !r.passed).length;

  const result = {
    passed:              l2Passed,
    level,
    total_issues:        routingMatrix.issues.length + smokeTest.issues.length + staticWarn.length,
    error_summary:       buildErrorSummary({ routingMatrix, smokeTest }),
    paths_run:           pathResults.length,
    paths_passed:        pathsPassed,
    paths_failed:        pathsFailed,
    shape_analysis:      shapeResult,
    static_analysis:     { passed: true, issues: staticWarn },
    state_flow:          stateFlow,
    unreferenced_writes: unrefWrites,
    path_results:        pathResults,
    routing_matrix:      routingMatrix,
    smoke_test:          smokeTest,
  };

  console.info('simulation-engine: runSimulation — complete', {
    passed: result.passed, routingMatrixPassed: routingMatrix.passed,
    smokeTestPassed: smokeTest.passed, pathsRun: result.paths_run,
    pathsPassed, pathsFailed, traceId,
  });

  return result;
}

// ---------------------------------------------------------------------------
// Skeleton drift — did translation invent steps the design never authorised?
// ---------------------------------------------------------------------------

/**
 * The routing skeleton is built from process_design and L1-BFS-validated BEFORE any
 * content is generated; from that point the step set is locked. Translation
 * (generate_workflow_steps) must therefore emit exactly one step per design item —
 * it is a translator, not a designer.
 *
 * It does not always obey. Run 702 shipped 20 steps from a 15-step design: five
 * js_transform steps ("format X into a markdown display", "parse Y") invented at
 * translation time. That is not a cosmetic problem. Those steps were never in the
 * graph the skeleton validated, and they arrive after the consolidation critic has
 * already reviewed the design — so they are invisible to both. A step nobody
 * authorised and nobody reviewed is exactly where redundancy accumulates.
 *
 * The comparison is on the ordered sequence of step TYPES, ignoring `end` steps:
 * translation renumbers step_labels to numeric keys, so keys cannot be compared, and
 * the skeleton builder appends its own `end` even when the design already declared one.
 * Types are enough — an invented step always shows up as an extra type in the sequence.
 *
 * Deterministic, not heuristic: the design either authorised a step or it did not.
 *
 * @param {Array}  steps           The generated step array
 * @param {Array?} lockedSkeleton  The routing_skeleton the design locked, if supplied
 * @returns {Array} issues
 */
function checkSkeletonDrift(steps, lockedSkeleton) {
  if (!Array.isArray(lockedSkeleton) || lockedSkeleton.length === 0) return [];

  const types = arr => arr.filter(s => s.type !== 'end').map(s => s.type);
  const generated = types(steps);
  const locked    = types(lockedSkeleton);

  if (generated.length === locked.length && generated.every((t, i) => t === locked[i])) return [];

  // Report what was added, per type — enough for the correction pass to act on.
  const tally = list => list.reduce((acc, t) => ({ ...acc, [t]: (acc[t] ?? 0) + 1 }), {});
  const genT  = tally(generated);
  const lockT = tally(locked);
  const added = Object.keys(genT)
    .filter(t => (genT[t] ?? 0) > (lockT[t] ?? 0))
    .map(t => `${genT[t] - (lockT[t] ?? 0)}× ${t}`);

  return [{
    check:         'skeleton_drift',
    step:          null,
    failure_class: 'skeleton_drift',
    detail:
      `Translation produced ${generated.length} steps but the locked routing skeleton has ${locked.length}. ` +
      `The step set was fixed when the design was accepted — translation must emit exactly one step per ` +
      `process_design item, never add its own. ` +
      (added.length ? `Steps added that the design never authorised: ${added.join(', ')}. ` : '') +
      `If a gate genuinely needs a preceding formatting or parsing step, that is a design defect: the step ` +
      `belongs in process_design, not here. Re-emit one step per design item, in order.`,
  }];
}

// ---------------------------------------------------------------------------
// Level 1 — Static analysis
// ---------------------------------------------------------------------------

// L1 runs on a filled step array only. A sketch is validated at L0, which is why
// this function no longer takes a `skeleton` flag: the four checks that flag used
// to switch off are unconditional here.
export function runLevel1StaticAnalysis(steps) {
  const issues = [];

  // Build a set of all step keys for dead-target checking
  const stepKeys = new Set(steps.map(s => String(s.step)));

  // Key -> step, so a check that finds the step which WROTE a local_state key can read
  // that step's own definition. Used by the option-set bound check below.
  const stepsByKey = new Map(steps.map(s => [String(s.step), s]));

  // State flow tracking — per-step reads/writes, and global write registry.
  // 'reads'  = base keys this step references via template tokens or input_key/items_key.
  // 'writes' = base keys this step writes to local_state via output_key (step or option level).
  const stateFlow     = {};   // { [step_key]: { reads: string[], writes: string[] } }
  const writtenByStep = {};   // { [key]: first_step_key_that_wrote_it }
  const allReadsEver  = new Set(); // union of all reads across all steps

  // Expression reads of `local_state.X`, held until the loop ends. Unlike the template
  // check, which asks whether a key was written by a step ABOVE this one, this one asks
  // only whether ANY step writes it — a strictly weaker question, and deliberately so.
  // Workflows loop backwards (a gate routes to an earlier step), so a key written later
  // in array order is legitimately read earlier at run time. Refusing on position would
  // fire on correct designs, and a false refusal blocks the repair loop itself.
  const expressionReads = [];  // [{ stepKey, key, source }]

  // Value-shape tracking, for the numeric-index check below. Only two verdicts are
  // worth carrying: a key whose every writer produces a non-array, and everything else.
  //
  // Array-ness is deliberately not proven. A js_transform returns any shape it likes, and
  // an llm_call's schema lives in PGC_Prompt rather than on the step, so "unknown" is the
  // honest verdict for both. Since ANY Level 1 issue fails the whole simulation — and so
  // refuses a register_workflow write — a false positive here costs far more than a miss.
  const keyKind = {};   // { [key]: 'non_array' | 'unknown' }
  const noteKeyKind = (key, kind) => {
    keyKind[key] = (keyKind[key] === undefined || keyKind[key] === kind) ? kind : 'unknown';
  };

  // Build the set of output_key values written by each step at each point
  // in the canonical (top-to-bottom) execution order. This is a conservative
  // approximation — it does not model branching. It catches the common case
  // where a template references a key that is never written by any prior step.
  const outputKeysSoFar = new Set(['input']); // run.input is always available

  for (const s of steps) {
    const stepKey = String(s.step);

    // Check every routing value on this step
    const routingValues = [];
    if (s.on_success) routingValues.push({ field: 'on_success', value: s.on_success });
    if (s.on_else)    routingValues.push({ field: 'on_else',    value: s.on_else });
    if (s.on_complete) routingValues.push({ field: 'on_complete', value: s.on_complete });
    for (const opt of [...staticOptions(s), ...staticSpecialButtons(s)]) {
      if (opt.on_select) routingValues.push({ field: `options[${opt.action ?? opt.value}].on_select`, value: opt.on_select });
    }

    const CONTROL_TOKENS = new Set(['next', 'end', 'cancel']);
    for (const { field, value } of routingValues) {
      const sv = String(value);
      if (!ROUTING_TOKEN_RE.test(sv)) {
        issues.push({
          check:         'unknown_routing_value',
          step:          stepKey,
          failure_class: 'unknown_routing_value',
          detail:        `Step "${stepKey}" field "${field}" has unknown routing value "${sv}". Valid values: next, end, cancel, a bare step key, or step:<key>`,
        });
      }
      // Dead-target check: applies to step:N and bare step keys (any token not next/end/cancel).
      let target = null;
      if (sv.startsWith('step:'))       target = sv.slice(5);
      else if (!CONTROL_TOKENS.has(sv)) target = sv;
      if (target !== null && !stepKeys.has(target)) {
        issues.push({
          check:         'dead_routing_target',
          step:          stepKey,
          failure_class: 'dead_routing_target',
          detail:        `Step "${stepKey}" field "${field}" routes to "${sv}" but no step with key "${target}" exists`,
        });
      }
    }

    // Condition steps must name the branch target explicitly — "next" is ambiguous
    // because it means "whichever step follows in array order", which differs per branch.
    // "step:N" is accepted and normalised the same as a bare key by resolveSimNextKey.
    if (s.type === 'condition') {
      for (const field of ['on_success', 'on_else']) {
        const val = s[field];
        if (val == null) continue;
        const sv = String(val);
        if (sv === 'next') {
          issues.push({
            check:         'condition_routing_invalid',
            step:          stepKey,
            failure_class: 'condition_routing_invalid',
            detail:        `Condition step "${stepKey}" field "${field}" must be a bare step key (e.g. "5"), "step:N", or a terminal token (end, cancel), but got "next". "next" is ambiguous on condition steps — specify the target step key directly.`,
          });
        }
      }
    }

    // Check items_key and item_step for iterator steps
    if (s.type === 'iterator') {
      const baseKey = (s.items_key ?? '').split('.')[0];
      if (baseKey && !outputKeysSoFar.has(baseKey)) {
        issues.push({
          check:         'iterator_source_not_array',
          step:          stepKey,
          failure_class: 'iterator_source_not_array',
          detail:        `Iterator step "${stepKey}" items_key "${s.items_key}" — base key "${baseKey}" has not been written by any prior step. Available keys: ${[...outputKeysSoFar].join(', ')}`,
        });
      }
      if (!s.item_step || typeof s.item_step !== 'object') {
        issues.push({
          check:         'iterator_missing_item_step',
          step:          stepKey,
          failure_class: 'iterator_missing_item_step',
          detail:        `Iterator step "${stepKey}" is missing item_step — the nested step definition to execute per item. Check for "body" or "step_type" fields which are invalid; use "item_step" with "type" instead.`,
        });
      }
    }

    // Check gate has at least one cancel option.
    if (s.type === 'human_gate') {
      // options/special_buttons may be a {{template}} reference resolved at
      // runtime from local_state (e.g. a level-dependent button set) — static
      // analysis can't inspect its eventual contents, so the cancel-option
      // check is skipped for either field once dynamic; on_cancel (checked
      // unconditionally below) still guarantees a cancel path exists.
      const optionsAreStatic = typeof s.options !== 'string' && typeof s.special_buttons !== 'string';
      const allGateOptions = [...staticOptions(s), ...staticSpecialButtons(s)];
      const hasCancel = !optionsAreStatic || allGateOptions.some(o => o.action === 'cancel' || o.value === 'cancel');
      if (!hasCancel) {
        issues.push({
          check:         'missing_cancel_option',
          step:          stepKey,
          failure_class: 'missing_cancel_option',
          detail:        `human_gate step "${stepKey}" has no option with action "cancel"`,
        });
      }

      // An option's condition fails closed at runtime — an expression that cannot compile
      // hides its option on every run, silently. And the cancel option is the one exit a
      // gate is required to offer, so it may never be conditional.
      for (const opt of staticOptions(s)) {
        if (opt?.condition === undefined) continue;
        if (opt.action === 'cancel' || opt.value === 'cancel') {
          issues.push({
            check:         'gate_option_condition_on_cancel',
            step:          stepKey,
            failure_class: 'gate_option_condition_on_cancel',
            detail:        `human_gate step "${stepKey}" puts a condition on its cancel option; the cancel option must always be offered. Remove the condition.`,
          });
          continue;
        }
        try {
          if (typeof opt.condition !== 'string') throw new Error('not a string');
          new vm.Script(`(${opt.condition})`);
        } catch (e) {
          issues.push({
            check:         'gate_option_condition_invalid',
            step:          stepKey,
            failure_class: 'gate_option_condition_invalid',
            detail:        `human_gate step "${stepKey}" option "${opt.action ?? opt.value ?? opt.label}" has a condition that is not a valid JavaScript expression (${e.message}): ${JSON.stringify(opt.condition)}. A condition that cannot be evaluated hides its option on every run.`,
          });
        }
      }

      if (!s.on_cancel || !ROUTING_TOKEN_RE.test(s.on_cancel)) {
        issues.push({
          check:         'missing_on_cancel',
          step:          stepKey,
          failure_class: 'missing_on_cancel',
          detail:        `human_gate step "${stepKey}" is missing on_cancel at the step level. Set on_cancel to "cancel" or a valid step routing token (e.g. "step:cleanup") if cancellation requires a cleanup step first.`,
        });
      }

      // reveal field — both button_label and content must be non-empty strings
      if (s.reveal !== undefined && s.reveal !== null) {
        if (!s.reveal.button_label || typeof s.reveal.button_label !== 'string' || !s.reveal.button_label.trim()) {
          issues.push({
            check:         'reveal_missing_button_label',
            step:          stepKey,
            failure_class: 'reveal_missing_button_label',
            detail:        `human_gate step "${stepKey}" has a reveal field but reveal.button_label is missing or empty.`,
          });
        }
        if (!s.reveal.content || typeof s.reveal.content !== 'string' || !s.reveal.content.trim()) {
          issues.push({
            check:         'reveal_missing_content',
            step:          stepKey,
            failure_class: 'reveal_missing_content',
            detail:        `human_gate step "${stepKey}" has a reveal field but reveal.content is missing or empty.`,
          });
        }
      }

      // Gate size — a statically-declared fields array is countable here. A
      // "{{template}}" reference is built by a preceding js_transform and its length
      // is unknown until then, so it is skipped rather than guessed at; L2's
      // data-flow trace is where a row-count estimate could come from.
      // A group heading is drawn where a field's group changes, and costs what a field does.
      const gateUnits = Array.isArray(s.fields) ? s.fields.length + countGroupHeadings(s.fields) : 0;
      if (gateUnits > MAX_GATE_FIELDS) {
        issues.push({
          check:         'gate_too_many_fields',
          step:          stepKey,
          failure_class: 'gate_too_many_fields',
          detail:        `human_gate step "${stepKey}" declares ${s.fields.length} fields${gateUnits > s.fields.length ? ` and ${gateUnits - s.fields.length} group headings` : ''}; a single gate can present at most ${MAX_GATE_FIELDS}. Past that the gate cannot be rendered at all and the run stalls waiting for it. Redesign as a selection gate that picks ONE record, followed by a small form to edit that record — or drop fields the user did not ask for.`,
        });
      }

      // Option-set bounds — a form field's choices must fit the control that carries
      // them. An inline list is countable here and is refused outright. A list pulled
      // from local_state via options_key is not countable at design time, so the check
      // moves to the thing that DOES bound it: the step that wrote the key. A query with
      // no limit can return the whole table, and a dropdown fed by the whole table is a
      // gate that stops rendering the day the table outgrows the widget — which is a
      // silent stall, not a degraded list. Refusing here forces the filter-or-limit
      // decision into the design, where it can still be made cheaply.
      if (Array.isArray(s.fields)) {
        for (const field of s.fields) {
          if (!field || typeof field !== 'object') continue;
          const cap = WIDGET_OPTION_LIMIT[field.type];
          if (cap === undefined) continue;

          if (Array.isArray(field.options) && field.options.length > cap) {
            issues.push({
              check:         'gate_too_many_options',
              step:          stepKey,
              failure_class: 'gate_too_many_options',
              detail:        `human_gate step "${stepKey}" field "${field.name}" is a ${field.type} with ${field.options.length} inline options; that control accepts at most ${cap}. Past the cap the message is rejected outright and the gate never posts. Use a narrower option set, or split the choice across two gates.`,
            });
            continue;
          }

          if (!field.options_key) continue;
          const baseKey = String(field.options_key).split('.')[0];

          // EVERY writer of the key, not just the first. writtenByStep records the first
          // one, which is the wrong question here: a key written by a bounded query at the
          // top and re-written by an unbounded one inside a loop is unbounded, and checking
          // only the first would pass it. The gate breaks on whichever write ran last.
          const producers = steps.filter(p =>
            String(p.output_key ?? '').split(',').some(k => k.trim().split('.')[0] === baseKey)
          );
          const producer = producers[0];

          if (!producer) {
            issues.push({
              check:         'gate_option_set_unbounded',
              step:          stepKey,
              failure_class: 'gate_option_set_unbounded',
              severity:      'warning',
              detail:        `human_gate step "${stepKey}" field "${field.name}" draws options from "${field.options_key}", but no prior step writes "${baseKey}" — the size of that set cannot be checked here. A ${field.type} accepts at most ${cap} options.`,
            });
            continue;
          }

          // Classify each writer, then take the weakest verdict across all of them. Only two
          // things are knowable from a step definition: a step type that reads rows, and a
          // literal limit on it. Anything else — a js_transform, a limit that is itself a
          // {{token}} resolved at runtime — is genuinely unknowable HERE, and the honest
          // report for unknowable is a warning. Refusal is reserved for the one case that is
          // certain from the text alone: a read with no bound declared at all.
          const verdicts = producers.map((p) => {
            if (!String(p.type).startsWith('serv_')) {
              return { kind: 'unknowable', step: p.step,
                why: `is a ${p.type}, whose output length is not stated anywhere in the step` };
            }
            const declared = p.input?.limit;
            if (declared === undefined) {
              return { kind: 'unbounded', step: p.step, why: 'declares no input.limit' };
            }
            const literal = typeof declared === 'number' ? declared
              : (/^\d+$/.test(String(declared)) ? Number(declared) : null);
            if (literal === null) {
              return { kind: 'unknowable', step: p.step,
                why: `sets input.limit to ${JSON.stringify(declared)}, which resolves at runtime` };
            }
            if (literal > cap) {
              return { kind: 'unbounded', step: p.step, why: `declares input.limit ${literal}` };
            }
            return { kind: 'bounded', step: p.step };
          });

          const unbounded  = verdicts.find(v => v.kind === 'unbounded');
          const unknowable = verdicts.find(v => v.kind === 'unknowable');

          if (unbounded) {
            issues.push({
              check:         'gate_option_set_unbounded',
              step:          stepKey,
              failure_class: 'gate_option_set_unbounded',
              detail:        `human_gate step "${stepKey}" field "${field.name}" is a ${field.type}, which accepts at most ${cap} options, but they come from "${field.options_key}" — written by step "${unbounded.step}", which ${unbounded.why} and can return more rows than that. Filter step "${unbounded.step}" down to one category or search term, or set its input.limit to ${cap} or fewer and let the user narrow the list first.`,
            });
          } else if (unknowable) {
            issues.push({
              check:         'gate_option_set_unbounded',
              step:          stepKey,
              failure_class: 'gate_option_set_unbounded',
              severity:      'warning',
              detail:        `human_gate step "${stepKey}" field "${field.name}" draws options from "${field.options_key}", written by step "${unknowable.step}", which ${unknowable.why}. Its length cannot be checked here — make sure it cannot exceed the ${cap} options a ${field.type} accepts.`,
            });
          }
        }
      }

      // review_object never writes output_key.
      // confirm without context_key is a static yes/no — no output_key.
      // confirm WITH context_key is a dynamic selection gate — output_key IS written by resume_gate.
      const isStaticConfirm = s.gate_type === 'confirm' && !s.context_key;
      if ((s.gate_type === 'review_object' || isStaticConfirm) && s.output_key) {
        issues.push({
          check:         'gate_output_key_invalid',
          step:          stepKey,
          failure_class: 'gate_output_key_invalid',
          detail:        `Gate type "${s.gate_type}" on step "${stepKey}" has output_key but this gate type does not write to local_state. Only text_input and dynamic confirm (with context_key) gates write output_key.`,
        });
      }
    }

    // Check template variables in message_template and input values.
    // condition expressions also use {{}} tokens and are validated here.
    const templatesToCheck = [];
    if (s.message_template) templatesToCheck.push(s.message_template);
    if (s.context_key)      templatesToCheck.push(`{{${s.context_key}}}`);
    // Descend the whole input, not just its top level. A token is just as live inside
    // input.filters[0].value or input.rows[2].amount as it is at input.tableName, and
    // taking only Object.values meant every nested one went unchecked — by both this
    // walk's unresolved-key check and the numeric-index check below. That is why run
    // 735's {{selected_period.0}}, which sits in a filter value, reached production
    // through a clean L1.
    if (typeof s.input === 'object' && s.input !== null) {
      collectTemplateStrings(s.input, templatesToCheck);
    }
    if (s.input_key)  templatesToCheck.push(`{{${s.input_key}}}`);
    if (s.items_key)  templatesToCheck.push(`{{${s.items_key}}}`);
    if (s.type === 'condition' && s.expression) templatesToCheck.push(s.expression);
    // Scan option and special_button description fields — choice gate descriptions
    // are resolved via resolveTemplate at runtime; unresolved refs must be caught here.
    // Skip iterator-scoped options: their tokens resolve against iterator items at runtime,
    // not against local_state, so L1 cannot validate them statically.
    for (const opt of [...staticOptions(s), ...staticSpecialButtons(s)]) {
      if (opt.iterator) continue;
      if (typeof opt.description === 'string' && opt.description) templatesToCheck.push(opt.description);
    }

    // Frozen-date check. A literal date in a step input was written when the workflow was
    // authored and never changes again, so a workflow that means "today" quietly means the
    // day it was built, forever. Twice now from the same author: import_budget_spreadsheet
    // (Sprint 9 D3, three places) and process_receipt step 3, which carried
    // current_date: "Monday, August 10, 2026" into the prompt that supplies the fallback
    // purchase date for every future receipt.
    //
    // A warning, not a failure: a literal date is legitimate when the workflow means that
    // specific date — a filter for a historical cutoff, say — and no static check can tell
    // the two apart. Surfacing it is enough, because the author reads the simulate result
    // before registering, which is exactly where the two live specimens would have been seen.
    if (typeof s.input === 'object' && s.input !== null) {
      const seenDates = new Set();
      for (const [field, raw] of Object.entries(s.input)) {
        for (const str of collectTemplateStrings(raw, [])) {
          if (str.includes('{{')) continue;   // resolved at run time — the correct form
          const literal = matchDateLiteral(str);
          if (!literal || seenDates.has(literal)) continue;
          seenDates.add(literal);
          issues.push({
            check:         'frozen_date_literal',
            step:          stepKey,
            failure_class: 'frozen_date_literal',
            severity:      'warning',
            detail:        `Step "${stepKey}" input.${field} contains the literal date "${literal}", fixed at authoring time. If this is meant to be the current date, it will still be "${literal}" on every future run — compute it at run time in a js_transform step (\`new Date().toISOString().slice(0, 10)\`) and reference that step's output_key instead. Ignore this if the workflow genuinely means that specific date.`,
          });
        }
      }
    }

    const stepReads          = new Set();
    const seenTemplateIssues = new Set();
    for (const template of templatesToCheck) {
      // Nested {{ detection must happen before extractTemplateRefs — e.g.
      // "{{cards.{{index}}.term}}" is structurally unparseable, not a ref error.
      const nestedMatch = /\{\{[^}]*\{\{[^}]*\}\}/.exec(template);
      if (nestedMatch) {
        const issueKey = `nested_template::${nestedMatch[0]}`;
        if (!seenTemplateIssues.has(issueKey)) {
          seenTemplateIssues.add(issueKey);
          issues.push({
            check:         'unsupported_handlebars_syntax',
            step:          stepKey,
            failure_class: 'unsupported_handlebars_syntax',
            detail:        `Step "${stepKey}" contains nested template syntax which is not supported: "${nestedMatch[0]}". Pre-compute the value in a js_transform step and reference the result key instead.`,
          });
        }
        continue;
      }
      const refs = extractTemplateRefs(template);
      for (const ref of refs) {
        // Detect unsupported Handlebars syntax before the standard unresolved-key check.
        // {{#each}}, {{/each}}, {{this}} are not valid tokens — the template resolver
        // only supports {{key.path}} dot-notation.
        const trimmed = ref.trim();
        if (trimmed.startsWith('#') || trimmed.startsWith('/') || trimmed === 'this' || trimmed.startsWith('this.')) {
          const key = `handlebars::${trimmed}`;
          if (!seenTemplateIssues.has(key)) {
            seenTemplateIssues.add(key);
            issues.push({
              check:         'unsupported_handlebars_syntax',
              step:          stepKey,
              failure_class: 'unsupported_handlebars_syntax',
              detail:        `Step "${stepKey}" uses unsupported Handlebars syntax "{{${ref}}}" in a template. Only {{key.path}} dot-notation is supported. Replace {{#each array}}...{{this.prop}}...{{/each}} with indexed access: {{array.0.prop}}, {{array.1.prop}}, etc.`,
            });
          }
          continue;
        }
        // Arithmetic expressions (e.g. "subset_index + 1") are handled by evalExpression at
        // runtime — extract identifiers for tracking but skip the unresolved-key check.
        if (/[\s+\-*%]/.test(ref)) {
          const ids = ref.match(/\b[a-zA-Z_][a-zA-Z0-9_.]*\b/g) ?? [];
          for (const id of ids) {
            const bk = id.split('.')[0];
            if (bk !== 'item') { stepReads.add(bk); allReadsEver.add(bk); }
          }
          continue;
        }
        // Strip bracket notation to extract true base key: "arr[idx].prop" → "arr"
        const baseKey = ref.split('.')[0].replace(/\[.*/, '');
        // Collect read for state_flow tracking (all base keys except iterator-scoped 'item')
        if (baseKey !== 'item') {
          stepReads.add(baseKey);
          allReadsEver.add(baseKey);
        }
        if (baseKey !== 'item' && baseKey !== 'input' && !outputKeysSoFar.has(baseKey)) {
          const key = `unresolved::${baseKey}`;
          if (!seenTemplateIssues.has(key)) {
            seenTemplateIssues.add(key);
            issues.push({
              check:         'unresolved_template_variable',
              step:          stepKey,
              failure_class: 'unresolved_template_variable',
              detail:        `Step "${stepKey}" references "{{${ref}}}" but base key "${baseKey}" has not been written by any prior step. Available keys: ${[...outputKeysSoFar].join(', ')}`,
              suggestion:    findClosestKey([...outputKeysSoFar], baseKey),
            });
          }
        }
        // Numeric indexing on a value that cannot be an array.
        //
        // resolvePath (template-resolver.mjs) special-cases a numeric key only when the
        // current value is an array; on anything else it falls through to cur[key]. So
        // {{period.0}} against the string "2026-07" yields "2" rather than failing —
        // silent, and wrong. Run 735's edit_budget step 5 filtered on year "2" / month
        // "0" and returned zero rows on every run, which L1 passed without comment.
        //
        // Only the segment immediately after the base key is checked. A deeper numeric
        // segment sits on a value this pass knows nothing about.
        const segments = ref.replace(/\[(\d+)\]/g, '.$1').split('.');
        if (segments.length > 1 && /^\d+$/.test(segments[1]) && keyKind[segments[0]] === 'non_array') {
          const key = `numeric_index::${segments[0]}.${segments[1]}`;
          if (!seenTemplateIssues.has(key)) {
            seenTemplateIssues.add(key);
            issues.push({
              check:         'numeric_index_on_non_array',
              step:          stepKey,
              failure_class: 'numeric_index_on_non_array',
              detail:        `Step "${stepKey}" references "{{${ref}}}", indexing "${segments[0]}" by position — but step "${writtenByStep[segments[0]]}" writes "${segments[0]}" as a single value, not an array. Positional indexing resolves against arrays only: on a string it returns one character, and on an object it looks for a field literally named "${segments[1]}". Split the value in a js_transform step and reference the resulting keys.`,
            });
          }
        }
      }
    }

    // Required input fields for serv_* steps were checked here, from a hand-written
    // map of five of the nineteen step types. That is a shape assertion, so it moved
    // to L0 (runLevel0ShapeCheck), where it is composed from PGC_StepType.input_contract
    // and covers every type.

    // Validate filter array element shape and op values for serv_* steps.
    // Skips validation when filters is a template reference string (resolved at runtime).
    const VALID_FILTER_OPS = new Set(['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'like', 'in', 'is_null', 'not_null', 'jsonb_contains', 'jsonb_contained_by']);
    const SERV_FILTER_STEPS = new Set(['serv_query', 'serv_update', 'serv_delete', 'serv_entity_query']);
    if (SERV_FILTER_STEPS.has(s.type)) {
      const rawFilters = s.input?.filters ?? null;
      if (rawFilters !== null && typeof rawFilters !== 'string' && Array.isArray(rawFilters)) {
        for (let fi = 0; fi < rawFilters.length; fi++) {
          const f = rawFilters[fi];
          if (typeof f !== 'object' || f === null) {
            issues.push({
              check:         'serv_step_invalid_filter',
              step:          stepKey,
              failure_class: 'serv_step_invalid_filter',
              detail:        `${s.type} step "${stepKey}" filters[${fi}] must be an object with shape { column, op, value } but got ${JSON.stringify(f)}. Valid ops: eq, neq, gt, gte, lt, lte, like, in, is_null, not_null, jsonb_contains, jsonb_contained_by`,
            });
            continue;
          }
          if (!f.column || typeof f.column !== 'string') {
            issues.push({
              check:         'serv_step_invalid_filter',
              step:          stepKey,
              failure_class: 'serv_step_invalid_filter',
              detail:        `${s.type} step "${stepKey}" filters[${fi}] is missing or invalid "column" field. Each filter must be { column, op, value }.`,
            });
          }
          if (!f.op) {
            issues.push({
              check:         'serv_step_invalid_filter',
              step:          stepKey,
              failure_class: 'serv_step_invalid_filter',
              detail:        `${s.type} step "${stepKey}" filters[${fi}] is missing "op" field. Valid ops: eq, neq, gt, gte, lt, lte, like, in, is_null, not_null, jsonb_contains, jsonb_contained_by`,
            });
          } else if (!VALID_FILTER_OPS.has(f.op)) {
            issues.push({
              check:         'serv_step_invalid_filter_op',
              step:          stepKey,
              failure_class: 'serv_step_invalid_filter_op',
              detail:        `${s.type} step "${stepKey}" filters[${fi}] has invalid op "${f.op}". Valid ops: eq, neq, gt, gte, lt, lte, like, in, is_null, not_null, jsonb_contains, jsonb_contained_by — never use SQL operators like "=", "!=", "contains"`,
            });
          }
        }
      }
    }

    // A field's options_key is a read of local_state, and until now the trace did not
    // model it as one. The gate size checks above already parse the field, so the engine
    // knew about the key and simply never recorded the dependency: review_inventory's
    // step 3 read "page_data" and the trace reported its reads as ["page_meta"] alone.
    // A read nobody records is a read nothing can check.
    if (Array.isArray(s.fields)) {
      for (const field of s.fields) {
        if (!field || typeof field !== 'object' || !field.options_key) continue;
        const baseKey = String(field.options_key).split('.')[0].replace(/\[.*/, '');
        if (baseKey && baseKey !== 'item') {
          stepReads.add(baseKey);
          allReadsEver.add(baseKey);
        }
      }
    }

    // Collect reads made inside expressions. Every expression the engine evaluates
    // against local_state is covered: a js_transform's and a condition's own
    // expression, and the `condition` a gate option or an item_action may carry
    // (both are evaluated by evalCondition against local_state). A hidden option is
    // the quietest failure of the three — an option whose condition names a key
    // nothing writes is never drawn and never accepted, on every run.
    const expressionsOnStep = [];
    if ((s.type === 'js_transform' || s.type === 'condition') && typeof s.expression === 'string') {
      expressionsOnStep.push({ expr: s.expression, source: 'expression' });
    }
    for (const opt of [...staticOptions(s), ...staticSpecialButtons(s)]) {
      if (typeof opt.condition === 'string') {
        expressionsOnStep.push({ expr: opt.condition, source: `option "${opt.action ?? opt.value ?? opt.label}" condition` });
      }
    }
    if (typeof s.item_action?.condition === 'string') {
      expressionsOnStep.push({ expr: s.item_action.condition, source: 'item_action condition' });
    }
    for (const { expr, source } of expressionsOnStep) {
      const { keys, dynamic } = collectExpressionStateReads(expr);
      if (dynamic) continue;   // the keys reached are not knowable from the text
      for (const key of keys) {
        if (key === 'item') continue;   // iterator-scoped binding, not a local_state key
        stepReads.add(key);
        allReadsEver.add(key);
        expressionReads.push({ stepKey, key, source });
      }
    }

    // Collect writes — step-level output_key.
    // Comma-separated output_key registers each listed key individually.
    // Non-string output_key is a workflow defect — report as error.
    const stepWrites = new Set();

    // action_key is a write too: a human_gate carrying one records which option the user
    // chose (run-workflow's resumeGate). Without this the state-flow trace would report
    // the key as never written and reject every workflow that reads its own gate's outcome.
    if (s.action_key && typeof s.action_key === 'string') {
      const baseAction = s.action_key.split('.')[0];
      outputKeysSoFar.add(baseAction);
      stepWrites.add(baseAction);
      // resumeGate writes matchedOption.value ?? action — a single option identity.
      noteKeyKind(baseAction, 'non_array');
      if (!writtenByStep[baseAction]) writtenByStep[baseAction] = stepKey;
    }

    if (s.output_key && typeof s.output_key === 'string') {
      // Every human_gate write path in run-workflow's resumeGate produces one value:
      // choice writes the picked value, text_input/followup_prompt the typed string,
      // dynamic confirm the userResponse, item_action the row's value, and a form gate
      // the collected field map. None of them is an array. Every other step type is
      // unknown here — including serv_query and iterator, which do write arrays, but
      // knowing that adds nothing to a check that only fires on 'non_array'.
      const outKind = s.type === 'human_gate' ? 'non_array' : 'unknown';
      for (const rawKey of s.output_key.split(',')) {
        const baseOut = rawKey.trim().split('.')[0];
        outputKeysSoFar.add(baseOut);
        stepWrites.add(baseOut);
        noteKeyKind(baseOut, outKind);
        if (!writtenByStep[baseOut]) writtenByStep[baseOut] = stepKey;
      }
    } else if (s.output_key !== undefined && s.output_key !== null && s.output_key !== '') {
      issues.push({
        check:         'malformed_output_key',
        step:          stepKey,
        failure_class: 'malformed_output_key',
        detail:        `Step "${stepKey}" output_key must be a string but got ${typeof s.output_key}: ${JSON.stringify(s.output_key)}`,
      });
    }
    // Collect writes — option-level output_key (modal writes on confirm/review_object gates)
    for (const opt of [...staticOptions(s), ...staticSpecialButtons(s)]) {
      if (opt.output_key && typeof opt.output_key === 'string') {
        const baseOut = opt.output_key.split('.')[0];
        outputKeysSoFar.add(baseOut);
        stepWrites.add(baseOut);
        // An option-level output_key carries the modal's inputValue — a typed string.
        noteKeyKind(baseOut, 'non_array');
        if (!writtenByStep[baseOut]) writtenByStep[baseOut] = stepKey;
      } else if (opt.output_key !== undefined && opt.output_key !== null && opt.output_key !== '') {
        issues.push({
          check:         'malformed_output_key',
          step:          stepKey,
          failure_class: 'malformed_output_key',
          detail:        `Step "${stepKey}" option output_key must be a string but got ${typeof opt.output_key}: ${JSON.stringify(opt.output_key)}`,
        });
      }
    }

    stateFlow[stepKey] = { reads: [...stepReads].sort(), writes: [...stepWrites].sort() };
  }

  // An expression that reads a local_state key no step writes.
  //
  // The denominator is every write the engine can make, which is wider than
  // writtenByStep: an iterator's item_step writes its own output_key into the item's
  // local_state, and resumeGate merges that state back onto the parent frame
  // (run-workflow.mjs — the item binding is stripped, the rest survives), so the key
  // IS readable afterwards. Counting only top-level writes would refuse a workflow
  // that collects answers through an iterated gate.
  const writableKeys = new Set(Object.keys(writtenByStep));
  writableKeys.add('input');   // the root frame is seeded with { input: run.input }
  for (const s of steps) {
    const nested = s?.item_step;
    if (!nested || typeof nested !== 'object') continue;
    for (const field of ['output_key', 'action_key']) {
      if (typeof nested[field] !== 'string') continue;
      for (const raw of nested[field].split(',')) {
        const base = raw.trim().split('.')[0];
        if (base) writableKeys.add(base);
      }
    }
  }

  const seenExprReads = new Set();
  for (const { stepKey, key, source } of expressionReads) {
    if (writableKeys.has(key)) continue;
    const dedupe = `${stepKey}::${key}`;
    if (seenExprReads.has(dedupe)) continue;
    seenExprReads.add(dedupe);
    issues.push({
      check:         'expression_reads_unwritten_key',
      step:          stepKey,
      failure_class: 'expression_reads_unwritten_key',
      detail:        `Step "${stepKey}" ${source} reads "local_state.${key}", but no step writes "${key}". ` +
                     `It resolves to undefined on every run — silently, because an expression reading a missing key ` +
                     `does not fail. If the value comes from the run's input it is "local_state.input.${key}"; ` +
                     `otherwise write "${key}" from the step that produces it, or read the key that step does write. ` +
                     `Keys available: ${[...writableKeys].sort().join(', ')}`,
      suggestion:    findClosestKey([...writableKeys], key),
    });
  }

  // Keys written by any step but never referenced in any step's declared inputs.
  // These are advisory warnings — they do not affect the passed/failed result.
  const unreferencedWrites = Object.entries(writtenByStep)
    .filter(([key]) => !allReadsEver.has(key))
    .map(([key, writtenBy]) => ({
      key,
      written_by:  writtenBy,
      note:        `"${key}" is written by step ${writtenBy} but not referenced in any step's declared inputs`,
    }));

  // Deduplicate issues by (check + step + detail) — multiple routing fields
  // pointing to the same dead target generate one issue per field; deduplicate here.
  const seenIssueKeys = new Set();
  const uniqueIssues  = issues.filter(issue => {
    const key = `${issue.check}::${issue.step}::${issue.detail ?? ''}`;
    if (seenIssueKeys.has(key)) return false;
    seenIssueKeys.add(key);
    return true;
  });

  return { issues: uniqueIssues, state_flow: stateFlow, unreferenced_writes: unreferencedWrites };
}

// ---------------------------------------------------------------------------
// Level 2 — Path execution
// ---------------------------------------------------------------------------

function executeSimPath(steps, path, mockOutputs, runInput) {
  const localState     = { input: runInput };
  const transitions    = [];
  let stepVisits       = {};  // step_key → visit count, for loop detection
  let decisionIndex    = 0;

  // Build a map from step key to step definition for fast lookup
  const stepMap = Object.fromEntries(steps.map(s => [String(s.step), s]));

  // Start at the first step
  let currentKey = String(steps[0].step);
  let stepsExecuted = 0;
  const MAX_STEPS    = Math.max(steps.length * 30, 500);
  const MAX_LOOP_ITER = 30; // max times a single step may be visited before treating as loop-exhausted

  while (stepsExecuted < MAX_STEPS) {
    stepsExecuted++;

    if (currentKey === 'end' || currentKey === 'cancel') {
      break;
    }

    const currentStep = stepMap[currentKey];
    if (!currentStep) {
      return {
        path_name:           path.path_name,
        passed:              false,
        steps_executed:      stepsExecuted,
        terminal:            currentKey,
        expected_terminal:   path.expected_terminal,
        failure_step:        currentKey,
        failure_reason:      `Routing reached step key "${currentKey}" which does not exist in the step array`,
        local_state_transitions: transitions,
      };
    }

    stepVisits[currentKey] = (stepVisits[currentKey] ?? 0) + 1;
    if (stepVisits[currentKey] > MAX_LOOP_ITER) {
      // A step was visited more than MAX_LOOP_ITER times — valid loop with many iterations,
      // not an infinite routing cycle. No routing error was found; treat the path as passed.
      return {
        path_name:               path.path_name,
        passed:                  true,
        steps_executed:          stepsExecuted,
        terminal:                path.expected_terminal,
        expected_terminal:       path.expected_terminal,
        loop_limit_reached:      true,
        local_state_transitions: transitions,
      };
    }

    const keysBefore = Object.keys(localState);
    let nextKey;
    let transition = {
      step:                    currentKey,
      type:                    currentStep.type,
      keys_before:             [...keysBefore],
      keys_added:              [],
      template_vars_resolved:  {},
      template_vars_missing:   [],
      status:                  'ok',
    };

    // Find the matching decision entry for this step (if any)
    const decision = (path.decisions ?? []).find(d => String(d.step) === currentKey);

    if (currentStep.type === 'end') {
      transitions.push({ ...transition });
      currentKey = 'end';
      break;
    }

    if (currentStep.type === 'human_gate') {
      if (!decision || decision.outcome !== 'gate') {
        // No explicit decision — auto-continue with the first non-cancel option so that
        // paths which pass through a loop gate en route to a later failure step don't
        // need to enumerate every loop iteration explicitly.
        const defaultOption = staticOptions(currentStep).find(
          o => o.on_select !== 'cancel' && o.action !== 'cancel'
        );
        if (!defaultOption) {
          transition.status = 'failed';
          transitions.push(transition);
          return {
            path_name:           path.path_name,
            passed:              false,
            steps_executed:      stepsExecuted,
            terminal:            currentKey,
            expected_terminal:   path.expected_terminal,
            failure_step:        currentKey,
            failure_reason:      typeof currentStep.options === 'string'
              ? `Path "${path.path_name}" has no decision entry for human_gate step "${currentKey}", whose options are built at runtime (${currentStep.options}). A dynamic option set cannot be auto-continued because simulation has no local_state to resolve it against — declare an explicit gate decision for this step.`
              : `Path "${path.path_name}" has no decision entry for human_gate step "${currentKey}" and no non-cancel default option exists`,
            local_state_transitions: transitions,
          };
        }
        if (currentStep.output_key) {
          localState[currentStep.output_key] = defaultOption.value;
          transition.keys_added.push(currentStep.output_key);
        }
        transition.auto_continued = true;
        // validate reveal.content template refs against localState at suspension time
        const revealMissing = checkRevealContent(currentStep, localState);
        if (revealMissing.length > 0) {
          transition.template_vars_missing.push(...revealMissing);
          transition.status = 'failed';
          transitions.push(transition);
          return {
            path_name:           path.path_name,
            passed:              false,
            steps_executed:      stepsExecuted,
            terminal:            currentKey,
            expected_terminal:   path.expected_terminal,
            failure_step:        currentKey,
            failure_reason:      `Step "${currentKey}" reveal.content references missing key(s): ${revealMissing.join(', ')}. Available keys: ${Object.keys(localState).join(', ')}`,
            local_state_transitions: transitions,
          };
        }
        const onSelect = defaultOption.on_select;
        nextKey = resolveSimNextKey(steps, currentKey, onSelect);
        if (onSelect === 'cancel')      currentKey = 'cancel';
        else if (onSelect === 'end')    currentKey = 'end';
        else                            currentKey = nextKey;
        transitions.push(transition);
        continue;
      }

      // For text_input gates, write the value to local_state
      if (currentStep.gate_type === 'text_input' && decision.output_key) {
        localState[decision.output_key] = decision.value ?? '';
        transition.keys_added.push(decision.output_key);
      }

      // For choice gates, find the option matching user_response (by action or value) and
      // write its value — mirrors what resume_gate does in production.
      if (currentStep.gate_type === 'choice' && currentStep.output_key && decision.user_response !== undefined) {
        const matchedOpt = staticOptions(currentStep).find(
          o => o.action === decision.user_response || o.value === decision.user_response
        );
        localState[currentStep.output_key] = matchedOpt?.value ?? decision.user_response;
        transition.keys_added.push(currentStep.output_key);
      }

      // validate reveal.content template refs against localState at suspension time
      const gateRevealMissing = checkRevealContent(currentStep, localState);
      if (gateRevealMissing.length > 0) {
        transition.template_vars_missing.push(...gateRevealMissing);
        transition.status = 'failed';
        transitions.push(transition);
        return {
          path_name:           path.path_name,
          passed:              false,
          steps_executed:      stepsExecuted,
          terminal:            currentKey,
          expected_terminal:   path.expected_terminal,
          failure_step:        currentKey,
          failure_reason:      `Step "${currentKey}" reveal.content references missing key(s): ${gateRevealMissing.join(', ')}. Available keys: ${Object.keys(localState).join(', ')}`,
          local_state_transitions: transitions,
        };
      }

      // Resolve next step from on_select
      const onSelect = decision.on_select;
      nextKey = resolveSimNextKey(steps, currentKey, onSelect);
      if (onSelect === 'cancel')           currentKey = 'cancel';
      else if (onSelect === 'end')         currentKey = 'end';
      else                                 currentKey = nextKey;

      transitions.push(transition);
      continue;
    }

    if (currentStep.type === 'notify') {
      // notify is a side-effect — advance to next, no output_key
      nextKey = resolveSimNextKey(steps, currentKey, currentStep.on_success ?? 'next');
      transitions.push(transition);
      currentKey = nextKey;
      continue;
    }

    if (currentStep.type === 'iterator') {
      // Simulate one body iteration so body-step state writes reach localState.
      // item is a minimal sentinel so {{item.*}} refs are treated as resolved.
      localState.item = {};
      transition.keys_added.push('item');

      const bodyStep = currentStep.item_step;
      if (bodyStep && typeof bodyStep === 'object') {
        if (bodyStep.type === 'human_gate') {
          // Auto-continue with the first non-cancel option — same policy as outer gates.
          const bodyOpts = Array.isArray(bodyStep.options) ? bodyStep.options : [];
          const defaultBodyOpt = bodyOpts.find(o => o.on_select !== 'cancel' && o.action !== 'cancel');
          if (bodyStep.output_key && typeof bodyStep.output_key === 'string') {
            const baseOut = bodyStep.output_key.split('.')[0];
            localState[baseOut] = defaultBodyOpt?.value ?? null;
            if (!transition.keys_added.includes(baseOut)) transition.keys_added.push(baseOut);
          }
          // Check reveal.content on body gate (item 10)
          const bodyRevealMissing = checkRevealContent(bodyStep, localState);
          if (bodyRevealMissing.length > 0) {
            transition.template_vars_missing.push(...bodyRevealMissing);
            transition.status = 'failed';
            transitions.push(transition);
            return {
              path_name:           path.path_name,
              passed:              false,
              steps_executed:      stepsExecuted,
              terminal:            currentKey,
              expected_terminal:   path.expected_terminal,
              failure_step:        currentKey,
              failure_reason:      `Iterator "${currentKey}" body reveal.content references missing key(s): ${bodyRevealMissing.join(', ')}. Available keys: ${Object.keys(localState).join(', ')}`,
              local_state_transitions: transitions,
            };
          }
        } else if (bodyStep.output_key && typeof bodyStep.output_key === 'string') {
          // For serv_insert, llm_call, js_transform bodies — write a minimal mock value
          const baseOut = bodyStep.output_key.split('.')[0];
          if (!transition.keys_added.includes(baseOut)) {
            localState[baseOut] = {};
            transition.keys_added.push(baseOut);
          }
        }
      }

      // Iterator output_key holds the collected array across all iterations.
      if (currentStep.output_key && typeof currentStep.output_key === 'string') {
        const baseOut = currentStep.output_key.split('.')[0];
        const bodyVal = localState[baseOut];
        localState[baseOut] = bodyVal !== undefined ? [bodyVal] : [];
        if (!transition.keys_added.includes(baseOut)) transition.keys_added.push(baseOut);
      }

      nextKey = resolveSimNextKey(steps, currentKey, currentStep.on_complete ?? 'next');
      transitions.push(transition);
      currentKey = nextKey;
      continue;
    }

    // For steps with a decision entry that signals failure
    if (decision?.outcome === 'failure') {
      const onFailure = currentStep.on_else ?? 'cancel';
      nextKey = resolveSimNextKey(steps, currentKey, onFailure);
      if (onFailure === 'cancel')    currentKey = 'cancel';
      else if (onFailure === 'end') currentKey = 'end';
      else                          currentKey = nextKey;
      transition.status = 'failed';
      transitions.push(transition);
      continue;
    }

    // Steps that produce output — inject mock output
    const mockKey = String(currentKey);
    const mockOutput = mockOutputs?.[mockKey] ?? null;

    // Validate that required template vars in this step's input resolve
    const templatesToCheck = [];
    if (typeof currentStep.input === 'object' && currentStep.input !== null) {
      Object.values(currentStep.input).forEach(v => {
        if (typeof v === 'string') templatesToCheck.push(v);
      });
    }

    for (const tmpl of templatesToCheck) {
      const refs = extractTemplateRefs(tmpl);
      for (const ref of refs) {
        const baseKey = ref.split('.')[0];
        if (baseKey !== 'item' && baseKey !== 'input' && !(baseKey in localState)) {
          transition.template_vars_missing.push(ref);
        } else if (baseKey in localState || baseKey === 'input') {
          transition.template_vars_resolved[ref] = String(localState[baseKey] ?? '').slice(0, 100);
        }
      }
    }

    if (transition.template_vars_missing.length > 0) {
      transition.status = 'failed';
      transitions.push(transition);
      return {
        path_name:           path.path_name,
        passed:              false,
        steps_executed:      stepsExecuted,
        terminal:            currentKey,
        expected_terminal:   path.expected_terminal,
        failure_step:        currentKey,
        failure_reason:      `Template variable(s) missing at step "${currentKey}": ${transition.template_vars_missing.join(', ')}. Available keys: ${Object.keys(localState).join(', ')}`,
        local_state_transitions: transitions,
      };
    }

    // Write mock output to local_state.
    // Comma-separated output_key writes to each listed key; if mockOutput is an object
    // containing the key, use that value — otherwise write the whole mockOutput to each key.
    if (currentStep.output_key && typeof currentStep.output_key === 'string' && mockOutput !== null) {
      for (const rawKey of currentStep.output_key.split(',')) {
        const baseOut = rawKey.trim().split('.')[0];
        if (!localState[baseOut]) {
          const val = (typeof mockOutput === 'object' && mockOutput !== null && baseOut in mockOutput)
            ? mockOutput[baseOut]
            : mockOutput;
          localState[baseOut] = val;
          transition.keys_added.push(baseOut);
        }
      }
    }

    nextKey = resolveSimNextKey(steps, currentKey, currentStep.on_success ?? 'next');
    transitions.push(transition);
    currentKey = nextKey;
  }

  // If MAX_STEPS exhausted without reaching a terminal, treat as loop-exhausted (same as MAX_LOOP_ITER).
  if (stepsExecuted >= MAX_STEPS && currentKey !== 'end' && currentKey !== 'cancel') {
    return {
      path_name:               path.path_name,
      passed:                  true,
      steps_executed:          stepsExecuted,
      terminal:                path.expected_terminal,
      expected_terminal:       path.expected_terminal,
      loop_limit_reached:      true,
      local_state_transitions: transitions,
    };
  }

  // Determine actual terminal
  let terminal;
  if (currentKey === 'end' || stepMap[currentKey]?.type === 'end') terminal = 'end';
  else if (currentKey === 'cancel') terminal = 'cancelled';
  else terminal = currentKey;

  const passed = terminal === path.expected_terminal;

  return {
    path_name:               path.path_name,
    passed,
    steps_executed:          stepsExecuted,
    terminal,
    expected_terminal:       path.expected_terminal,
    failure_step:            passed ? undefined : (transitions.findLast(t => t.type !== 'end') ?? transitions[transitions.length - 1])?.step ?? currentKey,
    failure_reason:          passed ? undefined : `Path ended at "${terminal}" but expected "${path.expected_terminal}"`,
    local_state_transitions: transitions,
  };
}

// ---------------------------------------------------------------------------
// Level 2a — Routing matrix
// ---------------------------------------------------------------------------

function runRoutingMatrix(steps, traceId) {
  const issues  = [];
  const stepKeys = new Set(steps.map(s => String(s.step)));

  // Resolve a single routing value to a concrete target key.
  const resolveTarget = (stepKey, value) => {
    if (!value) return null;
    const sv = String(value);
    if (sv === 'end' || sv === 'cancel') return sv;
    if (sv === 'next') {
      const idx = steps.findIndex(s => String(s.step) === stepKey);
      if (idx !== -1 && idx < steps.length - 1) return String(steps[idx + 1].step);
      return 'end';
    }
    if (sv.startsWith('step:')) return sv.slice(5);
    return sv; // bare step key or dead target — L1 validates existence separately
  };

  // Build adjacency list
  const edges = {};
  for (const s of steps) {
    const key     = String(s.step);
    const targets = new Set();

    if (s.type === 'end') {
      targets.add('end');
    } else if (s.type === 'condition') {
      const tt = resolveTarget(key, s.on_success);
      const ft = resolveTarget(key, s.on_else);
      if (tt) targets.add(tt);
      if (ft) targets.add(ft);
    } else if (s.type === 'human_gate') {
      for (const opt of [...staticOptions(s), ...staticSpecialButtons(s)]) {
        const ot = resolveTarget(key, opt.on_select);
        if (ot) targets.add(ot);
      }
      // on_success and on_else are step-level routing fields present in skeleton
      // steps (before options are added) and used as defaults in full steps.
      for (const field of ['on_success', 'on_else', 'on_cancel']) {
        if (s[field]) { const t = resolveTarget(key, s[field]); if (t) targets.add(t); }
      }
    } else {
      const st = resolveTarget(key, s.on_success ?? 'next');
      if (st) targets.add(st);
      for (const field of ['on_else', 'on_complete', 'on_empty', 'on_error']) {
        if (s[field]) {
          const t = resolveTarget(key, s[field]);
          if (t) targets.add(t);
        }
      }
    }

    edges[key] = targets;
  }

  // BFS from first step to find reachable set
  const startKey = String(steps[0].step);
  const reachable = new Set([startKey]);
  const queue     = [startKey];

  while (queue.length > 0) {
    const cur = queue.shift();
    for (const target of (edges[cur] ?? [])) {
      if (!reachable.has(target)) {
        reachable.add(target);
        if (stepKeys.has(target)) queue.push(target);
      }
    }
  }

  // Flag unreachable non-end steps
  for (const s of steps) {
    const key = String(s.step);
    if (s.type === 'end') continue; // dead end steps are harmless dead code
    if (!reachable.has(key)) {
      issues.push({
        check:         'unreachable_step',
        step:          key,
        failure_class: 'unreachable_step',
        detail:        `Step "${key}" is not reachable from the workflow entry point. No execution path leads to this step.`,
      });
    }
  }

  // Iterative fixpoint: which steps can reach a terminal ('end' or 'cancel')?
  const canReachTerminal = new Set(['end', 'cancel']);
  let changed = true;
  while (changed) {
    changed = false;
    for (const key of stepKeys) {
      if (canReachTerminal.has(key)) continue;
      if ([...(edges[key] ?? [])].some(t => canReachTerminal.has(t))) {
        canReachTerminal.add(key);
        changed = true;
      }
    }
  }

  // Flag reachable steps with no path to a terminal
  for (const s of steps) {
    const key = String(s.step);
    if (!reachable.has(key)) continue; // already flagged unreachable
    if (!canReachTerminal.has(key)) {
      issues.push({
        check:         'no_terminal_path',
        step:          key,
        failure_class: 'no_terminal_path',
        detail:        `Step "${key}" is reachable but has no execution path that leads to a terminal state ("end" or "cancel"). Check routing on this step and its successors for cycles.`,
      });
    }
  }

  const reachableCount = [...reachable].filter(k => stepKeys.has(k)).length;

  return {
    passed:            issues.length === 0,
    reachable_count:   reachableCount,
    unreachable_count: steps.length - reachableCount,
    issues,
  };
}

// ---------------------------------------------------------------------------
// Level 2b — js_transform smoke test
// ---------------------------------------------------------------------------

function mockValueForType(stepType) {
  if (stepType === 'serv_query')        return [{ id: 1 }];
  if (stepType === 'serv_entity_query') return { id: 1 };
  if (stepType === 'serv_insert')       return { id: 1 };
  if (stepType === 'serv_update')       return { updated: 1 };
  if (stepType === 'serv_delete')       return { deleted: 1 };
  if (stepType === 'llm_call')          return {};
  if (stepType === 'human_gate')        return 'mock_value';
  return {};
}

// Scan expression for `local_state.X[` patterns — keys used as arrays.
function inferMockArrayKeys(expr) {
  const keys = new Set();
  const indexRe  = /local_state\.(\w+)\s*\[/g;
  const methodRe = /local_state\.(\w+)\.(slice|map|filter|find|findIndex|forEach|some|every|reduce|includes|length|push|pop|shift|unshift)\b/g;
  let m;
  while ((m = indexRe.exec(expr))  !== null) keys.add(m[1]);
  while ((m = methodRe.exec(expr)) !== null) keys.add(m[1]);
  return keys;
}

// Scan expression for `[local_state.X]` patterns — keys used as numeric indices.
function inferMockIndexKeys(expr) {
  const keys = new Set();
  const re = /\[\s*local_state\.(\w+)\s*\]/g;
  let m;
  while ((m = re.exec(expr)) !== null) keys.add(m[1]);
  return keys;
}

// Which local_state keys does an expression READ?
//
// The data-flow trace collects reads from {{tokens}}, input_key and items_key. An
// expression reading `local_state.X` was invisible to it in both directions: the key
// was not recorded as a read, so nothing could ask whether any step writes it, and
// `readersOf` could not see the reader when deciding how serious a dropped write was.
// review_inventory v7 is the specimen — step 4 returned merged_selection against an
// output_key that did not declare it, steps 5b/5d read `local_state.merged_selection`,
// and L0/L1/L2 passed the workflow because every reader was an expression reader.
//
// Parsed rather than pattern-matched: a regex cannot tell `local_state.foo` from the
// same text inside a string literal, and a false refusal here blocks the repair loop
// that would fix it.
//
// `dynamic` is the honest verdict when the expression takes hold of `local_state`
// itself — destructured, passed to a function, or indexed by a computed value. The
// keys reached that way are not knowable from the text, so the caller reports nothing
// rather than guessing.
function collectExpressionStateReads(expr) {
  const keys = new Set();
  if (typeof expr !== 'string' || !expr.trim()) return { keys, dynamic: false, parsed: false };

  let ast;
  try {
    // Wrapped the same way the smoke test and step-executor compile it.
    ast = acorn.parse(`(${expr})`, { ecmaVersion: 2022 });
  } catch {
    // Unparseable text is js_transform_syntax_error's business, not this check's.
    return { keys, dynamic: false, parsed: false };
  }

  let dynamic = false;
  const visit = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const n of node) visit(n); return; }
    if (!node.type) return;

    if (node.type === 'MemberExpression' && node.object?.type === 'Identifier' && node.object.name === 'local_state') {
      if (!node.computed && node.property?.type === 'Identifier')      keys.add(node.property.name);
      else if (node.computed && node.property?.type === 'Literal')     keys.add(String(node.property.value));
      else                                                             dynamic = true;
    }
    // `local_state` used as a value in its own right — the keys it yields are not
    // recoverable from the expression text.
    if (node.type === 'VariableDeclarator' && node.init?.type === 'Identifier' && node.init.name === 'local_state') dynamic = true;
    if (node.type === 'CallExpression') {
      for (const a of node.arguments ?? []) if (a?.type === 'Identifier' && a.name === 'local_state') dynamic = true;
    }
    if (node.type === 'SpreadElement' && node.argument?.type === 'Identifier' && node.argument.name === 'local_state') dynamic = true;

    for (const k of Object.keys(node)) {
      if (k === 'type' || k === 'start' || k === 'end') continue;
      visit(node[k]);
    }
  };
  visit(ast);

  return { keys, dynamic, parsed: true };
}

// ---------------------------------------------------------------------------
// Step-input contract validation (data-flow trace)
//
// Resolves each step's declared input fields against mockState — which by
// this point in the loop already holds the real js_transform-computed
// output of every prior step — and checks the resolved value's shape
// against the same contracts table.mjs enforces at runtime. Catches shape
// mismatches (e.g. a js_transform building a nested filter-group array
// instead of a flat filter array) at create time instead of on first
// execution. Resolution reuses resolveInput/resolvePath from
// template-resolver.mjs — the same functions step-executor.mjs uses at
// runtime — so simulation and execution never diverge in interpretation.
// ---------------------------------------------------------------------------

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function filterArrayShape(value) {
  if (!Array.isArray(value)) return 'must be an array';
  for (const f of value) {
    if (!isPlainObject(f) || !f.column) return 'each filter must be an object with a column field';
  }
  return null;
}

function plainObjectShape(value) {
  return isPlainObject(value) ? null : 'must be a non-null object';
}

function arrayOfObjectsShape(value) {
  if (!Array.isArray(value)) return 'must be an array';
  for (const item of value) {
    if (!isPlainObject(item)) return 'each item must be an object';
  }
  return null;
}

// serv_insert's `row` is one row object, or an array of row objects written as a single
// batch (step-executor.mjs executeServInsert → insertRows) — the contract declares
// object|array. An empty array is a batch of nothing, which SERV accepts as a no-op.
// Holding it to plainObjectShape refused every batch insert, and once the repair path
// validated the merged array, that refusal blocked any patch to a workflow holding one.
function rowOrRowsShape(value) {
  return Array.isArray(value) ? arrayOfObjectsShape(value) : plainObjectShape(value);
}

function arrayShape(value) {
  return Array.isArray(value) ? null : 'must be an array';
}

function arrayOfStringsShape(value) {
  if (!Array.isArray(value)) return 'must be an array';
  for (const item of value) {
    if (typeof item !== 'string') return 'each item must be a string';
  }
  return null;
}

// vectorSearch is embedded before the query runs: SERV takes plain text and calls
// embedText on it. A queryText that resolves to anything but a string reaches
// embed-client.mjs as `text.trim is not a function` — an error naming neither the
// step nor the field. table.mjs rejects a missing column or queryText; this states
// the same contract early, against the value the trace has actually resolved.
//
// Types only, never emptiness: mock input is empty, so a templated queryText
// resolves to "" on every correct workflow. Empty is a runtime data condition and
// table.mjs already refuses it; a non-string is a design defect and this is the
// only layer that sees it before the run.
function vectorSearchShape(value) {
  if (!isPlainObject(value)) return 'must be a non-null object';
  if (typeof value.column !== 'string') {
    return `column must be a string, got ${JSON.stringify(value.column)}`;
  }
  if (typeof value.queryText !== 'string') {
    return `queryText must be a string — it is embedded as plain text — got ${JSON.stringify(value.queryText)}`;
  }
  for (const numeric of ['threshold', 'limit']) {
    if (value[numeric] !== undefined && typeof value[numeric] !== 'number') {
      return `${numeric} must be a number, got ${JSON.stringify(value[numeric])}`;
    }
  }
  return null;
}

// { stepType: { fieldName: validatorFn } } — fields resolved from step.input
// via resolveInput. Mirrors table.mjs's own runtime validators (validateFilters,
// insertRow/updateRows/upsertRows shape checks) — these fields throw a hard
// error at runtime today, so a mismatch here is a hard L2 failure.
const STEP_INPUT_CONTRACTS = {
  serv_query:  { filters: filterArrayShape, vectorSearch: vectorSearchShape },
  serv_update: { filters: filterArrayShape, updates: plainObjectShape },
  serv_delete: { filters: filterArrayShape },
  serv_insert: { row: rowOrRowsShape, rows: arrayOfObjectsShape },
  serv_upsert: { rows: arrayOfObjectsShape, matchColumns: arrayOfStringsShape },
};

// { stepType: [{ field, validate }] } — dot-path fields (not {{ }}-wrapped)
// resolved via resolvePath directly against mockState. These fields fall
// back silently at runtime (`?? []` / `?? {}`) rather than throwing, so a
// mismatch here is a soft warning, not a hard failure.
const STEP_PATH_CONTRACTS = {
  iterator:   [{ field: 'items_key',   validate: arrayShape }],
  human_gate: [{ field: 'context_key', validate: arrayShape }],
};

// Bare "{{key.path}}" single-token template — matches the same pattern
// resolveInput treats as a whole-value passthrough (see template-resolver.mjs).
const BARE_TEMPLATE_RE = /^\{\{([^}]+)\}\}$/;

// True when any bare "{{key}}" anywhere in a field's raw value — the field itself, or a
// leaf of the object/array it is built from — reads a key whose own computation was
// inconclusive. A nested token is inherited just as much as a top-level one, and the
// mock value behind it is a placeholder either way.
//
// Run input the simulation was not given is inconclusive for the same reason: the caller
// supplies it, so its shape is unknown here, and an unresolved token otherwise reaches the
// shape check as its own literal text. Whether a caller supplies it is checked where a run
// is started. A key a prior step writes is not exempt — a path that misses there is a
// defect the check must still report.
function readsUncertainKey(raw, uncertainKeys, mockState) {
  if (typeof raw === 'string') {
    const bareMatch = raw.trim().match(BARE_TEMPLATE_RE);
    if (!bareMatch) return false;
    const path = bareMatch[1].trim();
    const base = path.split('.')[0];
    return uncertainKeys.has(base) || (base === 'input' && resolvePath(mockState, path) === undefined);
  }
  if (Array.isArray(raw)) return raw.some(v => readsUncertainKey(v, uncertainKeys, mockState));
  if (isPlainObject(raw)) return Object.values(raw).some(v => readsUncertainKey(v, uncertainKeys, mockState));
  return false;
}

function checkStepInputContracts(s, mockState, issues, uncertainKeys) {
  const key = String(s.step);

  const inputContracts = STEP_INPUT_CONTRACTS[s.type];
  if (inputContracts && s.input) {
    for (const [field, validate] of Object.entries(inputContracts)) {
      const raw = s.input[field];
      if (raw === undefined) continue; // optional field not present on this step

      // A field whose entire value is inherited from a step whose own smoke-test
      // computation was inconclusive (threw, timed out, or returned undefined)
      // cannot be confidently shape-checked — the mock state at that key is a
      // placeholder fallback, not the step's real output. Skip rather than
      // report a mismatch: absence of confirmation is not proof of a defect.
      // Same reasoning applies to loop-accumulated state a single forward pass
      // over the step array can only partially reconstruct (flat-loop patterns
      // that iterate many times before a downstream step consumes the result).
      if (readsUncertainKey(raw, uncertainKeys, mockState)) continue;

      const resolved = resolveInput(raw, mockState);
      const problem = validate(resolved);
      if (problem) {
        issues.push({
          check:         'serv_input_shape_mismatch',
          step:          key,
          failure_class: 'serv_input_shape_mismatch',
          detail:        `Step "${key}" (${s.type}) input.${field} ${problem}. Resolved value: ${JSON.stringify(resolved)}`,
        });
      }
    }
  }

  const pathContracts = STEP_PATH_CONTRACTS[s.type];
  if (pathContracts) {
    for (const { field, validate } of pathContracts) {
      const raw = s[field];
      if (typeof raw !== 'string' || !raw) continue;
      const resolved = resolvePath(mockState, raw);
      if (resolved === undefined) continue; // unresolved path is a separate concern, not a shape mismatch
      const problem = validate(resolved);
      if (problem) {
        issues.push({
          check:         'serv_input_shape_mismatch',
          step:          key,
          failure_class: 'serv_input_shape_mismatch',
          severity:      'warning',
          detail:        `Step "${key}" (${s.type}) ${field} ("${raw}") ${problem}. Resolved value: ${JSON.stringify(resolved)}`,
        });
      }
    }
  }
}

function runJsTransformSmokeTest(steps, traceId, stateFlow = {}) {
  const issues        = [];
  let stepsTested     = 0;
  const mockState     = { input: {} };
  // Base output_keys whose mockState value is a placeholder fallback rather
  // than a real computed result — see checkStepInputContracts.
  const uncertainKeys = new Set();
  // What each js_transform's expression actually wrote, keyed by step. The L1 trace can
  // only model the declaration; this is the executed truth, and runSimulation folds it
  // back into state_flow so the trace reports what local_state would really hold.
  const resolvedWrites = {};

  // Every OTHER step whose recorded reads include this base key. Reachability is not
  // asserted — a key read on any branch is a key the workflow depends on.
  const readersOf = (baseKey, writerStepKey) =>
    Object.entries(stateFlow)
      .filter(([st, flow]) => st !== writerStepKey && (flow?.reads ?? []).includes(baseKey))
      .map(([st]) => st);

  for (const s of steps) {
    const key = String(s.step);

    checkStepInputContracts(s, mockState, issues, uncertainKeys);

    if (s.type === 'js_transform') {
      const expr = s.expression;
      if (typeof expr === 'string' && expr.trim()) {
        stepsTested++;
        let result;
        let threwSyntax  = false;
        let threwRuntime = false;

        // Augment mockState with inferred shapes before running the expression.
        // Keys accessed as arrays get [{ id: 1 }]; keys used as numeric indices get 0.
        // This prevents false-positive void_return and runtime_error failures when the
        // expression is valid but mock state doesn't match real data shapes.
        for (const k of inferMockArrayKeys(expr)) {
          if (!Array.isArray(mockState[k])) mockState[k] = [{ id: 1 }];
        }
        for (const k of inferMockIndexKeys(expr)) {
          if (typeof mockState[k] !== 'number') mockState[k] = 0;
        }

        // When input_key is set, step-executor binds resolvePath(local_state, input_key) as
        // 'items'. Mirror that here, dot paths included, so expressions using 'items' see
        // what the engine would hand them — a flat lookup left every "a.b" input_key
        // undefined in simulation while the engine resolved it.
        const itemsVal = (s.input_key && typeof s.input_key === 'string')
          ? resolvePath(mockState, s.input_key)
          : undefined;

        // Compile before running. A SyntaxError can also be THROWN by running code —
        // JSON.parse on a value the mock state cannot supply is the common case — and that
        // is a data-dependent runtime failure, not a defect in the expression's text.
        // Classifying by error name alone refused working expressions as unparseable.
        let compiled = false;
        try {
          const script  = new vm.Script(`(${expr})`);
          compiled      = true;
          const sandbox = { local_state: mockState, items: itemsVal };
          result = script.runInNewContext(sandbox, { timeout: 500 });
        } catch (err) {
          if (!compiled) {
            threwSyntax = true;
            issues.push({
              check:         'js_transform_syntax_error',
              step:          key,
              failure_class: 'js_transform_syntax_error',
              detail:        `js_transform step "${key}" expression has a syntax error: ${err.message}`,
            });
          } else if (err.message?.includes('Script execution timed out')) {
            threwRuntime = true;
            issues.push({
              check:         'js_transform_runtime_error',
              step:          key,
              failure_class: 'js_transform_runtime_error',
              severity:      'warning',
              detail:        `js_transform step "${key}" expression timed out after 500ms — possible infinite loop.`,
            });
          } else {
            threwRuntime = true;
            issues.push({
              check:         'js_transform_runtime_error',
              step:          key,
              failure_class: 'js_transform_runtime_error',
              severity:      'warning',
              detail:        `js_transform step "${key}" threw a runtime error against mock state: ${err.message}. This may be a false positive if the expression relies on real data shapes.`,
            });
          }
        }

        if (!threwSyntax && !threwRuntime && result === undefined) {
          issues.push({
            check:         'js_transform_void_return',
            step:          key,
            failure_class: 'js_transform_void_return',
            detail:        `js_transform step "${key}" expression returned undefined with mock state. Ensure the expression evaluates to a value, not a statement.`,
          });
        }

        // Propagate result to mockState for downstream steps, through the same
        // output_key rule run-workflow.mjs applies — so what the trace models is what
        // the engine would actually leave in local_state, including an object return
        // nested under a single output_key.
        if (s.output_key && typeof s.output_key === 'string') {
          const isFallback = threwSyntax || threwRuntime || result === undefined;
          // A fallback stands in for a computation that produced no value: there is
          // nothing to destructure, so every declared key gets the placeholder.
          let writes = [];
          if (isFallback) {
            writes = s.output_key.split(',').map(k => ({ key: k.trim(), value: {} })).filter(w => w.key);
          } else {
            try {
              writes = resolveOutputWrites(s.output_key, result);
            } catch (err) {
              // A comma list over a value that cannot carry named keys. The engine throws
              // on this at runtime; catching it here turns a run-ending defect into a
              // pre-registration failure naming the step.
              issues.push({
                check:         'output_key_destructure_mismatch',
                step:          key,
                failure_class: 'output_key_destructure_mismatch',
                detail:        `js_transform step "${key}" ${err.message}`,
              });
            }
          }
          for (const { key, value } of writes) {
            const baseOut = key.split('.')[0];
            if (!(baseOut in mockState)) {
              mockState[baseOut] = value;
              if (isFallback) uncertainKeys.add(baseOut);
            }
          }

          // What the expression returned, against what the step declared. resolveOutputWrites
          // matches a comma list by NAME: a declared key the object omits is skipped, and a
          // returned key nothing declares is discarded. Both losses are silent, and the trace
          // reported the declaration either way — so a step that wrote nothing at all read back
          // as a step that wrote both its keys.
          //
          // A fallback carries no return to compare, and a subset return is legitimate
          // (create_workflow step 21a writes skeleton_error_summary only when there is one),
          // so this reports rather than refuses — until a later step reads the dropped key,
          // which is the point at which a subset stops being a choice and becomes a defect.
          if (!isFallback) {
            const declared = s.output_key.split(',').map(k => k.trim().split('.')[0]).filter(Boolean);
            const written  = writes.map(w => w.key.split('.')[0]);
            resolvedWrites[key] = { declared, written };

            if (declared.length > 1) {
              const notReturned = declared.filter(k => !written.includes(k));
              if (notReturned.length > 0) {
                const returnedKeys  = (result && typeof result === 'object' && !Array.isArray(result))
                  ? Object.keys(result) : [];
                const undeclared    = returnedKeys.filter(k => !declared.includes(k));
                const consumers     = notReturned.filter(k => readersOf(k, key).length > 0);
                const spare         = undeclared.length > 0
                  ? ` The expression returns ${undeclared.map(k => `"${k}"`).join(', ')}, which the step does not declare — that value is discarded.`
                  : '';
                const consumed      = consumers.length > 0
                  ? ` Step${consumers.length > 1 ? 's' : ''} ${[...new Set(consumers.flatMap(k => readersOf(k, key)))].map(st => `"${st}"`).join(', ')} read ${consumers.map(k => `"${k}"`).join(', ')}, and will resolve against nothing.`
                  : '';
                issues.push({
                  check:         'output_key_not_returned',
                  step:          key,
                  failure_class: 'output_key_not_returned',
                  ...(consumers.length > 0 ? {} : { severity: 'warning' }),
                  detail:        `js_transform step "${key}" declares output_key "${s.output_key}" but its expression returned only ${written.map(k => `"${k}"`).join(', ') || 'nothing'}. A comma-separated output_key is matched by name, so ${notReturned.map(k => `"${k}"`).join(', ')} ${notReturned.length > 1 ? 'are' : 'is'} never written to local_state.${spare}${consumed} Return the declared key from the expression, or declare the key the expression returns — do not point the reader at a path that is never written.`,
                });
              }
            }
          }
        }
      }
    } else {
      // Write mock values for non-transform steps so downstream transforms can reference them
      if (s.output_key && typeof s.output_key === 'string') {
        for (const rawKey of s.output_key.split(',')) {
          const baseOut = rawKey.trim().split('.')[0];
          if (!(baseOut in mockState)) mockState[baseOut] = mockValueForType(s.type);
        }
      }
      // A gate's action_key resolves to one of its own options' values at runtime — mock it
      // with the first, so a downstream condition reading it has something of the right shape.
      if (s.action_key && typeof s.action_key === 'string') {
        const baseAction = s.action_key.split('.')[0];
        const firstOpt   = staticOptions(s)[0];
        if (!(baseAction in mockState)) {
          mockState[baseAction] = firstOpt?.value ?? firstOpt?.action ?? 'mock_action';
        }
      }
      for (const opt of [...staticOptions(s), ...staticSpecialButtons(s)]) {
        if (opt.output_key && typeof opt.output_key === 'string') {
          const baseOut = opt.output_key.split('.')[0];
          if (!(baseOut in mockState)) mockState[baseOut] = 'mock_value';
        }
      }
    }
  }

  // Hard failures (affect passed): syntax errors, void returns, output_key destructure
  // mismatches, and step-input shape mismatches on fields that throw at runtime
  // (filters/updates/row/rows/vectorSearch).
  // Runtime errors and severity:'warning' shape mismatches (items_key/context_key,
  // which fail silently at runtime) are soft — mock state may not match real data shapes.
  //
  // The hard/soft verdict is stamped onto each issue rather than kept here.
  // Consumers must never re-derive it by matching failure_class: `issues` mixes
  // hard and soft, and any second copy of this predicate goes stale the moment a
  // failure class is added (create_workflow step 26 did exactly that, and silently
  // stopped reporting serv_input_shape_mismatch).
  const tagged = issues.map(i => ({ ...i, hard: isHardSmokeFailure(i) }));

  return {
    passed:         tagged.every(i => !i.hard),
    steps_tested:   stepsTested,
    issues:         tagged,
    resolved_writes: resolvedWrites,
  };
}

function isHardSmokeFailure(issue) {
  return issue.failure_class === 'js_transform_syntax_error' ||
         issue.failure_class === 'js_transform_void_return'  ||
         issue.failure_class === 'output_key_destructure_mismatch' ||
         // A declared key nothing returns is advisory on its own — a subset return is a
         // legitimate pattern — and hard once a step reads it, which the issue's own
         // severity records. Re-deriving that here would put the verdict in two places.
         (issue.failure_class === 'output_key_not_returned' && issue.severity !== 'warning') ||
         (issue.failure_class === 'serv_input_shape_mismatch' && issue.severity !== 'warning');
}

// ---------------------------------------------------------------------------
// Simulate helpers
// ---------------------------------------------------------------------------

/**
 * Collect every string held anywhere inside a step input, at any depth, into `out`.
 *
 * Step inputs are plain JSON built by upsert or by an LLM, so there are no cycles to
 * guard against and no prototype chain to walk.
 */
// Date literals a workflow author actually writes. Deliberately narrow — each alternative
// requires a four-digit year, because a bare "08/10" or "10 August" is far more likely to be
// prose than a frozen value, and a false positive on a warning still costs the reader a
// decision. Returns the matched text, or null.
const DATE_LITERAL_PATTERNS = [
  /\b\d{4}-\d{2}-\d{2}\b/,                                                    // 2026-08-10, ISO date or the head of a timestamp
  /\b\d{1,2}\/\d{1,2}\/\d{4}\b/,                                              // 08/10/2026
  /\b\d{4}\/\d{1,2}\/\d{1,2}\b/,                                              // 2026/08/10
  /\b(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2},?\s+\d{4}\b/i,  // August 10, 2026
  /\b\d{1,2}\s+(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{4}\b/i,     // 10 August 2026
];

export function matchDateLiteral(str) {
  if (typeof str !== 'string') return null;
  for (const re of DATE_LITERAL_PATTERNS) {
    const m = re.exec(str);
    if (m) return m[0];
  }
  return null;
}

export function collectTemplateStrings(value, out) {
  if (typeof value === 'string') {
    out.push(value);
    return out;
  }
  if (Array.isArray(value)) {
    for (const v of value) collectTemplateStrings(v, out);
    return out;
  }
  if (value !== null && typeof value === 'object') {
    for (const v of Object.values(value)) collectTemplateStrings(v, out);
  }
  return out;
}

/**
 * The `input` keys a workflow actually reads — its de facto input contract.
 *
 * PGC_Workflow declares no input schema, so before this the only way to know what to pass
 * a workflow was to read its steps and infer. A caller who guesses gets no error: an
 * unsupplied key resolves to undefined and a supplied key nothing reads is discarded in
 * silence. Run 762 is the specimen — `create_domain` was dispatched with { domain,
 * description }, step 1 read `input.userInput`, and eleven steps later the run was asking
 * for approval of a domain nobody requested.
 *
 * Two consumption patterns, because a workflow has two ways to reach its input:
 *   {{input.foo}}                      a template token, anywhere at any depth
 *   input_key: "input" + items.foo     a js_transform reading the whole input object
 *
 * Derived rather than declared, so it cannot drift from the steps it describes. It reports
 * what is READ, which is not the same as what is required — a workflow may read a key it
 * treats as optional, and nothing here can tell the difference.
 *
 * @param {Array} steps  PGC_Workflow.steps
 * @returns {string[]} sorted, de-duplicated top-level input key names
 */
export function expectedRunInput(steps) {
  const keys = new Set();

  for (const step of Array.isArray(steps) ? steps : []) {
    for (const str of collectTemplateStrings(step, [])) {
      for (const ref of extractTemplateRefs(str)) {
        if (!ref.startsWith('input.')) continue;
        const key = ref.slice('input.'.length).split(/[.[]/)[0];
        if (key) keys.add(key);
      }
    }

    // A js_transform bound to the whole input object reaches its fields as items.<key>,
    // which is not template syntax and so is invisible to the walk above.
    if (step?.input_key === 'input' && typeof step.expression === 'string') {
      for (const m of step.expression.matchAll(/\bitems\.([a-zA-Z_$][\w$]*)/g)) keys.add(m[1]);
    }
  }

  return [...keys].sort();
}

/**
 * Extract all {{ref}} template variable names from a string.
 * Returns base paths only — "proposed_scaffold.domain" for "{{proposed_scaffold.domain}}".
 */
export function extractTemplateRefs(template) {
  if (typeof template !== 'string') return [];
  const refs = [];
  const re   = /\{\{([^}]+)\}\}/g;
  let match;
  while ((match = re.exec(template)) !== null) {
    refs.push(match[1].trim());
  }
  return refs;
}

/**
 * Resolve the next step key for simulation (mirrors resolveNextStep in run-workflow.mjs
 * but operates purely on the steps array without DB access).
 */
function resolveSimNextKey(steps, currentKey, nextAction) {
  if (nextAction === 'end')    return 'end';
  if (nextAction === 'cancel') return 'cancel';
  if (nextAction?.startsWith('step:')) return nextAction.slice(5);
  // Bare step key — any token matching an existing step key is a direct jump.
  if (nextAction && nextAction !== 'next' && steps.some(s => String(s.step) === String(nextAction))) {
    return String(nextAction);
  }
  // 'next' or absent — advance to the next step in array order.
  const idx = steps.findIndex(s => String(s.step) === String(currentKey));
  if (idx === -1 || idx === steps.length - 1) return 'end';
  return String(steps[idx + 1].step);
}

/**
 * Extract template refs from reveal.content and return any whose base key is
 * absent from localState. Returns an empty array when reveal is absent/null.
 */
function checkRevealContent(step, localState) {
  if (!step.reveal?.content || typeof step.reveal.content !== 'string') return [];
  const missing = [];
  for (const ref of extractTemplateRefs(step.reveal.content)) {
    const baseKey = ref.split('.')[0];
    if (baseKey !== 'item' && baseKey !== 'input' && !(baseKey in localState)) {
      missing.push(ref);
    }
  }
  return missing;
}

/**
 * Find the closest key to the search term by simple prefix/substring match.
 * Used to provide helpful suggestions in Level 1 errors.
 */
function findClosestKey(keys, search) {
  const exact = keys.find(k => k === search);
  if (exact) return exact;
  const prefix = keys.find(k => k.startsWith(search) || search.startsWith(k));
  if (prefix) return `Did you mean "{{${prefix}}}"?`;
  return null;
}
