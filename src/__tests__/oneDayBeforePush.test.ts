import { describe, expect, it } from 'vitest';
import fs from 'fs';

// Ofer, 2026-10-12: the day-before reminder and the pack poll went out as two pushes in the
// same minute. 2026-10-20: the weekly pack poll is gone altogether ("מגיעים מחר?" asks the
// same thing), and a club poll published shortly before the day-before push rides inside it.
const tick = fs.readFileSync('src/app/api/cron/tick/route.ts', 'utf8');
const surveys = fs.readFileSync('src/lib/surveys.ts', 'utf8');

describe('one push a day', () => {
  it('the weekly pack poll is not made any more', () => {
    expect(tick).not.toMatch(/recurring_survey_templates/);
    expect(tick).not.toMatch(/createAndSendSurvey/);
    expect(tick).toMatch(/trainingDayBeforeCopy\(locale, \{ day: teamDay \}\)/);
  });
  it('Stage 1 carries the polls waiting to join it, claimed before it sends', () => {
    // Item 142: the send has a name of its own, because an approved one goes through the approval. Approved = word for word, so no poll joins it.
    expect(tick).toMatch(/const send = async \(started: \(\) => void\) => \{\s*(?:\/\/[^\n]*\n\s*)?joined = someLeftOut \|\| approved \? \[\] : await claimJoinedPolls\(supabase, now\)/);
    expect(tick).toMatch(/sendOnce\(tag, async \(started\) => \(approved \? \(await approved\(\(\) => send\(started\), \(n\) => n\)\) \?\? 0 : send\(started\)\)\)/);
    // Both sends of Stage 1 (notif_unified_senders on: sendNotification; off: the direct call) come after the claim.
    const claim = tick.indexOf('claimJoinedPolls(supabase, now)');
    expect(claim).toBeGreaterThan(-1);
    expect(claim).toBeLessThan(tick.indexOf("await sendNotification('training_before', { devices: subs }, { push, inbox: { rows: inboxRows }, onStart })"));
    expect(claim).toBeLessThan(tick.indexOf('const { sent, byAthlete } = await legacyPush.localized(subs, push, onStart);'));
  });
  it('a joined poll waits an hour past the push before it goes alone', () => {
    expect(surveys).toMatch(/next_run_at: new Date\(Date\.parse\(opts\.joinAt!\) \+ JOIN_FALLBACK_MS\)/);
    expect(surveys).toMatch(/if \(opts\.push === false\)/);
  });
});
