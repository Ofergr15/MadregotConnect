/**
 * A kept draft that is being approved right now (POST /api/admin/content/drafts replays it through its own route). Whoever approves
 * must be able to publish it themselves: the gate refuses here instead of keeping it once more as a second draft. Marked on the
 * request object in this server, so nobody can ask for it from outside.
 */
const replays = new WeakSet<Request>();
export const asApproval = (r: Request): Request => { replays.add(r); return r; };
export const isApproval = (r: Request): boolean => replays.has(r);

/** The answer; the code is the one the website and the app already say in words ("this account can't approve this"). */
export const MAY_NOT_APPROVE = { error: 'May not publish this', code: 'track_audience_not_yours' } as const;
/** Whether they can publish it could not be read: nothing goes out, and it is not "you may not". 409, because it surely did not go out. */
export const APPROVER_NOT_READ = { error: 'Not read, nothing was published', code: 'track_audience_not_read' } as const;
