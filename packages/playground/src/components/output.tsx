import { useEffect, useRef } from 'preact/hooks';
import { FlagIcon, PauseIcon, ResumeIcon, StopIcon } from './icons.tsx';
import type { CompileResult } from '../compile/protocol.ts';
import type { StageState } from '../runtime/stage.ts';
import * as styles from './output.css';

interface OutputProps {
  result: CompileResult;
  runError: string;
  stageState: StageState;
  onMount: (element: HTMLElement) => void;
  onResize: () => void;
  onRun: () => void;
  onPause: () => void;
  onStop: () => void;
}

/**
 * hands the compiled project to the browser as a download.
 * @param project - sb3 bytes.
 * @returns {void}
 */
function download (project: Uint8Array) {
  const url = URL.createObjectURL(new Blob([project as BlobPart], {
    type: 'application/x.scratch.sb3'
  }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'claw-playground.sb3';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function Output (props: OutputProps) {
  const host = useRef<HTMLDivElement>(null);
  const { result, stageState } = props;
  const failure = result && 'problems' in result ? result : undefined;
  const success = result && 'project' in result ? result : undefined;

  useEffect(() => {
    props.onMount(host.current);

    // keep the stage crisp when the pane changes size
    const observer = new ResizeObserver(() => props.onResize());
    observer.observe(host.current);

    return () => observer.disconnect();
  }, []);

  const problemCount = failure?.problems.length ?? 0;

  return (
    <section className={styles.output} aria-label="Output">
      <div className={styles.toolbar}>
        <button
          type="button"
          className={stageState.running ? styles.controlActive : styles.control}
          onClick={props.onRun}
          title="Green flag (Ctrl/Cmd + Enter)"
          aria-label="Green flag"
          aria-pressed={stageState.running}
        >
          <FlagIcon />
        </button>
        <button
          type="button"
          className={styles.control}
          onClick={props.onPause}
          title="Pause or resume"
          aria-label={stageState.paused ? 'Resume project' : 'Pause project'}
          aria-pressed={stageState.paused}
        >
          {stageState.paused ? <ResumeIcon /> : <PauseIcon />}
        </button>
        <button
          type="button"
          className={styles.control}
          onClick={props.onStop}
          title="Stop"
          aria-label="Stop project"
        >
          <StopIcon />
        </button>
        {failure && (
          <span className={styles.status} role="status">
            {problemCount} {problemCount === 1 ? 'problem' : 'problems'}
          </span>
        )}
        <button
          type="button"
          className={styles.download}
          disabled={!success}
          onClick={() => success && download(success.project)}
        >
          Download .sb3
        </button>
      </div>
      <div className={styles.stageFrame}>
        <div ref={host} className={styles.stage} />
      </div>
      {failure && (
        <ul className={styles.problems}>
          {failure.problems.map((problem, index) => (
            <li key={index} className={styles.problem}>
              {problem.line && (
                <span className={styles.location}>{problem.line}:{problem.col}</span>
              )}
              {problem.message}
            </li>
          ))}
        </ul>
      )}
      {props.runError && (
        <ul className={styles.problems}>
          <li className={styles.problem}>{props.runError}</li>
        </ul>
      )}
      {success?.warnings.length > 0 && (
        <ul className={styles.problems}>
          {success.warnings.map((warning, index) => (
            <li key={index} className={styles.warning}>{warning}</li>
          ))}
        </ul>
      )}
    </section>
  );
}
