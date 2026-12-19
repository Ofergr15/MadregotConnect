import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';
import en from '../../messages/en.json';
import { FeedbackCard, type TraineeFeedback } from '@/components/academy/FeedbackCard';
import { ACTION_LABELS, EFFORT_LABELS, EXECUTION_LABELS, lapLabel } from '@/lib/academy/feedback';

const base: TraineeFeedback = {
  execution: [],
  effort: null,
  action: null,
  lapComments: [],
  note: '',
  sentAt: null,
};

function html(locale: 'he' | 'en', fb: TraineeFeedback, props: { heading?: string } = {}) {
  return renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={locale === 'he' ? he : en} timeZone="Asia/Jerusalem">
      <FeedbackCard feedback={fb} {...props} />
    </NextIntlClientProvider>,
  );
}

describe('FeedbackCard copy', () => {
  it('has the same keys in both locales', () => {
    expect(Object.keys(en.feedbackCard).sort()).toEqual(Object.keys(he.feedbackCard).sort());
  });

  it('heading names the mentor, or not', () => {
    expect(html('he', { ...base, mentorName: 'Dana' })).toContain('המשוב שלך מDana');
    expect(html('en', { ...base, mentorName: 'Dana' })).toContain('Your feedback from Dana');
    expect(html('en', base)).toContain('Your feedback');
    expect(html('en', base, { heading: 'Custom' })).toContain('Custom');
  });

  it('empty card and section labels follow the locale', () => {
    expect(html('he', base)).toContain('המלווה עוד לא כתב');
    expect(html('en', base)).toContain("Your mentor hasn&#x27;t written");
    const fb: TraineeFeedback = { ...base, note: 'nice', action: 'keep', sentAt: new Date().toISOString() };
    const out = html('en', fb);
    expect(out).toContain("What&#x27;s next");
    expect(out).toContain('Today');
    expect(html('he', fb)).toContain('היום');
  });

  it('words every chip: the lib Hebrew as before, and no Hebrew in English', () => {
    const tags = Object.keys(EXECUTION_LABELS) as (keyof typeof EXECUTION_LABELS)[];
    const actions = Object.keys(ACTION_LABELS) as (keyof typeof ACTION_LABELS)[];
    for (const effort of Object.keys(EFFORT_LABELS) as (keyof typeof EFFORT_LABELS)[]) {
      for (const action of actions) {
        const fb: TraineeFeedback = { ...base, execution: tags, effort, action, lapComments: [{ index: 3, text: 'nice' }] };
        const hebrew = html('he', fb);
        for (const tag of tags) expect(hebrew).toContain(`>${EXECUTION_LABELS[tag]}<`);
        expect(hebrew).toContain(`>${EFFORT_LABELS[effort]}<`);
        expect(hebrew).toContain(`>${ACTION_LABELS[action]}<`);
        expect(hebrew).toContain(`>${lapLabel(3)}<`);
        const english = html('en', fb);
        expect(english).toContain('>Rep 4<');
        expect(english).not.toMatch(/[\u0590-\u05FF]/);
        expect(english).not.toContain('feedbackCard.');
      }
    }
  });
});
