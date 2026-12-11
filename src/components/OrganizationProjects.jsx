import { useCallback, useEffect, useMemo, useState } from 'react'
import './OrganizationProjects.css'

const projectStatuses = ['draft', 'active', 'on_hold', 'completed', 'cancelled', 'archived']
const projectRoles = ['project_manager', 'meal_admin', 'field_officer', 'reviewer', 'read_only_viewer']
const emptyDetails = (country) => ({
  code: '',
  summary: '',
  description: '',
  country: country ?? '',
  timezone: '',
  locations: [],
  locationToBeConfirmed: false,
  sector: '',
  startDate: '',
  endDate: '',
  objectives: [],
  expectedOutcomes: [],
  donor: '',
  grantReference: '',
  grantStartDate: '',
  grantEndDate: '',
  reportingFrequency: '',
  lead: '',
  accountableManager: '',
  mealFocalPoint: '',
  targetPopulation: '',
  plannedParticipants: '',
  currency: '',
  budgetReference: '',
  language: '',
  administrativeHierarchy: [],
})

const titleByStatus = {
  draft: 'Draft',
  active: 'Active',
  on_hold: 'On hold',
  completed: 'Completed',
  cancelled: 'Cancelled',
  archived: 'Archived',
}

function apiPath(organizationId, suffix = '') {
  return `/api/v1/organization/workspaces/${encodeURIComponent(organizationId)}${suffix}`
}

async function request(path, options = {}) {
  const response = await fetch(path, {
    credentials: 'same-origin',
    cache: 'no-store',
    ...options,
  })
  let result
  try {
    result = await response.json()
  } catch {
    throw new Error('The workspace service returned an unreadable response.')
  }
  if (!response.ok) {
    const error = new Error(result.error ?? 'Could not complete the project request.')
    error.status = response.status
    error.requiresConfirmation = result.requiresConfirmation === true
    error.impact = result.impact
    throw error
  }
  return result
}

async function mutate(path, method, body) {
  const csrf = await request('/api/auth/csrf')
  return request(path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'X-CSRF-Token': csrf.csrfToken,
    },
    body: JSON.stringify(body),
  })
}

function splitLines(value) {
  return value.split('\n').map((line) => line.trim()).filter(Boolean)
}

function dateLabel(value) {
  if (!value) return 'Not set'
  const parsed = new Date(`${value}T00:00:00`)
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleDateString()
}

function projectNarrative(project) {
  const { details } = project
  return [
    `Project: ${project.title}`,
    details.summary && `Purpose: ${details.summary}`,
    details.description && `Description: ${details.description}`,
    details.objectives?.length && `Objectives:\n- ${details.objectives.join('\n- ')}`,
    details.expectedOutcomes?.length &&
      `Expected outcomes:\n- ${details.expectedOutcomes.join('\n- ')}`,
  ].filter(Boolean).join('\n\n')
}

function ProjectPage({ workspace, canManage }) {
  const [projects, setProjects] = useState([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [pageCount, setPageCount] = useState(0)
  const [statusCounts, setStatusCounts] = useState({})
  const [filters, setFilters] = useState({
    q: '',
    status: '',
    country: '',
    sector: '',
    manager: '',
    partner: '',
    startAfter: '',
    endBefore: '',
    sort: 'recent',
  })
  const [selectedId, setSelectedId] = useState('')
  const [profile, setProfile] = useState(null)
  const [members, setMembers] = useState([])
  const [availableMembers, setAvailableMembers] = useState([])
  const [partners, setPartners] = useState([])
  const [availablePartners, setAvailablePartners] = useState([])
  const [history, setHistory] = useState([])
  const [activeTab, setActiveTab] = useState('overview')
  const [editing, setEditing] = useState(false)
  const [creating, setCreating] = useState(false)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [managerMemberId, setManagerMemberId] = useState('')
  const [memberId, setMemberId] = useState('')
  const [memberRole, setMemberRole] = useState('field_officer')
  const [partnerId, setPartnerId] = useState('')
  const [statusTarget, setStatusTarget] = useState('')
  const [statusReason, setStatusReason] = useState('')
  const [statusImpact, setStatusImpact] = useState(null)
  const [allowNewSubmissions, setAllowNewSubmissions] = useState('')
  const [offlineDataConfirmed, setOfflineDataConfirmed] = useState(false)
  const [details, setDetails] = useState(() => emptyDetails(workspace.country))
  const projectPath = apiPath(workspace.id, '/projects')
  const canManageTeam = canManage || workspace.workspaceRole === 'meal_admin'
  const projectRole = profile?.projectRole
  const canEditProject = canManageTeam || projectRole === 'project_manager'

  const loadList = useCallback(async (nextPage = page) => {
    setLoading(true)
    setError('')
    try {
      const params = new URLSearchParams({
        ...Object.fromEntries(Object.entries(filters).filter(([, value]) => value)),
        page: String(nextPage),
        pageSize: '20',
      })
      const result = await request(`${projectPath}?${params}`)
      setProjects(result.projects)
      setPage(result.page)
      setPageCount(result.pageCount)
      setTotal(result.total)
      setStatusCounts(result.statusCounts)
      if (selectedId && !result.projects.some((project) => project.id === selectedId)) {
        setSelectedId('')
        setProfile(null)
      }
    } catch (loadError) {
      setError(loadError.message)
    } finally {
      setLoading(false)
    }
  }, [filters, page, projectPath, selectedId])

  const loadProfile = useCallback(async (projectId) => {
    setLoading(true)
    setError('')
    try {
      const base = `${projectPath}/${encodeURIComponent(projectId)}`
      const results = await Promise.all([
        request(base),
        request(`${base}/members`),
        request(`${base}/partners`),
        request(`${base}/history`),
      ])
      setProfile(results[0])
      setMembers(results[1].members)
      setAvailableMembers(results[1].availableMembers)
      setPartners(results[2].partners)
      setAvailablePartners(results[2].availablePartners)
      setHistory(results[3].events)
    } catch (loadError) {
      setError(loadError.message)
      setProfile(null)
    } finally {
      setLoading(false)
    }
  }, [projectPath])

  useEffect(() => {
    if (!canManageTeam) return undefined
    let active = true
    request(apiPath(workspace.id, '/members'))
      .then((result) => {
        if (active) setAvailableMembers(result.members)
      })
      .catch((loadError) => {
        if (active) setError(loadError.message)
      })
    return () => { active = false }
  }, [canManageTeam, workspace.id])

  useEffect(() => {
    const timer = window.setTimeout(() => loadList(1), 0)
    return () => window.clearTimeout(timer)
  }, [loadList])

  useEffect(() => {
    if (!selectedId) return undefined
    const timer = window.setTimeout(() => loadProfile(selectedId), 0)
    return () => window.clearTimeout(timer)
  }, [loadProfile, selectedId])

  async function startCreate() {
    let activeMembers = availableMembers
    if (!activeMembers.length && canManageTeam) {
      try {
        const result = await request(apiPath(workspace.id, '/members'))
        activeMembers = result.members
        setAvailableMembers(activeMembers)
      } catch (loadError) {
        setError(loadError.message)
        return
      }
    }
    if (!activeMembers.length) {
      setError('Add an existing NGO workspace account before assigning a project manager.')
      return
    }
    setSelectedId('')
    setProfile(null)
    setDetails(emptyDetails(workspace.country))
    setManagerMemberId(activeMembers[0]?.id ?? '')
    setCreating(true)
    setEditing(false)
    setActiveTab('overview')
    setError('')
    setNotice('')
  }

  function startEdit() {
    if (!profile?.project) return
    const { project } = profile
    setDetails({
      ...emptyDetails(workspace.country),
      ...project.details,
      locations: project.locations.map((location) => ({
        ...location,
        adminHierarchy: Array.isArray(location.adminHierarchy)
          ? location.adminHierarchy
          : [],
      })),
      plannedParticipants: project.details.plannedParticipants ?? '',
      budgetReference: project.details.budgetReference ?? '',
    })
    setEditing(true)
    setError('')
    setNotice('')
  }

  function updateField(key, value) {
    setDetails((current) => ({ ...current, [key]: value }))
  }

  function updateLocation(index, key, value) {
    setDetails((current) => ({
      ...current,
      locations: current.locations.map((location, locationIndex) =>
        locationIndex === index
          ? { ...location, [key]: value }
          : key === 'isPrimary' && value === true
            ? { ...location, isPrimary: false }
            : location,
      ),
    }))
  }

  function addLocation() {
    setDetails((current) => ({
      ...current,
      locations: [
        ...current.locations,
        {
          label: '',
          country: current.country,
          adminHierarchy: [],
          latitude: '',
          longitude: '',
          precision: 'approximate',
          sourceProvider: 'manual',
          isPrimary: current.locations.length === 0,
        },
      ],
    }))
  }

  function removeLocation(index) {
    setDetails((current) => {
      const locations = current.locations.filter((_, itemIndex) => itemIndex !== index)
      if (locations.length && !locations.some((location) => location.isPrimary)) {
        locations[0].isPrimary = true
      }
      return { ...current, locations }
    })
  }

  async function saveProject(event) {
    event.preventDefault()
    if (!managerMemberId && creating) {
      setError('Choose an active workspace member as the accountable project manager.')
      return
    }
    setSaving(true)
    setError('')
    setNotice('')
    const {
      name: projectTitle,
      codeCorrectionReason,
      ...projectDetails
    } = details
    const normalizedDetails = {
      ...projectDetails,
      objectives: Array.isArray(details.objectives) ? details.objectives : splitLines(details.objectives ?? ''),
      expectedOutcomes: Array.isArray(details.expectedOutcomes) ? details.expectedOutcomes : splitLines(details.expectedOutcomes ?? ''),
      administrativeHierarchy: Array.isArray(details.administrativeHierarchy)
        ? details.administrativeHierarchy
        : splitLines(details.administrativeHierarchy ?? ''),
      locations: details.locations.map((location) => ({
        ...location,
        latitude: location.latitude === '' ? null : Number(location.latitude),
        longitude: location.longitude === '' ? null : Number(location.longitude),
        adminHierarchy: Array.isArray(location.adminHierarchy)
          ? location.adminHierarchy
          : splitLines(location.adminHierarchy ?? ''),
      })),
      plannedParticipants: details.plannedParticipants === '' ? null : Number(details.plannedParticipants),
      budgetReference: details.budgetReference === '' ? null : Number(details.budgetReference),
    }
    try {
      if (creating) {
        const result = await mutate(apiPath(workspace.id, '/records/projects'), 'POST', {
          title: projectTitle,
          status: 'draft',
          managerMemberId,
          details: normalizedDetails,
        })
        setSelectedId(result.record.id)
        setCreating(false)
        setNotice('Project draft created and its accountable manager assigned.')
      } else {
        const result = await mutate(`${projectPath}/${encodeURIComponent(profile.project.id)}`, 'PATCH', {
          title: projectTitle ?? profile.project.title,
          expectedUpdatedAt: profile.project.updatedAt,
          codeCorrectionReason: codeCorrectionReason ?? '',
          details: normalizedDetails,
        })
        setProfile((current) => ({
          ...current,
          project: { ...result.project, locations: normalizedDetails.locations },
        }))
        setEditing(false)
        setNotice('Project details saved.')
      }
      await loadList(1)
    } catch (saveError) {
      setError(saveError.message)
    } finally {
      setSaving(false)
    }
  }

  async function assignMember(event) {
    event.preventDefault()
    if (!memberId) return
    setSaving(true)
    setError('')
    try {
      await mutate(`${projectPath}/${encodeURIComponent(selectedId)}/members`, 'POST', {
        memberId,
        projectRole: memberRole,
      })
      await loadProfile(selectedId)
      setNotice('Project team assignment saved.')
    } catch (assignError) {
      setError(assignError.message)
    } finally {
      setSaving(false)
    }
  }

  async function revokeMember(assignmentId) {
    setSaving(true)
    setError('')
    try {
      await mutate(`${projectPath}/${encodeURIComponent(selectedId)}/members/${encodeURIComponent(assignmentId)}`, 'DELETE')
      await loadProfile(selectedId)
      setNotice('Project assignment revoked. Historical project records are retained.')
    } catch (revokeError) {
      setError(revokeError.message)
    } finally {
      setSaving(false)
    }
  }

  async function assignPartner(event) {
    event.preventDefault()
    if (!partnerId) return
    setSaving(true)
    setError('')
    try {
      await mutate(`${projectPath}/${encodeURIComponent(selectedId)}/partners`, 'POST', { partnerId })
      await loadProfile(selectedId)
      setNotice('Partner assigned to the project.')
    } catch (assignError) {
      setError(assignError.message)
    } finally {
      setSaving(false)
    }
  }

  async function revokePartner(assignmentId) {
    setSaving(true)
    setError('')
    try {
      await mutate(`${projectPath}/${encodeURIComponent(selectedId)}/partners/${encodeURIComponent(assignmentId)}`, 'DELETE')
      await loadProfile(selectedId)
      setNotice('Partner project assignment revoked.')
    } catch (revokeError) {
      setError(revokeError.message)
    } finally {
      setSaving(false)
    }
  }

  async function changeStatus(event, confirmImpact = false) {
    event?.preventDefault()
    if (!statusTarget) return
    setSaving(true)
    setError('')
    try {
      await mutate(`${projectPath}/${encodeURIComponent(selectedId)}/status`, 'POST', {
        status: statusTarget,
        reason: statusReason,
        confirmImpact,
        allowNewSubmissions: allowNewSubmissions === ''
          ? undefined
          : allowNewSubmissions === 'true',
        confirmNoPendingOfflineData: offlineDataConfirmed,
      })
      setStatusTarget('')
      setStatusReason('')
      setStatusImpact(null)
      setAllowNewSubmissions('')
      setOfflineDataConfirmed(false)
      await Promise.all([loadProfile(selectedId), loadList(page)])
      setNotice(`Project status changed to ${titleByStatus[statusTarget]}.`)
    } catch (statusError) {
      if (statusError.requiresConfirmation) {
        setStatusImpact(statusError.impact)
      } else {
        setError(statusError.message)
      }
    } finally {
      setSaving(false)
    }
  }

  const countryOptions = useMemo(
    () => [...new Set(projects.map((project) => project.details.country).filter(Boolean))].sort(),
    [projects],
  )

  return (
    <section className="ngo-projects">
      <header className="ngo-projects-header">
        <div>
          <p className="ngo-eyebrow">ORGANIZATION WORKSPACE</p>
          <h1>Projects</h1>
          <p>Set up projects and coordinate their teams, locations, and MEAL activity.</p>
        </div>
      </header>

      {error && <p className="ngo-inline-error" role="alert">{error}</p>}
      {notice && <p className="ngo-module-notice" role="status">{notice}</p>}

      {creating || editing ? (
        <ProjectForm
          details={details}
          editing={editing}
          managerMemberId={managerMemberId}
          members={availableMembers}
          onCancel={() => { setCreating(false); setEditing(false) }}
          onChange={updateField}
          onLocationAdd={addLocation}
          onLocationChange={updateLocation}
          onLocationRemove={removeLocation}
          onManagerChange={setManagerMemberId}
          onSubmit={saveProject}
          project={profile?.project}
          saving={saving}
          canCorrectCode={canManage}
        />
      ) : profile ? (
        <ProjectProfile
          profile={profile}
          workspace={workspace}
          activeTab={activeTab}
          canEdit={canEditProject}
          canManageTeam={canManageTeam}
          members={members}
          availableMembers={availableMembers}
          partners={partners}
          availablePartners={availablePartners}
          history={history}
          memberId={memberId}
          memberRole={memberRole}
          partnerId={partnerId}
          statusTarget={statusTarget}
          statusReason={statusReason}
          statusImpact={statusImpact}
          saving={saving}
          onBack={() => { setProfile(null); setSelectedId(''); setActiveTab('overview') }}
          onEdit={startEdit}
          onTabChange={setActiveTab}
          onMemberIdChange={setMemberId}
          onMemberRoleChange={setMemberRole}
          onAssignMember={assignMember}
          onRevokeMember={revokeMember}
          onPartnerIdChange={setPartnerId}
          onAssignPartner={assignPartner}
          onRevokePartner={revokePartner}
          onStatusChange={(value) => {
            setStatusTarget(value)
            setStatusImpact(null)
            setStatusReason('')
            setOfflineDataConfirmed(false)
            setAllowNewSubmissions('')
          }}
          onStatusReasonChange={setStatusReason}
          allowNewSubmissions={allowNewSubmissions}
          offlineDataConfirmed={offlineDataConfirmed}
          onAllowNewSubmissionsChange={setAllowNewSubmissions}
          onOfflineDataConfirmedChange={setOfflineDataConfirmed}
          onStatusSubmit={changeStatus}
          onStatusCancel={() => { setStatusTarget(''); setStatusImpact(null); setOfflineDataConfirmed(false); setAllowNewSubmissions('') }}
        />
      ) : (
        <div className="ngo-project-list">
          <div className="ngo-project-status-counts" aria-label="Project counts by status">
            {projectStatuses.map((status) => (
              <button
                aria-pressed={filters.status === status}
                className={filters.status === status ? 'is-selected' : ''}
                key={status}
                onClick={() => { setFilters((current) => ({ ...current, status: current.status === status ? '' : status })); setPage(1) }}
                type="button"
              >
                <strong>{statusCounts[status] ?? 0}</strong><span>{titleByStatus[status]}</span>
              </button>
            ))}
          </div>
          <div className="ngo-project-filters">
            <label>Search projects<input onChange={(event) => { setFilters((current) => ({ ...current, q: event.target.value })); setPage(1) }} placeholder="Name, code, grant, or location" value={filters.q} /></label>
            <label>Country/location
              <select onChange={(event) => { setFilters((current) => ({ ...current, country: event.target.value })); setPage(1) }} value={filters.country}>
                <option value="">All countries</option>
                {countryOptions.map((country) => <option key={country} value={country}>{country}</option>)}
              </select>
            </label>
            <label>Sector<input onChange={(event) => { setFilters((current) => ({ ...current, sector: event.target.value })); setPage(1) }} placeholder="e.g. Health, education" value={filters.sector} /></label>
            <label>Manager email<input onChange={(event) => { setFilters((current) => ({ ...current, manager: event.target.value })); setPage(1) }} placeholder="name@example.org" value={filters.manager} /></label>
            <label>Partner name<input onChange={(event) => { setFilters((current) => ({ ...current, partner: event.target.value })); setPage(1) }} placeholder="Organization name" value={filters.partner} /></label>
            <label>Starts after<input onChange={(event) => { setFilters((current) => ({ ...current, startAfter: event.target.value })); setPage(1) }} title="Show projects starting on or after this date" type="date" value={filters.startAfter} /><small className="ngo-project-input-hint">Filter projects from this date onward.</small></label>
            <label>Ends before<input onChange={(event) => { setFilters((current) => ({ ...current, endBefore: event.target.value })); setPage(1) }} title="Show projects ending on or before this date" type="date" value={filters.endBefore} /><small className="ngo-project-input-hint">Filter projects through this date.</small></label>
            <label>Sort by
              <select onChange={(event) => setFilters((current) => ({ ...current, sort: event.target.value }))} value={filters.sort}>
                <option value="recent">Recent activity</option><option value="name">Name</option>
                <option value="start_date">Start date</option><option value="end_date">End date</option>
                <option value="status">Status</option>
              </select>
            </label>
          </div>
          <div className="ngo-project-list-heading">
            <strong>{total} project{total === 1 ? '' : 's'}</strong>
            {canManage && <button className="ngo-module-primary" onClick={startCreate} type="button">+ New project</button>}
          </div>
          {loading ? <p role="status">Loading projects…</p> : projects.length ? (
            <div className="ngo-project-table" role="list">
              {projects.map((project) => (
                <button className="ngo-project-row" key={project.id} onClick={() => setSelectedId(project.id)} role="listitem" type="button">
                  <span className="ngo-project-code">{project.details.code}</span>
                  <span className="ngo-project-name"><strong>{project.title}</strong><small>{project.details.locations?.map((location) => location.label).join(', ') || project.details.location || project.details.country}</small></span>
                  <span>{dateLabel(project.details.startDate)} – {dateLabel(project.details.endDate)}</span>
                  <span>{project.details.accountableManager}</span>
                  <span className={`ngo-module-status is-${project.status}`}>{titleByStatus[project.status] ?? project.status}</span>
                  <span>{project.partnerCount} partner{project.partnerCount === 1 ? '' : 's'}</span>
                  <span aria-hidden="true">→</span>
                </button>
              ))}
            </div>
          ) : <div className="ngo-module-card ngo-module-empty"><strong>No projects found</strong><span>{canManage ? 'Create a project to start organizing your programs.' : 'No projects match your access and current filters.'}</span></div>}
          {pageCount > 1 && (
            <nav aria-label="Project pages" className="ngo-project-pagination">
              <button className="ngo-module-secondary" disabled={page <= 1} onClick={() => loadList(page - 1)} type="button">Previous</button>
              <span>Page {page} of {pageCount}</span>
              <button className="ngo-module-secondary" disabled={page >= pageCount} onClick={() => loadList(page + 1)} type="button">Next</button>
            </nav>
          )}
        </div>
      )}
    </section>
  )
}

function ProjectForm({
  details,
  editing,
  managerMemberId,
  members,
  onCancel,
  onChange,
  onLocationAdd,
  onLocationChange,
  onLocationRemove,
  onManagerChange,
  onSubmit,
  project,
  saving,
  canCorrectCode,
}) {
  const setLines = (key, value) => onChange(key, splitLines(value))
  const showCorrection = canCorrectCode && project && project.status !== 'draft'
  return (
    <form className="ngo-module-card ngo-module-form ngo-project-form" onSubmit={onSubmit}>
      <div className="ngo-project-form-heading">
        <div><p className="ngo-eyebrow">{editing ? 'PROJECT SETTINGS' : 'PROJECT SETUP'}</p><h2>{editing ? `Edit ${project?.title}` : 'Create a project draft'}</h2></div>
        {!editing && <p>New projects are private drafts until a project manager is assigned and an authorized user activates them.</p>}
      </div>
      <div className="ngo-project-form-grid">
        <label>Project title<input maxLength="160" name="name" onChange={(event) => onChange('name', event.target.value)} placeholder="e.g. Community WASH Improvement Project" required value={details.name ?? project?.title ?? ''} /></label>
        <label>Project code<input maxLength="40" onChange={(event) => onChange('code', event.target.value.toUpperCase())} pattern="[A-Z0-9][A-Z0-9_-]{1,39}" placeholder="e.g. WASH-2026-01" required title="Use 2-40 uppercase letters, numbers, hyphens, or underscores." value={details.code ?? ''} /></label>
        <label>Country<input maxLength="100" onChange={(event) => onChange('country', event.target.value)} placeholder="e.g. Kenya" required value={details.country ?? ''} /></label>
        <label>Sector/theme<input maxLength="120" onChange={(event) => onChange('sector', event.target.value)} placeholder="e.g. Health, education, WASH" value={details.sector ?? ''} /></label>
        <label>Planned start date<input onChange={(event) => onChange('startDate', event.target.value)} required title="Choose the date project activities are planned to begin." type="date" value={details.startDate ?? ''} /><small className="ngo-project-input-hint">When project activities are expected to begin.</small></label>
        <label>Planned end date<input onChange={(event) => onChange('endDate', event.target.value)} title="Optional. Must be later than the planned start date." type="date" value={details.endDate ?? ''} /><small className="ngo-project-input-hint">Optional; must be after the start date.</small></label>
        {!editing && (
          <label>Accountable project manager
            <select onChange={(event) => {
              onManagerChange(event.target.value)
              const selected = members.find((member) => member.id === event.target.value)
              if (selected) onChange('accountableManager', selected.name)
            }} required title="This active workspace member will be assigned as the project's manager." value={managerMemberId}>
              <option value="">Choose the accountable manager</option>
              {members.map((member) => <option key={member.id} value={member.id}>{member.name} · {member.email}</option>)}
            </select>
          </label>
        )}
        <label>Project lead<input maxLength="120" onChange={(event) => onChange('lead', event.target.value)} placeholder="Name or role responsible for delivery" value={details.lead ?? ''} /></label>
        <label>MEAL focal point<input maxLength="160" onChange={(event) => onChange('mealFocalPoint', event.target.value)} placeholder="Name or role responsible for MEAL" value={details.mealFocalPoint ?? ''} /></label>
        <label>Project time zone<input maxLength="80" onChange={(event) => onChange('timezone', event.target.value)} placeholder="e.g. Africa/Nairobi" value={details.timezone ?? ''} /></label>
        <label>Project language<input maxLength="35" onChange={(event) => onChange('language', event.target.value)} placeholder="e.g. English, Swahili" value={details.language ?? ''} /></label>
        <label>Reporting frequency<input maxLength="80" onChange={(event) => onChange('reportingFrequency', event.target.value)} placeholder="Monthly, quarterly…" value={details.reportingFrequency ?? ''} /></label>
        <label>Target population (aggregate only)<input maxLength="1000" onChange={(event) => onChange('targetPopulation', event.target.value)} placeholder="e.g. Rural households in flood-prone areas; no names" value={details.targetPopulation ?? ''} /></label>
        <label>Planned participant count<input min="0" onChange={(event) => onChange('plannedParticipants', event.target.value)} placeholder="e.g. 1200" step="1" title="Enter an aggregate whole-number target, not individual records." type="number" value={details.plannedParticipants ?? ''} /></label>
        <label>Donor or funder<input maxLength="160" onChange={(event) => onChange('donor', event.target.value)} placeholder="e.g. UNICEF" value={details.donor ?? ''} /></label>
        <label>Grant/award reference<input maxLength="120" onChange={(event) => onChange('grantReference', event.target.value)} placeholder="e.g. GRANT-2026-014" value={details.grantReference ?? ''} /></label>
        <label>Grant period start<input onChange={(event) => onChange('grantStartDate', event.target.value)} title="Optional start date for the grant or award period." type="date" value={details.grantStartDate ?? ''} /><small className="ngo-project-input-hint">Optional start date from the award.</small></label>
        <label>Grant period end<input onChange={(event) => onChange('grantEndDate', event.target.value)} title="Optional end date for the grant or award period." type="date" value={details.grantEndDate ?? ''} /><small className="ngo-project-input-hint">Optional end date from the award.</small></label>
        <label>Budget reference total (not a ledger)<input min="0" onChange={(event) => onChange('budgetReference', event.target.value)} placeholder="e.g. 250000" step="any" title="Enter a planning reference only; this is not a financial ledger." type="number" value={details.budgetReference ?? ''} /></label>
        <label>Currency code<input maxLength="3" onChange={(event) => onChange('currency', event.target.value.toUpperCase())} pattern="[A-Za-z]{3}" placeholder="e.g. USD" title="Enter a three-letter currency code." value={details.currency ?? ''} /></label>
      </div>
      <label>Project summary / purpose<textarea maxLength="4000" onChange={(event) => onChange('summary', event.target.value)} placeholder="Describe the need, purpose, and change this project aims to achieve." required rows="3" value={details.summary ?? ''} /></label>
      <label>Additional project description<textarea maxLength="4000" onChange={(event) => onChange('description', event.target.value)} placeholder="Add context, approach, or implementation details. Do not include beneficiary names or sensitive personal data." rows="3" value={details.description ?? ''} /></label>
      <label>Objectives (one per line)<textarea onChange={(event) => setLines('objectives', event.target.value)} placeholder={'Improve access to safe water\nStrengthen community-led maintenance'} rows="3" value={(details.objectives ?? []).join('\n')} /></label>
      <label>Expected results/outcomes (one per line)<textarea onChange={(event) => setLines('expectedOutcomes', event.target.value)} placeholder={'Households use safer water sources\nLocal committees maintain water points'} rows="3" value={(details.expectedOutcomes ?? []).join('\n')} /></label>
      <label>Administrative location hierarchy (one per line)<textarea onChange={(event) => setLines('administrativeHierarchy', event.target.value)} placeholder={'County\nDistrict\nWard'} rows="2" value={(details.administrativeHierarchy ?? []).join('\n')} /></label>
      <fieldset className="ngo-project-locations">
        <legend>Operating locations</legend>
        <p>Enter location details or coordinates manually. Map search is unavailable until an approved map provider is configured. Do not enter beneficiary details.</p>
        {details.locations?.map((location, index) => (
          <div className="ngo-project-location-card" key={location.id ?? index}>
            <div className="ngo-project-form-grid">
              <label>Location label<input maxLength="200" onChange={(event) => onLocationChange(index, 'label', event.target.value)} placeholder="e.g. North district project area" required value={location.label ?? ''} /></label>
              <label>Country<input maxLength="100" onChange={(event) => onLocationChange(index, 'country', event.target.value)} placeholder="e.g. Kenya" required value={location.country ?? details.country ?? ''} /></label>
              <label>Latitude<input max="90" min="-90" onChange={(event) => onLocationChange(index, 'latitude', event.target.value)} placeholder="e.g. -1.2864" step="any" title="Optional decimal degrees from -90 to 90." type="number" value={location.latitude ?? ''} /></label>
              <label>Longitude<input max="180" min="-180" onChange={(event) => onLocationChange(index, 'longitude', event.target.value)} placeholder="e.g. 36.8172" step="any" title="Optional decimal degrees from -180 to 180." type="number" value={location.longitude ?? ''} /></label>
              <label>Precision<select onChange={(event) => onLocationChange(index, 'precision', event.target.value)} title="Choose exact only when coordinates identify the precise location." value={location.precision ?? 'approximate'}><option value="approximate">Approximate</option><option value="exact">Exact</option></select></label>
              <label className="ngo-module-checkbox"><input checked={location.isPrimary === true} onChange={(event) => onLocationChange(index, 'isPrimary', event.target.checked)} title="Mark the main operating location for this project." type="checkbox" />Primary location</label>
            </div>
            {location.sourceProvider && <small>Source: {location.sourceProvider}</small>}
            <button className="ngo-module-secondary" onClick={() => onLocationRemove(index)} type="button">Remove location</button>
          </div>
        ))}
        <label className="ngo-module-checkbox"><input checked={details.locationToBeConfirmed === true} onChange={(event) => onChange('locationToBeConfirmed', event.target.checked)} title="Use this when the project location has not been decided yet." type="checkbox" />Location to be confirmed</label>
        <button className="ngo-module-secondary" onClick={onLocationAdd} type="button">+ Add location</button>
      </fieldset>
      {showCorrection && (
        <label>Project code correction reason (required only when changing code)<textarea maxLength="500" onChange={(event) => onChange('codeCorrectionReason', event.target.value)} placeholder="Explain why the code needs correction (5-500 characters)." rows="2" value={details.codeCorrectionReason ?? ''} /></label>
      )}
      <div className="ngo-module-toolbar">
        <button className="ngo-module-primary" disabled={saving} type="submit">{saving ? 'Saving…' : editing ? 'Save project changes' : 'Create project draft'}</button>
        <button className="ngo-module-secondary" disabled={saving} onClick={onCancel} type="button">Cancel</button>
      </div>
    </form>
  )
}

function ProjectProfile({
  profile,
  workspace,
  activeTab,
  canEdit,
  canManageTeam,
  members,
  availableMembers,
  partners,
  availablePartners,
  history,
  memberId,
  memberRole,
  partnerId,
  statusTarget,
  statusReason,
  statusImpact,
  allowNewSubmissions,
  offlineDataConfirmed,
  saving,
  onBack,
  onEdit,
  onTabChange,
  onMemberIdChange,
  onMemberRoleChange,
  onAssignMember,
  onRevokeMember,
  onPartnerIdChange,
  onAssignPartner,
  onRevokePartner,
  onStatusChange,
  onStatusReasonChange,
  onAllowNewSubmissionsChange,
  onOfflineDataConfirmedChange,
  onStatusSubmit,
  onStatusCancel,
}) {
  const { project, summary } = profile
  const tabs = [
    ['overview', 'Overview'],
    ['results', 'Results & indicators'],
    ['forms', 'Forms & submissions'],
    ['feedback', 'Feedback'],
    ['learning', 'Learning & actions'],
    ['team', 'Team & partners'],
    ['history', 'Settings & history'],
  ]
  const canUseAi =
    workspace.contactType === 'owner' &&
    workspace.entitlements?.ai_assisted_draft_briefs === true
  if (canUseAi) tabs.push(['ai', 'AI drafts'])
  const projectStatus = project.status
  const allowedNext = {
    draft: ['active', 'cancelled', 'archived'],
    active: ['on_hold', 'completed', 'cancelled'],
    on_hold: ['active', 'completed', 'cancelled'],
    completed: ['active', 'archived'],
    cancelled: ['archived'],
    archived: ['active'],
  }[projectStatus] ?? []
  return (
    <div className="ngo-project-profile">
      <button className="ngo-project-back" onClick={onBack} type="button">← All projects</button>
      <header className="ngo-project-profile-header">
        <div>
          <p className="ngo-eyebrow">{project.details.code} · {project.details.country}</p>
          <h2>{project.title}</h2>
          <p>{project.details.summary}</p>
          <span className={`ngo-module-status is-${project.status}`}>{titleByStatus[project.status]}</span>
        </div>
        <div className="ngo-module-toolbar">
          {canEdit && !['archived', 'completed', 'cancelled'].includes(project.status) && <button className="ngo-module-secondary" onClick={onEdit} type="button">Edit project</button>}
          {canEdit && allowedNext.length > 0 && (
            <label className="ngo-project-status-select">Change status
              <select onChange={(event) => onStatusChange(event.target.value)} value={statusTarget}>
                <option value="">Choose a project status</option>
                {allowedNext.map((status) => <option key={status} value={status}>{titleByStatus[status]}</option>)}
              </select>
            </label>
          )}
        </div>
      </header>
      {statusTarget && (
        <form className="ngo-module-card ngo-project-status-form" onSubmit={(event) => onStatusSubmit(event, Boolean(statusImpact))}>
          <strong>Change status to {titleByStatus[statusTarget]}</strong>
          {['on_hold', 'completed', 'cancelled', 'archived'].includes(statusTarget) ||
            (statusTarget === 'active' && project.status === 'archived') ? (
            <label>Reason<textarea maxLength="1000" minLength="5" onChange={(event) => onStatusReasonChange(event.target.value)} placeholder="Explain why this status change is needed (5-1000 characters)." required rows="2" value={statusReason} /></label>
          ) : null}
          {['on_hold', 'completed'].includes(statusTarget) && (
            <label>Accept new project submissions?
              <select onChange={(event) => onAllowNewSubmissionsChange(event.target.value)} required value={allowNewSubmissions}>
                <option value="">Choose whether new submissions remain open</option>
                <option value="false">No, stop new submissions</option>
                <option value="true">Yes, allow closeout/pause submissions</option>
              </select>
            </label>
          )}
          {statusImpact && (
            <div className="ngo-project-impact" role="alert">
              <strong>Review linked activity before confirming:</strong>
              <span>{statusImpact.publishedForms} published forms</span>
              <span>{statusImpact.pendingSubmissions} pending submissions</span>
              <span>{statusImpact.openActions} open actions</span>
              <p>Confirm field-device data is synchronized. This workspace cannot inspect offline queues; changing status does not delete stored records.</p>
            </div>
          )}
          {['on_hold', 'completed', 'cancelled', 'archived'].includes(statusTarget) && (
            <label className="ngo-module-checkbox ngo-project-offline-confirm">
              <input checked={offlineDataConfirmed} onChange={(event) => onOfflineDataConfirmedChange(event.target.checked)} required type="checkbox" />
              I have checked that field-device data is synchronized. This workspace cannot inspect offline queues.
            </label>
          )}
          <div className="ngo-module-toolbar">
            <button className="ngo-module-primary" disabled={saving} type="submit">{statusImpact ? 'Confirm status change' : 'Continue'}</button>
            <button className="ngo-module-secondary" onClick={onStatusCancel} type="button">Cancel</button>
          </div>
        </form>
      )}
      <nav aria-label="Project profile sections" className="ngo-module-tabs">
        {tabs.map(([value, label]) => <button aria-pressed={activeTab === value} className={activeTab === value ? 'is-selected' : ''} key={value} onClick={() => onTabChange(value)} type="button">{label}</button>)}
      </nav>

      {activeTab === 'overview' && (
        <>
          <div className="ngo-project-summary-grid">
            <article><span>Project dates</span><strong>{dateLabel(project.details.startDate)} – {dateLabel(project.details.endDate)}</strong></article>
            <article><span>Accountable manager</span><strong>{project.details.accountableManager}</strong></article>
            <article><span>Locations</span><strong>{project.locations.length || (project.details.locationToBeConfirmed ? 'To be confirmed' : 'Not set')}</strong></article>
            <article><span>Team assignments</span><strong>{members.length}</strong></article>
            <article><span>Assigned partners</span><strong>{partners.length}</strong></article>
            <article><span>Indicators</span><strong>{countFor(summary, 'indicators')}</strong></article>
            <article><span>Submissions</span><strong>{countFor(summary, 'submissions')}</strong></article>
            <article><span>Open actions</span><strong>{countFor(summary, 'actions', ['open', 'in_progress', 'blocked'])}</strong></article>
          </div>
          <div className="ngo-project-profile-columns">
            <section className="ngo-module-card"><h3>Purpose and results</h3><p>{project.details.description || project.details.summary}</p><h4>Objectives</h4><TextList items={project.details.objectives} empty="No objectives added." /><h4>Expected outcomes</h4><TextList items={project.details.expectedOutcomes} empty="No expected outcomes added." /></section>
            <section className="ngo-module-card"><h3>Operating locations</h3>{project.locations.length ? <ul className="ngo-project-locations-list">{project.locations.map((location) => <li key={location.id}><strong>{location.label}{location.isPrimary ? ' · Primary' : ''}</strong><span>{[...(location.adminHierarchy ?? []), location.country].filter(Boolean).join(', ')}</span><small>{location.latitude !== null ? `${location.latitude}, ${location.longitude} · ${location.precision}` : `Coordinates not stored · ${location.precision}`}</small><small>Location source: {location.sourceProvider}</small></li>)}</ul> : <p>{project.details.locationToBeConfirmed ? 'Location to be confirmed.' : 'No locations recorded.'}</p>}<p className="ngo-project-map-note">Map and place search are deferred until an approved provider is configured. Manual text and coordinate entry remains available.</p></section>
          </div>
        </>
      )}
      {activeTab === 'results' && (
        <div className="ngo-project-profile-columns">
          <section className="ngo-module-card"><h3>Project objectives</h3><TextList items={project.details.objectives} empty="No project objectives yet." /><h3>Expected outcomes</h3><TextList items={project.details.expectedOutcomes} empty="No outcomes defined yet." /></section>
          <section className="ngo-module-card"><h3>Linked indicators</h3><p>{countFor(summary, 'indicators')} indicator records are linked to this project.</p><a className="ngo-module-secondary" href="/workspace">Open Indicators module</a></section>
        </div>
      )}
      {activeTab === 'forms' && (
        <div className="ngo-project-summary-grid">
          <article><span>Forms assigned by project link</span><strong>{countFor(summary, 'forms')}</strong></article>
          <article><span>Total submissions</span><strong>{countFor(summary, 'submissions')}</strong></article>
          <article><span>Pending review</span><strong>{countFor(summary, 'submissions', ['needs_review', 'submitted'])}</strong></article>
          <article><span>Flagged</span><strong>{countFor(summary, 'submissions', ['flagged'])}</strong></article>
        </div>
      )}
      {activeTab === 'feedback' && (
        <section className="ngo-module-card"><h3>Feedback overview</h3><p>Only status totals are shown here. Feedback messages and confidential safeguarding information are not included in this project summary.</p><div className="ngo-project-summary-grid"><article><span>Open</span><strong>{countFor(summary, 'feedback', ['open'])}</strong></article><article><span>In review</span><strong>{countFor(summary, 'feedback', ['in_review'])}</strong></article><article><span>Resolved</span><strong>{countFor(summary, 'feedback', ['resolved'])}</strong></article></div></section>
      )}
      {activeTab === 'learning' && (
        <div className="ngo-project-summary-grid"><article><span>Learning reviews</span><strong>{countFor(summary, 'learning_reviews')}</strong></article><article><span>Open actions</span><strong>{countFor(summary, 'actions', ['open', 'in_progress', 'blocked'])}</strong></article><article><span>Overdue action dates</span><strong>See actions module</strong></article></div>
      )}
      {activeTab === 'team' && (
        <div className="ngo-project-profile-columns">
          <section className="ngo-module-card"><h3>Project team</h3>
            {canManageTeam && availableMembers.length > 0 && (
              <form className="ngo-project-assignment-form" onSubmit={onAssignMember}>
                <label>Workspace member<select onChange={(event) => onMemberIdChange(event.target.value)} required value={memberId}><option value="">Choose a workspace member to assign</option>{availableMembers.map((member) => <option key={member.id} value={member.id}>{member.name} · {member.email}</option>)}</select></label>
                <label>Project role<select onChange={(event) => onMemberRoleChange(event.target.value)} title="Choose the access level this member needs for this project." value={memberRole}>{projectRoles.map((role) => <option key={role} value={role}>{role.replaceAll('_', ' ')}</option>)}</select></label>
                <button className="ngo-module-primary" disabled={saving} type="submit">Assign member</button>
              </form>
            )}
            {members.length ? <ul className="ngo-project-assignment-list">{members.map((member) => <li key={member.id}><span><strong>{member.name}</strong><small>{member.projectRole.replaceAll('_', ' ')} · {member.email}</small></span>{canManageTeam && <button className="ngo-module-secondary" disabled={saving} onClick={() => onRevokeMember(member.id)} type="button">Revoke</button>}</li>)}</ul> : <p className="ngo-module-muted">No team members assigned.</p>}
          </section>
          <section className="ngo-module-card"><h3>Project partners</h3>
            {canManageTeam && availablePartners.length > 0 && <form className="ngo-project-assignment-form" onSubmit={onAssignPartner}><label>Organization partner<select onChange={(event) => onPartnerIdChange(event.target.value)} required value={partnerId}><option value="">Choose a partner to assign</option>{availablePartners.map((partner) => <option key={partner.id} value={partner.id}>{partner.title}</option>)}</select></label><button className="ngo-module-primary" disabled={saving} type="submit">Assign partner</button></form>}
            {partners.length ? <ul className="ngo-project-assignment-list">{partners.map((partner) => <li key={partner.id}><span><strong>{partner.title}</strong><small>{partner.partnerDetails.partnerType ?? 'Partner'}</small></span>{canManageTeam && <button className="ngo-module-secondary" disabled={saving} onClick={() => onRevokePartner(partner.id)} type="button">Revoke</button>}</li>)}</ul> : <p className="ngo-module-muted">No partners assigned. Add partner directory records from People &amp; Partners first.</p>}
          </section>
        </div>
      )}
      {activeTab === 'history' && (
        <div className="ngo-project-profile-columns">
          <section className="ngo-module-card"><h3>Project settings</h3><dl className="ngo-project-details"><div><dt>Project code</dt><dd>{project.details.code}</dd></div><div><dt>Donor/funder</dt><dd>{project.details.donor || '—'}</dd></div><div><dt>Grant reference</dt><dd>{project.details.grantReference || '—'}</dd></div><div><dt>Grant period</dt><dd>{dateLabel(project.details.grantStartDate)} – {dateLabel(project.details.grantEndDate)}</dd></div><div><dt>Reporting frequency</dt><dd>{project.details.reportingFrequency || '—'}</dd></div><div><dt>Time zone</dt><dd>{project.details.timezone || '—'}</dd></div><div><dt>Target population (aggregate)</dt><dd>{project.details.targetPopulation || '—'}</dd></div><div><dt>Planned participants</dt><dd>{project.details.plannedParticipants ?? '—'}</dd></div><div><dt>Budget reference only</dt><dd>{project.details.budgetReference === null ? '—' : `${project.details.currency ?? ''} ${project.details.budgetReference}`}</dd></div><div><dt>Updated</dt><dd>{new Date(project.updatedAt).toLocaleString()}</dd></div></dl></section>
          <section className="ngo-module-card"><h3>Project history</h3>{history.length ? <ol className="ngo-audit-list">{history.map((event, index) => <li key={`${event.occurredAt}-${index}`}><div><strong>{event.summary}</strong><span>{event.action.replaceAll('_', ' ')}</span></div><small>{event.actorEmail} · {new Date(event.occurredAt).toLocaleString()}</small></li>)}</ol> : <p className="ngo-module-muted">No project history recorded.</p>}</section>
        </div>
      )}
      {activeTab === 'ai' && canUseAi && (
        <ProjectAiPanel
          key={project.id}
          aiOptedIn={workspace.aiOptedIn}
          organizationId={workspace.id}
          project={project}
        />
      )}
    </div>
  )
}

function ProjectAiPanel({ aiOptedIn, organizationId, project }) {
  const [taskType, setTaskType] = useState('review_summary')
  const [narrative, setNarrative] = useState(() => projectNarrative(project))
  const [confirmed, setConfirmed] = useState(false)
  const [output, setOutput] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function generateDraft(event) {
    event.preventDefault()
    setBusy(true)
    setError('')
    setOutput(null)
    try {
      const result = await mutate('/api/v1/organization/ai-inference', 'POST', {
        organizationId,
        taskType,
        narrative,
        confirmApprovedNarrative: confirmed,
      })
      setOutput(result.output)
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="ngo-project-ai">
      <section className="ngo-module-card">
        <p className="ngo-eyebrow">GOVERNED AI ASSISTANCE</p>
        <h3>Draft from project narrative</h3>
        <p>
          Use the approved Ollama model to summarize project narrative or draft
          a finding. Text and generated results are not saved by this module;
          usage metadata is recorded. Review every result before use.
        </p>
        <ul>
          <li>Remove names, direct identifiers, safeguarding details, restricted feedback, and authentication data.</li>
          <li>Only send narrative approved for AI processing under your organization policy.</li>
          <li>AI output is a draft, not a verified result or project record.</li>
        </ul>
        {!aiOptedIn && (
          <p className="ngo-module-notice">
            AI processing is not enabled for this workspace. Review its policy
            and opt-in from the <a href="/organization/ai-assistant">AI assistant settings</a>.
          </p>
        )}
        {error && <p className="ngo-inline-error" role="alert">{error}</p>}
        <form className="ngo-project-ai-form" onSubmit={generateDraft}>
          <label>
            Draft task
            <select
              onChange={(event) => {
                setTaskType(event.target.value)
                setOutput(null)
              }}
              value={taskType}
            >
              <option value="review_summary">Summarize project narrative</option>
              <option value="draft_finding">Draft a finding from narrative</option>
            </select>
          </label>
          <label>
            Narrative to process
            <textarea
              maxLength={2000}
              minLength={1}
              onChange={(event) => {
                setNarrative(event.target.value)
                setConfirmed(false)
                setOutput(null)
              }}
              placeholder="Review and edit the project context before sending it for processing."
              required
              rows={8}
              value={narrative}
            />
          </label>
          <label className="ngo-module-checkbox">
            <input
              checked={confirmed}
              onChange={(event) => setConfirmed(event.target.checked)}
              type="checkbox"
            />
            I confirm this contains only approved narrative and excludes restricted or identifying information.
          </label>
          <button
            className="ngo-module-primary"
            disabled={!aiOptedIn || !confirmed || Boolean(busy)}
            type="submit"
          >
            {busy ? 'Processing locally…' : 'Generate AI draft'}
          </button>
        </form>
      </section>
      {output && (
        <section className="ngo-module-card ngo-project-ai-output" aria-live="polite">
          <h3>AI draft - human review required</h3>
          {output.summary && <p>{output.summary}</p>}
          {output.finding && <p><strong>Draft finding:</strong> {output.finding}</p>}
          {output.keyPoints?.length > 0 && (
            <div><strong>Key points</strong><ul>{output.keyPoints.map((point, index) => <li key={index}>{point}</li>)}</ul></div>
          )}
          {output.sources?.length > 0 && (
            <div><strong>Sources from the narrative</strong><ul>{output.sources.map((source, index) => <li key={index}>{source}</li>)}</ul></div>
          )}
          {output.caveats?.length > 0 && (
            <div><strong>Caveats</strong><ul>{output.caveats.map((caveat, index) => <li key={index}>{caveat}</li>)}</ul></div>
          )}
          <p>Review and verify this draft before using it. It has not been added to the project record.</p>
        </section>
      )}
    </div>
  )
}

function TextList({ items = [], empty }) {
  if (!items?.length) return <p className="ngo-module-muted">{empty}</p>
  return <ul className="ngo-project-text-list">{items.map((item, index) => <li key={`${index}-${item}`}>{item}</li>)}</ul>
}

function countFor(summary, resourceType, statuses = null) {
  return Object.entries(summary ?? {})
    .filter(([key]) => {
      const [type, status] = key.split('.')
      return type === resourceType && (!statuses || statuses.includes(status))
    })
    .reduce((total, [, count]) => total + count, 0)
}

export default ProjectPage
