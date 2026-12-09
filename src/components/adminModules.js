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
      'Open time-limited, audited support requests for organization account metadata only.',
    title: 'Support access',
    available: true,
  },
  {
    id: 'security',
    label: 'Security and audit',
    icon: 'audit',
    title: 'Security and audit',
    description:
      'Search security events, platform audit activity, and support-access records.',
    available: true,
  },
  {
    id: 'health',
    label: 'System health',
    icon: 'system',
    title: 'System health',
    description:
      'Monitor service availability, database connectivity, and background operations.',
    available: true,
  },
  {
    id: 'configuration',
    label: 'Platform configuration',
    icon: 'configuration',
    title: 'Platform configuration',
    available: true,
    description:
      'Configure shared platform defaults and organization-wide settings.',
  },
  {
    id: 'integrations',
    label: 'Integrations and AI settings',
    icon: 'integrations',
    title: 'Integrations and AI settings',
    description:
      'Manage approved provider connections, AI model policy, usage, and governance.',
    available: true,
  },
  {
    id: 'releases',
    label: 'Feature and release controls',
    icon: 'features',
    title: 'Feature and release controls',
    description:
      'Control feature availability and coordinate platform release changes.',
    available: true,
  },
]

export default adminModules
