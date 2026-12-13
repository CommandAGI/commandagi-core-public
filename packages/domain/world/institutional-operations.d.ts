export interface InstitutionalOperationContext {
    workspace?: Record<string, unknown>;
    principal?: string;
    dualControlApprover?: string | null;
    today?: () => string;
    now?: () => string;
    uuid?: () => string;
    saveWorkspace?: (next: Record<string, unknown>) => Promise<void> | void;
}

export interface InstitutionalOperation {
    readonly id: string;
    readonly label: string;
    readonly icon: string;
    readonly params: Record<string, unknown>;
    readonly defaults?: (ctx?: InstitutionalOperationContext) => Record<string, unknown>;
    run(params: Record<string, unknown>, ctx?: InstitutionalOperationContext): Promise<unknown>;
}

export declare const INSTITUTIONAL_ROOT: string;
export declare const INSTITUTIONAL_MESSAGES: Readonly<Record<string, unknown>>;
export declare const evaluateAuthorityOperation: InstitutionalOperation;
export declare const recordConsentOperation: InstitutionalOperation;
export declare const sealDocumentOperation: InstitutionalOperation;
export declare const verifyCustodyOperation: InstitutionalOperation;
export declare const openCaseOperation: InstitutionalOperation;
export declare const advanceCaseOperation: InstitutionalOperation;
export declare const prepareAppealOperation: InstitutionalOperation;
export declare const validatePayrollOperation: InstitutionalOperation;
export declare const reconcileStatementOperation: InstitutionalOperation;
export declare const evaluateBudgetOperation: InstitutionalOperation;
export declare const threeWayMatchOperation: InstitutionalOperation;
export declare const evaluateComplianceOperation: InstitutionalOperation;
export declare const evaluateCapabilityOperation: InstitutionalOperation;
export declare const planCapabilityAcquisitionOperation: InstitutionalOperation;
export declare const recordHumanApprovalOperation: InstitutionalOperation;
export declare const INSTITUTIONAL_OPERATIONS: readonly InstitutionalOperation[];
export declare const INSTITUTIONAL_AGENT: Readonly<Record<string, InstitutionalOperation>>;
export declare const INSTITUTIONAL_DECLARED: Readonly<Record<string, unknown>>;
export declare const INSTITUTIONAL: Readonly<Record<string, unknown>>;
