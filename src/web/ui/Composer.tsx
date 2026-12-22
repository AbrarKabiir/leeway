import { forwardRef, useImperativeHandle, useRef, type FormEvent } from "react";
import type { Parsed, Token } from "../../core/parse.ts";
import { fmtDur } from "../../core/time.ts";
import { Icon, Kbd } from "./bits.tsx";
import type { Impact } from "./words.ts";

export interface ComposerHandle {
  focus(): void;
}
interface Props {
  text: string;
  parsed: Parsed | null;
  impact: Impact | null;
  onText: (s: string) => void;
  onIgnore: (phrase: string) => void;
  onSubmit: () => void;
}

const EXAMPLES = ["OS lab 4h by fri 5pm #cs", "Lunch with Sam tomorrow 12:30", "Run 30m every morning"];

export const Composer = forwardRef<ComposerHandle, Props>(function Composer(p, ref) {
  const input = useRef<HTMLInputElement>(null);
  const mirror = useRef<HTMLDivElement>(null);
  useImperativeHandle(ref, () => ({ focus: () => input.current?.focus() }), []);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (p.parsed) p.onSubmit();
  };
  return (
    <form className="composer" onSubmit={submit} role="search" aria-label="Add something">
      <div className="line">
        <Icon name="plus" />
        <div className="ink">
          <div className="mirror" ref={mirror} aria-hidden="true">{marked(p.text, p.parsed?.tokens ?? [])}</div>
          <input
            ref={input} id="composer" value={p.text} autoComplete="off" autoCapitalize="sentences" spellCheck={false} enterKeyHint="done" maxLength={300}
            aria-label="Add a task or event" aria-describedby="composer-help" placeholder="Add anything, in plain words"
            onChange={(e) => p.onText(e.target.value)}
            onScroll={(e) => mirror.current && (mirror.current.scrollLeft = e.currentTarget.scrollLeft)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                if (p.text) p.onText("");
                else input.current?.blur();
              }
            }}
          />
        </div>
        {p.parsed ? <button className="primary" type="submit">Add</button> : <Kbd>N</Kbd>}
      </div>
      <div className="reading" id="composer-help" data-testid="reading">
        {p.parsed ? (
          <>
            <span className="chip kind">{p.parsed.kind === "event" ? "Event" : p.parsed.recur ? "Habit" : "Task"}</span>
            {p.parsed.tokens.map((t) => (
              <button key={`${t.start}-${t.text}`} type="button" className={`chip ${t.kind}`} title={`Keep “${t.text}” as plain words`} onClick={() => (p.onIgnore(t.text), input.current?.focus())}>
                {t.label}
                <Icon name="x" size={14} />
              </button>
            ))}
            {p.parsed.assumed && <span className="chip guess">{fmtDur(p.parsed.estimate)}, assumed</span>}
            {p.impact && <span className={`verdict ${p.impact.tone}`} role="status">{p.impact.text}</span>}
          </>
        ) : (
          <>
            <span>Try</span>
            {EXAMPLES.map((e) => (
              <button key={e} type="button" className="chip try" onClick={() => (p.onText(e), input.current?.focus())}>{e}</button>
            ))}
          </>
        )}
      </div>
    </form>
  );
});

/** The same text again, with what was understood highlighted, sitting right behind the input. */
function marked(text: string, tokens: Token[]) {
  const out = [];
  let at = 0;
  for (const t of tokens) {
    if (t.start > at) out.push(text.slice(at, t.start));
    out.push(<mark key={t.start}>{text.slice(t.start, t.end)}</mark>);
    at = t.end;
  }
  out.push(text.slice(at), "\u200b");
  return out;
}
