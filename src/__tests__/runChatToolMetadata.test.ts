import { describe, it, expect } from 'vitest';
import { getToolMetadata } from '@/lib/run-chat/tool-metadata';

describe('getToolMetadata', () => {
  it('returns English copy for a known tool', () => {
    expect(getToolMetadata('compare_runs', 'en')).toMatchObject({ label: 'Run comparison' });
  });
  it('returns Hebrew copy for a known tool when locale is he', () => {
    const m = getToolMetadata('compare_runs', 'he');
    expect(m.label).toBe('השוואת ריצות');
    expect(m.running).toBeTruthy();
    expect(m.complete).toBeTruthy();
  });
  it('treats any non-he locale as English', () => {
    expect(getToolMetadata('compare_runs', 'fr').label).toBe('Run comparison');
  });
  it('hides only the date tool', () => {
    expect(getToolMetadata('get_current_date', 'en').hidden).toBe(true);
    expect(getToolMetadata('get_recent_runs', 'en').hidden).toBeUndefined();
  });
  it('falls back for an unknown tool, in both locales', () => {
    expect(getToolMetadata('some_new_tool', 'en')).toEqual({ label: 'some new tool', running: 'Running tool', complete: 'Tool complete' });
    const he = getToolMetadata('some_new_tool', 'he');
    expect(he.label).toBe('some new tool');
    expect(he.running).toBe('מריץ כלי');
    expect(he.complete).toBe('הכלי הושלם');
  });
  it('has Hebrew and English entries for the same tools with all three strings', () => {
    for (const n of ['get_current_date','get_activity_details','analyze_activity_laps','get_planned_workout','analyze_activity_workout','get_activity_gpx','get_recent_runs','search_run_history','compare_runs','find_similar_workouts']) {
      for (const loc of ['en', 'he']) {
        const m = getToolMetadata(n, loc);
        expect(m.label && m.running && m.complete).toBeTruthy();
        expect(m.label).not.toBe(n.replaceAll('_', ' '));
      }
    }
  });
});
