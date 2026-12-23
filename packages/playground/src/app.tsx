import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import Editor from './editor/editor.tsx';
import Output from './components/output.tsx';
import Splitter from './components/splitter.tsx';
import { LiveCompiler } from './compile/live-compiler.ts';
import { Stage, type StageState } from './runtime/stage.ts';
import { examples } from './examples.ts';
import type { CompileResult, Problem } from './compile/protocol.ts';
import * as styles from './app.css';

const DRAFT_KEY = 'claw-playground:code';
const FEEDBACK_URL = 'https://scratch.mit.edu/users/lordcat__/#comments';
const siteRoot = import.meta.env.BASE_URL.replace(/playground\/?$/, '');

/**
 * reads the last thing someone typed (storage can be grumpy, so be careful).
 * @returns the saved code, if there is any.
 */
function readDraft () {
  try {
    return localStorage.getItem(DRAFT_KEY) ?? undefined;
  } catch {
    // storage said no
  }
}

function saveDraft (code: string) {
  try {
    localStorage.setItem(DRAFT_KEY, code);
  } catch {
    // private mode or full storage, the playground still works
  }
}

export default function App () {
  const [code, setCode] = useState(() => readDraft() ?? examples[0].code);
  const [loaded, setLoaded] = useState(() => ({ code }));
  const [example, setExample] = useState(() => String(examples.findIndex(item => item.code === code)));
  const [outputWidth, setOutputWidth] = useState(() => Math.max(320, Math.round(window.innerWidth * 0.42)));
  const [result, setResult] = useState<CompileResult>(null);
  const [runError, setRunError] = useState<string>(null);
  const [stageState, setStageState] = useState<StageState>({
    running: false,
    paused: false
  });
  const live = useMemo(() => new LiveCompiler(setResult), []);
  const stage = useRef<Stage>(null);

  // recompile a moment after typing stops
  useEffect(() => {
    saveDraft(code);
    live.update(code);
  }, [code]);

  const run = async () => {
    const next = await live.flush();

    if (!next?.ok) {
      return;
    }

    try {
      setRunError(null);
      await stage.current?.run(next.project);
    } catch (error) {
      // the project compiled fine but the runtime didn't like it
      setRunError(error instanceof Error ? error.message : String(error));
    }
  };

  useEffect(() => {
    run();
  }, [loaded]);

  const problems: Problem[] = result && 'problems' in result ? result.problems : [];

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <a href={siteRoot || '/'} className={styles.home}>
          <img src={`${import.meta.env.BASE_URL}claw.svg`} alt="" width={32} height={32} />
          <span className={styles.title}>Claw <span className={styles.subtitle}>Playground</span></span>
        </a>
        <div className={styles.controls}>
          <label className={styles.field}>
            <span className={styles.label}>Example</span>
            <select
              className={styles.select}
              value={example}
              onChange={event => {
                const index = event.currentTarget.value;
                setExample(index);
                setLoaded({ code: examples[Number(index)].code });
                setCode(examples[Number(index)].code);
              }}
            >
              <option value="-1" disabled>Pick one…</option>
              {examples.map((example, index) => (
                <option key={example.name} value={index}>{example.name}</option>
              ))}
            </select>
          </label>
          <a className={styles.button} href={FEEDBACK_URL} target="_blank" rel="noreferrer">
            Feedback
          </a>
          <a className={styles.link} href={`${siteRoot}docs/`}>Docs</a>
        </div>
      </header>
      <main className={styles.main} style={{ '--output-width': `${outputWidth}px` }}>
        <section className={styles.editorPane} aria-label="Editor">
          <Editor
            loaded={loaded}
            problems={problems}
            onChange={setCode}
            onRun={run}
          />
        </section>
        <Splitter width={outputWidth} onResize={setOutputWidth} />
        <Output
          result={result}
          runError={runError}
          stageState={stageState}
          onMount={element => {
            stage.current = new Stage(element, setStageState);
          }}
          onResize={() => stage.current?.relayout()}
          onRun={run}
          onPause={() => stage.current?.togglePause()}
          onStop={() => stage.current?.stop()}
        />
      </main>
    </div>
  );
}
