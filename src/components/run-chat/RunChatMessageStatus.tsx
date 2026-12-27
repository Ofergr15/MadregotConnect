'use client';

import { createContext, useContext, useMemo } from 'react';
import { MessageProvider, MessageStatus, useChatContext, useMessageContext } from 'stream-chat-react';
import { AI_USER_ID } from '@/lib/stream/constants';

/** Whose "read" may be shown here (`readMarks` of POST /api/run-chat). Somebody who is not in it: no mark of theirs. */
export const ReadMarksContext = createContext<readonly string[]>([]);

/**
 * Stream's own ✓ / ✓✓ under my message, without the marks of whoever turned read receipts off, and without anybody's when
 * I am the one who did. A mark left out leaves no delivery either: that would tell the reading in grey.
 */
export function RunChatMessageStatus() {
  const shown = useContext(ReadMarksContext);
  const { client } = useChatContext('RunChatMessageStatus');
  const context = useMessageContext('RunChatMessageStatus');
  const me = client.user?.id ?? '';
  const value = useMemo(() => {
    const may = (u: { id: string }) => u.id === me || (shown.includes(me) && (u.id === AI_USER_ID || shown.includes(u.id)));
    return { ...context, readBy: context.readBy?.filter(may), deliveredTo: context.deliveredTo?.filter(may) };
  }, [context, shown, me]);
  return <MessageProvider value={value}><MessageStatus /></MessageProvider>;
}
