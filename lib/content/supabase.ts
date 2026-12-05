// The content operation's data types, now pointing at the hub.
//
// This file is the seam of the M5 merge. Everything under lib/content/, components/content/ and
// app/api/content/ is the content-dashboard code moved across essentially unchanged, and it all
// imported `@/lib/supabase` for two things: the admin client, and the row types. Both still come
// from here — but the admin client is now the HUB's (one Supabase project, not two), and every
// `client_id` in the types below has become `account_id`, because `clients` dissolved into
// `accounts` in migration 0030.
//
// Re-exporting rather than creating a second client matters: two createClient() calls against the
// same project would mean two connection pools and two schema caches for no benefit, and the
// egress cap on this project has already been blown once.

export { supabaseAdmin, fetchAllPages } from "@/lib/supabase";

// Single source of truth for the data shapes lives in ./types (client-safe).
export * from "./types";
