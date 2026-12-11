import { randomUUID } from 'expo-crypto'
import { StatusBar } from 'expo-status-bar'
import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  ActivityIndicator,
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native'
import {
  apiRequest,
  ApiError,
  getCachedUser,
  hasAccessToken,
  logoutMobile,
  requestCode,
  restoreMobileSession,
  verifyCode,
  type MobileUser,
} from './src/api'
import {
  cacheAssignedForms,
  cacheWorkspaces,
  type CachedForm,
  countPendingSubmissions,
  deleteNeedsAttentionSubmission,
  eraseFieldDatabase,
  getCachedForms,
  getCachedWorkspaces,
  getPendingOfflineSubmissions,
  listOfflineSubmissions,
  openFieldDatabase,
  type QueuedSubmission,
  saveOfflineSubmission,
  setSubmissionState,
} from './src/database'

type User = { id: string; email: string; role: string }
type Workspace = {
  id: string
  displayName?: string
  name?: string
  entitlements?: Record<string, boolean>
}
type AnswerValue = string | number | boolean | string[]
type WorkspaceResponse = { workspaces: Workspace[] }
type AssignedFormsResponse = { forms: CachedForm[] }
type SubmissionResponse = {
  record: { id: string; status: string }
}

const FIELD_TYPES = new Set([
  'short_text',
  'long_text',
  'integer',
  'decimal',
  'number',
  'date',
  'single_select',
  'multiple_select',
  'select_list',
  'yes_no',
  'rating',
  'indicator_value',
])

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong. Try again.'
}

function canUseCachedData(error: unknown): boolean {
  const status = (error as ApiError).status
  return error instanceof TypeError || [502, 503, 504].includes(status ?? 0)
}

export default function App() {
  const [user, setUser] = useState<MobileUser | null>(null)
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [codeRequested, setCodeRequested] = useState(false)
  const [workspaces, setWorkspaces] = useState<Workspace[]>([])
  const [organizationId, setOrganizationId] = useState('')
  const [forms, setForms] = useState<CachedForm[]>([])
  const [selectedProjectId, setSelectedProjectId] = useState('')
  const [selectedAssignmentId, setSelectedAssignmentId] = useState('')
  const [answers, setAnswers] = useState<Record<string, AnswerValue>>({})
  const [reportingPeriod, setReportingPeriod] = useState('')
  const [clientSubmissionId, setClientSubmissionId] = useState(randomUUID())
  const [submissions, setSubmissions] = useState<QueuedSubmission[]>([])
  const [pendingCount, setPendingCount] = useState(0)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [isOffline, setIsOffline] = useState(false)

  const selectedWorkspace = useMemo(
    () => workspaces.find((workspace) => workspace.id === organizationId) ?? null,
    [organizationId, workspaces],
  )
  const projectOptions = useMemo(() => {
    const projects = new Map<string, string>()
    for (const form of forms) {
      if (form.projectId && !projects.has(form.projectId)) {
        projects.set(form.projectId, form.projectTitle)
      }
    }
    return [...projects].map(([id, title]) => ({ id, title }))
  }, [forms])
  const visibleForms = useMemo(
    () => selectedProjectId
      ? forms.filter((form) => form.projectId === selectedProjectId)
      : forms,
    [forms, selectedProjectId],
  )
  const selectedForm = useMemo(
    () => visibleForms.find((form) => form.assignmentId === selectedAssignmentId) ?? null,
    [visibleForms, selectedAssignmentId],
  )

  const loadWorkspace = useCallback(async (currentUser: User) => {
    await openFieldDatabase()
    let result: WorkspaceResponse
    try {
      result = await apiRequest<WorkspaceResponse>('/api/v1/organization/workspace')
      await cacheWorkspaces(currentUser.id, result.workspaces)
      setIsOffline(false)
    } catch (workspaceError) {
      if (!canUseCachedData(workspaceError)) throw workspaceError
      const cached = await getCachedWorkspaces<Workspace>(currentUser.id)
      if (!cached) throw workspaceError
      result = { workspaces: cached }
      setIsOffline(true)
      setNotice('Offline mode: using the last workspace list saved on this device.')
    }
    setWorkspaces(result.workspaces)
    setOrganizationId((current) =>
      result.workspaces.some((workspace) => workspace.id === current)
        ? current
        : result.workspaces[0]?.id ?? '',
    )
    await openFieldDatabase()
    setPendingCount(await countPendingSubmissions(currentUser.id))
  }, [])

  useEffect(() => {
    let active = true
    async function restore() {
      try {
        const restored = await restoreMobileSession()
        if (!restored) return
        let currentUser: MobileUser | null = null
        if (hasAccessToken()) {
          const result = await apiRequest<{ user: User }>('/api/auth/me')
          currentUser = { ...result.user, id: String(result.user.id) }
        } else {
          currentUser = await getCachedUser()
        }
        if (!currentUser) return
        if (!active) return
        setUser(currentUser)
        await loadWorkspace(currentUser)
      } catch (restoreError) {
        if (active) setError(messageOf(restoreError))
      } finally {
        if (active) setLoading(false)
      }
    }
    restore()
    return () => {
      active = false
    }
  }, [loadWorkspace])

  const refreshLocalQueue = useCallback(async () => {
    if (!user || !organizationId) return
    setSubmissions(await listOfflineSubmissions(user.id, organizationId))
    setPendingCount(await countPendingSubmissions(user.id))
  }, [organizationId, user])

  useEffect(() => {
    if (!user || !organizationId) return
    const currentUser = user
    const currentOrganizationId = organizationId
    let active = true
    async function loadForms() {
      setError('')
      setIsOffline(false)
      let result: AssignedFormsResponse
      try {
        result = await apiRequest<AssignedFormsResponse>(
          `/api/v1/organization/workspaces/${encodeURIComponent(currentOrganizationId)}/my/assigned-forms`,
        )
      } catch (loadError) {
        if (!canUseCachedData(loadError)) {
          if (active) setError(messageOf(loadError))
          return
        }
        try {
          const cached = await getCachedForms(currentUser.id, currentOrganizationId)
          if (!active) return
          if (!cached.length) throw loadError
          setForms(cached)
          setSelectedProjectId('')
          setSelectedAssignmentId(cached[0]?.assignmentId ?? '')
          setIsOffline(true)
          setNotice('Offline mode: only assignments previously approved for encrypted offline use are available.')
        } catch {
          if (active) setError(messageOf(loadError))
        }
        return
      }
      if (!active) return
      setForms(result.forms)
      setSelectedProjectId('')
      setSelectedAssignmentId(result.forms[0]?.assignmentId ?? '')
      try {
        await cacheAssignedForms(currentUser.id, currentOrganizationId, result.forms)
      } catch (cacheError) {
        if (active) setError(messageOf(cacheError))
      }
    }
    loadForms()
    refreshLocalQueue()
    return () => {
      active = false
    }
  }, [organizationId, refreshLocalQueue, user])

  function resetCapture() {
    setAnswers({})
    setReportingPeriod('')
    setClientSubmissionId(randomUUID())
  }

  async function submitCodeRequest() {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const result = await requestCode(email.trim())
      setCodeRequested(true)
      setNotice(result.message)
    } catch (requestError) {
      setError(messageOf(requestError))
    } finally {
      setBusy(false)
    }
  }

  async function verifyEmailCode() {
    setBusy(true)
    setError('')
    try {
      const result = await verifyCode(email.trim(), code.trim())
      const currentUser = result.user
      setUser(currentUser)
      await loadWorkspace(currentUser)
      setCode('')
    } catch (verifyError) {
      setError(messageOf(verifyError))
    } finally {
      setBusy(false)
    }
  }

  function setAnswer(key: string, value: AnswerValue) {
    setAnswers((current) => ({ ...current, [key]: value }))
  }

  function validateAnswers(): string | null {
    if (!selectedForm) return 'Choose an assigned form.'
    for (const field of selectedForm.details.fields) {
      const value = answers[field.key]
      if (field.required && (
        value === undefined ||
        value === '' ||
        (Array.isArray(value) && value.length === 0)
      )) {
        return `${field.label} is required.`
      }
      const ruleMessage = field.validation?.message || `${field.label} does not meet the form rules.`
      if (typeof value === 'string') {
        const defaultMaxLength = field.type === 'short_text' ? 500 : 5000
        if (
          value.length > (field.validation?.maxLength ?? defaultMaxLength) ||
          value.length < (field.validation?.minLength ?? 0)
        ) {
          return ruleMessage
        }
      }
      if (typeof value === 'number' && (
        (field.validation?.min !== undefined && value < field.validation.min) ||
        (field.validation?.max !== undefined && value > field.validation.max) ||
        (field.type === 'integer' && !Number.isInteger(value)) ||
        (field.type === 'rating' && !Number.isInteger(value))
      )) {
        return ruleMessage
      }
    }
    return null
  }

  function submissionPayload(offline: boolean): Record<string, unknown> {
    if (!selectedForm) throw new Error('Choose an assigned form.')
    return {
      assignmentId: selectedForm.assignmentId,
      formId: selectedForm.formId,
      clientSubmissionId,
      reportingPeriod: reportingPeriod.trim() || undefined,
      answers,
      offline,
    }
  }

  async function storeOfflineSubmission() {
    if (!user || !selectedWorkspace || !selectedForm) return
    await saveOfflineSubmission({
      userId: user.id,
      organizationId: selectedWorkspace.id,
      assignmentId: selectedForm.assignmentId,
      formVersionId: selectedForm.formVersionId,
      formTitle: selectedForm.title,
      clientSubmissionId,
      payload: submissionPayload(true),
    })
    setNotice('Saved in the encrypted offline queue. It will remain on this device until a sync receipt is received.')
    resetCapture()
    await refreshLocalQueue()
  }

  async function submitOnline() {
    const validationError = validateAnswers()
    if (validationError) {
      setError(validationError)
      return
    }
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const result = await apiRequest<SubmissionResponse>(
        `/api/v1/organization/workspaces/${encodeURIComponent(organizationId)}/records/submissions`,
        {
          method: 'POST',
          body: JSON.stringify(submissionPayload(false)),
        },
      )
      setNotice(`Submission received. Receipt: ${result.record.id} (${result.record.status}).`)
      resetCapture()
      await refreshLocalQueue()
    } catch (submitError) {
      if (
        selectedForm?.offlineAllowed &&
        (!(submitError as ApiError).status || (submitError as ApiError).status === 409)
      ) {
        try {
          await storeOfflineSubmission()
        } catch (storageError) {
          setError(messageOf(storageError))
        }
      } else {
        setError(messageOf(submitError))
      }
    } finally {
      setBusy(false)
    }
  }

  async function syncSubmissions() {
    if (!user || !selectedWorkspace) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const queue = await getPendingOfflineSubmissions(user.id, selectedWorkspace.id)
      let synced = 0
      for (const item of queue) {
        if (!item.payload) continue
        try {
          const result = await apiRequest<SubmissionResponse>(
            `/api/v1/organization/workspaces/${encodeURIComponent(selectedWorkspace.id)}/records/submissions`,
            { method: 'POST', body: item.payload },
          )
          await setSubmissionState(item.clientSubmissionId, 'synced', {
            receipt: result.record.id,
          })
          synced += 1
        } catch (syncError) {
          const status = (syncError as ApiError).status
          if (status) {
            await setSubmissionState(item.clientSubmissionId, 'needs_attention', {
              error: messageOf(syncError),
            })
            continue
          }
          throw syncError
        }
      }
      setNotice(
        synced
          ? `${synced} submission${synced === 1 ? '' : 's'} synced with receipt IDs.`
          : 'No pending submissions to sync.',
      )
      await refreshLocalQueue()
    } catch (syncError) {
      setError(messageOf(syncError))
    } finally {
      setBusy(false)
    }
  }

  async function retrySubmission(id: string) {
    await setSubmissionState(id, 'pending')
    await refreshLocalQueue()
    await syncSubmissions()
  }

  function discardSubmission(id: string) {
    Alert.alert(
      'Discard local submission?',
      'This permanently deletes the encrypted local copy. No server receipt was recorded.',
      [
        { text: 'Keep', style: 'cancel' },
        {
          text: 'Discard',
          style: 'destructive',
          onPress: () => {
            void deleteNeedsAttentionSubmission(id)
              .then(refreshLocalQueue)
              .catch((discardError) => setError(messageOf(discardError)))
          },
        },
      ],
    )
  }

  async function signOut() {
    if (pendingCount > 0) {
      Alert.alert(
        'Pending offline data',
        'Sync or resolve all pending submissions before signing out so field data is not lost.',
      )
      return
    }
    setBusy(true)
    setError('')
    try {
      await logoutMobile()
      await eraseFieldDatabase()
      setUser(null)
      setWorkspaces([])
      setForms([])
      setSelectedProjectId('')
      setSubmissions([])
      setOrganizationId('')
      setCodeRequested(false)
      setNotice('')
    } catch (signOutError) {
      setError(messageOf(signOutError))
    } finally {
      setBusy(false)
    }
  }

  if (loading) {
    return <Centered><ActivityIndicator color="#43266B" /><Text style={styles.muted}>Restoring secure session…</Text></Centered>
  }

  if (!user) {
    return (
      <ScrollView contentContainerStyle={styles.authPage} keyboardShouldPersistTaps="handled">
        <StatusBar style="dark" />
        <Text style={styles.eyebrow}>MEAL AGI · FIELD</Text>
        <Text style={styles.title}>Secure field collection</Text>
        <Text style={styles.muted}>Sign in with the email linked to your NGO workspace.</Text>
        <FieldLabel label="Work email">
          <TextInput
            autoCapitalize="none"
            autoComplete="email"
            keyboardType="email-address"
            onChangeText={setEmail}
            placeholder="you@organization.org"
            style={styles.input}
            value={email}
          />
        </FieldLabel>
        {codeRequested && (
          <FieldLabel label="Six-digit email code">
            <TextInput
              autoComplete="one-time-code"
              keyboardType="number-pad"
              maxLength={6}
              onChangeText={setCode}
              placeholder="000000"
              style={styles.input}
              value={code}
            />
          </FieldLabel>
        )}
        {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
        {notice ? <Text accessibilityRole="status" style={styles.notice}>{notice}</Text> : null}
        <ActionButton
          disabled={busy || (codeRequested && code.length !== 6)}
          label={busy ? 'Please wait…' : codeRequested ? 'Verify and sign in' : 'Send email code'}
          onPress={codeRequested ? verifyEmailCode : submitCodeRequest}
        />
        {codeRequested && (
          <ActionButton disabled={busy} label="Send a new code" onPress={submitCodeRequest} secondary />
        )}
      </ScrollView>
    )
  }

  return (
    <View style={styles.page}>
      <StatusBar style="dark" />
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <View style={styles.header}>
          <View>
            <Text style={styles.eyebrow}>MEAL AGI · FIELD</Text>
            <Text style={styles.title}>Collection workspace</Text>
            <Text style={styles.muted}>{user.email}</Text>
          </View>
          <Pressable accessibilityRole="button" onPress={signOut} style={styles.linkButton}>
            <Text style={styles.linkText}>Sign out</Text>
          </Pressable>
        </View>

        {workspaces.length > 1 && (
          <FieldLabel label="Organization">
            <View style={styles.pills}>
              {workspaces.map((workspace) => (
                <Pressable
                  accessibilityRole="button"
                  key={workspace.id}
                  onPress={() => setOrganizationId(workspace.id)}
                  style={[styles.pill, organizationId === workspace.id && styles.pillSelected]}
                >
                  <Text style={organizationId === workspace.id ? styles.pillTextSelected : styles.pillText}>
                    {workspace.displayName ?? workspace.name ?? 'Organization'}
                  </Text>
                </Pressable>
              ))}
            </View>
          </FieldLabel>
        )}

        {!selectedWorkspace ? (
          <Card>
            <Text style={styles.sectionTitle}>No workspace available</Text>
            <Text style={styles.muted}>Ask your organization owner to add your account to a workspace.</Text>
          </Card>
        ) : (
          <>
            <Card>
              <Text style={styles.sectionTitle}>{selectedWorkspace.displayName ?? selectedWorkspace.name ?? 'Organization'}</Text>
              <Text style={styles.muted}>
                {isOffline ? 'Offline mode · encrypted cached forms only' : 'Connected · assigned forms are up to date'}
              </Text>
              <Text style={styles.queueCount}>
                {pendingCount} pending or needs-attention submission{pendingCount === 1 ? '' : 's'}
              </Text>
              <ActionButton
                disabled={busy || pendingCount === 0}
                label={busy ? 'Syncing…' : 'Sync pending submissions'}
                onPress={syncSubmissions}
                secondary
              />
            </Card>

            <Card>
              <Text style={styles.sectionTitle}>Assigned forms</Text>
              {forms.length === 0 ? (
                <Text style={styles.muted}>No available forms are assigned to your project role.</Text>
              ) : (
                <>
                  <FieldLabel label="Project">
                    <View style={styles.pills}>
                      {projectOptions.length > 1 && (
                        <Pressable
                          accessibilityRole="button"
                          accessibilityState={{ selected: !selectedProjectId }}
                          onPress={() => {
                            setSelectedProjectId('')
                            setSelectedAssignmentId(forms[0]?.assignmentId ?? '')
                            resetCapture()
                          }}
                          style={[styles.pill, !selectedProjectId && styles.pillSelected]}
                        >
                          <Text style={!selectedProjectId ? styles.pillTextSelected : styles.pillText}>
                            All assigned projects
                          </Text>
                        </Pressable>
                      )}
                      {projectOptions.map((project) => (
                        <Pressable
                          accessibilityRole="button"
                          accessibilityState={{ selected: selectedProjectId === project.id }}
                          key={project.id}
                          onPress={() => {
                            setSelectedProjectId(project.id)
                            setSelectedAssignmentId(
                              forms.find((form) => form.projectId === project.id)?.assignmentId ?? '',
                            )
                            resetCapture()
                          }}
                          style={[styles.pill, selectedProjectId === project.id && styles.pillSelected]}
                        >
                          <Text style={selectedProjectId === project.id ? styles.pillTextSelected : styles.pillText}>
                            {project.title}
                          </Text>
                        </Pressable>
                      ))}
                    </View>
                  </FieldLabel>
                  {visibleForms.length === 0 ? (
                    <Text style={styles.muted}>No forms are assigned to this project.</Text>
                  ) : (
                    <>
                  <View style={styles.pills}>
                    {visibleForms.map((form) => (
                      <Pressable
                        accessibilityRole="button"
                        key={form.assignmentId}
                        onPress={() => {
                          setSelectedAssignmentId(form.assignmentId)
                          resetCapture()
                        }}
                        style={[
                          styles.pill,
                          selectedAssignmentId === form.assignmentId && styles.pillSelected,
                        ]}
                      >
                        <Text style={selectedAssignmentId === form.assignmentId ? styles.pillTextSelected : styles.pillText}>
                          {form.title}
                        </Text>
                      </Pressable>
                    ))}
                  </View>
                  {selectedForm ? (
                    <>
                      <Text style={styles.formSubtitle}>{selectedForm.projectTitle} · version {selectedForm.formVersionId.slice(0, 8)}</Text>
                      {selectedForm.details.fields.map((field) => (
                        <Question
                          key={field.key}
                          field={field}
                          value={answers[field.key]}
                          onChange={(value) => setAnswer(field.key, value)}
                        />
                      ))}
                      <FieldLabel label="Reporting period (optional)">
                        <TextInput
                          maxLength={40}
                          onChangeText={setReportingPeriod}
                          placeholder="e.g. 2025-Q1"
                          style={styles.input}
                          value={reportingPeriod}
                        />
                      </FieldLabel>
                      <ActionButton
                        disabled={busy}
                        label={busy ? 'Submitting…' : 'Submit online'}
                        onPress={submitOnline}
                      />
                      {selectedForm.offlineAllowed && (
                        <ActionButton
                          disabled={busy}
                          label="Save encrypted offline"
                          onPress={async () => {
                            const validationError = validateAnswers()
                            if (validationError) {
                              setError(validationError)
                              return
                            }
                            setBusy(true)
                            setError('')
                            try {
                              await storeOfflineSubmission()
                            } catch (storageError) {
                              setError(messageOf(storageError))
                            } finally {
                              setBusy(false)
                            }
                          }}
                          secondary
                        />
                      )}
                    </>
                  ) : null}
                    </>
                  )}
                </>
              )}
            </Card>

            <Card>
              <Text style={styles.sectionTitle}>On-device submission queue</Text>
              {submissions.length === 0 ? (
                <Text style={styles.muted}>No local submissions for this organization.</Text>
              ) : submissions.map((submission) => (
                <View key={submission.clientSubmissionId} style={styles.queueItem}>
                  <View style={styles.queueItemText}>
                    <Text style={styles.questionLabel}>{submission.formTitle}</Text>
                    <Text style={styles.muted}>{new Date(submission.createdAt).toLocaleString()}</Text>
                    <Text style={submission.state === 'synced' ? styles.notice : styles.queueCount}>
                      {submission.state === 'synced'
                        ? `Synced · receipt ${submission.receipt ?? 'received'}`
                        : submission.state === 'needs_attention'
                          ? `Needs attention · ${submission.error ?? 'Review required'}`
                          : 'Waiting to sync'}
                    </Text>
                  </View>
                  {submission.state === 'needs_attention' && (
                    <View>
                      <Pressable
                        accessibilityRole="button"
                        onPress={() => retrySubmission(submission.clientSubmissionId)}
                        style={styles.linkButton}
                      >
                        <Text style={styles.linkText}>Retry</Text>
                      </Pressable>
                      <Pressable
                        accessibilityRole="button"
                        onPress={() => discardSubmission(submission.clientSubmissionId)}
                        style={styles.linkButton}
                      >
                        <Text style={styles.dangerText}>Discard</Text>
                      </Pressable>
                    </View>
                  )}
                </View>
              ))}
            </Card>
          </>
        )}
        {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
        {notice ? <Text accessibilityRole="status" style={styles.notice}>{notice}</Text> : null}
      </ScrollView>
    </View>
  )
}

function Centered({ children }: { children: React.ReactNode }) {
  return <View style={styles.centered}>{children}</View>
}

function Card({ children }: { children: React.ReactNode }) {
  return <View style={styles.card}>{children}</View>
}

function FieldLabel({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <View style={styles.fieldLabel}>
      <Text style={styles.label}>{label}</Text>
      {children}
    </View>
  )
}

function ActionButton({
  label,
  onPress,
  disabled,
  secondary = false,
}: {
  label: string
  onPress: () => void | Promise<void>
  disabled: boolean
  secondary?: boolean
}) {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={() => void onPress()}
      style={[
        styles.button,
        secondary && styles.buttonSecondary,
        disabled && styles.buttonDisabled,
      ]}
    >
      <Text style={secondary ? styles.buttonSecondaryText : styles.buttonText}>{label}</Text>
    </Pressable>
  )
}

function Question({
  field,
  value,
  onChange,
}: {
  field: CachedForm['details']['fields'][number]
  value: AnswerValue | undefined
  onChange: (value: AnswerValue) => void
}) {
  if (!FIELD_TYPES.has(String(field.type))) {
    return <Text style={styles.error}>Unsupported question type: {String(field.type)}</Text>
  }
  const label = `${String(field.label)}${field.required ? ' *' : ''}`
  if (field.type === 'long_text') {
    return (
      <FieldLabel label={label}>
        <TextInput
          multiline
          onChangeText={onChange}
          placeholder={String(field.helpText ?? 'Enter a response')}
          style={[styles.input, styles.multiline]}
          textAlignVertical="top"
          value={typeof value === 'string' ? value : ''}
        />
      </FieldLabel>
    )
  }
  if (['single_select', 'select_list'].includes(String(field.type))) {
    return (
      <FieldLabel label={label}>
        <View style={styles.pills}>
          {(Array.isArray(field.options) ? field.options : []).map((option) => (
            <Pressable
              accessibilityRole="button"
              key={String(option)}
              onPress={() => onChange(String(option))}
              style={[styles.pill, value === option && styles.pillSelected]}
            >
              <Text style={value === option ? styles.pillTextSelected : styles.pillText}>
                {String(option)}
              </Text>
            </Pressable>
          ))}
        </View>
      </FieldLabel>
    )
  }
  if (field.type === 'multiple_select') {
    const selected = Array.isArray(value) ? value : []
    return (
      <FieldLabel label={label}>
        <View style={styles.pills}>
          {(Array.isArray(field.options) ? field.options : []).map((option) => {
            const optionValue = String(option)
            const isSelected = selected.includes(optionValue)
            return (
              <Pressable
                accessibilityRole="checkbox"
                accessibilityState={{ checked: isSelected }}
                key={optionValue}
                onPress={() => onChange(
                  isSelected
                    ? selected.filter((item) => item !== optionValue)
                    : [...selected, optionValue],
                )}
                style={[styles.pill, isSelected && styles.pillSelected]}
              >
                <Text style={isSelected ? styles.pillTextSelected : styles.pillText}>
                  {isSelected ? '✓ ' : ''}{optionValue}
                </Text>
              </Pressable>
            )
          })}
        </View>
      </FieldLabel>
    )
  }
  if (field.type === 'yes_no') {
    return (
      <FieldLabel label={label}>
        <View style={styles.pills}>
          {[true, false].map((choice) => (
            <Pressable
              accessibilityRole="radio"
              accessibilityState={{ selected: value === choice }}
              key={String(choice)}
              onPress={() => onChange(choice)}
              style={[styles.pill, value === choice && styles.pillSelected]}
            >
              <Text style={value === choice ? styles.pillTextSelected : styles.pillText}>
                {choice ? 'Yes' : 'No'}
              </Text>
            </Pressable>
          ))}
        </View>
      </FieldLabel>
    )
  }
  const numeric = ['integer', 'decimal', 'number', 'rating', 'indicator_value'].includes(
    String(field.type),
  )
  return (
    <FieldLabel label={label}>
      <TextInput
        keyboardType={
          numeric ? (field.type === 'integer' || field.type === 'rating' ? 'number-pad' : 'decimal-pad') :
            field.type === 'date' ? 'numbers-and-punctuation' : 'default'
        }
        maxLength={typeof field.validation?.maxLength === 'number' ? field.validation.maxLength : undefined}
        onChangeText={(text) => onChange(numeric && text !== '' ? Number(text) : text)}
        placeholder={String(field.helpText ?? 'Enter a response')}
        style={styles.input}
        value={value === undefined ? '' : String(value)}
      />
    </FieldLabel>
  )
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: '#F6F3F8' },
  content: { padding: 18, paddingTop: 56, paddingBottom: 48, gap: 14 },
  authPage: { flexGrow: 1, justifyContent: 'center', padding: 24, gap: 16, backgroundColor: '#F6F3F8' },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, backgroundColor: '#F6F3F8' },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 12 },
  eyebrow: { color: '#765695', fontSize: 12, fontWeight: '800', letterSpacing: 1.2 },
  title: { color: '#2D1A40', fontSize: 27, fontWeight: '800', marginTop: 5 },
  sectionTitle: { color: '#2D1A40', fontSize: 19, fontWeight: '800' },
  muted: { color: '#746C7B', fontSize: 14, lineHeight: 20 },
  formSubtitle: { color: '#746C7B', fontSize: 13, marginTop: 8, marginBottom: 4 },
  card: { backgroundColor: '#FFFFFF', borderColor: '#E8E1ED', borderWidth: 1, borderRadius: 16, padding: 16, gap: 12 },
  fieldLabel: { gap: 7, marginTop: 6 },
  label: { color: '#39284A', fontSize: 14, fontWeight: '700' },
  input: { backgroundColor: '#FFFFFF', borderColor: '#D9D0E0', borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 11, color: '#2D1A40', fontSize: 16 },
  multiline: { minHeight: 100 },
  button: { minHeight: 46, justifyContent: 'center', alignItems: 'center', borderRadius: 10, backgroundColor: '#43266B', paddingHorizontal: 16, marginTop: 4 },
  buttonSecondary: { backgroundColor: '#F1EBF5', borderColor: '#DCCFE7', borderWidth: 1 },
  buttonDisabled: { opacity: 0.55 },
  buttonText: { color: '#FFFFFF', fontSize: 15, fontWeight: '800' },
  buttonSecondaryText: { color: '#43266B', fontSize: 15, fontWeight: '800' },
  linkButton: { paddingHorizontal: 8, paddingVertical: 10 },
  linkText: { color: '#624181', fontSize: 14, fontWeight: '800' },
  dangerText: { color: '#A32231', fontSize: 14, fontWeight: '800' },
  pills: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  pill: { borderWidth: 1, borderColor: '#D9D0E0', backgroundColor: '#FFFFFF', borderRadius: 18, paddingHorizontal: 12, paddingVertical: 8 },
  pillSelected: { backgroundColor: '#43266B', borderColor: '#43266B' },
  pillText: { color: '#4C3B5D', fontSize: 14 },
  pillTextSelected: { color: '#FFFFFF', fontSize: 14, fontWeight: '700' },
  queueCount: { color: '#8D5410', fontSize: 13, fontWeight: '700' },
  queueItem: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderTopColor: '#EEE8F2', borderTopWidth: 1, paddingTop: 10 },
  queueItemText: { flex: 1, gap: 3 },
  questionLabel: { color: '#39284A', fontWeight: '700' },
  error: { color: '#A32231', fontSize: 14, lineHeight: 20 },
  notice: { color: '#236443', fontSize: 14, lineHeight: 20 },
})
