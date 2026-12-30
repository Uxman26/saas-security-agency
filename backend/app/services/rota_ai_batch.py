"""AI Rota: turn a pasted request into draft shifts for one rota, without saving anything.

A request may hold many instructions, one per line or sentence, and each instruction may
list many dates, for example::

    Create a shift for Muhammad Uzair at Park Grand Heathrow on 2026-11-03 20:00-08:00,
    2026-11-04 20:00-08:00 and 2026-11-05 20:00-08:00.
    Schedule Alex and Jordan at North Gate Monday 09:00-17:00.
    Book Sarah at Warehouse from Monday to Friday 9am-5pm.

Every instruction is matched to one site and its staff, and every date in it becomes a
proposed shift row. Rows say what is wrong with them (unknown person, outside the rota's
dates, a clash with work already published elsewhere) and offer choices when a name fits
more than one record. The rota page shows the rows for review and puts the chosen ones on
the rota as draft shifts, so nothing reaches Assignments until the rota is published.

The old single-shift assistant created loose assignments straight away and matched every
name in a pasted list to every shift; this replaces it on the rota page.
"""

from __future__ import annotations

import json
import re
from datetime import date, timedelta
from difflib import SequenceMatcher
from typing import Any, Optional

from fastapi import HTTPException
from sqlalchemy.orm import Session

from app.models import Assignment, Guard, RotaPlan, Site
from app.services.assistant_rota import _parse_times, _today_in_zone, intervals_overlap, same_person_name
from app.services.company_service import get_company_by_user_id

MAX_ROWS = 400

_MONTHS = {
    m: i
    for i, m in enumerate(
        [
            "january",
            "february",
            "march",
            "april",
            "may",
            "june",
            "july",
            "august",
            "september",
            "october",
            "november",
            "december",
        ],
        1,
    )
}
_MONTHS.update({k[:3]: v for k, v in list(_MONTHS.items())})
_WEEKDAYS = {
    "monday": 0,
    "tuesday": 1,
    "wednesday": 2,
    "thursday": 3,
    "friday": 4,
    "saturday": 5,
    "sunday": 6,
}

_VERBS = r"(?:create|schedule|book|add|put|assign|give|make|set\s+up|rota)"

# A date in any of the forms people type. Named groups say which form matched.
_DATE_RE = re.compile(
    r"(?P<iso>\b\d{4}-\d{1,2}-\d{1,2}\b)"
    r"|(?P<dmy>\b\d{1,2}[/.]\d{1,2}(?:[/.]\d{2,4})?\b)"
    r"|(?P<dmon>\b\d{1,2}(?:st|nd|rd|th)?\s+(?:of\s+)?(?:" + "|".join(sorted(_MONTHS, key=len, reverse=True)) + r")\b(?:\s+\d{4})?)"
    r"|(?P<rel>\b(?:today|tomorrow)\b)"
    r"|(?P<wd>\b(?:next\s+)?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b)",
    re.I,
)
_RANGE_RE = re.compile(
    r"\b(?:from\s+)?(?P<a>monday|tuesday|wednesday|thursday|friday|saturday|sunday)\s+(?:to|until|till|-|–)\s+"
    r"(?P<b>monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b",
    re.I,
)


def _words(s: str) -> list[str]:
    return re.sub(r"[^a-z0-9 ]+", " ", (s or "").lower()).split()


def _similar(query: str, name: str) -> float:
    """0–100: how well a typed name fits a stored one. Exact (ignoring case and
    punctuation) is 100; a one-letter slip such as Muhammed/Muhammad scores in the 90s."""
    q, n = _words(query), _words(name)
    if not q or not n:
        return 0.0
    if q == n:
        return 100.0
    whole = SequenceMatcher(None, " ".join(q), " ".join(n)).ratio()
    # Every typed word should fit some word of the name (first-name-only still works).
    per = [max(SequenceMatcher(None, w, x).ratio() for x in n) for w in q]
    words = sum(per) / len(per)
    covered = min(1.0, len(q) / len(n))
    score = 100 * max(whole, words * (0.75 + 0.25 * covered))
    return round(min(score, 99.0), 1)


def _best(options: list[tuple[int, str]], query: str, floor: float) -> tuple[list[dict], Optional[dict]]:
    """Ranked candidates and the pick, or None when it is not clear-cut."""
    scored = sorted(
        ({"id": i, "name": n, "score": _similar(query, n)} for i, n in options),
        key=lambda x: -x["score"],
    )
    scored = [s for s in scored if s["score"] >= floor][:6]
    if not scored:
        return [], None
    top = scored[0]
    if top["score"] == 100 and (len(scored) == 1 or scored[1]["score"] < 100):
        return scored, top
    close = [s for s in scored if top["score"] - s["score"] < 4]
    if len(close) > 1:
        return scored, None
    return scored, top if top["score"] >= floor + 8 else None


def _best_person(options: list[tuple[int, str]], query: str, floor: float) -> tuple[list[dict], Optional[dict]]:
    """Like :func:`_best`, but only ever picks somebody whose name fits word for word.

    Scored as a whole, "Muhammad Uzair" is 93% "Muhammad Zubair" because the first name is
    shared, and shifts went to the wrong person. Near misses like that are still offered as
    choices, for the user to pick or to add the typed name as new staff."""
    cands, _ = _best(options, query, floor)
    fits, pick = _best([o for o in options if same_person_name(query, o[1])], query, floor)
    ids = {c["id"] for c in fits}
    return (fits + [c for c in cands if c["id"] not in ids])[:6], pick


# --- splitting the request ---------------------------------------------------------------


def split_instructions(text: str) -> list[str]:
    """One instruction per line, and per sentence that starts with an action verb."""
    out: list[str] = []
    for line in re.split(r"[\r\n]+", text or ""):
        line = line.strip(" \t•-*")
        if not line:
            continue
        parts = re.split(rf"(?<=[.;!])\s+(?={_VERBS}\b)", line, flags=re.I)
        out.extend(p.strip() for p in parts if p.strip())
    return out


_MONTH_ALT = "|".join(sorted(_MONTHS, key=len, reverse=True))
_DAY_LIST_RE = re.compile(
    rf"\b((?:\d{{1,2}}(?:st|nd|rd|th)?\s*(?:,|\band\b|&)\s*)+)(\d{{1,2}}(?:st|nd|rd|th)?)\s+((?:{_MONTH_ALT})\b(?:\s+\d{{4}})?)",
    re.I,
)


def _expand_day_lists(text: str) -> str:
    """ "3, 4 and 5 November" -> "3 November, 4 November and 5 November". """

    def sub(m: re.Match) -> str:
        month = m.group(3)
        days = re.findall(r"\d{1,2}", m.group(1)) + [re.match(r"\d{1,2}", m.group(2)).group(0)]
        return ", ".join(f"{d} {month}" for d in days)

    return _DAY_LIST_RE.sub(sub, text)


def _who_and_where(text: str) -> tuple[Optional[str], Optional[str], str]:
    """Split "… for <who> at <site> on <dates/times>" into its parts; the rest is the tail."""
    text = _expand_day_lists(text)
    m = re.search(
        rf"^\s*(?:please\s+)?(?:{_VERBS}\s+)?(?:an?\s+|the\s+)?(?:(?:night|day|morning|evening|afternoon)\s+)?"
        rf"(?:shifts?\s+)?(?:for\s+)?(?P<who>.+?)\s+(?:at|@)\s+(?P<rest>.+)$",
        text,
        re.I,
    )
    if not m:
        return None, None, text
    who = m.group("who").strip(" ,")
    rest = m.group("rest")
    first = _DATE_RE.search(rest)
    rng = _RANGE_RE.search(rest)
    cut = min([x.start() for x in (first, rng) if x] or [len(rest)])
    site = rest[:cut]
    site = re.sub(r"\s+(?:on|from|for|every|this|next|between)\s*$", "", site.strip(), flags=re.I)
    # "… at Site 09:00-17:00 on Monday": a time before the date is not part of the site.
    tm = re.search(r"\s(?:\d{1,2}[:.]\d{2}|\d{1,2}\s*(?:am|pm))", site, re.I)
    if tm:
        site = site[: tm.start()]
    return who, site.strip(" ,.") or None, rest[cut:]


# "Create an unallocated shift at …": a shift with nobody on it yet, not somebody's name.
_OPEN_RE = re.compile(
    r"(?:an?\s+|the\s+)?(?:unallocated|unassigned|vacant|open|unfilled|nobody|no\s+one)(?:\s+(?:shifts?|staff|guards?|officers?))?",
    re.I,
)


def _people(who: str) -> list[str]:
    parts = re.split(r"\s*(?:,|&|\band\b|\bplus\b)\s*", who or "", flags=re.I)
    return [p.strip() for p in parts if p.strip()]


def _resolve_date(m: re.Match, today: date, real_today: Optional[date] = None) -> Optional[date]:
    raw = m.group(0)
    try:
        if m.group("iso"):
            y, mo, d = (int(x) for x in raw.split("-"))
            return date(y, mo, d)
        if m.group("dmy"):
            bits = [int(x) for x in re.split(r"[/.]", raw)]
            d, mo = bits[0], bits[1]
            y = bits[2] if len(bits) > 2 else today.year
            y = y + 2000 if y < 100 else y
            return date(y, mo, d)
        if m.group("dmon"):
            dm = re.match(r"(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?([a-z]+)(?:\s+(\d{4}))?", raw, re.I)
            if not dm:
                return None
            mo = _MONTHS.get(dm.group(2).lower()[:3]) or _MONTHS.get(dm.group(2).lower())
            y = int(dm.group(3)) if dm.group(3) else today.year
            return date(y, mo, int(dm.group(1))) if mo else None
        if m.group("rel"):
            base = real_today or today
            return base if raw.lower() == "today" else base + timedelta(days=1)
        if m.group("wd"):
            name = raw.lower().split()[-1]
            delta = (_WEEKDAYS[name] - today.weekday()) % 7
            if raw.lower().startswith("next") and delta == 0:
                delta = 7
            return today + timedelta(days=delta)
    except (ValueError, KeyError):
        return None
    return None


def date_time_pairs(
    tail: str, today: date, real_today: Optional[date] = None
) -> tuple[list[tuple[date, Optional[str], Optional[str]]], list[str]]:
    """Every (date, start, end) in an instruction's tail.

    Times right after a date belong to it; a date with none uses the instruction's
    shared times ("on 3, 4 and 5 November 20:00-08:00"). "Monday to Friday" expands.
    """
    problems: list[str] = []
    shared = _parse_times(_DATE_RE.sub(" ", tail))
    pairs: list[tuple[date, Optional[str], Optional[str]]] = []
    rng = _RANGE_RE.search(tail)
    if rng:
        a = _WEEKDAYS[rng.group("a").lower()]
        b = _WEEKDAYS[rng.group("b").lower()]
        start = today + timedelta(days=(a - today.weekday()) % 7)
        span = (b - a) % 7
        for i in range(span + 1):
            pairs.append((start + timedelta(days=i), shared[0], shared[1]))
        tail = tail[: rng.start()] + " " + tail[rng.end() :]
    matches = list(_DATE_RE.finditer(tail))
    for i, m in enumerate(matches):
        when = _resolve_date(m, today, real_today)
        if when is None:
            problems.append(f"Could not read the date “{m.group(0)}”")
            continue
        seg_end = matches[i + 1].start() if i + 1 < len(matches) else len(tail)
        own = _parse_times(tail[m.end() : seg_end])
        start, end = own if own[0] and own[1] else shared
        pairs.append((when, start, end))
    return pairs, problems


# --- clashes -------------------------------------------------------------------------------


def _published_elsewhere(db: Session, company_id: int, plan_id: int, guard_ids: set[int], days: set[date]) -> dict:
    """Shifts already published on other live rotas, by (guard, day) — and the day before,
    so an overnight shift running into the date is seen."""
    if not guard_ids or not days:
        return {}
    lo, hi = min(days) - timedelta(days=1), max(days)
    rows = (
        db.query(Assignment, RotaPlan.name)
        .join(RotaPlan, RotaPlan.id == Assignment.rota_plan_id)
        .filter(
            RotaPlan.company_id == company_id,
            RotaPlan.deleted_at.is_(None),
            Assignment.rota_plan_id != plan_id,
            Assignment.guard_id.in_(guard_ids),
            Assignment.date >= lo,
            Assignment.date <= hi,
        )
        .all()
    )
    out: dict[tuple[int, date], list[tuple[str, str, str]]] = {}
    for a, plan_name in rows:
        if a.shift_start and a.shift_end:
            out.setdefault((a.guard_id, a.date), []).append((a.shift_start, a.shift_end, plan_name))
    return out


def _clashes(busy: dict, guard_id: int, when: date, start: str, end: str) -> list[str]:
    msgs = []
    for s, e, plan in busy.get((guard_id, when), []):
        if intervals_overlap(start, end, s, e):
            msgs.append(f"Already working {s}–{e} on “{plan}”")
    # Overnight shift from the day before running into this one.
    for s, e, plan in busy.get((guard_id, when - timedelta(days=1)), []):
        if e <= s and start < e:
            msgs.append(f"Still on the {s}–{e} overnight shift from the day before (“{plan}”)")
    return msgs


# --- the request ---------------------------------------------------------------------------


def parse_for_rota(db: Session, user_id: int, plan_id: int, message: str) -> dict[str, Any]:
    company = get_company_by_user_id(db, user_id)
    plan = (
        db.query(RotaPlan)
        .filter(RotaPlan.id == plan_id, RotaPlan.company_id == company.id, RotaPlan.deleted_at.is_(None))
        .first()
    )
    if not plan:
        raise HTTPException(status_code=404, detail="Rota not found")
    text = (message or "").strip()
    if not text:
        raise HTTPException(status_code=422, detail="Type or paste what to put on the rota.")
    if len(text) > 20000:
        raise HTTPException(status_code=422, detail="That request is too long. Split it into smaller parts.")

    try:
        planner = json.loads(plan.planner_data or "{}")
    except (TypeError, json.JSONDecodeError):
        planner = {}
    days = [str(d)[:10] for d in (planner.get("days") or [])] or [
        (plan.start_date + timedelta(days=i)).isoformat() for i in range(max(1, plan.day_count))
    ]
    day_set = set(days)
    # Weekday words ("Monday") mean the first one on or after the rota's first day.
    anchor = date.fromisoformat(days[0]) if days else _today_in_zone()

    sites = (
        db.query(Site)
        .filter(Site.company_id == company.id, Site.deleted_at.is_(None))
        .order_by(Site.name)
        .all()
    )
    guards = (
        db.query(Guard)
        .filter(Guard.company_id == company.id, Guard.deleted_at.is_(None))
        .order_by(Guard.full_name)
        .all()
    )
    site_opts = [(s.id, s.name) for s in sites]
    guard_opts = [(g.id, g.full_name) for g in guards if g.full_name]
    site_by_id = {s.id: s for s in sites}

    rows: list[dict[str, Any]] = []
    notes: list[str] = []
    for n, instr in enumerate(split_instructions(text)):
        who, where, tail = _who_and_where(instr)
        if not who or not where:
            notes.append(f"Skipped “{instr[:80]}”: write it as “… for <name> at <site> on <date> <times>”.")
            continue
        site_cands, site = _best(site_opts, where, 55)
        pairs, problems = date_time_pairs(tail, anchor, _today_in_zone())
        notes.extend(f"“{instr[:60]}…”: {p}" for p in problems)
        if not pairs:
            notes.append(f"No date found in “{instr[:80]}”.")
            continue
        for person in _people(who):
            g_cands, g = _best_person(guard_opts, person, 60)
            vacant = g is None and _OPEN_RE.fullmatch(person) is not None
            for when, start, end in pairs:
                if len(rows) >= MAX_ROWS:
                    break
                issues = []
                if not start or not end:
                    issues.append("No start and finish time")
                elif start == end:
                    issues.append("Start and finish are the same")
                if when.isoformat() not in day_set:
                    issues.append(f"Outside this rota ({days[0]} to {days[-1]})")
                rows.append(
                    {
                        "key": f"{n}-{len(rows)}",
                        "instruction": n,
                        "source": instr[:240],
                        "typed_name": person,
                        "guard_id": g["id"] if g else None,
                        "guard_name": g["name"] if g else None,
                        "guard_options": [] if vacant else [{"id": c["id"], "name": c["name"]} for c in g_cands],
                        "vacant": vacant,
                        "typed_site": where,
                        "site_id": site["id"] if site else None,
                        "site_name": site["name"] if site else None,
                        "site_color": (site_by_id[site["id"]].color if site else None),
                        "site_options": [{"id": c["id"], "name": c["name"]} for c in site_cands],
                        "date": when.isoformat(),
                        "shift_start": start,
                        "shift_end": end,
                        "issues": issues,
                        "clashes": [],
                    }
                )

    busy = _published_elsewhere(
        db,
        company.id,
        plan.id,
        {r["guard_id"] for r in rows if r["guard_id"]},
        {date.fromisoformat(r["date"]) for r in rows},
    )
    for r in rows:
        if r["guard_id"] and r["shift_start"] and r["shift_end"]:
            r["clashes"] = _clashes(busy, r["guard_id"], date.fromisoformat(r["date"]), r["shift_start"], r["shift_end"])
    if len(rows) >= MAX_ROWS:
        notes.append(f"Only the first {MAX_ROWS} shifts are shown. Split the request to add more.")
    return {"rows": rows, "notes": notes, "rota_days": [days[0], days[-1]] if days else []}
