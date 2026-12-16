import os, sys
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from migrate import html_to_text, format_recurrence, map_task, marker_of


def test_html():
    assert html_to_text("<p>Hi&amp;bye</p><p>x<br>y</p>") == "Hi&bye\nx\ny"


def test_recurrence():
    r = {"pattern": {"type": "weekly", "interval": 2, "daysOfWeek": ["monday"]}, "range": {"type": "noEnd"}}
    assert format_recurrence(r) == "Repeats: every 2 weeks on Monday"
    assert format_recurrence(None) == ""


def test_map_task():
    t = {"id": "T1", "title": "Pay", "importance": "high", "status": "completed",
         "body": {"contentType": "text", "content": "note"},
         "dueDateTime": {"dateTime": "2026-01-05T00:00:00.0000000", "timeZone": "UTC"},
         "completedDateTime": {"dateTime": "2026-01-04T10:00:00.0000000", "timeZone": "UTC"},
         "reminderDateTime": {"dateTime": "2026-01-05T09:00:00.0000000", "timeZone": "UTC"},
         "categories": ["Red"]}
    g, subs = map_task(t, [{"id": "C1", "displayName": "a", "isChecked": True}])
    assert g["title"] == "❗ Pay" and g["due"] == "2026-01-05T00:00:00.000Z"
    assert g["status"] == "completed" and "Reminder: 2026-01-05 09:00" in g["notes"]
    assert marker_of(g["notes"]) == "T1"
    assert subs == [{"title": "a", "notes": "[ms-todo:T1/C1]", "status": "completed"}]
