// R128-02: the event form sends only what was changed, so a change that waits from the app is not put back.
import { describe, expect, it } from 'vitest';
import { eventChanges, type EditableEvent, type EventFormValues } from '@/lib/events/edit-changes';

const opened: EditableEvent = { id: 'e1', kind: 'lecture', name: 'Talk ', date: '2027-01-10', location: 'Club', description: null, capacity: 20, lat: 32.1, lng: 34.8 };
const form = (over: Partial<EventFormValues> = {}): EventFormValues =>
  ({ kind: 'lecture', name: 'Talk', date: '2027-01-10', location: 'Club', description: '', capacity: '20', point: null, ...over });

describe('eventChanges', () => {
  it('an untouched form sends nothing, the pin included', () => expect(eventChanges(opened, form())).toEqual({}));
  it('one changed field is sent alone', () => expect(eventChanges(opened, form({ date: '2027-01-11' }))).toEqual({ date: '2027-01-11' }));
  it('cleared places and description are sent as null', () =>
    expect(eventChanges({ ...opened, description: 'x' }, form({ capacity: '' }))).toEqual({ description: null, capacity: null }));
  it('a pasted link sends its pin', () => expect(eventChanges(opened, form({ point: { lat: 1, lng: 2 } }))).toEqual({ lat: 1, lng: 2 }));
  it('a field of an unanswered save goes again, also when typed back', () =>
    expect(eventChanges(opened, form(), new Set(['date', 'capacity']))).toEqual({ date: '2027-01-10', capacity: 20 }));
  it('a pin of an unanswered save whose link was cleared goes back to the pin that was there, or to none', () => {
    const sent = new Set(['lat', 'lng']);
    expect(eventChanges(opened, form(), sent)).toEqual({ lat: 32.1, lng: 34.8 });
    expect(eventChanges({ ...opened, lat: null, lng: null }, form(), sent)).toEqual({ lat: null, lng: null });
    expect(eventChanges(opened, form({ point: { lat: 1, lng: 2 } }), sent)).toEqual({ lat: 1, lng: 2 });
  });
});
