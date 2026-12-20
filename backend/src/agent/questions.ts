import type { AgentQuestion, QuestionAnswers } from '@ops-console/shared';
import type { z } from 'zod';
import { validationFailed } from '../common/errors';
import type { questionInputSchema } from './parts';

/** What Claude's `AskUserQuestion` is told when the operator dismisses its question. */
export const QUESTION_DISMISSED =
  'The operator dismissed the question without answering it. Carry on without the answer.';

/** One question of Claude's `AskUserQuestion`. It has no id, so its text is the id, as Claude Code keys the answers. */
export const claudeQuestion = (question: z.infer<typeof questionInputSchema>['questions'][number]): AgentQuestion => ({
  id: question.question,
  header: question.header ?? '',
  text: question.question,
  multi_select: question.multiSelect ?? false,
  secret: false,
  options: question.options.map((option) => ({ label: option.label, description: option.description ?? '' })),
});

/**
 * The operator's answers to one Agent question, checked against its questions: every question has one, a single
 * choice, a typed answer and a secret hold one value that is not blank, and a multi-select question holds its picks,
 * each once, or none. Values are trimmed, except a secret's, which goes on as it was typed.
 */
export function checkAnswers(questions: AgentQuestion[], answers: QuestionAnswers): QuestionAnswers {
  const asked = new Set(questions.map((question) => question.id));
  const stray = Object.keys(answers).find((id) => !asked.has(id));
  if (stray !== undefined) throw validationFailed(`this request has no question ${JSON.stringify(stray)}`);
  return Object.fromEntries(
    questions.map((question) => {
      const name = JSON.stringify(question.header || question.text);
      const given = Object.hasOwn(answers, question.id) ? answers[question.id] : undefined;
      if (given === undefined) throw validationFailed(`question ${name} has no answer`);
      const values = [...new Set(question.secret ? given : given.map((value) => value.trim()))];
      if (values.some((value) => value.trim() === '')) throw validationFailed(`an answer to question ${name} is blank`);
      if (!question.multi_select && values.length !== 1) {
        throw validationFailed(`question ${name} takes one answer`);
      }
      return [question.id, values];
    }),
  );
}
