import { describe, expect, it } from 'vitest';
import {
  clubDecision, DEFAULT_CLUB_SETTINGS, MONTHLY_CLUB_TOKEN_CAP, monthStartOf, parseClubSettings, secondsToNextIsraelMonth,
} from '@/lib/ai-coach/club-budget';
import { coachApiKey, defaultCoachModel } from '@/lib/ai-coach/model';
import { AI_COACH_NOTICE_VERSION } from '@/lib/ai-coach/limits';
import en from '../../messages/en.json';
import he from '../../messages/he.json';

/** Personal AI coach chat: the club's off switch and monthly cap, the Claude-only model, and the consent naming it. */

describe('parseClubSettings', () => {
  it('no row or blank → on with the default cap', () => {
    expect(parseClubSettings(null)).toEqual(DEFAULT_CLUB_SETTINGS);
    expect(parseClubSettings('  ')).toEqual({ enabled: true, monthlyTokenCap: MONTHLY_CLUB_TOKEN_CAP });
  });
  it('only an explicit false / "off" pauses', () => {
    expect(parseClubSettings('{"enabled": false}').enabled).toBe(false);
    expect(parseClubSettings('{"enabled": "off"}').enabled).toBe(false);
    expect(parseClubSettings('{"enabled": " FALSE "}').enabled).toBe(false);
    expect(parseClubSettings('{"enabled": true}').enabled).toBe(true);
    expect(parseClubSettings('{}').enabled).toBe(true);
  });
  it('a cap is a whole number of tokens, 0 allowed (stops it)', () => {
    expect(parseClubSettings('{"monthlyTokenCap": 5000000.7}')).toEqual({ enabled: true, monthlyTokenCap: 5_000_000 });
    expect(parseClubSettings('{"monthlyTokenCap": "3000000"}').monthlyTokenCap).toBe(3_000_000);
    expect(parseClubSettings('{"monthlyTokenCap": 0}').monthlyTokenCap).toBe(0);
  });
  it('anything unreadable pauses: a typo never removes the cap', () => {
    for (const bad of ['{enabled:false', '[]', '"on"', '42', '{"monthlyTokenCap": -1}', '{"monthlyTokenCap": "lots"}']) {
      expect(parseClubSettings(bad)).toEqual({ enabled: false, monthlyTokenCap: 0 });
    }
  });
});

describe('clubDecision and the month', () => {
  it('paused first, then the cap, else ok', () => {
    expect(clubDecision({ enabled: false, monthlyTokenCap: 10 }, 0, 5)).toEqual({ ok: false, code: 'ai_paused' });
    expect(clubDecision({ enabled: true, monthlyTokenCap: 10 }, 10, 5)).toEqual({ ok: false, code: 'club_monthly_limit', retryAfterSec: 5 });
    expect(clubDecision({ enabled: true, monthlyTokenCap: 10 }, 9, 5)).toEqual({ ok: true });
    expect(clubDecision({ enabled: true, monthlyTokenCap: 0 }, 0, 5)).toMatchObject({ ok: false, code: 'club_monthly_limit' });
  });
  it('month start and seconds to the next month', () => {
    expect(monthStartOf('2026-12-16')).toBe('2026-12-01');
    expect(secondsToNextIsraelMonth('2026-12-31', 3600)).toBe(3600);
    expect(secondsToNextIsraelMonth('2027-02-27', 100)).toBe(86_400 + 100);
    expect(secondsToNextIsraelMonth('2028-02-28', 100)).toBe(86_400 + 100);
  });
});

describe('the model: Claude only', () => {
  it('the chat key wins, then the shared Anthropic key; an OpenAI key alone is not enough', () => {
    expect(coachApiKey({ AI_COACH_ANTHROPIC_API_KEY: 'coach', ANTHROPIC_API_KEY: 'shared' })).toBe('coach');
    expect(coachApiKey({ AI_COACH_ANTHROPIC_API_KEY: '  ', ANTHROPIC_API_KEY: 'shared' })).toBe('shared');
    expect(coachApiKey({ OPENAI_API_KEY: 'x' })).toBeNull();
    expect(defaultCoachModel({ OPENAI_API_KEY: 'x' })).toBeNull();
  });
  it('with both providers configured it is still Claude Haiku 4.5', () => {
    const m = defaultCoachModel({ OPENAI_API_KEY: 'x', ANTHROPIC_API_KEY: 'y' })!;
    expect(m).toMatchObject({ provider: 'anthropic', model: 'claude-haiku-4-5-20251001' });
  });
});

describe('the consent notice names the provider', () => {
  it('both languages name Anthropic and Claude, and the version moved past 1 so earlier consents ask again', () => {
    for (const body of [en.aiCoachChat.consentBody, he.aiCoachChat.consentBody]) {
      expect(body).toContain('Anthropic');
      expect(body).toContain('Claude');
    }
    expect(AI_COACH_NOTICE_VERSION).toBeGreaterThanOrEqual(2);
  });
});
