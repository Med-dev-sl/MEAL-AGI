const storage = (limit) => ({
  unit: 'bytes',
  period: 'snapshot',
  limit,
  policy: 'warn',
  warningThresholds: [80, 100],
})

const monthly = (unit, limit, policy = 'warn') => ({
  unit,
  period: 'calendar_month',
  limit,
  policy,
  warningThresholds: [80, 100],
})

const observe = (unit, limit) => ({
  unit,
  period: 'calendar_month',
  limit,
  policy: 'observe',
  warningThresholds: [80, 100],
})

// Three plans ordered by level. Names are unique, so creating them is
// idempotent: an existing plan with the same name is never overwritten.
export const planTiers = [
  {
    level: 1,
    name: 'Level 1 - Basic',
    description: 'Entry-level tier for small teams piloting MEAL workflows.',
    entitlements: {
      custom_form_builder: true,
      offline_field_app: false,
      indicator_dashboards: true,
      ai_assisted_draft_briefs: false,
      organization_custom_roles: false,
      advanced_exports: false,
    },
    limits: {
      active_seats: monthly('seats', 5),
      active_projects: monthly('projects', 3),
      accepted_submissions: monthly('submissions', 1000),
      persistent_storage_bytes: storage(1073741824),
      ai_jobs: observe('jobs', 50),
    },
  },
  {
    level: 2,
    name: 'Level 2 - Standard',
    description: 'Mid-level tier for growing programs that need field and dashboard tools.',
    entitlements: {
      custom_form_builder: true,
      offline_field_app: true,
      indicator_dashboards: true,
      ai_assisted_draft_briefs: true,
      organization_custom_roles: false,
      advanced_exports: true,
    },
    limits: {
      active_seats: monthly('seats', 25),
      active_projects: monthly('projects', 20),
      accepted_submissions: monthly('submissions', 10000),
      persistent_storage_bytes: storage(10737418240),
      ai_jobs: observe('jobs', 500),
    },
  },
  {
    level: 3,
    name: 'Level 3 - Enterprise',
    description: 'Top-level tier for large organizations with advanced roles and exports.',
    entitlements: {
      custom_form_builder: true,
      offline_field_app: true,
      indicator_dashboards: true,
      ai_assisted_draft_briefs: true,
      organization_custom_roles: true,
      advanced_exports: true,
    },
    limits: {
      active_seats: monthly('seats', 200, 'allow_overage'),
      active_projects: monthly('projects', 100, 'allow_overage'),
      accepted_submissions: monthly('submissions', 100000, 'allow_overage'),
      persistent_storage_bytes: storage(107374182400),
      ai_jobs: observe('jobs', 5000),
    },
  },
]

export const planTierNames = planTiers.map((tier) => tier.name)
