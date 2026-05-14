import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import MockInterviewApp from './MockInterviewApp'

describe('MockInterviewApp visible UI', () => {
  const originalFetch = globalThis.fetch

  beforeEach(() => {
    window.localStorage.removeItem('ai_mock_interviewer_submissions')
    window.localStorage.removeItem('ai_mock_interviewer_favorite_questions')
    window.localStorage.removeItem('ai_mock_interviewer_keep_session_enabled')
    window.localStorage.removeItem('ai_mock_interviewer_active_session')
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
    vi.restoreAllMocks()
  })

  it('setup shows Job role, Difficulty, Interview Type, and Practice Goal before Generate', () => {
    render(<MockInterviewApp />)

    expect(screen.getByText('Job role or topic')).toBeInTheDocument()
    expect(screen.getByText('Difficulty')).toBeInTheDocument()
    expect(screen.getByText('Interview Type')).toBeInTheDocument()
    expect(screen.getByText('Practice Goal')).toBeInTheDocument()
    expect(screen.getByText(/Enter any job role/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Random Role' })).toBeInTheDocument()

    const practiceSelect = screen.getByTestId('setup-practice-goal')
    expect(practiceSelect).toBeVisible()
    expect(
      within(practiceSelect as HTMLElement).getByRole('option', { name: 'Sound more confident' }),
    ).toBeInTheDocument()

    expect(screen.getByRole('button', { name: 'Generate Question' })).toBeInTheDocument()
  })

  it('shows Keep Session switch in navigation', () => {
    render(<MockInterviewApp />)
    expect(screen.getByText('Keep Session')).toBeInTheDocument()
    expect(screen.getByRole('switch', { name: /keep session/i })).toBeInTheDocument()
  })

  it('does not wipe existing submissions in localStorage on first mount', () => {
    const existing = [
      {
        id: 'preserve-me',
        created_at: '2020-01-01T00:00:00.000Z',
        role: 'Alpha',
        difficulty: 'easy',
        interview_type: 'behavioral' as const,
        question: 'Tell me about a time',
        submitted_answer: 'x',
        feedback: {
          overall_score: 7,
          communication_score: 7,
          relevance_score: 7,
          specificity_score: 7,
          strengths: ['a'],
          weaknesses: ['b'],
          coaching_tip: 't',
          improved_answer: 'i',
          question_index: 0,
        },
      },
    ]
    window.localStorage.setItem('ai_mock_interviewer_submissions', JSON.stringify(existing))

    render(<MockInterviewApp />)

    const raw = window.localStorage.getItem('ai_mock_interviewer_submissions')
    expect(raw).toBeTruthy()
    const parsed = JSON.parse(raw!) as unknown[]
    expect(parsed).toHaveLength(1)
    expect((parsed[0] as { id: string }).id).toBe('preserve-me')
  })

  it('answering stage shows confidence meter directly above Submit Answer', async () => {
    const user = userEvent.setup()
    globalThis.fetch = vi.fn(async (input: RequestInfo) => {
      const url = typeof input === 'string' ? input : input.url
      if (url.includes('/api/start-exam')) {
        return new Response(
          JSON.stringify({
            session_id: 'sess-test',
            student_name: 'Candidate',
            domain: 'Engineer',
            difficulty: 'medium',
            interview_type: 'general',
            num_questions: 1,
            practice_goal: 'Sound more confident',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      if (url.includes('/api/generate-question')) {
        return new Response(
          JSON.stringify({
            background_info: 'Ctx',
            question: 'Why this role?',
            grading_rubric: ['Clarity'],
            topic: 'Motivation',
            question_index: 0,
            total_questions: 1,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      return new Response(JSON.stringify({ detail: 'unexpected' }), { status: 500 })
    }) as typeof fetch

    render(<MockInterviewApp />)
    await user.type(screen.getByPlaceholderText(/Nurse, Store Manager/i), 'Software Engineer')
    await user.click(screen.getByRole('button', { name: 'Generate Question' }))

    expect(await screen.findByText('Interview Question Session')).toBeInTheDocument()
    expect(screen.getByText('How confident do you feel about this answer?')).toBeVisible()

    const submit = screen.getByRole('button', { name: 'Submit Answer' })
    const confidenceLabel = screen.getByText('How confident do you feel about this answer?')
    expect(
      confidenceLabel.compareDocumentPosition(submit) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
  })

  it('Previous Submissions shows filter controls above the list when non-empty', async () => {
    const user = userEvent.setup()
    window.localStorage.setItem(
      'ai_mock_interviewer_submissions',
      JSON.stringify([
        {
          id: '1',
          created_at: new Date().toISOString(),
          role: 'Alpha',
          difficulty: 'easy',
          interview_type: 'behavioral',
          question: 'Tell me about a time',
          submitted_answer: 'x',
          feedback: {
            overall_score: 7,
            communication_score: 7,
            relevance_score: 7,
            specificity_score: 7,
            strengths: ['a', 'b'],
            weaknesses: ['c', 'd'],
            coaching_tip: 't',
            improved_answer: 'i',
            question_index: 0,
          },
        },
      ]),
    )

    render(<MockInterviewApp />)
    await user.click(screen.getByRole('button', { name: 'Previous Submissions' }))

    expect(screen.getByText('Interview Type')).toBeInTheDocument()
    expect(screen.getByText('Sort By')).toBeInTheDocument()
    expect(screen.getByText('Search Role')).toBeInTheDocument()
    expect(screen.getByPlaceholderText('Search by job role...')).toBeVisible()
  })
})
