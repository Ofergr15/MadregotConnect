'use client';

import { createContext, useContext, type ReactNode } from 'react';

interface RunChatSession {
  chatId: string;
  supabaseToken: string;
  /** The signed-in member is the runner whose run this is. */
  ownRun: boolean;
}

const RunChatSessionContext = createContext<RunChatSession | null>(null);

/** Lets attachments rendered deep inside Stream's tree call our APIs as the signed-in user. */
export function RunChatSessionProvider({
  chatId,
  supabaseToken,
  ownRun,
  children,
}: RunChatSession & { children: ReactNode }) {
  return (
    <RunChatSessionContext.Provider value={{ chatId, supabaseToken, ownRun }}>
      {children}
    </RunChatSessionContext.Provider>
  );
}

export function useRunChatSession(): RunChatSession | null {
  return useContext(RunChatSessionContext);
}
