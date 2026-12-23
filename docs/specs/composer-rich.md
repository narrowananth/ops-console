# Rich composer: Markdown as typed, grouped undo, pasted secrets and the composer extras

**Status:** shipped
**Design:** none. Everything sits in the Session composer of `07-workspace` and in Settings › Chat.

## Problem

The Session composer was plain text with chips. A code block, a list or a formula typed into it got no help: Enter
sent the message from inside a ``` fence, a list did not continue, Tab left the box. Undo was the browser's, which
ends at every redraw and can take a chip apart. Hebrew or Arabic read left to right. A key or token pasted into the
box went to the agent and the transcript as plain text.

Around the box, a key typed with the focus on the page went nowhere, a failed turn could only be sent again by
retyping it, an Approval that came in while the operator typed could catch a key meant for the message, a Session
reopened later gave no hint of where the operator had stopped reading, and a page left open across an update talked
to a daemon of another version without saying so.

## Behavior

1. **Rich text composer**, on by default in Settings › Chat: Markdown is styled as it is typed (code blocks, inline
   code, math, bold, headings, quotes, list markers). The message's text is what was typed; styling never changes it.
   Off, the box is plain text with chips as before.
2. **Code blocks**: in a ``` or ~~~ fence, Enter adds a line and keeps its indent, whatever the Send shortcut. Enter
   at the end of an opening fence nothing closes puts the closing fence in too, with the cursor between. Tab puts two
   spaces in; Shift+Tab takes up to two out.
3. **Code block language picker**: with the cursor in a code block, a Code chip under the box names its language and
   offers a searchable list. A pick writes the language on the opening fence. A language not on the list shows as
   itself.
4. **Lists and quotes**: Shift+Enter (or Enter, when Enter adds a line) in a list item splits it and starts the next
   item with the next marker; a task item's box comes back unticked. In an empty item it lifts the item one level, or
   at the top level leaves the list. A quote continues the same way. Tab and Shift+Tab on list items move each selected
   item a level in or out; outside a list Tab keeps its own meaning.
5. **Markdown keys**: with a selection, mod+B, mod+I, mod+E and mod+Shift+X wrap it in `**`, `_`, `` ` `` and `~~`,
   or unwrap it when it is already wrapped. With nothing selected they stay the page's keys.
6. **Math**: `$…$` on one line (no space just inside either `$`, no digit right after the closing one, so prices stay
   text) and `$$…$$` are styled as math. A `$` word inside math is not a skill mention.
7. **Text direction**: the box, its placeholder and each message read in their own direction (`dir="auto"`).
8. **Grouped undo**: mod+Z and mod+Shift+Z (Ctrl+Y off macOS) step through the composer's own history. Letters of a
   word and the space after it are one step; a pause of a second starts another; deleting groups the same way. A
   paste, a chip, a list or code edit and anything the page puts in are each a step, so a chip comes back whole. A
   send empties the history.
9. **Send shortcut** in Settings › Chat: Enter (Shift+Enter adds a line), mod+Enter once the message has a line break,
   or mod+Enter always. The send button's hint and the placeholders name the key the choice sends with.
10. **Pasted secrets**: a pasted private key, cloud key, Git host token, chat token, payment key, API key, JWT or the
    password of a connection string goes to the daemon, which keeps it for the Session as it keeps a Masked field's
    answer. The message carries its Secret placeholder, drawn as a chip naming the kind. A click on the chip opens a
    dialog with the kind and the length, never the value: Remove from message, Keep masked, and, while this page still
    holds the value, Paste as is. If the daemon cannot keep it, nothing is pasted and the box says why.
11. **Image resize**: an attached PNG, JPEG or WebP over 2000px on its long edge is scaled down before upload, under
    its own name and type, unless Settings › Chat › Resize image attachments is off.
12. **Image annotation**: an attached image opened from its chip offers Annotate: a pen in three colours, Undo, Clear,
    Cancel and Save. Save puts a PNG of the drawing in place of the file, under the same name, and uploads it again.
13. **Type-to-focus**: a character typed, or a paste made, with the focus on nothing that takes text lands in the
    composer. Keys stay with a terminal, the right panel, the lists, the sidebar, a menu or a dialog, and a key any
    Keybinding rule claims stays the shortcut's. A side chat's composer leaves stray keys alone.
14. **Retry**: a failed turn's alert offers Retry, which sends the operator's last message again with its skill.
15. **Typing guard**: an Approval that comes in while the operator types in the Session's composer is held, its
    buttons off, with a line saying why. It unlocks after a pause of 1.5 seconds, a send, or the focus leaving the box.
    Digits typed in the composer never pick an option of the Question panel.
16. **New since your last visit**: each browser keeps, per Session, the newest message time the operator saw while the
    page was in view. Opening the Session again draws the marker above the first agent message that came or finished
    after it. It is picked once per visit; messages that arrive while the page is hidden move it to the first of them.
    A first visit has no marker. Times are the daemon's.
17. **Version notice**: when the page and the daemon run different versions, a banner above every page names both.
    Reload when the daemon is newer; `ops-console update` when it is older. Closing it hides that pair of versions for
    good. A checkout's build is `dev`, as its daemon is, so development shows none.

## Settled

- **Settings › Chat keys**: `chat.send-shortcut`, `chat.composer-rich-text` and `chat.resize-images`, kept per browser
  like Follow-up behaviour.
- **Editor model**: the composer stays a contenteditable with chips; Markdown edits work on its plain text and styling
  is painted with CSS highlights. A message over 30,000 characters is left unstyled.
- **Pasted secret values** stay in the page's memory only, for Paste as is: never in the stored draft, the undo
  history or the browser's storage. After a reload the chip still masks, without Paste as is.
- **Typing guard** holds only Approvals first seen while typing; one already on screen is never locked.
- **Version**: the page is built as `OPS_CONSOLE_VERSION`, which packaging sets to the release version.

## Not required

- **A block-document editor**: the composer keeps plain text with styling; headings and lists are not rendered as
  blocks.
- **Pasted secret detection by entropy**: only the named shapes are caught. A secret of another shape pastes as text.
- **A visit marker across browsers**: each browser keeps its own.

## Safety

A pasted secret reaches the agent only as its Secret placeholder; the daemon swaps the value back only in a call it runs
itself (ADR 0004). Paste as is is the operator's own choice. Otherwise no change.

## API

### `POST /sessions/:id/pasted-secrets`

Scope `sessions`. The body is a secret; nothing logs or returns it.

```json
{ "value": "the pasted secret, 1 to 16384 characters" }
```

Response `200`:

```json
{ "data": { "placeholder": "{{secret:3}}" } }
```

| Status | Error code | When |
| ------ | ---------- | ---- |
| 400    | `validation_failed` | The value is empty or over 16384 characters |
| 404    | `not_found` | No such Session |

## UI

- **Session composer**: styled Markdown, the Code chip while the cursor is in a code block, pasted secret chips, hints
  naming the send key, Retry in the failed-turn alert, held Approvals.
- **Pasted secret dialog**: kind, length, the placeholder; Remove from message, Keep masked, Paste as is.
- **Annotate dialog**: opened from the attachment viewer's Annotate button.
- **Conversation**: the "New since your last visit" divider.
- **Every page**: the version notice under the header.
- **Settings › Chat**: Send shortcut (dropdown), Rich text composer and Resize image attachments (toggles).

## Rejected

- **A ProseMirror or Tiptap editor**: a second document model beside the chips, the stash, recall and copied messages,
  which all work on plain text.
- **Masking pasted secrets in the page only**: the agent would still get the value; the daemon has to keep it.

## Glossary

- **Rich text composer**: the composer styling Markdown as it is typed, with code block, list and Markdown keys.
- **Send shortcut**: which key sends a message from the composer.
- **Pasted secret**: a secret pasted into the composer that the daemon keeps, the message carrying its Secret
  placeholder.
- **Typing guard**: holding an Approval that arrives while the operator types.
- **Visit marker**: the "New since your last visit" divider.
- **Version notice**: the banner shown while the page and the daemon run different versions.
