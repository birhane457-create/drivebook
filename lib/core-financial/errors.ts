/** CRIT-2 core financial contract — fail-closed error codes (Revision 2.1.2). */
export type FinancialErrorCode =
  | 'FIN_DOMAIN_UNREGISTERED'
  | 'FIN_DOMAIN_DISABLED'
  | 'FIN_OPERATION_TYPE_UNREGISTERED'
  | 'FIN_CALLER_SCOPE_UNREGISTERED'
  | 'FIN_CALLER_SCOPE_DISABLED'
  | 'FIN_IDEMPOTENCY_CONFLICT'
  | 'FIN_FUNDING_ALLOCATION_INTEGRITY'
  | 'FIN_CAPACITY_EXCEEDED_MANUAL'
  | 'FIN_ATTEMPT_INVALID_STATE'
  | 'FIN_ATTEMPT_RACE_LOST'
  | 'FIN_REFERENCE_DISPUTED'
  | 'FIN_OUTCOME_AMOUNT_MISMATCH'
  | 'FIN_OPERATION_INVALID_STATE'
  | 'FIN_ACK_UNKNOWN_OPERATION'

export class FinancialContractError extends Error {
  constructor(
    public readonly code: FinancialErrorCode,
    message: string,
    public readonly httpStatus: number = 409,
  ) {
    super(message)
    this.name = 'FinancialContractError'
  }
}

export function finError(code: FinancialErrorCode, message: string, httpStatus = 409): FinancialContractError {
  return new FinancialContractError(code, message, httpStatus)
}
