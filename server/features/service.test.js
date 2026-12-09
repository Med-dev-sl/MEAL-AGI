import assert from 'node:assert/strict'
import test from 'node:test'
import { evaluateFeatureState } from './service.js'

const activeFeature = {
  key: 'example_feature',
  status: 'active',
  protected: false,
  killSwitchActive: false,
  defaultStates: {
    development: false,
    staging: false,
    production: false,
  },
}

test('features default off and respect an explicit environment default', () => {
  const disabled = evaluateFeatureState({
    feature: activeFeature,
    environment: 'development',
    organizationId: 'org-1',
    organizationActive: true,
  })
  const enabled = evaluateFeatureState({
    feature: {
      ...activeFeature,
      defaultStates: { ...activeFeature.defaultStates, staging: true },
    },
    environment: 'staging',
    organizationId: 'org-1',
    organizationActive: true,
  })

  assert.deepEqual(disabled, { enabled: false, reason: 'default_off' })
  assert.deepEqual(enabled, { enabled: true, reason: 'environment_default' })
})

test('percentage rollouts are deterministic and cap at the configured percentage', () => {
  const feature = {
    ...activeFeature,
    rollout: {
      status: 'active',
      percentage: 100,
      startsAt: new Date(0).toISOString(),
      expiresAt: null,
    },
  }
  const first = evaluateFeatureState({
    feature,
    environment: 'production',
    organizationId: 'org-1',
    organizationActive: true,
    now: Date.now(),
  })
  const repeated = evaluateFeatureState({
    feature,
    environment: 'production',
    organizationId: 'org-1',
    organizationActive: true,
    now: Date.now(),
  })

  assert.deepEqual(first, { enabled: true, reason: 'percentage_rollout' })
  assert.deepEqual(repeated, first)
})

test('kill switches, inactive organizations, and missing entitlements fail closed', () => {
  const cases = [
    {
      feature: { ...activeFeature, killSwitchActive: true },
      organizationActive: true,
      entitlements: {},
      expectedReason: 'kill_switch_active',
    },
    {
      feature: activeFeature,
      organizationActive: false,
      entitlements: {},
      expectedReason: 'organization_inactive',
    },
    {
      feature: { ...activeFeature, requiredEntitlement: 'ai_assistant' },
      organizationActive: true,
      entitlements: {},
      expectedReason: 'plan_not_entitled',
    },
  ]

  for (const { feature, organizationActive, entitlements, expectedReason } of cases) {
    const result = evaluateFeatureState({
      feature,
      environment: 'production',
      organizationId: 'org-1',
      organizationActive,
      entitlements,
    })
    assert.deepEqual(result, { enabled: false, reason: expectedReason })
  }
})

test('an entitled organization can use a feature when its environment enables it', () => {
  const result = evaluateFeatureState({
    feature: {
      ...activeFeature,
      requiredEntitlement: 'ai_assisted_draft_briefs',
      defaultStates: { ...activeFeature.defaultStates, production: true },
    },
    environment: 'production',
    organizationId: 'org-1',
    organizationActive: true,
    entitlements: { ai_assisted_draft_briefs: true },
  })

  assert.deepEqual(result, { enabled: true, reason: 'environment_default' })
})
