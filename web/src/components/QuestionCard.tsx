import { useState } from 'react';
import { Check, CircleHelp, Send } from 'lucide-react';
import type { AskQuestion, QuestionAnswers, QuestionPayload } from '../types';

interface QuestionCardProps {
  question: NonNullable<import('../types').StoredMessage['question']>;
  onAnswer: (questionId: string, answers: QuestionAnswers) => void;
}

const COPY = {
  en: {
    questions: 'Questions',
    recommended: 'Recommended',
    optional: 'optional',
    submit: 'Send answers',
    answered: 'Answers sent',
    typeHere: 'Type your answer here…',
    chooseOne: 'Choose one',
    chooseMany: 'Choose any',
    ready: 'Ready to send',
    remaining: (count: number) => `${count} required ${count === 1 ? 'answer' : 'answers'} remaining`,
  },
  ar: {
    questions: 'الأسئلة',
    recommended: 'موصى به',
    optional: 'اختياري',
    submit: 'إرسال الإجابات',
    answered: 'تم إرسال الإجابات',
    typeHere: 'اكتب إجابتك هنا…',
    chooseOne: 'اختر واحدة',
    chooseMany: 'اختر ما ينطبق',
    ready: 'جاهز للإرسال',
    remaining: (count: number) => `تبقى ${count} ${count === 1 ? 'إجابة' : 'إجابات'} مطلوبة`,
  },
};

function initialAnswers(questions: AskQuestion[]): QuestionAnswers {
  const answers: QuestionAnswers = {};
  for (const question of questions) {
    if (question.type !== 'choice' || !question.options?.length) continue;
    const recommended = question.options.filter((option) => option.recommended);
    const chosen = (recommended.length ? recommended : []).map((option) => option.value || option.label);
    answers[question.id] = question.multi ? chosen : chosen[0] || '';
  }
  return answers;
}

function selectedValues(value: string | string[] | undefined): string[] {
  if (Array.isArray(value)) return value;
  return value ? [value] : [];
}

export default function QuestionCard({ question, onAnswer }: QuestionCardProps) {
  const payload: QuestionPayload = question.payload;
  const t = payload.language === 'ar' ? COPY.ar : COPY.en;
  const direction = payload.language === 'ar' ? 'rtl' : 'auto';
  const [values, setValues] = useState<QuestionAnswers>(() => initialAnswers(payload.questions));
  const answered = question.status === 'answered';

  const toggle = (item: AskQuestion, label: string) => {
    setValues((previous) => {
      if (!item.multi) return { ...previous, [item.id]: label };
      const current = selectedValues(previous[item.id]);
      const next = current.includes(label) ? current.filter((value) => value !== label) : [...current, label];
      return { ...previous, [item.id]: next };
    });
  };

  const remaining = payload.questions.filter((item) => {
    if (item.required === false) return false;
    return !selectedValues(values[item.id]).some((value) => value.trim());
  }).length;
  const canSubmit = remaining === 0;
  const submitHintId = `${question.id}-submit-hint`;

  const submit = () => {
    if (!canSubmit || answered) return;
    onAnswer(question.id, values);
  };

  if (answered) {
    return (
      <div className="question-card question-answered" dir={direction}>
        <div className="question-head"><Check size={15} /><strong>{t.answered}</strong></div>
        <div className="question-summary">
          {payload.questions.map((item) => {
            const value = values[item.id] ?? question.answers?.[item.id];
            const text = Array.isArray(value) ? value.join(', ') : String(value || '—');
            return <div key={item.id}><span>{item.prompt}</span><b>{text}</b></div>;
          })}
        </div>
      </div>
    );
  }

  return (
    <div className="question-card" dir={direction}>
      <div className="question-head">
        <CircleHelp size={16} />
        <div className="question-title">
          <strong>{payload.title || t.questions}</strong>
          {payload.description && <span>{payload.description}</span>}
        </div>
        <span className="question-count">{payload.questions.length} {t.questions}</span>
      </div>

      <div className="question-list">
        {payload.questions.map((item, index) => {
          const selected = selectedValues(values[item.id]);
          return (
            <div className="question-item" key={item.id}>
              <div className="question-label">
                <span className="question-index">{index + 1}</span>
                <div>
                  <strong>{item.prompt}</strong>
                  {item.help && <small>{item.help}</small>}
                  {item.required === false && <small className="question-optional">{t.optional}</small>}
                </div>
              </div>

              {item.type === 'text' ? (
                <textarea
                  className="question-input"
                  dir="auto"
                  value={String(values[item.id] || '')}
                  placeholder={item.placeholder || t.typeHere}
                  rows={2}
                  onChange={(event) => setValues((previous) => ({ ...previous, [item.id]: event.target.value }))}
                />
              ) : (
                <div className="question-options">
                  <div className="question-hint">{item.multi ? t.chooseMany : t.chooseOne}</div>
                  {(item.options || []).map((option, optionIndex) => {
                    const label = option.value || option.label;
                    const active = selected.includes(label);
                    return (
                      <button
                        type="button"
                        key={`${label}-${optionIndex}`}
                        className={`question-option ${active ? 'selected' : ''}`}
                        onClick={() => toggle(item, label)}
                        aria-pressed={active}
                      >
                        <span className="question-radio">{active && <Check size={11} />}</span>
                        <span className="question-option-copy">
                          <strong>{option.label}</strong>
                          {option.description && <small>{option.description}</small>}
                        </span>
                        {option.recommended && <span className="question-badge">{t.recommended}</span>}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>

      <div className="question-actions">
        <small id={submitHintId} className="question-submit-hint" aria-live="polite">
          {canSubmit ? t.ready : t.remaining(remaining)}
        </small>
        <button
          type="button"
          className="btn btn-primary"
          onClick={submit}
          disabled={!canSubmit}
          title={canSubmit ? t.submit : t.remaining(remaining)}
        >
          <Send size={14} />
          {t.submit}
        </button>
      </div>
    </div>
  );
}
