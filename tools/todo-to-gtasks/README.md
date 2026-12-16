# Microsoft To Do → Google Tasks

Copies every list, task and checklist item (subtasks) from Microsoft To Do to Google Tasks.

## Setup
1. `pip install -r requirements.txt`
2. **Microsoft:** open Graph Explorer (developer.microsoft.com/graph/graph-explorer), sign in, consent to `Tasks.Read`, copy the access token, then `export MS_TOKEN=...` (it lasts about an hour).
3. **Google:** in Google Cloud Console enable the *Google Tasks API*, create an OAuth client ID of type *Desktop app*, download it as `credentials.json` into this folder. Add yourself as a test user on the consent screen. First run opens a browser to sign in.

## Usage
```
python migrate.py --dry-run            # preview
python migrate.py                      # migrate everything
python migrate.py --list "Groceries" --merge --skip-completed
```
Options: `--merge` (reuse Google lists with the same title), `--list NAME` (repeatable), `--include-flagged`, `--skip-completed`.

## Mapping
Title, notes, due date (date only), completed state and checklist items map directly. Google Tasks has no priority, recurrence or reminders, so: high importance → `❗` title prefix; recurrence, reminder time, categories and links → lines in the notes.

Each task's notes end with `[ms-todo:<id>]`. Re-running skips tasks already migrated, so you can resume after the token expires. Don't delete these markers until you're done.

## Tests
`pytest tests`
