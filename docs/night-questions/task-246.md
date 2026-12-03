# Task 246 — web group chat: send photos + in-page viewer

**Q:** With `native_chat_photos` OFF, a photo someone sent from the app shows as a grey "תמונה" placeholder on the web (the links are not even signed). Should the web show received photos to everyone and gate only SENDING?
**Safe default (shipped):** both reading and sending behind the flag, so a flag-off member never mints signed links. The viewer has no save/share: a signed private-bucket link is never opened in a tab or handed out.
