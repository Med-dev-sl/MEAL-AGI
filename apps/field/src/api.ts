import * as SecureStore from 'expo-secure-store'

const API_URL = (
  process.env.EXPO_PUBLIC_API_URL ?? 'https://meal-agi-api.onrender.com'
).replace(/\/+$/, '')
const REFRESH_TOKEN_KEY = 'meal-field-refresh-token'
const CACHED_USER_KEY = 'meal-field-user'

export type ApiError = Error & { status?: number }
export type MobileUser = { id: string; email: string; role: string }

let accessToken: string | null = null
let refreshInFlight: Promise<void> | null = null

export function hasAccessToken(): boolean {
  return accessToken !== null
}

async function readJson<T>(response: Response): Promise<T> {
  let result: unknown
  try {
    result = await response.json()
  } catch {
    if (response.status === 204) return undefined as T
    throw new Error('The server returned an unreadable response.')
  }
  if (!response.ok) {
    const message =
      typeof result === 'object' &&
      result !== null &&
      'error' in result &&
      typeof result.error === 'string'
        ? result.error
        : 'The request could not be completed.'
    const error: ApiError = new Error(message)
    error.status = response.status
    throw error
  }
  return result as T
}

async function refreshSession(): Promise<void> {
  if (refreshInFlight) return refreshInFlight
  refreshInFlight = (async () => {
    const refreshToken = await SecureStore.getItemAsync(REFRESH_TOKEN_KEY)
    if (!refreshToken) throw new Error('Your mobile session has expired. Sign in again.')
    const response = await fetch(`${API_URL}/api/auth/mobile/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken }),
    })
    const result = await readJson<{
      accessToken: string
      refreshToken: string
    }>(response)
    await SecureStore.setItemAsync(REFRESH_TOKEN_KEY, result.refreshToken, {
      keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
    })
    accessToken = result.accessToken
  })().finally(() => {
    refreshInFlight = null
  })
  return refreshInFlight
}

export async function restoreMobileSession(): Promise<boolean> {
  const refreshToken = await SecureStore.getItemAsync(REFRESH_TOKEN_KEY)
  if (!refreshToken) return false
  try {
    await refreshSession()
    return true
  } catch (error) {
    if ((error as ApiError).status === 401) {
      await SecureStore.deleteItemAsync(REFRESH_TOKEN_KEY)
      accessToken = null
      return false
    }
    if (error instanceof TypeError) {
      return Boolean(await SecureStore.getItemAsync(CACHED_USER_KEY))
    }
    throw error
  }
}

export async function getCachedUser(): Promise<MobileUser | null> {
  const cached = await SecureStore.getItemAsync(CACHED_USER_KEY)
  return cached ? (JSON.parse(cached) as MobileUser) : null
}

export async function requestCode(email: string): Promise<{ message: string }> {
  const response = await fetch(`${API_URL}/api/auth/mobile/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email }),
  })
  return readJson(response)
}

export async function verifyCode(
  email: string,
  code: string,
): Promise<{ user: MobileUser }> {
  const response = await fetch(`${API_URL}/api/auth/mobile/verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, code }),
  })
  const result = await readJson<{
    user: { id: number; email: string; role: string }
    accessToken: string
    refreshToken: string
  }>(response)
  await SecureStore.setItemAsync(REFRESH_TOKEN_KEY, result.refreshToken, {
    keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
  })
  accessToken = result.accessToken
  const user = { ...result.user, id: String(result.user.id) }
  await SecureStore.setItemAsync(CACHED_USER_KEY, JSON.stringify(user))
  return { user }
}

export async function apiRequest<T>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const send = () => {
    const headers = new Headers(options.headers)
    headers.set('Content-Type', 'application/json')
    if (accessToken) headers.set('Authorization', `Bearer ${accessToken}`)
    return fetch(`${API_URL}${path}`, { ...options, headers })
  }
  let response = await send()
  if (response.status === 401) {
    await refreshSession()
    response = await send()
  }
  return readJson<T>(response)
}

export async function logoutMobile(): Promise<void> {
  try {
    if (!accessToken) await refreshSession()
    await apiRequest<void>('/api/auth/mobile/logout', { method: 'POST' })
  } finally {
    accessToken = null
    await SecureStore.deleteItemAsync(REFRESH_TOKEN_KEY)
    await SecureStore.deleteItemAsync(CACHED_USER_KEY)
  }
}
