import type { AgentQuestion, AnswerAttachments, QuestionAnswers, QuestionRequest } from '@ops-console/shared';
import { useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { AttachmentViewer, type Viewed } from '../components/ui/attachment-viewer';
import { Button, Spinner } from '../components/ui/button';
import { Checkbox } from '../components/ui/checkbox';
import { Markdown } from '../components/ui/markdown';
import { Radio } from '../components/ui/radio';
import { useAnswerQuestion } from '../lib/queries';
import { dropStored, useStored } from '../lib/remember';
import { AttachmentChips } from '../workspace/attachment-chips';
import { AttachButton, clearAttachments, filesIn, useAttachments } from '../workspace/attachments';
import { carryDisplacedAnswer, withdrawDisplacedAnswer } from './displaced-answer';

const draftSchema = z.object({
  at: z.number().int().nonnegative(),
  answers: z.record(z.string(), z.object({ picked: z.array(z.string()), custom: z.string() })),
  /** The names of the files attached to each question's answer. */
  files: z.record(z.string(), z.array(z.string())).default({}),
});

type Draft = z.infer<typeof draftSchema>;
type Answer = Draft['answers'][string];

const NONE: Answer = { picked: [], custom: '' };
const EMPTY: Draft = { at: 0, answers: {}, files: {} };

/** Where a question's picks and typed answers wait in the browser, so a reload keeps them. A secret is never kept. */
export const questionDraftKey = (sessionId: string, requestId: string) =>
  `workspace.question.${sessionId}.${requestId}`;

/** Where the files attached to a question's answers wait, uploaded to the Session's attachments. */
const questionFilesKey = (sessionId: string, requestId: string) => `workspace.question-files.${sessionId}.${requestId}`;

/**
 * One question's answer, or null while it has none: typed text wins over the options picked; a multi-select question
 * with nothing picked answers "none of these"; a secret is sent as typed.
 */
export function answerOf(question: AgentQuestion, answer: Answer): string[] | null {
  if (question.secret) return answer.custom === '' ? null : [answer.custom];
  const typed = answer.custom.trim();
  if (typed !== '') return [typed];
  if (question.multi_select) return answer.picked;
  return answer.picked.length > 0 ? answer.picked.slice(0, 1) : null;
}

/**
 * The agent's open question above the message box, one question at a time: pick an option (1-9 picks by number) or
 * type an answer, a secret in a Masked field. Each question keeps its own answer; the last question sends them all.
 * Dismiss ends the question with no answer, and the agent carries on.
 */
export function QuestionPanel({
  sessionId,
  request,
  setPrompt,
}: {
  sessionId: string;
  request: QuestionRequest;
  /** Changes the Session's message box, where an answer an option replaced goes. */
  setPrompt: (update: (now: string) => string) => void;
}) {
  const key = questionDraftKey(sessionId, request.request_id);
  const [draft, setDraft] = useStored(key, draftSchema, EMPTY, 'typing');
  // A secret stays in this page's memory only.
  const [secrets, setSecrets] = useState<Record<string, string>>({});
  const reply = useAnswerQuestion(sessionId);
  const filesKey = questionFilesKey(sessionId, request.request_id);
  const attachments = useAttachments(sessionId, filesKey);
  const [viewed, setViewed] = useState<Viewed | null>(null);
  const advance = useRef<number | null>(null);
  // Typed answers an option replaced, oldest first, while they sit in the message box.
  const [setAside, setSetAside] = useState<{ questionId: string; text: string }[]>([]);
  const { questions } = request;
  const at = Math.min(draft.at, questions.length - 1);
  const question = questions[at];
  const answerFor = (one: AgentQuestion): Answer =>
    one.secret ? { picked: [], custom: secrets[one.id] ?? '' } : (draft.answers[one.id] ?? NONE);
  const answer = question ? answerFor(question) : NONE;
  const last = at === questions.length - 1;
  const pending = reply.isPending;
  const answered = question !== undefined && answerOf(question, answer) !== null;
  const everyAnswered = questions.every((one) => answerOf(one, answerFor(one)) !== null);
  const filesOf = (one: AgentQuestion) => (one.secret ? [] : (draft.files[one.id] ?? []));
  const shownFiles = question ? filesOf(question) : [];
  const uploading = attachments.uploading(questions.flatMap(filesOf));

  useEffect(() => () => window.clearTimeout(advance.current ?? undefined), []);

  const goTo = (next: number) => setDraft((now) => ({ ...now, at: next }));
  const change = (next: Answer) => {
    if (!question) return;
    if (question.secret) setSecrets((now) => ({ ...now, [question.id]: next.custom }));
    else setDraft((now) => ({ ...now, answers: { ...now.answers, [question.id]: next } }));
  };
  const pick = (label: string) => {
    if (!question || pending) return;
    // The option replaces a typed answer. What was typed is the operator's own text: it goes to the message box.
    const typed = answer.custom.trim();
    if (!question.secret && typed !== '') {
      setPrompt((now) => carryDisplacedAnswer(now, typed));
      setSetAside((now) => [...now, { questionId: question.id, text: typed }]);
    }
    if (question.multi_select) {
      const picked = answer.picked.includes(label)
        ? answer.picked.filter((one) => one !== label)
        : [...answer.picked, label];
      change({ picked, custom: '' });
      return;
    }
    change({ picked: [label], custom: '' });
    // A single choice moves on by itself, except on the last question, which waits for Send.
    window.clearTimeout(advance.current ?? undefined);
    if (!last) advance.current = window.setTimeout(() => goTo(at + 1), 200);
  };
  /** Put back: the set-aside text is this question's answer again, and leaves the message box. */
  const putBack = (index: number) => {
    const entry = setAside[index];
    if (!entry || !question) return;
    const later = setAside.slice(index + 1).map((one) => one.text);
    setPrompt((now) => withdrawDisplacedAnswer(now, entry.text, later));
    setSetAside((now) => now.filter((_, at) => at !== index));
    change({ picked: [], custom: entry.text });
  };
  const shownAside = setAside.findLastIndex((entry) => entry.questionId === question?.id);
  const settle = (answers: QuestionAnswers | null, files?: AnswerAttachments) =>
    reply.mutate(
      { requestId: request.request_id, answers, attachments: files },
      {
        onSuccess: () => {
          dropStored(key);
          clearAttachments(filesKey);
        },
      },
    );
  const send = () => {
    if (!everyAnswered || pending || uploading) return;
    const answers: QuestionAnswers = {};
    const files: AnswerAttachments = {};
    for (const one of questions) {
      answers[one.id] = answerOf(one, answerFor(one)) ?? [];
      const saved = attachments.saved(filesOf(one));
      if (saved.length > 0) files[one.id] = saved;
    }
    settle(answers, Object.keys(files).length > 0 ? files : undefined);
  };
  /** Attaches files to the shown question's answer; each uploads at once. */
  const attach = (picked: File[]) => {
    if (!question || question.secret || picked.length === 0) return;
    const names = attachments.add(picked);
    setDraft((now) => ({
      ...now,
      files: { ...now.files, [question.id]: [...(now.files[question.id] ?? []), ...names] },
    }));
  };
  const detach = (name: string) => {
    if (!question) return;
    attachments.remove([name]);
    setDraft((now) => ({
      ...now,
      files: { ...now.files, [question.id]: (now.files[question.id] ?? []).filter((one) => one !== name) },
    }));
  };

  // 1-9 picks the option of that number, unless the operator is typing. The Session browser's page takes keys in a
  // hidden textarea, so a digit typed into the page is the page's.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || pending || !question) return;
      const target = event.target;
      if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return;
      // The composer is a rich-text box: a digit typed there is the message's.
      if (target instanceof HTMLElement && target.isContentEditable) return;
      const option = question.options[Number.parseInt(event.key, 10) - 1];
      if (!option) return;
      event.preventDefault();
      pick(option.label);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  if (!question) return null;
  return (
    <section
      aria-label="The agent asks"
      onDragOver={(event) => {
        if (!question.secret && event.dataTransfer.types.includes('Files')) event.preventDefault();
      }}
      onDrop={(event) => {
        if (question.secret) return;
        const dropped = filesIn(event.dataTransfer);
        if (dropped.length === 0) return;
        event.preventDefault();
        attach(dropped);
      }}
      className="flex flex-col gap-2.5 rounded-xl border border-accent-300 bg-accent-100/60 px-4 py-3 shadow-sm"
    >
      <div className="flex items-center gap-2">
        {question.header && (
          <span className="rounded-full bg-accent px-2 py-0.5 text-xs font-semibold tracking-wide text-on-fill uppercase">
            {question.header}
          </span>
        )}
        <span className="text-xs tracking-[0.08em] text-neutral-700 uppercase">The agent asks</span>
        <span className="ml-auto flex items-center gap-2">
          {questions.length > 1 && (
            <span className="text-xs text-neutral-700">
              {at + 1} / {questions.length}
            </span>
          )}
          <button
            type="button"
            aria-label="Dismiss question without answering"
            title="Dismiss without answering: the agent carries on without an answer."
            disabled={pending}
            onClick={() => settle(null)}
            className="cursor-pointer border-0 bg-transparent p-0 text-neutral-600 hover:text-text disabled:cursor-not-allowed"
          >
            ×
          </button>
        </span>
      </div>
      <div className="text-sm font-semibold">
        <Markdown source={question.text} />
      </div>
      <fieldset className="m-0 flex min-w-0 flex-col gap-1 border-0 p-0">
        <legend className="sr-only">{question.multi_select ? 'Pick one or more' : 'Pick one'}</legend>
        {question.options.map((option, index) => {
          const selected = answer.custom.trim() === '' && answer.picked.includes(option.label);
          return (
            // biome-ignore lint/a11y/noLabelWithoutControl: the control is the Checkbox or Radio the ternary below picks.
            <label
              key={option.label}
              className={`flex cursor-pointer items-start gap-2.5 rounded-md border px-2.5 py-1.5 transition-colors ${
                selected ? 'border-accent-400 bg-card' : 'border-transparent hover:bg-card/70'
              }`}
            >
              {question.multi_select ? (
                <Checkbox checked={selected} disabled={pending} onChange={() => pick(option.label)} className="mt-1" />
              ) : (
                <Radio
                  name={`question-${request.request_id}-${at}`}
                  checked={selected}
                  disabled={pending}
                  onChange={() => pick(option.label)}
                  className="mt-1"
                />
              )}
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="text-sm font-semibold">{option.label}</span>
                {option.description && <span className="text-xs text-neutral-700">{option.description}</span>}
              </span>
              {index < 9 && <kbd className="font-mono text-xs text-neutral-600">{index + 1}</kbd>}
            </label>
          );
        })}
        <div className="mt-1 flex items-center gap-2">
          <input
            key={question.id}
            type={question.secret ? 'password' : 'text'}
            autoComplete="off"
            spellCheck={!question.secret}
            aria-label={question.secret ? 'Secret answer' : 'Or type your own answer'}
            placeholder={question.secret ? 'Type the secret' : 'Or type your own answer'}
            value={answer.custom}
            disabled={pending}
            onChange={(event) => change({ picked: [], custom: event.target.value })}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
              event.preventDefault();
              if (last) send();
              else if (answered) goTo(at + 1);
            }}
            onPaste={(event) => {
              const pasted = question.secret ? [] : filesIn(event.clipboardData);
              if (pasted.length === 0) return;
              event.preventDefault();
              attach(pasted);
            }}
            className="min-w-0 flex-1 rounded-md border border-divider bg-card px-2.5 py-1.5 text-sm outline-none focus:border-accent-400"
          />
          {!question.secret && <AttachButton onFiles={attach} disabled={pending} />}
        </div>
        <AttachmentChips
          items={attachments.items.filter((item) => shownFiles.includes(item.name))}
          onOpen={(name) => {
            const item = attachments.find(name);
            if (item?.file) setViewed({ name, file: item.file });
            else if (item?.saved) setViewed({ name, path: item.saved.path });
          }}
          onRemove={detach}
        />
        {question.secret && (
          <span className="text-xs text-neutral-700">
            The agent never sees it: it gets a placeholder, and the console keeps the secret.
          </span>
        )}
      </fieldset>
      {shownAside >= 0 && (
        <div role="status" className="flex items-center gap-2 text-xs text-neutral-700">
          <span className="min-w-0 flex-1">Your typed answer moved to the message box, so it isn't lost.</span>
          <Button className="px-2.5 py-0.5 text-xs" disabled={pending} onClick={() => putBack(shownAside)}>
            Put back
          </Button>
        </div>
      )}
      {reply.isError && (
        <span role="alert" className="text-xs text-accent-700">
          {reply.error.message}
        </span>
      )}
      <div className="flex items-center gap-2">
        {at > 0 && (
          <Button className="px-3 py-1 text-xs" disabled={pending} onClick={() => goTo(at - 1)}>
            Back
          </Button>
        )}
        <span className="flex-1" />
        {last ? (
          <Button
            variant="primary"
            className="px-3 py-1 text-xs"
            disabled={!everyAnswered || pending || uploading}
            title={
              !everyAnswered
                ? 'Answer every question first'
                : uploading
                  ? 'Wait for the files to upload'
                  : 'Send your answers to the agent'
            }
            onClick={send}
          >
            {pending && <Spinner />}
            {questions.length > 1 ? 'Send answers' : 'Send answer'}
          </Button>
        ) : (
          <Button variant="primary" className="px-3 py-1 text-xs" disabled={!answered} onClick={() => goTo(at + 1)}>
            Next
          </Button>
        )}
      </div>
      {viewed && <AttachmentViewer viewed={viewed} onClose={() => setViewed(null)} />}
    </section>
  );
}
