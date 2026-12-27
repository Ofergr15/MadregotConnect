// The Supabase projects whose PUBLIC storage objects the image optimizer may fetch
// (next.config.mjs images.remotePatterns) and that lib/images/variants.ts sends to it.
// One list for both, so the client never asks the optimizer for a host it refuses.
//
// Q-190: this replaced `**.supabase.co`, which let `/_next/image` fetch and keep a copy
// of a public object from ANY Supabase project, not only ours.
//   zrrklhonqtzycayjdbor  production (EU, eu-central-1): docs/REVIEW-NOTES.md,
//                         supabase/ops/eu-move/RUNBOOK.md
//   rtcgklespcwvxashhamh  dev (synthetic data, preview deployments): src/lib/dev-api-allowlist.ts
// The frozen Tokyo project (src/lib/move/state.ts OLD_REF) is left out on purpose: stored URLs
// were moved off it (lib/move/checks.ts move_url_leftovers), and a leftover one still draws,
// as the original, through components/SizedImg.

/** @type {readonly string[]} */
export const SUPABASE_PROJECT_REFS = Object.freeze(['zrrklhonqtzycayjdbor', 'rtcgklespcwvxashhamh']);

/** @type {readonly string[]} */
export const SUPABASE_IMAGE_HOSTS = Object.freeze(SUPABASE_PROJECT_REFS.map((ref) => `${ref}.supabase.co`));
