// Is Google Drive set up on this host? Env vars only, so a route can ask without importing
// googleapis (a few seconds of cold start on the hosted hub). lib/onboarding/google-drive.ts
// re-exports this, so existing imports keep working.
export function driveConfigured(): boolean {
  return Boolean(
    process.env.GOOGLE_OAUTH_CLIENT_ID &&
      process.env.GOOGLE_OAUTH_CLIENT_SECRET &&
      process.env.GOOGLE_OAUTH_REFRESH_TOKEN &&
      process.env.GOOGLE_DRIVE_CLIENTS_FOLDER_ID,
  )
}
