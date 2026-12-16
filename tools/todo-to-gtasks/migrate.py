#!/usr/bin/env python3
"""Migrate Microsoft To Do lists/tasks to Google Tasks.

Microsoft side: set MS_TOKEN to a Graph access token with Tasks.Read
(e.g. copied from Graph Explorer). Google side: OAuth client in credentials.json.
"""
import argparse
import html
import os
import re
import sys
import time

GRAPH = "https://graph.microsoft.com/v1.0/me/todo"
SCOPES = ["https://www.googleapis.com/auth/tasks"]
MARK = "[ms-todo:{}]"
DAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]


# ---------- pure helpers (unit-tested) ----------
def html_to_text(s):
    s = re.sub(r"(?is)<(script|style|head).*?</\1>", "", s or "")
    s = re.sub(r"(?i)<br\s*/?>|</(p|div|li|h\d)>", "\n", s)
    s = re.sub(r"<[^>]+>", "", s)
    s = html.unescape(s).replace("\r", "")
    return re.sub(r"\n{3,}", "\n\n", s).strip()


def format_recurrence(rec):
    if not rec:
        return ""
    p, r = rec.get("pattern", {}), rec.get("range", {})
    n = p.get("interval", 1) or 1
    t = p.get("type", "")
    days = ", ".join(d.capitalize() for d in p.get("daysOfWeek", []))
    unit = {"daily": "day", "weekly": "week", "absoluteMonthly": "month",
            "relativeMonthly": "month", "absoluteYearly": "year",
            "relativeYearly": "year"}.get(t, t)
    out = "every " + (unit if n == 1 else f"{n} {unit}s")
    if t == "weekly" and days:
        out += f" on {days}"
    elif t in ("absoluteMonthly", "absoluteYearly") and p.get("dayOfMonth"):
        out += f" on day {p['dayOfMonth']}"
    elif t in ("relativeMonthly", "relativeYearly") and days:
        out += f" on the {p.get('index', 'first')} {days}"
    if t.endswith("Yearly") and p.get("month"):
        out += f" (month {p['month']})"
    if r.get("type") == "endDate":
        out += f", until {r.get('endDate')}"
    elif r.get("type") == "numbered":
        out += f", {r.get('numberOfOccurrences')} times"
    return "Repeats: " + out


def graph_date(dt):
    """Graph {'dateTime': '2026-01-05T00:00:00.0000000', ...} -> 'YYYY-MM-DD'."""
    return dt["dateTime"][:10] if dt and dt.get("dateTime") else None


def rfc3339(date):
    return f"{date}T00:00:00.000Z" if date else None


def map_task(t, checklist=()):
    """Return (google_task_body, [subtask_bodies]) for one MS task."""
    title = t.get("title") or "(untitled)"
    if t.get("importance") == "high":
        title = "❗ " + title
    body = t.get("body") or {}
    content = body.get("content") or ""
    notes = html_to_text(content) if body.get("contentType") == "html" else content.strip()
    extra = []
    rec = format_recurrence(t.get("recurrence"))
    if rec:
        extra.append(rec)
    if t.get("reminderDateTime"):
        d = t["reminderDateTime"]["dateTime"][:16].replace("T", " ")
        extra.append(f"Reminder: {d} ({t['reminderDateTime'].get('timeZone', 'UTC')})")
    if t.get("categories"):
        extra.append("Categories: " + ", ".join(t["categories"]))
    for lr in t.get("linkedResources") or []:
        extra.append("Link: " + " ".join(x for x in (lr.get("displayName"), lr.get("webUrl")) if x))
    notes = "\n\n".join(x for x in [notes, "\n".join(extra), MARK.format(t["id"])] if x)
    g = {"title": title, "notes": notes}
    due = graph_date(t.get("dueDateTime"))
    if due:
        g["due"] = rfc3339(due)
    if t.get("status") == "completed":
        g["status"] = "completed"
        done = graph_date(t.get("completedDateTime"))
        if done:
            g["completed"] = rfc3339(done)
    subs = []
    for c in checklist:
        s = {"title": c.get("displayName") or "(untitled)",
             "notes": MARK.format(f"{t['id']}/{c['id']}")}
        if c.get("isChecked"):
            s["status"] = "completed"
        subs.append(s)
    return g, subs


def marker_of(notes):
    m = re.search(r"\[ms-todo:([^\]]+)\]", notes or "")
    return m.group(1) if m else None


# ---------- Microsoft Graph ----------
def graph_get(url, token, params=None):
    import requests
    while True:
        r = requests.get(url, headers={"Authorization": f"Bearer {token}"}, params=params, timeout=60)
        if r.status_code == 429:
            time.sleep(int(r.headers.get("Retry-After", "5")))
            continue
        if r.status_code == 401:
            sys.exit("Microsoft token expired or invalid. Get a fresh MS_TOKEN and re-run (progress is resumable).")
        r.raise_for_status()
        return r.json()


def graph_all(url, token, params=None):
    while url:
        data = graph_get(url, token, params)
        yield from data.get("value", [])
        url, params = data.get("@odata.nextLink"), None


# ---------- Google Tasks ----------
def google_service():
    from google.auth.transport.requests import Request
    from google.oauth2.credentials import Credentials
    from google_auth_oauthlib.flow import InstalledAppFlow
    from googleapiclient.discovery import build
    creds = None
    if os.path.exists("token.json"):
        creds = Credentials.from_authorized_user_file("token.json", SCOPES)
    if not creds or not creds.valid:
        if creds and creds.expired and creds.refresh_token:
            creds.refresh(Request())
        else:
            creds = InstalledAppFlow.from_client_secrets_file("credentials.json", SCOPES).run_local_server(port=0)
        with open("token.json", "w") as f:
            f.write(creds.to_json())
    return build("tasks", "v1", credentials=creds)


def gcall(req, tries=6):
    from googleapiclient.errors import HttpError
    for i in range(tries):
        try:
            return req.execute()
        except HttpError as e:
            if e.resp.status in (403, 429, 500, 503) and i < tries - 1:
                time.sleep(2 ** i)
                continue
            raise


def google_list_id(svc, title, merge, cache={}):
    if not cache:
        tok = None
        while True:
            r = gcall(svc.tasklists().list(maxResults=100, pageToken=tok))
            cache.update({x["title"]: x["id"] for x in r.get("items", [])})
            tok = r.get("nextPageToken")
            if not tok:
                break
    if merge and title in cache:
        return cache[title]
    lid = gcall(svc.tasklists().insert(body={"title": title}))["id"]
    cache[title] = lid
    return lid


def existing_markers(svc, lid):
    out, tok = {}, None
    while True:
        r = gcall(svc.tasks().list(tasklist=lid, showCompleted=True, showHidden=True,
                                   maxResults=100, pageToken=tok))
        for x in r.get("items", []):
            m = marker_of(x.get("notes"))
            if m:
                out[m] = x["id"]
        tok = r.get("nextPageToken")
        if not tok:
            return out


# ---------- main ----------
def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--dry-run", action="store_true", help="show what would be created; no Google writes")
    ap.add_argument("--merge", action="store_true", help="reuse Google lists with the same title")
    ap.add_argument("--list", action="append", dest="lists", help="only this list (repeatable)")
    ap.add_argument("--include-flagged", action="store_true", help="include the 'Flagged emails' list")
    ap.add_argument("--skip-completed", action="store_true")
    a = ap.parse_args()

    token = os.environ.get("MS_TOKEN")
    if not token:
        sys.exit("Set MS_TOKEN to a Microsoft Graph access token (scope Tasks.Read).")
    svc = None if a.dry_run else google_service()

    total = 0
    for lst in graph_all(f"{GRAPH}/lists", token):
        name = lst["displayName"]
        if lst.get("wellknownListName") == "flaggedEmails" and not a.include_flagged:
            continue
        if a.lists and name not in a.lists:
            continue
        tasks = list(graph_all(f"{GRAPH}/lists/{lst['id']}/tasks", token, {"$expand": "linkedResources"}))
        if a.skip_completed:
            tasks = [t for t in tasks if t.get("status") != "completed"]
        print(f"== {name}: {len(tasks)} tasks")
        lid, seen, prev = None, {}, None
        if svc:
            lid = google_list_id(svc, name, a.merge)
            seen = existing_markers(svc, lid)
        for t in tasks:
            cl = list(graph_all(f"{GRAPH}/lists/{lst['id']}/tasks/{t['id']}/checklistItems", token))
            body, subs = map_task(t, cl)
            print(f"  - {body['title']}" + (f"  (+{len(subs)} subtasks)" if subs else ""))
            if not svc:
                continue
            pid = seen.get(t["id"])
            if not pid:
                kw = {"tasklist": lid, "body": body}
                if prev:
                    kw["previous"] = prev
                pid = gcall(svc.tasks().insert(**kw))["id"]
                total += 1
            prev = pid
            sprev = None
            for s, c in zip(subs, cl):
                key = f"{t['id']}/{c['id']}"
                if key in seen:
                    sprev = seen[key]
                    continue
                kw = {"tasklist": lid, "body": s, "parent": pid}
                if sprev:
                    kw["previous"] = sprev
                sprev = gcall(svc.tasks().insert(**kw))["id"]
    print("Dry run, nothing written." if a.dry_run else f"Done: {total} tasks created.")


if __name__ == "__main__":
    main()
