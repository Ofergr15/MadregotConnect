# Task 245 — web group chat: mute toggle + quiet unread badge

**Q:** The web group chat lives at `/chat` and `/chat/<groupId>` (the URL a chat push already opens, `groupChatUrl`). Should it get a tab in the header/bottom bar?
**Safe default (shipped):** no tab — a tab needs a `role_tab_permissions` migration and a product call. The page is reached from a chat push or a link, and is closed unless `native_pack_chat` is on for the member; the bell needs `native_chat_mute`.
