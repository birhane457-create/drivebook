import { finError } from './errors'

export type RegisteredAdmissionContext = {
  sourceDomain: string
  policyVersion: string
  mandatoryConsumerSetVersion: number
  mandatoryConsumers: string[]
  permittedCallerScopes: string[]
}

function asStringArray(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((v): v is string => typeof v === 'string')
  return []
}

/**
 * Fail-closed domain registry resolution. Unknown or disabled domains,
 * operation types, or caller scopes are rejected before any persistence.
 * Possession of an idempotency key is never authorization.
 */
export async function resolveAdmissionContext(
  db: any,
  input: { sourceDomain: string; originatingOperationType: string; callerScope: string },
): Promise<RegisteredAdmissionContext> {
  const domain = await db.financialDomainRegistry.findUnique({ where: { sourceDomain: input.sourceDomain } })
  if (!domain) throw finError('FIN_DOMAIN_UNREGISTERED', `sourceDomain '${input.sourceDomain}' is not registered`, 403)
  if (domain.enabled !== true) throw finError('FIN_DOMAIN_DISABLED', `sourceDomain '${input.sourceDomain}' is disabled`, 403)

  const permittedTypes = asStringArray(domain.permittedOperationTypes)
  if (!permittedTypes.includes(input.originatingOperationType)) {
    throw finError(
      'FIN_OPERATION_TYPE_UNREGISTERED',
      `originatingOperationType '${input.originatingOperationType}' is not registered for '${input.sourceDomain}'`,
      403,
    )
  }

  const scope = await db.financialCallerScope.findUnique({ where: { callerScope: input.callerScope } })
  if (!scope) throw finError('FIN_CALLER_SCOPE_UNREGISTERED', `callerScope '${input.callerScope}' is not registered`, 403)
  if (scope.enabled !== true) throw finError('FIN_CALLER_SCOPE_DISABLED', `callerScope '${input.callerScope}' is disabled`, 403)

  const permittedScopes = asStringArray(domain.permittedCallerScopes)
  if (permittedScopes.length > 0 && !permittedScopes.includes(input.callerScope)) {
    throw finError('FIN_CALLER_SCOPE_UNREGISTERED', `callerScope '${input.callerScope}' is not permitted for '${input.sourceDomain}'`, 403)
  }

  return {
    sourceDomain: domain.sourceDomain,
    policyVersion: String(domain.policyVersion ?? '1'),
    mandatoryConsumerSetVersion: Number(domain.mandatoryConsumerSetVersion ?? 1),
    mandatoryConsumers: asStringArray(domain.mandatoryConsumers),
    permittedCallerScopes: permittedScopes,
  }
}
