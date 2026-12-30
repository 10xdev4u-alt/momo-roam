import { Markdown } from '@earendil-works/elanor-markdown/react';

export function AnswerMarkdown({ text, writing }: { text: string; writing: boolean }) {
  return (
    <div className="answer-body">
      <Markdown text={text} writing={writing} breaks />
    </div>
  );
}
