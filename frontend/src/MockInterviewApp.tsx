import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'

type Difficulty = 'easy' | 'medium' | 'hard'
type InterviewType = 'behavioral' | 'technical' | 'general'
type ConfidenceLevel = 'Low' | 'Medium' | 'High'
type SortBy = 'newest' | 'highest' | 'lowest'
type InterviewFilter = 'all' | InterviewType

const PRACTICE_GOALS = [
  'Sound more confident',
  'Use better examples',
  'Be more concise',
  'Prepare for role-specific questions',
  'Improve structure',
] as const

type PracticeGoal = (typeof PRACTICE_GOALS)[number]

interface StartExamResponse {
  session_id: string
  student_name: string
  domain: string
  difficulty: Difficulty
  interview_type: InterviewType
  num_questions: number
  practice_goal: string
}

interface GenerateQuestionResponse {
  background_info: string
  question: string
  grading_rubric: string[]
  topic: string
  question_index: number
  total_questions: number
}

interface StarCheck {
  situation: boolean
  task: boolean
  action: boolean
  result: boolean
}

interface GradeAnswerResponse {
  overall_score: number
  communication_score: number
  relevance_score: number
  specificity_score: number
  strengths: string[]
  weaknesses: string[]
  coaching_tip: string
  improved_answer: string
  question_index: number
  star_check?: StarCheck | null
}

type Stage = 'setup' | 'loading' | 'answering' | 'feedback'
type View = 'home' | 'submissions'

function getSpeechRecognitionConstructor(): (new () => any) | null {
  if (typeof window === 'undefined') return null
  const w = window as unknown as {
    SpeechRecognition?: new () => any
    webkitSpeechRecognition?: new () => any
  }
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null
}

function speechSynthesisAvailable(): boolean {
  return typeof window !== 'undefined' && typeof window.speechSynthesis !== 'undefined'
}

const VOICE_STATUS_READY =
  'Don\'t want to type? just talk by pressing the "Start Speaking" button! (only works in Google Chrome and you must enable microphone permissions)'

const SUBMISSIONS_STORAGE_KEY = 'ai_mock_interviewer_submissions'
const FAVORITES_STORAGE_KEY = 'ai_mock_interviewer_favorite_questions'
const KEEP_SESSION_ENABLED_KEY = 'ai_mock_interviewer_keep_session_enabled'
const ACTIVE_SESSION_KEY = 'ai_mock_interviewer_active_session'
const ACTIVE_SESSION_VERSION = 1

interface ActiveSessionSnapshot {
  v: typeof ACTIVE_SESSION_VERSION
  view: View
  stage: Stage
  role: string
  difficulty: Difficulty
  interview_type: InterviewType
  practice_goal: string
  confidence_level: ConfidenceLevel
  answer: string
  session: StartExamResponse | null
  question: GenerateQuestionResponse | null
  feedback: GradeAnswerResponse | null
  graded_answer_snapshot: string
  retry_baseline_score: number | null
  attempt_improvement: { previous: number; newScore: number; delta: number } | null
  answer_elapsed_seconds: number
  hint_pool: string[]
  hint_index: number
  active_hint: string
  loading_progress: number
  harsher_feedback?: boolean
}

function readKeepSessionPreference(): boolean {
  try {
    return window.localStorage.getItem(KEEP_SESSION_ENABLED_KEY) === 'true'
  } catch {
    return false
  }
}

function normalizePracticeGoalStored(value: unknown): PracticeGoal {
  if (value === 'Prepare for technical questions') {
    return 'Prepare for role-specific questions'
  }
  if (typeof value === 'string' && (PRACTICE_GOALS as readonly string[]).includes(value)) {
    return value as PracticeGoal
  }
  return 'Sound more confident'
}

function parseInterviewType(value: unknown): InterviewType {
  if (value === 'behavioral' || value === 'technical' || value === 'general') return value
  return 'general'
}

function parseDifficulty(value: unknown): Difficulty {
  if (value === 'easy' || value === 'medium' || value === 'hard') return value
  return 'medium'
}

function parseConfidence(value: unknown): ConfidenceLevel {
  if (value === 'Low' || value === 'Medium' || value === 'High') return value
  return 'Medium'
}

function parseStage(value: unknown): Stage {
  if (value === 'setup' || value === 'loading' || value === 'answering' || value === 'feedback') {
    return value
  }
  return 'setup'
}

function parseView(value: unknown): View {
  if (value === 'home' || value === 'submissions') return value
  return 'home'
}

function parseActiveSession(raw: string): Partial<ActiveSessionSnapshot> | null {
  try {
    const data = JSON.parse(raw) as Record<string, unknown>
    if (data.v !== ACTIVE_SESSION_VERSION || typeof data !== 'object' || data === null) return null
    return data as Partial<ActiveSessionSnapshot>
  } catch {
    return null
  }
}

interface SavedSubmission {
  id: string
  created_at: string
  timestamp?: string
  role: string
  job_role?: string
  difficulty: Difficulty
  interview_type: InterviewType
  practice_goal?: string
  confidence_level?: ConfidenceLevel
  question: string
  submitted_answer: string
  feedback: GradeAnswerResponse
  score?: number
  previous_score?: number
  improvement?: number
  star_check?: StarCheck | null
  harsher_feedback?: boolean
}

interface FavoriteQuestion {
  id: string
  timestamp: string
  role: string
  difficulty: Difficulty
  interview_type: InterviewType
  practice_goal: string
  question: string
}

function readFavoritesFromStorage(): FavoriteQuestion[] {
  if (typeof window === 'undefined') return []
  try {
    const raw = window.localStorage.getItem(FAVORITES_STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (x): x is FavoriteQuestion =>
        x &&
        typeof x === 'object' &&
        typeof (x as FavoriteQuestion).id === 'string' &&
        typeof (x as FavoriteQuestion).question === 'string',
    ) as FavoriteQuestion[]
  } catch {
    return []
  }
}

const RANDOM_ROLE_LIST: readonly string[] = [
  'Nurse',
  'Teacher',
  'Store Manager',
  'Marketing Intern',
  'Data Analyst',
  'Electrician',
  'Restaurant Supervisor',
  'HR Assistant',
  'Sales Associate',
  'Project Coordinator',
  'Customer Service Representative',
  'Financial Analyst',
  'Graphic Designer',
  'Social Media Coordinator',
  'Mechanical Engineer',
  'Lab Technician',
  'Event Coordinator',
  'Operations Assistant',
  'Human Resources Coordinator',
  'Administrative Assistant',
  'Supply Chain Analyst',
  'Medical Assistant',
  'Hotel Front Desk Agent',
  'Retail Team Lead',
  'Construction Project Assistant',
  'Fitness Trainer',
  'Bank Teller',
  'Insurance Claims Assistant',
  'Warehouse Supervisor',
  'Public Relations Assistant',
  'Business Analyst',
  'Software Engineer Intern',
  'IT Support Specialist',
  'Product Analyst',
  'UX Research Intern',
]

const EXAMPLE_ROLE_TAGS: readonly string[] = [
  'Nurse',
  'Teacher',
  'Store Manager',
  'Marketing Intern',
  'Data Analyst',
  'Electrician',
  'Restaurant Supervisor',
  'HR Assistant',
  'Sales Associate',
  'Project Coordinator',
]

function readSubmissionsFromStorage(): SavedSubmission[] {
  if (typeof window === 'undefined') return []
  try {
    const raw = window.localStorage.getItem(SUBMISSIONS_STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed as SavedSubmission[]
  } catch {
    return []
  }
}

function shuffled<T>(items: T[]): T[] {
  const arr = [...items]
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1))
    const tmp = arr[i]
    arr[i] = arr[j]
    arr[j] = tmp
  }
  return arr
}

function buildHintOptions(question: GenerateQuestionResponse): string[] {
  const rubricHints = question.grading_rubric
    .filter(Boolean)
    .map(item => `Focus on this criterion: ${item}.`)

  const genericHints = [
    'Use a concise STAR-style structure: context, action, and result.',
    'Include one concrete example with a measurable outcome.',
    'State your reasoning explicitly so the interviewer can follow your thinking.',
  ]

  const allHints = [...rubricHints, ...genericHints]
  return allHints.length > 0 ? allHints : ['Answer directly and include one specific example.']
}

function getSubmissionRoleText(sub: SavedSubmission): string {
  const raw = sub.role ?? sub.job_role ?? (sub as { topic?: string }).topic ?? ''
  return String(raw ?? '')
}

function getSubmissionScore(sub: SavedSubmission): number | null {
  const s = sub.feedback?.overall_score
  if (typeof s === 'number' && !Number.isNaN(s)) return s
  const legacy = (sub as { score?: unknown }).score
  if (typeof legacy === 'number' && !Number.isNaN(legacy)) return legacy
  return null
}

function getSubmissionTimestampMs(sub: SavedSubmission): number {
  const t = sub.timestamp ?? sub.created_at
  const n = Date.parse(t)
  return Number.isNaN(n) ? 0 : n
}

function normalizeStarCheck(raw: unknown): StarCheck {
  if (!raw || typeof raw !== 'object') {
    return { situation: false, task: false, action: false, result: false }
  }
  const o = raw as Record<string, unknown>
  const b = (v: unknown) => v === true
  return {
    situation: b(o.situation),
    task: b(o.task),
    action: b(o.action),
    result: b(o.result),
  }
}

function confidenceReflectionText(level: ConfidenceLevel, score: number): string {
  if (level === 'High' && score < 7) {
    return 'You rated your answer High, but the AI score was lower. Your answer may have sounded confident, but it still needed more detail, structure, or a stronger example.'
  }
  if (level === 'Low' && score >= 7) {
    return 'You rated your answer Low, but your score was strong. You may be underestimating the quality of your answer.'
  }
  if (level === 'Medium' && score >= 5 && score <= 8) {
    return 'Your confidence level mostly matched the AI evaluation.'
  }
  return 'Your confidence rating gives useful context for reviewing the feedback and improving your next attempt.'
}

function scoreStatusLabel(score: number): string {
  if (score <= 4) return 'Needs work'
  if (score <= 6) return 'Developing'
  if (score <= 8) return 'Strong'
  return 'Excellent'
}

function filterAndSortSubmissions(
  items: SavedSubmission[],
  interviewFilter: InterviewFilter,
  roleSearch: string,
  sortBy: SortBy,
): SavedSubmission[] {
  let list = [...items]
  if (interviewFilter !== 'all') {
    list = list.filter(s => s.interview_type === interviewFilter)
  }
  const q = roleSearch.trim().toLowerCase()
  if (q) {
    list = list.filter(s => getSubmissionRoleText(s).toLowerCase().includes(q))
  }
  if (sortBy === 'newest') {
    list.sort((a, b) => {
      const ta = getSubmissionTimestampMs(a)
      const tb = getSubmissionTimestampMs(b)
      if (ta === 0 && tb === 0) return 0
      if (ta === 0) return 1
      if (tb === 0) return -1
      return tb - ta
    })
  } else if (sortBy === 'highest') {
    list.sort((a, b) => {
      const sa = getSubmissionScore(a)
      const sb = getSubmissionScore(b)
      if (sa === null && sb === null) return 0
      if (sa === null) return 1
      if (sb === null) return -1
      return sb - sa
    })
  } else {
    list.sort((a, b) => {
      const sa = getSubmissionScore(a)
      const sb = getSubmissionScore(b)
      if (sa === null && sb === null) return 0
      if (sa === null) return 1
      if (sb === null) return -1
      return sa - sb
    })
  }
  return list
}

function collectValidScores(subs: SavedSubmission[]): number[] {
  const out: number[] = []
  for (const s of subs) {
    const n = getSubmissionScore(s)
    if (n !== null && Number.isFinite(n) && n >= 0 && n <= 10) out.push(n)
  }
  return out
}

function countWordsFromAnswer(text: string): number {
  const t = text.trim()
  if (!t) return 0
  return t.split(/\s+/).length
}

function answerLengthLine(wordCount: number): string {
  if (wordCount === 0) return 'Answer length: Start drafting your response.'
  if (wordCount < 40) return 'Answer length: Too short. Add more detail and a specific example.'
  if (wordCount <= 120) return 'Answer length: Good length for a concise interview answer.'
  if (wordCount <= 220) return 'Answer length: Strong detail, but make sure it stays focused.'
  return 'Answer length: This may be too long. Consider tightening your answer.'
}

function readinessStatusFromPct(pct: number): string {
  if (pct <= 49) return 'Needs Practice'
  if (pct <= 69) return 'Getting There'
  if (pct <= 84) return 'Interview Ready'
  return 'Very Strong'
}

function computeSubmissionPolish(subs: SavedSubmission[]): {
  bestScoreLine: string
  readinessLine: string
  readinessPct: number | null
  readinessStatus: string
} {
  const scores = collectValidScores(subs)
  if (scores.length === 0) {
    return {
      bestScoreLine: 'Best Score: No attempts yet',
      readinessLine: 'Interview Readiness: Not enough data yet',
      readinessPct: null,
      readinessStatus: '',
    }
  }
  const best = Math.max(...scores)
  const avg = scores.reduce((a, b) => a + b, 0) / scores.length
  const readinessPct = Math.round((avg / 10) * 100)
  return {
    bestScoreLine: `Best Score: ${best}/10`,
    readinessLine: `Interview Readiness: ${readinessPct}%`,
    readinessPct,
    readinessStatus: readinessStatusFromPct(readinessPct),
  }
}

function scoreExplanationParagraph(score: number): string {
  if (score <= 4) {
    return 'This score is low because the answer likely missed important details, lacked a clear example, or did not fully answer the interview question. Focus on giving a more complete response with specific actions and results.'
  }
  if (score <= 6) {
    return 'This score suggests the answer has a useful starting point but needs stronger structure, clearer details, and a more specific example to feel interview-ready.'
  }
  if (score <= 8) {
    return 'This score means the answer is solid and mostly interview-ready, but it could still improve with sharper wording, stronger evidence, or a clearer result.'
  }
  return 'This score means the answer is strong, clear, specific, and well-structured. It likely gives enough detail for an interviewer to understand your experience and impact.'
}

function CopyImprovedAnswerButton({ text }: { text: string }) {
  const [label, setLabel] = useState('Copy Improved Answer')
  const [err, setErr] = useState('')

  async function handleCopy() {
    setErr('')
    const t = text.trim()
    if (!t) {
      setErr('Could not copy answer.')
      return
    }
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text)
      } else {
        throw new Error('no clipboard')
      }
      setLabel('Copied')
      window.setTimeout(() => setLabel('Copy Improved Answer'), 2000)
    } catch {
      setErr('Could not copy answer.')
    }
  }

  return (
    <div className="copy-improved-wrap">
      <button type="button" className="secondary-btn copy-improved-btn" onClick={() => void handleCopy()}>
        {label}
      </button>
      {err ? <span className="copy-improved-err">{err}</span> : null}
    </div>
  )
}

function ExplainMyScorePanel({
  score,
  strengths,
  weaknesses,
}: {
  score: number
  strengths: string[]
  weaknesses: string[]
}) {
  const [open, setOpen] = useState(false)
  const topStrength = Array.isArray(strengths) && strengths.length > 0 ? strengths[0] : ''
  const topWeakness = Array.isArray(weaknesses) && weaknesses.length > 0 ? weaknesses[0] : ''

  return (
    <div className="explain-score-block">
      <button type="button" className="secondary-btn explain-score-toggle" onClick={() => setOpen(o => !o)}>
        Explain My Score
      </button>
      {open ? (
        <div className="explain-score-panel card card--explain-score">
          <h4 className="explain-score-panel__title">Why you got this score</h4>
          <p className="explain-score-panel__body">{scoreExplanationParagraph(score)}</p>
          {topStrength ? (
            <p className="explain-score-panel__line">
              <strong>Top strength:</strong> {topStrength}
            </p>
          ) : null}
          {topWeakness ? (
            <p className="explain-score-panel__line">
              <strong>Main improvement area:</strong> {topWeakness}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

function StageProgressTracker({ stage }: { stage: Stage }) {
  const steps: Array<{ key: Stage; label: string }> = [
    { key: 'setup', label: 'Setup' },
    { key: 'loading', label: 'Loading' },
    { key: 'answering', label: 'Answering' },
    { key: 'feedback', label: 'Feedback' },
  ]
  const activeIndex = steps.findIndex(s => s.key === stage)

  return (
    <div className="stage-progress-wrap">
      <nav className="stage-progress-nav" aria-label="Interview progress">
        <ol className="stage-progress stage-progress--pills">
        {steps.map((s, i) => {
          const isActive = s.key === stage
          const isDone = activeIndex >= 0 && i < activeIndex
          return (
            <li
              key={s.key}
              className={`${isActive ? 'is-active' : ''} ${isDone ? 'is-done' : ''}`.trim()}
              aria-current={isActive ? 'step' : undefined}
            >
              <span className="stage-progress__n">{i + 1}</span>
              <span className="stage-progress__l">{s.label}</span>
            </li>
          )
        })}
        </ol>
      </nav>
    </div>
  )
}

async function apiPost<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })

  if (!res.ok) {
    const payload = await res.json().catch(() => null)
    throw new Error(payload?.detail || `Server error (${res.status})`)
  }

  return res.json()
}

function StarStructurePanel({ star }: { star: StarCheck }) {
  const row = (label: string, ok: boolean) => (
    <div className="star-row" key={`star-${label}`}>
      <span>{label}</span>
      <span className={ok ? 'pill pill-present' : 'pill pill-missing'}>{ok ? 'Present' : 'Missing'}</span>
    </div>
  )
  return (
    <div className="star-check-panel star-check-panel--fun">
      <h3>STAR Structure Check</h3>
      {row('Situation', star.situation)}
      {row('Task', star.task)}
      {row('Action', star.action)}
      {row('Result', star.result)}
    </div>
  )
}

export default function MockInterviewApp() {
  const [role, setRole] = useState('')
  const [difficulty, setDifficulty] = useState<Difficulty>('medium')
  const [interviewType, setInterviewType] = useState<InterviewType>('general')
  const [practiceGoal, setPracticeGoal] = useState<PracticeGoal>('Sound more confident')
  const [confidenceLevel, setConfidenceLevel] = useState<ConfidenceLevel>('Medium')
  const [answer, setAnswer] = useState('')

  const [session, setSession] = useState<StartExamResponse | null>(null)
  const [question, setQuestion] = useState<GenerateQuestionResponse | null>(null)
  const [feedback, setFeedback] = useState<GradeAnswerResponse | null>(null)

  const [gradedAnswerSnapshot, setGradedAnswerSnapshot] = useState('')
  const [retryBaselineScore, setRetryBaselineScore] = useState<number | null>(null)
  const [attemptImprovement, setAttemptImprovement] = useState<{
    previous: number
    newScore: number
    delta: number
  } | null>(null)

  const [stage, setStage] = useState<Stage>('setup')
  const [view, setView] = useState<View>('home')
  const [loadingSetup, setLoadingSetup] = useState(false)
  const [loadingFeedback, setLoadingFeedback] = useState(false)
  const [loadingProgress, setLoadingProgress] = useState(12)
  const [answerElapsedSeconds, setAnswerElapsedSeconds] = useState(0)
  const [error, setError] = useState('')
  const [hintPool, setHintPool] = useState<string[]>([])
  const [hintIndex, setHintIndex] = useState(0)
  const [activeHint, setActiveHint] = useState<string>('')
  const [submissions, setSubmissions] = useState<SavedSubmission[]>(readSubmissionsFromStorage)
  const [selectedSubmission, setSelectedSubmission] = useState<SavedSubmission | null>(null)

  const [interviewFilter, setInterviewFilter] = useState<InterviewFilter>('all')
  const [sortBy, setSortBy] = useState<SortBy>('newest')
  const [roleSearch, setRoleSearch] = useState('')

  const [harsherFeedback, setHarsherFeedback] = useState(false)
  const [favorites, setFavorites] = useState<FavoriteQuestion[]>(readFavoritesFromStorage)

  const [keepSessionEnabled, setKeepSessionEnabled] = useState(readKeepSessionPreference)
  const activeRestoreApplied = useRef(false)
  const speechRecognitionRef = useRef<any>(null)

  const speechRecCtor = useMemo(() => getSpeechRecognitionConstructor(), [])
  const ttsSupported = useMemo(() => speechSynthesisAvailable(), [])

  const [isListening, setIsListening] = useState(false)
  const [voiceStatus, setVoiceStatus] = useState(() =>
    speechRecCtor ? VOICE_STATUS_READY : 'Voice input unavailable in this browser.',
  )

  const canEvaluate = Boolean(session && question && answer.trim() && !loadingFeedback)

  const filteredSubmissions = useMemo(
    () => filterAndSortSubmissions(submissions, interviewFilter, roleSearch, sortBy),
    [submissions, interviewFilter, roleSearch, sortBy],
  )

  const polishFromHistory = useMemo(() => computeSubmissionPolish(submissions), [submissions])

  const answerWordCount = useMemo(() => countWordsFromAnswer(answer), [answer])

  const stopSpeechSynthesis = useCallback(() => {
    if (speechSynthesisAvailable()) {
      window.speechSynthesis.cancel()
    }
  }, [])

  const speakAloudText = useCallback((text: string) => {
    if (!speechSynthesisAvailable()) return
    const t = text.trim()
    if (!t) return
    window.speechSynthesis.cancel()
    const u = new SpeechSynthesisUtterance(t)
    u.lang = 'en-US'
    window.speechSynthesis.speak(u)
  }, [])

  const stopVoiceRecognition = useCallback(() => {
    const rec = speechRecognitionRef.current
    if (!rec) {
      setIsListening(false)
      setVoiceStatus(
        speechRecCtor ? 'Voice input stopped.' : 'Voice input unavailable in this browser.',
      )
      return
    }
    try {
      rec.stop()
    } catch {
      try {
        rec.abort()
      } catch {
        // ignore
      }
    }
    speechRecognitionRef.current = null
    setIsListening(false)
    setVoiceStatus(
      speechRecCtor ? 'Voice input stopped.' : 'Voice input unavailable in this browser.',
    )
  }, [speechRecCtor])

  const clearAnswerField = useCallback(() => {
    setAnswer('')
    setVoiceStatus(
      speechRecCtor ? VOICE_STATUS_READY : 'Voice input unavailable in this browser.',
    )
  }, [speechRecCtor])

  const startVoiceRecognition = useCallback(() => {
    if (!speechRecCtor) return
    stopSpeechSynthesis()
    try {
      speechRecognitionRef.current?.stop?.()
    } catch {
      try {
        speechRecognitionRef.current?.abort?.()
      } catch {
        // ignore
      }
    }
    speechRecognitionRef.current = null

    const rec = new (speechRecCtor as new () => any)()
    speechRecognitionRef.current = rec
    rec.continuous = true
    rec.interimResults = false
    rec.lang = 'en-US'

    rec.onstart = () => {
      setIsListening(true)
      setVoiceStatus('Listening...')
    }

    rec.onresult = (event: any) => {
      let chunk = ''
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const r = event.results[i]
        if (r.isFinal) {
          chunk += r[0]?.transcript ?? ''
        }
      }
      const piece = chunk.trim()
      if (!piece) return
      setAnswer(prev => (prev.trim() ? `${prev.trim()} ${piece}` : piece))
    }

    rec.onerror = (event: any) => {
      const code = event.error as string
      if (code === 'not-allowed' || code === 'service-not-allowed') {
        setVoiceStatus('Microphone permission denied.')
      } else {
        setVoiceStatus('Speech recognition error. Please try again.')
      }
      setIsListening(false)
      speechRecognitionRef.current = null
    }

    rec.onend = () => {
      setIsListening(false)
      speechRecognitionRef.current = null
      setVoiceStatus(prev => {
        if (prev === 'Microphone permission denied.') return prev
        if (prev.startsWith('Speech recognition error')) return prev
        return speechRecCtor ? 'Voice input stopped.' : 'Voice input unavailable in this browser.'
      })
    }

    try {
      rec.start()
    } catch {
      setVoiceStatus('Speech recognition error. Please try again.')
      setIsListening(false)
      speechRecognitionRef.current = null
    }
  }, [speechRecCtor, stopSpeechSynthesis])

  useEffect(() => {
    if (stage === 'answering') return
    try {
      speechRecognitionRef.current?.abort?.()
    } catch {
      try {
        speechRecognitionRef.current?.stop?.()
      } catch {
        // ignore
      }
    }
    speechRecognitionRef.current = null
    setIsListening(false)
    setVoiceStatus(
      speechRecCtor ? VOICE_STATUS_READY : 'Voice input unavailable in this browser.',
    )
  }, [stage, speechRecCtor])

  useEffect(() => {
    return () => {
      try {
        speechRecognitionRef.current?.abort?.()
      } catch {
        try {
          speechRecognitionRef.current?.stop?.()
        } catch {
          // ignore
        }
      }
      speechRecognitionRef.current = null
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel()
      }
    }
  }, [])

  useEffect(() => {
    try {
      window.localStorage.setItem(SUBMISSIONS_STORAGE_KEY, JSON.stringify(submissions))
    } catch {
      // Ignore storage write failures; history still works in-memory.
    }
  }, [submissions])

  useEffect(() => {
    try {
      window.localStorage.setItem(FAVORITES_STORAGE_KEY, JSON.stringify(favorites))
    } catch {
      // ignore
    }
  }, [favorites])

  useEffect(() => {
    if (stage !== 'loading') return
    const timer = setInterval(() => {
      setLoadingProgress(prev => (prev >= 92 ? prev : prev + 7))
    }, 220)
    return () => clearInterval(timer)
  }, [stage])

  useEffect(() => {
    if (stage !== 'answering' || loadingFeedback) return
    const timer = setInterval(() => {
      setAnswerElapsedSeconds(prev => prev + 1)
    }, 1000)
    return () => clearInterval(timer)
  }, [stage, loadingFeedback])

  const showClearCurrentSession =
    view === 'home' &&
    (session !== null ||
      question !== null ||
      stage !== 'setup' ||
      role.trim().length > 0 ||
      feedback !== null)

  const handleClearCurrentSession = useCallback(() => {
    try {
      speechRecognitionRef.current?.abort?.()
    } catch {
      try {
        speechRecognitionRef.current?.stop?.()
      } catch {
        // ignore
      }
    }
    speechRecognitionRef.current = null
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel()
    }
    setIsListening(false)
    setVoiceStatus(
      getSpeechRecognitionConstructor()
        ? VOICE_STATUS_READY
        : 'Voice input unavailable in this browser.',
    )
    try {
      window.localStorage.removeItem(ACTIVE_SESSION_KEY)
    } catch {
      // ignore
    }
    setView('home')
    setStage('setup')
    setSession(null)
    setQuestion(null)
    setFeedback(null)
    setAnswer('')
    setGradedAnswerSnapshot('')
    setRetryBaselineScore(null)
    setAttemptImprovement(null)
    setAnswerElapsedSeconds(0)
    setHintPool([])
    setHintIndex(0)
    setActiveHint('')
    setError('')
    setLoadingSetup(false)
    setLoadingFeedback(false)
    setLoadingProgress(12)
    setRole('')
    setDifficulty('medium')
    setInterviewType('general')
    setPracticeGoal('Sound more confident')
    setConfidenceLevel('Medium')
    setHarsherFeedback(false)
    setSelectedSubmission(null)
  }, [])

  const persistActiveSession = useCallback(() => {
    if (!keepSessionEnabled) return
    const snap: ActiveSessionSnapshot = {
      v: ACTIVE_SESSION_VERSION,
      view,
      stage,
      role,
      difficulty,
      interview_type: interviewType,
      practice_goal: practiceGoal,
      confidence_level: confidenceLevel,
      answer,
      session,
      question,
      feedback,
      graded_answer_snapshot: gradedAnswerSnapshot,
      retry_baseline_score: retryBaselineScore,
      attempt_improvement: attemptImprovement,
      answer_elapsed_seconds: answerElapsedSeconds,
      hint_pool: hintPool,
      hint_index: hintIndex,
      active_hint: activeHint,
      loading_progress: loadingProgress,
      harsher_feedback: harsherFeedback,
    }
    try {
      window.localStorage.setItem(ACTIVE_SESSION_KEY, JSON.stringify(snap))
    } catch {
      // ignore
    }
  }, [
    keepSessionEnabled,
    view,
    stage,
    role,
    difficulty,
    interviewType,
    practiceGoal,
    confidenceLevel,
    answer,
    session,
    question,
    feedback,
    gradedAnswerSnapshot,
    retryBaselineScore,
    attemptImprovement,
    answerElapsedSeconds,
    hintPool,
    hintIndex,
    activeHint,
    loadingProgress,
    harsherFeedback,
  ])

  useLayoutEffect(() => {
    if (activeRestoreApplied.current) return
    activeRestoreApplied.current = true
    if (!readKeepSessionPreference()) return
    const raw = window.localStorage.getItem(ACTIVE_SESSION_KEY)
    if (!raw) return
    const p = parseActiveSession(raw)
    if (!p || p.v !== ACTIVE_SESSION_VERSION) return

    const nextView = parseView(p.view)
    let nextStage = parseStage(p.stage)
    const nextRole = typeof p.role === 'string' ? p.role : ''
    const nextDifficulty = parseDifficulty(p.difficulty)
    const nextInterviewType = parseInterviewType(p.interview_type)
    const nextPracticeGoal = normalizePracticeGoalStored(p.practice_goal)
    const nextConfidence = parseConfidence(p.confidence_level)
    const nextAnswer = typeof p.answer === 'string' ? p.answer : ''
    const nextGraded = typeof p.graded_answer_snapshot === 'string' ? p.graded_answer_snapshot : ''
    const nextRetry =
      typeof p.retry_baseline_score === 'number' && !Number.isNaN(p.retry_baseline_score)
        ? p.retry_baseline_score
        : null
    const nextAttempt =
      p.attempt_improvement &&
      typeof p.attempt_improvement.previous === 'number' &&
      typeof p.attempt_improvement.newScore === 'number' &&
      typeof p.attempt_improvement.delta === 'number'
        ? p.attempt_improvement
        : null
    const nextElapsed =
      typeof p.answer_elapsed_seconds === 'number' && p.answer_elapsed_seconds >= 0
        ? Math.floor(p.answer_elapsed_seconds)
        : 0
    const nextHintPool = Array.isArray(p.hint_pool) ? p.hint_pool.filter((x): x is string => typeof x === 'string') : []
    const nextHintIndex =
      typeof p.hint_index === 'number' && !Number.isNaN(p.hint_index) ? Math.max(0, Math.floor(p.hint_index)) : 0
    const nextActiveHint = typeof p.active_hint === 'string' ? p.active_hint : ''
    const nextLoadingProgress =
      typeof p.loading_progress === 'number' && !Number.isNaN(p.loading_progress)
        ? Math.min(92, Math.max(12, Math.floor(p.loading_progress)))
        : 12
    const nextHarsher = p.harsher_feedback === true

    const sess =
      p.session &&
      typeof p.session === 'object' &&
      p.session !== null &&
      typeof (p.session as StartExamResponse).session_id === 'string'
        ? (p.session as StartExamResponse)
        : null
    const q =
      p.question &&
      typeof p.question === 'object' &&
      p.question !== null &&
      typeof (p.question as GenerateQuestionResponse).question === 'string'
        ? (p.question as GenerateQuestionResponse)
        : null
    const fb =
      p.feedback &&
      typeof p.feedback === 'object' &&
      p.feedback !== null &&
      Array.isArray((p.feedback as GradeAnswerResponse).strengths)
        ? (p.feedback as GradeAnswerResponse)
        : null

    if (nextStage === 'loading') {
      nextStage = q ? 'answering' : 'setup'
    }
    if (nextStage === 'answering' && !q) {
      nextStage = 'setup'
    }
    if (nextStage === 'feedback' && !fb) {
      nextStage = q ? 'answering' : 'setup'
    }

    setView(nextView)
    setStage(nextStage)
    setRole(nextRole)
    setDifficulty(nextDifficulty)
    setInterviewType(nextInterviewType)
    setPracticeGoal(nextPracticeGoal)
    setConfidenceLevel(nextConfidence)
    setAnswer(nextAnswer)
    setGradedAnswerSnapshot(nextGraded)
    setRetryBaselineScore(nextRetry)
    setAttemptImprovement(nextAttempt)
    setAnswerElapsedSeconds(nextElapsed)
    setHintPool(nextHintPool)
    setHintIndex(nextHintIndex)
    setActiveHint(nextActiveHint)
    setLoadingProgress(nextLoadingProgress)
    setHarsherFeedback(nextHarsher)
    setSession(sess)
    setQuestion(q)
    setFeedback(fb)
    setError('')
    setLoadingSetup(false)
    setLoadingFeedback(false)
    setSelectedSubmission(null)
  }, [])

  useEffect(() => {
    persistActiveSession()
  }, [persistActiveSession])

  function handleKeepSessionToggle(next: boolean) {
    try {
      window.localStorage.setItem(KEEP_SESSION_ENABLED_KEY, next ? 'true' : 'false')
      if (!next) {
        window.localStorage.removeItem(ACTIVE_SESSION_KEY)
      }
    } catch {
      // ignore
    }
    setKeepSessionEnabled(next)
  }

  async function handleGenerateQuestion() {
    if (!role.trim()) return
    stopSpeechSynthesis()
    try {
      speechRecognitionRef.current?.abort?.()
    } catch {
      try {
        speechRecognitionRef.current?.stop?.()
      } catch {
        // ignore
      }
    }
    speechRecognitionRef.current = null
    setIsListening(false)
    setVoiceStatus(
      speechRecCtor ? VOICE_STATUS_READY : 'Voice input unavailable in this browser.',
    )
    setLoadingSetup(true)
    setStage('loading')
    setLoadingProgress(12)
    setAnswerElapsedSeconds(0)
    setError('')
    setFeedback(null)
    setAnswer('')
    setGradedAnswerSnapshot('')
    setRetryBaselineScore(null)
    setAttemptImprovement(null)
    setConfidenceLevel('Medium')
    setSession(null)
    setQuestion(null)

    try {
      const newSession = await apiPost<StartExamResponse>('/api/start-exam', {
        domain: role.trim(),
        difficulty,
        interview_type: interviewType,
        practice_goal: practiceGoal,
        num_questions: 1,
        topics: [],
        student_name: 'Candidate',
      })
      setSession(newSession)

      const nextQuestion = await apiPost<GenerateQuestionResponse>('/api/generate-question', {
        session_id: newSession.session_id,
        practice_goal: practiceGoal,
      })
      setQuestion(nextQuestion)
      const pool = shuffled(buildHintOptions(nextQuestion))
      setHintPool(pool)
      setHintIndex(0)
      setActiveHint('')
      setStage('answering')
    } catch (err) {
      setStage('setup')
      setError(err instanceof Error ? err.message : 'Could not generate interview question.')
    } finally {
      setLoadingSetup(false)
    }
  }

  async function handleEvaluate() {
    if (!session || !question || !answer.trim()) return
    stopSpeechSynthesis()
    try {
      speechRecognitionRef.current?.abort?.()
    } catch {
      try {
        speechRecognitionRef.current?.stop?.()
      } catch {
        // ignore
      }
    }
    speechRecognitionRef.current = null
    setIsListening(false)
    setLoadingFeedback(true)
    setError('')
    setFeedback(null)
    setAttemptImprovement(null)

    try {
      const result = await apiPost<GradeAnswerResponse>('/api/grade-answer', {
        session_id: session.session_id,
        student_answer: answer.trim(),
        time_spent_seconds: answerElapsedSeconds,
        practice_goal: practiceGoal,
        confidence_level: confidenceLevel,
        harsher_feedback: harsherFeedback,
      })
      const snapshot = answer.trim()
      setGradedAnswerSnapshot(snapshot)
      setFeedback(result)

      let improvementDelta: number | undefined
      let prevStored: number | undefined
      if (retryBaselineScore !== null) {
        improvementDelta = result.overall_score - retryBaselineScore
        prevStored = retryBaselineScore
        setAttemptImprovement({
          previous: retryBaselineScore,
          newScore: result.overall_score,
          delta: improvementDelta,
        })
        setRetryBaselineScore(null)
      }

      const iso = new Date().toISOString()
      const star =
        interviewType === 'behavioral'
          ? normalizeStarCheck(result.star_check ?? null)
          : (result.star_check ?? null)

      setSubmissions(prev => [
        {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          created_at: iso,
          timestamp: iso,
          role: role.trim() || session.domain,
          difficulty,
          interview_type: interviewType,
          practice_goal: practiceGoal,
          confidence_level: confidenceLevel,
          question: question.question,
          submitted_answer: snapshot,
          feedback: result,
          score: result.overall_score,
          star_check: interviewType === 'behavioral' ? star : null,
          harsher_feedback: harsherFeedback,
          ...(prevStored !== undefined ? { previous_score: prevStored, improvement: improvementDelta } : {}),
        },
        ...prev,
      ])
      setStage('feedback')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not evaluate interview answer.')
    } finally {
      setLoadingFeedback(false)
    }
  }

  async function handleTryThisQuestionAgain() {
    if (!session || !feedback) return
    setError('')
    stopSpeechSynthesis()
    try {
      speechRecognitionRef.current?.abort?.()
    } catch {
      try {
        speechRecognitionRef.current?.stop?.()
      } catch {
        // ignore
      }
    }
    speechRecognitionRef.current = null
    setIsListening(false)
    setVoiceStatus(
      speechRecCtor ? VOICE_STATUS_READY : 'Voice input unavailable in this browser.',
    )
    try {
      await apiPost<{ status: string }>('/api/prepare-answer-retry', {
        session_id: session.session_id,
      })
      setRetryBaselineScore(feedback.overall_score)
      setAnswer('')
      setConfidenceLevel('Medium')
      setAnswerElapsedSeconds(0)
      setGradedAnswerSnapshot('')
      setAttemptImprovement(null)
      setFeedback(null)
      setActiveHint('')
      setStage('answering')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not prepare another attempt.')
    }
  }

  const isQuestionFavorited = useCallback(
    (q: string) => favorites.some(f => f.question.trim() === q.trim()),
    [favorites],
  )

  const saveFavoriteForQuestion = useCallback(
    (meta: {
      question: string
      role: string
      difficulty: Difficulty
      interview_type: InterviewType
      practice_goal: string
    }) => {
      const q = meta.question.trim()
      if (!q) return
      setFavorites(prev => {
        if (prev.some(f => f.question.trim() === q)) return prev
        const item: FavoriteQuestion = {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          timestamp: new Date().toISOString(),
          role: meta.role.trim() || '—',
          difficulty: meta.difficulty,
          interview_type: meta.interview_type,
          practice_goal: meta.practice_goal,
          question: q,
        }
        return [item, ...prev]
      })
    },
    [],
  )

  const removeFavoriteById = useCallback((id: string) => {
    setFavorites(prev => prev.filter(f => f.id !== id))
  }, [])

  function renderFeedbackBody(
    fb: GradeAnswerResponse,
    opts: {
      questionText: string
      answerText: string
      interviewTypeLocal: InterviewType
      confidenceLevelLocal?: ConfidenceLevel | null
      attemptLocal: { previous: number; newScore: number; delta: number } | null
      showTryAgain: boolean
      favoriteMeta?: {
        role: string
        difficulty: Difficulty
        interview_type: InterviewType
        practice_goal: string
      }
    },
  ) {
    const {
      questionText,
      answerText,
      interviewTypeLocal,
      confidenceLevelLocal,
      attemptLocal,
      showTryAgain,
      favoriteMeta,
    } = opts
    const scoreRaw = fb.overall_score
    const score =
      typeof scoreRaw === 'number' && !Number.isNaN(scoreRaw)
        ? Math.min(10, Math.max(0, scoreRaw))
        : 0
    const star =
      interviewTypeLocal === 'behavioral' ? normalizeStarCheck(fb.star_check ?? null) : null

    const scoreMood = score <= 4 ? 'low' : score <= 6 ? 'mid' : score <= 8 ? 'high' : 'top'

    const strengthsList = Array.isArray(fb.strengths) ? fb.strengths : []
    const weaknessesList = Array.isArray(fb.weaknesses) ? fb.weaknesses : []
    const favorited = favoriteMeta ? isQuestionFavorited(questionText) : false

    return (
      <div className="feedback-layout">
        <div className="report-card report-card--accent-blue">
          <div className="report-card__head-row">
            <h3>Original interview question</h3>
            {favoriteMeta ? (
              <button
                type="button"
                className={`save-question-btn ${favorited ? 'is-saved' : ''}`}
                onClick={() => {
                  if (!favorited) {
                    saveFavoriteForQuestion({
                      question: questionText,
                      role: favoriteMeta.role,
                      difficulty: favoriteMeta.difficulty,
                      interview_type: favoriteMeta.interview_type,
                      practice_goal: favoriteMeta.practice_goal,
                    })
                  }
                }}
              >
                {favorited ? 'Saved' : 'Save Question'}
              </button>
            ) : null}
          </div>
          <p>{questionText}</p>
        </div>
        <div className="report-card report-card--accent-violet">
          <h3>Submitted answer</h3>
          <p>{answerText || 'No answer captured.'}</p>
        </div>

        <div className={`score-hero score-hero--${scoreMood}`}>
          <div>
            <div className="score-hero__label">Overall Score</div>
            <div className="score-hero__big">
              {fb.overall_score}/10
            </div>
            <p className="score-hero__band">
              <span className="score-hero__status-label">Status:</span> {scoreStatusLabel(score)}
            </p>
            <ExplainMyScorePanel score={score} strengths={strengthsList} weaknesses={weaknessesList} />
          </div>
        </div>

        <div className="score-grid">
          <div className="mini-score">
            <span>Communication</span>
            <strong>{fb.communication_score}/10</strong>
          </div>
          <div className="mini-score">
            <span>Relevance</span>
            <strong>{fb.relevance_score}/10</strong>
          </div>
          <div className="mini-score">
            <span>Specificity</span>
            <strong>{fb.specificity_score}/10</strong>
          </div>
        </div>

        {attemptLocal && (
          <div className="attempt-improvement-panel">
            <h3>Attempt Improvement</h3>
            <p>Previous score: {attemptLocal.previous}/10</p>
            <p>New score: {attemptLocal.newScore}/10</p>
            <p>
              Improvement:{' '}
              {attemptLocal.delta > 0
                ? `+${attemptLocal.delta}`
                : attemptLocal.delta < 0
                  ? `${attemptLocal.delta}`
                  : '0'}
            </p>
          </div>
        )}

        {confidenceLevelLocal != null && (
          <div className="confidence-reflection-panel">
            <h3>Confidence Reflection</h3>
            <p>{confidenceReflectionText(confidenceLevelLocal, score)}</p>
          </div>
        )}

        {interviewTypeLocal === 'behavioral' && star && <StarStructurePanel star={star} />}

        <div className="sw-grid">
          <div className="report-card report-card--strength">
            <h3>Strengths</h3>
            <ul>
              {strengthsList.map((item, i) => (
                <li key={i}>{item}</li>
              ))}
            </ul>
          </div>
          <div className="report-card report-card--weak">
            <h3>Weaknesses</h3>
            <ul>
              {weaknessesList.map((item, i) => (
                <li key={i}>{item}</li>
              ))}
            </ul>
          </div>
        </div>

        <div className="report-card report-card--accent-amber">
          <h3>Coaching Tip</h3>
          <p>{fb.coaching_tip}</p>
        </div>

        <div className="report-card report-card--improved-block">
          <h3 className="improved-answer-heading">Improved Answer</h3>
          <div className="improved-answer-card improved-answer-card--featured">
            {typeof fb.improved_answer === 'string' ? fb.improved_answer : ''}
          </div>
          <div className="improved-answer-actions">
            <CopyImprovedAnswerButton text={typeof fb.improved_answer === 'string' ? fb.improved_answer : ''} />
            {ttsSupported ? (
              <div className="read-aloud-btn-row">
                <button
                  type="button"
                  className="secondary-btn read-aloud-btn"
                  onClick={() =>
                    speakAloudText(typeof fb.improved_answer === 'string' ? fb.improved_answer : '')
                  }
                >
                  Read Improved Answer Aloud
                </button>
                <button type="button" className="secondary-btn read-aloud-btn" onClick={stopSpeechSynthesis}>
                  Stop Reading
                </button>
              </div>
            ) : null}
          </div>
        </div>

        {showTryAgain && (
          <div className="footer-actions footer-actions--center">
            <button
              type="button"
              className="btn-try-again"
              onClick={() => void handleTryThisQuestionAgain()}
            >
              Try This Question Again
            </button>
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="app-shell">
      <header className="site-hero" role="banner">
        <div className="site-hero__bg" aria-hidden />
        <div className="site-hero__content ami-center-wrap">
          <span className="hero-badge">Interview Practice Portal</span>
          <h1 className="hero-title">AI Mock Interviewer</h1>
          <p className="hero-subtitle">
            Practice realistic interview questions for your chosen role, build stronger answers, and get instant
            coaching.
          </p>
          <div className="hero-toolbar">
            <nav className="portal-nav" aria-label="Primary">
              <button
                type="button"
                className={view === 'home' ? 'active' : ''}
                onClick={() => {
                  setView('home')
                  setStage('setup')
                  setSelectedSubmission(null)
                }}
              >
                Home
              </button>
              <button
                type="button"
                className={view === 'submissions' ? 'active' : ''}
                onClick={() => {
                  setView('submissions')
                  setSelectedSubmission(null)
                }}
              >
                Previous Submissions
              </button>
            </nav>
            <div className="keep-session-control">
              <span className="keep-session-label" id="keep-session-label">
                Keep Session
              </span>
              <button
                type="button"
                className={`keep-session-switch ${keepSessionEnabled ? 'on' : ''}`}
                role="switch"
                aria-checked={keepSessionEnabled}
                aria-labelledby="keep-session-label"
                onClick={() => handleKeepSessionToggle(!keepSessionEnabled)}
              >
                <span className="keep-session-thumb" aria-hidden />
              </button>
            </div>
          </div>
        </div>
      </header>

      <main className="app-container">
        {view === 'submissions' && (
          <div className="ami-page">
            <div className="submissions-head ami-head-block">
              <h1 className="ami-page-title">Previous Submissions</h1>
              <p className="ami-section-lead">
                Review past attempts, filter by interview type, and track your progress.
              </p>
            </div>

            {!selectedSubmission && (
              <div className="polish-stats-row" aria-label="Progress from saved attempts">
                <div className="stat-badge stat-badge--best" role="status">
                  {polishFromHistory.bestScoreLine}
                </div>
                <div className="stat-badge stat-badge--ready" role="status">
                  <span className="stat-badge__main">{polishFromHistory.readinessLine}</span>
                  {polishFromHistory.readinessPct != null ? (
                    <span className="stat-badge__sub">{polishFromHistory.readinessStatus}</span>
                  ) : null}
                </div>
              </div>
            )}

            {!selectedSubmission && submissions.length > 0 && (
              <div className="card submissions-filters card--filters-centered">
                <label className="field filter-field">
                  <span>Interview Type</span>
                  <select
                    value={interviewFilter}
                    onChange={e => setInterviewFilter(e.target.value as InterviewFilter)}
                  >
                    <option value="all">All</option>
                    <option value="behavioral">Behavioral</option>
                    <option value="technical">Technical</option>
                    <option value="general">General</option>
                  </select>
                </label>
                <label className="field filter-field">
                  <span>Sort By</span>
                  <select value={sortBy} onChange={e => setSortBy(e.target.value as SortBy)}>
                    <option value="newest">Newest</option>
                    <option value="highest">Highest Score</option>
                    <option value="lowest">Lowest Score</option>
                  </select>
                </label>
                <label className="field filter-field">
                  <span>Search Role</span>
                  <input
                    value={roleSearch}
                    onChange={e => setRoleSearch(e.target.value)}
                    placeholder="Search by job role..."
                  />
                </label>
              </div>
            )}

            {selectedSubmission ? (
              <>
                <StageProgressTracker stage="feedback" />
                <div className="ami-head-block">
                  <h1 className="ami-page-title">Interview Feedback Report</h1>
                  <p className="ami-section-lead">
                    Review your score, see what worked, and use the improved answer to sharpen your next
                    attempt.
                  </p>
                </div>
                <div className="card card--report-shell">
                  {renderFeedbackBody(
                    {
                      ...selectedSubmission.feedback,
                      star_check:
                        selectedSubmission.feedback.star_check ??
                        selectedSubmission.star_check ??
                        null,
                    },
                    {
                      questionText: selectedSubmission.question,
                      answerText: selectedSubmission.submitted_answer,
                      interviewTypeLocal: selectedSubmission.interview_type ?? 'general',
                      confidenceLevelLocal:
                        selectedSubmission.confidence_level != null
                          ? selectedSubmission.confidence_level
                          : null,
                      attemptLocal:
                        typeof selectedSubmission.previous_score === 'number' &&
                        typeof selectedSubmission.improvement === 'number' &&
                        getSubmissionScore(selectedSubmission) !== null
                          ? {
                              previous: selectedSubmission.previous_score,
                              newScore: getSubmissionScore(selectedSubmission)!,
                              delta: selectedSubmission.improvement,
                            }
                          : null,
                      showTryAgain: false,
                      favoriteMeta: {
                        role: getSubmissionRoleText(selectedSubmission),
                        difficulty: selectedSubmission.difficulty,
                        interview_type: selectedSubmission.interview_type ?? 'general',
                        practice_goal: normalizePracticeGoalStored(selectedSubmission.practice_goal),
                      },
                    },
                  )}
                  <div className="saved-report-actions">
                    <button type="button" className="secondary-btn" onClick={() => setSelectedSubmission(null)}>
                      Back to Submissions
                    </button>
                  </div>
                </div>
              </>
            ) : submissions.length === 0 ? (
              <div className="empty-state">
                <p>
                  No previous submissions yet. Complete an interview practice session to see your feedback
                  history here.
                </p>
              </div>
            ) : (
              <>
                {filteredSubmissions.length === 0 ? (
                  <div className="empty-state">
                    <p>No submissions match the current filters.</p>
                  </div>
                ) : (
                  <ul className="submission-cards">
                    {filteredSubmissions.map(item => {
                      const sc = getSubmissionScore(item)
                      return (
                        <li key={item.id}>
                          <button
                            type="button"
                            className="submission-card"
                            onClick={() => setSelectedSubmission(item)}
                          >
                            <div>
                              <p className="submission-card__title">{getSubmissionRoleText(item) || '—'}</p>
                              <div className="submission-card__pills">
                                <span className="tag-pill tag-pill--type">{item.interview_type ?? 'general'}</span>
                                <span className="tag-pill tag-pill--diff">{item.difficulty}</span>
                                {item.practice_goal ? (
                                  <span className="tag-pill tag-pill--goal">{item.practice_goal}</span>
                                ) : null}
                              </div>
                              <p className="submission-card__preview">{item.question}</p>
                              <p className="submission-card__date">
                                {new Date(item.timestamp ?? item.created_at).toLocaleString()}
                              </p>
                            </div>
                            <div className="submission-card__score">
                              <div className="submission-card__score-badge" aria-hidden>
                                {sc != null ? `${sc}` : '—'}
                              </div>
                              <div className="submission-card__score-label">out of 10</div>
                            </div>
                          </button>
                        </li>
                      )
                    })}
                  </ul>
                )}
              </>
            )}

            {!selectedSubmission && favorites.length > 0 && (
              <section className="card favorites-card" aria-labelledby="favorites-heading">
                <h2 className="card__title" id="favorites-heading">
                  Favorite Questions
                </h2>
                <ul className="favorites-list">
                  {favorites.map(fav => (
                    <li key={fav.id} className="favorite-item">
                      <div className="favorite-item__main">
                        <div className="favorite-item__pills">
                          <span className="tag-pill tag-pill--goal">{fav.role}</span>
                          <span className="tag-pill tag-pill--diff">{fav.difficulty}</span>
                          <span className="tag-pill tag-pill--type">{fav.interview_type}</span>
                        </div>
                        <p className="favorite-item__question">{fav.question}</p>
                        <p className="favorite-item__meta">
                          Saved {new Date(fav.timestamp).toLocaleString()} · Goal: {fav.practice_goal}
                        </p>
                      </div>
                      <button
                        type="button"
                        className="secondary-btn secondary-btn--compact"
                        onClick={() => removeFavoriteById(fav.id)}
                      >
                        Remove
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </div>
        )}

        {view === 'home' && (
          <>
            {stage === 'setup' && (
              <div className="ami-page">
                <StageProgressTracker stage={stage} />
                {showClearCurrentSession && (
                  <div className="stage-clear-wrap">
                    <button type="button" className="secondary-btn stage-clear-btn" onClick={handleClearCurrentSession}>
                      Clear Current Session
                    </button>
                  </div>
                )}

                <div className="ami-head-block">
                  <h1 className="ami-page-title">Mock Interview Practice Workspace</h1>
                  <p className="ami-section-lead">
                    Enter any realistic job role, set your interview preferences, and get role-specific interview
                    practice with career-focused coaching.
                  </p>
                </div>

                <div className="how-it-strip" aria-label="Quick steps">
                  <div className="how-it-strip__item">
                    <span className="how-it-strip__n">1</span>
                    <span>Set preferences</span>
                  </div>
                  <div className="how-it-strip__item">
                    <span className="how-it-strip__n">2</span>
                    <span>Answer the prompt</span>
                  </div>
                  <div className="how-it-strip__item">
                    <span className="how-it-strip__n">3</span>
                    <span>Get coaching</span>
                  </div>
                </div>

                <div className="polish-stats-row polish-stats-row--home" aria-label="Progress from saved attempts">
                  <div className="stat-badge stat-badge--best" role="status">
                    {polishFromHistory.bestScoreLine}
                  </div>
                  <div className="stat-badge stat-badge--ready" role="status">
                    <span className="stat-badge__main">{polishFromHistory.readinessLine}</span>
                    {polishFromHistory.readinessPct != null ? (
                      <span className="stat-badge__sub">{polishFromHistory.readinessStatus}</span>
                    ) : null}
                  </div>
                </div>

                <div className="card card--setup card--accent-top">
                  <h2 className="card__title">Build Your Practice Session</h2>
                  <div className="form-grid-2">
                    <label className="field field--span-2">
                      <span>Job role or topic</span>
                      <input
                        value={role}
                        onChange={e => setRole(e.target.value)}
                        placeholder="e.g. Nurse, Store Manager, Teacher, Marketing Intern, Data Analyst, Electrician"
                        maxLength={200}
                      />
                      <p className="role-field-hint">
                        Enter any job role. The app will tailor the question to that role.
                      </p>
                      <div className="role-input-actions">
                        <button
                          type="button"
                          className="secondary-btn random-role-btn"
                          onClick={() => {
                            const pick =
                              RANDOM_ROLE_LIST[Math.floor(Math.random() * RANDOM_ROLE_LIST.length)]
                            setRole(pick)
                          }}
                        >
                          Random Role
                        </button>
                      </div>
                    </label>
                    <label className="field">
                      <span className="label-with-tip">
                        <span>Difficulty</span>
                        <span className="info-tip">
                          <button
                            type="button"
                            className="info-tip__btn"
                            aria-label="What difficulty levels mean"
                          >
                            ?
                          </button>
                          <span className="info-tip__panel" role="tooltip">
                            <span className="info-tip__block">
                              <strong>Easy</strong>
                              <span>
                                Friendly entry-level question with lower pressure and simple expectations.
                              </span>
                            </span>
                            <span className="info-tip__block">
                              <strong>Medium</strong>
                              <span>
                                Realistic interview question that expects a clear example, reasoning, and some
                                detail.
                              </span>
                            </span>
                            <span className="info-tip__block">
                              <strong>Hard</strong>
                              <span>
                                More challenging question that expects strong structure, specific evidence, and
                                thoughtful tradeoffs.
                              </span>
                            </span>
                          </span>
                        </span>
                      </span>
                      <select value={difficulty} onChange={e => setDifficulty(e.target.value as Difficulty)}>
                        <option value="easy">Easy</option>
                        <option value="medium">Medium</option>
                        <option value="hard">Hard</option>
                      </select>
                    </label>
                    <label className="field">
                      <span>Interview Type</span>
                      <select
                        id="setup-interview-type"
                        value={interviewType}
                        onChange={e => setInterviewType(e.target.value as InterviewType)}
                      >
                        <option value="behavioral">Behavioral</option>
                        <option value="technical">Technical</option>
                        <option value="general">General</option>
                      </select>
                    </label>
                    <label className="field" htmlFor="setup-practice-goal">
                      <span>Practice Goal</span>
                      <select
                        id="setup-practice-goal"
                        data-testid="setup-practice-goal"
                        value={practiceGoal}
                        onChange={e => setPracticeGoal(e.target.value as PracticeGoal)}
                      >
                        {PRACTICE_GOALS.map(g => (
                          <option key={g} value={g}>
                            {g}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                  <div className="harsher-feedback-row">
                    <div className="harsher-feedback-label">
                      <span id="harsher-feedback-label">Make feedback harsher</span>
                      <p className="muted harsher-feedback-hint">
                        Stricter scoring and more direct coaching. Still professional and constructive.
                      </p>
                    </div>
                    <button
                      type="button"
                      className={`harsher-toggle ${harsherFeedback ? 'on' : ''}`}
                      role="switch"
                      aria-checked={harsherFeedback}
                      aria-labelledby="harsher-feedback-label"
                      onClick={() => setHarsherFeedback(v => !v)}
                    >
                      <span className="harsher-toggle__thumb" aria-hidden />
                    </button>
                  </div>
                  <div className="generate-wrap">
                    <button
                      type="button"
                      className="primary-btn primary-btn--cta"
                      disabled={loadingSetup || !role.trim()}
                      onClick={() => void handleGenerateQuestion()}
                    >
                      Generate Question
                    </button>
                  </div>
                </div>

                <div className="role-pills-card">
                  <span className="role-pills-label">Example roles</span>
                  <div className="role-pills">
                    {EXAMPLE_ROLE_TAGS.map(label => (
                      <button
                        key={label}
                        type="button"
                        className="role-pill"
                        onClick={() => setRole(label)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {stage === 'loading' && (
              <div className="ami-page">
                <StageProgressTracker stage={stage} />
                {showClearCurrentSession && (
                  <div className="stage-clear-wrap">
                    <button type="button" className="secondary-btn stage-clear-btn" onClick={handleClearCurrentSession}>
                      Clear Current Session
                    </button>
                  </div>
                )}
                <div className="card loading-card card--accent-top">
                  <h2>Building your interview question...</h2>
                  <p className="muted">
                    We are tailoring a realistic prompt based on your role, difficulty, interview type, and
                    practice goal.
                  </p>
                  <div className="progress-track progress-track--fun">
                    <div className="progress-fill" style={{ width: `${loadingProgress}%` }} />
                  </div>
                  <p className="progress-label">{loadingProgress}% complete</p>
                  <div className="loading-chips" role="list">
                    <span className="loading-chip" role="listitem">
                      Reading role context
                    </span>
                    <span className="loading-chip" role="listitem">
                      Matching difficulty level
                    </span>
                    <span className="loading-chip" role="listitem">
                      Preparing coaching rubric
                    </span>
                  </div>
                </div>
              </div>
            )}

            {stage === 'answering' && question && (
              <div className="ami-page">
                <StageProgressTracker stage={stage} />
                {showClearCurrentSession && (
                  <div className="stage-clear-wrap">
                    <button type="button" className="secondary-btn stage-clear-btn" onClick={handleClearCurrentSession}>
                      Clear Current Session
                    </button>
                  </div>
                )}
                <div className="ami-head-block">
                  <h1 className="ami-page-title">Interview Question Session</h1>
                  <p className="ami-section-lead">
                    Take your time, write your answer, then get coaching that helps you improve.
                  </p>
                </div>
                <div className="session-layout session-layout--centered">
                  <div className="session-layout-main">
                    <div className="card card--question-accent">
                      <div className="question-card-head">
                        <h2 className="card__title">Your Interview Question</h2>
                        <button
                          type="button"
                          className={`save-question-btn ${isQuestionFavorited(question.question) ? 'is-saved' : ''}`}
                          onClick={() =>
                            saveFavoriteForQuestion({
                              question: question.question,
                              role: session?.domain ?? role,
                              difficulty,
                              interview_type: interviewType,
                              practice_goal: practiceGoal,
                            })
                          }
                        >
                          {isQuestionFavorited(question.question) ? 'Saved' : 'Save Question'}
                        </button>
                      </div>
                      {question.background_info ? <p className="question-lead">{question.background_info}</p> : null}
                      <p className="question-body">{question.question}</p>
                      {ttsSupported ? (
                        <div className="question-read-aloud-row">
                          <button
                            type="button"
                            className="primary-btn primary-btn--read-aloud"
                            onClick={() => {
                              const parts = [question.background_info, question.question].filter(Boolean)
                              speakAloudText(parts.join('. '))
                            }}
                          >
                            Read Question Aloud
                          </button>
                          <button type="button" className="secondary-btn" onClick={stopSpeechSynthesis}>
                            Stop Reading
                          </button>
                        </div>
                      ) : null}
                    </div>
                    <div className="card card--accent-top card--draft">
                      <h2 className="card__title">Draft Your Answer</h2>
                      <div className="answer-meta-row answer-meta-row--extended">
                        <span className="meta-chip meta-chip--words">
                          Words: <strong>{answerWordCount}</strong>
                        </span>
                        <span className="meta-chip meta-chip--time">
                          Time:{' '}
                          <strong>
                            {String(Math.floor(answerElapsedSeconds / 60)).padStart(2, '0')}:
                            {String(answerElapsedSeconds % 60).padStart(2, '0')}
                          </strong>
                        </span>
                        <span className="meta-chip meta-chip--length meta-chip--length-tip">
                          {answerLengthLine(answerWordCount)}
                        </span>
                      </div>
                      <label className="field">
                        <span>Your answer</span>
                        <textarea
                          rows={10}
                          placeholder="Type your interview response here..."
                          value={answer}
                          onChange={e => setAnswer(e.target.value)}
                          disabled={!question}
                        />
                      </label>
                      <div className="voice-controls-group">
                        <div className="voice-controls-row" role="group" aria-label="Voice input">
                          <button
                            type="button"
                            className="primary-btn primary-btn--voice"
                            disabled={!speechRecCtor || isListening || loadingFeedback}
                            onClick={() => startVoiceRecognition()}
                          >
                            Start Speaking
                          </button>
                          <button
                            type="button"
                            className="secondary-btn"
                            disabled={!isListening}
                            onClick={stopVoiceRecognition}
                          >
                            Stop Speaking
                          </button>
                          <button
                            type="button"
                            className="secondary-btn secondary-btn--outline"
                            disabled={loadingFeedback}
                            onClick={clearAnswerField}
                          >
                            Clear Answer
                          </button>
                        </div>
                        <p
                          className={`voice-status${isListening ? ' voice-status--listening' : ''}`}
                          role="status"
                          aria-live="polite"
                        >
                          {voiceStatus}
                        </p>
                      </div>
                      <div
                        className="confidence-segmented"
                        data-testid="answer-confidence-meter"
                        role="radiogroup"
                        aria-labelledby="answer-confidence-label"
                      >
                        <div className="field-label field-label--prominent" id="answer-confidence-label">
                          How confident do you feel about this answer?
                        </div>
                        <div className="confidence-segmented__buttons confidence-segmented__buttons--connected">
                          {(['Low', 'Medium', 'High'] as const).map(level => (
                            <button
                              key={level}
                              type="button"
                              role="radio"
                              aria-checked={confidenceLevel === level}
                              className={confidenceLevel === level ? 'is-active' : ''}
                              disabled={loadingFeedback}
                              onClick={() => setConfidenceLevel(level)}
                            >
                              {level}
                            </button>
                          ))}
                        </div>
                      </div>
                      <div className="action-row">
                        <button
                          type="button"
                          className="primary-btn primary-btn--submit"
                          disabled={!canEvaluate}
                          onClick={() => void handleEvaluate()}
                        >
                          {loadingFeedback ? 'Evaluating answer...' : 'Submit Answer'}
                        </button>
                        <button
                          type="button"
                          className="secondary-btn secondary-btn--hint"
                          disabled={loadingFeedback || hintPool.length === 0}
                          onClick={() => {
                            if (hintPool.length === 0) return
                            const nextHint = hintPool[hintIndex % hintPool.length]
                            setActiveHint(nextHint)
                            setHintIndex(prev => prev + 1)
                          }}
                        >
                          Hint
                        </button>
                      </div>
                      {activeHint && (
                        <p className="hint-text">
                          <strong>Hint:</strong> {activeHint}
                          {hintPool.length === 1 ? ' (single available hint)' : ''}
                        </p>
                      )}
                    </div>
                  </div>
                  <aside className="session-sidebar session-sidebar--colorful">
                    <div className="card card--sidebar-accent">
                      <h3>Session Details</h3>
                      <ul className="session-detail-list">
                        <li>
                          <span className="sb-k">Role</span>
                          <span className="sb-v">{session?.domain || role || '—'}</span>
                        </li>
                        <li>
                          <span className="sb-k">Difficulty</span>
                          <span className="sb-v">{difficulty}</span>
                        </li>
                        <li>
                          <span className="sb-k">Interview Type</span>
                          <span className="sb-v">{interviewType}</span>
                        </li>
                        <li>
                          <span className="sb-k">Practice Goal</span>
                          <span className="sb-v">{practiceGoal}</span>
                        </li>
                      </ul>
                    </div>
                    <div className="card card--sidebar-accent card--sidebar-warm">
                      <h3>Answer Tips</h3>
                      <ul className="session-tips-list">
                        <li>Be specific</li>
                        <li>Use examples</li>
                        <li>Explain your reasoning</li>
                        <li>Mention measurable results when possible</li>
                      </ul>
                    </div>
                  </aside>
                </div>
              </div>
            )}

            {stage === 'feedback' && feedback && (
              <div className="ami-page">
                <StageProgressTracker stage={stage} />
                {showClearCurrentSession && (
                  <div className="stage-clear-wrap">
                    <button type="button" className="secondary-btn stage-clear-btn" onClick={handleClearCurrentSession}>
                      Clear Current Session
                    </button>
                  </div>
                )}
                <div className="ami-head-block">
                  <h1 className="ami-page-title">Interview Feedback Report</h1>
                  <p className="ami-section-lead">
                    Review your score, see what worked, and use the improved answer to sharpen your next attempt.
                  </p>
                </div>
                <div className="card card--report-shell">
                  {renderFeedbackBody(feedback, {
                    questionText: question?.question ?? '',
                    answerText: gradedAnswerSnapshot,
                    interviewTypeLocal: interviewType,
                    confidenceLevelLocal: confidenceLevel,
                    attemptLocal: attemptImprovement,
                    showTryAgain: true,
                    favoriteMeta: {
                      role: role.trim() || session?.domain || '',
                      difficulty,
                      interview_type: interviewType,
                      practice_goal: practiceGoal,
                    },
                  })}
                </div>
              </div>
            )}

            {error && <div className="error-banner">{error}</div>}
          </>
        )}
      </main>
    </div>
  )
}
