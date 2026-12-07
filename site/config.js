// Sidera settings. Fill these in during setup (see README, steps 1 and 5).
// Both Supabase values are meant to be public: the database rules decide
// what each person can see and change.
export const CONFIG = {
  // Supabase: Project Settings -> API (or the "Connect" button) -> Project URL
  SUPABASE_URL: 'https://caubnfjgthznuaoiwida.supabase.co',

  // Supabase: Project Settings -> API Keys -> publishable key (or the legacy "anon" key)
  SUPABASE_KEY: 'sb_publishable_PjlTXmE0VUicLvd-gWvSUw_V4000aoR',

  // Your figure-lookup service on Cloudflare (no slash at the end)
  FIGURE_SERVICE: 'https://sidera-figures.YOUR-NAME.workers.dev',
};
