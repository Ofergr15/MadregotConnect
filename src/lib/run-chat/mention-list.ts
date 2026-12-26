import { createMentionsMiddleware, MentionsSearchSource, type Channel, type MessageComposer, type MentionSuggestion } from 'stream-chat';
import { AI_USER_ID } from '@/lib/stream/constants';

/** The "@" list of a run chat without the assistant: it is a member of the channel, so Stream offers it by itself. */
export class PeopleMentions extends MentionsSearchSource {
  constructor(channel: Channel) {
    super(channel, { trigger: '@' });
  }

  filterQueryResults(items: MentionSuggestion[]) {
    return super.filterQueryResults(items).filter((item) => item.id !== AI_USER_ID);
  }
}

/** For every composer of the client (the chat's and each thread's): who the "@" list offers. */
export const mentionListSetup = (withAi: boolean) => ({ composer }: { composer: MessageComposer }) => {
  composer.textComposer.middlewareExecutor.replace([
    createMentionsMiddleware(composer.channel, withAi ? undefined : { searchSource: new PeopleMentions(composer.channel) }) as never,
  ]);
};
