import { createApiClient } from './client.ts'

/**
 * The app's API client. Sign-in work (the next task) will set the CSRF token on it and give it an
 * `onSessionExpired` handler that sends the user to the sign-in page.
 */
export const api = createApiClient()
