const adminModules = [
  {
    id: 'organizations',
    label: 'Organization management',
    icon: 'organization',
    title: 'Organization management',
    available: true,
    description:
      'Manage NGO profiles, organization details, and platform membership.',
  },
  {
    id: 'plans',
    label: 'Plans and usage',
    icon: 'plans',
    title: 'Plans and usage',
    available: true,
    description:
      'Review subscription plans, platform usage, and organization entitlements.',
  },
  {
    id: 'users',
    label: 'Platform user management',
    icon: 'users',
    title: 'Platform user management',
    available: true,
    description:
      'Manage platform accounts, roles, invitations, and access status.',
  },
  {
    id: 'support',
    label: 'Support access',
    icon: 'support',
    description:
      'Provide controlled, auditable support access when an organization needs help.',
    title: 'Support access',
  },
  {
    id: 'security',
    label: 'Security and audit',
    icon: 'audit',
    title: 'Security and audit',
    description:
      'Review security events, access changes, and important platform activity.',
  },
  {
    id: 'health',
    label: 'System health',
    icon: 'system',
    title: 'System health',
    description:
      'Monitor service availability, database connectivity, and background operations.',
  },
  {
    id: 'configuration',
    label: 'Platform configuration',
    icon: 'configuration',
    title: 'Platform configuration',
    description:
      'Configure shared platform defaults and organization-wide settings.',
  },
  {
    id: 'integrations',
    label: 'Integrations and AI settings',
    icon: 'integrations',
    title: 'Integrations and AI settings',
    description:
      'Manage connected services and configure how AI features are made available.',
  },
  {
    id: 'releases',
    label: 'Feature and release controls',
    icon: 'features',
    title: 'Feature and release controls',
    description:
      'Control feature availability and coordinate platform release changes.',
  },
]

export default adminModules
