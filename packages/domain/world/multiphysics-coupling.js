/**
 * Generalized Elastic Mesh FEM Modal Extraction, Energy-Passive Modal Elastodynamics,
 * and Multiphysics Subsystem Coupling Graph Audit for CommandAGI (`core/packages/domain/world`).
 *
 * Pure ES module — zero DOM, zero external npm dependencies, deterministic, strict SI units
 * (m, kg, s, N, Pa, J, W, K, A, V, Ohm, Hz, rad, dB).
 *
 * Exports:
 *   1. Subsystem Coupling Registry & Audit:
 *      - `COUPLING_MODES`            : Frozen enum of physical coupling architectures
 *      - `SUBSYSTEM_COUPLING_GRAPH`  : Authoritative machine-readable registry of every real
 *                                      physical subsystem interface in CommandAGI
 *      - `auditCouplingGraph`        : Validates graph completeness, SI unit consistency,
 *                                      passivity guarantees, and bidirectional verification
 *   2. Generalized Elastic Mesh Finite-Element Assembly:
 *      - `buildTetMeshMatrices`      : Exact 3D 4-node linear tetrahedral (CST) FEM assembly
 *                                      with isotropic Hooke elasticity D(E, nu), consistent
 *                                      or lumped mass M_e, and Dirichlet BC elimination
 *      - `buildBeamMeshMatrices`     : Exact Euler-Bernoulli 2-DOF/node Hermitian cubic beam
 *                                      FEM stiffness & consistent mass matrices
 *      - `generateBoxTetMesh`        : Conforming 6-tet Kuhn decomposition generator for 3D
 *                                      elastic rectangular prisms / cantilevers
 *   3. Exact Real Symmetric Generalized Eigensolver:
 *      - `solveGeneralizedEigenmodes`: Cholesky M = L L^T + congruence A = L^-1 K L^-T +
 *                                      cyclic Jacobi eigensolver + back-substitution yielding
 *                                      M-orthonormal mode shapes (Phi^T M Phi = I)
 *   4. Reduced-Order Modal Elastodynamics & Passivity Verifier:
 *      - `GeneralizedModalElastodynamics` : Unconditionally stable exact-exponential or
 *                                      Newmark-trapezoidal modal integrator with physical
 *                                      nodal field reconstruction, contact compliance feedback,
 *                                      and acoustic surface velocity radiation
 *      - `verifyModalPassivity`      : Verifies strict discrete energy balance
 *                                      E(k+1) - E(k) <= W_ext(k) + eps at every step
 */

const TAU = Math.PI * 2;
const AIR_DENSITY = 1.204; // kg/m^3 at 20 C, 1 atm
const SPEED_OF_SOUND = 343.0; // m/s at 20 C

// ============================================================================
// 1. Subsystem Coupling Modes, Authoritative Coupling Graph & Auditor
// ============================================================================

export const COUPLING_MODES = Object.freeze({
    ONE_WAY_OBSERVATION: 'one_way_observation',
    STAGGERED_BIDIRECTIONAL: 'staggered_bidirectional',
    ITERATIVELY_CONVERGED: 'iteratively_converged',
    MONOLITHIC: 'monolithic',
});

const VALID_COUPLING_MODES = new Set(Object.values(COUPLING_MODES));

const VALID_SI_UNITS = new Set([
    '1',
    'm',
    'kg',
    's',
    'N',
    'Pa',
    'J',
    'W',
    'K',
    'C',
    'degC',
    'A',
    'V',
    'Ohm',
    'Hz',
    'rad',
    'rad/s',
    'rad/s^2',
    'm/s',
    'm/s^2',
    'm^2',
    'm^3',
    'kg/m^3',
    'N*m',
    'N·m',
    'N*s',
    'N·s',
    'N/m',
    'N*s/m',
    'N·s/m',
    'N*m/rad',
    'N·m/rad',
    'N*m*s/rad',
    'N·m·s/rad',
    'Pa*s',
    'Pa·s',
    'dB',
    'L',
]);

const VALID_QUANTITY_DIRECTIONS = new Set(['forward', 'feedback', 'bidirectional']);

function freezeDeep(obj) {
    if (obj === null || typeof obj !== 'object' || Object.isFrozen(obj)) return obj;
    if (Array.isArray(obj)) {
        for (let i = 0; i < obj.length; i++) freezeDeep(obj[i]);
        return Object.freeze(obj);
    }
    for (const val of Object.values(obj)) freezeDeep(val);
    return Object.freeze(obj);
}

/**
 * Authoritative, auditable registry of real physical subsystem interfaces in CommandAGI.
 * Every edge corresponds directly to implemented modules and coupling paths in
 * `packages/domain/world/` and `packages/runtime/adapters/sim-engine.js`.
 */
export const SUBSYSTEM_COUPLING_GRAPH = freezeDeep([
    {
        id: 'rapier_structural_vibration',
        from: 'RapierRigidArticulated',
        to: 'StructuralVibrationEngine',
        exchangedQuantities: [
            { name: 'actuator_torque', unit: 'N·m', direction: 'forward' },
            { name: 'joint_angular_velocity', unit: 'rad/s', direction: 'forward' },
            { name: 'motor_phase_current', unit: 'A', direction: 'forward' },
            { name: 'contact_impact_impulse', unit: 'N·s', direction: 'forward' },
            { name: 'contact_duration', unit: 's', direction: 'forward' },
            { name: 'end_effector_pose_perturbation', unit: 'm', direction: 'feedback' },
            { name: 'end_effector_vibration_velocity', unit: 'm/s', direction: 'feedback' },
            { name: 'imu_structural_acceleration', unit: 'm/s^2', direction: 'feedback' },
            { name: 'modal_contact_compliance_force', unit: 'N', direction: 'feedback' },
            { name: 'modal_contact_feedback_impulse', unit: 'N·s', direction: 'feedback' },
        ],
        directionality: COUPLING_MODES.ITERATIVELY_CONVERGED,
        cadenceHz: 240,
        integrator: 'exact_exponential_modal_ode_with_passive_2port_rapier_impulse_feedback',
        conservationProperties: {
            energy: 'passive_dissipative_exact_exponential_balance_with_striker_ke_deduction',
            momentum: 'modal_base_reaction_and_newton_passive_interface_impulse_exchange',
            mass: 'exact_fem_or_analytical_consistent_mass',
        },
        passivityGuarantee: {
            guaranteed: true,
            mechanism: 'exact_exponential_or_newmark_modal_step_with_passive_2port_impedance_gate_in_SimEngine',
            discreteBound: 'E_tot(k+1) - E_tot(k) <= W_ext(k) + eps verified every coupled substep',
        },
        knownApproximations: [
            'Small-strain linear elastodynamics superposed on rigid/articulated link reference frames',
            'Passive 2-port impedance impulse feedback applied directly to contacting Rapier bodies in MultiphysicsCoupler.postStep',
        ],
        verificationStatus: 'verified',
        testRef: 'packages/domain/world/__tests__/multiphysics-coupler.test.mjs',
    },
    {
        id: 'structural_vibration_modal_acoustics',
        from: 'StructuralVibrationEngine',
        to: 'ModalAcousticEngine',
        exchangedQuantities: [
            { name: 'modal_surface_velocity', unit: 'm/s', direction: 'forward' },
            { name: 'modal_frequency', unit: 'Hz', direction: 'forward' },
            { name: 'radiation_efficiency', unit: '1', direction: 'forward' },
            { name: 'radiating_surface_area', unit: 'm^2', direction: 'forward' },
            { name: 'radiated_acoustic_pressure', unit: 'Pa', direction: 'forward' },
            {
                name: 'acoustic_to_structure_excitation_force',
                unit: 'N',
                direction: 'feedback',
                optional: true,
                activationCondition: 'SPL > 90 dB re 20 uPa (staggered_bidirectional opt-in)',
            },
        ],
        directionality: COUPLING_MODES.ONE_WAY_OBSERVATION,
        optionalFeedbackMode: COUPLING_MODES.STAGGERED_BIDIRECTIONAL,
        cadenceHz: 48000,
        integrator: 'exact_rotation_modal_resonator_bank_with_2.5ms_envelope_smoothing',
        conservationProperties: {
            energy: 'passive_acoustic_radiation_zero_when_idle',
            momentum: 'far_field_baffled_radiation_pressure_only',
            mass: 'invariant',
        },
        passivityGuarantee: {
            guaranteed: true,
            mechanism: 'positive_modal_damping_and_exact_zero_idle_synthesis_floor',
            discreteBound: 'RMS === 0 when actuators and structures are idle; soft-limited < 0.98',
        },
        knownApproximations: [
            'One-way structural-to-acoustic radiation by default via ContactAudio.renderBlock; staggered acoustic-to-structure back-coupling is optional above SPL threshold',
            'Baffled finite-structure critical coincidence frequency radiation efficiency approximation',
        ],
        verificationStatus: 'verified',
        testRef: 'packages/domain/world/__tests__/multiphysics-coupling.test.mjs',
    },
    {
        id: 'rapier_nedo_deformable',
        from: 'RapierRigidArticulated',
        to: 'NeDODeformableSolver',
        exchangedQuantities: [
            { name: 'rigid_collider_position', unit: 'm', direction: 'forward' },
            { name: 'rigid_collider_linear_velocity', unit: 'm/s', direction: 'forward' },
            { name: 'rigid_collider_angular_velocity', unit: 'rad/s', direction: 'forward' },
            { name: 'pinned_vertex_position', unit: 'm', direction: 'forward' },
            { name: 'cloth_contact_reaction_force', unit: 'N', direction: 'feedback' },
            { name: 'cloth_contact_reaction_torque', unit: 'N·m', direction: 'feedback' },
        ],
        directionality: COUPLING_MODES.STAGGERED_BIDIRECTIONAL,
        cadenceHz: 60,
        integrator: 'implicit_euler_nedo_learned_optimizer_planar_dat_plus_rapier_pushBodies',
        conservationProperties: {
            energy: 'dissipative_c2_contact_barrier_and_c1_coulomb_friction',
            momentum: 'action_reaction_impulse_transfer_via_SimEngine_pushBodies_unpushBodies',
            mass: 'exact_per_vertex_lumped_mass_conservation',
        },
        passivityGuarantee: {
            guaranteed: true,
            mechanism: 'planar_dat_penetration_free_projection_and_single_step_reaction_removal',
            discreteBound: 'cloth/soft contact impulses divided by acc.time applied for one rigid step and cleared in unpushBodies',
        },
        knownApproximations: [
            'Staggered one-step lag: NeDO solves against rigid poses over the step, then transfers mean reaction force/torque to dynamic Rapier bodies in pushBodies',
            'Fixed and kinematic colliders constrain deformable vertices without receiving reaction motion',
        ],
        verificationStatus: 'verified',
        testRef: 'packages/domain/world/human-biomechanics.js#verifyHumanGarmentDrape',
    },
    {
        id: 'rapier_physical_mechanics',
        from: 'RapierRigidArticulated',
        to: 'PhysicalMechanics',
        exchangedQuantities: [
            { name: 'contact_normal_force', unit: 'N', direction: 'forward' },
            { name: 'contact_slip_velocity', unit: 'm/s', direction: 'forward' },
            { name: 'thermal_power_input', unit: 'W', direction: 'forward' },
            { name: 'fluid_piston_displacement', unit: 'm^3', direction: 'forward' },
            { name: 'stribeck_friction_force', unit: 'N', direction: 'feedback' },
            { name: 'archard_wear_volume', unit: 'm^3', direction: 'feedback' },
            { name: 'tendon_cable_tension', unit: 'N', direction: 'feedback' },
            { name: 'thermal_node_temperature', unit: 'K', direction: 'feedback' },
            { name: 'mna_node_voltage', unit: 'V', direction: 'feedback' },
            { name: 'mna_branch_current', unit: 'A', direction: 'feedback' },
            { name: 'fluid_transferred_volume', unit: 'm^3', direction: 'feedback' },
        ],
        directionality: COUPLING_MODES.STAGGERED_BIDIRECTIONAL,
        cadenceHz: 60,
        integrator: 'implicit_lumped_thermal_rc_exact_dc_mna_and_stribeck_friction_step',
        conservationProperties: {
            energy: 'passive_stribeck_dissipation_and_thermal_rc_conservation',
            momentum: 'coulomb_stribeck_opposes_relative_slip',
            mass: 'exact_incompressible_fluid_volume_conservation',
        },
        passivityGuarantee: {
            guaranteed: true,
            mechanism: 'dissipative_stribeck_law_and_unconditionally_stable_implicit_thermal_rc',
            discreteBound: 'F_friction · v_slip <= 0; implicit thermal eigenvalues strictly in (0, 1]',
        },
        knownApproximations: [
            'Quasi-static DC Modified Nodal Analysis (MNA) for electrical circuits; no RF wave propagation',
            'Lumped-element RC thermal network and staggered per-step coupling to rigid contact states',
        ],
        verificationStatus: 'verified',
        testRef: 'packages/domain/world/physical-mechanics.js#CausalityAuditor',
    },
    {
        id: 'rapier_surface_writing',
        from: 'RapierRigidArticulated',
        to: 'SurfaceWritingEngine',
        exchangedQuantities: [
            { name: 'stylus_tip_position', unit: 'm', direction: 'forward' },
            { name: 'surface_z_clearance', unit: 'm', direction: 'forward' },
            { name: 'contact_normal_force', unit: 'N', direction: 'forward' },
            { name: 'tangential_stroke_velocity', unit: 'm/s', direction: 'forward' },
            { name: 'stylus_tilt_angle', unit: 'rad', direction: 'forward' },
            { name: 'deposited_pigment_mass', unit: 'kg', direction: 'forward' },
            { name: 'tangential_friction_telemetry', unit: 'N', direction: 'forward' },
        ],
        directionality: COUPLING_MODES.ONE_WAY_OBSERVATION,
        cadenceHz: 60,
        integrator: 'contact_causal_raster_deposition_and_archard_tip_wear',
        conservationProperties: {
            energy: 'abrasive_work_logged_monotonically',
            momentum: 'friction_reported_as_telemetry_only',
            mass: 'pigment_film_and_eraser_crumb_volume_tracked',
        },
        passivityGuarantee: {
            guaranteed: true,
            mechanism: 'strict_contact_causality_gate_on_clearance_and_min_force',
            discreteBound: 'zero pigment, zero wear, and zero friction when zClearance > 0.2 mm or F_n < media.minForceN',
        },
        knownApproximations: [
            'One-way contact force/velocity observation into raster pigment deposition and wear; tangential friction is returned as telemetry rather than injected into Rapier contact constraints',
        ],
        verificationStatus: 'verified',
        testRef: 'packages/domain/world/surface-writing.js',
    },
    {
        id: 'lifecycle_batteries_sim_actuators',
        from: 'DeviceLifecycleAndBatteries',
        to: 'SimEngineActuators',
        exchangedQuantities: [
            { name: 'admissible_torque_scale', unit: '1', direction: 'forward' },
            { name: 'bus_voltage', unit: 'V', direction: 'forward' },
            { name: 'battery_temperature', unit: 'degC', direction: 'forward' },
            { name: 'mechanical_work_increment', unit: 'J', direction: 'feedback' },
            { name: 'peak_joint_torque', unit: 'N·m', direction: 'feedback' },
            { name: 'thermal_dissipation_power', unit: 'W', direction: 'feedback' },
            { name: 'electrical_discharge_energy', unit: 'J', direction: 'feedback' },
        ],
        directionality: COUPLING_MODES.MONOLITHIC,
        cadenceHz: 60,
        integrator: 'monolithic_actuation_time_powerScaleFor_gate_and_exact_energy_balance',
        conservationProperties: {
            energy: 'exact_discrete_battery_storage_conservation_dE_eq_Ein_minus_Eout',
            momentum: 'hard_torque_clamping_at_actuation_time',
            mass: 'invariant',
        },
        passivityGuarantee: {
            guaranteed: true,
            mechanism: 'monolithic_powerScaleFor_zero_gate_on_empty_battery_or_thermal_shutdown',
            discreteBound: 'storedAfterJ - storedBeforeJ === actualInJ - actualOutJ; torqueScale === 0 when wh <= 0 or temp_c >= 78 C or lifecycle shutdown',
        },
        knownApproximations: [
            'Lumped battery thermal mass with Newton convection cooling and piecewise monotonic lifecycle wear thresholds',
        ],
        verificationStatus: 'verified',
        testRef: 'packages/domain/world/device-lifecycle.js',
    },
    {
        id: 'human_biomechanics_sim_hill_muscle',
        from: 'HumanBiomechanics',
        to: 'SimEngineHillMuscle',
        exchangedQuantities: [
            { name: 'joint_realized_torque', unit: 'N·m', direction: 'forward' },
            { name: 'joint_angular_velocity', unit: 'rad/s', direction: 'forward' },
            { name: 'concentric_eccentric_power', unit: 'W', direction: 'forward' },
            { name: 'isometric_holding_torque', unit: 'N·m', direction: 'forward' },
            { name: 'local_muscular_fatigue', unit: '1', direction: 'feedback' },
            { name: 'admissible_torque_ceiling', unit: 'N·m', direction: 'feedback' },
            { name: 'muscle_joint_stiffness', unit: 'N·m/rad', direction: 'feedback' },
            { name: 'muscle_joint_damping', unit: 'N·m·s/rad', direction: 'feedback' },
            { name: 'core_temperature', unit: 'degC', direction: 'feedback' },
        ],
        directionality: COUPLING_MODES.STAGGERED_BIDIRECTIONAL,
        cadenceHz: 60,
        integrator: 'hill_muscle_activation_ode_plus_si_metabolic_fatigue_derating',
        conservationProperties: {
            energy: 'metabolic_glycogen_and_thermoregulatory_heat_balance',
            momentum: 'torque_and_stiffness_bounded_by_physiological_ceiling',
            mass: 'winter_dempster_segment_mass_fractions_sum_to_1',
        },
        passivityGuarantee: {
            guaranteed: true,
            mechanism: 'monotonic_fatigue_and_tissue_integrity_torque_derating_with_activation_lag',
            discreteBound: '0 <= |tau_eff| <= cap * bioScale; fatigue strictly increases under suprabasal work',
        },
        knownApproximations: [
            'Per-joint Hill torque-velocity and isometric cost integrated at scene cadence with staggered systemic physiology update',
        ],
        verificationStatus: 'verified',
        testRef: 'packages/domain/world/human-biomechanics.js',
    },
    {
        id: 'spatial_speech_social_cognition',
        from: 'SpatialSpeechBus',
        to: 'SocialCognitionEngine',
        exchangedQuantities: [
            { name: 'acoustic_speech_pressure', unit: 'Pa', direction: 'forward' },
            { name: 'listener_ear_position', unit: 'm', direction: 'forward' },
            { name: 'received_signal_to_noise_ratio', unit: 'dB', direction: 'forward' },
            { name: 'snr_gated_intelligibility', unit: '1', direction: 'forward' },
        ],
        directionality: COUPLING_MODES.ONE_WAY_OBSERVATION,
        cadenceHz: 16000,
        integrator: 'geometric_acoustic_propagation_woodworth_itd_and_snr_gated_asr',
        conservationProperties: {
            energy: 'inverse_distance_and_wall_occlusion_attenuation',
            momentum: 'none',
            mass: 'invariant',
        },
        passivityGuarantee: {
            guaranteed: true,
            mechanism: 'strict_epistemic_isolation_with_zero_telepathic_text_channel',
            discreteBound: 'intelligibility degrades monotonically with SNR; unintelligible below -3 dB',
        },
        knownApproximations: [
            'Parametric SNR-to-word-dropout transcription and spherical-head Woodworth ITD/ILD diffraction model',
        ],
        verificationStatus: 'verified',
        testRef: 'packages/domain/world/social-speech.js',
    },
    {
        id: 'rapier_volumetric_soft_tissue',
        from: 'RapierRigidArticulated',
        to: 'VolumetricSoftTissueSolver',
        exchangedQuantities: [
            { name: 'host_bone_pose', unit: 'm', direction: 'forward' },
            { name: 'contacting_body_velocity', unit: 'm/s', direction: 'forward' },
            { name: 'muscle_activation', unit: '1', direction: 'forward' },
            { name: 'outer_contact_reaction_force', unit: 'N', direction: 'feedback' },
            { name: 'outer_contact_reaction_torque', unit: 'N·m', direction: 'feedback' },
            { name: 'anchor_bone_reaction_force', unit: 'N', direction: 'feedback' },
            { name: 'viscoelastic_hysteresis_power', unit: 'W', direction: 'feedback' },
        ],
        directionality: COUPLING_MODES.ITERATIVELY_CONVERGED,
        cadenceHz: 60,
        integrator: 'gauss_seidel_substepped_stable_neohookean_kelvin_voigt_with_rapier_pushBodies',
        conservationProperties: {
            energy: 'stable_neohookean_strain_energy_plus_nonnegative_kelvin_voigt_dissipation',
            momentum: 'exact_newtons_third_law_outer_contact_and_inner_anchor_wrenches',
            mass: 'exact_lumped_tetrahedral_mass_conservation',
        },
        passivityGuarantee: {
            guaranteed: true,
            mechanism: 'diagonal_implicit_symplectic_tet_update_with_nonnegative_viscoelastic_rate_and_passive_contact_barrier',
            discreteBound: 'P_visc : F_dot >= 0 everywhere; fn >= 0 (zero artificial adhesion)',
        },
        knownApproximations: [
            '4-node linear tetrahedral mesh with Smith et al. (2018) Stable Neo-Hookean elasticity and Kelvin-Voigt rate damping',
            'Gauss-Seidel outer relaxation with dynamic proxy substepping before Rapier world.step()',
        ],
        verificationStatus: 'verified',
        testRef: 'packages/domain/world/__tests__/multiphysics-coupler.test.mjs',
    },
    {
        id: 'rapier_thermal_friction_wear',
        from: 'RapierRigidArticulated',
        to: 'ThermalTribologyCoupler',
        exchangedQuantities: [
            { name: 'contact_normal_force', unit: 'N', direction: 'forward' },
            { name: 'contact_slip_velocity', unit: 'm/s', direction: 'forward' },
            { name: 'frictional_dissipation_power', unit: 'W', direction: 'forward' },
            { name: 'hysteresis_and_joule_heat', unit: 'W', direction: 'forward' },
            { name: 'temperature_coupled_friction_coeff', unit: '1', direction: 'feedback' },
            { name: 'andrade_fluid_viscosity', unit: 'Pa·s', direction: 'feedback' },
            { name: 'archard_wear_volume', unit: 'm^3', direction: 'feedback' },
            { name: 'interface_temperature', unit: 'K', direction: 'feedback' },
        ],
        directionality: COUPLING_MODES.ITERATIVELY_CONVERGED,
        cadenceHz: 60,
        integrator: 'gauss_seidel_implicit_backward_euler_thermal_rc_to_live_rapier_collider_friction',
        conservationProperties: {
            energy: 'passive_frictional_power_into_implicit_thermal_rc_capacitance',
            momentum: 'live_rapier_collider_setFriction_mu_of_T_opposes_relative_slip',
            mass: 'monotonic_archard_wear_volume_tracking',
        },
        passivityGuarantee: {
            guaranteed: true,
            mechanism: 'unconditionally_stable_implicit_thermal_rc_and_bounded_positive_mu_of_T_and_eta_of_T',
            discreteBound: 'mu(T) in [muMin, muMax] > 0; P_fric = F_t * |v_slip| >= 0',
        },
        knownApproximations: [
            'Lumped thermal RC interface node with configurable frictional heat partition fraction',
            'Rapier collider friction updated live each step via collider.setFriction(mu(T))',
        ],
        verificationStatus: 'verified',
        testRef: 'packages/domain/world/__tests__/multiphysics-coupler.test.mjs',
    },
    {
        id: 'electromechanical_backemf_actuators',
        from: 'ElectromechanicalDriveCoupler',
        to: 'SimEngineActuators',
        exchangedQuantities: [
            { name: 'bus_voltage', unit: 'V', direction: 'forward' },
            { name: 'joint_angular_velocity', unit: 'rad/s', direction: 'forward' },
            { name: 'winding_temperature', unit: 'K', direction: 'forward' },
            { name: 'admissible_motor_current', unit: 'A', direction: 'feedback' },
            { name: 'back_emf_limited_torque', unit: 'N·m', direction: 'feedback' },
            { name: 'thermal_winding_resistance', unit: 'Ohm', direction: 'feedback' },
            { name: 'copper_joule_heat_power', unit: 'W', direction: 'feedback' },
        ],
        directionality: COUPLING_MODES.STAGGERED_BIDIRECTIONAL,
        cadenceHz: 60,
        integrator: 'exact_dc_bldc_back_emf_and_copper_thermal_resistance_in_applyActuators',
        conservationProperties: {
            energy: 'exact_power_conservation_P_elec_eq_P_mech_plus_P_joule',
            momentum: 'back_emf_and_current_limited_torque_clamping_before_rapier_step',
            mass: 'invariant',
        },
        passivityGuarantee: {
            guaranteed: true,
            mechanism: 'exact_V_I_power_balance_with_positive_winding_resistance_R_of_T',
            discreteBound: '|P_elec - (P_mech + P_joule)| < 1e-12 W when k_t === k_e; P_joule = I^2 R(T) >= 0',
        },
        knownApproximations: [
            'Quasi-static armature inductance neglected (L * dI/dt << I * R at 60-240 Hz mechanical cadence)',
        ],
        verificationStatus: 'verified',
        testRef: 'packages/domain/world/__tests__/multiphysics-coupler.test.mjs',
    },
]);

/**
 * Audit a multiphysics subsystem coupling graph for structural completeness,
 * valid coupling modes, SI unit consistency, passivity metadata, and verification
 * of all bidirectional / tightly coupled interfaces.
 *
 * @param {Array<object>} [graph=SUBSYSTEM_COUPLING_GRAPH]
 * @returns {object} Machine-readable audit report
 */
export function auditCouplingGraph(graph = SUBSYSTEM_COUPLING_GRAPH) {
    const edges = Array.isArray(graph) ? graph : (Array.isArray(graph?.edges) ? graph.edges : null);
    const errors = [];
    const warnings = [];
    const invalidEdges = [];
    const unverifiedBidirectionalEdges = [];
    const unitViolations = [];
    const passivityViolations = [];

    if (!edges || edges.length === 0) {
        errors.push('Coupling graph must be a non-empty array of edges');
        return {
            valid: false,
            edgeCount: 0,
            nodeCount: 0,
            nodes: [],
            countsByMode: {
                [COUPLING_MODES.ONE_WAY_OBSERVATION]: 0,
                [COUPLING_MODES.STAGGERED_BIDIRECTIONAL]: 0,
                [COUPLING_MODES.ITERATIVELY_CONVERGED]: 0,
                [COUPLING_MODES.MONOLITHIC]: 0,
            },
            invalidEdges: ['<empty_graph>'],
            unverifiedBidirectionalEdges,
            unitViolations,
            passivityViolations,
            warnings,
            errors,
        };
    }

    const seenIds = new Set();
    const nodes = new Set();
    const countsByMode = {
        [COUPLING_MODES.ONE_WAY_OBSERVATION]: 0,
        [COUPLING_MODES.STAGGERED_BIDIRECTIONAL]: 0,
        [COUPLING_MODES.ITERATIVELY_CONVERGED]: 0,
        [COUPLING_MODES.MONOLITHIC]: 0,
    };

    const REQUIRED_FIELDS = [
        'id',
        'from',
        'to',
        'exchangedQuantities',
        'directionality',
        'cadenceHz',
        'integrator',
        'conservationProperties',
        'passivityGuarantee',
        'knownApproximations',
        'verificationStatus',
        'testRef',
    ];

    for (let i = 0; i < edges.length; i++) {
        const edge = edges[i];
        const edgeId = typeof edge?.id === 'string' && edge.id.trim() ? edge.id : `edge[${i}]`;
        const edgeErrors = [];

        if (!edge || typeof edge !== 'object') {
            errors.push(`${edgeId}: edge must be an object`);
            invalidEdges.push({ id: edgeId, reasons: ['not_an_object'] });
            continue;
        }

        for (const field of REQUIRED_FIELDS) {
            if (edge[field] === undefined || edge[field] === null) {
                edgeErrors.push(`missing required field "${field}"`);
            }
        }

        if (typeof edge.id !== 'string' || !edge.id.trim()) {
            edgeErrors.push('id must be a non-empty string');
        } else if (seenIds.has(edge.id)) {
            edgeErrors.push(`duplicate edge id "${edge.id}"`);
        } else {
            seenIds.add(edge.id);
        }

        if (typeof edge.from !== 'string' || !edge.from.trim()) {
            edgeErrors.push('from must be a non-empty string');
        } else {
            nodes.add(edge.from);
        }

        if (typeof edge.to !== 'string' || !edge.to.trim()) {
            edgeErrors.push('to must be a non-empty string');
        } else {
            nodes.add(edge.to);
        }

        if (edge.from && edge.to && edge.from === edge.to) {
            edgeErrors.push(`self-loop edge "${edge.from}" -> "${edge.to}" is not allowed`);
        }

        if (!VALID_COUPLING_MODES.has(edge.directionality)) {
            edgeErrors.push(`invalid directionality "${String(edge.directionality)}"`);
        } else {
            countsByMode[edge.directionality] += 1;
        }

        if (!(typeof edge.cadenceHz === 'number' && Number.isFinite(edge.cadenceHz) && edge.cadenceHz > 0)) {
            edgeErrors.push(`cadenceHz must be a positive finite number (got ${String(edge.cadenceHz)})`);
        }

        if (typeof edge.integrator !== 'string' || !edge.integrator.trim()) {
            edgeErrors.push('integrator must be a non-empty string');
        }

        // Validate exchanged quantities and SI units
        let hasForward = false;
        let hasFeedback = false;
        if (!Array.isArray(edge.exchangedQuantities) || edge.exchangedQuantities.length === 0) {
            edgeErrors.push('exchangedQuantities must be a non-empty array');
        } else {
            for (let qIdx = 0; qIdx < edge.exchangedQuantities.length; qIdx++) {
                const q = edge.exchangedQuantities[qIdx];
                if (!q || typeof q !== 'object' || typeof q.name !== 'string' || !q.name.trim()) {
                    edgeErrors.push(`exchangedQuantities[${qIdx}] missing valid name`);
                    continue;
                }
                if (typeof q.unit !== 'string' || !VALID_SI_UNITS.has(q.unit)) {
                    const msg = `${edgeId}.${q.name}: invalid or non-SI unit "${String(q.unit)}"`;
                    unitViolations.push({ edgeId, quantity: q.name, unit: q.unit });
                    edgeErrors.push(msg);
                }
                const dir = q.direction ?? 'forward';
                if (!VALID_QUANTITY_DIRECTIONS.has(dir)) {
                    edgeErrors.push(`${edgeId}.${q.name}: invalid direction "${String(dir)}"`);
                } else {
                    if (dir === 'forward' || dir === 'bidirectional') hasForward = true;
                    if ((dir === 'feedback' || dir === 'bidirectional') && !q.optional) hasFeedback = true;
                }
            }
        }

        const isBidirectional =
            edge.directionality === COUPLING_MODES.STAGGERED_BIDIRECTIONAL ||
            edge.directionality === COUPLING_MODES.ITERATIVELY_CONVERGED ||
            edge.directionality === COUPLING_MODES.MONOLITHIC;

        if (isBidirectional && (!hasForward || !hasFeedback)) {
            edgeErrors.push(
                `bidirectional edge (${edge.directionality}) must declare both forward and feedback exchangedQuantities`
            );
        }
        if (edge.directionality === COUPLING_MODES.ONE_WAY_OBSERVATION && hasFeedback) {
            edgeErrors.push('one_way_observation edge cannot have non-optional feedback quantities');
        }

        // Conservation properties check
        const cp = edge.conservationProperties;
        if (!cp || typeof cp !== 'object') {
            edgeErrors.push('conservationProperties must be an object');
        } else {
            for (const key of ['energy', 'momentum', 'mass']) {
                if (typeof cp[key] !== 'string' || !cp[key].trim()) {
                    edgeErrors.push(`conservationProperties.${key} must be a non-empty string`);
                }
            }
        }

        // Passivity guarantee check
        const pg = edge.passivityGuarantee;
        if (!pg || typeof pg !== 'object') {
            passivityViolations.push({ edgeId, reason: 'missing_passivity_metadata' });
            edgeErrors.push('passivityGuarantee must be an object');
        } else {
            if (typeof pg.guaranteed !== 'boolean') {
                passivityViolations.push({ edgeId, reason: 'guaranteed_not_boolean' });
                edgeErrors.push('passivityGuarantee.guaranteed must be boolean');
            } else if (!pg.guaranteed) {
                passivityViolations.push({ edgeId, reason: 'passivity_not_guaranteed' });
                if (isBidirectional) {
                    edgeErrors.push('bidirectional edge lacks passivity guarantee');
                } else {
                    warnings.push(`${edgeId}: passivityGuarantee.guaranteed is false`);
                }
            }
            if (typeof pg.mechanism !== 'string' || !pg.mechanism.trim()) {
                passivityViolations.push({ edgeId, reason: 'missing_mechanism' });
                edgeErrors.push('passivityGuarantee.mechanism must be a non-empty string');
            }
            if (typeof pg.discreteBound !== 'string' || !pg.discreteBound.trim()) {
                passivityViolations.push({ edgeId, reason: 'missing_discrete_bound' });
                edgeErrors.push('passivityGuarantee.discreteBound must be a non-empty string');
            }
        }

        if (!Array.isArray(edge.knownApproximations)) {
            edgeErrors.push('knownApproximations must be an array');
        }

        // Verification status check (strict for all bidirectional/monolithic edges)
        const hasTestRef = typeof edge.testRef === 'string' && edge.testRef.trim().length > 0;
        if (!hasTestRef) {
            edgeErrors.push('testRef must be a non-empty string');
        }
        if (isBidirectional && (edge.verificationStatus !== 'verified' || !hasTestRef)) {
            unverifiedBidirectionalEdges.push({
                id: edgeId,
                directionality: edge.directionality,
                verificationStatus: edge.verificationStatus,
                testRef: edge.testRef ?? null,
            });
            edgeErrors.push(
                `bidirectional edge "${edgeId}" is unverified (status=${String(edge.verificationStatus)})`
            );
        } else if (edge.verificationStatus !== 'verified') {
            warnings.push(`${edgeId}: verificationStatus is "${String(edge.verificationStatus)}"`);
        }

        if (edgeErrors.length > 0) {
            invalidEdges.push({ id: edgeId, reasons: edgeErrors });
            for (const msg of edgeErrors) errors.push(`${edgeId}: ${msg}`);
        }
    }

    const valid =
        errors.length === 0 &&
        invalidEdges.length === 0 &&
        unverifiedBidirectionalEdges.length === 0 &&
        unitViolations.length === 0 &&
        passivityViolations.length === 0;

    return {
        valid,
        edgeCount: edges.length,
        nodeCount: nodes.size,
        nodes: Array.from(nodes).sort(),
        countsByMode,
        invalidEdges,
        unverifiedBidirectionalEdges,
        unitViolations,
        passivityViolations,
        warnings,
        errors,
    };
}

// ============================================================================
// 2. Generalized Elastic Mesh FEM Matrix Assembly (3D Tet & 1D Beam)
// ============================================================================

function makeMatrix2D(n) {
    const M = new Array(n);
    for (let i = 0; i < n; i++) M[i] = new Float64Array(n);
    return M;
}

/**
 * Generate a conforming 3D tetrahedral mesh of an axis-aligned box
 * `[0, length] x [-width/2, width/2] x [-height/2, height/2]` using the
 * exact 6-tetrahedron Kuhn decomposition of each hexahedral cell.
 *
 * Shared faces between adjacent cells use identical diagonals (guaranteed conforming),
 * and sum of tetrahedron volumes equals `length * width * height` identically.
 */
export function generateBoxTetMesh({
    length,
    width,
    height,
    nx = 4,
    ny = 1,
    nz = 1,
    centeredYZ = true,
}) {
    if (!(length > 0 && width > 0 && height > 0)) {
        throw new Error('generateBoxTetMesh requires positive length, width, and height');
    }
    const ixCount = Math.max(1, Math.floor(nx));
    const iyCount = Math.max(1, Math.floor(ny));
    const izCount = Math.max(1, Math.floor(nz));

    const vx = ixCount + 1;
    const vy = iyCount + 1;
    const vz = izCount + 1;
    const y0 = centeredYZ ? -0.5 * width : 0.0;
    const z0 = centeredYZ ? -0.5 * height : 0.0;

    const vertices = [];
    const fixedRootIndices = [];
    const tipIndices = [];

    const vid = (ix, iy, iz) => (ix * vy + iy) * vz + iz;

    for (let ix = 0; ix < vx; ix++) {
        const x = (ix / ixCount) * length;
        for (let iy = 0; iy < vy; iy++) {
            const y = y0 + (iy / iyCount) * width;
            for (let iz = 0; iz < vz; iz++) {
                const z = z0 + (iz / izCount) * height;
                const idx = vertices.length;
                vertices.push([x, y, z]);
                if (ix === 0) fixedRootIndices.push(idx);
                if (ix === ixCount) tipIndices.push(idx);
            }
        }
    }

    // 6-tet Kuhn decomposition of [0,1]^3 along main diagonal (0,0,0)->(1,1,1)
    const tets = [];
    for (let ix = 0; ix < ixCount; ix++) {
        for (let iy = 0; iy < iyCount; iy++) {
            for (let iz = 0; iz < izCount; iz++) {
                const c000 = vid(ix, iy, iz);
                const c100 = vid(ix + 1, iy, iz);
                const c010 = vid(ix, iy + 1, iz);
                const c110 = vid(ix + 1, iy + 1, iz);
                const c001 = vid(ix, iy, iz + 1);
                const c101 = vid(ix + 1, iy, iz + 1);
                const c011 = vid(ix, iy + 1, iz + 1);
                const c111 = vid(ix + 1, iy + 1, iz + 1);

                // 6 permutations of x <= y <= z, all oriented with positive determinant
                tets.push([c000, c100, c110, c111]);
                tets.push([c000, c100, c111, c101]);
                tets.push([c000, c101, c111, c001]);
                tets.push([c000, c001, c111, c011]);
                tets.push([c000, c011, c111, c010]);
                tets.push([c000, c010, c111, c110]);
            }
        }
    }

    return {
        vertices,
        tets,
        fixedRootIndices,
        tipIndices,
        dimensions: { length, width, height, nx: ixCount, ny: iyCount, nz: izCount },
    };
}

function normalizeVertices3D(vertices) {
    if (!vertices || vertices.length === 0) {
        throw new Error('buildTetMeshMatrices requires non-empty vertices');
    }
    if (Array.isArray(vertices[0]) || ArrayBuffer.isView(vertices[0])) {
        const n = vertices.length;
        const flat = new Float64Array(n * 3);
        for (let i = 0; i < n; i++) {
            const p = vertices[i];
            if (!p || p.length < 3) throw new Error(`Invalid 3D vertex at index ${i}`);
            flat[3 * i] = Number(p[0]);
            flat[3 * i + 1] = Number(p[1]);
            flat[3 * i + 2] = Number(p[2]);
        }
        return { flat, count: n };
    }
    if (vertices.length % 3 !== 0) {
        throw new Error('Flat vertices array length must be a multiple of 3');
    }
    return { flat: Float64Array.from(vertices), count: vertices.length / 3 };
}

function normalizeTets(tets, nVerts) {
    if (!tets || tets.length === 0) {
        throw new Error('buildTetMeshMatrices requires non-empty tets');
    }
    if (Array.isArray(tets[0]) || ArrayBuffer.isView(tets[0])) {
        const n = tets.length;
        const flat = new Int32Array(n * 4);
        for (let e = 0; e < n; e++) {
            const t = tets[e];
            if (!t || t.length < 4) throw new Error(`Invalid tetrahedron at index ${e}`);
            for (let a = 0; a < 4; a++) {
                const idx = t[a] | 0;
                if (idx < 0 || idx >= nVerts) {
                    throw new Error(`Tet ${e} references out-of-range vertex ${idx} (nVerts=${nVerts})`);
                }
                flat[4 * e + a] = idx;
            }
        }
        return { flat, count: n };
    }
    if (tets.length % 4 !== 0) {
        throw new Error('Flat tets array length must be a multiple of 4');
    }
    const flat = Int32Array.from(tets);
    for (let i = 0; i < flat.length; i++) {
        if (flat[i] < 0 || flat[i] >= nVerts) {
            throw new Error(`Tet array references out-of-range vertex ${flat[i]}`);
        }
    }
    return { flat, count: flat.length / 4 };
}

/**
 * Assemble exact 3D linear tetrahedral finite-element stiffness `K` and mass `M` matrices
 * (4-node constant-strain tetrahedron) with isotropic Hooke elasticity `D(E, nu)` and
 * exact Dirichlet boundary condition elimination.
 *
 * Element stiffness: K_e = V_e * B_e^T * D * B_e
 * Element consistent mass: M_e = (rho * V_e / 20) * (I_4 + 1 1^T) (x) I_3
 * (or lumped diagonal mass M_e = (rho * V_e / 4) * I_12 when `massLumping = true`).
 *
 * @param {object} params
 * @returns {object} `{ K, M, freeDofs, fixedDofs, totalDofs, nFree, totalVolume, totalMass, ... }`
 */
export function buildTetMeshMatrices({
    vertices,
    tets,
    youngsModulus,
    poissonRatio = 0.3,
    density,
    fixedVertexIndices = [],
    fixedDofs = null,
    massLumping = false,
}) {
    if (!(youngsModulus > 0 && Number.isFinite(youngsModulus))) {
        throw new Error('buildTetMeshMatrices requires positive finite youngsModulus');
    }
    if (!(poissonRatio > -1.0 && poissonRatio < 0.5 && Number.isFinite(poissonRatio))) {
        throw new Error('buildTetMeshMatrices requires poissonRatio in (-1, 0.5)');
    }
    if (!(density > 0 && Number.isFinite(density))) {
        throw new Error('buildTetMeshMatrices requires positive finite density');
    }

    const { flat: verts, count: nVertices } = normalizeVertices3D(vertices);
    const { flat: tetIdx, count: nTets } = normalizeTets(tets, nVertices);
    const totalDofs = nVertices * 3;

    // Build Dirichlet DOF map: globalDof -> freeIndex (or -1 if constrained)
    const isFixed = new Uint8Array(totalDofs);
    if (fixedVertexIndices) {
        for (const vIdx of fixedVertexIndices) {
            const v = vIdx | 0;
            if (v >= 0 && v < nVertices) {
                isFixed[3 * v] = 1;
                isFixed[3 * v + 1] = 1;
                isFixed[3 * v + 2] = 1;
            }
        }
    }
    if (fixedDofs) {
        for (const d of fixedDofs) {
            const dof = d | 0;
            if (dof >= 0 && dof < totalDofs) isFixed[dof] = 1;
        }
    }

    const dofMap = new Int32Array(totalDofs);
    const freeDofsList = [];
    const fixedDofsList = [];
    for (let d = 0; d < totalDofs; d++) {
        if (isFixed[d]) {
            dofMap[d] = -1;
            fixedDofsList.push(d);
        } else {
            dofMap[d] = freeDofsList.length;
            freeDofsList.push(d);
        }
    }

    const nFree = freeDofsList.length;
    if (nFree === 0) {
        throw new Error('All DOFs are constrained; at least one free DOF is required');
    }

    const K = makeMatrix2D(nFree);
    const M = makeMatrix2D(nFree);

    // Isotropic 3D Hooke constitutive matrix D (6x6, Voigt [xx, yy, zz, xy, yz, zx])
    const lambda = (youngsModulus * poissonRatio) / ((1.0 + poissonRatio) * (1.0 - 2.0 * poissonRatio));
    const mu = youngsModulus / (2.0 * (1.0 + poissonRatio));
    const c11 = lambda + 2.0 * mu;

    // Reusable per-element scratch buffers
    const grad = new Float64Array(12); // 4 nodes x 3 partials (dx, dy, dz)
    const B = new Float64Array(6 * 12); // row-major 6 x 12
    const DB = new Float64Array(6 * 12); // D * B (6 x 12)
    const localFree = new Int32Array(12);

    let totalVolume = 0.0;

    for (let e = 0; e < nTets; e++) {
        const i0 = tetIdx[4 * e];
        const i1 = tetIdx[4 * e + 1];
        const i2 = tetIdx[4 * e + 2];
        const i3 = tetIdx[4 * e + 3];

        const x0 = verts[3 * i0], y0 = verts[3 * i0 + 1], z0 = verts[3 * i0 + 2];
        const j00 = verts[3 * i1] - x0, j01 = verts[3 * i2] - x0, j02 = verts[3 * i3] - x0;
        const j10 = verts[3 * i1 + 1] - y0, j11 = verts[3 * i2 + 1] - y0, j12 = verts[3 * i3 + 1] - y0;
        const j20 = verts[3 * i1 + 2] - z0, j21 = verts[3 * i2 + 2] - z0, j22 = verts[3 * i3 + 2] - z0;

        // Cofactors of J for exact determinant and inverse
        const cf00 = j11 * j22 - j12 * j21;
        const cf01 = -(j10 * j22 - j12 * j20);
        const cf02 = j10 * j21 - j11 * j20;
        const detJ = j00 * cf00 + j01 * cf01 + j02 * cf02;
        const vol = Math.abs(detJ) / 6.0;

        if (!(vol > 1e-18) || !Number.isFinite(vol)) {
            throw new Error(`Degenerate or zero-volume tetrahedron at index ${e} (detJ=${detJ})`);
        }
        totalVolume += vol;

        const invDet = 1.0 / detJ;
        // Rows of J^-1 are gradients of N1, N2, N3
        // J^-1 = adj(J) / detJ = cofactor(J)^T / detJ
        const cf10 = -(j01 * j22 - j02 * j21);
        const cf11 = j00 * j22 - j02 * j20;
        const cf12 = -(j00 * j21 - j01 * j20);
        const cf20 = j01 * j12 - j02 * j11;
        const cf21 = -(j00 * j12 - j02 * j10);
        const cf22 = j00 * j11 - j01 * j10;

        // Node 1 gradient = row 0 of J^-1 = [cf00, cf10, cf20] / detJ
        const g1x = cf00 * invDet, g1y = cf10 * invDet, g1z = cf20 * invDet;
        // Node 2 gradient = row 1 of J^-1 = [cf01, cf11, cf21] / detJ
        const g2x = cf01 * invDet, g2y = cf11 * invDet, g2z = cf21 * invDet;
        // Node 3 gradient = row 2 of J^-1 = [cf02, cf12, cf22] / detJ
        const g3x = cf02 * invDet, g3y = cf12 * invDet, g3z = cf22 * invDet;
        // Node 0 gradient = -(g1 + g2 + g3)
        grad[0] = -(g1x + g2x + g3x);
        grad[1] = -(g1y + g2y + g3y);
        grad[2] = -(g1z + g2z + g3z);
        grad[3] = g1x; grad[4] = g1y; grad[5] = g1z;
        grad[6] = g2x; grad[7] = g2y; grad[8] = g2z;
        grad[9] = g3x; grad[10] = g3y; grad[11] = g3z;

        // Build strain-displacement matrix B (6 x 12)
        B.fill(0.0);
        for (let a = 0; a < 4; a++) {
            const ba = grad[3 * a];
            const ca = grad[3 * a + 1];
            const da = grad[3 * a + 2];
            const col = 3 * a;

            B[0 * 12 + col] = ba;           // eps_xx
            B[1 * 12 + col + 1] = ca;       // eps_yy
            B[2 * 12 + col + 2] = da;       // eps_zz
            B[3 * 12 + col] = ca;           // gamma_xy
            B[3 * 12 + col + 1] = ba;
            B[4 * 12 + col + 1] = da;       // gamma_yz
            B[4 * 12 + col + 2] = ca;
            B[5 * 12 + col] = da;           // gamma_zx
            B[5 * 12 + col + 2] = ba;
        }

        // Compute DB = D * B (6 x 12) exploiting isotropic D sparsity
        for (let j = 0; j < 12; j++) {
            const b0 = B[0 * 12 + j];
            const b1 = B[1 * 12 + j];
            const b2 = B[2 * 12 + j];
            DB[0 * 12 + j] = c11 * b0 + lambda * (b1 + b2);
            DB[1 * 12 + j] = c11 * b1 + lambda * (b0 + b2);
            DB[2 * 12 + j] = c11 * b2 + lambda * (b0 + b1);
            DB[3 * 12 + j] = mu * B[3 * 12 + j];
            DB[4 * 12 + j] = mu * B[4 * 12 + j];
            DB[5 * 12 + j] = mu * B[5 * 12 + j];
        }

        // Map element local DOFs to reduced free DOF indices
        const nodes = [i0, i1, i2, i3];
        for (let a = 0; a < 4; a++) {
            const base = 3 * nodes[a];
            localFree[3 * a] = dofMap[base];
            localFree[3 * a + 1] = dofMap[base + 1];
            localFree[3 * a + 2] = dofMap[base + 2];
        }

        // Assemble K_e = V_e * B^T * D * B into global reduced K
        for (let r = 0; r < 12; r++) {
            const gr = localFree[r];
            if (gr < 0) continue;
            const Kr = K[gr];
            for (let c = r; c < 12; c++) {
                const gc = localFree[c];
                if (gc < 0) continue;
                let sum = 0.0;
                for (let s = 0; s < 6; s++) {
                    sum += B[s * 12 + r] * DB[s * 12 + c];
                }
                const val = vol * sum;
                Kr[gc] += val;
                if (gr !== gc) K[gc][gr] += val;
            }
        }

        // Assemble element mass matrix M_e
        if (massLumping) {
            const mNode = (density * vol) * 0.25;
            for (let r = 0; r < 12; r++) {
                const gr = localFree[r];
                if (gr >= 0) M[gr][gr] += mNode;
            }
        } else {
            const mFactor = (density * vol) / 20.0;
            for (let a = 0; a < 4; a++) {
                for (let b = a; b < 4; b++) {
                    const mVal = a === b ? 2.0 * mFactor : mFactor;
                    for (let comp = 0; comp < 3; comp++) {
                        const gr = localFree[3 * a + comp];
                        const gc = localFree[3 * b + comp];
                        if (gr < 0 || gc < 0) continue;
                        M[gr][gc] += mVal;
                        if (gr !== gc) M[gc][gr] += mVal;
                    }
                }
            }
        }
    }

    const totalMass = density * totalVolume;

    return {
        K,
        M,
        freeDofs: Int32Array.from(freeDofsList),
        fixedDofs: Int32Array.from(fixedDofsList),
        totalDofs,
        nFree,
        nVertices,
        nTets,
        dofsPerNode: 3,
        totalVolume,
        totalMass,
        massLumping: Boolean(massLumping),
    };
}

/**
 * Assemble exact Euler-Bernoulli 2-DOF-per-node Hermitian cubic beam finite-element
 * stiffness `K` and consistent mass `M` matrices, applying exact Dirichlet boundary conditions.
 *
 * Node i carries DOFs `[w_i, theta_i]` (transverse deflection in m, rotation in rad).
 * Supported `boundary`: `'cantilever'` (`'clamped_free'`), `'simply_supported'` (`'pinned_pinned'`),
 * `'clamped_clamped'`, `'clamped_pinned'`, `'free_free'`.
 *
 * @param {object} params
 * @returns {object} `{ K, M, freeDofs, fixedDofs, totalDofs, nFree, nNodes, totalVolume, totalMass, ... }`
 */
export function buildBeamMeshMatrices({
    length,
    width,
    height,
    segments = 10,
    youngsModulus,
    density,
    boundary = 'cantilever',
    area = null,
    inertia = null,
}) {
    if (!(length > 0 && Number.isFinite(length))) {
        throw new Error('buildBeamMeshMatrices requires positive length');
    }
    if (!(youngsModulus > 0 && density > 0)) {
        throw new Error('buildBeamMeshMatrices requires positive youngsModulus and density');
    }

    const A = area !== null && area !== undefined ? Number(area) : Number(width) * Number(height);
    const I = inertia !== null && inertia !== undefined
        ? Number(inertia)
        : (Number(width) * Math.pow(Number(height), 3)) / 12.0;

    if (!(A > 0 && I > 0 && Number.isFinite(A) && Number.isFinite(I))) {
        throw new Error('buildBeamMeshMatrices requires positive cross-section width/height (or area/inertia)');
    }

    const nElem = Math.max(1, Math.floor(segments));
    const nNodes = nElem + 1;
    const totalDofs = nNodes * 2;
    const Le = length / nElem;
    const Le2 = Le * Le;
    const Le3 = Le2 * Le;

    // Determine Dirichlet-constrained DOFs from boundary condition
    const fixedSet = new Set();
    if (boundary === 'cantilever' || boundary === 'clamped_free') {
        fixedSet.add(0);
        fixedSet.add(1);
    } else if (boundary === 'simply_supported' || boundary === 'pinned_pinned') {
        fixedSet.add(0);
        fixedSet.add(2 * nElem);
    } else if (boundary === 'clamped_clamped') {
        fixedSet.add(0);
        fixedSet.add(1);
        fixedSet.add(2 * nElem);
        fixedSet.add(2 * nElem + 1);
    } else if (boundary === 'clamped_pinned') {
        fixedSet.add(0);
        fixedSet.add(1);
        fixedSet.add(2 * nElem);
    } else if (boundary === 'free_free') {
        // No constrained DOFs (includes 2 rigid-body modes)
    } else {
        throw new Error(`Unsupported beam boundary condition: "${boundary}"`);
    }

    const dofMap = new Int32Array(totalDofs);
    const freeDofsList = [];
    const fixedDofsList = [];
    for (let d = 0; d < totalDofs; d++) {
        if (fixedSet.has(d)) {
            dofMap[d] = -1;
            fixedDofsList.push(d);
        } else {
            dofMap[d] = freeDofsList.length;
            freeDofsList.push(d);
        }
    }

    const nFree = freeDofsList.length;
    if (nFree === 0) {
        throw new Error('Beam mesh has zero free DOFs; increase segments');
    }

    const K = makeMatrix2D(nFree);
    const M = makeMatrix2D(nFree);

    // Exact Hermitian cubic element stiffness (4x4)
    const kPref = (youngsModulus * I) / Le3;
    const Ke = [
        [12 * kPref, 6 * Le * kPref, -12 * kPref, 6 * Le * kPref],
        [6 * Le * kPref, 4 * Le2 * kPref, -6 * Le * kPref, 2 * Le2 * kPref],
        [-12 * kPref, -6 * Le * kPref, 12 * kPref, -6 * Le * kPref],
        [6 * Le * kPref, 2 * Le2 * kPref, -6 * Le * kPref, 4 * Le2 * kPref],
    ];

    // Exact consistent Hermitian cubic element mass (4x4)
    const mPref = (density * A * Le) / 420.0;
    const Me = [
        [156 * mPref, 22 * Le * mPref, 54 * mPref, -13 * Le * mPref],
        [22 * Le * mPref, 4 * Le2 * mPref, 13 * Le * mPref, -3 * Le2 * mPref],
        [54 * mPref, 13 * Le * mPref, 156 * mPref, -22 * Le * mPref],
        [-13 * Le * mPref, -3 * Le2 * mPref, -22 * Le * mPref, 4 * Le2 * mPref],
    ];

    for (let e = 0; e < nElem; e++) {
        const gDofs = [2 * e, 2 * e + 1, 2 * e + 2, 2 * e + 3];
        for (let r = 0; r < 4; r++) {
            const gr = dofMap[gDofs[r]];
            if (gr < 0) continue;
            for (let c = 0; c < 4; c++) {
                const gc = dofMap[gDofs[c]];
                if (gc < 0) continue;
                K[gr][gc] += Ke[r][c];
                M[gr][gc] += Me[r][c];
            }
        }
    }

    const totalVolume = A * length;
    const totalMass = density * totalVolume;

    return {
        K,
        M,
        freeDofs: Int32Array.from(freeDofsList),
        fixedDofs: Int32Array.from(fixedDofsList),
        totalDofs,
        nFree,
        nNodes,
        segments: nElem,
        dofsPerNode: 2,
        area: A,
        inertia: I,
        length,
        boundary,
        totalVolume,
        totalMass,
    };
}

// ============================================================================
// 3. Exact Real Symmetric Generalized Eigensolver (K phi = omega^2 M phi)
// ============================================================================

function toFlatSquareMatrix(mat, name) {
    if (mat instanceof Float64Array) {
        const n = Math.round(Math.sqrt(mat.length));
        if (n * n !== mat.length || n === 0) {
            throw new Error(`Matrix ${name} flat Float64Array must be non-empty square`);
        }
        return { data: Float64Array.from(mat), n };
    }
    if (!Array.isArray(mat) || mat.length === 0) {
        throw new Error(`Matrix ${name} must be a non-empty square matrix`);
    }
    const n = mat.length;
    const data = new Float64Array(n * n);
    for (let i = 0; i < n; i++) {
        const row = mat[i];
        if (!row || row.length !== n) {
            throw new Error(`Matrix ${name} row ${i} length does not match dimension ${n}`);
        }
        for (let j = 0; j < n; j++) {
            const v = Number(row[j]);
            if (!Number.isFinite(v)) {
                throw new Error(`Matrix ${name}[${i}][${j}] is not finite`);
            }
            data[i * n + j] = v;
        }
    }
    return { data, n };
}

function checkAndSymmetrize(data, n, name) {
    let maxEntry = 0.0;
    let maxAsym = 0.0;
    for (let i = 0; i < n; i++) {
        for (let j = i; j < n; j++) {
            const a = data[i * n + j];
            const b = data[j * n + i];
            const m = Math.max(Math.abs(a), Math.abs(b));
            if (m > maxEntry) maxEntry = m;
            const d = Math.abs(a - b);
            if (d > maxAsym) maxAsym = d;
        }
    }
    if (maxAsym > 1e-7 * Math.max(1.0, maxEntry)) {
        throw new Error(`Matrix ${name} is not symmetric (max asymmetry ${maxAsym})`);
    }
    for (let i = 0; i < n; i++) {
        for (let j = i + 1; j < n; j++) {
            const avg = 0.5 * (data[i * n + j] + data[j * n + i]);
            data[i * n + j] = avg;
            data[j * n + i] = avg;
        }
    }
    return maxEntry;
}

/**
 * Cholesky factorization M = L * L^T (lower triangular L, flat row-major Float64Array).
 * Throws if M is not strictly symmetric positive definite.
 */
function choleskyLower(M, n) {
    const L = new Float64Array(n * n);
    let maxDiag = 0.0;
    for (let i = 0; i < n; i++) {
        if (M[i * n + i] > maxDiag) maxDiag = M[i * n + i];
    }
    const minPivot = Math.max(1e-30, maxDiag * 1e-15);

    for (let i = 0; i < n; i++) {
        const iOff = i * n;
        for (let j = 0; j <= i; j++) {
            const jOff = j * n;
            let sum = M[iOff + j];
            for (let k = 0; k < j; k++) {
                sum -= L[iOff + k] * L[jOff + k];
            }
            if (i === j) {
                if (!(sum > minPivot) || !Number.isFinite(sum)) {
                    throw new Error(`Mass matrix M is not symmetric positive definite at pivot ${i} (value=${sum})`);
                }
                L[iOff + i] = Math.sqrt(sum);
            } else {
                L[iOff + j] = sum / L[jOff + j];
            }
        }
    }
    return L;
}

/**
 * Cyclic Jacobi eigensolver for a real symmetric matrix A (flat n x n).
 * Returns `{ eigenvalues: Float64Array, eigenvectors: Float64Array (column-major V[r*n + c]), sweeps, converged }`.
 */
function cyclicJacobiSymmetric(A, n, tol = 1e-12, maxSweeps = 100) {
    const S = Float64Array.from(A);
    const V = new Float64Array(n * n);
    for (let i = 0; i < n; i++) V[i * n + i] = 1.0;

    if (n === 1) {
        return {
            eigenvalues: Float64Array.from([S[0]]),
            eigenvectors: V,
            sweeps: 0,
            converged: true,
        };
    }

    let converged = false;
    let sweeps = 0;

    for (let sweep = 0; sweep < maxSweeps; sweep++) {
        let diagSq = 0.0;
        let offSum = 0.0;
        for (let i = 0; i < n; i++) {
            diagSq += S[i * n + i] * S[i * n + i];
        }
        const globalScale = Math.max(1e-30, Math.sqrt(diagSq));
        const zeroFloor = 1e-15 * globalScale;

        let maxRelOff = 0.0;
        for (let i = 0; i < n; i++) {
            const sii = Math.abs(S[i * n + i]);
            for (let j = i + 1; j < n; j++) {
                const a = Math.abs(S[i * n + j]);
                offSum += a;
                if (a === 0.0) continue;
                const localScale = Math.max(zeroFloor, Math.sqrt(sii * Math.abs(S[j * n + j])));
                const rel = a / localScale;
                if (rel > maxRelOff) maxRelOff = rel;
            }
        }
        if (maxRelOff <= tol) {
            converged = true;
            break;
        }

        sweeps = sweep + 1;
        const thresh = sweep < 3 ? (0.2 * offSum) / (n * n) : 0.0;

        for (let p = 0; p < n - 1; p++) {
            const pOff = p * n;
            for (let q = p + 1; q < n; q++) {
                const spq = S[pOff + q];
                const absSpq = Math.abs(spq);
                if (absSpq === 0.0) continue;
                if (sweep < 3 && absSpq < thresh) continue;

                const spp = S[pOff + p];
                const sqq = S[q * n + q];
                const localScale = Math.max(zeroFloor, Math.sqrt(Math.abs(spp * sqq)));
                if (absSpq <= 1e-15 * localScale) {
                    S[pOff + q] = 0.0;
                    S[q * n + p] = 0.0;
                    continue;
                }

                const tau = (sqq - spp) / (2.0 * spq);
                let t;
                if (tau >= 0.0) {
                    t = 1.0 / (tau + Math.hypot(1.0, tau));
                } else {
                    t = -1.0 / (-tau + Math.hypot(1.0, tau));
                }
                const c = 1.0 / Math.hypot(1.0, t);
                const s = t * c;
                const rho = s / (1.0 + c);
                const h = t * spq;

                S[pOff + p] = spp - h;
                S[q * n + q] = sqq + h;
                S[pOff + q] = 0.0;
                S[q * n + p] = 0.0;

                const qOff = q * n;
                for (let r = 0; r < p; r++) {
                    const rOff = r * n;
                    const g = S[rOff + p];
                    const f = S[rOff + q];
                    const np = g - s * (f + rho * g);
                    const nq = f + s * (g - rho * f);
                    S[rOff + p] = np;
                    S[pOff + r] = np;
                    S[rOff + q] = nq;
                    S[qOff + r] = nq;
                }
                for (let r = p + 1; r < q; r++) {
                    const rOff = r * n;
                    const g = S[pOff + r];
                    const f = S[rOff + q];
                    const np = g - s * (f + rho * g);
                    const nq = f + s * (g - rho * f);
                    S[pOff + r] = np;
                    S[rOff + p] = np;
                    S[rOff + q] = nq;
                    S[qOff + r] = nq;
                }
                for (let r = q + 1; r < n; r++) {
                    const rOff = r * n;
                    const g = S[pOff + r];
                    const f = S[qOff + r];
                    const np = g - s * (f + rho * g);
                    const nq = f + s * (g - rho * f);
                    S[pOff + r] = np;
                    S[rOff + p] = np;
                    S[qOff + r] = nq;
                    S[rOff + q] = nq;
                }

                // Accumulate orthogonal eigenvectors V <- V * J(p, q)
                for (let r = 0; r < n; r++) {
                    const rOff = r * n;
                    const vp = V[rOff + p];
                    const vq = V[rOff + q];
                    V[rOff + p] = vp - s * (vq + rho * vp);
                    V[rOff + q] = vq + s * (vp - rho * vq);
                }
            }
        }
    }

    const eigenvalues = new Float64Array(n);
    for (let i = 0; i < n; i++) eigenvalues[i] = S[i * n + i];
    return { eigenvalues, eigenvectors: V, sweeps, converged };
}

/**
 * Solve the real symmetric generalized eigenproblem `K phi_i = omega_i^2 M phi_i`:
 *   1. Exact Cholesky factorization `M = L L^T` (with SPD verification)
 *   2. Congruence transform to standard symmetric `A = L^-1 K L^-T`
 *   3. Cyclic Jacobi symmetric eigensolver to tolerance `1e-12`
 *   4. Back-substitution `phi_i = L^-T psi_i` yielding exact M-orthonormal mode shapes
 *      (`Phi^T M Phi = I`, `Phi^T K Phi = diag(omega_i^2)`)
 *   5. Rayleigh modal damping `zeta_i = 0.5 * (alpha / omega_i + beta * omega_i)`
 *      (or explicit `modalDampingRatio`)
 *
 * @param {object} params
 * @returns {object}
 */
export function solveGeneralizedEigenmodes({
    K,
    M,
    numModes = 8,
    dampingAlpha = 0.0,
    dampingBeta = 0.0,
    modalDampingRatio = null,
    tol = 1e-12,
    maxSweeps = 100,
    skipRigidBodyModes = false,
}) {
    const { data: Kflat, n: nK } = toFlatSquareMatrix(K, 'K');
    const { data: Mflat, n: nM } = toFlatSquareMatrix(M, 'M');
    if (nK !== nM) {
        throw new Error(`Dimension mismatch: K is ${nK}x${nK}, M is ${nM}x${nM}`);
    }
    const n = nK;
    const maxK = checkAndSymmetrize(Kflat, n, 'K');
    checkAndSymmetrize(Mflat, n, 'M');

    // 1. Cholesky M = L L^T
    const L = choleskyLower(Mflat, n);

    // 2. Transform to standard symmetric eigenproblem A = L^-1 K L^-T
    //    Step 2a: Solve L * Y = K (forward substitution for each column j)
    const Y = new Float64Array(n * n);
    for (let j = 0; j < n; j++) {
        for (let i = 0; i < n; i++) {
            const iOff = i * n;
            let sum = Kflat[iOff + j];
            for (let k = 0; k < i; k++) {
                sum -= L[iOff + k] * Y[k * n + j];
            }
            Y[iOff + j] = sum / L[iOff + i];
        }
    }

    //    Step 2b: Solve L * A^T = Y^T => for each row i of Y, solve L * a_i = y_i
    const A = new Float64Array(n * n);
    for (let i = 0; i < n; i++) {
        const yOff = i * n;
        for (let j = 0; j < n; j++) {
            const jOff = j * n;
            let sum = Y[yOff + j];
            for (let k = 0; k < j; k++) {
                sum -= L[jOff + k] * A[yOff + k];
            }
            A[yOff + j] = sum / L[jOff + j];
        }
    }
    // Enforce exact symmetry on A
    for (let i = 0; i < n; i++) {
        for (let j = i + 1; j < n; j++) {
            const avg = 0.5 * (A[i * n + j] + A[j * n + i]);
            A[i * n + j] = avg;
            A[j * n + i] = avg;
        }
    }

    // 3. Cyclic Jacobi eigensolver on A
    const { eigenvalues: rawVals, eigenvectors: V, sweeps, converged } = cyclicJacobiSymmetric(A, n, tol, maxSweeps);

    // Sort eigenpairs ascending by eigenvalue
    const order = Array.from({ length: n }, (_, idx) => idx);
    order.sort((a, b) => rawVals[a] - rawVals[b]);

    const maxLam = Math.max(1e-30, Math.abs(rawVals[order[n - 1]]));
    const rigidCutoff = 1e-8 * maxLam;

    const selected = [];
    for (let i = 0; i < n; i++) {
        const idx = order[i];
        const lam = rawVals[idx];
        if (skipRigidBodyModes && lam <= rigidCutoff) continue;
        selected.push(idx);
        if (selected.length >= Math.min(numModes, n)) break;
    }

    const m = selected.length;
    const eigenvalues = new Float64Array(m);
    const omegas = new Float64Array(m);
    const frequenciesHz = new Float64Array(m);
    const dampingRatios = new Float64Array(m);
    const modeShapes = new Array(m);

    // 4. Back-substitution L^T * phi_k = psi_k
    for (let k = 0; k < m; k++) {
        const col = selected[k];
        let lam = rawVals[col];
        if (lam < 0.0 && Math.abs(lam) <= 1e-7 * maxLam) lam = 0.0;
        if (lam < 0.0) {
            throw new Error(`Negative eigenvalue encountered (${lam}); stiffness matrix K is not positive semi-definite`);
        }

        const phi = new Float64Array(n);
        for (let i = n - 1; i >= 0; i--) {
            let sum = V[i * n + col];
            for (let j = i + 1; j < n; j++) {
                sum -= L[j * n + i] * phi[j];
            }
            phi[i] = sum / L[i * n + i];
        }

        // Canonical sign convention (largest-magnitude entry positive)
        let maxAbs = 0.0;
        let maxIdx = 0;
        for (let i = 0; i < n; i++) {
            const a = Math.abs(phi[i]);
            if (a > maxAbs) {
                maxAbs = a;
                maxIdx = i;
            }
        }
        if (phi[maxIdx] < 0.0) {
            for (let i = 0; i < n; i++) phi[i] = -phi[i];
        }

        const omega = Math.sqrt(lam);
        eigenvalues[k] = lam;
        omegas[k] = omega;
        frequenciesHz[k] = omega / TAU;
        modeShapes[k] = phi;

        // 5. Rayleigh or explicit modal damping
        let zeta;
        if (Array.isArray(modalDampingRatio) || ArrayBuffer.isView(modalDampingRatio)) {
            zeta = Number(modalDampingRatio[k] ?? modalDampingRatio[modalDampingRatio.length - 1] ?? 0.0);
        } else if (typeof modalDampingRatio === 'number' && Number.isFinite(modalDampingRatio)) {
            zeta = modalDampingRatio;
        } else {
            zeta = omega > 0.0 ? 0.5 * (dampingAlpha / omega + dampingBeta * omega) : 0.0;
        }
        dampingRatios[k] = Math.max(0.0, zeta);
    }

    // 6. Compute exact M-orthogonality error & generalized eigen-residual
    const Mphi = new Array(m);
    const Kphi = new Array(m);
    let eigenResidualMax = 0.0;

    for (let k = 0; k < m; k++) {
        const phi = modeShapes[k];
        const mp = new Float64Array(n);
        const kp = new Float64Array(n);
        for (let i = 0; i < n; i++) {
            const iOff = i * n;
            let sm = 0.0;
            let sk = 0.0;
            for (let j = 0; j < n; j++) {
                const pj = phi[j];
                sm += Mflat[iOff + j] * pj;
                sk += Kflat[iOff + j] * pj;
            }
            mp[i] = sm;
            kp[i] = sk;
        }
        Mphi[k] = mp;
        Kphi[k] = kp;

        const lam = eigenvalues[k];
        let resSq = 0.0;
        let mpSq = 0.0;
        let phiSq = 0.0;
        for (let i = 0; i < n; i++) {
            const r = kp[i] - lam * mp[i];
            resSq += r * r;
            mpSq += mp[i] * mp[i];
            phiSq += phi[i] * phi[i];
        }
        const denom = lam > 0.0
            ? Math.max(1e-30, lam * Math.sqrt(mpSq))
            : Math.max(1e-30, maxK * Math.sqrt(phiSq));
        const relRes = Math.sqrt(resSq) / denom;
        if (relRes > eigenResidualMax) eigenResidualMax = relRes;
    }

    let orthogonalityErrorM = 0.0;
    let orthogonalityErrorK = 0.0;
    const kScale = Math.max(1.0, m > 0 ? eigenvalues[m - 1] : 1.0);

    for (let i = 0; i < m; i++) {
        const phiI = modeShapes[i];
        for (let j = i; j < m; j++) {
            const mpJ = Mphi[j];
            const kpJ = Kphi[j];
            let dotM = 0.0;
            let dotK = 0.0;
            for (let r = 0; r < n; r++) {
                dotM += phiI[r] * mpJ[r];
                dotK += phiI[r] * kpJ[r];
            }
            const errM = Math.abs(dotM - (i === j ? 1.0 : 0.0));
            const errK = Math.abs(dotK - (i === j ? eigenvalues[i] : 0.0)) / kScale;
            if (errM > orthogonalityErrorM) orthogonalityErrorM = errM;
            if (errK > orthogonalityErrorK) orthogonalityErrorK = errK;
        }
    }

    return {
        frequenciesHz,
        omegas,
        eigenvalues,
        modeShapes,
        dampingRatios,
        orthogonalityErrorM,
        orthogonalityErrorK,
        eigenResidualMax,
        sweeps,
        converged,
        nDofs: n,
        nModes: m,
    };
}

// ============================================================================
// 4. Reduced-Order Modal Elastodynamics & Passivity Verifier
// ============================================================================

/**
 * Unconditionally stable, energy-passive reduced-order modal elastodynamics integrator:
 *   q̈_i + 2 zeta_i omega_i q̇_i + omega_i^2 q_i = phi_i^T F(t)
 *
 * Supports both exact closed-form exponential integration (default) and
 * energy-conserving Newmark-beta trapezoidal rule (beta = 1/4, gamma = 1/2).
 */
export class GeneralizedModalElastodynamics {
    constructor(config = {}) {
        const {
            omegas,
            modeShapes,
            dampingRatios = null,
            freeDofs = null,
            totalDofs = null,
            dofsPerNode = 3,
            integrator = 'exact_exponential',
            radiationEfficiency = null,
            surfaceAreaM2 = 0.05,
        } = config;

        if (!omegas || !modeShapes || omegas.length === 0 || modeShapes.length !== omegas.length) {
            throw new Error('GeneralizedModalElastodynamics requires matching non-empty omegas and modeShapes');
        }
        if (integrator !== 'exact_exponential' && integrator !== 'newmark_trapezoidal') {
            throw new Error(`Unsupported modal integrator "${integrator}"`);
        }

        this.nModes = omegas.length;
        this.nFree = modeShapes[0].length;
        this.omegas = Float64Array.from(omegas);
        this.frequenciesHz = Float64Array.from(omegas, w => w / TAU);
        this.modeShapes = modeShapes.map(phi => Float64Array.from(phi));
        this.dampingRatios = new Float64Array(this.nModes);
        for (let i = 0; i < this.nModes; i++) {
            const z = dampingRatios ? Number(dampingRatios[i] ?? 0.0) : 0.0;
            this.dampingRatios[i] = Math.max(0.0, Number.isFinite(z) ? z : 0.0);
        }

        this.freeDofs = freeDofs ? Int32Array.from(freeDofs) : Int32Array.from({ length: this.nFree }, (_, i) => i);
        this.totalDofs = totalDofs ?? Math.max(this.nFree, this.freeDofs.length > 0 ? this.freeDofs[this.freeDofs.length - 1] + 1 : 0);
        this.dofsPerNode = Math.max(1, dofsPerNode | 0);
        this.integrator = integrator;
        this.surfaceAreaM2 = Math.max(1e-6, Number(surfaceAreaM2) || 0.05);

        this.radiationEfficiency = new Float64Array(this.nModes);
        for (let i = 0; i < this.nModes; i++) {
            if (radiationEfficiency && radiationEfficiency[i] !== undefined) {
                this.radiationEfficiency[i] = Math.max(0.0, Math.min(1.0, Number(radiationEfficiency[i])));
            } else {
                const f = Math.max(1.0, this.frequenciesHz[i]);
                const wavelength = SPEED_OF_SOUND / f;
                const ka2 = (2.0 * this.surfaceAreaM2) / (wavelength * wavelength);
                this.radiationEfficiency[i] = Math.max(0.015, Math.min(1.0, ka2 / (1.0 + ka2)));
            }
        }

        // Modal coordinates q, velocity qDot, acceleration qDDot
        this.q = new Float64Array(this.nModes);
        this.qDot = new Float64Array(this.nModes);
        this.qDDot = new Float64Array(this.nModes);
        this.time = 0.0;
    }

    reset() {
        this.q.fill(0.0);
        this.qDot.fill(0.0);
        this.qDDot.fill(0.0);
        this.time = 0.0;
    }

    setModalState(modeIndex, q = 0.0, qDot = 0.0) {
        if (modeIndex < 0 || modeIndex >= this.nModes) {
            throw new RangeError(`modeIndex ${modeIndex} out of bounds [0, ${this.nModes - 1}]`);
        }
        const w = this.omegas[modeIndex];
        const z = this.dampingRatios[modeIndex];
        this.q[modeIndex] = Number(q) || 0.0;
        this.qDot[modeIndex] = Number(qDot) || 0.0;
        this.qDDot[modeIndex] = -2.0 * z * w * this.qDot[modeIndex] - w * w * this.q[modeIndex];
    }

    /**
     * Project a physical nodal vector (of length `nFree` or `totalDofs`) onto modal space `Phi^T v`.
     */
    projectToModal(physicalVec) {
        const out = new Float64Array(this.nModes);
        if (!physicalVec) return out;

        const isFull = physicalVec.length === this.totalDofs && this.totalDofs !== this.nFree;
        if (!isFull && physicalVec.length !== this.nFree) {
            throw new Error(
                `Physical vector length ${physicalVec.length} must equal nFree (${this.nFree}) or totalDofs (${this.totalDofs})`
            );
        }

        for (let k = 0; k < this.nModes; k++) {
            const phi = this.modeShapes[k];
            let sum = 0.0;
            if (isFull) {
                for (let j = 0; j < this.nFree; j++) {
                    sum += phi[j] * physicalVec[this.freeDofs[j]];
                }
            } else {
                for (let j = 0; j < this.nFree; j++) {
                    sum += phi[j] * physicalVec[j];
                }
            }
            out[k] = sum;
        }
        return out;
    }

    /**
     * Apply an instantaneous physical impulse vector `J` (N·s) -> `delta qDot = Phi^T J`.
     */
    applyImpulse(physicalImpulse) {
        const modalImpulse = this.projectToModal(physicalImpulse);
        this.applyModalImpulse(modalImpulse);
        return modalImpulse;
    }

    applyModalImpulse(modalImpulse) {
        for (let k = 0; k < this.nModes; k++) {
            const imp = Number(modalImpulse[k]) || 0.0;
            this.qDot[k] += imp;
            const w = this.omegas[k];
            const z = this.dampingRatios[k];
            this.qDDot[k] = -2.0 * z * w * this.qDot[k] - w * w * this.q[k];
        }
    }

    /**
     * Advance modal ODE by `dt` seconds under constant force over the step.
     * Accepts physical nodal force vector (length `nFree` or `totalDofs`), `null`,
     * or `{ modalForce: ArrayLike<number> }`.
     */
    step(forceInput, dt) {
        if (!(dt > 0.0) || !Number.isFinite(dt)) {
            throw new Error(`step requires positive finite dt (got ${dt})`);
        }

        let modalForce;
        if (!forceInput) {
            modalForce = new Float64Array(this.nModes);
        } else if (forceInput.modalForce) {
            modalForce = forceInput.modalForce;
        } else {
            modalForce = this.projectToModal(forceInput);
        }

        const energyBeforeJ = this.getEnergy().totalJ;
        let externalWorkJ = 0.0;

        for (let k = 0; k < this.nModes; k++) {
            const w = this.omegas[k];
            const z = this.dampingRatios[k];
            const f = Number(modalForce[k]) || 0.0;
            const q0 = this.q[k];
            const v0 = this.qDot[k];

            let q1;
            let v1;
            let a1;

            if (w === 0.0) {
                // Rigid-body mode
                q1 = q0 + v0 * dt + 0.5 * f * dt * dt;
                v1 = v0 + f * dt;
                a1 = f;
            } else if (this.integrator === 'newmark_trapezoidal') {
                // Exact energy-conserving / strictly passive trapezoidal Newmark (beta=1/4, gamma=1/2)
                const c = 2.0 * z * w;
                const kStiff = w * w;
                const denom = 1.0 + 0.5 * dt * c + 0.25 * dt * dt * kStiff;
                const numer = (1.0 - 0.5 * dt * c - 0.25 * dt * dt * kStiff) * v0 - dt * kStiff * q0 + dt * f;
                v1 = numer / denom;
                q1 = q0 + 0.5 * dt * (v0 + v1);
                a1 = f - c * v1 - kStiff * q1;
            } else {
                // Exact closed-form exponential (Duhamel) integration for constant modal force f
                const kStiff = w * w;
                const qEq = f / kStiff;
                const u0 = q0 - qEq;

                if (u0 === 0.0 && v0 === 0.0 && f === 0.0) {
                    q1 = 0.0;
                    v1 = 0.0;
                    a1 = 0.0;
                } else if (z === 0.0) {
                    const theta = w * dt;
                    const cs = Math.cos(theta);
                    const sn = Math.sin(theta);
                    const u1 = u0 * cs + (v0 / w) * sn;
                    v1 = -w * u0 * sn + v0 * cs;
                    q1 = qEq + u1;
                    a1 = f - kStiff * q1;
                } else if (z < 0.999999) {
                    const alpha = z * w;
                    const wd = w * Math.sqrt(1.0 - z * z);
                    const decay = Math.exp(-alpha * dt);
                    const theta = wd * dt;
                    const cs = Math.cos(theta);
                    const sn = Math.sin(theta);
                    const aOverWd = alpha / wd;
                    const u1 = decay * (u0 * (cs + aOverWd * sn) + v0 * (sn / wd));
                    v1 = decay * (-u0 * (kStiff / wd) * sn + v0 * (cs - aOverWd * sn));
                    q1 = qEq + u1;
                    a1 = f - 2.0 * alpha * v1 - kStiff * q1;
                } else if (z <= 1.000001) {
                    const decay = Math.exp(-w * dt);
                    const c1 = u0;
                    const c2 = v0 + w * u0;
                    const u1 = decay * (c1 + c2 * dt);
                    v1 = decay * (c2 - w * (c1 + c2 * dt));
                    q1 = qEq + u1;
                    a1 = f - 2.0 * z * w * v1 - kStiff * q1;
                } else {
                    const disc = w * Math.sqrt(z * z - 1.0);
                    const r1 = -z * w + disc;
                    const r2 = -z * w - disc;
                    const c1 = (v0 - r2 * u0) / (r1 - r2);
                    const c2 = u0 - c1;
                    const e1 = Math.exp(r1 * dt);
                    const e2 = Math.exp(r2 * dt);
                    const u1 = c1 * e1 + c2 * e2;
                    v1 = c1 * r1 * e1 + c2 * r2 * e2;
                    q1 = qEq + u1;
                    a1 = f - 2.0 * z * w * v1 - kStiff * q1;
                }
            }

            externalWorkJ += f * (q1 - q0);
            this.q[k] = q1;
            this.qDot[k] = v1;
            this.qDDot[k] = a1;
        }

        this.time += dt;
        const energyAfterJ = this.getEnergy().totalJ;
        const dissipatedEnergyJ = externalWorkJ - (energyAfterJ - energyBeforeJ);

        return {
            dt,
            time: this.time,
            energyBeforeJ,
            energyAfterJ,
            externalWorkJ,
            dissipatedEnergyJ,
        };
    }

    _reconstructField(modalCoords, full = false) {
        const out = new Float64Array(full ? this.totalDofs : this.nFree);
        for (let k = 0; k < this.nModes; k++) {
            const amp = modalCoords[k];
            if (amp === 0.0) continue;
            const phi = this.modeShapes[k];
            if (full) {
                for (let j = 0; j < this.nFree; j++) {
                    out[this.freeDofs[j]] += phi[j] * amp;
                }
            } else {
                for (let j = 0; j < this.nFree; j++) {
                    out[j] += phi[j] * amp;
                }
            }
        }
        return out;
    }

    getDisplacement(full = false) {
        return this._reconstructField(this.q, full);
    }

    getVelocity(full = false) {
        return this._reconstructField(this.qDot, full);
    }

    getAcceleration(full = false) {
        return this._reconstructField(this.qDDot, full);
    }

    getNodeState(nodeIndex) {
        const d = this.dofsPerNode;
        const base = nodeIndex * d;
        const uFull = this.getDisplacement(true);
        const vFull = this.getVelocity(true);
        const aFull = this.getAcceleration(true);
        const displacement = new Array(d);
        const velocity = new Array(d);
        const acceleration = new Array(d);
        for (let c = 0; c < d; c++) {
            displacement[c] = uFull[base + c] ?? 0.0;
            velocity[c] = vFull[base + c] ?? 0.0;
            acceleration[c] = aFull[base + c] ?? 0.0;
        }
        return { displacement, velocity, acceleration };
    }

    /**
     * Exact modal mechanical energy:
     *   E(t) = 0.5 * qDot^T qDot + 0.5 * q^T Omega^2 q
     */
    getEnergy() {
        let kineticJ = 0.0;
        let potentialJ = 0.0;
        const perMode = new Float64Array(this.nModes);
        for (let k = 0; k < this.nModes; k++) {
            const w = this.omegas[k];
            const ke = 0.5 * this.qDot[k] * this.qDot[k];
            const pe = 0.5 * (w * w) * this.q[k] * this.q[k];
            kineticJ += ke;
            potentialJ += pe;
            perMode[k] = ke + pe;
        }
        return {
            kineticJ,
            potentialJ,
            totalJ: kineticJ + potentialJ,
            perMode,
        };
    }

    /**
     * Compute contact compliance feedback force exerted by the elastic mesh on an
     * external rigid body contacting `nodeIndex` with penetration/target displacement.
     *
     * Passive Kelvin-Voigt contact interface:
     *   F_on_body = k_c * (u_node - u_target) + c_c * (v_node - v_target)
     */
    computeContactComplianceFeedback({
        nodeIndex,
        targetDisplacement = null,
        targetVelocity = null,
        contactStiffness = 1e4,
        contactDamping = 0.0,
    }) {
        const state = this.getNodeState(nodeIndex);
        const d = state.displacement.length;
        const forceOnBody = new Array(d);
        const forceOnMesh = new Array(d);
        let dispNorm = 0.0;

        for (let c = 0; c < d; c++) {
            const uT = targetDisplacement ? (Number(targetDisplacement[c]) || 0.0) : 0.0;
            const vT = targetVelocity ? (Number(targetVelocity[c]) || 0.0) : 0.0;
            const du = state.displacement[c] - uT;
            const dv = state.velocity[c] - vT;
            const fBody = contactStiffness * du + contactDamping * dv;
            forceOnBody[c] = fBody;
            forceOnMesh[c] = -fBody;
            dispNorm += state.displacement[c] * state.displacement[c];
        }

        return {
            nodeIndex,
            displacement: state.displacement,
            velocity: state.velocity,
            forceOnBody,
            forceOnMesh,
            displacementNormM: Math.sqrt(dispNorm),
        };
    }

    /**
     * Acoustic surface-velocity radiation summary for coupling into `ModalAcousticEngine`.
     */
    getAcousticRadiation() {
        const modalVelocities = new Float64Array(this.nModes);
        const modalPowerW = new Float64Array(this.nModes);
        const vFree = this.getVelocity(false);

        let vSqSum = 0.0;
        for (let j = 0; j < this.nFree; j++) vSqSum += vFree[j] * vFree[j];
        const rmsSurfaceVelocityMps = this.nFree > 0 ? Math.sqrt(vSqSum / this.nFree) : 0.0;

        const rhoC = AIR_DENSITY * SPEED_OF_SOUND;
        let radiatedPowerW = 0.0;
        let peakPower = 0.0;
        let peakFreqHz = 0.0;

        for (let k = 0; k < this.nModes; k++) {
            const phi = this.modeShapes[k];
            let phiRmsSq = 0.0;
            for (let j = 0; j < this.nFree; j++) phiRmsSq += phi[j] * phi[j];
            const phiRms = this.nFree > 0 ? Math.sqrt(phiRmsSq / this.nFree) : 0.0;
            const vSurf = phiRms * Math.hypot(this.qDot[k], this.omegas[k] * this.q[k]);
            modalVelocities[k] = vSurf;

            const pRad = 0.5 * rhoC * this.surfaceAreaM2 * this.radiationEfficiency[k] * vSurf * vSurf;
            modalPowerW[k] = pRad;
            radiatedPowerW += pRad;
            if (pRad > peakPower) {
                peakPower = pRad;
                peakFreqHz = this.frequenciesHz[k];
            }
        }

        return {
            modalVelocities,
            modalFrequenciesHz: Float64Array.from(this.frequenciesHz),
            modalPowerW,
            rmsSurfaceVelocityMps,
            radiatedPowerW,
            peakFreqHz: peakPower > 0.0 ? peakFreqHz : 0.0,
        };
    }

    save() {
        return {
            version: 1,
            time: this.time,
            integrator: this.integrator,
            q: Array.from(this.q),
            qDot: Array.from(this.qDot),
            qDDot: Array.from(this.qDDot),
        };
    }

    load(snapshot) {
        if (!snapshot || typeof snapshot !== 'object') {
            throw new Error('GeneralizedModalElastodynamics.load requires a valid snapshot');
        }
        this.time = Number(snapshot.time) || 0.0;
        for (let k = 0; k < this.nModes; k++) {
            this.q[k] = Number(snapshot.q?.[k]) || 0.0;
            this.qDot[k] = Number(snapshot.qDot?.[k]) || 0.0;
            this.qDDot[k] = Number(snapshot.qDDot?.[k]) || 0.0;
        }
    }
}

/**
 * Verify strict discrete mechanical passivity of a `GeneralizedModalElastodynamics`
 * model over a force schedule:
 *   E(t_{k+1}) - E(t_k) <= W_ext,k + eps  for EVERY step k = 0 .. steps-1.
 *
 * Also measures exact relative energy conservation error when unforced & undamped.
 *
 * @param {GeneralizedModalElastodynamics} model
 * @param {object} options
 * @returns {object} Detailed passivity audit report
 */
export function verifyModalPassivity(model, {
    forceSchedule = null,
    dt = 1 / 240,
    steps = 200,
    tolerance = 1e-10,
} = {}) {
    if (!model || typeof model.step !== 'function' || typeof model.getEnergy !== 'function') {
        throw new Error('verifyModalPassivity requires a GeneralizedModalElastodynamics instance');
    }
    if (!(dt > 0 && Number.isFinite(dt)) || !(steps >= 1)) {
        throw new Error('verifyModalPassivity requires positive dt and steps >= 1');
    }

    const initialEnergyJ = model.getEnergy().totalJ;
    let maxViolationJ = 0.0;
    let maxSignedDeltaJ = -Infinity;
    let maxRelativeEnergyDrift = 0.0;
    let totalExternalWorkJ = 0.0;
    let totalDissipatedJ = 0.0;
    const violations = [];

    for (let k = 0; k < steps; k++) {
        let force = null;
        if (typeof forceSchedule === 'function') {
            force = forceSchedule(k, model.time);
        } else if (Array.isArray(forceSchedule) && (Array.isArray(forceSchedule[0]) || ArrayBuffer.isView(forceSchedule[0]) || forceSchedule[0] === null)) {
            force = forceSchedule[k] ?? null;
        } else if (forceSchedule) {
            force = forceSchedule;
        }

        const res = model.step(force, dt);
        const deltaE = res.energyAfterJ - res.energyBeforeJ;
        const excess = deltaE - res.externalWorkJ;
        const scale = Math.max(res.energyBeforeJ, res.energyAfterJ, Math.abs(res.externalWorkJ), 1e-12);
        const eps = Math.max(1e-15, tolerance * scale);

        if (excess > maxSignedDeltaJ) maxSignedDeltaJ = excess;
        if (excess > maxViolationJ) maxViolationJ = excess;

        totalExternalWorkJ += res.externalWorkJ;
        totalDissipatedJ += res.dissipatedEnergyJ;

        if (initialEnergyJ > 0.0 && Math.abs(totalExternalWorkJ) === 0.0) {
            const relDrift = Math.abs(res.energyAfterJ - initialEnergyJ) / initialEnergyJ;
            if (relDrift > maxRelativeEnergyDrift) maxRelativeEnergyDrift = relDrift;
        }

        if (!Number.isFinite(excess) || excess > eps) {
            violations.push({
                step: k,
                time: res.time,
                energyBeforeJ: res.energyBeforeJ,
                energyAfterJ: res.energyAfterJ,
                externalWorkJ: res.externalWorkJ,
                excessJ: excess,
                allowedEpsJ: eps,
            });
        }
    }

    const finalEnergyJ = model.getEnergy().totalJ;
    const netEnergyBalanceErrorJ = Math.abs((finalEnergyJ - initialEnergyJ) - (totalExternalWorkJ - totalDissipatedJ));

    return {
        passed: violations.length === 0,
        steps,
        dt,
        initialEnergyJ,
        finalEnergyJ,
        totalExternalWorkJ,
        totalDissipatedJ,
        maxViolationJ,
        maxSignedDeltaJ,
        maxRelativeEnergyDrift,
        netEnergyBalanceErrorJ,
        violations,
    };
}

// ============================================================================
// 5. Sparse CSR Matrix, Linear Solvers, Sparse Tet FEM & Shift-Invert Lanczos
// ============================================================================

function makeLanczosRng(seed = 42) {
    let s = (seed | 0) || 1;
    return () => {
        s = (s + 0x6d2b79f5) | 0;
        let t = Math.imul(s ^ (s >>> 15), 1 | s);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function vecDot(a, b) {
    let s = 0.0;
    const n = a.length;
    for (let i = 0; i < n; i++) s += a[i] * b[i];
    return s;
}

function vecNorm2(a) {
    return Math.sqrt(vecDot(a, a));
}

function binarySearchCol(colIdx, start, end, target) {
    let lo = start;
    let hi = end - 1;
    while (lo <= hi) {
        const mid = (lo + hi) >>> 1;
        const c = colIdx[mid];
        if (c === target) return mid;
        if (c < target) lo = mid + 1;
        else hi = mid - 1;
    }
    return -1;
}

/**
 * Genuine Compressed Sparse Row (CSR) matrix backed by typed arrays:
 *   - `rowPtr: Int32Array` (length `nrows + 1`)
 *   - `colIdx: Int32Array` (length `nnz`, strictly ascending per row)
 *   - `values: Float64Array` (length `nnz`)
 */
export class CsrMatrix {
    constructor({ n = null, nrows = null, ncols = null, rowPtr, colIdx, values }) {
        const rows = nrows ?? n ?? (rowPtr ? rowPtr.length - 1 : 0);
        const cols = ncols ?? n ?? rows;
        if (!(rows > 0 && cols > 0)) {
            throw new Error(`CsrMatrix requires positive dimensions (got ${rows}x${cols})`);
        }
        const rp = rowPtr instanceof Int32Array ? rowPtr : Int32Array.from(rowPtr);
        const ci = colIdx instanceof Int32Array ? colIdx : Int32Array.from(colIdx);
        const vv = values instanceof Float64Array ? values : Float64Array.from(values);
        if (rp.length !== rows + 1) {
            throw new Error(`CsrMatrix rowPtr length (${rp.length}) !== nrows + 1 (${rows + 1})`);
        }
        const nnz = rp[rows];
        if (ci.length !== nnz || vv.length !== nnz) {
            throw new Error(`CsrMatrix nnz mismatch: rowPtr[nrows]=${nnz}, colIdx=${ci.length}, values=${vv.length}`);
        }
        this.n = rows;
        this.nrows = rows;
        this.ncols = cols;
        this.nnz = nnz;
        this.rowPtr = rp;
        this.colIdx = ci;
        this.values = vv;
    }

    /**
     * Build a CSR matrix from COO triplets `(rows[k], cols[k], vals[k])`, summing duplicates
     * and sorting column indices strictly ascending per row.
     */
    static fromTriplets(n, rows, cols, vals, { ncols = n, symmetrize = false, dropTol = 0.0 } = {}) {
        const nrows = n | 0;
        const nCols = ncols | 0;
        const rowMaps = Array.from({ length: nrows }, () => new Map());
        const count = vals.length;

        for (let k = 0; k < count; k++) {
            const r = rows[k] | 0;
            const c = cols[k] | 0;
            const v = Number(vals[k]);
            if (v === 0.0 || !Number.isFinite(v)) continue;
            if (r < 0 || r >= nrows || c < 0 || c >= nCols) {
                throw new RangeError(`Triplet (${r}, ${c}) out of bounds for ${nrows}x${nCols}`);
            }
            if (symmetrize) {
                const half = 0.5 * v;
                rowMaps[r].set(c, (rowMaps[r].get(c) ?? 0.0) + half);
                rowMaps[c].set(r, (rowMaps[c].get(r) ?? 0.0) + half);
            } else {
                rowMaps[r].set(c, (rowMaps[r].get(c) ?? 0.0) + v);
            }
        }

        const rowPtr = new Int32Array(nrows + 1);
        let totalNnz = 0;
        const sortedRows = new Array(nrows);
        for (let r = 0; r < nrows; r++) {
            const entries = [];
            for (const [c, v] of rowMaps[r].entries()) {
                if (dropTol > 0.0 && Math.abs(v) <= dropTol) continue;
                if (v !== 0.0) entries.push([c, v]);
            }
            entries.sort((a, b) => a[0] - b[0]);
            sortedRows[r] = entries;
            totalNnz += entries.length;
            rowPtr[r + 1] = totalNnz;
        }

        const colIdx = new Int32Array(totalNnz);
        const values = new Float64Array(totalNnz);
        let p = 0;
        for (let r = 0; r < nrows; r++) {
            const entries = sortedRows[r];
            for (let k = 0; k < entries.length; k++) {
                colIdx[p] = entries[k][0];
                values[p] = entries[k][1];
                p++;
            }
        }

        return new CsrMatrix({ n: nrows, nrows, ncols: nCols, rowPtr, colIdx, values });
    }

    /**
     * Convert a dense square matrix (2D array or flat Float64Array) into a `CsrMatrix`.
     */
    static fromDense(mat, dropTol = 0.0) {
        const { data, n } = toFlatSquareMatrix(mat, 'CsrMatrix.fromDense');
        const rowPtr = new Int32Array(n + 1);
        let nnz = 0;
        for (let i = 0; i < n; i++) {
            const off = i * n;
            for (let j = 0; j < n; j++) {
                if (Math.abs(data[off + j]) > dropTol) nnz++;
            }
            rowPtr[i + 1] = nnz;
        }
        const colIdx = new Int32Array(nnz);
        const values = new Float64Array(nnz);
        let p = 0;
        for (let i = 0; i < n; i++) {
            const off = i * n;
            for (let j = 0; j < n; j++) {
                const v = data[off + j];
                if (Math.abs(v) > dropTol) {
                    colIdx[p] = j;
                    values[p] = v;
                    p++;
                }
            }
        }
        return new CsrMatrix({ n, nrows: n, ncols: n, rowPtr, colIdx, values });
    }

    /**
     * Sparse matrix-vector product: `out = A * x`.
     */
    matvec(x, out = null) {
        const n = this.nrows;
        const y = out ?? new Float64Array(n);
        const rp = this.rowPtr;
        const ci = this.colIdx;
        const vv = this.values;
        for (let r = 0; r < n; r++) {
            let sum = 0.0;
            const end = rp[r + 1];
            for (let p = rp[r]; p < end; p++) {
                sum += vv[p] * x[ci[p]];
            }
            y[r] = sum;
        }
        return y;
    }

    /**
     * If `y` is supplied, computes the bilinear form `x^T * A * y` with zero allocation.
     * If `y` is omitted, returns `this.matvec(x)`.
     */
    dot(x, y = null) {
        if (y === null || y === undefined) {
            return this.matvec(x);
        }
        const n = this.nrows;
        const rp = this.rowPtr;
        const ci = this.colIdx;
        const vv = this.values;
        let total = 0.0;
        for (let r = 0; r < n; r++) {
            const xr = x[r];
            if (xr === 0.0) continue;
            let rowSum = 0.0;
            const end = rp[r + 1];
            for (let p = rp[r]; p < end; p++) {
                rowSum += vv[p] * y[ci[p]];
            }
            total += xr * rowSum;
        }
        return total;
    }

    /**
     * Return a new `CsrMatrix` equal to `0.5 * (A + A^T)` without dense allocation.
     */
    symmetrize() {
        if (this.nrows !== this.ncols) {
            throw new Error('CsrMatrix.symmetrize requires a square matrix');
        }
        const n = this.nrows;
        const rp = this.rowPtr;
        const ci = this.colIdx;
        const vv = this.values;
        const rowMaps = Array.from({ length: n }, () => new Map());

        for (let r = 0; r < n; r++) {
            const end = rp[r + 1];
            for (let p = rp[r]; p < end; p++) {
                const c = ci[p];
                const half = 0.5 * vv[p];
                rowMaps[r].set(c, (rowMaps[r].get(c) ?? 0.0) + half);
                rowMaps[c].set(r, (rowMaps[c].get(r) ?? 0.0) + half);
            }
        }

        const outRp = new Int32Array(n + 1);
        const sortedRows = new Array(n);
        let totalNnz = 0;
        for (let r = 0; r < n; r++) {
            const entries = [];
            for (const [c, v] of rowMaps[r].entries()) {
                if (v !== 0.0) entries.push([c, v]);
            }
            entries.sort((a, b) => a[0] - b[0]);
            sortedRows[r] = entries;
            totalNnz += entries.length;
            outRp[r + 1] = totalNnz;
        }
        const outCi = new Int32Array(totalNnz);
        const outVv = new Float64Array(totalNnz);
        let ptr = 0;
        for (let r = 0; r < n; r++) {
            const entries = sortedRows[r];
            for (let k = 0; k < entries.length; k++) {
                outCi[ptr] = entries[k][0];
                outVv[ptr] = entries[k][1];
                ptr++;
            }
        }
        return new CsrMatrix({ n, nrows: n, ncols: n, rowPtr: outRp, colIdx: outCi, values: outVv });
    }

    /**
     * Sparse linear combination `alpha * this + beta * other` directly in CSR (O(nnz)).
     */
    addScaled(other, alpha = 1.0, beta = 1.0) {
        if (!(other instanceof CsrMatrix) || other.nrows !== this.nrows || other.ncols !== this.ncols) {
            throw new Error('CsrMatrix.addScaled requires a CsrMatrix of matching dimensions');
        }
        const n = this.nrows;
        const rpA = this.rowPtr, ciA = this.colIdx, vvA = this.values;
        const rpB = other.rowPtr, ciB = other.colIdx, vvB = other.values;

        // Pass 1: count merged nonzeros per row
        const outRp = new Int32Array(n + 1);
        let totalNnz = 0;
        for (let r = 0; r < n; r++) {
            let pA = rpA[r], endA = rpA[r + 1];
            let pB = rpB[r], endB = rpB[r + 1];
            let rowCount = 0;
            while (pA < endA && pB < endB) {
                const cA = ciA[pA], cB = ciB[pB];
                if (cA < cB) { pA++; rowCount++; }
                else if (cB < cA) { pB++; rowCount++; }
                else { pA++; pB++; rowCount++; }
            }
            rowCount += (endA - pA) + (endB - pB);
            totalNnz += rowCount;
            outRp[r + 1] = totalNnz;
        }

        // Pass 2: fill merged sorted CSR
        const outCi = new Int32Array(totalNnz);
        const outVv = new Float64Array(totalNnz);
        let ptr = 0;
        for (let r = 0; r < n; r++) {
            let pA = rpA[r], endA = rpA[r + 1];
            let pB = rpB[r], endB = rpB[r + 1];
            while (pA < endA && pB < endB) {
                const cA = ciA[pA], cB = ciB[pB];
                if (cA < cB) {
                    outCi[ptr] = cA;
                    outVv[ptr] = alpha * vvA[pA];
                    pA++; ptr++;
                } else if (cB < cA) {
                    outCi[ptr] = cB;
                    outVv[ptr] = beta * vvB[pB];
                    pB++; ptr++;
                } else {
                    outCi[ptr] = cA;
                    outVv[ptr] = alpha * vvA[pA] + beta * vvB[pB];
                    pA++; pB++; ptr++;
                }
            }
            while (pA < endA) {
                outCi[ptr] = ciA[pA];
                outVv[ptr] = alpha * vvA[pA];
                pA++; ptr++;
            }
            while (pB < endB) {
                outCi[ptr] = ciB[pB];
                outVv[ptr] = beta * vvB[pB];
                pB++; ptr++;
            }
        }
        return new CsrMatrix({ n, nrows: n, ncols: this.ncols, rowPtr: outRp, colIdx: outCi, values: outVv });
    }

    diagonal(out = new Float64Array(this.nrows)) {
        const n = this.nrows;
        const rp = this.rowPtr, ci = this.colIdx, vv = this.values;
        for (let r = 0; r < n; r++) {
            const p = binarySearchCol(ci, rp[r], rp[r + 1], r);
            out[r] = p >= 0 ? vv[p] : 0.0;
        }
        return out;
    }

    bandwidth() {
        const n = this.nrows;
        const rp = this.rowPtr, ci = this.colIdx;
        let bw = 0;
        for (let r = 0; r < n; r++) {
            const start = rp[r];
            const end = rp[r + 1];
            if (start < end) {
                const dLo = Math.abs(r - ci[start]);
                const dHi = Math.abs(ci[end - 1] - r);
                if (dLo > bw) bw = dLo;
                if (dHi > bw) bw = dHi;
            }
        }
        return bw;
    }

    maxAbsEntry() {
        let m = 0.0;
        const vv = this.values;
        for (let i = 0; i < vv.length; i++) {
            const a = Math.abs(vv[i]);
            if (a > m) m = a;
        }
        return m;
    }

    toDense() {
        const M = makeMatrix2D(this.nrows);
        const rp = this.rowPtr, ci = this.colIdx, vv = this.values;
        for (let r = 0; r < this.nrows; r++) {
            const row = M[r];
            for (let p = rp[r]; p < rp[r + 1]; p++) {
                row[ci[p]] = vv[p];
            }
        }
        return M;
    }
}

/**
 * Direct banded LDL^T factorization for symmetric sparse CSR matrices with half-bandwidth `b`.
 * Uses O(n * b) memory and O(n * b^2 / 2) flops. Returns `null` if a near-zero pivot is hit.
 */
export function factorBandedLDLT(A, { pivotTol = 1e-14 } = {}) {
    if (!(A instanceof CsrMatrix) || A.nrows !== A.ncols) {
        throw new Error('factorBandedLDLT requires a square CsrMatrix');
    }
    const n = A.n;
    const bw = A.bandwidth();
    const stride = bw + 1;
    const Lcol = new Float64Array(n * stride);
    const D = new Float64Array(n);

    const rp = A.rowPtr, ci = A.colIdx, vv = A.values;
    let maxDiag = 0.0;
    for (let r = 0; r < n; r++) {
        const end = rp[r + 1];
        for (let p = rp[r]; p < end; p++) {
            const c = ci[p];
            if (c <= r) {
                const d = r - c;
                Lcol[c * stride + d] = vv[p];
                if (d === 0) {
                    const a = Math.abs(vv[p]);
                    if (a > maxDiag) maxDiag = a;
                }
            }
        }
    }

    const minPivot = Math.max(1e-30, maxDiag * pivotTol);

    for (let j = 0; j < n; j++) {
        const jBase = j * stride;
        const pivot = Lcol[jBase];
        if (!Number.isFinite(pivot) || Math.abs(pivot) <= minPivot) {
            return null;
        }
        D[j] = pivot;
        const invP = 1.0 / pivot;
        const maxD = Math.min(bw, n - 1 - j);

        for (let d = 1; d <= maxD; d++) {
            Lcol[jBase + d] *= invP;
        }

        for (let d = 1; d <= maxD; d++) {
            const lVal = Lcol[jBase + d];
            if (lVal === 0.0) continue;
            const scale = lVal * pivot;
            const dstBase = (j + d) * stride;
            const srcBase = jBase + d;
            const rem = maxD - d;
            for (let m = 0; m <= rem; m++) {
                Lcol[dstBase + m] -= scale * Lcol[srcBase + m];
            }
        }
    }

    return { n, bandwidth: bw, stride, Lcol, D };
}

/**
 * Solve `(L D L^T) x = b` using a cached factor from `factorBandedLDLT`.
 */
export function solveBandedLDLT(factor, b, out = null) {
    const { n, bandwidth: bw, stride, Lcol, D } = factor;
    const x = out ?? new Float64Array(n);
    for (let i = 0; i < n; i++) x[i] = b[i];

    // Forward solve: L y = b
    for (let j = 0; j < n; j++) {
        const xj = x[j];
        if (xj === 0.0) continue;
        const maxD = Math.min(bw, n - 1 - j);
        const base = j * stride;
        for (let d = 1; d <= maxD; d++) {
            x[j + d] -= Lcol[base + d] * xj;
        }
    }

    // Diagonal solve: D z = y
    for (let j = 0; j < n; j++) {
        x[j] /= D[j];
    }

    // Backward solve: L^T x = z
    for (let j = n - 1; j >= 0; j--) {
        const maxD = Math.min(bw, n - 1 - j);
        const base = j * stride;
        let sum = x[j];
        for (let d = 1; d <= maxD; d++) {
            sum -= Lcol[base + d] * x[j + d];
        }
        x[j] = sum;
    }

    return x;
}

function buildSsorContext(A, omega = 1.2) {
    const n = A.n;
    const rp = A.rowPtr, ci = A.colIdx, vv = A.values;
    const diag = new Float64Array(n);
    const diagPtr = new Int32Array(n);
    for (let r = 0; r < n; r++) {
        const p = binarySearchCol(ci, rp[r], rp[r + 1], r);
        diagPtr[r] = p;
        diag[r] = p >= 0 && Math.abs(vv[p]) > 1e-30 ? vv[p] : 1.0;
    }
    const w = Math.max(0.1, Math.min(1.95, Number(omega) || 1.2));
    const tmp = new Float64Array(n);
    return {
        apply(rVec, zOut) {
            // Forward sweep: (D/w + L) y = r
            for (let i = 0; i < n; i++) {
                let s = rVec[i];
                const dPtr = diagPtr[i];
                const end = dPtr >= 0 ? dPtr : rp[i + 1];
                for (let p = rp[i]; p < end; p++) {
                    const c = ci[p];
                    if (c < i) s -= vv[p] * tmp[c];
                }
                tmp[i] = (s * w) / diag[i];
            }
            // Middle diagonal scale: (D/w) y -> store in tmp
            for (let i = 0; i < n; i++) {
                tmp[i] *= diag[i] / w;
            }
            // Backward sweep: (D/w + U) z = tmp
            for (let i = n - 1; i >= 0; i--) {
                let s = tmp[i];
                const dPtr = diagPtr[i];
                const start = dPtr >= 0 ? dPtr + 1 : rp[i];
                const end = rp[i + 1];
                for (let p = start; p < end; p++) {
                    const c = ci[p];
                    if (c > i) s -= vv[p] * zOut[c];
                }
                zOut[i] = (s * w) / diag[i];
            }
        },
    };
}

function solvePcgInternal(A, b, { tol = 1e-11, maxIter = null, preconditioner = 'ssor', omega = 1.2, x0 = null, ssorCtx = null } = {}) {
    const n = A.n;
    const x = x0 ? Float64Array.from(x0) : new Float64Array(n);
    const bNorm = vecNorm2(b);
    if (bNorm === 0.0) {
        return { x: new Float64Array(n), converged: true, iterations: 0, residualNorm: 0.0, relativeResidual: 0.0, solver: `pcg_${preconditioner}` };
    }

    const r = new Float64Array(n);
    const Ax = A.matvec(x);
    for (let i = 0; i < n; i++) r[i] = b[i] - Ax[i];

    let rNorm = vecNorm2(r);
    if (rNorm <= tol * bNorm) {
        return { x, converged: true, iterations: 0, residualNorm: rNorm, relativeResidual: rNorm / bNorm, solver: `pcg_${preconditioner}` };
    }

    const useSsor = preconditioner === 'ssor';
    const ctx = useSsor ? (ssorCtx ?? buildSsorContext(A, omega)) : null;
    const invDiag = !useSsor ? (() => {
        const d = A.diagonal();
        const inv = new Float64Array(n);
        for (let i = 0; i < n; i++) inv[i] = Math.abs(d[i]) > 1e-30 ? 1.0 / d[i] : 1.0;
        return inv;
    })() : null;

    const applyPrecond = (src, dst) => {
        if (useSsor) {
            ctx.apply(src, dst);
        } else {
            for (let i = 0; i < n; i++) dst[i] = invDiag[i] * src[i];
        }
    };

    const z = new Float64Array(n);
    const p = new Float64Array(n);
    const Ap = new Float64Array(n);

    applyPrecond(r, z);
    p.set(z);
    let rz = vecDot(r, z);

    const iterLimit = maxIter ?? Math.max(250, Math.min(4 * n, 6000));
    let iter = 0;
    let converged = false;

    for (iter = 1; iter <= iterLimit; iter++) {
        A.matvec(p, Ap);
        const pAp = vecDot(p, Ap);
        if (!(pAp > 0.0) || !Number.isFinite(pAp)) {
            break;
        }
        const alpha = rz / pAp;
        for (let i = 0; i < n; i++) {
            x[i] += alpha * p[i];
            r[i] -= alpha * Ap[i];
        }
        rNorm = vecNorm2(r);
        if (rNorm <= tol * bNorm) {
            converged = true;
            break;
        }
        applyPrecond(r, z);
        const rzNext = vecDot(r, z);
        const beta = rzNext / Math.max(1e-300, rz);
        for (let i = 0; i < n; i++) {
            p[i] = z[i] + beta * p[i];
        }
        rz = rzNext;
    }

    // Recompute true residual
    A.matvec(x, Ap);
    let trueResSq = 0.0;
    for (let i = 0; i < n; i++) {
        const d = b[i] - Ap[i];
        trueResSq += d * d;
    }
    const trueRes = Math.sqrt(trueResSq);
    return {
        x,
        converged: converged || trueRes <= tol * bNorm,
        iterations: iter,
        residualNorm: trueRes,
        relativeResidual: trueRes / bNorm,
        solver: `pcg_${preconditioner}`,
    };
}

/**
 * Solve a sparse symmetric linear system `A x = b` where `A` is a `CsrMatrix`.
 *
 * Supports:
 *  - `solver: 'auto'` (default): uses direct banded LDL^T when half-bandwidth <= `bandedBandwidthLimit`,
 *    with 1 iterative refinement step, and automatically falls back to SSOR-PCG for wide-bandwidth systems.
 *  - `solver: 'banded_ldlt'`: direct banded LDL^T factorization + iterative refinement.
 *  - `solver: 'pcg'`: Preconditioned Conjugate Gradient with `'ssor'` (default) or `'jacobi'` preconditioner.
 */
export function solveSparseLinearSystem(A, b, {
    tol = 1e-11,
    maxIter = null,
    preconditioner = 'ssor',
    omega = 1.2,
    solver = 'auto',
    x0 = null,
    bandedBandwidthLimit = 200,
    bandedFactor = null,
} = {}) {
    const mat = A instanceof CsrMatrix ? A : CsrMatrix.fromDense(A);
    const n = mat.n;
    const rhs = b instanceof Float64Array ? b : Float64Array.from(b);
    if (rhs.length !== n) {
        throw new Error(`solveSparseLinearSystem dimension mismatch: A is ${n}x${n}, b has length ${rhs.length}`);
    }

    const bNorm = vecNorm2(rhs);
    if (bNorm === 0.0) {
        return { x: new Float64Array(n), converged: true, iterations: 0, residualNorm: 0.0, relativeResidual: 0.0, solver: 'trivial' };
    }

    const tryBanded = solver === 'banded_ldlt' || (solver === 'auto' && (bandedFactor !== null || mat.bandwidth() <= bandedBandwidthLimit));
    if (tryBanded) {
        const fac = bandedFactor ?? factorBandedLDLT(mat);
        if (fac) {
            const x = solveBandedLDLT(fac, rhs);
            const Ax = mat.matvec(x);
            const r = new Float64Array(n);
            for (let i = 0; i < n; i++) r[i] = rhs[i] - Ax[i];
            let resNorm = vecNorm2(r);
            // One step of iterative refinement if residual exceeds tol
            if (resNorm > tol * bNorm) {
                const dx = solveBandedLDLT(fac, r);
                for (let i = 0; i < n; i++) x[i] += dx[i];
                mat.matvec(x, Ax);
                for (let i = 0; i < n; i++) r[i] = rhs[i] - Ax[i];
                resNorm = vecNorm2(r);
            }
            const relRes = resNorm / bNorm;
            if (solver === 'banded_ldlt' || relRes <= Math.max(tol * 100.0, 1e-8)) {
                return {
                    x,
                    converged: relRes <= Math.max(tol * 100.0, 1e-9),
                    iterations: 1,
                    residualNorm: resNorm,
                    relativeResidual: relRes,
                    solver: 'banded_ldlt',
                };
            }
        } else if (solver === 'banded_ldlt') {
            throw new Error('solveSparseLinearSystem: banded LDL^T encountered a singular pivot');
        }
    }

    return solvePcgInternal(mat, rhs, { tol, maxIter, preconditioner, omega, x0 });
}

/**
 * Assemble sparse CSR stiffness `K` and mass `M` matrices directly for 3D linear
 * tetrahedral (CST) meshes of 1,000 - 10,000+ DOFs without ever allocating O(N^2) dense arrays.
 *
 * Uses two-pass symbolic + numeric CSR assembly matching `buildTetMeshMatrices` identically.
 */
export function buildSparseTetMeshMatrices({
    vertices,
    tets,
    youngsModulus,
    poissonRatio = 0.3,
    density,
    fixedVertexIndices = [],
    fixedDofs = null,
    massLumping = false,
}) {
    if (!(youngsModulus > 0 && Number.isFinite(youngsModulus))) {
        throw new Error('buildSparseTetMeshMatrices requires positive finite youngsModulus');
    }
    if (!(poissonRatio > -1.0 && poissonRatio < 0.5 && Number.isFinite(poissonRatio))) {
        throw new Error('buildSparseTetMeshMatrices requires poissonRatio in (-1, 0.5)');
    }
    if (!(density > 0 && Number.isFinite(density))) {
        throw new Error('buildSparseTetMeshMatrices requires positive finite density');
    }

    const { flat: verts, count: nVertices } = normalizeVertices3D(vertices);
    const { flat: tetIdx, count: nTets } = normalizeTets(tets, nVertices);
    const totalDofs = nVertices * 3;

    const isFixed = new Uint8Array(totalDofs);
    if (fixedVertexIndices) {
        for (const vIdx of fixedVertexIndices) {
            const v = vIdx | 0;
            if (v >= 0 && v < nVertices) {
                isFixed[3 * v] = 1;
                isFixed[3 * v + 1] = 1;
                isFixed[3 * v + 2] = 1;
            }
        }
    }
    if (fixedDofs) {
        for (const d of fixedDofs) {
            const dof = d | 0;
            if (dof >= 0 && dof < totalDofs) isFixed[dof] = 1;
        }
    }

    const dofMap = new Int32Array(totalDofs);
    const freeDofsList = [];
    const fixedDofsList = [];
    for (let d = 0; d < totalDofs; d++) {
        if (isFixed[d]) {
            dofMap[d] = -1;
            fixedDofsList.push(d);
        } else {
            dofMap[d] = freeDofsList.length;
            freeDofsList.push(d);
        }
    }

    const nFree = freeDofsList.length;
    if (nFree === 0) {
        throw new Error('All DOFs are constrained; at least one free DOF is required');
    }

    // Pass 1: Symbolic sparsity graph for K and M (strictly O(nnz) memory)
    const kAdj = Array.from({ length: nFree }, () => new Set());
    const mAdj = Array.from({ length: nFree }, () => new Set());
    const localFree = new Int32Array(12);

    for (let e = 0; e < nTets; e++) {
        for (let a = 0; a < 4; a++) {
            const base = 3 * tetIdx[4 * e + a];
            localFree[3 * a] = dofMap[base];
            localFree[3 * a + 1] = dofMap[base + 1];
            localFree[3 * a + 2] = dofMap[base + 2];
        }
        for (let r = 0; r < 12; r++) {
            const gr = localFree[r];
            if (gr < 0) continue;
            const setK = kAdj[gr];
            for (let c = 0; c < 12; c++) {
                const gc = localFree[c];
                if (gc >= 0) setK.add(gc);
            }
        }
        if (massLumping) {
            for (let r = 0; r < 12; r++) {
                const gr = localFree[r];
                if (gr >= 0) mAdj[gr].add(gr);
            }
        } else {
            for (let a = 0; a < 4; a++) {
                for (let b = 0; b < 4; b++) {
                    for (let comp = 0; comp < 3; comp++) {
                        const gr = localFree[3 * a + comp];
                        const gc = localFree[3 * b + comp];
                        if (gr >= 0 && gc >= 0) mAdj[gr].add(gc);
                    }
                }
            }
        }
    }

    const finalizePattern = (adj) => {
        const rowPtr = new Int32Array(nFree + 1);
        let nnz = 0;
        const rows = new Array(nFree);
        for (let r = 0; r < nFree; r++) {
            const arr = Array.from(adj[r]).sort((a, b) => a - b);
            rows[r] = arr;
            nnz += arr.length;
            rowPtr[r + 1] = nnz;
        }
        const colIdx = new Int32Array(nnz);
        let p = 0;
        for (let r = 0; r < nFree; r++) {
            const arr = rows[r];
            for (let k = 0; k < arr.length; k++) colIdx[p++] = arr[k];
        }
        return { rowPtr, colIdx, values: new Float64Array(nnz) };
    };

    const kPat = finalizePattern(kAdj);
    const mPat = finalizePattern(mAdj);
    const kRp = kPat.rowPtr, kCi = kPat.colIdx, kVv = kPat.values;
    const mRp = mPat.rowPtr, mCi = mPat.colIdx, mVv = mPat.values;

    // Pass 2: Numeric FEM element assembly directly into CSR value arrays
    const lambda = (youngsModulus * poissonRatio) / ((1.0 + poissonRatio) * (1.0 - 2.0 * poissonRatio));
    const mu = youngsModulus / (2.0 * (1.0 + poissonRatio));
    const c11 = lambda + 2.0 * mu;

    const grad = new Float64Array(12);
    const B = new Float64Array(6 * 12);
    const DB = new Float64Array(6 * 12);
    let totalVolume = 0.0;

    for (let e = 0; e < nTets; e++) {
        const i0 = tetIdx[4 * e];
        const i1 = tetIdx[4 * e + 1];
        const i2 = tetIdx[4 * e + 2];
        const i3 = tetIdx[4 * e + 3];

        const x0 = verts[3 * i0], y0 = verts[3 * i0 + 1], z0 = verts[3 * i0 + 2];
        const j00 = verts[3 * i1] - x0, j01 = verts[3 * i2] - x0, j02 = verts[3 * i3] - x0;
        const j10 = verts[3 * i1 + 1] - y0, j11 = verts[3 * i2 + 1] - y0, j12 = verts[3 * i3 + 1] - y0;
        const j20 = verts[3 * i1 + 2] - z0, j21 = verts[3 * i2 + 2] - z0, j22 = verts[3 * i3 + 2] - z0;

        const cf00 = j11 * j22 - j12 * j21;
        const cf01 = -(j10 * j22 - j12 * j20);
        const cf02 = j10 * j21 - j11 * j20;
        const detJ = j00 * cf00 + j01 * cf01 + j02 * cf02;
        const vol = Math.abs(detJ) / 6.0;

        if (!(vol > 1e-18) || !Number.isFinite(vol)) {
            throw new Error(`Degenerate or zero-volume tetrahedron at index ${e} (detJ=${detJ})`);
        }
        totalVolume += vol;

        const invDet = 1.0 / detJ;
        const cf10 = -(j01 * j22 - j02 * j21);
        const cf11 = j00 * j22 - j02 * j20;
        const cf12 = -(j00 * j21 - j01 * j20);
        const cf20 = j01 * j12 - j02 * j11;
        const cf21 = -(j00 * j12 - j02 * j10);
        const cf22 = j00 * j11 - j01 * j10;

        const g1x = cf00 * invDet, g1y = cf10 * invDet, g1z = cf20 * invDet;
        const g2x = cf01 * invDet, g2y = cf11 * invDet, g2z = cf21 * invDet;
        const g3x = cf02 * invDet, g3y = cf12 * invDet, g3z = cf22 * invDet;
        grad[0] = -(g1x + g2x + g3x);
        grad[1] = -(g1y + g2y + g3y);
        grad[2] = -(g1z + g2z + g3z);
        grad[3] = g1x; grad[4] = g1y; grad[5] = g1z;
        grad[6] = g2x; grad[7] = g2y; grad[8] = g2z;
        grad[9] = g3x; grad[10] = g3y; grad[11] = g3z;

        B.fill(0.0);
        for (let a = 0; a < 4; a++) {
            const ba = grad[3 * a], ca = grad[3 * a + 1], da = grad[3 * a + 2];
            const col = 3 * a;
            B[0 * 12 + col] = ba;
            B[1 * 12 + col + 1] = ca;
            B[2 * 12 + col + 2] = da;
            B[3 * 12 + col] = ca;
            B[3 * 12 + col + 1] = ba;
            B[4 * 12 + col + 1] = da;
            B[4 * 12 + col + 2] = ca;
            B[5 * 12 + col] = da;
            B[5 * 12 + col + 2] = ba;
        }

        for (let j = 0; j < 12; j++) {
            const b0 = B[0 * 12 + j];
            const b1 = B[1 * 12 + j];
            const b2 = B[2 * 12 + j];
            DB[0 * 12 + j] = c11 * b0 + lambda * (b1 + b2);
            DB[1 * 12 + j] = c11 * b1 + lambda * (b0 + b2);
            DB[2 * 12 + j] = c11 * b2 + lambda * (b0 + b1);
            DB[3 * 12 + j] = mu * B[3 * 12 + j];
            DB[4 * 12 + j] = mu * B[4 * 12 + j];
            DB[5 * 12 + j] = mu * B[5 * 12 + j];
        }

        const nodes = [i0, i1, i2, i3];
        for (let a = 0; a < 4; a++) {
            const base = 3 * nodes[a];
            localFree[3 * a] = dofMap[base];
            localFree[3 * a + 1] = dofMap[base + 1];
            localFree[3 * a + 2] = dofMap[base + 2];
        }

        // Scatter-add K_e into CSR K
        for (let r = 0; r < 12; r++) {
            const gr = localFree[r];
            if (gr < 0) continue;
            const rStart = kRp[gr], rEnd = kRp[gr + 1];
            for (let c = r; c < 12; c++) {
                const gc = localFree[c];
                if (gc < 0) continue;
                let sum = 0.0;
                for (let s = 0; s < 6; s++) sum += B[s * 12 + r] * DB[s * 12 + c];
                const val = vol * sum;
                const p1 = binarySearchCol(kCi, rStart, rEnd, gc);
                kVv[p1] += val;
                if (gr !== gc) {
                    const p2 = binarySearchCol(kCi, kRp[gc], kRp[gc + 1], gr);
                    kVv[p2] += val;
                }
            }
        }

        // Scatter-add M_e into CSR M
        if (massLumping) {
            const mNode = (density * vol) * 0.25;
            for (let r = 0; r < 12; r++) {
                const gr = localFree[r];
                if (gr >= 0) {
                    const p = binarySearchCol(mCi, mRp[gr], mRp[gr + 1], gr);
                    mVv[p] += mNode;
                }
            }
        } else {
            const mFactor = (density * vol) / 20.0;
            for (let a = 0; a < 4; a++) {
                for (let b = a; b < 4; b++) {
                    const mVal = a === b ? 2.0 * mFactor : mFactor;
                    for (let comp = 0; comp < 3; comp++) {
                        const gr = localFree[3 * a + comp];
                        const gc = localFree[3 * b + comp];
                        if (gr < 0 || gc < 0) continue;
                        const p1 = binarySearchCol(mCi, mRp[gr], mRp[gr + 1], gc);
                        mVv[p1] += mVal;
                        if (gr !== gc) {
                            const p2 = binarySearchCol(mCi, mRp[gc], mRp[gc + 1], gr);
                            mVv[p2] += mVal;
                        }
                    }
                }
            }
        }
    }

    const K = new CsrMatrix({ n: nFree, nrows: nFree, ncols: nFree, rowPtr: kRp, colIdx: kCi, values: kVv });
    const M = new CsrMatrix({ n: nFree, nrows: nFree, ncols: nFree, rowPtr: mRp, colIdx: mCi, values: mVv });
    const totalMass = density * totalVolume;

    return {
        K,
        M,
        freeDofs: Int32Array.from(freeDofsList),
        fixedDofs: Int32Array.from(fixedDofsList),
        totalDofs,
        nFree,
        nVertices,
        nTets,
        dofsPerNode: 3,
        totalVolume,
        totalMass,
        massLumping: Boolean(massLumping),
        nnzK: K.nnz,
        nnzM: M.nnz,
    };
}

/**
 * Solve the large sparse symmetric generalized eigenproblem `K phi_i = omega_i^2 M phi_i`
 * via Shift-Invert Lanczos with full two-pass Modified Gram-Schmidt M-reorthogonalization:
 *
 *   (K - sigma M)^{-1} M phi_i = mu_i phi_i,   omega_i^2 = sigma + 1 / mu_i
 *
 * Uses cached direct banded LDL^T (when bandwidth is moderate) or SSOR-PCG for every
 * shift-invert solve, diagonalizes the small m x m tridiagonal Lanczos projection via
 * cyclic Jacobi, transforms Ritz vectors to physical DOFs, and verifies exact sparse
 * M-orthonormality ||Phi^T M Phi - I||_inf and generalized eigen-residuals.
 */
export function solveSparseGeneralizedEigenmodes({
    K,
    M,
    numModes = 6,
    shift = 0.0,
    maxKrylov = 48,
    tol = 1e-8,
    cgTol = 1e-11,
    seed = 42,
    dampingAlpha = 0.0,
    dampingBeta = 0.0,
    modalDampingRatio = null,
    skipRigidBodyModes = false,
    linearSolver = 'auto',
    preconditioner = 'ssor',
    bandedBandwidthLimit = 220,
}) {
    const Kcsr = K instanceof CsrMatrix ? K : CsrMatrix.fromDense(K);
    const Mcsr = M instanceof CsrMatrix ? M : CsrMatrix.fromDense(M);
    if (Kcsr.nrows !== Kcsr.ncols || Mcsr.nrows !== Mcsr.ncols || Kcsr.n !== Mcsr.n) {
        throw new Error(`Sparse dimension mismatch: K is ${Kcsr.nrows}x${Kcsr.ncols}, M is ${Mcsr.nrows}x${Mcsr.ncols}`);
    }

    const n = Kcsr.n;
    const targetModes = Math.max(1, Math.min(n, Math.floor(numModes)));
    const mMax = Math.max(targetModes, Math.min(n, Math.max(targetModes + 6, Math.floor(maxKrylov))));

    // Build shifted operator A_sigma = K - sigma * M in CSR
    const Asigma = shift === 0.0 ? Kcsr : Kcsr.addScaled(Mcsr, 1.0, -shift);

    // Prepare cached linear solver for (K - sigma M) w = rhs
    let solverUsed = 'pcg';
    let bandedFac = null;
    let ssorCtx = null;

    if (linearSolver === 'banded_ldlt' || (linearSolver === 'auto' && Asigma.bandwidth() <= bandedBandwidthLimit)) {
        bandedFac = factorBandedLDLT(Asigma);
        if (bandedFac) {
            solverUsed = 'banded_ldlt';
        } else if (linearSolver === 'banded_ldlt') {
            throw new Error('solveSparseGeneralizedEigenmodes: banded LDL^T failed (singular K - sigma M); adjust shift');
        }
    }
    if (!bandedFac) {
        solverUsed = `pcg_${preconditioner}`;
        if (preconditioner === 'ssor') {
            ssorCtx = buildSsorContext(Asigma, 1.2);
        }
    }

    let linearSolves = 0;
    let totalCgIters = 0;
    let maxLinearRelRes = 0.0;

    const applyShiftInvert = (rhs) => {
        linearSolves++;
        if (bandedFac) {
            const x = solveBandedLDLT(bandedFac, rhs);
            // Single iterative refinement pass for machine precision
            const Ax = Asigma.matvec(x);
            const res = new Float64Array(n);
            let rSq = 0.0;
            let bSq = 0.0;
            for (let i = 0; i < n; i++) {
                const d = rhs[i] - Ax[i];
                res[i] = d;
                rSq += d * d;
                bSq += rhs[i] * rhs[i];
            }
            if (bSq > 0.0 && Math.sqrt(rSq / bSq) > 1e-12) {
                const dx = solveBandedLDLT(bandedFac, res);
                for (let i = 0; i < n; i++) x[i] += dx[i];
                Asigma.matvec(x, Ax);
                rSq = 0.0;
                for (let i = 0; i < n; i++) {
                    const d = rhs[i] - Ax[i];
                    rSq += d * d;
                }
            }
            const rel = bSq > 0.0 ? Math.sqrt(rSq / bSq) : 0.0;
            if (rel > maxLinearRelRes) maxLinearRelRes = rel;
            totalCgIters += 1;
            return x;
        }
        const sol = solvePcgInternal(Asigma, rhs, {
            tol: cgTol,
            preconditioner,
            omega: 1.2,
            ssorCtx,
        });
        totalCgIters += sol.iterations;
        if (sol.relativeResidual > maxLinearRelRes) maxLinearRelRes = sol.relativeResidual;
        return sol.x;
    };

    const rng = makeLanczosRng(seed);
    const makeRandomMNormalized = (existingV, existingMV) => {
        for (let attempt = 0; attempt < 8; attempt++) {
            const v = new Float64Array(n);
            for (let i = 0; i < n; i++) v[i] = rng() - 0.5;
            // Two-pass M-orthogonalization against all existing Krylov vectors
            for (let pass = 0; pass < 2; pass++) {
                for (let i = 0; i < existingV.length; i++) {
                    const h = vecDot(v, existingMV[i]);
                    const vi = existingV[i];
                    for (let r = 0; r < n; r++) v[r] -= h * vi[r];
                }
            }
            const mv = Mcsr.matvec(v);
            const mNormSq = vecDot(v, mv);
            if (mNormSq > 1e-24) {
                const invN = 1.0 / Math.sqrt(mNormSq);
                for (let r = 0; r < n; r++) {
                    v[r] *= invN;
                    mv[r] *= invN;
                }
                return { v, mv };
            }
        }
        return null;
    };

    const V = [];
    const MV = [];
    const alphaArr = new Float64Array(mMax);
    const betaArr = new Float64Array(mMax);

    const initVec = makeRandomMNormalized(V, MV);
    if (!initVec) {
        throw new Error('solveSparseGeneralizedEigenmodes: mass matrix M is not positive definite');
    }
    V.push(initVec.v);
    MV.push(initVec.mv);

    let krylovDim = 0;
    let converged = false;
    const minCheckDim = Math.min(n, Math.max(targetModes + 6, 2 * targetModes + 2));

    const buildTridiagonalFlat = (k) => {
        const T = new Float64Array(k * k);
        for (let i = 0; i < k; i++) {
            T[i * k + i] = alphaArr[i];
            if (i + 1 < k) {
                T[i * k + (i + 1)] = betaArr[i];
                T[(i + 1) * k + i] = betaArr[i];
            }
        }
        return T;
    };

    for (let j = 0; j < mMax; j++) {
        const vj = V[j];
        const mvj = MV[j];
        const w = applyShiftInvert(mvj);

        // Subtract previous Lanczos vector
        if (j > 0 && betaArr[j - 1] > 0.0) {
            const bPrev = betaArr[j - 1];
            const vPrev = V[j - 1];
            for (let r = 0; r < n; r++) w[r] -= bPrev * vPrev[r];
        }

        const alpha = vecDot(w, mvj);
        alphaArr[j] = alpha;
        for (let r = 0; r < n; r++) w[r] -= alpha * vj[r];

        // Full two-pass Modified Gram-Schmidt M-reorthogonalization (eliminates ghost modes)
        for (let pass = 0; pass < 2; pass++) {
            for (let i = 0; i <= j; i++) {
                const h = vecDot(w, MV[i]);
                if (h === 0.0) continue;
                const vi = V[i];
                for (let r = 0; r < n; r++) w[r] -= h * vi[r];
            }
        }

        const mw = Mcsr.matvec(w);
        const wMw = Math.max(0.0, vecDot(w, mw));
        const beta = Math.sqrt(wMw);
        krylovDim = j + 1;

        // Check convergence on Ritz values periodically once Krylov subspace is rich enough
        if (krylovDim >= minCheckDim && (krylovDim % 4 === 0 || krylovDim === mMax || beta <= 1e-14 * Math.max(1.0, Math.abs(alpha)))) {
            const T = buildTridiagonalFlat(krylovDim);
            const { eigenvalues: muVals, eigenvectors: S } = cyclicJacobiSymmetric(T, krylovDim, 1e-13, 120);
            const validPairs = [];
            for (let r = 0; r < krylovDim; r++) {
                const mu = muVals[r];
                if (Math.abs(mu) <= 1e-15) continue;
                const lam = shift + 1.0 / mu;
                if (shift === 0.0 && lam < -1e-6 * Math.abs(1.0 / mu)) continue;
                const lastComp = Math.abs(S[(krylovDim - 1) * krylovDim + r]);
                const shiftAmp = shift === 0.0 ? 1.0 : Math.max(1.0, Math.abs(lam) / Math.max(1e-30, Math.abs(lam - shift)));
                const relRitzErr = (beta * lastComp * shiftAmp) / Math.max(1e-30, Math.abs(mu));
                validPairs.push({ mu, lam, relRitzErr });
            }
            // Largest |mu| are closest to shift
            validPairs.sort((a, b) => Math.abs(b.mu) - Math.abs(a.mu));
            if (validPairs.length >= targetModes) {
                const ritzTol = tol * 0.1;
                let allOk = true;
                for (let r = 0; r < targetModes; r++) {
                    if (validPairs[r].relRitzErr > ritzTol) {
                        allOk = false;
                        break;
                    }
                }
                if (allOk) {
                    converged = true;
                    break;
                }
            }
        }

        if (j + 1 >= mMax) break;

        if (beta <= 1e-14 * Math.max(1.0, Math.abs(alpha))) {
            // Invariant subspace reached: restart with a fresh M-orthogonal vector (decoupled block)
            betaArr[j] = 0.0;
            const fresh = makeRandomMNormalized(V, MV);
            if (!fresh) {
                converged = true;
                break;
            }
            V.push(fresh.v);
            MV.push(fresh.mv);
        } else {
            betaArr[j] = beta;
            const invB = 1.0 / beta;
            for (let r = 0; r < n; r++) {
                w[r] *= invB;
                mw[r] *= invB;
            }
            V.push(w);
            MV.push(mw);
        }
    }

    // Final tridiagonal eigendecomposition
    const Tfinal = buildTridiagonalFlat(krylovDim);
    const { eigenvalues: muVals, eigenvectors: S } = cyclicJacobiSymmetric(Tfinal, krylovDim, 1e-13, 150);

    // Collect candidate Ritz eigenpairs sorted by proximity to shift (largest |mu|)
    const candidates = [];
    for (let r = 0; r < krylovDim; r++) {
        const mu = muVals[r];
        if (!Number.isFinite(mu) || Math.abs(mu) <= 1e-15) continue;
        const lam = shift + 1.0 / mu;
        if (!Number.isFinite(lam)) continue;
        candidates.push({ col: r, mu, lam });
    }
    candidates.sort((a, b) => Math.abs(b.mu) - Math.abs(a.mu));

    // Estimate largest eigenvalue magnitude for rigid-body cutoff if needed
    let maxLamEst = 1e-30;
    for (let i = 0; i < candidates.length; i++) {
        const a = Math.abs(candidates[i].lam);
        if (a > maxLamEst) maxLamEst = a;
    }
    const rigidCutoff = 1e-8 * maxLamEst;

    const chosen = [];
    for (let i = 0; i < candidates.length; i++) {
        const c = candidates[i];
        if (skipRigidBodyModes && c.lam <= rigidCutoff) continue;
        chosen.push(c);
        if (chosen.length >= targetModes) break;
    }
    // Sort chosen modes ascending by physical eigenvalue omega^2
    chosen.sort((a, b) => a.lam - b.lam);

    const m = chosen.length;
    const eigenvalues = new Float64Array(m);
    const omegas = new Float64Array(m);
    const frequenciesHz = new Float64Array(m);
    const dampingRatios = new Float64Array(m);
    const modeShapes = new Array(m);
    const Mphi = new Array(m);
    const Kphi = new Array(m);

    // Reconstruct physical Ritz mode shapes phi_k = V * s_k with exact M-reorthonormalization
    for (let k = 0; k < m; k++) {
        const col = chosen[k].col;
        const phi = new Float64Array(n);
        for (let i = 0; i < krylovDim; i++) {
            const coeff = S[i * krylovDim + col];
            if (coeff === 0.0) continue;
            const vi = V[i];
            for (let r = 0; r < n; r++) phi[r] += coeff * vi[r];
        }

        // Exact M-orthogonalization against previously extracted modes
        for (let pass = 0; pass < 2; pass++) {
            for (let prev = 0; prev < k; prev++) {
                const h = vecDot(phi, Mphi[prev]);
                const pPrev = modeShapes[prev];
                for (let r = 0; r < n; r++) phi[r] -= h * pPrev[r];
            }
        }

        const mp = Mcsr.matvec(phi);
        const mNorm = Math.sqrt(Math.max(1e-30, vecDot(phi, mp)));
        const invN = 1.0 / mNorm;
        for (let r = 0; r < n; r++) {
            phi[r] *= invN;
            mp[r] *= invN;
        }

        // Canonical sign convention (largest-magnitude entry positive)
        let maxAbs = 0.0;
        let maxIdx = 0;
        for (let r = 0; r < n; r++) {
            const a = Math.abs(phi[r]);
            if (a > maxAbs) {
                maxAbs = a;
                maxIdx = r;
            }
        }
        if (phi[maxIdx] < 0.0) {
            for (let r = 0; r < n; r++) {
                phi[r] = -phi[r];
                mp[r] = -mp[r];
            }
        }

        const kp = Kcsr.matvec(phi);
        let lam = vecDot(phi, kp); // exact Rayleigh quotient (phi^T M phi === 1)
        if (lam < 0.0 && Math.abs(lam) <= 1e-7 * maxLamEst) lam = 0.0;

        modeShapes[k] = phi;
        Mphi[k] = mp;
        Kphi[k] = kp;
        eigenvalues[k] = Math.max(0.0, lam);
        const omega = Math.sqrt(eigenvalues[k]);
        omegas[k] = omega;
        frequenciesHz[k] = omega / TAU;

        let zeta;
        if (Array.isArray(modalDampingRatio) || ArrayBuffer.isView(modalDampingRatio)) {
            zeta = Number(modalDampingRatio[k] ?? modalDampingRatio[modalDampingRatio.length - 1] ?? 0.0);
        } else if (typeof modalDampingRatio === 'number' && Number.isFinite(modalDampingRatio)) {
            zeta = modalDampingRatio;
        } else {
            zeta = omega > 0.0 ? 0.5 * (dampingAlpha / omega + dampingBeta * omega) : 0.0;
        }
        dampingRatios[k] = Math.max(0.0, zeta);
    }

    // Verify exact sparse generalized eigen-residuals and M/K orthonormality
    const eigenResiduals = new Float64Array(m);
    let eigenResidualMax = 0.0;
    const maxK = Kcsr.maxAbsEntry();

    for (let k = 0; k < m; k++) {
        const lam = eigenvalues[k];
        const kp = Kphi[k];
        const mp = Mphi[k];
        const phi = modeShapes[k];
        let resSq = 0.0;
        let mpSq = 0.0;
        let phiSq = 0.0;
        for (let r = 0; r < n; r++) {
            const diff = kp[r] - lam * mp[r];
            resSq += diff * diff;
            mpSq += mp[r] * mp[r];
            phiSq += phi[r] * phi[r];
        }
        const denom = lam > 0.0
            ? Math.max(1e-30, lam * Math.sqrt(mpSq))
            : Math.max(1e-30, maxK * Math.sqrt(phiSq));
        const relRes = Math.sqrt(resSq) / denom;
        eigenResiduals[k] = relRes;
        if (relRes > eigenResidualMax) eigenResidualMax = relRes;
    }

    let orthogonalityErrorM = 0.0;
    let orthogonalityErrorK = 0.0;
    const kScale = Math.max(1.0, m > 0 ? eigenvalues[m - 1] : 1.0);
    for (let i = 0; i < m; i++) {
        const phiI = modeShapes[i];
        for (let j = i; j < m; j++) {
            const dotM = vecDot(phiI, Mphi[j]);
            const dotK = vecDot(phiI, Kphi[j]);
            const errM = Math.abs(dotM - (i === j ? 1.0 : 0.0));
            const errK = Math.abs(dotK - (i === j ? eigenvalues[i] : 0.0)) / kScale;
            if (errM > orthogonalityErrorM) orthogonalityErrorM = errM;
            if (errK > orthogonalityErrorK) orthogonalityErrorK = errK;
        }
    }

    const fullyConverged = converged || eigenResidualMax <= Math.max(tol * 10.0, 1e-5);

    return {
        frequenciesHz,
        omegas,
        eigenvalues,
        modeShapes,
        dampingRatios,
        orthogonalityErrorM,
        orthogonalityErrorK,
        eigenResidualMax,
        eigenResiduals,
        krylovDim,
        converged: fullyConverged,
        solverUsed,
        linearSolveStats: {
            solves: linearSolves,
            totalIterations: totalCgIters,
            maxRelativeResidual: maxLinearRelRes,
        },
        shift,
        nDofs: n,
        nModes: m,
    };
}

