import { noteSwallowed } from '@/lib/errors/swallowed';

/**
 * F-13: an academy send that did not reach the watch raises the alert a club send raises (push-workouts). Behind
 * `routed_alerts_all_roles`, which is off. `about` keeps one alert per week or per trainee: a retry replaces it.
 * Never throws: the workout is saved either way.
 */
export async function alertAcademyWatchFailed(p: { about: string; failed: number; total: number }): Promise<void> {
  if (p.failed < 1) return;
  try {
    const { alertsByEveryRole } = await import('@/lib/notifications/routing');
    if (!(await alertsByEveryRole())) return;
    const [{ notifyStaff }, { deliveryFailedCopy }] = await Promise.all([import('@/lib/notifications/staff'), import('@/lib/notifications/copy')]);
    await notifyStaff({
      kind: 'workout_delivery_failed',
      url: '/dashboard/academy',
      tag: `academy-delivery-failed-${p.about}`,
      category: 'management',
      pushOnly: true,
      copy: (locale) => deliveryFailedCopy(locale, { failed: p.failed, total: p.total }),
    });
  } catch (err) {
    noteSwallowed('academy.watch-failed-alert', err);
  }
}
