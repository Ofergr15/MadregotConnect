/**
 * The owner's monitoring screen (a private page outside the app and outside this server), opened on one fault.
 * Private to the owner: anybody else who gets the link sees nothing. The page reads `#issue-<number>`; an id of another
 * shape opens the page itself. The iPhone app opens this address only from an owner alert (MonitorPage in PushTap.swift).
 */
export const MONITOR_PAGE = 'https://claude.ai/artifact/NHyFVCSDYKHuYqv73ysZDp';

export const monitorLink = (issueKey: string): string =>
  /^\d{1,20}$/.test(issueKey) ? `${MONITOR_PAGE}#issue-${issueKey}` : MONITOR_PAGE;
