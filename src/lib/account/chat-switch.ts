/**
 * The second lock on the chats: a member's own deletion erases what they wrote in chats only with `self_delete_everything` on AND
 * `SELF_DELETE_CHATS=on`, exactly. Anything else is off, as it is today. There is no undo, and the app on the phones says that
 * chats are kept, so it is turned on only after an app version with the other text is out.
 */
export const selfDeleteErasesChats = (): boolean => process.env.SELF_DELETE_CHATS === 'on';
