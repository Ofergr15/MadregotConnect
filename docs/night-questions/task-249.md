# Task 249 — @mentions in the web chat and comments

**Q:** In the web group chat a tag only pushes the tagged member once the server side lands (#317, which replaces #252's send). Until then a tag is a normal message (everyone in the room gets the usual push, the tagged member gets no "tagged you"). Turn `chat_mentions` on only after #317 is deployed?
**Safe default (shipped):** the chat @-autocomplete is behind the new `chat_mentions` flag (default off). Tags are always RENDERED as `@Name` (never the raw `@[Name](id)` token), since app users can already send them. Feed comments keep their existing autocomplete (club roster, member-gated `/api/athletes/discover`), now with keyboard picking and ARIA; an `@` inside an email no longer opens it.
