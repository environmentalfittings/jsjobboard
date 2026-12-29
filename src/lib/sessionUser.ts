import { supabase } from './supabase'

/** Signed-in user id, read from the saved session. Used to keep in-memory caches per login. */
export async function sessionUserId(): Promise<string> {
  const { data } = await supabase.auth.getSession()
  return data.session?.user.id ?? ''
}
