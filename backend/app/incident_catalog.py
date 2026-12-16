"""Incident categories and the emergency services flags that sit alongside them.

The order here is the column order of the Incident Reports Summary, so it matches the
sheet the client already receives on paper. Categories are stored by ``key``; the label
is presentation only, which means a label can be reworded without rewriting stored rows.

Codes 01–10 mirror the paper Daily / Incident type checklist. Extra operational
categories stay available for digital reporting beyond the paper sheet.
"""

from __future__ import annotations

from typing import NamedTuple


class Category(NamedTuple):
    key: str
    label: str


INCIDENT_CATEGORIES: tuple[Category, ...] = (
    # Paper Daily / Incident checklist (labels without code prefixes for a cleaner picker).
    Category("smoking", "Smoking in room"),
    Category("drugs", "Drug usage in room"),
    Category("aggression", "Aggressive / threatening behaviour"),
    Category("guest_door_open", "Guest door open"),
    Category("private_door_open", "Non-public access doors"),
    Category("drunk_disorderly", "Drunk, disorderly guests / room disturbance"),
    Category("grounds", "Grounds (youths loitering, car park, vagrants)"),
    Category("prostitution", "Prostitution"),
    Category("eviction", "Eviction"),
    Category("other", "Other (please specify)"),
    # Additional digital-only categories (kept for existing matrix/report columns).
    Category("overcrowding", "Overcrowding"),
    Category("loud_noise", "Loud noise"),
    Category("homeless", "Homeless"),
    Category("temp_fire_equip", "Temp / fire equipment"),
    Category("other_health_safety", "Other health and safety"),
    Category("fire", "Fire"),
)

# Anything unrecognised — an older row, or a category retired from the list — is counted
# under this rather than dropped, so a total never silently disagrees with the row count.
FALLBACK_CATEGORY = "other"

CATEGORY_KEYS: tuple[str, ...] = tuple(c.key for c in INCIDENT_CATEGORIES)
CATEGORY_LABELS: dict[str, str] = {c.key: c.label for c in INCIDENT_CATEGORIES}

# The three "was anyone called out" columns. Stored as their own booleans rather than as
# categories: an incident has exactly one category but can call all three services.
SERVICE_FLAGS: tuple[Category, ...] = (
    Category("police_called", "Police Informed"),
    Category("ambulance_called", "Ambulance Informed"),
    Category("fire_brigade_called", "Fire Services Informed"),
)

SERVICE_KEYS: tuple[str, ...] = tuple(s.key for s in SERVICE_FLAGS)


def normalize_category(value: str | None) -> str:
    key = (value or "").strip().lower().replace(" ", "_").replace("/", "_")
    # Accept legacy paper-style keys / numeric codes.
    aliases = {
        "code_01": "smoking",
        "code_02": "drugs",
        "code_03": "aggression",
        "code_04": "guest_door_open",
        "code_05": "private_door_open",
        "code_06": "drunk_disorderly",
        "code_07": "grounds",
        "code_08": "prostitution",
        "code_09": "eviction",
        "code_10": "other",
        "01": "smoking",
        "02": "drugs",
        "03": "aggression",
        "04": "guest_door_open",
        "05": "private_door_open",
        "06": "drunk_disorderly",
        "07": "grounds",
        "08": "prostitution",
        "09": "eviction",
        "10": "other",
    }
    key = aliases.get(key, key)
    return key if key in CATEGORY_LABELS else FALLBACK_CATEGORY


def category_label(value: str | None) -> str:
    return CATEGORY_LABELS.get(normalize_category(value), "Other (please specify)")


def catalogue() -> dict[str, list[dict[str, str]]]:
    """Serialisable catalogue for the incident form and the summary report header."""
    return {
        "categories": [{"key": c.key, "label": c.label} for c in INCIDENT_CATEGORIES],
        "services": [{"key": s.key, "label": s.label} for s in SERVICE_FLAGS],
    }
