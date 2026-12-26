"""Report totals, lateness de-duplication and file exports. No database is touched."""
from datetime import date
from types import SimpleNamespace as NS

from app.services.shift_adjustment_service import current_late_logs


def _late(id, assignment_id, start="09:00", site_id=1):
    return NS(id=id, assignment_id=assignment_id, guard_id=1, shift_date=date(2026, 12, 1),
              site_id=site_id, scheduled_start=start)


def test_republished_lateness_is_reported_once():
    assert [x.id for x in current_late_logs([_late(3, 30), _late(2, None), _late(1, None, "08:57")])] == [3]
    assert [x.id for x in current_late_logs([_late(2, None), _late(1, None)])] == [2]
    assert [x.id for x in current_late_logs([_late(2, 20), _late(1, None, site_id=2)])] == [2, 1]
