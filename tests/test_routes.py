from __future__ import annotations

from typing import Any

import pytest
from fastapi.testclient import TestClient

from app import main


@pytest.fixture(autouse=True)
def _clean_state() -> None:
    main._exam_configs.clear()
    main._exam_sessions.clear()
    main._completed_exams.clear()


@pytest.fixture
def client() -> TestClient:
    return TestClient(main.app)


def test_health_endpoints_return_ok(client: TestClient) -> None:
    for path in ("/", "/health"):
        response = client.get(path)

        assert response.status_code == 200
        assert response.json() == {"status": "ok"}


def test_configure_exam_persists_and_returns_config(client: TestClient) -> None:
    response = client.post(
        "/api/configure-exam",
        json={
            "domain": "Roman History",
            "topics": ["Fall of Rome", "Pax Romana"],
            "num_questions": 3,
            "difficulty": "medium",
            "special_instructions": "Emphasize primary sources.",
        },
    )

    assert response.status_code == 200
    payload = response.json()
    assert payload["domain"] == "Roman History"
    assert payload["topics"] == ["Fall of Rome", "Pax Romana"]
    assert payload["num_questions"] == 3
    assert payload["difficulty"] == "medium"
    assert payload["config_id"]

    listing = client.get("/api/exam-configs").json()
    assert len(listing) == 1
    assert listing[0]["config_id"] == payload["config_id"]


def test_start_exam_rejects_invalid_question_count(client: TestClient) -> None:
    response = client.post(
        "/api/start-exam",
        json={"domain": "Math", "num_questions": 99, "difficulty": "easy"},
    )

    assert response.status_code == 422


def test_generate_question_errors_when_session_missing(client: TestClient) -> None:
    response = client.post(
        "/api/generate-question",
        json={"session_id": "does-not-exist"},
    )

    assert response.status_code == 404


def test_full_exam_flow_grades_and_finishes(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    generate_call_count = {"count": 0}

    async def fake_call_together_json(**kwargs: Any) -> Any:
        model = kwargs["response_model"]
        if model is main.LLMGeneratedQuestion:
            generate_call_count["count"] += 1
            index = generate_call_count["count"]
            return main.LLMGeneratedQuestion(
                background_info=f"Context for question {index}.",
                question=f"Essay question #{index}?",
                grading_rubric=["Explains the topic", "Uses evidence"],
                topic=f"Subtopic {index}",
            )
        if model is main.LLMGradeAnswer:
            return main.LLMGradeAnswer(
                overall_score=8,
                communication_score=8,
                relevance_score=8,
                specificity_score=7,
                strengths=["Clear structure", "Relevant examples"],
                weaknesses=["Could be more specific"],
                coaching_tip="Use the STAR framework with measurable outcomes.",
                improved_answer="I would start by clarifying context, action, and impact.",
            )
        if model is main.LLMComposite:
            return main.LLMComposite(
                composite_score=8,
                composite_feedback="Strong interview performance overall.",
            )
        raise AssertionError(f"Unexpected response_model: {model}")

    monkeypatch.setattr(main, "call_together_json", fake_call_together_json)

    start_response = client.post(
        "/api/start-exam",
        json={
            "domain": "Roman History",
            "num_questions": 2,
            "difficulty": "medium",
            "topics": ["Fall of Rome", "Pax Romana"],
            "student_name": "Livia",
        },
    )
    assert start_response.status_code == 200
    session_id = start_response.json()["session_id"]

    for expected_index in range(2):
        q = client.post(
            "/api/generate-question", json={"session_id": session_id}
        )
        assert q.status_code == 200
        assert q.json()["question_index"] == expected_index
        assert q.json()["total_questions"] == 2

        g = client.post(
            "/api/grade-answer",
            json={
                "session_id": session_id,
                "student_answer": (
                    "Political decline, economic strain, and military pressure all contributed. "
                    "I would compare regional instability with leadership turnover and use "
                    "specific examples to support the argument."
                ),
                "time_spent_seconds": 300,
            },
        )
        assert g.status_code == 200
        assert g.json()["overall_score"] == 8

    finish = client.post("/api/finish-exam", json={"session_id": session_id})
    assert finish.status_code == 200
    body = finish.json()
    assert body["composite_score"] == 8
    assert body["num_questions"] == 2
    assert len(body["questions"]) == 2
    assert body["total_time_seconds"] == 600
    assert body["student_name"] == "Livia"

    results = client.get("/api/exam-results").json()
    assert len(results["exams"]) == 1
    assert results["exams"][0]["student_name"] == "Livia"


def test_generate_question_rejects_when_exam_full(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def fake_call_together_json(**kwargs: Any) -> Any:
        model = kwargs["response_model"]
        if model is main.LLMGeneratedQuestion:
            return main.LLMGeneratedQuestion(
                background_info="Context.",
                question="Only essay question?",
                grading_rubric=["Clear explanation"],
                topic="Sole topic",
            )
        if model is main.LLMGradeAnswer:
            return main.LLMGradeAnswer(
                overall_score=7,
                communication_score=7,
                relevance_score=8,
                specificity_score=6,
                strengths=["Relevant answer"],
                weaknesses=["Needs more detail"],
                coaching_tip="Add concrete examples from projects or coursework.",
                improved_answer="I would highlight one specific scenario and outcome.",
            )
        raise AssertionError(f"Unexpected model {model}")

    monkeypatch.setattr(main, "call_together_json", fake_call_together_json)

    start = client.post(
        "/api/start-exam",
        json={"domain": "History", "num_questions": 1, "difficulty": "easy"},
    ).json()
    session_id = start["session_id"]

    client.post("/api/generate-question", json={"session_id": session_id})
    client.post(
        "/api/grade-answer",
        json={
            "session_id": session_id,
            "student_answer": "Something.",
            "time_spent_seconds": 60,
        },
    )

    second = client.post(
        "/api/generate-question", json={"session_id": session_id}
    )
    assert second.status_code == 400
    assert "already been generated" in second.json()["detail"]


def test_grade_answer_returns_structured_interview_feedback(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def fake_call_together_json(**kwargs: Any) -> Any:
        model = kwargs["response_model"]
        if model is main.LLMGeneratedQuestion:
            return main.LLMGeneratedQuestion(
                background_info="Context.",
                question="Essay?",
                grading_rubric=["A", "B"],
                topic="Topic",
            )
        if model is main.LLMGradeAnswer:
            return main.LLMGradeAnswer(
                overall_score=8,
                communication_score=8,
                relevance_score=8,
                specificity_score=7,
                strengths=["Clear answer"],
                weaknesses=["Could add metrics"],
                coaching_tip="Quantify impact in one sentence.",
                improved_answer="I would mention the project result and what I learned.",
            )
        raise AssertionError

    monkeypatch.setattr(main, "call_together_json", fake_call_together_json)

    start = client.post(
        "/api/start-exam",
        json={"domain": "History", "num_questions": 1, "difficulty": "easy"},
    ).json()

    client.post("/api/generate-question", json={"session_id": start["session_id"]})

    graded = client.post(
        "/api/grade-answer",
        json={
            "session_id": start["session_id"],
            "student_answer": (
                "I would structure my response by first clarifying the objective, then sharing "
                "one concrete example with measurable impact and lessons learned."
            ),
            "time_spent_seconds": 60,
        },
    )

    assert graded.status_code == 200
    body = graded.json()
    assert body["overall_score"] == 8
    assert body["communication_score"] == 8
    assert body["relevance_score"] == 8
    assert body["specificity_score"] == 7
    assert body["strengths"]
    assert body["weaknesses"]
    assert body["coaching_tip"]
    assert body["improved_answer"]


def test_grade_answer_applies_fallbacks_for_sparse_llm_output(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def fake_call_together_json(**kwargs: Any) -> Any:
        model = kwargs["response_model"]
        if model is main.LLMGeneratedQuestion:
            return main.LLMGeneratedQuestion(
                background_info="Context.",
                question="Interview question?",
                grading_rubric=["Clarity", "Relevance"],
                topic="Topic",
            )
        if model is main.LLMGradeAnswer:
            return main.LLMGradeAnswer(
                strengths=[],
                weaknesses=[],
                coaching_tip="",
                improved_answer="",
            )
        raise AssertionError

    monkeypatch.setattr(main, "call_together_json", fake_call_together_json)

    start = client.post(
        "/api/start-exam",
        json={"domain": "History", "num_questions": 1, "difficulty": "easy"},
    ).json()

    client.post("/api/generate-question", json={"session_id": start["session_id"]})

    graded = client.post(
        "/api/grade-answer",
        json={
            "session_id": start["session_id"],
            "student_answer": "Answer.",
            "time_spent_seconds": 60,
        },
    )

    assert graded.status_code == 200
    body = graded.json()
    assert body["strengths"]
    assert body["weaknesses"]
    assert body["coaching_tip"]
    assert body["improved_answer"]
    assert 0 <= body["overall_score"] <= 10


def test_prepare_answer_retry_allows_second_grade_same_session(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    grade_calls = {"n": 0}

    async def fake_call_together_json(**kwargs: Any) -> Any:
        model = kwargs["response_model"]
        if model is main.LLMGeneratedQuestion:
            return main.LLMGeneratedQuestion(
                background_info="Context.",
                question="Same question?",
                grading_rubric=["Clarity", "Relevance"],
                topic="Topic",
            )
        if model is main.LLMGradeAnswer:
            grade_calls["n"] += 1
            score = 6 if grade_calls["n"] == 1 else 8
            return main.LLMGradeAnswer(
                overall_score=score,
                communication_score=score,
                relevance_score=score,
                specificity_score=score,
                strengths=["Point A", "Point B"],
                weaknesses=["Gap A", "Gap B"],
                coaching_tip="Keep going.",
                improved_answer="Stronger answer.",
                star_check=None,
            )
        raise AssertionError

    monkeypatch.setattr(main, "call_together_json", fake_call_together_json)

    start = client.post(
        "/api/start-exam",
        json={
            "domain": "History",
            "num_questions": 1,
            "difficulty": "easy",
            "practice_goal": "Be more concise",
        },
    ).json()
    sid = start["session_id"]
    assert start.get("practice_goal") == "Be more concise"

    client.post("/api/generate-question", json={"session_id": sid})
    long_answer = (
        "In my internship I coordinated weekly stakeholder updates, clarified requirements "
        "with product managers, and documented decisions in Confluence. When timelines slipped "
        "I proposed a revised milestone plan and negotiated scope with engineering leads. "
        "We delivered the dashboard two weeks late but improved forecast accuracy by twelve "
        "percent and reduced support tickets through clearer onboarding copy."
    )
    first = client.post(
        "/api/grade-answer",
        json={
            "session_id": sid,
            "student_answer": long_answer,
            "time_spent_seconds": 60,
            "confidence_level": "Medium",
        },
    )
    assert first.status_code == 200
    assert first.json()["overall_score"] == 6

    retry = client.post("/api/prepare-answer-retry", json={"session_id": sid})
    assert retry.status_code == 200
    assert retry.json()["status"] == "ok"

    second = client.post(
        "/api/grade-answer",
        json={
            "session_id": sid,
            "student_answer": long_answer + " I also mentored two analysts on SQL quality.",
            "time_spent_seconds": 90,
            "confidence_level": "High",
        },
    )
    assert second.status_code == 200
    assert second.json()["overall_score"] == 8


def test_finish_exam_rejects_no_graded_answers(client: TestClient) -> None:
    start = client.post(
        "/api/start-exam",
        json={"domain": "History", "num_questions": 1, "difficulty": "easy"},
    ).json()

    response = client.post(
        "/api/finish-exam", json={"session_id": start["session_id"]}
    )

    assert response.status_code == 400
