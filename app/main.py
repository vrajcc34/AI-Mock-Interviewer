from __future__ import annotations

import json
import os
import re
import uuid
from datetime import datetime, timezone
from typing import Any, Literal, Optional, TypeVar

import httpx
from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field, ValidationError, field_validator

load_dotenv()

TOGETHER_API_URL = "https://api.together.xyz/v1/chat/completions"
TOGETHER_MODEL = "meta-llama/Llama-3.3-70B-Instruct-Turbo"
ResponseModelT = TypeVar("ResponseModelT", bound=BaseModel)

Difficulty = Literal["easy", "medium", "hard"]
InterviewType = Literal["behavioral", "technical", "general"]
ConfidenceLevel = Literal["Low", "Medium", "High"]

DEFAULT_PRACTICE_GOAL = "Sound more confident"
ALLOWED_PRACTICE_GOALS: tuple[str, ...] = (
    "Sound more confident",
    "Use better examples",
    "Be more concise",
    "Prepare for role-specific questions",
    "Improve structure",
)

_PRACTICE_GOAL_LEGACY_ALIASES: dict[str, str] = {
    "Prepare for technical questions": "Prepare for role-specific questions",
}


def normalize_practice_goal(value: Optional[str]) -> str:
    if not value:
        return DEFAULT_PRACTICE_GOAL
    cleaned = value.strip()
    cleaned = _PRACTICE_GOAL_LEGACY_ALIASES.get(cleaned, cleaned)
    return cleaned if cleaned in ALLOWED_PRACTICE_GOALS else DEFAULT_PRACTICE_GOAL


# ── Difficulty guidance (shared by generation + grading) ─────────────────────

DIFFICULTY_QUESTION_STYLE: dict[str, str] = {
    "easy": (
        "Ask an approachable interview question suitable for an entry-level "
        "candidate. Prioritize clear communication and practical thinking over "
        "deep specialization."
    ),
    "medium": (
        "Ask a role-relevant interview question that requires some analysis, "
        "examples, and structured communication. Expect moderate depth."
    ),
    "hard": (
        "Ask a challenging interview question that tests depth, judgment, and "
        "clarity under pressure. Require concrete examples and thoughtful "
        "reasoning."
    ),
}

DIFFICULTY_GRADING_STRICTNESS: dict[str, str] = {
    "easy": (
        "Grade leniently for beginner interviewers. Reward clear thought, "
        "basic relevance, and coachable communication."
    ),
    "medium": (
        "Grade to an entry-level hiring bar. Reward specific examples, clear "
        "structure, and role relevance; penalize vagueness."
    ),
    "hard": (
        "Grade strictly for competitive interview performance. Require precise "
        "examples, strong structure, and confident role-relevant reasoning."
    ),
}


# ── Request / response models ────────────────────────────────────────────────


class HealthCheckResponse(BaseModel):
    status: str


class ConfigureExamRequest(BaseModel):
    domain: str = Field(min_length=1, max_length=200)
    topics: list[str] = Field(default_factory=list, max_length=20)
    num_questions: int = Field(ge=1, le=10)
    difficulty: Difficulty
    interview_type: InterviewType = "general"
    special_instructions: str = Field(default="", max_length=2000)

    @field_validator("domain")
    @classmethod
    def _clean_domain(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("domain must not be empty")
        return cleaned

    @field_validator("topics")
    @classmethod
    def _clean_topics(cls, value: list[str]) -> list[str]:
        cleaned: list[str] = []
        for topic in value:
            stripped = topic.strip()
            if stripped:
                cleaned.append(stripped)
        return cleaned


class ConfigureExamResponse(BaseModel):
    config_id: str
    domain: str
    topics: list[str]
    num_questions: int
    difficulty: Difficulty
    interview_type: InterviewType
    special_instructions: str
    created_at: str


class StartExamRequest(BaseModel):
    domain: str = Field(min_length=1, max_length=200)
    num_questions: int = Field(ge=1, le=10)
    difficulty: Difficulty
    interview_type: InterviewType = "general"
    practice_goal: Optional[str] = Field(default=None, max_length=120)
    topics: list[str] = Field(default_factory=list, max_length=20)
    student_name: str = Field(default="Anonymous Student", max_length=120)
    config_id: Optional[str] = None

    @field_validator("domain", "student_name")
    @classmethod
    def _clean_text(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("field must not be empty")
        return cleaned

    @field_validator("topics")
    @classmethod
    def _clean_topics(cls, value: list[str]) -> list[str]:
        cleaned: list[str] = []
        for topic in value:
            stripped = topic.strip()
            if stripped:
                cleaned.append(stripped)
        return cleaned


class StartExamResponse(BaseModel):
    session_id: str
    student_name: str
    domain: str
    difficulty: Difficulty
    interview_type: InterviewType
    num_questions: int
    practice_goal: str


class GenerateQuestionRequest(BaseModel):
    session_id: str = Field(min_length=1)
    practice_goal: Optional[str] = Field(default=None, max_length=120)


class GenerateQuestionResponse(BaseModel):
    background_info: str = Field(
        description="A short paragraph of context to show the student."
    )
    question: str = Field(description="A single interview question.")
    grading_rubric: list[str] = Field(
        min_length=1,
        description="A list of criteria the student's answer should satisfy.",
    )
    topic: str = Field(
        description="A short label for the subtopic this question covers."
    )
    question_index: int = Field(ge=0)
    total_questions: int = Field(ge=1)


class LLMGeneratedQuestion(BaseModel):
    background_info: str
    question: str
    grading_rubric: list[str] = Field(min_length=1)
    topic: str


class StarCheck(BaseModel):
    situation: bool = False
    task: bool = False
    action: bool = False
    result: bool = False


class GradeAnswerRequest(BaseModel):
    session_id: str = Field(min_length=1)
    student_answer: str = Field(min_length=1, max_length=25000)
    time_spent_seconds: float = Field(ge=0, le=86400)
    practice_goal: Optional[str] = Field(default=None, max_length=120)
    confidence_level: Optional[ConfidenceLevel] = None
    harsher_feedback: bool = False

    @field_validator("student_answer")
    @classmethod
    def _clean_student_answer(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("student_answer must not be empty")
        return cleaned


class CriterionScore(BaseModel):
    criterion: str = Field(min_length=1, max_length=500)
    score: int = Field(ge=0, le=100)
    feedback: str = Field(min_length=1)


class GradeAnswerResponse(BaseModel):
    overall_score: int = Field(ge=0, le=10)
    communication_score: int = Field(ge=0, le=10)
    relevance_score: int = Field(ge=0, le=10)
    specificity_score: int = Field(ge=0, le=10)
    strengths: list[str] = Field(min_length=1)
    weaknesses: list[str] = Field(min_length=1)
    coaching_tip: str = Field(min_length=1)
    improved_answer: str = Field(min_length=1)
    question_index: int = Field(ge=0)
    star_check: StarCheck | None = None


class LLMGradeAnswer(BaseModel):
    overall_score: int | None = Field(default=None, ge=0, le=10)
    communication_score: int | None = Field(default=None, ge=0, le=10)
    relevance_score: int | None = Field(default=None, ge=0, le=10)
    specificity_score: int | None = Field(default=None, ge=0, le=10)
    strengths: list[str] = Field(default_factory=list)
    weaknesses: list[str] = Field(default_factory=list)
    coaching_tip: str | None = None
    improved_answer: str | None = None
    star_check: StarCheck | None = None


class FinishExamRequest(BaseModel):
    session_id: str = Field(min_length=1)


class QuestionReport(BaseModel):
    question_index: int
    topic: str
    question: str
    background_info: str
    grading_rubric: list[str]
    student_answer: str
    overall_score: int
    communication_score: int
    relevance_score: int
    specificity_score: int
    strengths: list[str]
    weaknesses: list[str]
    coaching_tip: str
    improved_answer: str
    time_spent_seconds: float
    star_check: StarCheck | None = None


class FinishExamResponse(BaseModel):
    session_id: str
    student_name: str
    domain: str
    difficulty: Difficulty
    num_questions: int
    questions: list[QuestionReport]
    composite_score: int
    composite_feedback: str
    total_time_seconds: float
    completed_at: str


class LLMComposite(BaseModel):
    composite_score: int = Field(ge=0, le=10)
    composite_feedback: str = Field(min_length=1)


class ExamResultsResponse(BaseModel):
    exams: list[FinishExamResponse]


# ── App setup ────────────────────────────────────────────────────────────────

app = FastAPI(title="Capstone Question Generator API")

app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=r"http://localhost:\d+",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


# In-memory stores. Swap these for a DB when persistence is needed.
_exam_configs: dict[str, dict[str, Any]] = {}
_exam_sessions: dict[str, dict[str, Any]] = {}
_completed_exams: list[dict[str, Any]] = []


@app.get("/", response_model=HealthCheckResponse)
@app.get("/health", response_model=HealthCheckResponse)
async def health_check() -> HealthCheckResponse:
    return HealthCheckResponse(status="ok")


# ── Together API helpers ─────────────────────────────────────────────────────


def get_together_api_key() -> str:
    api_key = os.getenv("TOGETHER_API_KEY")
    if not api_key:
        raise HTTPException(
            status_code=500,
            detail="TOGETHER_API_KEY is not set. Add it to your .env file.",
        )
    return api_key


def build_prompt_schema(model: type[BaseModel]) -> str:
    return json.dumps(model.model_json_schema(), indent=2)


_SCHEMA_KEYWORDS_TO_STRIP = frozenset(
    {
        "$defs",
        "title",
        "description",
        "default",
        "minLength",
        "maxLength",
        "minimum",
        "maximum",
        "exclusiveMinimum",
        "exclusiveMaximum",
        "minItems",
        "maxItems",
        "pattern",
        "format",
    }
)


def simplify_schema_for_together(schema: dict[str, Any]) -> dict[str, Any]:
    """Inline $refs and drop constraint keywords so Together's grammar
    compilation stays fast. Pydantic validates on the way back."""
    defs = schema.get("$defs", {})

    def walk(node: Any) -> Any:
        if isinstance(node, dict):
            if "$ref" in node:
                ref = node["$ref"]
                name = ref.rsplit("/", 1)[-1]
                target = defs.get(name)
                if target is None:
                    return {}
                return walk(target)
            return {
                key: walk(value)
                for key, value in node.items()
                if key not in _SCHEMA_KEYWORDS_TO_STRIP
            }
        if isinstance(node, list):
            return [walk(item) for item in node]
        return node

    return walk(schema)


def parse_llm_content(raw_content: str) -> dict[str, Any]:
    content = raw_content.strip()
    if content.startswith("```"):
        content = content.strip("`")
        if content.startswith("json"):
            content = content[4:]
        content = content.strip()

    try:
        parsed: dict[str, Any] = json.loads(content)
    except json.JSONDecodeError as exc:
        raise HTTPException(
            status_code=502,
            detail="Together API returned content that was not valid JSON.",
        ) from exc

    return parsed


def normalize_criterion_name(value: str) -> str:
    normalized = value.strip().lower()
    normalized = re.sub(
        r"^(?:criterion\s*\d+\s*[:\-.)]\s*|\d+\s*[:\-.)]\s*)", "", normalized
    )
    normalized = re.sub(r"\s+", " ", normalized)
    return normalized


def extract_together_content(data: dict[str, Any]) -> str:
    try:
        return data["choices"][0]["message"]["content"]
    except (KeyError, IndexError, TypeError) as exc:
        raise HTTPException(
            status_code=502,
            detail="Together API returned an unexpected response shape.",
        ) from exc


async def call_together_json(
    *,
    messages: list[dict[str, str]],
    response_model: type[ResponseModelT],
    temperature: float = 0.7,
) -> ResponseModelT:
    api_key = get_together_api_key()
    payload = {
        "model": TOGETHER_MODEL,
        "messages": messages,
        "response_format": {
            "type": "json_schema",
            "schema": simplify_schema_for_together(
                response_model.model_json_schema()
            ),
        },
        "temperature": temperature,
    }
    headers = {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
    }

    async with httpx.AsyncClient(
        timeout=httpx.Timeout(120.0, connect=10.0)
    ) as client:
        for attempt in range(2):
            try:
                response = await client.post(
                    TOGETHER_API_URL,
                    headers=headers,
                    json=payload,
                )
                response.raise_for_status()
                break
            except httpx.TimeoutException as exc:
                if attempt == 1:
                    raise HTTPException(
                        status_code=504,
                        detail=(
                            "Together API request timed out. "
                            "Try submitting again."
                        ),
                    ) from exc
            except httpx.HTTPStatusError as exc:
                raise HTTPException(
                    status_code=502,
                    detail=f"Together API returned an error: {exc.response.text}",
                ) from exc
            except httpx.HTTPError as exc:
                if attempt == 1:
                    raise HTTPException(
                        status_code=502,
                        detail=(
                            "Failed to reach Together API "
                            f"({exc.__class__.__name__})."
                        ),
                    ) from exc

    try:
        data = response.json()
        content = extract_together_content(data)
    except ValueError as exc:
        raise HTTPException(
            status_code=502,
            detail="Together API returned invalid JSON at the HTTP layer.",
        ) from exc

    parsed = parse_llm_content(content)

    try:
        return response_model.model_validate(parsed)
    except ValidationError as exc:
        raise HTTPException(
            status_code=502,
            detail=(
                "Together API returned JSON that did not match the expected "
                f"schema: {exc.errors()[:2]}"
            ),
        ) from exc


# ── Session helpers ──────────────────────────────────────────────────────────


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _require_session(session_id: str) -> dict[str, Any]:
    session = _exam_sessions.get(session_id)
    if session is None:
        raise HTTPException(
            status_code=404,
            detail=f"Exam session {session_id!r} not found.",
        )
    return session


# ── Teacher configuration endpoints ──────────────────────────────────────────


@app.post("/api/configure-exam", response_model=ConfigureExamResponse)
async def configure_exam(
    request: ConfigureExamRequest,
) -> ConfigureExamResponse:
    config_id = uuid.uuid4().hex
    record = {
        "config_id": config_id,
        "domain": request.domain,
        "topics": request.topics,
        "num_questions": request.num_questions,
        "difficulty": request.difficulty,
        "interview_type": request.interview_type,
        "special_instructions": request.special_instructions.strip(),
        "created_at": _now_iso(),
    }
    _exam_configs[config_id] = record
    return ConfigureExamResponse(**record)


@app.get("/api/exam-configs", response_model=list[ConfigureExamResponse])
async def list_exam_configs() -> list[ConfigureExamResponse]:
    return [
        ConfigureExamResponse(**config)
        for config in sorted(
            _exam_configs.values(),
            key=lambda c: c["created_at"],
            reverse=True,
        )
    ]


@app.get("/api/exam-results", response_model=ExamResultsResponse)
async def exam_results() -> ExamResultsResponse:
    return ExamResultsResponse(
        exams=[FinishExamResponse(**exam) for exam in _completed_exams]
    )


# ── Student exam flow ────────────────────────────────────────────────────────


@app.post("/api/start-exam", response_model=StartExamResponse)
async def start_exam(request: StartExamRequest) -> StartExamResponse:
    special_instructions = ""
    domain = request.domain
    topics = list(request.topics)
    num_questions = request.num_questions
    difficulty: Difficulty = request.difficulty
    interview_type: InterviewType = request.interview_type

    if request.config_id is not None:
        config = _exam_configs.get(request.config_id)
        if config is None:
            raise HTTPException(
                status_code=404,
                detail=f"Exam config {request.config_id!r} not found.",
            )
        special_instructions = config["special_instructions"]
        interview_type = config.get("interview_type", interview_type)
        if not topics:
            topics = list(config["topics"])

    session_id = uuid.uuid4().hex
    practice_goal = normalize_practice_goal(request.practice_goal)
    _exam_sessions[session_id] = {
        "session_id": session_id,
        "student_name": request.student_name,
        "domain": domain,
        "difficulty": difficulty,
        "interview_type": interview_type,
        "practice_goal": practice_goal,
        "num_questions": num_questions,
        "topics": topics,
        "config_id": request.config_id,
        "special_instructions": special_instructions,
        "questions": [],  # list[dict]
        "pending_question": None,  # dict | None (generated but not yet answered)
        "status": "in_progress",
        "created_at": _now_iso(),
    }

    return StartExamResponse(
        session_id=session_id,
        student_name=request.student_name,
        domain=domain,
        difficulty=difficulty,
        interview_type=interview_type,
        num_questions=num_questions,
        practice_goal=practice_goal,
    )


def _covered_topics(session: dict[str, Any]) -> list[str]:
    covered: list[str] = []
    for q in session["questions"]:
        topic = q.get("topic")
        if topic:
            covered.append(topic)
    return covered


@app.post("/api/generate-question", response_model=GenerateQuestionResponse)
async def generate_question(
    request: GenerateQuestionRequest,
) -> GenerateQuestionResponse:
    session = _require_session(request.session_id)

    if request.practice_goal is not None:
        session["practice_goal"] = normalize_practice_goal(request.practice_goal)

    if session["status"] == "completed":
        raise HTTPException(
            status_code=400,
            detail="Exam already completed.",
        )

    question_index = len(session["questions"])
    total_questions = session["num_questions"]

    if question_index >= total_questions:
        raise HTTPException(
            status_code=400,
            detail="All questions for this exam have already been generated.",
        )

    if session["pending_question"] is not None:
        pending = session["pending_question"]
        return GenerateQuestionResponse(
            background_info=pending["background_info"],
            question=pending["question"],
            grading_rubric=pending["grading_rubric"],
            topic=pending["topic"],
            question_index=question_index,
            total_questions=total_questions,
        )

    covered = _covered_topics(session)
    focus_topic: str | None = None
    if session["topics"]:
        focus_topic = session["topics"][question_index % len(session["topics"])]

    prompt_schema = build_prompt_schema(LLMGeneratedQuestion)

    covered_block = (
        "None yet." if not covered else "\n".join(f"- {t}" for t in covered)
    )
    focus_block = (
        f"Focus the question specifically on this subtopic: {focus_topic}"
        if focus_topic
        else (
            "Pick a subtopic that is clearly distinct from any already-covered "
            "subtopics listed above."
        )
    )
    special_block = (
        f"Special instructions from the teacher: {session['special_instructions']}"
        if session["special_instructions"]
        else ""
    )

    difficulty = session["difficulty"]
    interview_type = session.get("interview_type", "general")
    practice_goal = normalize_practice_goal(session.get("practice_goal"))
    style_guidance = DIFFICULTY_QUESTION_STYLE[difficulty]

    system_prompt = (
        "You are generating a realistic interview question for the role or domain provided by the user. "
        "The role may be technical, non-technical, professional, service-based, retail, healthcare, education, "
        "business, trade-based, creative, or entry-level. Do not assume the role is technical unless the user's "
        "role clearly requires technical knowledge. Do not default to software engineering, data analytics, or "
        "tech examples unless the role asks for that. Tailor wording to the specific role entered by the user. "
        "Prefer realistic college-student, entry-level, or early-career framing when appropriate. "
        "Interview type rules: For behavioral interviews, ask a realistic STAR-style behavioral interview "
        "question that fits the selected role. For technical interviews, ask a role-relevant skills, process, "
        "scenario, or knowledge question; if the role is not traditionally technical, interpret technical as "
        "job-specific skills or procedures (for example, Nurse: patient care process or clinical judgment; "
        "Store Manager: inventory, scheduling, customer escalation, or team leadership; Electrician: safety, "
        "troubleshooting, or code-aware work). For general interviews, ask a broad realistic interview question "
        "appropriate for the role and experience level. "
        "You are also an interview coach: respond only with valid JSON matching this "
        f"schema: {prompt_schema}. "
        "The background_info should briefly frame the role context. "
        "The question must be one interview question. "
        "The grading_rubric must be 3-5 concise criteria for evaluating interview "
        "answers for this role and question type. "
        "The topic must be a short 2-6 word label. "
        "Avoid generic overused interview prompts unless the context clearly requires it. "
        "Prioritize specific, scenario-based, role-grounded questions with realistic "
        "workplace constraints, tradeoffs, and details. "
        f"Difficulty guidance: {style_guidance} "
        "Do not include markdown, code fences, or any extra text."
    )

    user_prompt = (
        f"Domain: {session['domain']}\n"
        f"Difficulty: {difficulty}\n"
        f"Interview type: {interview_type}\n"
        f"Practice goal: {practice_goal}\n"
        f"Question number: {question_index + 1} of {total_questions}\n"
        f"Already-covered subtopics (do NOT repeat):\n{covered_block}\n"
        f"{focus_block}\n"
        + (f"{special_block}\n" if special_block else "")
        + "Tailor the question so the candidate can practice toward this practice goal.\n"
    )

    generated = await call_together_json(
        messages=[
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_prompt},
        ],
        response_model=LLMGeneratedQuestion,
        temperature=0.7,
    )

    pending = {
        "topic": generated.topic.strip() or (focus_topic or f"Question {question_index + 1}"),
        "background_info": generated.background_info.strip(),
        "question": generated.question.strip(),
        "grading_rubric": [r.strip() for r in generated.grading_rubric if r.strip()],
    }
    session["pending_question"] = pending

    return GenerateQuestionResponse(
        background_info=pending["background_info"],
        question=pending["question"],
        grading_rubric=pending["grading_rubric"],
        topic=pending["topic"],
        question_index=question_index,
        total_questions=total_questions,
    )


def _align_criterion_scores(
    rubric: list[str],
    returned: list[CriterionScore],
) -> list[CriterionScore]:
    """Re-align LLM-returned criterion scores to the rubric order."""
    by_name: dict[str, list[CriterionScore]] = {}
    for cs in returned:
        key = normalize_criterion_name(cs.criterion)
        by_name.setdefault(key, []).append(cs)

    aligned: list[CriterionScore] = []
    unused = list(returned)

    for criterion in rubric:
        key = normalize_criterion_name(criterion)
        matches = by_name.get(key, [])
        if matches:
            matched = matches.pop(0)
            unused.remove(matched)
        else:
            matched = unused.pop(0)
        aligned.append(
            CriterionScore(
                criterion=criterion,
                score=matched.score,
                feedback=matched.feedback,
            )
        )
    return aligned


def _sanitize_feedback_items(items: list[str]) -> list[str]:
    return [item.strip() for item in items if isinstance(item, str) and item.strip()]


def _word_count(text: str) -> int:
    return len(re.findall(r"\b[\w'-]+\b", text))


def _is_low_quality_answer(answer: str, question: str) -> bool:
    normalized = re.sub(r"\s+", " ", answer.strip().lower())
    words = re.findall(r"\b[\w'-]+\b", normalized)
    unique_ratio = (len(set(words)) / len(words)) if words else 0.0

    if not words:
        return True
    if len(words) < 20:
        return True
    if unique_ratio < 0.45:
        return True

    return False


def _boolish(value: Any) -> bool:
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return value != 0
    if isinstance(value, str):
        return value.strip().lower() in ("true", "1", "yes")
    return False


def finalize_star_check(
    raw: Any, *, interview_type: InterviewType
) -> StarCheck | None:
    if interview_type != "behavioral":
        return None
    if raw is None:
        return StarCheck(
            situation=False, task=False, action=False, result=False
        )
    if isinstance(raw, StarCheck):
        return raw
    if isinstance(raw, dict):
        return StarCheck(
            situation=_boolish(raw.get("situation")),
            task=_boolish(raw.get("task")),
            action=_boolish(raw.get("action")),
            result=_boolish(raw.get("result")),
        )
    return StarCheck(
        situation=False, task=False, action=False, result=False
    )


def _normalize_llm_grade_answer(
    graded: LLMGradeAnswer, rubric: list[str]
) -> LLMGradeAnswer:
    strengths = _sanitize_feedback_items(graded.strengths)
    weaknesses = _sanitize_feedback_items(graded.weaknesses)

    if not strengths:
        strengths = [
            "You attempted the question and addressed the core prompt."
        ]
    if not weaknesses:
        weaknesses = [
            "Add more concrete examples and outcomes to strengthen your answer."
        ]

    coaching_tip = (graded.coaching_tip or "").strip() or (
        "Use a concise STAR structure: state the situation, your action, "
        "and a measurable result."
    )
    improved_answer = (graded.improved_answer or "").strip() or (
        "I would approach this by clarifying priorities, aligning stakeholders "
        "on deadlines, and sharing a concrete follow-up plan with clear owners."
    )

    base_score = graded.overall_score if graded.overall_score is not None else 5
    communication_score = (
        graded.communication_score
        if graded.communication_score is not None
        else base_score
    )
    relevance_score = (
        graded.relevance_score if graded.relevance_score is not None else base_score
    )
    specificity_score = (
        graded.specificity_score
        if graded.specificity_score is not None
        else base_score
    )

    overall_from_categories = round(
        (communication_score + relevance_score + specificity_score) / 3
    )
    overall_score = (
        graded.overall_score
        if graded.overall_score is not None
        else overall_from_categories
    )

    return LLMGradeAnswer(
        overall_score=max(0, min(10, int(overall_score))),
        communication_score=max(0, min(10, int(communication_score))),
        relevance_score=max(0, min(10, int(relevance_score))),
        specificity_score=max(0, min(10, int(specificity_score))),
        strengths=strengths,
        weaknesses=weaknesses,
        coaching_tip=coaching_tip,
        improved_answer=improved_answer,
        star_check=graded.star_check,
    )


def _enforce_quality_floor(
    graded: LLMGradeAnswer, *, answer: str, question: str
) -> LLMGradeAnswer:
    if not _is_low_quality_answer(answer, question):
        return graded

    return LLMGradeAnswer(
        overall_score=min(graded.overall_score or 3, 3),
        communication_score=min(graded.communication_score or 3, 3),
        relevance_score=min(graded.relevance_score or 2, 2),
        specificity_score=min(graded.specificity_score or 2, 2),
        strengths=graded.strengths or ["You submitted an answer attempt."],
        weaknesses=[
            "The response is too short or lacks enough detail to evaluate strongly.",
            "The answer does not clearly address the specific interview question.",
            "Add concrete examples and reasoning to show interview-ready thinking.",
        ],
        coaching_tip=(
            "Answer directly in 4-6 sentences using a concrete example, clear reasoning, "
            "and a measurable outcome."
        ),
        improved_answer=(
            "In this scenario, I would first align expectations by setting a response "
            "deadline and explaining project risk. If a stakeholder remains unresponsive, "
            "I would escalate through the agreed governance path while offering concise "
            "options for decision-making. I would document decisions, assign clear owners, "
            "and track outcomes in weekly updates to protect timeline and quality."
        ),
        star_check=graded.star_check,
    )


def _practice_goal_grading_directive(practice_goal: str) -> str:
    mapping: dict[str, str] = {
        "Sound more confident": (
            "Prioritize whether the answer sounded confident, clear, and professional. "
            "In weaknesses, explicitly mention if the answer sounded unsure, vague, passive, "
            "or hesitant when applicable."
        ),
        "Use better examples": (
            "Prioritize whether the answer included a specific, concrete example. "
            "In weaknesses, mention if the response was too general or lacked a concrete example."
        ),
        "Be more concise": (
            "Prioritize whether the answer was focused and direct. "
            "In weaknesses, mention if it was repetitive, too long, or unfocused when applicable."
        ),
        "Prepare for role-specific questions": (
            "Prioritize job-specific knowledge, correct use of role-relevant concepts, reasoning, and clarity—"
            "whether that is clinical, operational, customer-facing, trade, creative, or technical. "
            "In weaknesses, mention shallow reasoning or missing important role-specific detail when applicable."
        ),
        "Improve structure": (
            "Prioritize organization, flow, and whether the answer was easy to follow. "
            "In weaknesses, mention scattered reasoning, poor ordering, or missing a clear "
            "beginning/middle/end when applicable."
        ),
    }
    return mapping.get(practice_goal, mapping[DEFAULT_PRACTICE_GOAL])


class PrepareAnswerRetryRequest(BaseModel):
    session_id: str = Field(min_length=1)


class PrepareAnswerRetryResponse(BaseModel):
    status: Literal["ok"] = "ok"


@app.post("/api/prepare-answer-retry", response_model=PrepareAnswerRetryResponse)
async def prepare_answer_retry(
    request: PrepareAnswerRetryRequest,
) -> PrepareAnswerRetryResponse:
    session = _require_session(request.session_id)
    if session["status"] == "completed":
        raise HTTPException(
            status_code=400,
            detail="Exam already completed.",
        )
    if not session["questions"]:
        raise HTTPException(
            status_code=400,
            detail="No graded answer to retry. Submit an answer first.",
        )
    last = session["questions"][-1]
    session["pending_question"] = {
        "topic": last["topic"],
        "background_info": last["background_info"],
        "question": last["question"],
        "grading_rubric": last["grading_rubric"],
    }
    return PrepareAnswerRetryResponse()


@app.post("/api/grade-answer", response_model=GradeAnswerResponse)
async def grade_answer(request: GradeAnswerRequest) -> GradeAnswerResponse:
    session = _require_session(request.session_id)

    if session["status"] == "completed":
        raise HTTPException(
            status_code=400,
            detail="Exam already completed.",
        )

    pending = session["pending_question"]
    if pending is None:
        raise HTTPException(
            status_code=400,
            detail="No pending question to grade. Call /api/generate-question first.",
        )

    question_index = len(session["questions"])
    difficulty = session["difficulty"]
    interview_type: InterviewType = session.get("interview_type", "general")
    practice_goal = normalize_practice_goal(
        request.practice_goal
        if request.practice_goal is not None
        else session.get("practice_goal")
    )
    if request.practice_goal is not None:
        session["practice_goal"] = practice_goal

    strictness = DIFFICULTY_GRADING_STRICTNESS[difficulty]
    rubric: list[str] = pending["grading_rubric"]

    prompt_schema = build_prompt_schema(LLMGradeAnswer)
    rubric_lines = "\n".join(
        f"{index}. {criterion}"
        for index, criterion in enumerate(rubric, start=1)
    )

    practice_directive = _practice_goal_grading_directive(practice_goal)
    harsher_directive = ""
    if request.harsher_feedback:
        harsher_directive = (
            "STRICT FEEDBACK MODE: The candidate enabled harsher feedback. Be more direct and rigorous. "
            "Use a tougher scoring bar: do not inflate scores; vague, shallow, or incomplete answers should "
            "receive clearly lower marks. Call out missing specifics, weak structure, hand-waving, and lack "
            "of measurable outcomes. Weaknesses should be blunt but professional—never rude, insulting, or "
            "discriminatory. Coaching must stay constructive and actionable. "
        )
    if interview_type == "behavioral":
        star_rules = (
            "Because interview_type is behavioral, include star_check as an object with "
            "boolean fields situation, task, action, and result. "
            "situation=true only if the candidate gives context or background. "
            "task=true only if they explain their responsibility or goal. "
            "action=true only if they explain what they personally did. "
            "result=true only if they explain outcome, result, impact, or lesson learned. "
        )
    else:
        star_rules = (
            "Because interview_type is not behavioral, set star_check to null in the JSON."
        )

    system_prompt = (
        "You are an expert mock interviewer evaluating a candidate answer. "
        "The mock interview may be for any realistic job role. Evaluate whether the answer fits the specific "
        "role, question, and rubric—do not grade every answer like a software or data analytics interview unless "
        "the role and question clearly warrant that. For non-technical roles, judge job-specific reasoning, "
        "communication, professionalism, customer or patient or team awareness, safety, judgment, leadership, or "
        "problem-solving as appropriate. For technical roles, judge technical accuracy, role-specific knowledge, "
        "and clarity. For service, retail, healthcare, education, trade, creative, or business roles, adapt "
        "strengths, weaknesses, coaching_tip, and improved_answer to that field with concrete, role-appropriate "
        "language. "
        "Respond only with valid JSON matching this schema: "
        f"{prompt_schema}. "
        "overall_score, communication_score, relevance_score, and "
        "specificity_score must each be integers from 0 to 10. "
        "strengths and weaknesses must be concise lists of specific observations. "
        "Return at least 2 strengths and at least 2 weaknesses. "
        "Apply strict penalties for low-quality answers: if the answer is very short, "
        "irrelevant, vague, repetitive/nonsense, lacks specific examples, or lacks clear "
        "reasoning, assign low scores. A one-word or nonsense answer must not receive a "
        "good score. "
        "coaching_tip must be one actionable sentence or short paragraph. improved_answer must be "
        "a stronger sample interview answer for this same question and role context. "
        "Coaching_tip must directly reference what the candidate did poorly or well in "
        "this specific answer, not generic advice. "
        "Use time_spent_seconds as context, but do not reward or penalize time "
        "by itself. "
        f"Difficulty calibration: {strictness} "
        f"{star_rules}"
        f"Practice goal for this attempt: {practice_goal}. {practice_directive} "
        f"{harsher_directive}"
        "Do not include markdown, code fences, or any explanation text before or after the JSON."
    )

    user_prompt = (
        f"Interview type: {interview_type}\n"
        f"Practice goal: {practice_goal}\n"
        f"Question:\n{pending['question']}\n\n"
        f"Grading rubric:\n{rubric_lines}\n\n"
        f"Background info:\n{pending['background_info']}\n\n"
        f"Student answer:\n{request.student_answer}\n\n"
        f"Time spent (seconds): {request.time_spent_seconds}"
    )
    if request.confidence_level is not None:
        user_prompt += (
            f"\nSelf-reported confidence (for context only): {request.confidence_level}\n"
        )

    graded = await call_together_json(
        messages=[
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_prompt},
        ],
        response_model=LLMGradeAnswer,
        temperature=0.2,
    )
    graded = _normalize_llm_grade_answer(graded, rubric)
    graded = _enforce_quality_floor(
        graded,
        answer=request.student_answer,
        question=pending["question"],
    )
    star_final = finalize_star_check(graded.star_check, interview_type=interview_type)

    record: dict[str, Any] = {
        "question_index": question_index,
        "topic": pending["topic"],
        "question": pending["question"],
        "background_info": pending["background_info"],
        "grading_rubric": rubric,
        "student_answer": request.student_answer,
        "time_spent_seconds": request.time_spent_seconds,
        "overall_score": graded.overall_score,
        "communication_score": graded.communication_score,
        "relevance_score": graded.relevance_score,
        "specificity_score": graded.specificity_score,
        "strengths": graded.strengths,
        "weaknesses": graded.weaknesses,
        "coaching_tip": graded.coaching_tip,
        "improved_answer": graded.improved_answer,
        "star_check": star_final.model_dump() if star_final is not None else None,
    }
    session["questions"].append(record)
    session["pending_question"] = None

    return GradeAnswerResponse(
        overall_score=graded.overall_score,
        communication_score=graded.communication_score,
        relevance_score=graded.relevance_score,
        specificity_score=graded.specificity_score,
        strengths=graded.strengths,
        weaknesses=graded.weaknesses,
        coaching_tip=graded.coaching_tip,
        improved_answer=graded.improved_answer,
        question_index=question_index,
        star_check=star_final,
    )


def star_check_from_record(raw: Any) -> StarCheck | None:
    if raw is None:
        return None
    if isinstance(raw, StarCheck):
        return raw
    if isinstance(raw, dict):
        try:
            return StarCheck.model_validate(
                {
                    "situation": _boolish(raw.get("situation")),
                    "task": _boolish(raw.get("task")),
                    "action": _boolish(raw.get("action")),
                    "result": _boolish(raw.get("result")),
                }
            )
        except ValidationError:
            return None
    return None


@app.post("/api/finish-exam", response_model=FinishExamResponse)
async def finish_exam(request: FinishExamRequest) -> FinishExamResponse:
    session = _require_session(request.session_id)

    if not session["questions"]:
        raise HTTPException(
            status_code=400,
            detail="Cannot finish an exam with no graded answers.",
        )

    if session["status"] == "completed":
        raise HTTPException(
            status_code=400,
            detail="Exam already completed.",
        )

    difficulty: Difficulty = session["difficulty"]
    strictness = DIFFICULTY_GRADING_STRICTNESS[difficulty]

    # Build the summary the LLM reads.
    summary_lines: list[str] = []
    for q in session["questions"]:
        summary_lines.append(f"Question {q['question_index'] + 1}: {q['question']}")
        summary_lines.append(f"Subtopic: {q['topic']}")
        summary_lines.append(f"Student answer: {q['student_answer']}")
        summary_lines.append(f"Overall score: {q['overall_score']}/10")
        summary_lines.append(f"Communication score: {q['communication_score']}/10")
        summary_lines.append(f"Relevance score: {q['relevance_score']}/10")
        summary_lines.append(f"Specificity score: {q['specificity_score']}/10")
        for item in q["strengths"]:
            summary_lines.append(f"  - Strength: {item}")
        for item in q["weaknesses"]:
            summary_lines.append(f"  - Weakness: {item}")
        summary_lines.append(f"Coaching tip: {q['coaching_tip']}")
        summary_lines.append(
            f"Time spent: {q['time_spent_seconds']:.0f}s"
        )
        summary_lines.append("")

    prompt_schema = build_prompt_schema(LLMComposite)

    system_prompt = (
        "You are an expert interviewer producing a composite grade and "
        "feedback for a candidate's full mock interview session. Respond "
        "only with valid JSON matching this schema: "
        f"{prompt_schema}. "
        "The composite_score must be an integer from 0 to 10. It should "
        "reflect the student's overall mastery across the entire exam, not "
        "a simple average: weight consistency, depth, and coverage of the "
        "assigned subtopics. "
        "The composite_feedback must explain the overall strengths, the "
        "main weaknesses, and the most impactful specific things the "
        "student should do to improve. "
        f"Difficulty calibration: {strictness} "
        "Do not include markdown, code fences, or any extra text."
    )

    user_prompt = (
        f"Domain: {session['domain']}\n"
        f"Difficulty: {difficulty}\n"
        f"Student: {session['student_name']}\n"
        f"Total questions: {len(session['questions'])}\n\n"
        f"Per-question detail:\n\n" + "\n".join(summary_lines)
    )

    composite = await call_together_json(
        messages=[
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_prompt},
        ],
        response_model=LLMComposite,
        temperature=0.2,
    )

    question_reports = [
        QuestionReport(
            question_index=q["question_index"],
            topic=q["topic"],
            question=q["question"],
            background_info=q["background_info"],
            grading_rubric=q["grading_rubric"],
            student_answer=q["student_answer"],
            overall_score=q["overall_score"],
            communication_score=q["communication_score"],
            relevance_score=q["relevance_score"],
            specificity_score=q["specificity_score"],
            strengths=q["strengths"],
            weaknesses=q["weaknesses"],
            coaching_tip=q["coaching_tip"],
            improved_answer=q["improved_answer"],
            time_spent_seconds=q["time_spent_seconds"],
            star_check=star_check_from_record(q.get("star_check")),
        )
        for q in session["questions"]
    ]

    total_time = sum(q["time_spent_seconds"] for q in session["questions"])
    completed_at = _now_iso()

    result = FinishExamResponse(
        session_id=session["session_id"],
        student_name=session["student_name"],
        domain=session["domain"],
        difficulty=difficulty,
        num_questions=session["num_questions"],
        questions=question_reports,
        composite_score=composite.composite_score,
        composite_feedback=composite.composite_feedback,
        total_time_seconds=total_time,
        completed_at=completed_at,
    )

    session["status"] = "completed"
    _completed_exams.append(result.model_dump())

    return result
