"""Universal financial-fact enforcement — the final-answer gate (§22/§23/§28).

The answer must not present a value from an EXCLUDED fact, or one side of a
cross-source conflict, as a clean figure. The enforcement appends a disclosure; it
never silently strips a number. All synthetic; no ticker-specific logic.
"""

from __future__ import annotations

from harness.finance_facts.enforce import (
    attach_value_mismatches,
    disclosure_note,
    enforce_finance_answer,
)


def _analysis(excluded=None, notes=None, conflicts=None, presentable=True, facts=None):
    return {
        "presentable": presentable,
        "excluded": excluded or [],
        "notes": notes or [],
        "conflicts": conflicts or [],
        "facts": facts or [],
    }


def _fact(metric, value, admissible=True):
    return {"metric": metric, "value": value, "admissible": admissible}


def test_a_clean_answer_owes_nothing():
    verdict = enforce_finance_answer("Apple's price is 240 USD.", _analysis())
    assert verdict.required_disclosures == []


def test_asserting_an_excluded_metric_owes_a_disclosure():
    # `revenue` was excluded (ambiguous definition) but the answer asserts it.
    verdict = enforce_finance_answer(
        "The company's revenue was 2.7 trillion TRY in FY2025.",
        _analysis(excluded=["revenue"], presentable=False),
    )
    assert verdict.presented_excluded == ["revenue"]
    assert verdict.required_disclosures
    assert any("revenue" in d for d in verdict.required_disclosures)


def test_an_already_disclosed_answer_owes_nothing_new():
    verdict = enforce_finance_answer(
        "The company's revenue was 2.7 trillion TRY, but the accounting definition is ambiguous.",
        _analysis(excluded=["revenue"], presentable=False, notes=["definition ambiguous"]),
    )
    assert verdict.presented_excluded == ["revenue"]
    # The answer already says it is ambiguous → no NEW required disclosure.
    assert verdict.required_disclosures == []


def test_asserting_one_side_of_a_conflict_owes_a_disclosure():
    conflicts = [{"metric": "price", "sourceA": "JDDS", "sourceB": "yfinance"}]
    verdict = enforce_finance_answer(
        "The price is 130 USD.",
        _analysis(conflicts=conflicts),
    )
    assert any("disagree" in d and "price" in d for d in verdict.required_disclosures)


def test_an_answer_that_discloses_the_conflict_owes_nothing():
    conflicts = [{"metric": "price", "sourceA": "JDDS", "sourceB": "yfinance"}]
    verdict = enforce_finance_answer(
        "Two sources disagree: the price is 130 USD on one and 100 USD on another.",
        _analysis(conflicts=conflicts),
    )
    assert verdict.required_disclosures == []


def test_no_finance_analysis_is_a_noop():
    assert enforce_finance_answer("anything", None).required_disclosures == []


def test_a_metric_named_without_a_value_is_not_treated_as_asserted():
    # The answer names `revenue` conceptually but does not assert a figure.
    verdict = enforce_finance_answer(
        "Revenue is an important metric for this sector.",
        _analysis(excluded=["revenue"], presentable=False),
    )
    assert verdict.presented_excluded == []


def test_a_matching_stated_value_owes_nothing():
    verdict = enforce_finance_answer(
        "The price is 240.10 USD as of 2026-01-05.",
        _analysis(facts=[_fact("price", 240.0)]),
    )
    assert verdict.value_mismatches == []


def test_a_retrieved_value_written_with_a_scale_word_matches():
    # The fact is stored as a raw amount; the prose uses the scale word.
    verdict = enforce_finance_answer(
        "Revenue was 2.7 trillion TRY.",
        _analysis(facts=[_fact("revenue", 2_700_000_000_000)]),
    )
    assert verdict.value_mismatches == []


def test_a_contradicting_stated_value_owes_a_disclosure():
    verdict = enforce_finance_answer(
        "The price is 210 USD.",
        _analysis(facts=[_fact("price", 240.0)]),
    )
    assert verdict.value_mismatches
    assert any("price" in d for d in verdict.required_disclosures)
    # The caveat must not repeat the retrieved number.
    assert not any("240" in d for d in verdict.value_mismatches)


def test_a_percentage_change_is_not_a_level_mismatch():
    # `revenue` is a level fact; a growth percentage in the same sentence must
    # not be mistaken for a contradicting level, and the level itself matches.
    verdict = enforce_finance_answer(
        "Revenue grew 12% to 2.7 trillion TRY.",
        _analysis(facts=[_fact("revenue", 2_700_000_000_000)]),
    )
    assert verdict.value_mismatches == []


def test_a_lone_percentage_change_is_not_flagged_as_a_level():
    verdict = enforce_finance_answer(
        "Revenue grew 12% year over year.",
        _analysis(facts=[_fact("revenue", 2_700_000_000_000)]),
    )
    assert verdict.value_mismatches == []


def test_a_year_is_not_read_as_a_value():
    verdict = enforce_finance_answer(
        "The revenue figure is for FY2025.",
        _analysis(facts=[_fact("revenue", 2_700_000_000_000)]),
    )
    assert verdict.value_mismatches == []


def test_any_of_several_retrieved_period_values_matches():
    verdict = enforce_finance_answer(
        "Revenue was 2.7 trillion TRY in FY2025.",
        _analysis(facts=[
            _fact("revenue", 2_400_000_000_000),
            _fact("revenue", 2_700_000_000_000),
        ]),
    )
    assert verdict.value_mismatches == []


def test_an_excluded_fact_does_not_drive_the_value_check():
    # Excluded facts already owe an exclusion disclosure; the value check only
    # uses admissible facts, so a contradicted excluded value does not double up.
    verdict = enforce_finance_answer(
        "Revenue was 1.1 trillion TRY.",
        _analysis(
            excluded=["revenue"], presentable=False,
            facts=[_fact("revenue", 2.7e12, admissible=False)],
        ),
    )
    assert verdict.value_mismatches == []
    assert any("revenue" in d for d in verdict.required_disclosures)


def test_a_non_numeric_fact_is_skipped():
    verdict = enforce_finance_answer(
        "The sector is Technology.",
        _analysis(facts=[_fact("sector", "Technology")]),
    )
    assert verdict.value_mismatches == []


def test_a_computed_output_that_contradicts_the_answer_owes_a_disclosure():
    analyses = {"records": [{"outputs": {"sharpe_ratio": 0.8}}]}
    verdict = enforce_finance_answer("The Sharpe ratio is 1.2.", None, analyses)
    assert any("computed result" in d and "sharpe" in d.lower()
               for d in verdict.value_mismatches)


def test_a_matching_computed_output_owes_nothing():
    analyses = {"records": [{"outputs": {"sharpe_ratio": 0.8}}]}
    verdict = enforce_finance_answer("The Sharpe ratio is 0.8.", None, analyses)
    assert verdict.value_mismatches == []


def test_a_rate_stated_as_a_decimal_matches_the_percentage_value():
    analyses = {"records": [{"outputs": {"gross_margin": 60.0}}]}
    assert enforce_finance_answer("The gross margin is 0.60.", None, analyses).value_mismatches == []
    assert enforce_finance_answer("The gross margin is 0.40.", None, analyses).value_mismatches


def test_non_numeric_and_internal_computed_outputs_are_skipped():
    analyses = {"records": [{"outputs": {
        "_prompt": "internal", "label": "not a number", "sharpe": 0.8,
    }}]}
    verdict = enforce_finance_answer("The Sharpe ratio is 1.2.", None, analyses)
    assert all("_prompt" not in d and "label" not in d for d in verdict.value_mismatches)
    assert any("sharpe" in d.lower() for d in verdict.value_mismatches)


def test_a_stated_value_in_prose_still_trips_the_computed_check_next_to_a_render_block():
    answer = 'The spread is 2.5.\n\n```eclipse-response\n{"blocks":[]}\n```'
    analyses = {"records": [{"outputs": {"spread": 0.0}}]}
    verdict = enforce_finance_answer(answer, None, analyses)
    assert any("spread" in d for d in verdict.value_mismatches)


def test_a_label_inside_a_fenced_render_block_is_not_a_value_claim():
    # QA O9: a table row label inside the ```eclipse-response JSON block says
    # "spread over par"; the computed output key `spread: 0.0` must not turn
    # that into a false "the stated value does not match the computed result".
    answer = (
        "The bond price is 104.644138 per 100 of face value.\n\n"
        "```eclipse-response\n"
        '{"blocks":[{"type":"data_table","rows":[{"method":"Par-plus-premium (spread over par)",'
        '"formula":"100 + (3.00 - 2.60)*[1-1.026^-14]/0.026","price":"104.644138"}]}]}\n'
        "```"
    )
    analyses = {"records": [{"outputs": {"m1": 104.644138, "spread": 0.0}}]}
    verdict = enforce_finance_answer(answer, None, analyses)
    assert verdict.value_mismatches == []


def test_attach_value_mismatches_keeps_the_record_for_task_verification():
    assert attach_value_mismatches(None, []) is None
    original = {"financeAnalysis": {"facts": [{"metric": "price"}]}, "other": 1}
    updated = attach_value_mismatches(original, ["price: mismatch"])
    assert updated["other"] == 1
    assert updated["financeAnalysis"]["facts"] == [{"metric": "price"}]
    assert updated["financeAnalysis"]["valueMismatches"] == ["price: mismatch"]
    # The input is not mutated (the run blob is shared with the panel).
    assert "valueMismatches" not in original["financeAnalysis"]


def test_a_complete_market_bar_owes_no_definition_caveat():
    # A raw OHLCV label ("low") has no accounting definition to resolve; when the
    # fact is otherwise complete its definition exclusion is a false positive.
    verdict = enforce_finance_answer(
        "The session low was 210.5 USD.",
        _analysis(
            excluded=["low"], presentable=False,
            facts=[{
                "metric": "low", "definition": None, "value": 210.5,
                "admissible": True, "exclusions": [], "source": "feed",
            }],
        ),
    )
    assert verdict.presented_excluded == ["low"]
    assert verdict.required_disclosures == []


def test_a_genuine_unresolved_accounting_fact_still_owes_the_caveat():
    # This fix must not silence real definition ambiguity.
    verdict = enforce_finance_answer(
        "The company's revenue was 2.7 trillion TRY.",
        _analysis(
            excluded=["revenue"], presentable=False,
            facts=[{
                "metric": "revenue", "definition": None, "value": 2.7e12,
                "admissible": False, "exclusions": ["revenue"],
            }],
        ),
    )
    assert verdict.presented_excluded == ["revenue"]
    assert any(
        "revenue" in d and "definition" in d
        for d in verdict.required_disclosures
    )


def test_a_market_fact_failing_another_gate_is_not_exempted():
    # Only a definition-only exclusion is exempt; a real period failure stands.
    verdict = enforce_finance_answer(
        "The session low was 210.5 USD.",
        _analysis(
            excluded=["low"], presentable=False,
            facts=[{
                "metric": "low", "definition": None, "value": 210.5,
                "admissible": False, "exclusions": ["low", "low"],
                "source": "feed",
            }],
        ),
    )
    assert any("low" in d for d in verdict.required_disclosures)


def test_a_drawdown_stated_as_a_positive_magnitude_matches_a_negative_computed_value():
    # QA B8: engine stores -0.3571 for a 140→90 peak-to-trough; the answer says
    # "max drawdown is 35.71%, not 30%". That is correct and owes no caveat.
    analyses = {"records": [{"outputs": {"max_drawdown": -0.3571}}]}
    verdict = enforce_finance_answer(
        "The max drawdown is 35.71%, not 30% (peak 140 → trough 90: 90 ÷ 140 − 1 = -0.3571).",
        None, analyses,
    )
    assert verdict.value_mismatches == []
    # A genuinely different drawdown figure is still flagged.
    wrong = enforce_finance_answer("The max drawdown is 20%.", None, analyses)
    assert any("max_drawdown" in d for d in wrong.value_mismatches)


def test_generic_ohlc_bar_labels_do_not_trip_the_value_check():
    # QA C6: an OHLC fact labelled "open" flagged the phrase "next-open fills"
    # with a false "Data caveat: open: the stated value does not match…".
    analysis = _analysis(facts=[_fact("open", 123.45)])
    verdict = enforce_finance_answer(
        "Swing entry/exit with next-open fills; GLD.US daily bars are missing.",
        analysis,
    )
    assert verdict.value_mismatches == []


def test_a_one_character_computed_key_does_not_trip_the_value_check():
    # QA A6: a sandbox record's `n` count made every sentence containing the
    # letter n read as a contradicted metric ("Data caveat: n: ...").
    analyses = {"records": [{"outputs": {"n": 992, "price_return": 3.188}}]}
    verdict = enforce_finance_answer(
        "The five-year price return was +318.8%, from USD 28.387 to USD 118.886 on 16 December 2026.",
        None, analyses,
    )
    assert verdict.value_mismatches == []


def test_disclosure_note_is_a_plain_sentence():
    note = disclosure_note(["sources disagree on price", "revenue: unresolved"])
    assert note.startswith("Data caveat:")
    assert note.endswith(".")
    assert disclosure_note([]) == ""
