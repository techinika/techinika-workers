export interface Env {
  SUPABASE_URL: string;
  SUPABASE_ANON_KEY: string;
  SUPABASE_SERVICE_KEY: string;
  AUTH_URL: string;
  BASE_URL: string;
  WORKER_API_KEY: string;
  API_CACHE_TTL?: string;
  ALLOWED_ORIGINS?: string;
}
