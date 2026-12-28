import { NOT_SHOWN } from './phone-link-step';

/**
 * May this row of `onboarding_events` be read by the staff's joining screens (the funnel, the joiners list, a lead's timeline)?
 * A Garmin connect in the app is counted per try, reconnects of old members included. The funnel takes in whoever has a row, so
 * those rows would add people to it and move the time a watch was connected. It knows a connected watch from the member's own row.
 */
export function isShownStep(e: { step: string; meta?: unknown }): boolean {
  if (NOT_SHOWN.has(e.step)) return false;
  return !(e.step === 'garmin_connected' && (e.meta as { via?: unknown } | null | undefined)?.via === 'app');
}
