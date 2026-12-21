export type MorphologyInterface = 'arm' | 'bimanual' | 'humanoid' | 'base.velocity' | 'native';

export const MORPHOLOGY_INTERFACES: readonly [
    'arm',
    'bimanual',
    'humanoid',
    'base.velocity',
    'native',
];

export const BASE_VELOCITY_AXES: readonly ['vx', 'vy', 'vyaw'];

export type LimitPair = readonly [number, number];
export type LimitEntry = LimitPair | { min: number; max: number } | number;
export type LimitsSpec = LimitPair[] | Record<string, LimitEntry>;

export interface VelocityLimits {
    vx: LimitEntry;
    vy: LimitEntry;
    vyaw: LimitEntry;
}

export interface NormalizedVelocityLimits {
    vx: LimitPair;
    vy: LimitPair;
    vyaw: LimitPair;
}

export interface JointBinding {
    scale: number;
    offset: number;
}

export interface JointState {
    pos: number;
    vel: number;
}

export interface PolicyAssemblyIssue {
    code: string;
    message: string;
    slot?: string;
    slots?: string[];
    actuator?: string;
    device?: string;
    devices?: string[];
    policyId?: string;
    interface?: unknown;
    joint?: string;
    axis?: string;
    key?: string;
    index?: number;
    value?: unknown;
    min?: number;
    max?: number;
    expected?: unknown;
    actual?: unknown;
    missing?: string[];
}

export interface PolicySlotSpec {
    name?: string;
    slot?: string;
    id?: string;
    policyId?: string;
    interface?: MorphologyInterface;
    componentOnly?: boolean;
    actuators?: string[];
    requiredSensors?: string[];
    sensors?: string[];
    requiredInputs?: string[];
    inputs?: string[];
    compatibleDevices?: string[];
    compatibleProfiles?: string[];
    limits?: LimitsSpec;
    actionBounds?: LimitsSpec;
    bounds?: LimitsSpec;
    velocityLimits?: VelocityLimits | readonly [LimitEntry, LimitEntry, LimitEntry];
    clampBaseVelocity?: boolean;
    requireObservationDigest?: boolean;
    actionShape?: { dim?: number; keys?: string[] };
    actionKeys?: string[];
    jointBindings?: Record<string, JointBinding>;
    allowEmptyAction?: boolean;
}

export interface ResolvedPolicySlot {
    name: string;
    policyId: string | null;
    interface: MorphologyInterface | null;
    componentOnly: boolean;
    actuators: string[];
    hasExplicitActuators: boolean;
    requiredSensors: string[];
    requiredInputs: string[];
    compatibleDevices: string[] | null;
    compatibleProfiles: string[] | null;
    limits: LimitsSpec | null;
    velocityLimits: NormalizedVelocityLimits | null;
    clampBaseVelocity: boolean;
    requireObservationDigest: boolean;
    actionShape: { dim?: number; keys?: string[] } | null;
    actionKeys: string[] | null;
    jointBindings: Record<string, JointBinding> | null;
    allowEmptyAction: boolean;
}

export interface PolicyAssembly {
    id?: string;
    name?: string;
    version?: string;
    requireObservationDigest?: boolean;
    slots: Record<string, PolicySlotSpec> | PolicySlotSpec[];
}

export interface DeviceCapabilityEntry {
    id: string;
    profile?: string;
    profiles?: string[];
    interfaces?: MorphologyInterface[];
    fixedBase?: boolean;
    baseType?: string;
    supportsBaseVelocity?: boolean;
    velocityLimits?: VelocityLimits | readonly [LimitEntry, LimitEntry, LimitEntry];
    sensors?: string[];
    inputs?: string[];
    actuators?: string[];
}

export interface PolicyAssemblyRegistry {
    devices?: DeviceCapabilityEntry[] | Record<string, Omit<DeviceCapabilityEntry, 'id'> & { id?: string }>;
    policies?: (PolicySlotSpec & { id: string })[] | Record<string, PolicySlotSpec>;
}

export interface ValidateAssemblyOptions {
    standalone?: boolean;
}

export interface IncompatibleDeviceEntry {
    id: string;
    reason: string;
    slot: string;
}

export interface PolicyAssemblyValidationResult {
    ok: boolean;
    errors: PolicyAssemblyIssue[];
    slots: Record<string, ResolvedPolicySlot>;
    componentOnlySlots: string[];
    hasComponentOnly: boolean;
    claimedActuators: string[];
    actuatorOwners: Record<string, string>;
    compatibleDevices: string[];
    compatibleProfiles: string[];
    incompatibleDevices: IncompatibleDeviceEntry[];
    requiredSensors: string[];
    requiredInputs: string[];
    hasBaseVelocity: boolean;
    velocityLimitsByDevice: Record<string, NormalizedVelocityLimits>;
}

export interface ClampBaseVelocityResult {
    ok: boolean;
    value: [number, number, number] | null;
    clamped: boolean;
    axes: { vx: number; vy: number; vyaw: number } | null;
    error?: PolicyAssemblyIssue;
}

export interface AssemblyObservation {
    digest?: string;
    step?: number;
    timestamp?: number | string;
}

export type SlotAction = number[] | Record<string, number>;

export interface SlotStepOutput {
    action: SlotAction;
    done?: boolean;
    observationDigest?: string;
    digest?: string;
}

export interface DispatchAssemblyOptions {
    requireObservationDigest?: boolean;
    standalone?: boolean;
    registry?: PolicyAssemblyRegistry;
}

export interface DispatchAssemblyResult {
    ok: boolean;
    aborted: boolean;
    observationDigest: string | null;
    action: Record<string, number | number[]> | null;
    bySlot: Record<string, SlotAction> | null;
    done: boolean;
    errors: PolicyAssemblyIssue[];
}

export function policyToNativeJoint(binding: JointBinding, pos: number, vel?: number): JointState;
export function nativeToPolicyJoint(binding: JointBinding, nativePos: number, nativeVel?: number): JointState;

export function clampBaseVelocity(
    velocity: readonly [number, number, number] | { vx: number; vy: number; vyaw: number },
    limits: VelocityLimits | readonly [LimitEntry, LimitEntry, LimitEntry],
): ClampBaseVelocityResult;

export function validatePolicyAssembly(
    assembly: PolicyAssembly,
    registry?: PolicyAssemblyRegistry,
    options?: ValidateAssemblyOptions,
): PolicyAssemblyValidationResult;

export function dispatchAssemblyStep(
    assembly: PolicyAssembly,
    observation: AssemblyObservation | null | undefined,
    outputsBySlot: Record<string, SlotStepOutput>,
    options?: DispatchAssemblyOptions,
): DispatchAssemblyResult;
