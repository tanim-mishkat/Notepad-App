export const SUPABASE_URL: string = import.meta.env.VITE_SUPABASE_URL ?? '';
export const SUPABASE_KEY: string = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY ?? '';

export const isSyncConfigured: boolean = SUPABASE_URL !== '' && SUPABASE_KEY !== '';
