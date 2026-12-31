"""Public Staff ID shown on a staff record: company initials + 6 random digits (XFG482913).

It identifies a person to people. It is not ``guards.id`` and must never be treated as a
password or PIN. Every ID handed out is kept in ``issued_staff_ids``, whose primary key makes
it unique across all companies (two companies can share initials) and stops an ID being
handed out again after a record is permanently deleted.
"""

from __future__ import annotations

import re
import secrets
import unicodedata

from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models import Company, Guard, IssuedStaffId

_MAX_INITIALS = 4
_FALLBACK_INITIALS = "ST"
_ASSIGN_ATTEMPTS = 50
_LEGAL_SUFFIXES = {"ltd", "limited", "plc", "llp", "llc", "inc", "cic"}
# Words often run into the name before them: "Brotherzgroup" is Brotherz + Group.
_JOINED_WORDS = ("group", "security", "services", "facilities", "guarding", "solutions", "management")


def _split_joined(word: str) -> list[str]:
    low = word.lower()
    for tail in _JOINED_WORDS:
        if low.endswith(tail) and len(word) > len(tail):
            return [*_split_joined(word[: -len(tail)]), word[-len(tail):]]
    return [word]


def company_initials(name: str | None) -> str:
    text = unicodedata.normalize("NFKD", name or "")
    text = "".join(ch for ch in text if not unicodedata.combining(ch))
    text = re.sub(r"['’.]", "", text)
    words = [w for w in re.split(r"[^A-Za-z0-9]+", text) if re.search(r"[A-Za-z]", w)]
    while len(words) > 1 and words[-1].lower() in _LEGAL_SUFFIXES:
        words.pop()
    # A name that is already an abbreviation, such as "XFG", is used as it stands.
    if len(words) == 1 and words[0].isalpha() and words[0].isupper() and len(words[0]) <= _MAX_INITIALS:
        return words[0]
    parts: list[str] = []
    for word in words:
        for piece in re.split(r"(?<=[a-z])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])", word):
            parts.extend(_split_joined(piece))
    letters = [m.group(0).upper() for m in (re.search(r"[A-Za-z]", p) for p in parts) if m]
    return "".join(letters[:_MAX_INITIALS]) or _FALLBACK_INITIALS


def issue_staff_id(db: Session, company_name: str | None) -> str:
    """Reserve a new Staff ID in the caller's transaction."""
    prefix = company_initials(company_name)
    for _ in range(_ASSIGN_ATTEMPTS):
        candidate = f"{prefix}{100000 + secrets.randbelow(900000)}"
        try:
            with db.begin_nested():
                db.execute(IssuedStaffId.__table__.insert().values(staff_id=candidate))
            return candidate
        except IntegrityError:
            continue
    raise RuntimeError("Could not allocate a unique Staff ID")


def backfill_staff_ids(db: Session) -> int:
    """Give every staff record without a Staff ID one. Existing IDs are never changed."""
    rows = (
        db.query(Guard.id, Company.name)
        .join(Company, Company.id == Guard.company_id)
        .filter(Guard.staff_id.is_(None))
        .order_by(Guard.id)
        .all()
    )
    assigned = 0
    for guard_id, company_name in rows:
        code = issue_staff_id(db, company_name)
        # Re-checks NULL so two processes starting together cannot overwrite each other.
        assigned += (
            db.query(Guard)
            .filter(Guard.id == guard_id, Guard.staff_id.is_(None))
            .update({Guard.staff_id: code}, synchronize_session=False)
        )
        db.commit()
    return assigned
