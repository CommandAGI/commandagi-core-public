/**
 * Composable Morphology-Aware Policy Assemblies (pure, zero external dependencies).
 *
 * Composes multiple morphology-specific sub-policies into a single named-slot
 * assembly (for example: `left`, `right`, `arms`, `motion`) with:
 *   - Explicit morphology interfaces (`MORPHOLOGY_INTERFACES`).
 *   - Assembly validation: `componentOnly` sub-policy support, capability
 *     intersection across compatible devices/profiles, union of required
 *     sensors/inputs, overlapping actuator rejection (`overlapping_actuators`),
 *     and `base.velocity` fixed-base rejection (`fixed_base_incompatible`).
 *   - Reversible calibrated joint bindings (`policyToNativeJoint` /
 *     `nativeToPolicyJoint`) with finite non-zero scale and finite offset checks.
 *   - Atomic step dispatch (`dispatchAssemblyStep`): validates every component
 *     slot's finite, in-range, digest-matched output BEFORE emitting a single
 *     combined action; any fault aborts the entire step with zero partial
 *     action emitted, and `done` is `true` only when every component reports
 *     `done: true` on the same observation.
 *
 * Pure: no DOM, no network, no ambient state, no external dependencies.
 */

/** Supported morphology interfaces for assembly slots and sub-policies. */
export const MORPHOLOGY_INTERFACES = Object.freeze([
    'arm',
    'bimanual',
    'humanoid',
    'base.velocity',
    'native',
]);

/** Canonical axis order for `base.velocity` action vectors. */
export const BASE_VELOCITY_AXES = Object.freeze(['vx', 'vy', 'vyaw']);

const MORPHOLOGY_SET = new Set(MORPHOLOGY_INTERFACES);
const BASE_VELOCITY_AXIS_SET = new Set(BASE_VELOCITY_AXES);
const MOBILE_BASE_TYPES = new Set(['mobile', 'legged', 'wheeled', 'quadruped', 'humanoid']);
const DEFAULT_BASE_ACTUATORS = Object.freeze(['base.vx', 'base.vy', 'base.vyaw']);
const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const isNonEmptyString = v => typeof v === 'string' && v.trim().length > 0;
const isFiniteNumber = v => typeof v === 'number' && Number.isFinite(v);
const normZero = v => (v === 0 ? 0 : v);

function makeIssue(code, message, extra = {}) {
    return { code, message, ...extra };
}

function uniqueSortedStrings(values) {
    const out = new Set();
    if (!Array.isArray(values)) return [];
    for (const item of values) {
        if (isNonEmptyString(item)) out.add(item.trim());
    }
    return [...out].sort();
}

function normalizeRegistryMap(collection) {
    const map = new Map();
    if (Array.isArray(collection)) {
        for (const item of collection) {
            if (isObject(item) && isNonEmptyString(item.id)) {
                map.set(item.id.trim(), item);
            }
        }
    } else if (isObject(collection)) {
        for (const [id, item] of Object.entries(collection)) {
            if (isObject(item) && isNonEmptyString(id)) {
                const key = id.trim();
                map.set(key, isNonEmptyString(item.id) ? item : { ...item, id: key });
            }
        }
    }
    return map;
}

function normalizeSlots(slotsInput) {
    const errors = [];
    const entries = [];
    if (Array.isArray(slotsInput)) {
        const seen = new Set();
        for (let i = 0; i < slotsInput.length; i++) {
            const raw = slotsInput[i];
            if (!isObject(raw)) {
                errors.push(makeIssue('invalid_slot', `Slot at index ${i} must be an object.`, { index: i }));
                continue;
            }
            const nameCandidate = isNonEmptyString(raw.name)
                ? raw.name
                : isNonEmptyString(raw.slot)
                    ? raw.slot
                    : isNonEmptyString(raw.id)
                        ? raw.id
                        : '';
            if (!nameCandidate) {
                errors.push(makeIssue('invalid_slot_name', `Slot at index ${i} must declare a non-empty name.`, { index: i }));
                continue;
            }
            const name = nameCandidate.trim();
            if (FORBIDDEN_KEYS.has(name)) {
                errors.push(makeIssue('invalid_slot_name', `Slot name "${name}" is forbidden.`, { slot: name, index: i }));
                continue;
            }
            if (seen.has(name)) {
                errors.push(makeIssue('duplicate_slot', `Duplicate slot name "${name}".`, { slot: name }));
                continue;
            }
            seen.add(name);
            entries.push([name, raw]);
        }
        return { entries, errors };
    }
    if (isObject(slotsInput)) {
        const seen = new Set();
        for (const [rawName, raw] of Object.entries(slotsInput)) {
            if (!isNonEmptyString(rawName)) {
                errors.push(makeIssue('invalid_slot_name', 'Slot name must be a non-empty string.', { slot: rawName }));
                continue;
            }
            const name = rawName.trim();
            if (FORBIDDEN_KEYS.has(name)) {
                errors.push(makeIssue('invalid_slot_name', `Slot name "${name}" is forbidden.`, { slot: name }));
                continue;
            }
            if (seen.has(name)) {
                errors.push(makeIssue('duplicate_slot', `Duplicate slot name "${name}".`, { slot: name }));
                continue;
            }
            seen.add(name);
            if (!isObject(raw)) {
                errors.push(makeIssue('invalid_slot', `Slot "${name}" must be an object.`, { slot: name }));
                continue;
            }
            entries.push([name, raw]);
        }
        return { entries, errors };
    }
    errors.push(makeIssue('invalid_slots', 'Assembly must declare a `slots` object or array.'));
    return { entries, errors };
}

function intersectStringSets(sets) {
    if (sets.length === 0) return [];
    let current = new Set(sets[0]);
    for (let i = 1; i < sets.length; i++) {
        const next = sets[i];
        const filtered = new Set();
        for (const item of current) {
            if (next.has(item)) filtered.add(item);
        }
        current = filtered;
    }
    return [...current].sort();
}

function isLimitPair(pair) {
    return (
        Array.isArray(pair) &&
        pair.length === 2 &&
        isFiniteNumber(pair[0]) &&
        isFiniteNumber(pair[1]) &&
        pair[0] <= pair[1]
    );
}

function parseLimitEntry(entry) {
    if (isLimitPair(entry)) return [entry[0], entry[1]];
    if (isObject(entry) && isFiniteNumber(entry.min) && isFiniteNumber(entry.max) && entry.min <= entry.max) {
        return [entry.min, entry.max];
    }
    if (isFiniteNumber(entry) && entry >= 0) {
        return [-entry, entry];
    }
    return null;
}

function validateLimitsSpec(limits, slotName) {
    if (limits === undefined || limits === null) return { ok: true, errors: [] };
    const errors = [];
    if (Array.isArray(limits)) {
        for (let i = 0; i < limits.length; i++) {
            if (!isLimitPair(limits[i])) {
                errors.push(makeIssue(
                    'invalid_limits',
                    `Slot "${slotName}" limit at index ${i} must be a finite [min, max] pair with min <= max.`,
                    { slot: slotName, index: i },
                ));
            }
        }
        return { ok: errors.length === 0, errors };
    }
    if (isObject(limits)) {
        for (const [key, value] of Object.entries(limits)) {
            if (!parseLimitEntry(value)) {
                errors.push(makeIssue(
                    'invalid_limits',
                    `Slot "${slotName}" limit for "${key}" must be a finite [min, max] pair, { min, max }, or non-negative number.`,
                    { slot: slotName, key },
                ));
            }
        }
        return { ok: errors.length === 0, errors };
    }
    errors.push(makeIssue(
        'invalid_limits',
        `Slot "${slotName}" limits must be an array or object.`,
        { slot: slotName },
    ));
    return { ok: false, errors };
}

function normalizeVelocityLimits(limits) {
    if (limits === undefined || limits === null) return null;
    if (Array.isArray(limits) && limits.length === 3) {
        const parsed = limits.map(parseLimitEntry);
        if (parsed.every(Boolean)) {
            return { vx: parsed[0], vy: parsed[1], vyaw: parsed[2] };
        }
        return null;
    }
    if (isObject(limits)) {
        const vx = parseLimitEntry(limits.vx);
        const vy = parseLimitEntry(limits.vy);
        const vyaw = parseLimitEntry(limits.vyaw);
        if (vx && vy && vyaw) {
            return { vx, vy, vyaw };
        }
        return null;
    }
    return null;
}

function isFixedBaseDevice(device) {
    if (!isObject(device)) return false;
    if (device.fixedBase === true) return true;
    if (typeof device.baseType === 'string' && device.baseType.trim().toLowerCase() === 'fixed') return true;
    if (device.supportsBaseVelocity === false) return true;
    return false;
}

function supportsBaseVelocityDevice(device) {
    if (!isObject(device)) return false;
    if (isFixedBaseDevice(device)) return false;
    if (device.supportsBaseVelocity === true) return true;
    if (normalizeVelocityLimits(device.velocityLimits) !== null) return true;
    if (Array.isArray(device.interfaces) && device.interfaces.includes('base.velocity')) return true;
    if (typeof device.baseType === 'string' && MOBILE_BASE_TYPES.has(device.baseType.trim().toLowerCase())) return true;
    return false;
}

function getDeviceProfiles(device) {
    const profiles = new Set();
    if (isNonEmptyString(device.profile)) profiles.add(device.profile.trim());
    if (Array.isArray(device.profiles)) {
        for (const p of device.profiles) {
            if (isNonEmptyString(p)) profiles.add(p.trim());
        }
    }
    return profiles;
}

function validateJointBinding(binding, label = 'binding') {
    if (!isObject(binding)) {
        const err = new TypeError(`${label} must be an object with finite non-zero scale and finite offset.`);
        err.code = 'invalid_joint_binding';
        throw err;
    }
    const { scale, offset } = binding;
    if (!isFiniteNumber(scale) || scale === 0) {
        const err = new RangeError(`${label}.scale must be a finite non-zero number, got ${String(scale)}.`);
        err.code = 'invalid_joint_binding';
        throw err;
    }
    if (!isFiniteNumber(offset)) {
        const err = new RangeError(`${label}.offset must be a finite number, got ${String(offset)}.`);
        err.code = 'invalid_joint_binding';
        throw err;
    }
    return { scale, offset };
}

/**
 * Convert a policy-space joint position and velocity to native actuator space.
 *
 *   native.pos = binding.scale * pos + binding.offset
 *   native.vel = binding.scale * vel
 *
 * Validates finite `scale !== 0`, finite `offset`, and finite `pos`/`vel`.
 */
export function policyToNativeJoint(binding, pos, vel = 0) {
    const { scale, offset } = validateJointBinding(binding, 'policyToNativeJoint binding');
    if (!isFiniteNumber(pos)) {
        const err = new RangeError(`policyToNativeJoint: pos must be a finite number, got ${String(pos)}.`);
        err.code = 'non_finite_joint_value';
        throw err;
    }
    if (!isFiniteNumber(vel)) {
        const err = new RangeError(`policyToNativeJoint: vel must be a finite number, got ${String(vel)}.`);
        err.code = 'non_finite_joint_value';
        throw err;
    }
    const outPos = scale * pos + offset;
    const outVel = scale * vel;
    if (!isFiniteNumber(outPos) || !isFiniteNumber(outVel)) {
        const err = new RangeError(
            `policyToNativeJoint: calibrated output overflowed to non-finite value (pos=${String(outPos)}, vel=${String(outVel)}).`,
        );
        err.code = 'non_finite_joint_value';
        throw err;
    }
    return {
        pos: normZero(outPos),
        vel: normZero(outVel),
    };
}

/**
 * Convert a native-actuator joint position and velocity back to policy space.
 *
 * Exact inverse of `policyToNativeJoint`:
 *   policy.pos = (nativePos - binding.offset) / binding.scale
 *   policy.vel = nativeVel / binding.scale
 *
 * Validates finite `scale !== 0`, finite `offset`, and finite `nativePos`/`nativeVel`.
 */
export function nativeToPolicyJoint(binding, nativePos, nativeVel = 0) {
    const { scale, offset } = validateJointBinding(binding, 'nativeToPolicyJoint binding');
    if (!isFiniteNumber(nativePos)) {
        const err = new RangeError(`nativeToPolicyJoint: nativePos must be a finite number, got ${String(nativePos)}.`);
        err.code = 'non_finite_joint_value';
        throw err;
    }
    if (!isFiniteNumber(nativeVel)) {
        const err = new RangeError(`nativeToPolicyJoint: nativeVel must be a finite number, got ${String(nativeVel)}.`);
        err.code = 'non_finite_joint_value';
        throw err;
    }
    const outPos = (nativePos - offset) / scale;
    const outVel = nativeVel / scale;
    if (!isFiniteNumber(outPos) || !isFiniteNumber(outVel)) {
        const err = new RangeError(
            `nativeToPolicyJoint: calibrated output overflowed to non-finite value (pos=${String(outPos)}, vel=${String(outVel)}).`,
        );
        err.code = 'non_finite_joint_value';
        throw err;
    }
    return {
        pos: normZero(outPos),
        vel: normZero(outVel),
    };
}

/**
 * Clamp a `[vx, vy, vyaw]` (or `{ vx, vy, vyaw }`) base velocity command to
 * device velocity limits. Rejects non-finite inputs and invalid limits.
 */
export function clampBaseVelocity(velocity, limits) {
    const parsedLimits = normalizeVelocityLimits(limits);
    if (!parsedLimits) {
        return {
            ok: false,
            value: null,
            clamped: false,
            axes: null,
            error: makeIssue(
                'invalid_velocity_limits',
                'Velocity limits must specify finite ranges for vx, vy, and vyaw.',
            ),
        };
    }

    let raw;
    if (Array.isArray(velocity) && velocity.length === 3) {
        raw = velocity;
    } else if (isObject(velocity)) {
        raw = [velocity.vx, velocity.vy, velocity.vyaw];
    } else {
        return {
            ok: false,
            value: null,
            clamped: false,
            axes: null,
            error: makeIssue(
                'invalid_velocity',
                'Base velocity must be a [vx, vy, vyaw] tuple or { vx, vy, vyaw } object.',
            ),
        };
    }

    const out = [0, 0, 0];
    let clamped = false;
    for (let i = 0; i < 3; i++) {
        const axis = BASE_VELOCITY_AXES[i];
        const v = raw[i];
        if (!isFiniteNumber(v)) {
            return {
                ok: false,
                value: null,
                clamped: false,
                axes: null,
                error: makeIssue(
                    'non_finite_output',
                    `Base velocity axis "${axis}" must be a finite number, got ${String(v)}.`,
                    { axis, index: i, value: v },
                ),
            };
        }
        const [min, max] = parsedLimits[axis];
        const c = v < min ? min : v > max ? max : v;
        if (c !== v) clamped = true;
        out[i] = normZero(c);
    }

    return {
        ok: true,
        value: out,
        clamped,
        axes: { vx: out[0], vy: out[1], vyaw: out[2] },
    };
}

function resolveSlotSpec(slotName, rawSlot, policyMap, errors) {
    let base = {};
    if (rawSlot.policyId !== undefined && rawSlot.policyId !== null) {
        if (!isNonEmptyString(rawSlot.policyId)) {
            errors.push(makeIssue('invalid_policy_id', `Slot "${slotName}" has an invalid policyId.`, { slot: slotName }));
        } else {
            const policyId = rawSlot.policyId.trim();
            const found = policyMap.get(policyId);
            if (!found && policyMap.size > 0) {
                errors.push(makeIssue(
                    'unknown_policy',
                    `Slot "${slotName}" references unknown policy "${policyId}".`,
                    { slot: slotName, policyId },
                ));
            } else if (found) {
                base = found;
            }
        }
    }

    const merged = { ...base };
    for (const [k, v] of Object.entries(rawSlot)) {
        if (v !== undefined) merged[k] = v;
    }
    const iface = merged.interface;
    const validInterface = isNonEmptyString(iface) && MORPHOLOGY_SET.has(iface.trim());
    const normalizedInterface = validInterface ? iface.trim() : null;
    if (!validInterface) {
        errors.push(makeIssue(
            'invalid_interface',
            `Slot "${slotName}" has unsupported morphology interface "${String(iface)}".`,
            { slot: slotName, interface: iface },
        ));
    }

    const componentOnly = Boolean(merged.componentOnly === true || base.componentOnly === true);

    const explicitActuators = uniqueSortedStrings(merged.actuators);
    const actuators = explicitActuators.length > 0
        ? explicitActuators
        : normalizedInterface === 'base.velocity'
            ? [...DEFAULT_BASE_ACTUATORS]
            : [];

    const requiredSensors = uniqueSortedStrings([
        ...(Array.isArray(base.requiredSensors) ? base.requiredSensors : []),
        ...(Array.isArray(base.sensors) ? base.sensors : []),
        ...(Array.isArray(rawSlot.requiredSensors) ? rawSlot.requiredSensors : []),
        ...(Array.isArray(rawSlot.sensors) ? rawSlot.sensors : []),
    ]);

    const requiredInputs = uniqueSortedStrings([
        ...(Array.isArray(base.requiredInputs) ? base.requiredInputs : []),
        ...(Array.isArray(base.inputs) ? base.inputs : []),
        ...(Array.isArray(rawSlot.requiredInputs) ? rawSlot.requiredInputs : []),
        ...(Array.isArray(rawSlot.inputs) ? rawSlot.inputs : []),
    ]);

    const hasCompatibleDevices = Array.isArray(merged.compatibleDevices);
    const compatibleDevices = hasCompatibleDevices ? uniqueSortedStrings(merged.compatibleDevices) : null;

    const hasCompatibleProfiles = Array.isArray(merged.compatibleProfiles);
    const compatibleProfiles = hasCompatibleProfiles ? uniqueSortedStrings(merged.compatibleProfiles) : null;

    const limits = merged.limits ?? merged.actionBounds ?? merged.bounds ?? null;
    const limitsCheck = validateLimitsSpec(limits, slotName);
    if (!limitsCheck.ok) {
        errors.push(...limitsCheck.errors);
    }

    if (merged.velocityLimits !== undefined && merged.velocityLimits !== null) {
        if (!normalizeVelocityLimits(merged.velocityLimits)) {
            errors.push(makeIssue(
                'invalid_velocity_limits',
                `Slot "${slotName}" velocityLimits must specify finite ranges for vx, vy, and vyaw.`,
                { slot: slotName },
            ));
        }
    }

    if (isObject(merged.jointBindings)) {
        for (const [jointName, binding] of Object.entries(merged.jointBindings)) {
            try {
                validateJointBinding(binding, `Slot "${slotName}" jointBindings.${jointName}`);
            } catch (err) {
                errors.push(makeIssue('invalid_joint_binding', err.message, { slot: slotName, joint: jointName }));
            }
        }
    }

    return {
        name: slotName,
        policyId: isNonEmptyString(merged.policyId) ? merged.policyId.trim() : null,
        interface: normalizedInterface,
        componentOnly,
        actuators,
        hasExplicitActuators: explicitActuators.length > 0,
        requiredSensors,
        requiredInputs,
        compatibleDevices,
        compatibleProfiles,
        limits,
        velocityLimits: normalizeVelocityLimits(merged.velocityLimits),
        clampBaseVelocity: merged.clampBaseVelocity === true,
        requireObservationDigest: merged.requireObservationDigest === true,
        actionShape: isObject(merged.actionShape) ? merged.actionShape : null,
        actionKeys: Array.isArray(merged.actionKeys) ? merged.actionKeys : null,
        jointBindings: isObject(merged.jointBindings) ? merged.jointBindings : null,
        allowEmptyAction: merged.allowEmptyAction === true,
    };
}

/**
 * Validate a composable morphology-aware policy assembly against an optional
 * device/policy registry.
 *
 * Returns a deterministic validation report containing:
 *   - `ok`: boolean
 *   - `errors`: structured issues with stable `code` fields
 *   - `slots`: normalized slot definitions
 *   - `componentOnlySlots`: names of slots marked `componentOnly: true`
 *   - `hasComponentOnly`: boolean
 *   - `claimedActuators`: sorted union of all claimed actuators
 *   - `actuatorOwners`: `{ [actuatorId]: slotName }` (for conflict-free assignments)
 *   - `compatibleDevices`: sorted intersection across all slots
 *   - `compatibleProfiles`: sorted intersection across all slots
 *   - `incompatibleDevices`: array of `{ id, reason, slot }`
 *   - `requiredSensors`: sorted union across all slots
 *   - `requiredInputs`: sorted union across all slots
 *   - `hasBaseVelocity`: boolean
 *   - `velocityLimitsByDevice`: `{ [deviceId]: { vx, vy, vyaw } }`
 */
export function validatePolicyAssembly(assembly, registry = {}, options = {}) {
    const errors = [];
    const opts = isObject(options) ? options : {};
    const reg = isObject(registry) ? registry : {};

    if (!isObject(assembly)) {
        return {
            ok: false,
            errors: [makeIssue('invalid_assembly', 'Assembly must be a plain object.')],
            slots: Object.create(null),
            componentOnlySlots: [],
            hasComponentOnly: false,
            claimedActuators: [],
            actuatorOwners: Object.create(null),
            compatibleDevices: [],
            compatibleProfiles: [],
            incompatibleDevices: [],
            requiredSensors: [],
            requiredInputs: [],
            hasBaseVelocity: false,
            velocityLimitsByDevice: Object.create(null),
        };
    }

    const { entries: rawSlotEntries, errors: slotStructureErrors } = normalizeSlots(assembly.slots);
    errors.push(...slotStructureErrors);

    if (rawSlotEntries.length === 0) {
        errors.push(makeIssue('empty_slots', 'Assembly must declare at least one slot.'));
    }

    const policyMap = normalizeRegistryMap(reg.policies);
    const deviceMap = normalizeRegistryMap(reg.devices);

    const resolvedSlots = Object.create(null);
    const slotList = [];
    const componentOnlySlots = [];
    const requiredSensorsSet = new Set();
    const requiredInputsSet = new Set();
    const actuatorOwnersMap = new Map();
    const claimedActuatorsSet = new Set();
    const baseVelocitySlots = [];

    for (const [slotName, rawSlot] of rawSlotEntries) {
        const resolved = resolveSlotSpec(slotName, rawSlot, policyMap, errors);
        resolvedSlots[slotName] = resolved;
        slotList.push(resolved);

        if (resolved.componentOnly) componentOnlySlots.push(slotName);
        if (resolved.interface === 'base.velocity') baseVelocitySlots.push(resolved);

        for (const s of resolved.requiredSensors) requiredSensorsSet.add(s);
        for (const inp of resolved.requiredInputs) requiredInputsSet.add(inp);

        for (const actuator of resolved.actuators) {
            claimedActuatorsSet.add(actuator);
            const existingOwner = actuatorOwnersMap.get(actuator);
            if (existingOwner !== undefined && existingOwner !== slotName) {
                errors.push(makeIssue(
                    'overlapping_actuators',
                    `Actuator "${actuator}" is assigned to overlapping slots "${existingOwner}" and "${slotName}".`,
                    { actuator, slots: [existingOwner, slotName] },
                ));
            } else {
                actuatorOwnersMap.set(actuator, slotName);
            }
        }
    }

    // Check explicit standalone request for a componentOnly policy.
    if (opts.standalone === true && slotList.length === 1 && slotList[0].componentOnly) {
        errors.push(makeIssue(
            'component_only_standalone',
            `Slot "${slotList[0].name}" is marked componentOnly and cannot run standalone.`,
            { slot: slotList[0].name },
        ));
    }

    const incompatibleDevices = [];
    const incompatibleById = new Set();
    const velocityLimitsByDevice = {};
    let compatibleDevices = [];
    let compatibleProfiles = [];

    const declaredDeviceSets = slotList
        .filter(s => s.compatibleDevices !== null)
        .map(s => new Set(s.compatibleDevices));
    const declaredProfileSets = slotList
        .filter(s => s.compatibleProfiles !== null)
        .map(s => new Set(s.compatibleProfiles));

    if (deviceMap.size > 0) {
        // Explicit fixed-base device pinned by a base.velocity slot is immediately rejected.
        const fixedBaseViolations = [];
        for (const slot of baseVelocitySlots) {
            if (slot.compatibleDevices) {
                for (const devId of slot.compatibleDevices) {
                    const device = deviceMap.get(devId);
                    if (device && !supportsBaseVelocityDevice(device)) {
                        fixedBaseViolations.push({ slot: slot.name, deviceId: devId });
                        errors.push(makeIssue(
                            'fixed_base_incompatible',
                            `Device "${devId}" does not support base.velocity for slot "${slot.name}" (fixed-base or no velocity base).`,
                            { slot: slot.name, device: devId },
                        ));
                    }
                }
            }
        }

        const perSlotDeviceSets = [];
        const fixedBaseRejectedIds = new Set();
        const recordIncompatible = (id, reason, slotName) => {
            const key = `${id}:${slotName}`;
            if (!incompatibleById.has(key)) {
                incompatibleById.add(key);
                incompatibleDevices.push({ id, reason, slot: slotName });
            }
        };

        for (const slot of slotList) {
            const matching = new Set();
            const compatibleDeviceSet = slot.compatibleDevices !== null ? new Set(slot.compatibleDevices) : null;
            for (const [devId, device] of deviceMap.entries()) {
                if (compatibleDeviceSet !== null && !compatibleDeviceSet.has(devId)) {
                    continue;
                }
                if (slot.compatibleProfiles !== null) {
                    const profiles = getDeviceProfiles(device);
                    const hasProfile = slot.compatibleProfiles.some(p => profiles.has(p));
                    if (!hasProfile) {
                        if (slot.interface === 'base.velocity' && isFixedBaseDevice(device)) {
                            fixedBaseRejectedIds.add(devId);
                            recordIncompatible(devId, 'fixed_base_incompatible', slot.name);
                        } else {
                            recordIncompatible(devId, 'profile_mismatch', slot.name);
                        }
                        continue;
                    }
                }
                if (slot.interface && Array.isArray(device.interfaces) && !device.interfaces.includes(slot.interface)) {
                    if (slot.interface === 'base.velocity' && isFixedBaseDevice(device)) {
                        fixedBaseRejectedIds.add(devId);
                        recordIncompatible(devId, 'fixed_base_incompatible', slot.name);
                    } else {
                        recordIncompatible(devId, 'missing_interface', slot.name);
                    }
                    continue;
                }
                if (slot.interface === 'base.velocity' && !supportsBaseVelocityDevice(device)) {
                    fixedBaseRejectedIds.add(devId);
                    recordIncompatible(devId, 'fixed_base_incompatible', slot.name);
                    continue;
                }
                matching.add(devId);
            }
            perSlotDeviceSets.push(matching);
        }

        compatibleDevices = intersectStringSets(perSlotDeviceSets);

        for (const devId of compatibleDevices) {
            const device = deviceMap.get(devId);
            const vLimits = normalizeVelocityLimits(device?.velocityLimits);
            if (vLimits) velocityLimitsByDevice[devId] = vLimits;
        }

        // Profiles intersection: prefer declared profile intersection if provided;
        // otherwise intersect profiles across compatible registry devices.
        if (declaredProfileSets.length > 0) {
            compatibleProfiles = intersectStringSets(declaredProfileSets);
        } else if (compatibleDevices.length > 0) {
            const profileSets = compatibleDevices
                .map(id => getDeviceProfiles(deviceMap.get(id)))
                .filter(set => set.size > 0);
            compatibleProfiles = profileSets.length > 0 ? intersectStringSets(profileSets) : [];
        }

        if (slotList.length > 0 && compatibleDevices.length === 0) {
            if (baseVelocitySlots.length > 0 && fixedBaseRejectedIds.size > 0 && fixedBaseViolations.length === 0) {
                const rejectedList = [...fixedBaseRejectedIds].sort();
                errors.push(makeIssue(
                    'fixed_base_incompatible',
                    `No compatible device supports base.velocity; rejected fixed-base device(s): ${rejectedList.join(', ')}.`,
                    { slot: baseVelocitySlots[0].name, devices: rejectedList },
                ));
            } else if (fixedBaseViolations.length === 0) {
                errors.push(makeIssue(
                    'no_compatible_devices',
                    'No registered device satisfies all slots in the assembly.',
                ));
            }
        }
    } else {
        compatibleDevices = intersectStringSets(declaredDeviceSets);
        compatibleProfiles = intersectStringSets(declaredProfileSets);
        if (declaredDeviceSets.length > 1 && compatibleDevices.length === 0) {
            errors.push(makeIssue(
                'no_compatible_devices',
                'Component slots have an empty intersection of compatibleDevices.',
            ));
        }
        if (declaredProfileSets.length > 1 && compatibleProfiles.length === 0) {
            errors.push(makeIssue(
                'no_compatible_profiles',
                'Component slots have an empty intersection of compatibleProfiles.',
            ));
        }
    }

    const actuatorOwners = Object.create(null);
    for (const key of [...actuatorOwnersMap.keys()].sort()) {
        actuatorOwners[key] = actuatorOwnersMap.get(key);
    }

    return {
        ok: errors.length === 0,
        errors,
        slots: resolvedSlots,
        componentOnlySlots: componentOnlySlots.sort(),
        hasComponentOnly: componentOnlySlots.length > 0,
        claimedActuators: [...claimedActuatorsSet].sort(),
        actuatorOwners,
        compatibleDevices,
        compatibleProfiles,
        incompatibleDevices,
        requiredSensors: [...requiredSensorsSet].sort(),
        requiredInputs: [...requiredInputsSet].sort(),
        hasBaseVelocity: baseVelocitySlots.length > 0,
        velocityLimitsByDevice,
    };
}

function validateSlotActionValues(slot, rawAction, errors) {
    const slotName = slot.name;
    const isVelSlot = slot.interface === 'base.velocity';
    const limits = slot.limits;
    const velLimits = isVelSlot ? (slot.velocityLimits ?? normalizeVelocityLimits(limits)) : null;

    if (Array.isArray(rawAction)) {
        if (rawAction.length === 0 && !slot.allowEmptyAction) {
            errors.push(makeIssue('invalid_action', `Slot "${slotName}" emitted an empty action array.`, { slot: slotName }));
            return null;
        }
        if (isVelSlot && rawAction.length !== 3) {
            errors.push(makeIssue(
                'action_shape_mismatch',
                `Slot "${slotName}" (base.velocity) must emit 3 values [vx, vy, vyaw], got ${rawAction.length}.`,
                { slot: slotName, expected: 3, actual: rawAction.length },
            ));
            return null;
        }
        if (slot.actionShape && Number.isInteger(slot.actionShape.dim) && rawAction.length !== slot.actionShape.dim) {
            errors.push(makeIssue(
                'action_shape_mismatch',
                `Slot "${slotName}" expected action length ${slot.actionShape.dim}, got ${rawAction.length}.`,
                { slot: slotName, expected: slot.actionShape.dim, actual: rawAction.length },
            ));
            return null;
        }
        if (Array.isArray(limits) && rawAction.length !== limits.length) {
            errors.push(makeIssue(
                'action_shape_mismatch',
                `Slot "${slotName}" expected ${limits.length} action values to match limits, got ${rawAction.length}.`,
                { slot: slotName, expected: limits.length, actual: rawAction.length },
            ));
            return null;
        }

        const out = new Array(rawAction.length);
        let slotFailed = false;
        const keys = slot.actionKeys ?? (isVelSlot ? BASE_VELOCITY_AXES : slot.hasExplicitActuators && slot.actuators.length === rawAction.length ? slot.actuators : null);

        for (let i = 0; i < rawAction.length; i++) {
            const v = rawAction[i];
            if (!isFiniteNumber(v)) {
                slotFailed = true;
                errors.push(makeIssue(
                    'non_finite_output',
                    `Slot "${slotName}" emitted non-finite value at index ${i}: ${String(v)}.`,
                    { slot: slotName, index: i, value: v },
                ));
                continue;
            }
            let range = null;
            if (isVelSlot && velLimits) {
                range = velLimits[BASE_VELOCITY_AXES[i]];
            } else if (Array.isArray(limits)) {
                range = limits[i];
            } else if (isObject(limits) && keys && keys[i] !== undefined && Object.prototype.hasOwnProperty.call(limits, keys[i])) {
                range = parseLimitEntry(limits[keys[i]]);
            }

            if (range) {
                const [min, max] = range;
                if (v < min || v > max) {
                    if (isVelSlot && slot.clampBaseVelocity) {
                        out[i] = normZero(v < min ? min : max);
                        continue;
                    }
                    slotFailed = true;
                    errors.push(makeIssue(
                        'out_of_range',
                        `Slot "${slotName}" value ${v} at index ${i} is outside [${min}, ${max}].`,
                        { slot: slotName, index: i, value: v, min, max },
                    ));
                    continue;
                }
            }
            out[i] = normZero(v);
        }

        return slotFailed ? null : out;
    }

    if (isObject(rawAction)) {
        const entries = Object.entries(rawAction);
        if (entries.length === 0 && !slot.allowEmptyAction) {
            errors.push(makeIssue('invalid_action', `Slot "${slotName}" emitted an empty action object.`, { slot: slotName }));
            return null;
        }
        if (isVelSlot) {
            const missingAxes = BASE_VELOCITY_AXES.filter(axis => !Object.prototype.hasOwnProperty.call(rawAction, axis));
            if (missingAxes.length > 0) {
                errors.push(makeIssue(
                    'action_shape_mismatch',
                    `Slot "${slotName}" (base.velocity) is missing axis key(s): ${missingAxes.join(', ')}.`,
                    { slot: slotName, missing: missingAxes },
                ));
                return null;
            }
        }
        if (slot.actionShape && Array.isArray(slot.actionShape.keys)) {
            const missing = slot.actionShape.keys.filter(k => !Object.prototype.hasOwnProperty.call(rawAction, k));
            if (missing.length > 0) {
                errors.push(makeIssue(
                    'action_shape_mismatch',
                    `Slot "${slotName}" is missing required action key(s): ${missing.join(', ')}.`,
                    { slot: slotName, missing },
                ));
                return null;
            }
        }
        if (isObject(limits) && !isVelSlot) {
            const missing = Object.keys(limits).filter(k => !Object.prototype.hasOwnProperty.call(rawAction, k));
            if (missing.length > 0) {
                errors.push(makeIssue(
                    'action_shape_mismatch',
                    `Slot "${slotName}" is missing bounded action key(s): ${missing.join(', ')}.`,
                    { slot: slotName, missing },
                ));
                return null;
            }
        }

        const out = Object.create(null);
        const allowedActuators = !isVelSlot && slot.hasExplicitActuators ? new Set(slot.actuators) : null;
        let slotFailed = false;
        for (const [key, v] of entries) {
            if (FORBIDDEN_KEYS.has(key)) {
                slotFailed = true;
                errors.push(makeIssue(
                    'invalid_action_key',
                    `Slot "${slotName}" emitted forbidden action key "${key}".`,
                    { slot: slotName, key },
                ));
                continue;
            }
            if (isVelSlot && !BASE_VELOCITY_AXIS_SET.has(key)) {
                slotFailed = true;
                errors.push(makeIssue(
                    'undeclared_actuator',
                    `Slot "${slotName}" (base.velocity) emitted unexpected action key "${key}".`,
                    { slot: slotName, key },
                ));
                continue;
            }
            if (allowedActuators !== null && !allowedActuators.has(key)) {
                slotFailed = true;
                errors.push(makeIssue(
                    'undeclared_actuator',
                    `Slot "${slotName}" emitted action key "${key}" outside declared actuators.`,
                    { slot: slotName, key },
                ));
                continue;
            }
            if (!isFiniteNumber(v)) {
                slotFailed = true;
                errors.push(makeIssue(
                    'non_finite_output',
                    `Slot "${slotName}" emitted non-finite value for "${key}": ${String(v)}.`,
                    { slot: slotName, key, value: v },
                ));
                continue;
            }
            let range = null;
            if (isVelSlot && velLimits && Object.prototype.hasOwnProperty.call(velLimits, key)) {
                range = velLimits[key];
            } else if (isObject(limits) && Object.prototype.hasOwnProperty.call(limits, key)) {
                range = parseLimitEntry(limits[key]);
            }
            if (range) {
                const [min, max] = range;
                if (v < min || v > max) {
                    if (isVelSlot && slot.clampBaseVelocity) {
                        out[key] = normZero(v < min ? min : max);
                        continue;
                    }
                    slotFailed = true;
                    errors.push(makeIssue(
                        'out_of_range',
                        `Slot "${slotName}" value ${v} for "${key}" is outside [${min}, ${max}].`,
                        { slot: slotName, key, value: v, min, max },
                    ));
                    continue;
                }
            }
            out[key] = normZero(v);
        }
        return slotFailed ? null : out;
    }

    errors.push(makeIssue(
        'invalid_action',
        `Slot "${slotName}" action must be an array or object of finite numbers.`,
        { slot: slotName },
    ));
    return null;
}

/**
 * Atomically validate and combine one step of outputs across all slots in an
 * assembly.
 *
 * Guarantees:
 *   - Validates every slot BEFORE emitting any combined action.
 *   - If ANY slot is missing, unexpected, emits `NaN`/`Infinity`, emits an
 *     out-of-range value, has an invalid shape, or reports a mismatched
 *     observation digest, the ENTIRE step aborts with `ok: false`,
 *     `aborted: true`, `action: null`, `bySlot: null`, `done: false`.
 *   - Reports `done: true` ONLY when ALL components report `done: true` on
 *     the same observation.
 */
export function dispatchAssemblyStep(assembly, observation, outputsBySlot, options = {}) {
    const opts = isObject(options) ? options : {};
    const abort = (errors, digest = null) => ({
        ok: false,
        aborted: true,
        observationDigest: digest,
        action: null,
        bySlot: null,
        done: false,
        errors,
    });

    if (!isObject(assembly)) {
        return abort([makeIssue('invalid_assembly', 'Assembly must be a plain object.')]);
    }
    if (!isObject(outputsBySlot)) {
        return abort([makeIssue('invalid_outputs', 'outputsBySlot must be a plain object.')]);
    }

    const expectedDigest = isObject(observation) && isNonEmptyString(observation.digest)
        ? observation.digest.trim()
        : null;

    const structural = validatePolicyAssembly(assembly, opts.registry ?? {}, opts);
    if (!structural.ok) {
        return abort(structural.errors, expectedDigest);
    }

    const errors = [];
    const slotNames = Object.keys(structural.slots);
    const slotNameSet = new Set(slotNames);

    // Reject unexpected extra slots to prevent silent slot-name typos.
    for (const key of Object.keys(outputsBySlot)) {
        if (!slotNameSet.has(key)) {
            errors.push(makeIssue(
                'unexpected_slot',
                `Received output for undeclared slot "${key}".`,
                { slot: key },
            ));
        }
    }

    const validatedBySlot = {};
    const observedDigests = new Set();
    const slotsWithoutDigest = [];
    if (expectedDigest !== null) observedDigests.add(expectedDigest);
    let allDone = slotNames.length > 0;

    for (const slotName of slotNames) {
        const slot = structural.slots[slotName];
        if (!Object.prototype.hasOwnProperty.call(outputsBySlot, slotName) || outputsBySlot[slotName] == null) {
            allDone = false;
            errors.push(makeIssue(
                'missing_slot',
                `Missing output for assembly slot "${slotName}".`,
                { slot: slotName },
            ));
            continue;
        }

        const slotOutput = outputsBySlot[slotName];
        if (!isObject(slotOutput)) {
            allDone = false;
            errors.push(makeIssue(
                'invalid_slot_output',
                `Output for slot "${slotName}" must be an object.`,
                { slot: slotName },
            ));
            continue;
        }

        const rawDigest = slotOutput.observationDigest !== undefined
            ? slotOutput.observationDigest
            : slotOutput.digest;
        const requireDigest = slot.requireObservationDigest || assembly.requireObservationDigest === true || opts.requireObservationDigest === true;

        if (rawDigest !== undefined && rawDigest !== null) {
            if (!isNonEmptyString(rawDigest)) {
                allDone = false;
                errors.push(makeIssue(
                    'observation_digest_mismatch',
                    `Slot "${slotName}" provided an invalid observation digest.`,
                    { slot: slotName, expected: expectedDigest, actual: rawDigest },
                ));
            } else {
                const slotDigest = rawDigest.trim();
                if (expectedDigest !== null && slotDigest !== expectedDigest) {
                    allDone = false;
                    errors.push(makeIssue(
                        'observation_digest_mismatch',
                        `Slot "${slotName}" observation digest "${slotDigest}" does not match "${expectedDigest}".`,
                        { slot: slotName, expected: expectedDigest, actual: slotDigest },
                    ));
                } else if (expectedDigest === null && observedDigests.size > 0 && !observedDigests.has(slotDigest)) {
                    const first = [...observedDigests][0];
                    allDone = false;
                    errors.push(makeIssue(
                        'observation_digest_mismatch',
                        `Slot "${slotName}" observation digest "${slotDigest}" does not match peer digest "${first}".`,
                        { slot: slotName, expected: first, actual: slotDigest },
                    ));
                } else {
                    observedDigests.add(slotDigest);
                }
            }
        } else if (requireDigest) {
            allDone = false;
            errors.push(makeIssue(
                'observation_digest_mismatch',
                `Slot "${slotName}" is missing required observation digest.`,
                { slot: slotName, expected: expectedDigest, actual: null },
            ));
        } else if (expectedDigest === null) {
            slotsWithoutDigest.push(slotName);
        }

        const validatedAction = validateSlotActionValues(slot, slotOutput.action, errors);
        if (validatedAction === null) {
            allDone = false;
            continue;
        }
        validatedBySlot[slotName] = validatedAction;

        if (slotOutput.done !== true) {
            allDone = false;
        }
    }

    // When observation has no digest, partial attestation is forbidden: if any slot
    // supplied a digest, every other slot must also supply the matching digest.
    if (expectedDigest === null && observedDigests.size > 0 && slotsWithoutDigest.length > 0) {
        const expected = [...observedDigests][0];
        allDone = false;
        for (const slotName of slotsWithoutDigest) {
            errors.push(makeIssue(
                'observation_digest_mismatch',
                `Slot "${slotName}" is missing observation digest matching peer digest "${expected}".`,
                { slot: slotName, expected, actual: null },
            ));
        }
    }

    // Strict all-or-nothing abort: never emit a partial combined action.
    if (errors.length > 0) {
        return abort(errors, expectedDigest);
    }

    // Combine only after EVERY component slot passed validation.
    const combinedAction = Object.create(null);
    const writtenActuators = new Set();
    const actuatorWriter = new Map();
    const writeErrors = [];
    const writeActuator = (targetKey, value, slotName) => {
        if (writtenActuators.has(targetKey)) {
            const existingOwner = actuatorWriter.get(targetKey);
            writeErrors.push(makeIssue(
                'overlapping_actuators',
                `Actuator "${targetKey}" collided between slots "${existingOwner}" and "${slotName}" during dispatch.`,
                { actuator: targetKey, slots: [existingOwner, slotName] },
            ));
            return;
        }
        writtenActuators.add(targetKey);
        actuatorWriter.set(targetKey, slotName);
        combinedAction[targetKey] = value;
    };

    for (const slotName of slotNames) {
        const slot = structural.slots[slotName];
        const act = validatedBySlot[slotName];
        if (Array.isArray(act)) {
            if (slot.interface === 'base.velocity' && act.length === 3) {
                for (let i = 0; i < 3; i++) {
                    const targetKey = slot.hasExplicitActuators && slot.actuators.length === 3
                        ? slot.actuators[i]
                        : DEFAULT_BASE_ACTUATORS[i];
                    writeActuator(targetKey, act[i], slotName);
                }
            } else if (slot.hasExplicitActuators && slot.actuators.length === act.length) {
                for (let i = 0; i < act.length; i++) {
                    writeActuator(slot.actuators[i], act[i], slotName);
                }
            } else {
                writeActuator(slotName, [...act], slotName);
            }
        } else if (slot.interface === 'base.velocity') {
            for (let i = 0; i < 3; i++) {
                const axis = BASE_VELOCITY_AXES[i];
                const targetKey = slot.hasExplicitActuators && slot.actuators.length === 3
                    ? slot.actuators[i]
                    : DEFAULT_BASE_ACTUATORS[i];
                writeActuator(targetKey, act[axis], slotName);
            }
        } else {
            for (const [k, v] of Object.entries(act)) {
                writeActuator(k, v, slotName);
            }
        }
    }

    if (writeErrors.length > 0) {
        return abort(writeErrors, expectedDigest);
    }

    const resolvedDigest = expectedDigest ?? (observedDigests.size === 1 ? [...observedDigests][0] : null);
    return {
        ok: true,
        aborted: false,
        observationDigest: resolvedDigest,
        action: combinedAction,
        bySlot: validatedBySlot,
        done: allDone,
        errors: [],
    };
}
