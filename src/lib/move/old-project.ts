// The Supabase project the app ran on before the Tokyo → Frankfurt move. Kept apart from
// state.ts so the server start hook (instrumentation.ts) can read it without loading the
// database client.
export const OLD_REF = 'njzldypndkicpsmdtyll';
export const OLD_HOST = `${OLD_REF}.supabase.co`;
