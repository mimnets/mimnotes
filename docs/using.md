# Using mimnotes

[← Back to README](../README.md)

Everything works offline and syncs when you are back online. If one note is edited on two devices, both versions are kept (one is named "… (conflict copy)").

## Folders

Each page has **its own folders**: Notes folders only show in Notes, Links folders in Links, and so on. Journal has no folders.

- **New folder**: the folder button on the page. The dialog has a **Create in** list: it starts at where you are (top level, the open folder, or the folder whose **⋯** you used), and you can pick any other folder or the top level. The folder button next to that list makes a new folder inside the one picked, without leaving the dialog (also when moving a secret from a note). **⋯** on a folder: new folder inside, rename, move, move up/down, sort A–Z, delete.
- **Order and moving**: with a mouse, drag a folder or a note by its name; on a touch screen, by its grip (six dots, on the right). Drop near the top or bottom of a row to put it before or after; drop on the middle of a folder to put it inside. A note dropped on a folder moves there. **Sort A–Z** goes back to alphabetical.
- Deleting a folder or note never deletes what is inside: it moves up one level.

## Notes

- **Sub-notes**: **⋯ → Add a sub-note**. A note with sub-notes opens like a folder.
- **Folder path** above the title (**Notes / Work / Keys**): click a folder to go to it (it is selected, so new notes go there, and shown in the list); **Notes** goes to the top level.
- **Move**: **⋯ → Move…**, or the **Move** link above the title.
- **Double-click** a note to edit it. Clicking outside the note (the list, the space beside it) saves it and shows it read. **Full window** hides everything else (`Esc` to leave).
- **Formatting bar** above the text while editing: heading (press again for smaller), bold, italic, strikethrough, bullet / numbered / checklist, quote, code, code block, link, table, divider, file, secret and Bangla typing. Press a button again to take it off; `Ctrl+Z` undoes. **Preview side by side** (last button, wide screens) shows the formatted note next to the text while you type. `Tab` or `Enter` in the title jumps to the text. Shortcuts: `Ctrl+B` bold, `Ctrl+I` italic, `Ctrl+K` link, `Ctrl+E` code.
- **Files in a note**: the 📎 button picks a file from Files or uploads one. You can also paste a screenshot or drop files into the text. Pictures show in the note, audio plays in the player, PDFs open in a tab. New uploads go to Files → *From notes*.

## Appearance

**⋯ Settings** opens on the section used last: **Appearance**, **Backup**, **Reminders**, **Account** (password, install, sign out) and **Tools** (Trash, Import, Logs).

**⋯ Settings → Appearance** (applies to all your devices): theme (same as device, light, **sepia**, dark), text size (S to XXL), app font, note font, writing font and note width (Narrow to Full width; **Wide** is the default). **Keep-style (Roboto)** is the default app font, like Google Keep. **Easy on the eyes** sets sepia, an easy-to-read font, larger text and shorter lines in one tap; **Reset** goes back.

Appearance is saved with your notes, so every device gets the same look and it is in the backups.

Menus and pickers (⋯, folder lists, questions) close when you click outside them. Dialogs you type into don't, so a stray click never loses what you typed.

## Views

Notes (list), Links, Files and Secrets each have **List · Grid · Table** buttons and a **Sort** menu. In a table, click a column title to sort by it (again to reverse). The choice is remembered on each device.

## Files

**Audio**, **Documents** and **Media** (photos and videos), up to 500 MB each.

- **Browse like folders on a computer**: the top shows folders and the files not in a folder. Click a folder to go in; the path bar (**Files › Music › Queen**) takes you back. In List view, ▸ opens a folder in place.
- **Upload**: the **Upload** button, **Upload folder**, or drop files and folders on the page. They go into the folder you are in. Big files go up in parts and continue after a dropped connection.
- **Audio player**: play, queue, shuffle, repeat, speed, ±10 s, lock-screen and headphone buttons. **Play all** in a folder includes its sub-folders.
- **Carries on where you left off**: each track remembers its place on this device, also after closing the app or playing something else in between. A track played to the end starts from the beginning; **×** (stop and clear the queue) forgets all places.
- **Media**: thumbnails in the grid; tap for the full-screen viewer (← / → or swipe).
- SVG, HEIC, MKV and similar are offered as downloads only.
- Files are kept on the server in `data/files/`. Google Drive gets all of them **except videos**.

## Links

Paste a link: title, description and picture are filled in. YouTube plays inside the app. **Tags** are suggested; filter by tag, folder or type. To put a link in a folder later (or make a new folder for it), use the move icon on the link or **Edit → Folder**.

## Secrets

API keys, passwords and variables, encrypted on your device with your Secrets passphrase. The server and the backups only hold scrambled data, including folder names.

- **Fingerprint / face unlock**: leave *Unlock with fingerprint or face on this device next time* ticked when you unlock.
- **Change passphrase** on the unlocked page. Other devices then unlock with the new one.
- **Secrets inside a note**: while editing, select the password or key and press the **lock** button in the toolbar. Name it and pick a Secrets folder. It is saved, encrypted, in Secrets, and the note keeps only a locked chip (`{{secret:…|name}}`). Click the chip in the note to unlock (fingerprint, one tap or the passphrase) and the value shows right there, with **Copy** and **Hide**. Locking Secrets (or the 10-minute auto-lock) hides it again. The chip's name is plain note text, so don't put anything secret in the name.
  - **Same key in several places**: every copy of the selected text in that note becomes the same chip. If the vault already has a secret with that exact value, you can link to it instead of saving a second copy.
  - **Use a secret in other notes**: press the lock button with nothing selected and pick a secret from the list. All chips point to the one secret, so editing its value in Secrets updates it everywhere.
  - **Commands with secrets**: chips also work inside code blocks and `inline code`. The **Copy** button on a code block, or selecting text and copying it, puts the real values in the clipboard (it unlocks first if needed), so a copied command runs as it is.
  - On the Secrets page, each secret shows **Used in** with links to those notes. Deleting it warns you how many notes still show it.
  - Text you typed before moving it may still be in older backups or exports of that note.

## Trash

**⋯ Settings → Tools → Trash**: anything deleted in the last 30 days (notes, journal days, links, files, secrets, folders, reminders). **Restore** brings it back on every device; **Delete forever** removes it now.

## Logs

**⋯ Settings → Tools → Logs**: what the server and your devices noticed (uploads, the music player, sync, backups, errors). See [Troubleshooting](troubleshooting.md).

## Bangla typing

Tap **A** (side menu or editor toolbar) or press **Ctrl+M**; it turns into **অ**. Words become Bangla when you press space (Avro Phonetic):

| Type | Get |
| --- | --- |
| `amar sOnar bangla` | আমার সোনার বাংলা |
| `kemon acho` | কেমন আছ |

Capital `O` gives ো. Passwords, links, tags and web addresses are left alone. Ctrl+Z undoes a word.

## Import

**⋯ Settings → Tools → Import notes**: Obsidian, Logseq, Notion, Bear, Joplin, Evernote, Google Keep, Simplenote, Markdown/text/HTML files and .zip exports. Folders and sub-pages are kept. Notes already here are moved into their folders, not copied.

## More room

Drag the divider to resize the list, hide the list, collapse the sidebar, or **⋯ Settings → Appearance → Menu position**.
