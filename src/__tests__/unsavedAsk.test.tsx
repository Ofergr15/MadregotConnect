// @vitest-environment happy-dom
// A typed message (FeelAndTalk) and a typed record (PrEditSheet) are asked about before they are dropped.
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import he from '../../messages/he.json';

let thread: { data?: unknown; error?: unknown } = {};
vi.mock('@/lib/api', async (load) => ({ ...(await load<object>()), apiHeaders: async () => ({}), useApi: () => ({ ...thread, mutate: vi.fn() }) }));
let mayClose: (() => boolean) | undefined;
vi.mock('@/components/ui', async (load) => ({
  ...(await load<object>()),
  Sheet: ({ children, beforeClose }: { children?: ReactNode; beforeClose?: () => boolean }) => { mayClose = beforeClose; return <div>{children}</div>; },
}));
import { FeelAndTalk } from '@/components/trainee/FeelAndTalk';
import { PrEditSheet } from '@/components/profile/PrEditSheet';

const show = (node: ReactNode) => render(<NextIntlClientProvider locale="he" messages={he} timeZone="Asia/Jerusalem">{node}</NextIntlClientProvider>);
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
/** A send that is answered when the test says so. */
const held = () => {
  let answer!: (r: Response) => void;
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((r) => { answer = r; })));
  return async (status: number) => { await vi.waitFor(() => expect(answer).toBeTruthy()); answer(new Response('{}', { status })); };
};

describe('FeelAndTalk', () => {
  const open = (onClose: () => void) => show(<FeelAndTalk athleteId="a" date="2026-12-20" dayLabel="ראשון" workoutName="קל" coachName={null} data={{} as never} onClose={onClose} />);
  it('asks before a typed message is dropped', () => {
    thread = { data: { viewerId: 'a', messages: [] } };
    const onClose = vi.fn();
    open(onClose);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'שאלה' } });
    fireEvent.click(screen.getByRole('button', { name: 'דילוג' }));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: he.unsaved.messageStay }));
    expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe('שאלה');
    fireEvent.click(screen.getByRole('button', { name: 'דילוג' }));
    fireEvent.click(screen.getByRole('button', { name: he.unsaved.messageLeave }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
  it.each([[200, 1], [500, 0]])('while it is being sent nothing is asked: %s closes %s times, and a failed one stays', async (status, times) => {
    thread = { data: { viewerId: 'a', messages: [] } };
    const answer = held();
    const onClose = vi.fn();
    open(onClose);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'שאלה' } });
    fireEvent.click(screen.getByRole('button', { name: he.trainee.feel.send }));
    fireEvent.click(screen.getByRole('button', { name: 'דילוג' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    await answer(status);
    await vi.waitFor(() => expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe(status === 200 ? '' : 'שאלה'));
    await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(times));
    if (status === 500) await screen.findByRole('alert');
  });
  it('nothing typed: closes at once; a failed conversation is said', () => {
    thread = { error: new Error('x') };
    const onClose = vi.fn();
    open(onClose);
    expect(screen.getByText(he.trainee.feel.talkUnread)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'דילוג' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('PrEditSheet', () => {
  it('asks only when something was typed', async () => {
    const onOpenChange = vi.fn();
    show(<PrEditSheet open onOpenChange={onOpenChange} athleteId="a" onSaved={() => {}} prs={[{ key: '10k', label: '10K', seconds: 2518, date: '2026-01-02' }]} />);
    fireEvent.click(screen.getByRole('button'));
    expect(mayClose!()).toBe(true);
    fireEvent.change(screen.getByPlaceholderText('41:58'), { target: { value: '40:10' } });
    let may = true;
    await vi.waitFor(() => { may = mayClose!(); expect(may).toBe(false); });
    fireEvent.click(await screen.findByRole('button', { name: he.unsaved.changeStay }));
    expect((screen.getByPlaceholderText('41:58') as HTMLInputElement).value).toBe('40:10');
    mayClose!();
    fireEvent.click(await screen.findByRole('button', { name: he.unsaved.changeLeave }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
  it.each([[200, true], [500, false]])('while it is being saved nothing is asked: %s, closed: %s', async (status, closed) => {
    const answer = held();
    const onOpenChange = vi.fn();
    show(<PrEditSheet open onOpenChange={onOpenChange} athleteId="a" onSaved={() => {}} prs={[{ key: '10k', label: '10K', seconds: 2518, date: '2026-01-02' }]} />);
    fireEvent.click(screen.getByRole('button'));
    fireEvent.change(screen.getByPlaceholderText('41:58'), { target: { value: '40:10' } });
    const save = screen.getByRole<HTMLButtonElement>('button', { name: he.common.save });
    fireEvent.click(save);
    await vi.waitFor(() => expect(save.disabled).toBe(true));
    expect(mayClose!()).toBe(false);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await answer(status);
    if (closed) await vi.waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    else {
      await screen.findByText(he.profile.prSaveFailed);
      expect(onOpenChange).not.toHaveBeenCalled();
      expect((screen.getByPlaceholderText('41:58') as HTMLInputElement).value).toBe('40:10');
    }
  });
});
