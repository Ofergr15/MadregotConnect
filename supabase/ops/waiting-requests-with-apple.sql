-- READ ONLY, and NOT RUN by whoever wrote it. Counts only: no name, address, Apple ID or id comes back.
-- How many join requests carry an Apple ID, and how many of those have a proven address (signup_requests.intake -> joiner -> proven).
-- A request sent before c2/join-session-srv is live has no proof from the old form: after the approval that person signs in by code, or
-- goes through the staff when a code cannot reach a hidden address. `hidden_no_proof` is the number to look at before the join.
-- Needs migrations 158, 189 and 422.
select
  case r.status when 'pending' then 'waiting' else 'approved, not in yet' end as which,
  count(*) as with_apple,
  count(*) filter (where r.email ilike '%@privaterelay.appleid.com') as hidden_address,
  count(*) filter (where r.intake -> 'joiner' ->> 'proven' is null) as no_proof,
  count(*) filter (where r.intake -> 'joiner' ->> 'proven' is null and r.email ilike '%@privaterelay.appleid.com') as hidden_no_proof
from public.signup_requests r
left join public.athletes a on a.id = r.athlete_id
where r.apple_sub is not null
  -- Somebody whose member row has an Apple ID already comes in with it.
  and not exists (
    select 1 from public.athletes m
    where m.apple_sub is not null and (m.id = r.athlete_id or m.apple_sub = r.apple_sub or lower(m.email) = lower(r.email)))
  and (r.status = 'pending'
    or (r.status = 'approved' and r.status_grant_used_at is null and a.id is not null and a.last_seen_at is null))
group by 1
order by 1;
