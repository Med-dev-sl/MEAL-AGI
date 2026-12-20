import { useEffect, useState } from 'react'

const defaultForm = {
  displayName: '',
  legalName: '',
  country: '',
  owner: { name: '', email: '' },
  operationalContact: { name: '', email: '' },
  planVersionId: '',
  primaryColor: '#43266B',
  accentColor: '#DF896C',
}

function makeInitialForm(organization) {
  if (!organization) return defaultForm
  const owner = organization.contacts.find((contact) => contact.type === 'owner')
  const operationalContact = organization.contacts.find(
    (contact) => contact.type === 'operational',
  )
  return {
    displayName: organization.displayName,
    legalName: organization.legalName ?? '',
    country: organization.country,
    owner: { name: owner?.name ?? '', email: owner?.email ?? '' },
    operationalContact: {
      name: operationalContact?.name ?? '',
      email: operationalContact?.email ?? '',
    },
    planVersionId: '',
    primaryColor: organization.primaryColor ?? '#43266B',
    accentColor: organization.accentColor ?? '#DF896C',
  }
}

async function getCsrfToken() {
  const response = await fetch('/api/auth/csrf', {
    credentials: 'same-origin',
    cache: 'no-store',
  })
  if (!response.ok) throw new Error('Could not start a secure organization update.')
  const result = await response.json()
  return result.csrfToken
}

async function responseError(response, fallback) {
  const result = await response.json()
  return result.error ?? fallback
}

function OrganizationForm({ organization, onCancel, onSaved }) {
  const [form, setForm] = useState(() => makeInitialForm(organization))
  const [logoFile, setLogoFile] = useState(null)
  const [logoPreview, setLogoPreview] = useState('')
  const [removeLogo, setRemoveLogo] = useState(false)
  const [logoError, setLogoError] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [plans, setPlans] = useState([])
  const [loadingPlans, setLoadingPlans] = useState(!organization)
  const activePlans = plans.filter(
    (plan) =>
      plan.status === 'active' &&
      plan.versionStatus === 'active' &&
      typeof plan.versionId === 'string',
  )

  useEffect(() => {
    if (organization) return undefined

    let active = true
    const controller = new AbortController()
    fetch('/api/v1/platform/plans', {
      credentials: 'same-origin',
      cache: 'no-store',
      signal: controller.signal,
    })
      .then(async (response) => {
        const result = await response.json()
        if (!response.ok) {
          throw new Error(result.error ?? 'Could not load active plans.')
        }
        if (active) setPlans(result.plans)
      })
      .catch((loadError) => {
        if (active && loadError.name !== 'AbortError') {
          setError(loadError.message || 'Could not load active plans.')
        }
      })
      .finally(() => {
        if (active) setLoadingPlans(false)
      })

    return () => {
      active = false
      controller.abort()
    }
  }, [organization])

  useEffect(
    () => () => {
      if (logoPreview) URL.revokeObjectURL(logoPreview)
    },
    [logoPreview],
  )

  function updateField(field, value) {
    setForm((current) => ({ ...current, [field]: value }))
  }

  function updateContact(contactType, field, value) {
    setForm((current) => ({
      ...current,
      [contactType]: { ...current[contactType], [field]: value },
    }))
  }

  function chooseLogo(event) {
    const file = event.target.files?.[0] ?? null
    setLogoError('')
    if (logoPreview) URL.revokeObjectURL(logoPreview)
    if (file && file.size > 2 * 1024 * 1024) {
      setLogoFile(null)
      setLogoPreview('')
      setLogoError('Choose an image that is 2 MB or smaller.')
      event.target.value = ''
      return
    }
    if (
      file &&
      !['image/png', 'image/jpeg', 'image/webp'].includes(file.type)
    ) {
      setLogoFile(null)
      setLogoPreview('')
      setLogoError('Choose a PNG, JPEG, or WebP image.')
      event.target.value = ''
      return
    }
    setLogoFile(file)
    setLogoPreview(file ? URL.createObjectURL(file) : '')
    if (file) setRemoveLogo(false)
  }

  async function submit(event) {
    event.preventDefault()
    setError('')
    setSaving(true)

    try {
      const csrfToken = await getCsrfToken()
      const { planVersionId, ...organizationDetails } = form
      const body = organization
        ? organizationDetails
        : { ...organizationDetails, planVersionId }
      const response = await fetch(
        organization
          ? `/api/v1/platform/organizations/${organization.id}`
          : '/api/v1/platform/organizations',
        {
          method: organization ? 'PATCH' : 'POST',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            'X-CSRF-Token': csrfToken,
          },
          body: JSON.stringify(body),
        },
      )
      if (!response.ok) {
        throw new Error(
          await responseError(response, 'Could not save this organization.'),
        )
      }

      const result = await response.json()
      const organizationId = organization?.id ?? result.organization.id
      let uploadError = ''

      if (logoFile) {
        const uploadResponse = await fetch(
          `/api/v1/platform/organizations/${organizationId}/logo`,
          {
            method: 'PUT',
            credentials: 'same-origin',
            headers: { 'X-CSRF-Token': csrfToken },
            body: (() => {
              const data = new FormData()
              data.append('logo', logoFile)
              return data
            })(),
          },
        )
        if (!uploadResponse.ok) {
          uploadError = await responseError(
            uploadResponse,
            'Logo upload failed.',
          )
        }
      } else if (removeLogo && organization?.hasLogo) {
        const removeResponse = await fetch(
          `/api/v1/platform/organizations/${organization.id}/logo`,
          {
            method: 'DELETE',
            credentials: 'same-origin',
            headers: { 'X-CSRF-Token': csrfToken },
          },
        )
        if (!removeResponse.ok) {
          uploadError = await responseError(
            removeResponse,
            'Logo removal failed.',
          )
        }
      }

      onSaved(organizationId, {
        logoError: uploadError,
        loginCredentials: organization ? null : result.loginCredentials,
      })
    } catch (submitError) {
      setError(submitError.message || 'Could not save this organization.')
    } finally {
      setSaving(false)
    }
  }

  const visibleLogo =
    logoPreview ||
    (organization?.hasLogo && !removeLogo
      ? `/api/v1/platform/organizations/${organization.id}/logo?v=${encodeURIComponent(organization.logoUpdatedAt ?? '')}`
      : '')

  return (
    <section aria-labelledby="org-form-title" className="org-form-card">
      <div className="org-form-heading">
        <div>
          <p className="admin-eyebrow">
            {organization ? 'Organization profile' : 'Workspace setup'}
          </p>
          <h2 id="org-form-title">
            {organization ? 'Edit organization' : 'Create organization'}
          </h2>
        </div>
        {organization && (
          <span className="org-form-tenant">Tenant ID · {organization.id}</span>
        )}
      </div>

      {!organization && (
        <p className="org-form-notice">
          The workspace and contact accounts are created together. Each new
          account receives a temporary password that must be changed at first
          sign-in; credentials are shown to you once after saving.
        </p>
      )}

      {error && <p className="org-error" role="alert">{error}</p>}

      <form className="org-form" onSubmit={submit}>
        <fieldset>
          <legend>Organization identity</legend>
          <div className="org-form-grid">
            <label>
              Organization display name
              <input
                autoComplete="organization"
                maxLength="120"
                onChange={(event) => updateField('displayName', event.target.value)}
                required
                value={form.displayName}
              />
            </label>
            <label>
              Registered / legal name <span className="org-optional">Optional</span>
              <input
                maxLength="160"
                onChange={(event) => updateField('legalName', event.target.value)}
                value={form.legalName}
              />
            </label>
            <label>
              Country or operating region
              <input
                autoComplete="country-name"
                maxLength="100"
                onChange={(event) => updateField('country', event.target.value)}
                required
                value={form.country}
              />
            </label>
            {organization && (
              <label>
                Workspace slug
                <input readOnly value={organization.slug} />
                <span className="org-field-help">Slug is immutable.</span>
              </label>
            )}
          </div>
        </fieldset>

        <fieldset>
          <legend>Initial contacts</legend>
          <div className="org-form-grid org-contact-grid">
            <div className="org-contact-fields">
              <h3>Workspace owner</h3>
              <label>
                Owner name
                <input
                  autoComplete="name"
                  maxLength="120"
                  onChange={(event) => updateContact('owner', 'name', event.target.value)}
                  required
                  value={form.owner.name}
                />
              </label>
              <label>
                Owner email
                <input
                  autoComplete="email"
                  maxLength="254"
                  onChange={(event) => updateContact('owner', 'email', event.target.value)}
                  required
                  type="email"
                  value={form.owner.email}
                />
              </label>
            </div>
            <div className="org-contact-fields">
              <h3>Operational contact</h3>
              <label>
                Contact name
                <input
                  maxLength="120"
                  onChange={(event) =>
                    updateContact('operationalContact', 'name', event.target.value)
                  }
                  required
                  value={form.operationalContact.name}
                />
              </label>
              <label>
                Contact email
                <input
                  maxLength="254"
                  onChange={(event) =>
                    updateContact('operationalContact', 'email', event.target.value)
                  }
                  required
                  type="email"
                  value={form.operationalContact.email}
                />
              </label>
            </div>
          </div>
        </fieldset>

        <fieldset>
          <legend>Plan and branding</legend>
          <div className="org-form-grid org-branding-grid">
            {organization ? (
              <label>
                Current plan
                <input readOnly value={organization.planName || 'Unassigned'} />
                <span className="org-field-help">
                  Change plan assignments in Plans and usage to keep changes dated and audited.
                </span>
              </label>
            ) : (
              <label>
                Initial plan
                <select
                  onChange={(event) => updateField('planVersionId', event.target.value)}
                  required
                  value={form.planVersionId}
                >
                  <option value="">
                    {loadingPlans ? 'Loading plans…' : 'Select an active plan'}
                  </option>
                  {activePlans.map((plan) => (
                    <option key={plan.versionId} value={plan.versionId}>
                      {plan.name} · version {plan.version}
                    </option>
                  ))}
                </select>
                <span className="org-field-help">
                  Organization access is based on this active plan version.
                  {activePlans.length === 0 && !loadingPlans
                    ? ' Create and activate plans in Plans and usage first.'
                    : ''}
                </span>
              </label>
            )}

            <div className="org-brand-controls">
              <ColorControl
                label="Primary brand color"
                onChange={(value) => updateField('primaryColor', value)}
                value={form.primaryColor}
              />
              <ColorControl
                label="Accent brand color"
                onChange={(value) => updateField('accentColor', value)}
                value={form.accentColor}
              />
            </div>

            <div className="org-logo-control">
              <label htmlFor="organization-logo">Organization logo</label>
              <input
                accept="image/png,image/jpeg,image/webp"
                id="organization-logo"
                onChange={chooseLogo}
                type="file"
              />
              <span className="org-field-help">
                PNG, JPEG, or WebP · 2 MB maximum. SVG files are not accepted.
              </span>
              {organization?.hasLogo && !logoFile && (
                <button
                  className="org-remove-logo"
                  onClick={() => setRemoveLogo((value) => !value)}
                  type="button"
                >
                  {removeLogo ? 'Keep current logo' : 'Remove current logo'}
                </button>
              )}
              {logoError && <span className="org-field-error">{logoError}</span>}
            </div>

            <div
              aria-label="Organization brand preview"
              className="org-brand-preview"
              style={{
                '--org-primary': form.primaryColor,
                '--org-accent': form.accentColor,
              }}
            >
              <span className="org-preview-caption">Brand preview</span>
              <span className="org-preview-logo">
                {visibleLogo ? (
                  <img
                    alt={`${form.displayName || 'Organization'} logo`}
                    src={visibleLogo}
                  />
                ) : (
                  <span>{form.displayName.trim().charAt(0).toUpperCase() || 'O'}</span>
                )}
              </span>
              <span className="org-preview-name">
                {form.displayName || 'Organization name'}
              </span>
              <span className="org-preview-accent" />
            </div>
          </div>
        </fieldset>

        <div className="org-form-actions">
          <button
            className="org-secondary-button"
            disabled={saving}
            onClick={onCancel}
            type="button"
          >
            Cancel
          </button>
          <button
            className="org-primary-button"
            disabled={saving || (!organization && (loadingPlans || activePlans.length === 0))}
            type="submit"
          >
            {saving
              ? 'Saving…'
              : organization
                ? 'Save organization'
                : 'Create workspace'}
          </button>
        </div>
      </form>
    </section>
  )
}

function ColorControl({ label, onChange, value }) {
  return (
    <label className="org-color-control">
      {label}
      <span className="org-color-inputs">
        <input
          aria-label={`${label} picker`}
          onChange={(event) => onChange(event.target.value.toUpperCase())}
          type="color"
          value={/^#[\da-f]{6}$/i.test(value) ? value : '#43266B'}
        />
        <input
          aria-label={`${label} hex value`}
          maxLength="7"
          onChange={(event) => onChange(event.target.value)}
          pattern="^#[0-9A-Fa-f]{6}$"
          required
          type="text"
          value={value}
        />
      </span>
    </label>
  )
}

export default OrganizationForm
