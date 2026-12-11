import * as Crypto from 'expo-crypto'
import * as SecureStore from 'expo-secure-store'
import * as SQLite from 'expo-sqlite'

const DATABASE_NAME = 'meal-field.db'
const DATABASE_KEY_NAME = 'meal-field-database-key'

export type QueuedSubmission = {
  clientSubmissionId: string
  organizationId: string
  formTitle: string
  createdAt: string
  state: 'pending' | 'needs_attention' | 'synced'
  error: string | null
  receipt: string | null
  payload: string | null
}

export type CachedForm = {
  assignmentId: string
  projectId: string
  formId: string
  formVersionId: string
  title: string
  projectTitle: string
  details: {
    fields: Array<{
      key: string
      label: string
      type: string
      required: boolean
      sensitivity?: string
      helpText?: string
      options?: string[]
      validation?: {
        maxLength?: number
        minLength?: number
        min?: number
        max?: number
        message?: string
      }
      [key: string]: unknown
    }>
  }
  offlineAllowed: boolean
  availableFrom?: string | null
  availableUntil?: string | null
  allowLateSubmissions: boolean
  reviewRequired: boolean
}

let database: SQLite.SQLiteDatabase | null = null
let openPromise: Promise<SQLite.SQLiteDatabase> | null = null

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export async function openFieldDatabase(): Promise<SQLite.SQLiteDatabase> {
  if (database) return database
  if (openPromise) return openPromise
  openPromise = (async () => {
    let key = await SecureStore.getItemAsync(DATABASE_KEY_NAME)
    if (!key) {
      key = bytesToHex(await Crypto.getRandomBytesAsync(32))
      await SecureStore.setItemAsync(DATABASE_KEY_NAME, key, {
        keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
      })
    }
    if (!/^[\da-f]{64}$/i.test(key)) {
      throw new Error('The secure database key is invalid. Sign out and set up secure storage again.')
    }

    const opened = await SQLite.openDatabaseAsync(DATABASE_NAME)
    try {
      await opened.execAsync(`PRAGMA key = "x'${key}'";`)
      const cipher = await opened.getFirstAsync<{ cipher_version: string }>(
        'PRAGMA cipher_version;',
      )
      if (!cipher?.cipher_version) {
        throw new Error(
          'Encrypted storage is unavailable. Install the native field-app build; Expo Go is not supported.',
        )
      }
      await opened.getFirstAsync('SELECT count(*) AS count FROM sqlite_master')
      await opened.execAsync(`
        PRAGMA foreign_keys = ON;
        CREATE TABLE IF NOT EXISTS offline_submissions (
          client_submission_id TEXT PRIMARY KEY NOT NULL,
          user_id TEXT NOT NULL,
          organization_id TEXT NOT NULL,
          assignment_id TEXT NOT NULL,
          form_version_id TEXT NOT NULL,
          form_title TEXT NOT NULL,
          payload TEXT,
          state TEXT NOT NULL CHECK (state IN ('pending', 'needs_attention', 'synced')),
          error TEXT,
          receipt TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS offline_submissions_queue_idx
          ON offline_submissions (user_id, organization_id, state, created_at);
          CREATE TABLE IF NOT EXISTS cached_forms (
            user_id TEXT NOT NULL,
            organization_id TEXT NOT NULL,
            assignment_id TEXT NOT NULL,
            form_version_id TEXT NOT NULL,
            form_json TEXT NOT NULL,
            cached_at TEXT NOT NULL,
            PRIMARY KEY (user_id, organization_id, assignment_id)
          );
          CREATE TABLE IF NOT EXISTS cached_workspaces (
            user_id TEXT PRIMARY KEY NOT NULL,
            workspaces_json TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );
      `)
      database = opened
      return opened
    } catch (error) {
      await opened.closeAsync()
      throw error
    }
  })().finally(() => {
    openPromise = null
  })
  return openPromise
}

export async function cacheWorkspaces(
  userId: string,
  workspaces: unknown[],
): Promise<void> {
  const db = await openFieldDatabase()
  await db.runAsync(
    `INSERT INTO cached_workspaces (user_id, workspaces_json, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET
       workspaces_json = excluded.workspaces_json,
       updated_at = excluded.updated_at`,
    [userId, JSON.stringify(workspaces), new Date().toISOString()],
  )
}

export async function getCachedWorkspaces<T>(userId: string): Promise<T[] | null> {
  const db = await openFieldDatabase()
  const row = await db.getFirstAsync<{ workspaces_json: string }>(
    'SELECT workspaces_json FROM cached_workspaces WHERE user_id = ?',
    [userId],
  )
  return row ? (JSON.parse(row.workspaces_json) as T[]) : null
}

export async function cacheAssignedForms(
  userId: string,
  organizationId: string,
  forms: CachedForm[],
): Promise<void> {
  const offlineForms = forms.filter((form) =>
    form.offlineAllowed &&
    form.details.fields.every((field) => (field.sensitivity ?? 'standard') === 'standard'),
  )
  const db = await openFieldDatabase()
  await db.withTransactionAsync(async () => {
    if (offlineForms.length) {
      const placeholders = offlineForms.map(() => '?').join(', ')
      await db.runAsync(
        `DELETE FROM cached_forms
         WHERE user_id = ? AND organization_id = ?
           AND assignment_id NOT IN (${placeholders})`,
        [userId, organizationId, ...offlineForms.map((form) => form.assignmentId)],
      )
    } else {
      await db.runAsync(
        'DELETE FROM cached_forms WHERE user_id = ? AND organization_id = ?',
        [userId, organizationId],
      )
    }
    for (const form of offlineForms) {
      await db.runAsync(
        `INSERT INTO cached_forms
          (user_id, organization_id, assignment_id, form_version_id, form_json, cached_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, organization_id, assignment_id)
         DO UPDATE SET form_version_id = excluded.form_version_id,
           form_json = excluded.form_json, cached_at = excluded.cached_at`,
        [
          userId,
          organizationId,
          form.assignmentId,
          form.formVersionId,
          JSON.stringify(form),
          new Date().toISOString(),
        ],
      )
    }
  })
}

export async function getCachedForms(
  userId: string,
  organizationId: string,
): Promise<CachedForm[]> {
  const db = await openFieldDatabase()
  const rows = await db.getAllAsync<{ form_json: string }>(
    `SELECT form_json FROM cached_forms
     WHERE user_id = ? AND organization_id = ?
     ORDER BY assignment_id`,
    [userId, organizationId],
  )
  return rows.map((row) => JSON.parse(row.form_json) as CachedForm)
}

export async function saveOfflineSubmission(input: {
  userId: string
  organizationId: string
  assignmentId: string
  formVersionId: string
  formTitle: string
  clientSubmissionId: string
  payload: Record<string, unknown>
}): Promise<void> {
  const db = await openFieldDatabase()
  const now = new Date().toISOString()
  await db.runAsync(
    `INSERT INTO offline_submissions
      (client_submission_id, user_id, organization_id, assignment_id,
       form_version_id, form_title, payload, state, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)
     ON CONFLICT(client_submission_id) DO UPDATE SET
       payload = excluded.payload,
       state = 'pending',
       error = NULL,
       updated_at = excluded.updated_at
     WHERE offline_submissions.user_id = excluded.user_id
       AND offline_submissions.organization_id = excluded.organization_id`,
    [
      input.clientSubmissionId,
      input.userId,
      input.organizationId,
      input.assignmentId,
      input.formVersionId,
      input.formTitle,
      JSON.stringify(input.payload),
      now,
      now,
    ],
  )
}

export async function listOfflineSubmissions(
  userId: string,
  organizationId: string,
): Promise<QueuedSubmission[]> {
  const db = await openFieldDatabase()
  const rows = await db.getAllAsync<{
    client_submission_id: string
    organization_id: string
    form_title: string
    created_at: string
    state: QueuedSubmission['state']
    error: string | null
    receipt: string | null
    payload: string | null
  }>(
    `SELECT client_submission_id, organization_id, form_title, created_at,
        state, error, receipt, payload
     FROM offline_submissions
     WHERE user_id = ? AND organization_id = ?
     ORDER BY created_at DESC`,
    [userId, organizationId],
  )
  return rows.map((row) => ({
    clientSubmissionId: row.client_submission_id,
    organizationId: row.organization_id,
    formTitle: row.form_title,
    createdAt: row.created_at,
    state: row.state,
    error: row.error,
    receipt: row.receipt,
    payload: row.payload,
  }))
}

export async function getPendingOfflineSubmissions(
  userId: string,
  organizationId: string,
): Promise<QueuedSubmission[]> {
  const db = await openFieldDatabase()
  const rows = await db.getAllAsync<{
    client_submission_id: string
    organization_id: string
    form_title: string
    created_at: string
    payload: string
  }>(
    `SELECT client_submission_id, organization_id, form_title, created_at, payload
     FROM offline_submissions
     WHERE user_id = ? AND organization_id = ? AND state = 'pending'
     ORDER BY created_at`,
    [userId, organizationId],
  )
  return rows.map((row) => ({
    clientSubmissionId: row.client_submission_id,
    organizationId: row.organization_id,
    formTitle: row.form_title,
    createdAt: row.created_at,
    state: 'pending',
    payload: row.payload,
    error: null,
    receipt: null,
  }))
}

export async function setSubmissionState(
  clientSubmissionId: string,
  state: QueuedSubmission['state'],
  values: { error?: string | null; receipt?: string | null } = {},
): Promise<void> {
  const db = await openFieldDatabase()
  await db.runAsync(
    `UPDATE offline_submissions
     SET state = ?, error = ?, receipt = ?,
         payload = CASE WHEN ? = 'synced' THEN NULL ELSE payload END,
         updated_at = ?
     WHERE client_submission_id = ?`,
    [
      state,
      values.error ?? null,
      values.receipt ?? null,
      state,
      new Date().toISOString(),
      clientSubmissionId,
    ],
  )
}

export async function deleteNeedsAttentionSubmission(
  clientSubmissionId: string,
): Promise<void> {
  const db = await openFieldDatabase()
  const result = await db.runAsync(
    `DELETE FROM offline_submissions
     WHERE client_submission_id = ? AND state = 'needs_attention'`,
    [clientSubmissionId],
  )
  if (result.changes !== 1) {
    throw new Error('This local submission could not be discarded. Refresh the queue and try again.')
  }
}

export async function countPendingSubmissions(userId: string): Promise<number> {
  const db = await openFieldDatabase()
  const result = await db.getFirstAsync<{ count: number }>(
    `SELECT COUNT(*) AS count FROM offline_submissions
     WHERE user_id = ? AND state IN ('pending', 'needs_attention')`,
    [userId],
  )
  return result?.count ?? 0
}

export async function closeFieldDatabase(): Promise<void> {
  if (!database) return
  const current = database
  database = null
  await current.closeAsync()
}

export async function eraseFieldDatabase(): Promise<void> {
  await closeFieldDatabase()
  await SQLite.deleteDatabaseAsync(DATABASE_NAME)
  await SecureStore.deleteItemAsync(DATABASE_KEY_NAME)
}
