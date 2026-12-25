import { describe, expect, it } from 'vitest'
import { computeDrivingCompensationSpec } from '../refund-policy'
import { describeRefundPosition } from '../projection'

describe('driving compensation policy boundary', () => {
  it('returns null without wallet funding evidence and caps at available funding', () => {
    expect(computeDrivingCompensationSpec({ paymentIntentId: 'pi', refundMinorUnits: 5000n, walletFundingAvailableMinorUnits: null })).toBeNull()
    expect(computeDrivingCompensationSpec({ paymentIntentId: 'pi', refundMinorUnits: 8000n, walletFundingAvailableMinorUnits: 6000n })).toMatchObject({
      amountMinorUnits: 6000n,
      owningResourceType: 'driving_wallet_funding',
      verticalPolicyVersion: 'driving-refund-policy-1',
    })
    expect(computeDrivingCompensationSpec({ paymentIntentId: 'pi', refundMinorUnits: 4000n, walletFundingAvailableMinorUnits: 6000n })).toMatchObject({ amountMinorUnits: 4000n })
  })
})

describe('refund position read model', () => {
  it('labels partial, full, and excess positions exactly', () => {
    expect(describeRefundPosition(10000n, 4000n)).toMatchObject({ label: 'partially_refunded', refundedToDateMinorUnits: '4000', remainingRefundableMinorUnits: '6000' })
    expect(describeRefundPosition(10000n, 10000n)).toMatchObject({ label: 'refunded', remainingRefundableMinorUnits: '0' })
    expect(describeRefundPosition(10000n, 12000n)).toMatchObject({ label: 'integrity_error', remainingRefundableMinorUnits: null })
    expect(describeRefundPosition(0n, 0n)).toMatchObject({ label: 'not_refunded' })
  })
})
