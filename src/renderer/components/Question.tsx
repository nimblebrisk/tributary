import { useLens } from '../lens'
import { useApp, type Question as QuestionData } from '../state'

/** Asks before something that can't be undone. */
export function Question({ question }: { question: QuestionData }) {
  const answer = useApp((s) => s.answer)
  const lens = useLens<HTMLDivElement>({ radius: 26, rim: 26, bend: 44, blur: 6 })
  return (
    <div className="scrim top" onClick={() => answer(false)}>
      <div
        ref={lens} className="glass question" role="alertdialog" aria-modal="true" aria-labelledby="question" aria-describedby="question-detail"
        onClick={(event) => event.stopPropagation()}
      >
        <h2 id="question">{question.title}</h2>
        <p id="question-detail">{question.detail}</p>
        <div>
          <button className="button" autoFocus onClick={() => answer(false)}>Cancel</button>
          <button className="button danger" onClick={() => answer(true)}>{question.action}</button>
        </div>
      </div>
    </div>
  )
}
