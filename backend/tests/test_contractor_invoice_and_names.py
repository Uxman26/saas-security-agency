"""AI rota assistant: a similar name is never taken for the person typed.
"""

import pytest

from app.services.assistant_rota import _score_name, same_person_name
from app.services.rota_ai_batch import _best_person


@pytest.mark.parametrize(
    "typed,stored,same",
    [
        ("Muhammad Uzair", "Muhammad Zubair", False),
        ("Muhammad Uzair", "Muhammad Uzair", True),
        ("Muhammed Uzair", "Muhammad Uzair", True),
        ("Mohammad Uzair", "Muhammad Uzair Khan", True),
        ("Uzair", "Muhammad Uzair", True),
        ("Uzair Muhammad", "Muhammad Uzair", True),
        ("Haroon Haroon", "Haroon Ali", False),
        ("Sheraz Ali", "Shiraz Ali", True),
        ("", "Muhammad Uzair", False),
    ],
)
def test_same_person_name(typed, stored, same):
    assert same_person_name(typed, stored) is same


def test_near_miss_is_offered_but_never_picked():
    cands, pick = _best_person([(1, "Muhammad Zubair"), (2, "Edwin Pacheco")], "Muhammad Uzair", 60)
    assert pick is None
    assert [c["id"] for c in cands] == [1]


def test_right_person_wins_over_a_similar_name():
    people = [(1, "Muhammad Zubair"), (2, "Muhammad Uzair Khan"), (3, "Muhammad Asim")]
    cands, pick = _best_person(people, "Muhammad Uzair", 60)
    assert pick["id"] == 2 and cands[0]["id"] == 2
    assert _best_person([(1, "Uzair Khan"), (2, "Muhammad Uzair")], "Uzair", 60)[1] is None


def test_chat_assistant_does_not_match_a_similar_name():
    assert _score_name("Muhammad Uzair", "Muhammad Zubair") < 55
    assert _score_name("uzair", "Muhammad Zubair") < 55
    assert _score_name("Muhammed Uzair", "Muhammad Uzair") >= 55
